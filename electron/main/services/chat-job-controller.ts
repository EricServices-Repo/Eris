import { transitionTaskTimeline, isTaskPhaseEvent } from '../../../src/shared/task-timeline'
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { mkdir, open, readdir, rename, unlink } from 'fs/promises'
import { join } from 'path'
import type { ChatJobSnapshot, ChatJobStatus } from '../../../src/shared/chat-jobs'
import { userDataRoot } from './paths'
import { logWarn } from './logger'

const jobs = new Map<string, ChatJobSnapshot>()
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>()
const admissions = new Map<string, Promise<void>>()
const MAX_EVENTS = 240
const MAX_MEMORY = 200
const MAX_DISK = 500
const MAX_AGE_MS = 30 * 86400000
let persistGate: Promise<void> = Promise.resolve()
const root = () => join(userDataRoot(), 'chat-jobs')
const jobPath = (id: string) =>
  join(root(), createHash('sha256').update(id).digest('hex') + '.json')
const latestPath = () => join(root(), 'latest.json')
const threadPath = (workspace: string | null, thread: string | null) =>
  join(
    root(),
    'thread-' +
      createHash('sha256')
        .update(JSON.stringify([workspace, thread]))
        .digest('hex') +
      '.json'
  )
const active = (job: ChatJobSnapshot) => job.status === 'running' || job.status === 'queued'
/**
 * A terminal job is final: later outcomes, chunks or a restart of the same ID are
 * evidence of a late event, never a new state (#303 EX-02).
 */
function late(job: ChatJobSnapshot, channel: string, detail: Record<string, unknown>): void {
  job.lateEvents = (job.lateEvents ?? 0) + 1
  logWarn('Late chat task event ignored', { taskId: job.id, status: job.status, channel })
  if (job.lateEvents > 8) return // bounded: the count still records every one
  job.cursor = (job.cursor ?? job.events.at(-1)?.sequence ?? 0) + 1
  job.events.push({
    sequence: job.cursor,
    at: new Date().toISOString(),
    channel: 'chat:late-event',
    payload: { channel, ...detail }
  })
  if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS)
}

