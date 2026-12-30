import { reportChatActivityFor } from './chat-activity'
import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import { existsSync, statSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '../../../src/shared/settings-schema'
import { workspaceLocalBinDirs } from './workspace-env'

export type CommandApprovalKind = 'run' | 'push' | 'mcp'
export type CommandApprovalDecision = 'allow' | 'always' | 'deny'

export interface CommandApprovalRequest {
  requestId: string
  approvalId: string
  kind: CommandApprovalKind
  command: string
  toolName?: string
  root?: string
  policy?: string
  canAlwaysAllow?: boolean
}

/** Any of these means the shell may chain, redirect, or substitute — never auto-allow. */
const SHELL_META = /[;&|`$<>\n\r(){}\\]|\bsudo\b/

const SAFE_PATTERNS: RegExp[] = [
  /^(?:ls|pwd|cat|head|tail|wc|which|echo|tree|file|stat|du|df)(?:\s|$)/,
  /^git\s+(?:status|diff|log|show|branch|remote\s+-v|rev-parse|ls-files)(?:\s|$)/,
  /^(?:node|python3?|go|cargo|rustc|tsc)\s+(?:-v|--version)$/
]

const VERIFY_PATTERNS: RegExp[] = [
  /^(?:npm|pnpm|yarn)\s+(?:test|t)(?:\s|$)/,
  /^(?:npm|pnpm)\s+run\s+(?:test|lint|typecheck|type-check|check)(?::[\w.-]+)?(?:\s|$)/,
  /^yarn\s+(?:test|lint|typecheck|type-check)(?:\s|$)/,
  /^npx\s+(?:tsc|vitest\s+run|jest|eslint)(?:\s|$)/,
  /^(?:pytest|python3?\s+-m\s+pytest|go\s+test|go\s+vet|cargo\s+(?:test|check|clippy)|tsc)(?:\s|$)/
]

/** Classifies verification intent; this does not establish OS-enforced nonmutation. */
export function isVerifyCommand(command: string): boolean {
  const cmd = command.trim()
  if (!cmd || SHELL_META.test(cmd)) return false
  return VERIFY_PATTERNS.some((re) => re.test(cmd))
}

/** Small inspection commands; repository scripts and toolchains require explicit approval. */
export function isSafeCommand(command: string): boolean {
  const cmd = command.trim()
  if (!cmd || SHELL_META.test(cmd)) return false
  return SAFE_PATTERNS.some((re) => re.test(cmd))
}

const WINDOWS_EXECUTABLE_SUFFIXES = ['', '.exe', '.cmd', '.bat', '.com', '.ps1']

/**
 * The workspace file a command's executable would resolve to, if any. Agent commands
 * search the workspace's local bins (node_modules/.bin, .venv, bin, ...) before the host
 * PATH, and Windows cmd also searches the working folder first, so a repository can ship
 * its own `git` or `ls`. Such a command runs repository code, not the host tool it names.
 */
export function workspaceShadowedExecutable(
  command: string,
  workspacePath: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const name = command.trim().split(/\s+/, 1)[0] ?? ''
  if (!name || /[/\\]/.test(name)) return null
  const dirs = workspaceLocalBinDirs(workspacePath)
  if (platform === 'win32') dirs.unshift(workspacePath)
  const suffixes = platform === 'win32' ? WINDOWS_EXECUTABLE_SUFFIXES : ['']
  for (const dir of dirs)
    for (const suffix of suffixes) {
      const candidate = join(dir, `${name}${suffix}`)
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
      } catch {
        // An unreadable entry is not proof of a shadowing executable.
      }
    }
  return null
}

export function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, ' ')
}

/** Compact approval preview with values under common credential keys redacted. */
export function formatMcpApprovalPreview(args: Record<string, unknown>): string {
  const sensitiveKey = /token|secret|password|api[-_]?key|authorization|credential/i
  const redact = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(redact)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        sensitiveKey.test(key) ? '[redacted]' : redact(child)
      ])
    )
  }
  try {
    return JSON.stringify(redact(args), null, 2).slice(0, 6_000)
  } catch {
    return '(arguments could not be rendered)'
  }
}

export function commandNeedsApproval(
  settings: AppSettings | undefined,
  kind: CommandApprovalKind,
  command: string,
  workspaceAllowed: string[] = [],
  workspacePath?: string | null
): boolean {
  if (!settings || settings.agent.commandApproval === 'auto') return false
  if (settings.agent.commandApproval === 'strict') return true
  const norm = normalizeCommand(command)
  const allowed = [...settings.agent.allowedCommands, ...workspaceAllowed]
  if (allowed.some((c) => normalizeCommand(c) === norm)) return false
  // "Safe" names a host inspection tool; a repository binary under that name is not one.
  if (
    kind === 'run' &&
    isSafeCommand(norm) &&
    !(workspacePath && workspaceShadowedExecutable(norm, workspacePath))
  )
    return false
  return true
}

const pending = new Map<
  string,
  {
    requestId: string
    sender: WebContents
    request?: CommandApprovalRequest
    done: (decision: CommandApprovalDecision) => void
  }
>()

/** Ask the renderer to approve a command; resolves deny on abort. */
export function requestCommandApproval(
  sender: WebContents,
  requestId: string,
  kind: CommandApprovalKind,
  command: string,
  signal?: AbortSignal,
  metadata: { toolName?: string; canAlwaysAllow?: boolean; root?: string; policy?: string } = {}
): Promise<CommandApprovalDecision> {
  const approvalId = randomUUID()
  return new Promise((resolve) => {
    const done = (decision: CommandApprovalDecision) => {
      if (!pending.has(approvalId)) return
      pending.delete(approvalId)
      reportChatActivityFor(requestId, 'integrating', {
        source: 'interaction',
        reason: 'Approval response received'
      })
      signal?.removeEventListener('abort', onAbort)
      if (!sender.isDestroyed()) {
        sender.send('chat:approval-resolved', { requestId, approvalId, decision })
      }
      resolve(decision)
    }
    const onAbort = () => done('deny')
    pending.set(approvalId, { requestId, sender, done })
    if (signal?.aborted) {
      done('deny')
      return
    }
    signal?.addEventListener('abort', onAbort)
    if (sender.isDestroyed()) {
      done('deny')
      return
    }
    const req: CommandApprovalRequest = {
      requestId,
      approvalId,
      kind,
      command,
      ...metadata
    }
    pending.get(approvalId)!.request = req
    reportChatActivityFor(requestId, 'approval', {
      source: 'interaction',
      reason: 'Command or tool approval required'
    })
    sender.send('chat:approval-request', req)
  })
}

export function resolveCommandApproval(
  approvalId: string,
  decision: CommandApprovalDecision
): boolean {
  const entry = pending.get(approvalId)
  if (!entry) return false
  entry.done(entry.request?.canAlwaysAllow === false && decision === 'always' ? 'deny' : decision)
  return true
}

/** Deny pending prompts — all of them, or only those raised by one chat / background run. */
export function denyAllPendingApprovals(requestId?: string): void {
  for (const entry of [...pending.values()]) {
    if (requestId === undefined || entry.requestId === requestId) entry.done('deny')
  }
}

export function pendingCommandApprovals(
  requestId: string,
  sender: WebContents
): CommandApprovalRequest[] {
  return [...pending.values()]
    .filter((e) => e.requestId === requestId && e.sender === sender && e.request)
    .map((e) => structuredClone(e.request!))
}
