import { TaskRunBudget, type RecoveryKind } from './agent/progress-policy'
import { migrateRetiredModel } from '../../../src/shared/legacy-model-ref'
import { appendTaskEvent, flushTaskLedger } from './task-ledger'
import { createTaskContract, childTaskContract } from './task-intake'
import { createHash, randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join, relative } from 'path'
import { createContextOrigin, bindContextOrigin } from './context-origin'
import type { WebContents } from 'electron'
import type { AppSettings } from '../../../src/shared/settings-schema'
import type {
  BackgroundJob,
  BackgroundJobEvent,
  BackgroundJobToolEvent,
  EnqueueBackgroundJobRequest,
  TaskTree,
  TaskTreeLimit,
  TaskTreeUsage
} from '../../../src/shared/background-agents'
import {
  deriveBlackboardStatus,
  summarizeAgentResults,
  TASK_TREE_LIMITS,
  formatHandoffForPrompt,
  formatJobResultForChat,
  handoffMessages,
  parseHandoff,
  type AgentHandoffPacket,
  type AgentRouteStep
} from '../../../src/shared/agent-orchestration'
import { runAgentWithWorkspaceTools } from './agent-runner'
import { planChatTurn } from './chat-router'
import { userDataRoot } from './paths'
import {
  addWorkspaceAllowedCommand,
  workspaceAllowedCommands,
  workspaceKey
} from './workspace-trust'
import { addAgentWorktree, diffWorktree, mergeAgentBranch, removeAgentWorktree } from './worktrees'
import { verifyIntegration } from './integrated-check'
import { acquireProjectWrite } from './agent/task-scheduler'
import { logError, logInfo } from './logger'
import { activeDiagnosticsScope } from './model-transport'
import {
  commandNeedsApproval,
  formatMcpApprovalPreview,
  normalizeCommand,
  requestCommandApproval
} from './command-approval'
import { getResolvedSettings } from './settings'
import { appendChatMessage, createChat, getChat } from './chats'
import { realpathAllowMissing } from './workspace-fs'
import { childOutcome, outcomeDigest } from './child-outcome'
import { ThreadWorkingStateBuilder } from './thread-working-state'
import { captureReceiptEvidence } from './context-evidence'
import { findAgent } from './agents'
import { inheritedModelForAgent } from '../../../src/shared/agent-model-class'
import { executionLocal, executionPolicy } from './auto-model-policy'
import { resolveConnectionForModel } from './model-catalog'
import { isNativeGgufRef } from '../../../src/shared/model-destination'
import {
  captureHandoffEvidence,
  currentEvidenceScope,
  runInEvidenceScope,
  runWithHandoffEvidence,
  withEligibleMemory,
  type EvidenceScope
} from './memory-dispatch'

const jobs = new Map<string, BackgroundJob>()
const aborts = new Map<string, AbortController>()
/** A delegated job answers to its parent request's recall; an unrelated one does not. */
const evidenceScopes = new Map<string, EvidenceScope>()
/** Settles when a job has fully finished, including its ledger flush and cleanup. */
const active = new Map<string, Promise<void>>()
const discarding = new Map<string, Promise<BackgroundJob>>()
/** How long discard waits for a stopped tree before it keeps the worktree instead. */
export const DISCARD_WAIT_MS = 30_000
const listeners = new Set<(event: BackgroundJobEvent) => void>()
let pumping = false
const MAX_TOOLS = 40
const MAX_THINKING = 4000

function storePath(): string {
  return join(userDataRoot(), 'background-jobs.json')
}

function persist(): void {
  mkdirSync(userDataRoot(), { recursive: true })
  writeFileSync(storePath(), JSON.stringify({ jobs: [...jobs.values()] }, null, 2), 'utf8')
}

function loadPersisted(): void {
  if (jobs.size > 0) return
  try {
    if (!existsSync(storePath())) return
    const raw = JSON.parse(readFileSync(storePath(), 'utf8')) as { jobs?: BackgroundJob[] }
    for (const job of raw.jobs ?? []) {
      job.model = migrateRetiredModel(job.model || 'auto')
      if (job.model === 'auto-local' && job.modelPolicy) job.modelPolicy = 'auto-local'
      if (job.status === 'running' || job.status === 'queued') {
        job.resumable = job.status === 'queued' && !job.parentId && Boolean(job.modelPolicy)
        job.status = 'stopped'
        job.error = job.error || 'Interrupted when Eris quit'
        job.updatedAt = new Date().toISOString()
      }
      if (job.handoff) {
        const parsed = parseHandoff(job.handoff)
        job.handoff = parsed.ok ? parsed.packet : null
        // The record stays for review. What it cannot be read as must not reach a model.
        if (!parsed.ok) job.error = job.error || `Saved handoff not used: ${parsed.error}`
      }
      job.blackboard = deriveBlackboardStatus(job)
      jobs.set(job.id, job)
    }
  } catch {
    // ignore
  }
}

function emit(event: BackgroundJobEvent): void {
  if (event.type === 'upsert' || event.type === 'removed') persist()
  for (const l of listeners) {
    try {
      l(event)
    } catch {
      // ignore
    }
  }
}

function withBoard(job: BackgroundJob): BackgroundJob {
  return { ...job, blackboard: deriveBlackboardStatus(job) }
}

function upsert(job: BackgroundJob): BackgroundJob {
  const prior = job.outcome?.receipt
  const integration = job.integration?.state ?? 'unapplied'
  if (prior && (prior.status !== job.status || prior.integration !== integration)) {
    const receipt: NonNullable<BackgroundJob['outcome']>['receipt'] = {
      ...prior,
      status: job.status,
      integration,
      observed:
        prior.observed && ['done', 'merged'].includes(job.status) && integration === 'integrated'
    }
    receipt.resultRevision = outcomeDigest(receipt)
    job = { ...job, outcome: { ...job.outcome!, receipt } }
  }
  job.updatedAt = new Date().toISOString()
  const next = withBoard(job)
  jobs.set(next.id, next)
  next.treeUsage = taskTreeUsage(rootIdOf(next))
  emit({ type: 'upsert', job: next })
  return next
}

function patch(id: string, fn: (job: BackgroundJob) => BackgroundJob): BackgroundJob | null {
  const cur = jobs.get(id)
  if (!cur) return null
  return upsert(fn({ ...cur }))
}

const rootIdOf = (job: BackgroundJob) => job.tree?.rootId ?? job.id

/**
 * Read from the jobs themselves, so a reservation is the job record and a restart cannot
 * reset it. A job that never ran is not counted once it ends, which is what releases it.
 */
