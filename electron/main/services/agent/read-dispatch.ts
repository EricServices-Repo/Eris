import type { ToolCall } from './types'
import { argString } from './tool-parsing'
import type { TypedToolFailure } from './tool-failure'
import { activeDiagnosticsScope } from '../model-transport'
import { workspaceRequest } from '../workspace-worker-client'
import { workspaceGrep } from '../workspace-search'
import { gitDiff, gitStatus } from '../git-service'
import { inspectWorkspace } from '../workspace-intelligence'
import { searchWeb, openWebPage } from '../web-search'

export const scanText = (root: string, pattern: string, opts: { glob?: string }) =>
  process.type === 'browser' && !activeDiagnosticsScope()
    ? workspaceRequest({ type: 'grep', root, pattern, glob: opts.glob })
    : workspaceGrep(root, pattern, opts)

export type ToolExecutionResult = {
  ok: boolean
  detail: string
  mutated: boolean
  path?: string
  sourceDigest?: string
  failure?: TypedToolFailure
}

export function toolFailureMetadata(
  detail: string,
  effect: 'read' | 'workspace' | 'external' | 'command' | 'orchestration',
  typed?: TypedToolFailure
): { code: string; retryable: boolean; cause?: string } {
  // Structured identity wins over message text; an applied effect is never retryable.
  if (typed && (typed.code !== 'execution_failed' || typed.effectApplied))
    return {
      code: typed.code,
      retryable: typed.retryable,
      ...(typed.effectApplied ? { cause: 'effect-applied' } : {})
    }
  const code = /\bdenied\b|\bblocked\b|no approval handler|reviewer can only/i.test(detail)
    ? 'permission_denied'
    : /read required before editing/i.test(detail)
      ? 'precondition_failed'
      : /invalid arguments|is required|must be /i.test(detail)
        ? 'invalid_arguments'
        : /timed out/i.test(detail)
          ? 'timeout'
          : /not found|not connected|no .* available/i.test(detail)
            ? 'unavailable'
            : 'execution_failed'
  // A refused approval is not a failed check or a wrong agent action; say which layer stopped it.
  const cause =
    code !== 'permission_denied'
      ? undefined
      : /user denied/i.test(detail)
        ? 'approval-denied'
        : /no approval handler/i.test(detail)
          ? 'approval-unavailable'
          : /task contract|does not permit|only permits|belongs to (?:another|a different)/i.test(
                detail
              )
            ? 'task-authority'
            : 'tool-policy'
  return {
    code,
    retryable:
      code === 'precondition_failed' ||
      (effect === 'read' && !['permission_denied', 'invalid_arguments'].includes(code)),
    ...(cause ? { cause } : {})
  }
}

export const PARALLEL_READ_TOOLS = new Set([
  'web_search',
  'web_open',
  'grep',
  'retrieve',
  'git_status',
  'git_diff'
])

export async function executeParallelReadTool(
  workspacePath: string | null,
  originalGoal: string,
  call: ToolCall,
  signal?: AbortSignal
): Promise<ToolExecutionResult> {
  try {
    switch (call.name) {
      case 'web_search':
        return {
          ok: true,
          detail: await searchWeb(argString(call.args, 'query'), signal),
          mutated: false
        }
      case 'web_open': {
        const url = argString(call.args, 'url')
        return { ok: true, detail: await openWebPage(url, signal), mutated: false, path: url }
      }
      case 'grep': {
        if (!workspacePath) return { ok: false, detail: 'No workspace is open', mutated: false }
        const query = argString(call.args, 'pattern') || argString(call.args, 'query')
        const result = await scanText(workspacePath, query, {
          glob: argString(call.args, 'glob') || undefined
        })
        return { ok: result.ok, detail: result.detail, mutated: false }
      }
      case 'retrieve': {
        if (!workspacePath) return { ok: false, detail: 'No workspace is open', mutated: false }
        const query =
          argString(call.args, 'query') || argString(call.args, 'pattern') || originalGoal
        const result = await inspectWorkspace(workspacePath, query, 8)
        return { ok: result.ok, detail: result.detail, mutated: false }
      }
      case 'git_status': {
        if (!workspacePath) return { ok: false, detail: 'No workspace is open', mutated: false }
        const status = await gitStatus(workspacePath)
        if (!status.ok)
          return { ok: false, detail: status.error || 'git status failed', mutated: false }
        const lines = [
          `branch ${status.branch || '?'} ↑${status.ahead} ↓${status.behind}`,
          ...status.entries.map((entry) => `${entry.status} ${entry.path}`)
        ]
        return { ok: true, detail: lines.join('\n') || 'clean', mutated: false }
      }
      case 'git_diff': {
        if (!workspacePath) return { ok: false, detail: 'No workspace is open', mutated: false }
        const path = argString(call.args, 'path') || undefined
        const diff = await gitDiff(workspacePath, path)
        return {
          ok: diff.ok,
          detail: diff.ok ? diff.diff : diff.error || 'git diff failed',
          mutated: false,
          path
        }
      }
      default:
        return {
          ok: false,
          detail: `Tool is not eligible for parallel reads: ${call.name}`,
          mutated: false
        }
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      mutated: false,
      path: argString(call.args, 'path') || undefined
    }
  }
}
