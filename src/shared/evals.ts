import { z } from 'zod'
import { ChatIntentSchema, type ChatIntent } from './settings-schema'

/**
 * Why a fixture/check path could leave its disposable sandbox, or null when it
 * is a plain relative path. Symlink escapes are checked again on disk.
 */
export function unsafeSandboxPathReason(path: string): string | null {
  if (!path.trim()) return 'empty path'
  if (path.includes('\0')) return 'NUL byte'
  if (/^[\\/]/.test(path)) return 'absolute path'
  if (/^[a-zA-Z]:/.test(path)) return 'drive-qualified path'
  if (path.split(/[\\/]+/).some((segment) => segment === '..')) return 'parent-directory traversal'
  return null
}

export const SandboxPathSchema = z.string().superRefine((path, ctx) => {
  const reason = unsafeSandboxPathReason(path)
  if (reason) ctx.addIssue({ code: 'custom', message: `Unsafe sandbox path “${path}”: ${reason}` })
})

export const EvalCheckSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file_contains'), path: SandboxPathSchema, text: z.string() }),
  z.object({ type: z.literal('file_matches'), path: SandboxPathSchema, pattern: z.string() }),
  z.object({ type: z.literal('typescript_compile'), files: z.array(SandboxPathSchema).min(1).max(32) }),
  z.object({
    type: z.literal('json_fields'),
    path: SandboxPathSchema,
    fields: z.array(z.object({ path: z.array(z.string()).max(12), value: z.json() })).min(1).max(32)
  }),
  z.object({
    type: z.literal('json_shape'),
    path: SandboxPathSchema,
    fields: z.array(z.object({
      path: z.array(z.string()).max(12),
      kind: z.enum(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']),
      minLength: z.number().int().nonnegative().optional()
    }).refine((field) => field.minLength === undefined || ['array', 'string'].includes(field.kind), {
      message: 'minLength requires an array or string field'
    })).min(1).max(32)
  }),
  z.object({
    type: z.literal('json_transition'),
    path: SandboxPathSchema,
    field: z.array(z.string()).max(12),
    from: z.json(),
    to: z.json()
  }),
  z.object({
    type: z.literal('route_reachability'),
    requireNew: z.boolean().optional(),
    path: SandboxPathSchema,
    start: z.string().min(1).max(512),
    destinations: z.array(z.string().min(1).max(512)).min(1).max(64)
  }),
  z.object({ type: z.literal('file_exists'), path: SandboxPathSchema }),
  z.object({ type: z.literal('file_absent'), path: SandboxPathSchema }),
  z.object({
    type: z.literal('command'),
    command: z.string(),
    expectExit: z.number().int().optional()
  }),
  z.object({ type: z.literal('answer_contains'), text: z.string() }),
  z.object({ type: z.literal('answer_matches'), pattern: z.string() }),
  z.object({
    type: z.literal('changed_files'),
    include: z.array(z.string()).default([]),
    exclude: z.array(z.string()).default([]),
    exact: z.boolean().default(false)
  }),
  z.object({ type: z.literal('tool_used'), name: z.string() }),
  z.object({ type: z.literal('max_steps'), value: z.number().int().positive() }),
  z.object({ type: z.literal('max_tool_errors'), value: z.number().int().nonnegative() }),
  z.object({ type: z.literal('max_duration_ms'), value: z.number().int().positive() }),
  /** Passes when the agent changes, creates, or removes at least one sandbox file. */
  z.object({ type: z.literal('has_changes') }),
  /** Fails if any fixture file changed, appeared, or disappeared */
  z.object({ type: z.literal('no_changes') })
])
export type EvalCheck = z.infer<typeof EvalCheckSchema>

export const EvalTaskSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().min(1),
  intent: ChatIntentSchema,
  prompt: z.string().min(1),
  /** Starting repo state: relative path → file content */
  files: z.record(SandboxPathSchema, z.string()).default({}),
  checks: z.array(EvalCheckSchema).min(1),
  agentId: z.string().optional(),
  mode: z.enum(['ask', 'agent']).default('agent'),
  timeoutMs: z.number().int().positive().max(1_800_000).default(300_000)
})
export type EvalTask = z.infer<typeof EvalTaskSchema>

export interface EvalTaskInfo {
  id: string
  title: string
  intent: ChatIntent
  source: 'builtin' | 'workspace'
  checks: number
}

