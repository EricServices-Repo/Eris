export type ChatJobStatus = 'queued' | 'running' | 'done' | 'stopped' | 'failed' | 'incomplete'

export type ChatJobEvent = {
  sequence: number
  at: string
  channel: string
  payload: Record<string, unknown>
}

export type ChatActivity = Pick<
  ChatJobSnapshot,
  'id' | 'threadId' | 'goal' | 'status' | 'statusText' | 'updatedAt'
> & {
  pending: number
  model?: string | null
  startedAt?: string
  workspacePath?: string | null
  blocker?: string | null
  queue?: number
}

export type ChatJobSnapshot = {
  id: string
  submissionDigest?: string
  pendingReply?: {
    version: 1
    outcome?: {
      revision: number
      task: import('./task-contract').TaskContract
      terminal: 'done' | 'incomplete' | 'stopped'
    }
    userSequence: number
    userCreatedAt: number
    reply: import('./settings-schema').ChatMessage
  }
  cursor?: number
  streamSequence?: number
  persistenceError?: string
  /** Events that arrived after the job ended; recorded, never applied. */
  lateEvents?: number
  workspacePath: string | null
  threadId: string | null
  goal: string
  status: ChatJobStatus
  statusText: string | null
  answer: string
  model: string | null
  startedAt: string
  updatedAt: string
  /** Live main-process tickets only; never persisted as replay authority. */
  interactions?: {
    approvals: Array<{
      requestId: string
      approvalId: string
      kind: 'run' | 'push' | 'mcp'
      command: string
      toolName?: string
      root?: string
      policy?: string
      canAlwaysAllow?: boolean
    }>
    questions: Array<{
      requestId: string
      questionId: string
      question: string
      choices?: string[]
      timeoutMs: number
    }>
  }
  timeline?: import('./task-timeline').TaskTimeline
  events: ChatJobEvent[]
}

/** Only an idle, unchanged renderer slot can adopt a stored request snapshot. */
export function chatRestoreAction(
  job: Pick<ChatJobSnapshot, 'id' | 'threadId' | 'workspacePath'>,
  scope: { threadId: string | null; workspacePath: string | null },
  slot: { activeId: string | null; lastIdAtLookup: string | null; lastId: string | null; terminal: boolean }
): 'ignore' | 'refresh' | 'restore' {
  if (job.threadId !== scope.threadId || job.workspacePath !== scope.workspacePath ||
      slot.activeId || slot.lastId !== slot.lastIdAtLookup) return 'ignore'
  return slot.terminal ? 'refresh' : 'restore'
}