function persistNow(job: ChatJobSnapshot, updateIndexes = true): Promise<void> {
  const snapshot = structuredClone(job)
  const write = persistGate
    .then(async () => {
      await mkdir(root(), { recursive: true })
      const body = JSON.stringify(snapshot)
      for (const path of updateIndexes
        ? [
            jobPath(snapshot.id),
            latestPath(),
            threadPath(snapshot.workspacePath, snapshot.threadId)
          ]
        : [jobPath(snapshot.id)]) {
        const file = await open(`${path}.tmp`, 'w', 0o600)
        try {
          await file.writeFile(
            path === threadPath(snapshot.workspacePath, snapshot.threadId)
              ? JSON.stringify({ id: snapshot.id })
              : body,
            'utf8'
          )
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(`${path}.tmp`, path)
      }
      delete job.persistenceError
    })
    .catch(() => {
      job.persistenceError = 'Task storage is unavailable. Reconnection may not recover this task.'
      logWarn('Chat task persistence failed', { taskId: job.id })
      throw new Error(job.persistenceError)
    })
  persistGate = write.catch(() => undefined)
  return write
}
function persistLater(job: ChatJobSnapshot): void {
  void persistNow(job).catch(() => undefined)
}
function schedulePersist(job: ChatJobSnapshot): void {
  if (persistTimers.has(job.id)) return
  persistTimers.set(
    job.id,
    setTimeout(() => {
      persistTimers.delete(job.id)
      persistLater(job)
    }, 100)
  )
}
function pruneMemory(): void {
  const terminal = [...jobs.values()]
    .filter((job) => !active(job))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  for (const job of terminal.slice(MAX_MEMORY)) jobs.delete(job.id)
}
async function pruneDisk(): Promise<void> {
  const terminal: Array<{ path: string; at: string; id: string; thread: string }> = []
  for (const file of await readdir(root())) {
    if (!/^[a-f0-9]{64}\.json$/.test(file)) continue
    const path = join(root(), file)
    try {
      const job = JSON.parse(readFileSync(path, 'utf8')) as ChatJobSnapshot
      if (active(job) && !jobs.has(job.id)) {
        job.status = 'stopped'
        job.statusText = 'Stopped when Eris closed'
        await persistNow(job, false)
      }
      if (!active(job))
        terminal.push({
          path,
          at: job.updatedAt,
          id: job.id,
          thread: threadPath(job.workspacePath, job.threadId)
        })
    } catch {
      /* malformed records do not authorize deletion */
    }
  }
  terminal.sort((a, b) => b.at.localeCompare(a.at))
  for (const [index, record] of terminal.entries()) {
    if (index >= MAX_DISK || Date.parse(record.at) < Date.now() - MAX_AGE_MS) {
      await unlink(record.path)
      try {
        if (JSON.parse(readFileSync(record.thread, 'utf8')).id === record.id)
          await unlink(record.thread)
      } catch {
        /* already pruned or a newer task owns this thread */
      }
    }
  }
}
export function startChatJob(
  input: {
    id: string
    workspacePath: string | null
    threadId: string | null
    goal: string
    submissionDigest?: string
  },
  persist = true
): ChatJobSnapshot {
  const now = new Date().toISOString()
  const job: ChatJobSnapshot = {
    ...input,
    status: 'running',
    statusText: 'Planning…',
    answer: '',
    model: null,
    startedAt: now,
    updatedAt: now,
    events: []
  }
  jobs.set(job.id, job)
  pruneMemory()
  if (persist) persistLater(job)
  return job
}
/** Admission is durable before the caller may start inference or execute effects. */
export async function admitChatJob(input: {
  id: string
  workspacePath: string | null
  threadId: string | null
  goal: string
  submissionDigest: string
}): Promise<{ duplicate: boolean; job: ChatJobSnapshot }> {
  const existing = getChatJob(input.id)
  if (existing) {
    if (existing.submissionDigest !== input.submissionDigest)
      throw new Error('Request ID conflict: use a new ID for different content.')
    await admissions.get(input.id)
    return { duplicate: true, job: getChatJob(input.id)! }
  }
  const job = startChatJob(input, false)
  job.status = 'queued'
  job.statusText = 'Queued'
  job.timeline = transitionTaskTimeline(job.id, undefined, { phase: 'queued', source: 'admission' })
  const write = persistNow(job)
  admissions.set(job.id, write)
  try {
    await write
  } catch (error) {
    jobs.delete(job.id)
    throw error
  } finally {
    admissions.delete(job.id)
  }
  void pruneDisk().catch(() => logWarn('Chat task retention cleanup failed'))
  return { duplicate: false, job: structuredClone(job) }
}
export function markChatJobRunning(id: string): void {
  const job = jobs.get(id)
  if (job && !active(job)) {
    late(job, 'running', {})
    persistLater(job)
    return
  }
  if (job) {
    job.status = 'running'
    job.timeline = transitionTaskTimeline(id, job.timeline, {
      phase: 'admitted',
      source: 'foreground'
    })
    job.statusText = 'Planning…'
    job.updatedAt = new Date().toISOString()
    persistLater(job)
  }
}
/** True once the job reached a terminal status; unknown jobs are not terminal. */
export function isChatJobTerminal(id: string): boolean {
  const job = jobs.get(id)
  return Boolean(job && !active(job))
}
/**
 * Records one observation. Returns false for a late event on a terminal job: it was
 * recorded as late (or dropped) and must not reach the renderer either.
 */
export function recordChatJobEvent(
  id: string,
  channel: string,
  payload: Record<string, unknown>
): boolean {
  const job = jobs.get(id)
  if (!job) return true
  if (!active(job)) {
    // Observations after the end (a straggling chunk, status or a second outcome)
    // must not rewrite the recorded answer, model or status line.
    // Thinking and phase updates carry nothing to keep; the timeline is already final.
    if (
      channel !== 'chat:thinking' &&
      channel !== 'chat:reasoning' &&
      channel !== 'chat:phase' &&
      channel !== 'chat:progress'
    ) {
      late(job, channel, {})
      schedulePersist(job)
    }
    return false
  }
  job.updatedAt = new Date().toISOString()
  if (channel === 'chat:phase' && isTaskPhaseEvent(payload))
    job.timeline = transitionTaskTimeline(id, job.timeline, payload)
  if (channel === 'chat:tool' && payload.tool && typeof payload.tool === 'object') {
    const tool = payload.tool as { status?: string }
    if (tool.status === 'running')
      job.timeline = transitionTaskTimeline(id, job.timeline, {
        phase: 'tool',
        source: 'tool-event',
        reason: 'Workspace tool running'
      })
  }
  if (channel === 'chat:approval-request' || channel === 'chat:question-request')
    job.timeline = transitionTaskTimeline(id, job.timeline, {
      phase: 'approval',
      source: 'approval',
      reason: 'A response from you is required'
    })
  if (channel === 'chat:approval-resolved' || channel === 'chat:question-resolved')
    job.timeline = transitionTaskTimeline(id, job.timeline, {
      phase: 'integrating',
      source: 'approval',
      reason: 'Your response was received'
    })
  if (channel === 'chat:answer' || channel === 'chat:reasoning' || channel === 'chat:thinking')
    job.streamSequence = (job.streamSequence ?? 0) + 1
  if (channel === 'chat:answer') {
    const chunk = typeof payload.chunk === 'string' ? payload.chunk : ''
    job.answer = payload.replace ? chunk : job.answer + chunk
  } else if (channel === 'chat:status')
    job.statusText = typeof payload.text === 'string' ? payload.text : job.statusText
  else if (channel === 'chat:model')
    job.model = typeof payload.model === 'string' ? payload.model : job.model
  // Streamed text is not an event: the answer is kept above, thinking and reasoning
  // are display-only and would crowd real events out of the bounded log.
  if (
    channel !== 'chat:thinking' &&
    channel !== 'chat:reasoning' &&
    channel !== 'chat:answer' &&
    channel !== 'chat:progress'
  ) {
    job.cursor = (job.cursor ?? job.events.at(-1)?.sequence ?? 0) + 1
    job.events.push({ sequence: job.cursor, at: job.updatedAt, channel, payload })
    if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS)
  }
  schedulePersist(job)
  return true
}
/** Persist the exact reply before crossing the job-file / SQLite boundary. */
export async function stageChatReply(id: string, intent: NonNullable<ChatJobSnapshot['pendingReply']>) {
  const job = jobs.get(id)
  if (!job || !job.threadId || !active(job)) throw new Error('Chat task is no longer active')
  job.pendingReply = structuredClone(intent)
  if (intent.outcome) await persistNow(job)
  else await persistNow(job).catch(() => undefined)
}