/** A workspace eval definition that was kept out of the run list. */
export interface RejectedEvalTask {
  file: string
  id?: string
  error: string
}

export interface EvalCheckResult {
  check: EvalCheck
  ok: boolean
  detail: string
}

/** Terminal state of one eval task. Timeout and user cancellation are distinct. */
export type EvalResultStatus = 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'error'

export interface EvalResult {
  routingKey?: string
  /** Groups results from one Run click / CLI invocation */
  batchId: string
  taskId: string
  taskTitle: string
  source: 'builtin' | 'workspace'
  intent: ChatIntent
  model: string
  agentId: string
  ok: boolean
  checks: EvalCheckResult[]
  steps: number
  toolCalls: number
  toolErrors: number
  durationMs: number
  answer: string
  error?: string
  /** Absent on results saved before terminal states were recorded. */
  status?: EvalResultStatus
  /** Stable category for failed, timed out, cancelled, or errored tasks. */
  failureCategory?:
    'check_failed' | 'timed_out' | 'user_cancelled' | 'fixture_invalid' | 'execution_error'
  at: string
}

export interface EvalScore {
  model: string
  intent: ChatIntent
  runs: number
  passed: number
  successRate: number
  avgSteps: number
  avgDurationMs: number
}

export interface EvalScoreboard {
  batch?:{planned:number;started:number;next:number;counts:{passed:number;failed:number;invalid:number;cancelled:number}}
  scores: EvalScore[]
  recent: EvalResult[]
  totalRuns: number
}

export interface EvalRunRequest {
  resume?: boolean
  taskIds: string[]
  models: string[]
  repeats: number
}

export type EvalProgressEvent =
  | { type: 'start'; batchId: string; total: number }
  | { type: 'task-start'; batchId: string; index: number; taskId: string; model: string }
  | { type: 'task-status'; batchId: string; taskId: string; model: string; text: string }
  | { type: 'result'; batchId: string; index: number; result: EvalResult }
  | {
      type: 'done'
      completed?: number
      invalid?: number
      batchId: string
      passed: number
      total: number
      cancelled: boolean
    }

export interface CorpusDebugRunRequest {
  model: string
  /** Zero-based question offset in the 10,000-question corpus. */
  startIndex: number
  count: number
  /** Flush a checkpoint summary after this many real model turns. */
  chunkSize: number
  maxSteps: number
}

export interface CorpusDebugQuestionResult {
  index: number
  questionId: string
  question: string
  plannedIntent: ChatIntent
  plannedAgentId: string
  plannedChatModel: string
  plannedToolsModel: string
  routeMethod: string
  result: EvalResult
}

/** What the corpus runner exercises and what its pass rate can establish. */
export const CORPUS_RUN_COVERAGE = {
  label: 'REAL MODEL · corpus run',
  path: 'Chat routing (planChatTurn) → agent runner in a disposable fixture. Bypasses production chat intake: semantic intent re-resolution, task contract, prompt construction, streaming IPC, and outcome review.',
  oracle:
    'Generic checks only: nonempty answer, zero tool errors, and changes for routed edit intents (no changes otherwise). Questions have no labeled intent, so a misrouted request can pass. Treat the pass rate as profiling, not verified task quality.'
} as const

export interface CorpusDebugRunSummary {
  runId: string
  /** Corpus runs always call the selected model; absent on runs saved before labeling. */
  mode?: 'real-model'
  model: string
  status: 'running' | 'completed' | 'cancelled' | 'failed'
  startIndex: number
  requested: number
  completed: number
  passed: number
  failed: number
  nextIndex: number
  totalCorpus: number
  chunkSize: number
  maxSteps: number
  startedAt: string
  finishedAt?: string
  jsonlPath: string
  reviewPath: string
  error?: string
}

export type CorpusDebugProgressEvent =
  | { type: 'start'; summary: CorpusDebugRunSummary }
  | { type: 'question-start'; runId: string; index: number; questionId: string; question: string }
  | { type: 'status'; runId: string; index: number; text: string }
  | {
      type: 'result'
      runId: string
      item: CorpusDebugQuestionResult
      summary: CorpusDebugRunSummary
    }
  | { type: 'chunk-saved'; runId: string; summary: CorpusDebugRunSummary }
  | { type: 'done'; summary: CorpusDebugRunSummary }
