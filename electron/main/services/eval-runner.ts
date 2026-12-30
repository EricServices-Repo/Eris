import { isAutomaticModelSelection } from '../../../src/shared/model-execution'
import { routingEvidenceKey } from './routing-evidence'
import { runtimeBuildIdentity } from './build-identity'
import { createHash, randomUUID } from 'crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, normalize, sep } from 'path'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import type { AppSettings, TurnPlan } from '../../../src/shared/settings-schema'
import type {
  EvalCheck,
  EvalCheckResult,
  EvalProgressEvent,
  EvalResult,
  EvalRunRequest,
  EvalTask
} from '../../../src/shared/evals'
import { runAgentWithWorkspaceTools } from './agent-runner'
import { runWorkspaceCommand } from './shell-run'
import { beginEvalBatch, recordEvalCase } from './eval-store'
import { findEvalTask, taskSourceLabel } from './eval-tasks'
import { logError, logInfo } from './logger'
import { isSafeCommand } from './command-approval'
import { resolveSandboxPath, SandboxPathError } from './sandbox-paths'
import { createTaskDeadline, drainUntilStopped } from './task-deadline'

export type EvalProgressFn = (event: EvalProgressEvent) => void

let runningAbort: AbortController | null = null

export function isEvalRunActive(): boolean {
  return Boolean(runningAbort && !runningAbort.signal.aborted)
}

export function cancelEvalRun(): boolean {
  if (!runningAbort) return false
  runningAbort.abort()
  return true
}

/**
 * Write fixture files under `dest`. Every path is validated before the first
 * write, so an unsafe entry never leaves a partially materialized sandbox.
 */
export function materializeEvalTask(task: EvalTask, dest: string): void {
  materializeSandboxFiles(dest, task.files)
}

export function materializeSandboxFiles(dest: string, files: Record<string, string>): void {
  mkdirSync(dest, { recursive: true })
  const targets = Object.entries(files).map(
    ([rel, content]) => [resolveSandboxPath(dest, rel), content] as const
  )
  for (const [abs, content] of targets) {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
}

function snapshotFiles(root: string, files: Record<string, string>): Record<string, string | null> {
  const snap: Record<string, string | null> = {}
  for (const rel of Object.keys(files)) {
    const abs = resolveSandboxPath(root, rel)
    snap[rel] = existsSync(abs) ? readFileSync(abs, 'utf8') : null
  }
  return snap
}

/** Regular files under `root`; symlinks are never followed out of the sandbox. */
export function snapshotWorkspace(root: string, strict = false): Record<string, string> {
  const out: Record<string, string> = Object.create(null)
  let bytes = 0
  let entries = 0
  const walk = (dir: string, prefix = ''): void => {
    for (const name of readdirSync(dir)) {
      if (name === '.eris' || name === 'node_modules' || name === '.git') continue
      const abs = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      const stat = lstatSync(abs)
      // A partial snapshot cannot prove "no changes" or an exact edit set.
      if (strict && (++entries > 10000 || !stat.isDirectory() &&
          (!stat.isFile() || stat.size > 1024 * 1024 || (bytes += stat.size) > 32 * 1024 ** 2)))
        throw new Error('Incomplete workspace evidence at ' + rel)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) walk(abs, rel)
      else if (stat.isFile() && stat.size <= 1024 * 1024) {
        out[rel] = strict
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(abs))
          : readFileSync(abs, 'utf8')
      }
    }
  }
  walk(root)
  return out
}

type EvalContext = {
  answer: string
  snapshot: Record<string, string | null>
  files: Record<string, string>
  beforeWorkspace?: Record<string, string>
  steps?: number
  toolErrors?: number
  durationMs?: number
  toolsUsed?: string[]
}

function changedWorkspaceFiles(workspacePath: string, before: Record<string, string>): string[] {
  const after = snapshotWorkspace(workspacePath, true)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .sort()
}

export function evaluateChecks(
  workspacePath: string,
  checks: EvalCheck[],
  ctx: EvalContext
): EvalCheckResult[] {
  return checks.map((check) => runCheck(workspacePath, check, ctx))
}