function taskTreeUsage(rootId: string): TaskTreeUsage {
  const spent = [...jobs.values()].filter(
    (job) =>
      rootIdOf(job) === rootId &&
      (job.startedAt || job.status === 'queued' || job.status === 'running')
  )
  return {
    agents: spent.length,
    steps: spent.reduce((total, job) => total + job.step, 0),
    depth: Math.max(0, ...spent.map((job) => job.tree?.depth ?? 0))
  }
}

const treeLimitText: Record<TaskTreeLimit, string> = {
  depth: `agents may only delegate ${TASK_TREE_LIMITS.depth} levels deep`,
  cycle: 'this agent already has this goal higher up the same task',
  agents: `one task may use ${TASK_TREE_LIMITS.agents} agents`,
  steps: `one task may use ${TASK_TREE_LIMITS.steps} model steps across its agents`,
  deadline: `one task may run for ${TASK_TREE_LIMITS.minutes} minutes`
}
const treeLimitMessage = (limit: TaskTreeLimit) =>
  `Task budget exhausted (${limit}): ${treeLimitText[limit]}. Finish what you can yourself and report what is unresolved.`

/** A limit that ends the tree's remaining work, as opposed to refusing one more child. */
function treeOverrun(job: BackgroundJob): TaskTreeLimit | null {
  if (job.tree && Date.now() >= Date.parse(job.tree.deadlineAt)) return 'deadline'
  return taskTreeUsage(rootIdOf(job)).steps >= TASK_TREE_LIMITS.steps ? 'steps' : null
}

/** The same agent and goal, however the goal was spaced or capitalized. */
const treeFingerprint = (agentId: string, goal: string) =>
  createHash('sha256')
    .update(`${agentId}\0${goal.trim().toLowerCase().replace(/\s+/g, ' ')}`)
    .digest('hex')
    .slice(0, 16)

function treeRefusal(
  parent: BackgroundJob,
  ancestry: readonly string[],
  fingerprint: string
): TaskTreeLimit | null {
  const overrun = treeOverrun(parent)
  if (overrun) return overrun
  if (ancestry.includes(fingerprint)) return 'cycle'
  if ((parent.tree?.depth ?? 0) >= TASK_TREE_LIMITS.depth) return 'depth'
  return taskTreeUsage(rootIdOf(parent)).agents >= TASK_TREE_LIMITS.agents ? 'agents' : null
}

const newTreeDeadline = () => new Date(Date.now() + TASK_TREE_LIMITS.minutes * 60_000).toISOString()

/** The child's place in the tree. Checked and recorded in one synchronous pass with enqueue. */
function childTree(parent: BackgroundJob, agentId: string, goal: string): TaskTree {
  const ancestry = [...(parent.tree?.ancestry ?? []), treeFingerprint(parent.agentId, parent.goal)]
  const limit = treeRefusal(parent, ancestry, treeFingerprint(agentId, goal))
  if (limit) {
    upsert({
      ...parent,
      budgetExhausted: limit,
      actionLog: [...parent.actionLog, `Delegation refused: ${limit}`].slice(-80)
    })
    throw new Error(treeLimitMessage(limit))
  }
  return {
    rootId: rootIdOf(parent),
    depth: (parent.tree?.depth ?? 0) + 1,
    ancestry,
    deadlineAt: parent.tree?.deadlineAt ?? newTreeDeadline()
  }
}

function pushRoute(job: BackgroundJob, step: AgentRouteStep): AgentRouteStep[] {
  return [...(job.routeHistory || []), step].slice(-24)
}