export async function recoverChatReply(
  snapshot: ChatJobSnapshot,
  append: typeof import('./chats').appendChatMessage
): Promise<ChatJobSnapshot> {
  const job = jobs.get(snapshot.id)
  const intent = job?.pendingReply
  if (!job || !intent || !job.threadId || !['stopped', 'failed'].includes(job.status) ||
      job.workspacePath !== snapshot.workspacePath || job.threadId !== snapshot.threadId)
    return snapshot
  const { reply, userSequence, userCreatedAt } = intent
  try {
    if (intent.version !== 1 || reply.id !== job.id + ':assistant' ||
        reply.contextResult?.taskId !== job.id || reply.role !== 'assistant' ||
        !Number.isSafeInteger(userSequence) || userSequence < 1 || !Number.isFinite(userCreatedAt))
      throw new Error('Invalid reply journal')
    const outcome = intent.outcome
    if (outcome && (outcome.task.taskId !== job.id || outcome.task.threadId !== job.threadId ||
        outcome.task.revision !== outcome.revision || !outcome.task.result ||
        outcome.terminal !== reply.contextResult.terminal ||
        !['done', 'stopped', 'incomplete'].includes(outcome.terminal)))
      throw new Error('Invalid task outcome revision')
    const store = outcome ? await import('./task-store') : undefined
    const assertCurrent = () => {
      if (!outcome || !store) return
      const current = store.previousTask(outcome.task.scope.workspaceRoot, job.threadId)
      if (current?.taskId !== job.id || current.revision > outcome.revision)
        throw new Error('Stale task revision')
    }
    assertCurrent()
    const saved = await append(job.workspacePath, job.threadId, reply, undefined,
      { sequence: userSequence, createdAt: userCreatedAt })
    const canonical = saved.messages.find(m => m.id === reply.id && m.role === 'assistant')
    if (!canonical) throw new Error('Reply is outside the current conversation')
    assertCurrent()
    if (outcome && store) store.saveTask(outcome.task)
    if (job.pendingReply === intent) {
      const status = outcome?.terminal ?? 'stopped'
      const next = structuredClone(job)
      next.status = status
      next.statusText = status === 'done' ? 'Done' : status === 'incomplete' ? 'Incomplete' : 'Stopped'
      if (outcome) next.timeline = transitionTaskTimeline(job.id, undefined, { phase: status, source: 'recovery' })
      delete next.pendingReply
      next.cursor = (job.cursor ?? job.events.at(-1)?.sequence ?? 0) + 1
      next.events = next.events.filter(event => event.channel !== 'chat:error' && event.channel !== 'chat:done')
      next.events.push({ sequence: next.cursor, at: new Date().toISOString(), channel: 'chat:done',
        payload: { requestId: job.id, aborted: status === 'stopped', incomplete: status === 'incomplete', reply: canonical } })
      if (next.events.length > MAX_EVENTS) next.events.shift()
      await persistNow(next, false)
      Object.assign(job, next)
      delete job.pendingReply
      delete job.persistenceError
    }
    return structuredClone(job)
  } catch {
    return { ...snapshot, persistenceError: 'The interrupted reply could not be restored. Check the conversation and local storage.' }
  }
}