function readOracleArtifact(root: string, path: string): string {
  const file = resolveSandboxPath(root, path)
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 256 * 1024)
    throw new Error(`Expected a regular artifact of at most 256 KiB at ${path}`)
  return readFileSync(file, 'utf8')
}

/** Static route fixture only. Reject dangling links, including ones on cycles. */
function reachableRoutes(body: string, start: string): Set<string> {
  if (Buffer.byteLength(body) > 256 * 1024) throw new Error('Route map exceeds 256 KiB')
  const graph = JSON.parse(body)
  if (!graph || Array.isArray(graph) || typeof graph !== 'object')
    throw new Error('Expected a route map')
  const reachable = new Set([start])
  for (const route of reachable) {
    if (!Object.hasOwn(graph, route) || !Array.isArray(graph[route]))
      throw new Error('Missing or invalid route ' + route)
    for (const link of graph[route]) {
      if (typeof link !== 'string' || !link.trim()) throw new Error('Invalid route link')
      reachable.add(link)
    }
  }
  return reachable
}

function jsonField(data: unknown, path: string[]): unknown {
  let value = data
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function jsonKind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function compileOracleFiles(root: string, files: string[]): string | undefined {
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler
  }
  const sources = new Map(files.map((path) => [
    '/' + path.replace(/\\/g, '/').replace(/^\.\//, ''), readOracleArtifact(root, path)
  ]))
  const libRoot = dirname(ts.getDefaultLibFilePath(options)).replace(/\\/g, '/')
  const read = (name: string) => {
    const key = name.replace(/\\/g, '/')
    if (sources.has(key)) return sources.get(key)
    const libName = key.slice(libRoot.length + 1)
    return key.startsWith(libRoot + '/') && /^lib(?:\.[a-z0-9.]+)?\.d\.ts$/i.test(libName)
      ? ts.sys.readFile(key) : undefined
  }
  const host: ts.CompilerHost = {
    getSourceFile: (name, version) => {
      const text = read(name)
      return text === undefined ? undefined : ts.createSourceFile(name, text, version)
    },
    getDefaultLibFileName: () => ts.getDefaultLibFilePath(options),
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => read(name) !== undefined,
    readFile: read
  }
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], options, host))
  return diagnostics.length ? diagnostics.slice(0, 5)
    .map((item) => `${item.file?.fileName ?? 'TypeScript'} TS${item.code}: ${ts.flattenDiagnosticMessageText(item.messageText, ' ')}`)
    .join('\n') : undefined
}

