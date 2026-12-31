import { offline, offlineReason } from './offline'
import { spawnOwnedCommand, signalOwnedCommand } from './owned-command'
import { isWorkspaceTrusted } from './workspace-trust'
import { existsSync } from 'fs'
import { buildWorkspaceProcessEnv, buildAgentProcessEnv } from './workspace-env'
import { activeDiagnosticsScope } from './model-transport'

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_OUTPUT = 80_000
const BLOCKED = /(?:rm\s+-rf\s+\/|mkfs|dd\s+if=|:\(\)\s*\{\s*:\|:&\s*\})/i

export interface RunCommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  command: string
  executionBoundary?: 'trusted-host' | 'blocked'
  effects?: 'not-observed'
}

/** Run a command in the workspace folder (for agent + terminal panel). */
export function runWorkspaceCommand(
  workspacePath: string,
  command: string,
  options?: {
    timeoutMs?: number
    signal?: AbortSignal
    env?: NodeJS.ProcessEnv
    trustRoot?: string
    environment?: 'agent' | 'terminal'
    isolation?: 'trusted-host' | 'isolated'
    /** Live stdout/stderr chunks (for terminal panel streaming). */
    onChunk?: (chunk: string, stream: 'stdout' | 'stderr') => void
  }
): Promise<RunCommandResult> {
  const cmd = command.trim()
  if (offline())
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: offlineReason,
      timedOut: false,
      command: cmd,
      executionBoundary: 'blocked'
    })
  if (!cmd) {
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: 'Empty command',
      timedOut: false,
      command: cmd
    })
  }
  if (!existsSync(workspacePath)) {
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: 'Workspace folder missing',
      timedOut: false,
      command: cmd
    })
  }
  if (BLOCKED.test(cmd)) {
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: 'Command blocked for safety',
      timedOut: false,
      command: cmd
    })
  }
  const diagnostics = activeDiagnosticsScope()
  if (diagnostics) {
    diagnostics.onBlockedEffect('command', cmd)
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: 'Host commands are disabled in diagnostics runs',
      timedOut: false,
      command: cmd
    })
  }

  if (
    options?.signal?.aborted ||
    options?.isolation === 'isolated' ||
    !isWorkspaceTrusted(options?.trustRoot ?? workspacePath)
  ) {
    return Promise.resolve({
      ok: false,
      code: null,
      stdout: '',
      stderr: options?.signal?.aborted
        ? 'Command cancelled before execution'
        : options?.isolation === 'isolated'
          ? 'OS-isolated desktop execution is unavailable; no host fallback was run'
          : 'Trust this workspace before running host code. Tests and builds can modify files and access the host.',
      timedOut: false,
      command: cmd,
      executionBoundary: 'blocked'
    })
  }
  const timeoutMs = Math.max(1, Math.min(600000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const env =
    options?.environment === 'terminal'
      ? buildWorkspaceProcessEnv(workspacePath, options.env)
      : buildAgentProcessEnv(workspacePath, options?.env)
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnOwnedCommand>
    try {
      child = spawnOwnedCommand(cmd, workspacePath, env)
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        stdout: '',
        stderr: String(error),
        timedOut: false,
        command: cmd,
        executionBoundary: 'blocked'
      })
      return
    }
    let stopping = false
    let cancelled = false
    let outputLimited = false
    let escalation: ReturnType<typeof setTimeout> | undefined
    let cleanupDeadline: ReturnType<typeof setTimeout> | undefined
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(escalation)
      clearTimeout(cleanupDeadline)
      // A normal shell exit must not leave background descendants behind.
      try {
        signalOwnedCommand(child, 'SIGKILL')
      } catch {
        /* already gone */
      }
      options?.signal?.removeEventListener('abort', onAbort)
      const trim = (s: string) =>
        s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n…[truncated]` : s
      let err = trim(stderr)
      const combined = `${stdout}\n${stderr}`
      // npm ran but a script binary (jest, tsc, …) is missing → deps, not PATH.
      const missingScriptBin =
        />\s+\S+/.test(combined) && /sh:\s+\S+:\s+command not found/i.test(combined)
      const missingHostTool =
        (code === 127 || /command not found/i.test(err)) &&
        !missingScriptBin &&
        /(?:^|\/bin\/sh:\s+|\/bin\/bash:\s+)(?:npm|node|pnpm|yarn|npx):\s+command not found/i.test(
          combined
        )
      if (missingScriptBin) {
        err =
          (err ? `${err}\n` : '') +
          'Hint: A project tool is missing from node_modules/.bin. Run `npm install` in this workspace.'
      } else if (missingHostTool) {
        err =
          (err ? `${err}\n` : '') +
          'Hint: Eris could not find npm/node on PATH. Install Node (e.g. Homebrew) ' +
          'or relaunch Eris from a terminal after `which npm` works.'
      }
      resolve({
        ok: code === 0 && !timedOut && !cancelled && !outputLimited,
        code,
        stdout: trim(stdout),
        stderr: err,
        timedOut,
        command: cmd,
        executionBoundary: 'trusted-host',
        effects: 'not-observed'
      })
    }

    const stop = () => {
      if (stopping) return
      stopping = true
      try {
        signalOwnedCommand(child, 'SIGTERM')
      } catch (error) {
        stderr += String(error)
      }
      escalation = setTimeout(() => {
        try {
          signalOwnedCommand(child, 'SIGKILL')
        } catch (error) {
          stderr += String(error)
        }
      }, 500)
      cleanupDeadline = setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
        child.stdin.destroy()
        finish(null)
      }, 2500)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    const onAbort = () => {
      cancelled = true
      stop()
    }
    child.stdout.on('data', (d) => {
      const text = String(d)
      stdout = (stdout + text).slice(0, MAX_OUTPUT * 2)
      options?.onChunk?.(text, 'stdout')
      if (stdout.length >= MAX_OUTPUT * 2) {
        outputLimited = true
        stop()
      }
    })
    child.stderr.on('data', (d) => {
      const text = String(d)
      stderr = (stderr + text).slice(0, MAX_OUTPUT * 2)
      if (stderr.length >= MAX_OUTPUT * 2) {
        outputLimited = true
        stop()
      }
      options?.onChunk?.(text, 'stderr')
    })
    // Commands have no interactive input channel. Deliver EOF to owned commands.
    child.stdin.on('error', () => {
      /* the child may exit before EOF is delivered */
    })
    child.stdin.end()
    child.on('close', (code) => finish(code))
    child.on('error', (err) => {
      stderr += err.message
      finish(1)
    })
    if (options?.signal?.aborted) {
      onAbort()
      return
    }
    options?.signal?.addEventListener('abort', onAbort)
  })
}