export function finishChatJob(id: string, status: ChatJobStatus): void {
  const job = jobs.get(id)
  if (!job) return
  if (!active(job)) {
    if (job.status !== status) {
      late(job, 'terminal', { status })
      persistLater(job)
    }
    return
  }
  if (status !== 'failed' || !job.pendingReply?.outcome) delete job.pendingReply
  job.status = status
  if (status !== 'running' && status !== 'queued')
    job.timeline = transitionTaskTimeline(id, job.timeline, {
      phase: status,
      source: 'terminal',
      reason:
        status === 'failed'
          ? (job.timeline?.lastFailure?.origin ?? 'Unclassified task error')
          : undefined
    })
  job.statusText =
    status === 'done'
      ? 'Done'
      : status === 'stopped'
        ? 'Stopped'
        : status === 'incomplete'
          ? 'Incomplete'
          : 'Failed'
  job.updatedAt = new Date().toISOString()
  const timer = persistTimers.get(id)
  if (timer) clearTimeout(timer)
  persistTimers.delete(id)
  persistLater(job)
  pruneMemory()
}
function recovered(job: ChatJobSnapshot): ChatJobSnapshot {
  if (active(job)) {
    job.status = 'stopped'
    job.statusText = 'Stopped when Eris closed'
    job.timeline = transitionTaskTimeline(job.id, job.timeline, {
      phase: 'stopped',
      at: Date.parse(job.updatedAt),
      source: 'recovery',
      reason: 'Interrupted when the application closed; effects are not replayed'
    })
    job.updatedAt = new Date().toISOString()
    // Reopening an older task must not replace the latest task indexes.
    void persistNow(job, false).catch(() => undefined)
  }
  jobs.set(job.id, job)
  return structuredClone(job)
}
/** Never send full transcripts or approval tokens in the activity list. */
export function listChatActivity(workspacePath: string | null) {
  return [...jobs.values()]
    .filter((job) => job.workspacePath === workspacePath)
    .sort((a, b) => Number(active(b)) - Number(active(a)) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 50)
    .map(
      ({
        id,
        threadId,
        goal,
        status,
        statusText,
        updatedAt,
        model,
        startedAt,
        workspacePath,
        timeline
      }) => ({
        model,
        startedAt,
        workspacePath,
        blocker: timeline?.current.blockedBy,
        queue: timeline?.current.queuePosition,
        id,
        threadId,
        goal: goal.slice(0, 240),
        status,
        statusText: statusText?.slice(0, 240) ?? null,
        updatedAt
      })
    )
}
export function getLatestChatJob(
  workspacePath?: string | null,
  threadId?: string | null
): ChatJobSnapshot | null {
  const match = (job: ChatJobSnapshot) =>
    (workspacePath === undefined || job.workspacePath === workspacePath) &&
    (threadId === undefined || job.threadId === threadId)
  const memory = [...jobs.values()]
    .filter(match)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  if (memory) return structuredClone(memory)
  try {
    const path =
      workspacePath !== undefined && threadId !== undefined
        ? threadPath(workspacePath, threadId)
        : latestPath()
    const value = JSON.parse(readFileSync(path, 'utf8'))
    const job = getChatJob(value.id) ?? (value.status ? (value as ChatJobSnapshot) : null)
    if (!job || (!active(job) && Date.parse(job.updatedAt) < Date.now() - MAX_AGE_MS)) return null
    return match(job) ? (jobs.has(job.id) ? structuredClone(job) : recovered(job)) : null
  } catch {
    return null
  }
}
export function getChatJob(id: string): ChatJobSnapshot | null {
  const memory = jobs.get(id)
  if (memory) return structuredClone(memory)
  const legacy = join(root(), `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)
  for (const path of [jobPath(id), legacy]) {
    try {
      const job = JSON.parse(readFileSync(path, 'utf8')) as ChatJobSnapshot
      if (job.id === id) return recovered(job)
    } catch {
      /* try legacy location */
    }
  }
  return null
}
export async function flushChatJobs(): Promise<void> {
  for (const [id, timer] of persistTimers) {
    clearTimeout(timer)
    const job = jobs.get(id)
    if (job) persistLater(job)
  }
  persistTimers.clear()
  await persistGate
}

export function chatStreamSequence(id: string) {
  return jobs.get(id)?.streamSequence
}

export function chatEventSequence(id: string) {
  return jobs.get(id)?.cursor
}