export function onBackgroundJobEvent(cb: (event: BackgroundJobEvent) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function listBackgroundJobs(workspacePath: string | null): BackgroundJob[] {
  loadPersisted()
  if (!workspacePath)
    return [...jobs.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const key = workspaceKey(workspacePath)
  return [...jobs.values()]
    .filter((j) => {
      try {
        return workspaceKey(j.workspacePath) === key
      } catch {
        return j.workspacePath === workspacePath
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getBackgroundJob(id: string): BackgroundJob | null {
  loadPersisted()
  return jobs.get(id) ?? null
}

export async function planAndEnqueueBackgroundJob(
  workspacePath: string,
  request: EnqueueBackgroundJobRequest
): Promise<BackgroundJob> {
  const { model, modelPolicy } = await planBackgroundAdmission(workspacePath, request, getResolvedSettings(workspacePath), currentGetSecret)
  return enqueueBackgroundJob(workspacePath, { ...request, model }, undefined, modelPolicy)
}

/** Resolve the execution destination before allocating a worktree or persisting a job. */
export async function planBackgroundAdmission(
  workspacePath: string,
  request: EnqueueBackgroundJobRequest,
  settings: ReturnType<typeof getResolvedSettings>,
  getSecret: typeof currentGetSecret
) {
  const goal = request.goal?.trim()
  if (!goal) throw new Error('Goal is required')
  const selectedModel = migrateRetiredModel(request.model?.trim() || settings.models.defaultModel || 'auto')
  const handoff = request.handoff ? parseHandoff(request.handoff) : null
  if (handoff && !handoff.ok) throw new Error(handoff.error)
  const plan = await planChatTurn({
    workspacePath,
    settings,
    context: {
      text: handoff?.ok ? `${formatHandoffForPrompt(handoff.packet)}\n\n${goal}` : goal,
      selectedModel,
      manualAgentId: request.agentId && request.agentId !== 'auto' ? request.agentId : null,
      mode: request.mode === 'ask' ? 'ask' : 'agent',
      forceRoute: request.forceRoute,
      skipModelRouter: true
    },
    getSecret
  })
  if (plan.error) throw new Error(plan.error)
  const model = plan.models.tools || plan.models.chat
  if (!model) throw new Error('Connect a model in Settings → Models before starting a background task.')
  const modelPolicy = executionPolicy(settings, selectedModel)
  if ((plan.modelExecution?.policy ?? modelPolicy) === 'fixed' && !isNativeGgufRef(model)) {
    const connection = resolveConnectionForModel(settings, model)
    if (!connection?.baseUrl.trim())
      throw new Error(`No provider connection for ${model}. Connect it in Settings → Models.`)
    if (connection.apiKeyRef && !getSecret(connection.apiKeyRef)?.trim())
      throw new Error(`Add an API key for ${connection.name} in Settings → Models.`)
  }
  return { model, modelPolicy }
}

export function enqueueBackgroundJob(
  workspacePath: string,
  request: EnqueueBackgroundJobRequest,
  evidenceScope?: EvidenceScope,
  modelPolicy: BackgroundJob['modelPolicy'] = 'fixed'
): BackgroundJob {
  // A persisted job would outlive the diagnostics case and its disposable
  // sandbox, then run outside the scope with the user's settings.
  const diagnostics = activeDiagnosticsScope()
  if (diagnostics) {
    diagnostics.onBlockedEffect(
      'delegation',
      `Background agent enqueue refused${request.agentId ? ` for ${request.agentId}` : ''}`
    )
    throw new Error('Background agents are disabled in diagnostics runs')
  }
  loadPersisted()
  const now = new Date().toISOString()
  const goal = String(request.goal || '').trim()
  if (!goal) throw new Error('Goal is required')
  const handoff = request.handoff ? parseHandoff(request.handoff) : null
  if (handoff && !handoff.ok) throw new Error(handoff.error)
  const model = migrateRetiredModel(request.model?.trim() || 'auto')
  if (model === 'auto-local') modelPolicy = 'auto-local'
  if (['auto', 'auto-local', 'auto-any'].includes(model))
    throw new Error('A resolved model is required for a background task.')

  let worktreePath = ''
  let branch = ''
  const parent = request.parentId ? jobs.get(request.parentId) : null
  if (parent && isEnding(parent))
    throw new Error('The parent job is stopping, so it cannot start another agent.')
  if (request.inheritWorktree && parent?.worktreePath && parent.branch) {
    worktreePath = parent.worktreePath
    branch = parent.branch
  }

  const id = randomUUID()
  const agentId = request.agentId?.trim() || 'auto'
  const tree: TaskTree = parent
    ? childTree(parent, agentId, goal)
    : { rootId: id, depth: 0, ancestry: [], deadlineAt: newTreeDeadline() }

  const job: BackgroundJob = {
    id,
    workspacePath,
    worktreePath,
    branch,
    goal,
    model,
    modelPolicy,
    mode: request.mode === 'ask' ? 'ask' : 'agent',
    forceRoute: request.forceRoute,
    agentId,
    source: request.source || 'panel',
    sourceThreadId: request.sourceThreadId ?? parent?.sourceThreadId ?? null,
    parentId: request.parentId ?? null,
    childIds: [],
    tree,
    destinationBranch: parent?.destinationBranch,
    baseSha: parent?.baseSha,
    handoff: handoff?.ok ? handoff.packet : null,
    claim: request.claim ?? null,
    routeHistory: [],
    rerouteCount: 0,
    status: 'queued',
    step: 0,
    actionLog: [],
    filesTouched: [],
    answer: '',
    liveStatus: 'Queued',
    recentTools: [],
    thinkingTail: '',
    createdAt: now,
    updatedAt: now
  }
  upsert(job)
  // Before the pump below, which can start this job before enqueue returns.
  if (evidenceScope) evidenceScopes.set(job.id, evidenceScope)

  if (parent) {
    patch(parent.id, (p) => ({
      ...p,
      childIds: [...new Set([...(p.childIds || []), job.id])],
      actionLog: [...p.actionLog, `Spawned child ${job.id.slice(0, 8)} → ${job.agentId}`].slice(-80)
    }))
  }

  void pumpQueue()
  return job
}

/** Used by chat + background orchestrators to spawn specialists. */
export function delegateFromAgent(options: {
  workspacePath: string
  parentJobId?: string | null
  sourceThreadId?: string | null
  model: string
  /** The parent turn's resolved models; the child's role class picks one (#593). */
  models?: { primary?: string; fast?: string }
  /** The parent turn's execution policy; a role pin must satisfy it. */
  policy?: 'fixed' | 'auto-local' | 'auto-any'
  agentId: string
  goal: string
  summary: string
  files?: string[]
  openQuestions?: string[]
  confidence?: number
  claim?: string
  handoff: AgentHandoffPacket
}): BackgroundJob {
  const parent = options.parentJobId ? jobs.get(options.parentJobId) : null
  const inherit = Boolean(parent?.worktreePath)
  const childAgent = findAgent(options.workspacePath, options.agentId)
  const childModel = inheritedModelForAgent(childAgent, options.models ?? {}, options.model || parent?.model || 'auto')
  const pin = childAgent?.model?.trim()
  if (pin && childModel === pin && options.policy === 'auto-local' && !executionLocal(getResolvedSettings(options.workspacePath), pin))
    throw new Error(
      `Agent ${childAgent?.name || options.agentId} pins remote model ${pin}, which the parent turn's policy (Auto, this computer only) does not allow. The delegation did not run.`
    )
  return enqueueBackgroundJob(
    options.workspacePath,
    {
      goal: options.goal,
      // Store a resolved model, never `auto`, so the child cannot re-pick another provider.
      model: childModel,
      agentId: options.agentId,
      mode: 'agent',
      source: 'delegate',
      sourceThreadId: options.sourceThreadId ?? parent?.sourceThreadId ?? null,
      forceRoute: 'tools',
      parentId: options.parentJobId ?? null,
      inheritWorktree: inherit,
      // Taken here, while the coordinator's lease is alive. A queued child can outlive it.
      handoff: { ...options.handoff, evidence: captureHandoffEvidence() },
      claim: options.claim || `${options.agentId}: ${options.goal.slice(0, 48)}`
    },
    currentEvidenceScope(),
    options.policy
  )
}

export function resumeBackgroundJob(workspacePath: string, id: string): BackgroundJob {
  const job = getBackgroundJob(id)
  if (!job || workspaceKey(job.workspacePath) !== workspaceKey(workspacePath) ||
      job.status !== 'stopped' || !job.resumable || job.parentId || active.has(id))
    throw new Error('This background task cannot be resumed.')
  const queued = upsert({
    ...job,
    status: 'queued',
    liveStatus: 'Queued',
    waitReason: null,
    resumable: false,
    error: undefined,
    tree: job.tree ? { ...job.tree, deadlineAt: newTreeDeadline() } : undefined
  })
  void pumpQueue()
  return queued
}

export async function awaitChildJobs(
  parentId: string,
  timeoutMs = 600_000
): Promise<{ ok: boolean; detail: string }> {
  const parent = jobs.get(parentId)
  if (!parent) return { ok: false, detail: 'Parent job not found' }
  const childIds = [...(parent.childIds || [])]
  if (childIds.length === 0) return { ok: true, detail: 'No children to await' }

  patch(parentId, (j) => ({
    ...j,
    waitReason: 'children',
    liveStatus: 'Waiting for children…'
  }))
  // A waiting parent releases its slot; immediately wake queued specialists.
  void pumpQueue()

  try {
    const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 30 * 60_000))
    const terminal = new Set(['done', 'failed', 'stopped', 'merged', 'discarded'])

    while (Date.now() < deadline) {
      if (aborts.get(parentId)?.signal.aborted) {
        return { ok: false, detail: 'Parent aborted while waiting for children' }
      }
      const children = childIds.map((id) => jobs.get(id)).filter(Boolean) as BackgroundJob[]
      const pending = children.filter((c) => !terminal.has(c.status))
      if (pending.length === 0) {
        patch(parentId, (j) => ({
          ...j,
          liveStatus: 'Children finished',
          filesTouched: [
            ...new Set([...j.filesTouched, ...children.flatMap((c) => c.filesTouched)])
          ]
        }))
        return summarizeAgentResults(childIds.map((id) => jobs.get(id)))
      }
      await new Promise((r) => setTimeout(r, 500))
    }

    const still = childIds
      .map((id) => jobs.get(id))
      .filter((c) => c && !terminal.has(c.status))
      .map((c) => `${c!.id.slice(0, 8)}:${c!.status}`)
    return {
      ok: false,
      detail: `Timed out waiting for children: ${still.join(', ') || 'unknown'}`
    }
  } finally {
    patch(parentId, (j) => ({ ...j, waitReason: null }))
    void pumpQueue()
  }
}

const isEnding = (job: BackgroundJob) =>
  ['stopped', 'discarded'].includes(job.status) || Boolean(aborts.get(job.id)?.signal.aborted)

/** Every job under `id`. Each one depends on its parent's work and, usually, its worktree. */
function descendantsOf(id: string): BackgroundJob[] {
  const found = new Map<string, BackgroundJob>()
  const visit = (parentId: string) => {
    for (const child of jobs.values()) {
      if (child.parentId !== parentId || child.id === id || found.has(child.id)) continue
      found.set(child.id, child)
      visit(child.id)
    }
  }
  visit(id)
  return [...found.values()]
}

function stopOne(id: string): boolean {
  const ac = aborts.get(id)
  if (ac) {
    ac.abort()
    return true
  }
  const job = jobs.get(id)
  if (job && job.status === 'queued') {
    upsert({
      ...job,
      status: 'stopped',
      error: 'Cancelled before start',
      liveStatus: 'Stopped'
    })
    evidenceScopes.delete(id)
    return true
  }
  return false
}

/** Stops a job and everything under it, so nothing keeps writing to work being abandoned. */
export function stopBackgroundJob(id: string): boolean {
  return [id, ...descendantsOf(id).map((job) => job.id)].map(stopOne).some(Boolean)
}

/** Waits for these jobs to finish, up to a limit. Returns the ones still going. */
async function settled(ids: readonly string[], timeoutMs: number): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.allSettled(ids.map((id) => active.get(id))),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ])
  clearTimeout(timer)
  return ids.filter((id) => active.has(id))
}

const sharesWorktree = (job: BackgroundJob) => {
  const parent = job.parentId ? jobs.get(job.parentId) : undefined
  return Boolean(parent?.worktreePath && parent.worktreePath === job.worktreePath)
}

async function discardTree(id: string, timeoutMs: number): Promise<BackgroundJob> {
  if (!jobs.has(id)) throw new Error('Job not found')
  if (jobs.get(id)!.status === 'discarded') return jobs.get(id)!
  stopBackgroundJob(id)
  const tree = [id, ...descendantsOf(id).map((job) => job.id)]
  const still = await settled(tree, timeoutMs)
  // Read after waiting: a job that was still planning may have created its worktree since.
  const job = jobs.get(id)!
  if (still.length)
    return upsert({
      ...job,
      worktreeRetained: true,
      liveStatus: 'Discard is waiting for agents to stop. The worktree was kept.',
      actionLog: [
        ...job.actionLog,
        `Worktree kept: ${still.length} agent${still.length === 1 ? '' : 's'} still stopping`
      ].slice(-80)
    })
  if (job.worktreePath && job.branch && !sharesWorktree(job)) {
    try {
      await removeAgentWorktree(job.workspacePath, { path: job.worktreePath, branch: job.branch })
    } catch (error) {
      upsert({ ...job, worktreeRetained: true, liveStatus: 'Cleanup pending: ' + String(error) })
      throw error
    }
    // Children in that worktree went with it. One with its own keeps its work to review.
    for (const child of descendantsOf(id))
      if (child.worktreePath === job.worktreePath)
        upsert({ ...child, status: 'discarded', liveStatus: 'Discarded with its parent' })
  }
  return upsert({ ...job, status: 'discarded', worktreeRetained: false, liveStatus: 'Discarded' })
}

/** Repeating this while it runs joins the same discard, so a worktree goes only once. */
export function discardBackgroundJob(
  id: string,
  timeoutMs = DISCARD_WAIT_MS
): Promise<BackgroundJob> {
  const running = discarding.get(id)
  if (running) return running
  const work = discardTree(id, timeoutMs).finally(() => discarding.delete(id))
  discarding.set(id, work)
  return work
}

export function integrationBlock(job: BackgroundJob): string | undefined {
  if (job.status !== 'done') return 'Only finished jobs can be merged'
  if (sharesWorktree(job)) return
  if (descendantsOf(job.id).some((child) => active.has(child.id)))
    return 'Agents under this job are still running. Wait for them, or stop them first.'
  if (!job.destinationBranch || !job.baseSha || !job.branch || !job.worktreePath)
    return 'This job has no integration baseline. Recreate the job before merging.'
}

export async function mergeBackgroundJob(
  id: string,
  review?: { source: string; destination: string },
  approve?: (command: string) => Promise<boolean>
): Promise<BackgroundJob> {
  const job = jobs.get(id)
  if (!job) throw new Error('Job not found')
  const blocked = integrationBlock(job)
  if (blocked) throw new Error(blocked)
  if (sharesWorktree(job)) {
    return upsert({
      ...job,
      status: 'merged',
      integration: { state: 'shared-parent', at: new Date().toISOString() },
      liveStatus: 'Applied to parent worktree; parent integration is pending',
      actionLog: [...job.actionLog, 'Marked merged — edits already on parent worktree'].slice(-80)
    })
  }
  if (!job.destinationBranch || !job.baseSha || !job.branch || !job.worktreePath)
    throw new Error('This job has no integration baseline. Recreate the job before merging.')
  const release = await acquireProjectWrite(job.workspacePath)
  try {
    if (review) {
      const current = await diffWorktree(job.workspacePath, job.branch, job.worktreePath)
      if (
        !current.review ||
        current.review.source !== review.source ||
        current.review.destination !== review.destination
      )
        throw new Error('Job or destination changed. Refresh the diff before merging.')
    }
    const merged = await mergeAgentBranch(job.workspacePath, job.branch, {
      branch: job.destinationBranch,
      baseSha: review?.destination ?? job.baseSha,
      sourceSha: review?.source,
      tree: job.worktreePath
    })
    if (!merged.ok) throw new Error(merged.error || 'Merge failed')
    const integration = {
      state: 'integrated' as const,
      commit: merged.commit,
      at: new Date().toISOString()
    }
    const priorOutcome = job.outcome
    const paths = priorOutcome?.receipt.effects.map((effect) => effect.path) ?? []
    const integratedEvidence = paths.length
      ? await captureReceiptEvidence(job.workspacePath, paths)
      : undefined
    const matchesChild =
      priorOutcome?.dependencies?.complete &&
      integratedEvidence?.complete &&
      paths.every(
        (path) =>
          priorOutcome.dependencies!.files.find((file) => file.path === path)?.digest ===
          integratedEvidence.files.find((file) => file.path === path)?.digest
      )
    const integratedCheck = approve
      ? await verifyIntegration(
          job.workspacePath,
          merged.commit ?? '',
          job.filesTouched,
          getResolvedSettings(job.workspacePath).agent.verificationByRoot,
          approve
        )
      : undefined
    let cleanupError = ''
    if (paths.length && !matchesChild) {
      const warning =
        'Merged commit could not be verified against the recorded changes. Inspect the retained worktree.'
      upsert({
        ...job,
        worktreeRetained: true,
        liveStatus: warning,
        actionLog: [...job.actionLog, warning]
      })
      throw new Error(warning)
    } else if (integratedCheck && integratedCheck.status !== 'passed') {
      cleanupError = 'Review integrated check before discarding the worktree.'
    } else {
      try {
        await removeAgentWorktree(job.workspacePath, { path: job.worktreePath, branch: job.branch })
      } catch (error) {
        cleanupError = String(error)
      }
    }
    const integratedReceipt: NonNullable<BackgroundJob['outcome']>['receipt'] | undefined =
      priorOutcome
        ? {
            ...priorOutcome.receipt,
            status: 'merged' as const,
            integration: 'integrated' as const,
            observed: Boolean(matchesChild),
            verification:
              priorOutcome.receipt.verification === 'passed'
                ? ('stale' as const)
                : priorOutcome.receipt.verification,
            unresolved: ['Re-run verification in the integrated workspace.']
          }
        : undefined
    if (integratedReceipt && integratedCheck) {
      integratedReceipt.verification = integratedCheck.status
      integratedReceipt.unresolved =
        integratedCheck.status === 'passed' ? [] : ['Review the integrated check.']
      integratedReceipt.checks = [
        {
          id: 'integrated',
          command: integratedCheck.detail.split('\n')[0]!.slice(0, 500),
          state: integratedCheck.status === 'not-run' ? 'stale' : integratedCheck.status,
          digest: outcomeDigest(integratedCheck)
        }
      ]
    }
    if (integratedReceipt) integratedReceipt.resultRevision = outcomeDigest(integratedReceipt)
    return upsert({
      ...job,
      outcome: integratedReceipt
        ? {
            receipt: integratedReceipt,
            dependencies: matchesChild ? integratedEvidence : undefined
          }
        : priorOutcome,
      status: 'merged',
      integration,
      integratedCheck,
      worktreeRetained: Boolean(cleanupError),
      liveStatus: cleanupError ? 'Merged · cleanup pending: ' + cleanupError : 'Merged',
      actionLog: [...job.actionLog, 'Merged into current branch']
    })
  } finally {
    release()
  }
}

export async function backgroundJobDiff(
  id: string
): Promise<{
  ok: boolean
  diff: string
  error?: string
  review?: { source: string; destination: string }
}> {
  const job = jobs.get(id)
  if (!job?.branch) return { ok: false, diff: '', error: 'Job has no branch' }
  const result=await diffWorktree(job.workspacePath, job.branch, job.worktreePath)
  const blocked=integrationBlock(jobs.get(id)??job)
  return blocked?{...result,review:undefined,diff:blocked+'\n'+result.diff}:result
}

export async function bringJobIntoChat(
  workspacePath: string | null,
  jobId: string,
  threadId?: string | null
): Promise<{ ok: boolean; threadId: string; content: string; error?: string }> {
  loadPersisted()
  const job = jobs.get(jobId)
  if (!job) return { ok: false, threadId: '', content: '', error: 'Job not found' }
  const content = formatJobResultForChat({
    goal: job.goal,
    agentName: job.agentName,
    status: job.blackboard || job.status,
    answer: job.answer,
    filesTouched: job.filesTouched,
    routeReason: job.routeReason,
    handoff: job.handoff
  })
  try {
    const targetKey = workspacePath ? workspaceKey(workspacePath) : 'profile'
    const previousImport = job.chatImports?.find((item) => item.workspaceKey === targetKey)
    const targetThread = threadId ?? previousImport?.threadId
    let thread = targetThread ? await getChat(workspacePath, targetThread) : null
    if (!thread) {
      thread = await createChat(workspacePath, job.model || 'auto')
    }
    const savedOutcome = job.outcome
    const receipt = savedOutcome?.receipt ?? childOutcome(job)
    // A separate-worktree snapshot is never validated as source-workspace truth.
    const dependencies =
      receipt.observed &&
      savedOutcome?.dependencies?.root ===
        (workspacePath ? realpathAllowMissing(workspacePath) : null)
        ? savedOutcome.dependencies
        : undefined
    const imported = dependencies ? receipt : { ...receipt, observed: false }
    const revision = outcomeDigest([imported, outcomeDigest(job.answer)])
    const saved = await appendChatMessage(workspacePath, thread.id, {
      id: `child:${job.id}:${revision.slice(0, 32)}`,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      contextResult: {
        taskId: job.id,
        terminal: imported.status,
        projectRoot: workspacePath,
        changedFiles: imported.effects.map((effect) => effect.path),
        childOutcome: imported,
        dependencies
      }
    })
    patch(jobId, (j) => ({
      ...j,
      chatImports: [
        ...(j.chatImports ?? []).filter((item) => item.workspaceKey !== targetKey),
        { workspaceKey: targetKey, threadId: saved.id }
      ].slice(-16)
    }))
    return { ok: true, threadId: saved.id, content }
  } catch (err) {
    return {
      ok: false,
      threadId: '',
      content,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function stopAllBackgroundJobs(): Promise<void> {
  for (const id of [...aborts.keys(), ...jobs.keys()]) stopBackgroundJob(id)
}

function localRuntimeBusy(candidate: BackgroundJob): boolean {
  // A suspended coordinator reserves the runtime for its subtree until it resumes.
  const ancestors = new Set<string>()
  for (let id = candidate.parentId; id && !ancestors.has(id); id = jobs.get(id)?.parentId)
    ancestors.add(id)
  return [...active.keys()].some((id) => {
    const job = jobs.get(id)
    if (!job || !executionLocal(getResolvedSettings(job.workspacePath), job.model)) return false
    return job.waitReason !== 'children' || !ancestors.has(id)
  })
}

async function pumpQueue(): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    loadPersisted()
    const queued = [...jobs.values()]
      .filter((j) => j.status === 'queued')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const byWorkspace = new Map<string, BackgroundJob[]>()
    for (const job of queued) {
      const key = workspaceKey(job.workspacePath)
      const list = byWorkspace.get(key) ?? []
      list.push(job)
      byWorkspace.set(key, list)
    }
    for (const group of byWorkspace.values()) {
      const first = group[0]
      if (!first) continue
      const settings = getResolvedSettings(first.workspacePath)
      const running = [...jobs.values()].filter((j) => {
        if (j.status !== 'running') return false
        if (workspaceKey(j.workspacePath) !== workspaceKey(first.workspacePath)) return false
        // Parents blocked on children free a slot so specialists can run.
        if (j.waitReason === 'children') return false
        return true
      }).length
      let slots = Math.max(0, settings.backgroundAgents.maxParallel - running)
      for (const job of group) {
        if (executionLocal(settings, job.model) && localRuntimeBusy(job)) {
          if (job.waitReason !== 'local-model')
            patch(job.id, (j) => ({ ...j, waitReason: 'local-model', liveStatus: 'Waiting for local inference · local jobs run one at a time' }))
          continue
        }
        if (slots === 0) continue
        const overrun = treeOverrun(job)
        if (overrun) {
          upsert({
            ...job,
            status: 'failed',
            budgetExhausted: overrun,
            error: treeLimitMessage(overrun),
            liveStatus: 'Task budget exhausted'
          })
          evidenceScopes.delete(job.id)
          continue
        }
        // Claim immediately so parallel pumps / parent await can start siblings.
        patch(job.id, (j) =>
          j.status === 'queued'
            ? {
                ...j,
                status: 'running',
                waitReason: null,
                startedAt: new Date().toISOString(),
                liveStatus: 'Planning route…'
              }
            : j
        )
        if (getBackgroundJob(job.id)?.status !== 'running') continue
        slots--
        // The pump can run inside any request's context, so a job always states its own.
        const run = runInEvidenceScope(
          () => runWithHandoffEvidence(job.handoff?.evidence, () => runOne(job, settings)),
          evidenceScopes.get(job.id)
        ).finally(() => {
          evidenceScopes.delete(job.id)
          active.delete(job.id)
          void pumpQueue()
        })
        active.set(job.id, run)
      }
    }
  } finally {
    pumping = false
  }
}

async function runOne(job: BackgroundJob, settings: AppSettings): Promise<void> {
  const ac = new AbortController()
  aborts.set(job.id, ac)
  let overrun: TaskTreeLimit | null = null
  const stopForBudget = (limit: TaskTreeLimit) => {
    overrun = limit
    ac.abort()
  }
  const budgetFields = () =>
    overrun ? { error: treeLimitMessage(overrun), budgetExhausted: overrun } : {}
  // A timer, because an agent waiting on a child or a tool reports no progress to check.
  const deadline = job.tree
    ? setTimeout(() => stopForBudget('deadline'), Date.parse(job.tree.deadlineAt) - Date.now())
    : undefined
  let observedState: ThreadWorkingStateBuilder | undefined
  const sourcePaths = new Set<string>()

  try {
    patch(job.id, (j) => ({
      ...j,
      status: 'running',
      liveStatus: j.liveStatus || 'Planning route…'
    }))
    // Before any model, including the router, reads text this handoff may derive from.
    if (job.handoff?.evidence?.length) await withEligibleMemory([], job.model, settings)
    const planText =
      job.handoff != null ? `${formatHandoffForPrompt(job.handoff)}\n\n${job.goal}` : job.goal

    const turnPlan = await planChatTurn({
      workspacePath: job.workspacePath,
      settings,
      context: {
        text: planText,
        selectedModel: job.model,
        mode: job.mode ?? 'agent',
        manualAgentId: job.agentId !== 'auto' ? job.agentId : null,
        forceRoute: job.forceRoute,
        preserveModelSelection: true,
        skipModelRouter: true
      },
      getSecret: currentGetSecret,
      signal: ac.signal
    })

    // Stopped while planning: nothing has been created yet, so create nothing.
    ac.signal.throwIfAborted()
    if (turnPlan.error) {
      upsert({
        ...getBackgroundJob(job.id)!,
        status: 'failed',
        error: turnPlan.error,
        liveStatus: 'Failed',
        agentId: turnPlan.agentId,
        agentName: turnPlan.agentName,
        intent: turnPlan.intent,
        routeReason: turnPlan.reason,
        chatModel: turnPlan.models.chat,
        toolsModel: turnPlan.models.tools,
        routeHistory: pushRoute(getBackgroundJob(job.id)!, {
          at: new Date().toISOString(),
          agentId: turnPlan.agentId,
          agentName: turnPlan.agentName,
          model: turnPlan.models.tools,
          reason: turnPlan.reason,
          kind: 'plan'
        })
      })
      return
    }

    patch(job.id, (j) => ({
      ...j,
      agentId: turnPlan.agentId,
      agentName: turnPlan.agentName,
      intent: turnPlan.intent,
      routeReason: turnPlan.reason,
      chatModel: turnPlan.models.chat,
      toolsModel: turnPlan.models.tools,
      claim: j.claim || `${turnPlan.agentName}: ${j.goal.slice(0, 48)}`,
      liveStatus: j.worktreePath ? `Running · ${turnPlan.agentName}` : 'Preparing worktree…',
      actionLog: [...j.actionLog, turnPlan.reason].slice(-80),
      routeHistory: pushRoute(j, {
        at: new Date().toISOString(),
        agentId: turnPlan.agentId,
        agentName: turnPlan.agentName,
        model: turnPlan.models.tools,
        reason: turnPlan.reason,
        kind: 'plan'
      })
    }))

    let treePath = getBackgroundJob(job.id)?.worktreePath || ''
    let treeBranch = getBackgroundJob(job.id)?.branch || ''
    if (!treePath || !treeBranch) {
      const tree = await addAgentWorktree(
        job.workspacePath,
        job.id,
        settings.backgroundAgents.linkNodeModules
      )
      treePath = tree.path
      treeBranch = tree.branch
      patch(job.id, (j) => ({
        ...j,
        worktreePath: tree.path,
        dependenciesMode: tree.dependenciesMode,
        branch: tree.branch,
        destinationBranch: tree.destinationBranch,
        baseSha: tree.baseSha,
        status: 'running',
        liveStatus: `Running · ${turnPlan.agentName}`
      }))
    } else {
      patch(job.id, (j) => ({
        ...j,
        status: 'running',
        liveStatus: `Running · ${turnPlan.agentName} (shared worktree)`
      }))
    }

    turnPlan.task = job.handoff?.task
      ? childTaskContract(
          job.handoff.task,
          turnPlan,
          job.goal,
          treePath,
          job.id,
          job.handoff.constraints
        )
      : createTaskContract({
          taskId: job.id,
          threadId: job.sourceThreadId,
          workspacePath: treePath,
          text: job.goal,
          plan: turnPlan
        })

    if (!turnPlan.task.contextOrigin && job.sourceThreadId) {
      const sourceProject = turnPlan.task.scope.projectRoot
        ? join(job.workspacePath, relative(treePath, turnPlan.task.scope.projectRoot))
        : null
      const origin = await createContextOrigin(
        {
          sourceRoot: job.workspacePath,
          threadId: job.sourceThreadId,
          projectRoot: sourceProject,
          taskId: job.id
        },
        ac.signal
      )
      if (origin)
        turnPlan.task.contextOrigin = bindContextOrigin(origin, {
          root: treePath,
          projectRoot: turnPlan.task.scope.projectRoot,
          taskId: job.id
        })
    }
    appendTaskEvent(job.id, 'task', turnPlan.task)
    const sender = currentSender
    observedState = new ThreadWorkingStateBuilder(turnPlan.task, `child:${job.id}`)
    let thinkingBuf = ''
    let lastUpsert = 0
    const flushThinking = (force = false) => {
      const now = Date.now()
      if (!force && now - lastUpsert < 250) return
      lastUpsert = now
      const cur = getBackgroundJob(job.id)
      if (!cur) return
      upsert({
        ...cur,
        thinkingTail: thinkingBuf.slice(-MAX_THINKING)
      })
    }

    let incomplete = false
    const count = (kind: RecoveryKind) => [...jobs.values()].reduce((total, other) =>
      total + (rootIdOf(other) === rootIdOf(job) ? other.recoveryCounts?.[kind] ?? 0 : 0), 0)
    const runBudget = new TaskRunBudget(TASK_TREE_LIMITS.steps, {
      reserveStep: () => {
        const current = jobs.get(job.id)
        if (!current || ac.signal.aborted) return false
        const limit = treeOverrun(current)
        if (limit) {
          stopForBudget(limit)
          return false
        }
        return Boolean(patch(job.id, j => ({ ...j, step: j.step + 1 })))
      },
      count,
      reserveRecovery: (kind, limit) => !ac.signal.aborted && count(kind) < limit &&
        Boolean(patch(job.id, j => ({ ...j, recoveryCounts: {
          ...j.recoveryCounts, [kind]: (j.recoveryCounts?.[kind] ?? 0) + 1
        } })))
    })
    for await (const evt of runAgentWithWorkspaceTools({
      runBudget,
      workspacePath: treePath,
      settings,
      model: turnPlan.models.chat,
      messages: job.handoff ? handoffMessages(job.handoff) : [{ role: 'user', content: job.goal }],
      temperature: settings.models.temperature,
      signal: ac.signal,
      getSecret: currentGetSecret,
      mode: job.mode ?? 'agent',
      turnPlan,
      mcp: 'reuse',
      jobId: job.id,
      onDelegate: async (req) => {
        try {
          const child = delegateFromAgent({
            workspacePath: job.workspacePath,
            parentJobId: job.id,
            sourceThreadId: job.sourceThreadId,
            model: turnPlan.models.tools || getBackgroundJob(job.id)?.model || job.model,
            models: { primary: turnPlan.models.primary, fast: turnPlan.models.fast },
            policy: job.modelPolicy ?? turnPlan.modelExecution?.policy,
            agentId: req.agentId,
            goal: req.goal,
            summary: req.summary,
            files: req.files,
            openQuestions: req.openQuestions,
            confidence: req.confidence,
            claim: req.claim,
            handoff: req.handoff
          })
          patch(job.id, (j) => ({
            ...j,
            routeHistory: pushRoute(j, {
              at: new Date().toISOString(),
              agentId: req.agentId,
              model: j.model,
              reason: `Delegated: ${req.goal.slice(0, 80)}`,
              kind: 'delegate'
            })
          }))
          // Kick the queue so children can run while parent awaits
          void pumpQueue()
          return {
            ok: true,
            childJobId: child.id,
            detail: `Spawned ${req.agentId} job ${child.id} (claim: ${child.claim || 'n/a'})`
          }
        } catch (err) {
          return {
            ok: false,
            detail: err instanceof Error ? err.message : String(err)
          }
        }
      },
      onAwaitChildren: (timeoutMs) => awaitChildJobs(job.id, timeoutMs),
      approveCommand: async (kind, command) => {
        const resolved = getResolvedSettings(job.workspacePath)
        const allowed = workspaceAllowedCommands(job.workspacePath)
        const sharedInstall =
          getBackgroundJob(job.id)?.dependenciesMode === 'linked' &&
          /\b(?:npm|pnpm|yarn|bun)\s+(?:i|ci|install|add|uninstall|remove|update|upgrade|rebuild)\b/.test(
            command
          )
        if (
          !sharedInstall &&
          !commandNeedsApproval(resolved, kind, command, allowed, job.workspacePath)
        )
          return true
        if (!sender || sender.isDestroyed()) return false
        patch(job.id, (j) => ({
          ...j,
          waitReason: 'approval',
          liveStatus: `Waiting for approval: ${command.slice(0, 80)}`
        }))
        const decision = await requestCommandApproval(sender, job.id, kind, command, ac.signal, {
          root: treePath,
          policy: sharedInstall ? 'shared dependencies' : resolved.agent.commandApproval,
          canAlwaysAllow: !sharedInstall && resolved.agent.commandApproval !== 'strict'
        })
        if (decision === 'always') {
          addWorkspaceAllowedCommand(job.workspacePath, normalizeCommand(command))
        }
        patch(job.id, (j) => ({
          ...j,
          waitReason: null,
          liveStatus: decision === 'deny' ? 'Command denied' : 'Running…',
          actionLog: [...j.actionLog, `${decision}: ${command.slice(0, 100)}`].slice(-80)
        }))
        return decision !== 'deny'
      },
      approveMcpTool: async (toolName, args) => {
        if (!sender || sender.isDestroyed()) return false
        patch(job.id, (j) => ({
          ...j,
          waitReason: 'approval',
          liveStatus: `Waiting for MCP approval: ${toolName}`
        }))
        const decision = await requestCommandApproval(
          sender,
          job.id,
          'mcp',
          formatMcpApprovalPreview(args),
          ac.signal,
          { toolName, canAlwaysAllow: false }
        )
        patch(job.id, (j) => ({
          ...j,
          waitReason: null,
          liveStatus: decision === 'deny' ? 'MCP call denied' : 'Running…',
          actionLog: [...j.actionLog, `${decision}: MCP ${toolName}`].slice(-80)
        }))
        return decision !== 'deny'
      }
    })) {
      const cur = getBackgroundJob(job.id)
      if (!cur) break
      observedState?.observe(evt)
      if (evt.type === 'evidence' && evt.evidence.ok && evt.evidence.path && sourcePaths.size < 32)
        sourcePaths.add(evt.evidence.path)
      if (evt.type === 'diff' && sourcePaths.size < 32) sourcePaths.add(evt.diff.path)
      if (evt.type === 'answer') {
        upsert({ ...cur, answer: cur.answer + evt.text })
      } else if (evt.type === 'thinking') {
        thinkingBuf += evt.text
        flushThinking()
      } else if (evt.type === 'reasoning') {
        // Model reasoning is shown in chat only; a background job's tail is its tool progress (#573).
      } else if (evt.type === 'evidence') {
        appendTaskEvent(job.id, 'evidence', evt.evidence)
      } else if (evt.type === 'progress') {
        if (evt.incomplete) incomplete = true
        upsert({
          ...cur,
          step: Math.max(cur.step, evt.step),
          actionLog: evt.actionLog,
          filesTouched: evt.filesTouched,
          thinkingTail: thinkingBuf.slice(-MAX_THINKING)
        })
        const limit = treeOverrun(getBackgroundJob(job.id)!)
        if (limit) stopForBudget(limit)
      } else if (evt.type === 'status') {
        upsert({
          ...cur,
          liveStatus: evt.text,
          actionLog: [...cur.actionLog, evt.text].slice(-80)
        })
      } else if (evt.type === 'adapt') {
        upsert({
          ...cur,
          agentId: evt.agentId || cur.agentId,
          agentName: evt.agentName || cur.agentName,
          toolsModel: evt.model || cur.toolsModel,
          model: evt.model || cur.model,
          rerouteCount: evt.kind === 'reroute' ? (cur.rerouteCount || 0) + 1 : cur.rerouteCount,
          liveStatus: evt.reason,
          routeHistory: pushRoute(cur, {
            at: new Date().toISOString(),
            agentId: evt.agentId || cur.agentId,
            agentName: evt.agentName || cur.agentName,
            model: evt.model || cur.model,
            reason: evt.reason,
            kind: evt.kind === 'delegate' ? 'delegate' : evt.kind
          }),
          childIds:
            evt.childJobId && !(cur.childIds || []).includes(evt.childJobId)
              ? [...(cur.childIds || []), evt.childJobId]
              : cur.childIds
        })
      } else if (evt.type === 'tool') {
        const tool: BackgroundJobToolEvent = {
          id: evt.tool.id,
          name: evt.tool.name,
          path: evt.tool.path,
          status: evt.tool.status,
          effect: evt.tool.effect,
          changedResources: evt.tool.changedResources,
          durationMs: evt.tool.durationMs,
          failure: evt.tool.failure,
          detail: evt.tool.detail.slice(0, 500),
          at: new Date().toISOString()
        }
        const recent = [...(cur.recentTools || []).filter((t) => t.id !== tool.id), tool].slice(
          -MAX_TOOLS
        )
        upsert({
          ...cur,
          recentTools: recent,
          liveStatus: `${tool.name}: ${tool.status}`,
          actionLog: [
            ...cur.actionLog,
            `${tool.status === 'error' ? '✗' : tool.status === 'ok' ? '✓' : '…'} ${tool.name}${tool.path ? ` ${tool.path}` : ''}`
          ].slice(-80)
        })
      } else if (evt.type === 'model') {
        upsert({ ...cur, toolsModel: evt.model, model: evt.model })
      }
    }
    await flushTaskLedger(job.id)
    flushThinking(true)
    if (getBackgroundJob(job.id)?.childIds?.length && !ac.signal.aborted) {
      const children = await awaitChildJobs(job.id)
      if (!children.ok) incomplete = true
    }
    const done = getBackgroundJob(job.id)
    if (done && done.status === 'running') {
      upsert({
        ...done,
        status: ac.signal.aborted ? 'stopped' : incomplete ? 'failed' : 'done',
        error: incomplete ? 'The agent stopped before satisfying its task contract.' : undefined,
        ...budgetFields(),
        liveStatus: ac.signal.aborted
          ? 'Stopped'
          : incomplete
            ? 'Incomplete — inspect the remaining work'
            : 'Done — review diff to merge'
      })
    }
    logInfo('Background agent finished', { id: job.id, status: getBackgroundJob(job.id)?.status })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const aborted = err instanceof Error && err.name === 'AbortError'
    const cur = getBackgroundJob(job.id)
    if (cur) {
      upsert({
        ...cur,
        status: aborted ? 'stopped' : 'failed',
        error: aborted ? 'Stopped' : message,
        ...budgetFields(),
        liveStatus: aborted ? 'Stopped' : 'Failed'
      })
    }
    logError('Background agent failed', { id: job.id, error: message })
  } finally {
    clearTimeout(deadline)
    const ended = getBackgroundJob(job.id)
    if (ended && observedState) {
      try {
        const state = observedState.snapshot(ended.status)
        const dependencies = sourcePaths.size
          ? await captureReceiptEvidence(ended.worktreePath, [...sourcePaths])
          : undefined
        const receipt = childOutcome(ended, state, dependencies)
        upsert({ ...ended, outcome: { receipt, dependencies } })
      } catch (error) {
        logError('Child receipt unavailable; outcome remains unverified', {
          id: ended.id,
          error: String(error)
        })
      }
    }
    await flushTaskLedger(job.id)
    aborts.delete(job.id)
    void pumpQueue()
  }
}

let currentSender: WebContents | null = null
let currentGetSecret: (key: string) => string | null = () => null

export function configureBackgroundAgents(options: {
  sender: WebContents | null
  getSecret: (key: string) => string | null
}): void {
  currentSender = options.sender
  currentGetSecret = options.getSecret
}

/** Validate specialist id exists when delegating from chat. */
export function resolveDelegateAgentId(workspacePath: string, agentId: string): string | null {
  const agent = findAgent(workspacePath, agentId.trim())
  return agent?.enabled ? agent.id : null
}