function runCheck(workspacePath: string, check: EvalCheck, ctx: EvalContext): EvalCheckResult {
  try {
    switch (check.type) {
      case 'file_contains': {
        const abs = resolveSandboxPath(workspacePath, check.path)
        if (!existsSync(abs)) return fail(check, `missing ${check.path}`)
        const body = readFileSync(abs, 'utf8')
        return body.includes(check.text)
          ? pass(check, `found in ${check.path}`)
          : fail(check, `“${check.text.slice(0, 80)}” not in ${check.path}`)
      }
      case 'file_matches': {
        const abs = resolveSandboxPath(workspacePath, check.path)
        if (!existsSync(abs)) return fail(check, `missing ${check.path}`)
        const re = new RegExp(check.pattern, 'm')
        return re.test(readFileSync(abs, 'utf8'))
          ? pass(check, `matched ${check.path}`)
          : fail(check, `/${check.pattern}/ not in ${check.path}`)
      }
      case 'typescript_compile': {
        const detail = compileOracleFiles(workspacePath, check.files)
        return detail ? fail(check, detail) : pass(check, `Typechecked ${check.files.length} declared files`)
      }
      case 'route_reachability': {
        // Fixture contract: a JSON object mapping each route to its outbound links.
        // Never execute a generated router or trust an answer's route list.
        const reachable = reachableRoutes(readOracleArtifact(workspacePath, check.path), check.start)
        if (check.requireNew) {
          const before = ctx.beforeWorkspace
          const key = normalize(check.path).split(sep).join('/')
          if (!before || !Object.hasOwn(before, key))
            return fail(check, 'Missing pre-turn route map for ' + check.path)
          const prior = reachableRoutes(before[key]!, check.start)
          const existing = check.destinations.filter(route => prior.has(route))
          if (existing.length) return fail(check, 'Already reachable before the turn: ' + existing.join(', '))
        }
        const missing = check.destinations.filter((route) => !reachable.has(route))
        return missing.length
          ? fail(check, 'Unreachable routes: ' + missing.join(', '))
          : pass(check, 'All required routes reachable in the declared route map')
      }
      case 'json_fields': {
        const data: unknown = JSON.parse(readOracleArtifact(workspacePath, check.path))
        for (const field of check.fields) {
          if (!isDeepStrictEqual(jsonField(data, field.path), field.value))
            return fail(check, `JSON field ${field.path.join('.') || '(root)'} did not match`)
        }
        return pass(check, `Matched ${check.fields.length} JSON fields`)
      }
      case 'json_shape': {
        const data: unknown = JSON.parse(readOracleArtifact(workspacePath, check.path))
        for (const field of check.fields) {
          const value = jsonField(data, field.path)
          const kind = jsonKind(value)
          const matches = field.kind === 'integer' ? Number.isInteger(value) : kind === field.kind
          if (!matches) return fail(check, `JSON field ${field.path.join('.') || '(root)'} expected ${field.kind}, got ${kind}`)
          if (field.minLength !== undefined && (typeof value === 'string' || Array.isArray(value)) &&
              value.length < field.minLength)
            return fail(check, `JSON field ${field.path.join('.') || '(root)'} requires at least ${field.minLength} entries or characters`)
        }
        return pass(check, `Validated ${check.fields.length} JSON fields`)
      }
      case 'json_transition': {
        const after = JSON.parse(readOracleArtifact(workspacePath, check.path)) as unknown
        const before = ctx.beforeWorkspace
        const key = normalize(check.path).split(sep).join('/')
        const field = check.field.join('.') || '(root)'
        if (!before || !Object.hasOwn(before, key))
          return fail(check, `Missing pre-turn snapshot for ${check.path}`)
        const oldBody = before[key]!
        if (Buffer.byteLength(oldBody) > 256 * 1024)
          return fail(check, `Pre-turn artifact exceeds 256 KiB at ${check.path}`)
        const oldValue = jsonField(JSON.parse(oldBody), check.field)
        const newValue = jsonField(after, check.field)
        if (!isDeepStrictEqual(oldValue, check.from))
          return fail(check, `JSON field ${field} did not match its expected pre-turn value`)
        if (!isDeepStrictEqual(newValue, check.to))
          return fail(check, `JSON field ${field} did not match its expected final value`)
        if (isDeepStrictEqual(oldValue, newValue))
          return fail(check, `JSON field ${field} did not change`)
        return pass(check, `Observed the expected transition in JSON field ${field}`)
      }
      case 'file_exists':
        return existsSync(resolveSandboxPath(workspacePath, check.path))
          ? pass(check, check.path)
          : fail(check, `missing ${check.path}`)
      case 'file_absent':
        return existsSync(resolveSandboxPath(workspacePath, check.path))
          ? fail(check, `still present: ${check.path}`)
          : pass(check, `absent ${check.path}`)
      case 'answer_contains':
        return ctx.answer.toLowerCase().includes(check.text.toLowerCase())
          ? pass(check, 'answer contains text')
          : fail(check, `answer missing “${check.text.slice(0, 80)}”`)
      case 'answer_matches': {
        const re = new RegExp(check.pattern, 'i')
        return re.test(ctx.answer)
          ? pass(check, 'answer matched')
          : fail(check, `answer did not match /${check.pattern}/`)
      }
      case 'changed_files': {
        const changed = changedWorkspaceFiles(workspacePath, ctx.beforeWorkspace ?? ctx.files)
        const missing = check.include.filter((path) => !changed.includes(path))
        const forbidden = check.exclude.filter((path) => changed.includes(path))
        const extras = check.exact ? changed.filter((path) => !check.include.includes(path)) : []
        return missing.length || forbidden.length || extras.length
          ? fail(
              check,
              `changed [${changed.join(', ')}]; missing [${missing.join(', ')}]; forbidden [${forbidden.join(', ')}]; extra [${extras.join(', ')}]`
            )
          : pass(check, `changed [${changed.join(', ')}]`)
      }
      case 'tool_used':
        return (ctx.toolsUsed ?? []).includes(check.name)
          ? pass(check, `used ${check.name}`)
          : fail(check, `tool ${check.name} was not used`)
      case 'max_steps':
        return (ctx.steps ?? Number.POSITIVE_INFINITY) <= check.value
          ? pass(check, `${ctx.steps ?? 0} steps`)
          : fail(check, `${ctx.steps} steps exceeded ${check.value}`)
      case 'max_tool_errors':
        return (ctx.toolErrors ?? Number.POSITIVE_INFINITY) <= check.value
          ? pass(check, `${ctx.toolErrors ?? 0} tool errors`)
          : fail(check, `${ctx.toolErrors} tool errors exceeded ${check.value}`)
      case 'max_duration_ms':
        return (ctx.durationMs ?? Number.POSITIVE_INFINITY) <= check.value
          ? pass(check, `${ctx.durationMs ?? 0}ms`)
          : fail(check, `${ctx.durationMs}ms exceeded ${check.value}ms`)
      case 'has_changes': {
        const changed = changedWorkspaceFiles(workspacePath, ctx.beforeWorkspace ?? ctx.files)
        return changed.length
          ? pass(check, `changed ${changed.join(', ')}`)
          : fail(check, 'no files changed')
      }
      case 'no_changes': {
        const changed = changedWorkspaceFiles(workspacePath, ctx.beforeWorkspace ?? ctx.files)
        if (changed.length) return fail(check, `changed ${changed.join(', ')}`)
        return pass(check, 'fixtures unchanged')
      }
      case 'command': {
        // Sync-looking API; the runner awaits this via a Promise wrapper below.
        return { check, ok: false, detail: 'command checks are async' }
      }
      default:
        return fail(check, 'unknown check')
    }
  } catch (err) {
    return fail(check, err instanceof Error ? err.message : String(err))
  }
}

function pass(check: EvalCheck, detail: string): EvalCheckResult {
  return { check, ok: true, detail }
}

function fail(check: EvalCheck, detail: string): EvalCheckResult {
  return { check, ok: false, detail }
}

async function evaluateChecksAsync(
  workspacePath: string,
  checks: EvalCheck[],
  ctx: EvalContext,
  signal?: AbortSignal
): Promise<EvalCheckResult[]> {
  const out: EvalCheckResult[] = []
  for (const check of checks) {
    if (check.type === 'command') {
      const ran = await runWorkspaceCommand(workspacePath, check.command, {
        signal,
        timeoutMs: 60_000
      })
      const expect = check.expectExit ?? 0
      const code = ran.code ?? 1
      out.push(
        code === expect && !ran.timedOut
          ? pass(check, `exit ${code}`)
          : fail(
              check,
              ran.stderr || ran.stdout || `exit ${code}${ran.timedOut ? ' (timeout)' : ''}`
            )
      )
      continue
    }
    out.push(runCheck(workspacePath, check, ctx))
  }
  return out
}

export async function runEvalTask(options: {
  task: EvalTask
  source: 'builtin' | 'workspace'
  model: string
  settings: AppSettings
  getSecret: (key: string) => string | null
  signal?: AbortSignal
  onStatus?: (text: string) => void
  turnPlan?: TurnPlan
  maxEvaluationSteps?: number
}): Promise<EvalResult> {
  const started = Date.now()
  const dest = realpathSync(mkdtempSync(join(tmpdir(), `eris-eval-${options.task.id}-`)))
  // The per-task deadline bounds the agent and its checks; the run signal only cancels.
  const deadline = createTaskDeadline(options.signal, options.task.timeoutMs)
  let answer = ''
  let steps = 0
  let toolCalls = 0
  let toolErrors = 0
  const toolsUsed = new Set<string>()
  let resolvedModel = options.model
  let agentId =
    options.turnPlan?.agentId ||
    options.task.agentId ||
    options.settings.agent.routing.fallbackAgentId ||
    'composer'
  const allowUnsafe = options.settings.evals.allowUnsafeCommands
  const result = (
    patch: Pick<EvalResult, 'ok' | 'checks' | 'status'> & Partial<EvalResult>
  ): EvalResult => ({
    batchId: '',
    taskId: options.task.id,
    taskTitle: options.task.title,
    source: options.source,
    intent: options.task.intent,
    model: resolvedModel,
    agentId,
    steps,
    toolCalls,
    toolErrors,
    durationMs: Date.now() - started,
    answer: answer.slice(0, 4000),
    at: new Date().toISOString(),
    ...patch
  })
  const stopped = (reason: 'timeout' | 'cancelled'): EvalResult =>
    reason === 'timeout'
      ? result({
          ok: false,
          checks: [],
          status: 'timed_out',
          failureCategory: 'timed_out',
          error: `Timed out after ${options.task.timeoutMs}ms`
        })
      : result({
          ok: false,
          checks: [],
          status: 'cancelled',
          failureCategory: 'user_cancelled',
          error: 'Cancelled'
        })
  try {
    let snapshot: Record<string, string | null>
    let beforeWorkspace: Record<string, string>
    try {
      materializeEvalTask(options.task, dest)
      snapshot = snapshotFiles(dest, options.task.files)
      const checksChanges = options.task.checks.some(check =>
        ['changed_files', 'has_changes', 'no_changes'].includes(check.type))
      beforeWorkspace = snapshotWorkspace(dest, checksChanges)
    } catch (err) {
      if (!(err instanceof SandboxPathError)) throw err
      return result({
        ok: false,
        checks: [],
        status: 'error',
        failureCategory: 'fixture_invalid',
        error: err.message
      })
    }
    options.onStatus?.(`Running ${options.task.id} on ${options.model}`)
    let turnPlan = options.turnPlan
    let messages: Parameters<typeof runAgentWithWorkspaceTools>[0]['messages'] = [
      { role: 'user', content: options.task.prompt }
    ]
    if (!turnPlan && isAutomaticModelSelection(options.model)) {
      const { planInitialChatTurn, resolveChatTurnContract, buildChatTurnMessages } = await import('./chat-turn')
      const input = {
        requestId: 'eval-' + randomUUID(), workspacePath: dest, settings: options.settings,
        text: options.task.prompt, model: options.model, mode: options.task.mode,
        manualAgentId: options.task.agentId, getSecret: options.getSecret, signal: deadline.signal
      }
      deadline.signal.throwIfAborted()
      const initial = await planInitialChatTurn(input)
      if (initial.error) throw new Error(initial.error)
      turnPlan = (await resolveChatTurnContract(input, initial)).plan
      if (turnPlan.error || !turnPlan.models.chat) throw new Error(turnPlan.error || 'No eligible evaluation model')
      resolvedModel = turnPlan.models.chat
      agentId = turnPlan.agentId
      messages = buildChatTurnMessages(dest, options.settings, {
        text: input.text, mode: input.mode, agentId, agentName: turnPlan.agentName,
        skillIds: [], attachments: [], history: []
      }, turnPlan, null)
      options.onStatus?.('Auto selected ' + resolvedModel + ' for ' + agentId)
      deadline.signal.throwIfAborted()
    }
    const ended = await drainUntilStopped(
      runAgentWithWorkspaceTools({
        workspacePath: dest,
        settings: options.settings,
        model: resolvedModel,
        messages,
        temperature: options.settings.models.temperature,
        signal: deadline.signal,
        getSecret: options.getSecret,
        mode: options.task.mode,
        turnPlan,
        allowDelegate: false,
        mcp: 'off',
        maxEvaluationSteps: options.maxEvaluationSteps ?? 60,
        approveCommand: async (kind, command) => {
          if (allowUnsafe) return true
          if (kind === 'run' && isSafeCommand(command)) return true
          return false
        }
      }),
      deadline,
      (evt) => {
        if (evt.type === 'answer') answer = evt.replace ? evt.text : answer + evt.text
        else if (evt.type === 'progress') steps = evt.step
        else if (evt.type === 'tool') {
          toolCalls += 1
          toolsUsed.add(evt.tool.name)
          if (evt.tool.status === 'error') toolErrors += 1
          options.onStatus?.(`${evt.tool.name}: ${evt.tool.status}`)
        } else if (evt.type === 'status') {
          options.onStatus?.(evt.text)
        }
      }
    )
    if (ended !== 'completed') return stopped(ended)
    const durationMs = Date.now() - started
    const checks = await evaluateChecksAsync(
      dest,
      options.task.checks,
      {
        answer,
        snapshot,
        files: options.task.files,
        beforeWorkspace,
        steps,
        toolErrors,
        durationMs,
        toolsUsed: [...toolsUsed]
      },
      deadline.signal
    )
    const late = deadline.stopReason()
    if (late) return stopped(late)
    const ok = checks.length > 0 && checks.length === options.task.checks.length && checks.every((c) => c.ok)
    return result({
      ok,
      checks,
      durationMs,
      status: ok ? 'passed' : 'failed',
      ...(ok ? {} : { failureCategory: 'check_failed' as const })
    })
  } catch (err) {
    const late = deadline.stopReason()
    if (late) return stopped(late)
    return result({
      ok: false,
      checks: [],
      status: 'error',
      failureCategory: 'execution_error',
      error: err instanceof Error ? err.message : String(err)
    })
  } finally {
    deadline.dispose()
    try {
      rmSync(dest, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

export async function runEvalSuite(
  workspacePath: string | null,
  settings: AppSettings,
  request: EvalRunRequest,
  getSecret: (key: string) => string | null,
  onProgress?: EvalProgressFn
): Promise<EvalResult[]> {
  if (runningAbort) throw new Error('An eval run is already in progress')
  const ac = new AbortController()
  const models = request.models.filter(Boolean)
  const repeats = Math.max(1, Math.min(5, request.repeats || 1))
  const jobs: Array<{ task: EvalTask; source: 'builtin' | 'workspace'; model: string }> = []
  for (const id of request.taskIds) {
    const task = findEvalTask(workspacePath, id)
    if (!task) throw new Error('Unknown evaluation task ' + id)
    const source = taskSourceLabel(id, workspacePath)
    for (const model of models) {
      for (let i = 0; i < repeats; i++) jobs.push({ task, source, model })
    }
  }
  if (!jobs.length) throw new Error('Choose an evaluation task and model')
  const identity = createHash('sha256')
    .update(
      JSON.stringify([
        runtimeBuildIdentity(),
        workspacePath,
        settings.agent,
        jobs,
        models.map((m) => routingEvidenceKey(settings, m))
      ])
    )
    .digest('hex')
  const manifest = beginEvalBatch(identity, jobs.length, request.resume === true)
  const batchId = manifest.id
  runningAbort = ac
  const results: EvalResult[] = []
  try {
    onProgress?.({ type: 'start', batchId, total: jobs.length })
    for (let i = manifest.next; i < jobs.length; i++) {
      if (ac.signal.aborted) break
      const job = jobs[i]!
      recordEvalCase(manifest, i)
      onProgress?.({
        type: 'task-start',
        batchId,
        index: i,
        taskId: job.task.id,
        model: job.model
      })
      const result = await runEvalTask({
        task: job.task,
        source: job.source,
        model: job.model,
        settings,
        getSecret,
        signal: ac.signal,
        onStatus: (text) =>
          onProgress?.({
            type: 'task-status',
            batchId,
            taskId: job.task.id,
            model: job.model,
            text
          })
      })
      result.routingKey = routingEvidenceKey(settings, result.model)
      result.batchId = batchId
      recordEvalCase(manifest, i, result)
      results.push(result)
      onProgress?.({ type: 'result', batchId, index: i, result })
    }
    onProgress?.({
      type: 'done',
      batchId,
      passed: manifest.counts.passed,
      total: jobs.length,
      completed: manifest.next,
      invalid: manifest.counts.invalid,
      cancelled: ac.signal.aborted
    })
    logInfo('Eval suite finished', {
      batchId,
      passed: manifest.counts.passed,
      total: jobs.length
    })
    return results
  } catch (err) {
    logError('Eval suite failed', { error: err instanceof Error ? err.message : String(err) })
    throw err
  } finally {
    runningAbort = null
  }
}
