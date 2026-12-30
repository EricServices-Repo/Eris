/** A reroute spends the same run budget. Only one recovery window is available. */
export function progressDecision(input: {
  idleSteps: number
  quietMs: number
  quietLimitSeconds: number
  identicalRejects: number
  rejectedSinceProgress: number
  modelCallTimedOut: boolean
  recoveries: number
}) {
  const recovering = input.recoveries > 0
  const limit = recovering ? 3 : 6
  const reason = input.modelCallTimedOut ? 'model-timeout'
    : input.identicalRejects >= 2 ? 'repeated-rejection'
    : input.quietMs >= input.quietLimitSeconds * 1000 && input.rejectedSinceProgress >= 2
      ? 'no-progress-timeout'
      : input.idleSteps >= limit ? 'no-new-evidence' : undefined
  const action = !reason ? 'continue' : recovering ? 'stop' : 'recover'
  return { action, reason, limit } as const
}

export type RecoveryKind = 'progress' | 'empty' | 'adaptation' | 'verification'

/** The same instance follows inline handoffs. Worktree jobs reserve against
 * the persisted tree before dispatch, including while siblings are running. */
export class TaskRunBudget {
  readonly startedAt = Date.now()
  steps = 0
  toolCalls = 0
  rejections = 0
  observations = 0
  fileStates = 0
  private readonly retries = { progress: 0, empty: 0, adaptation: 0, verification: 0 }

  constructor(readonly limit: number, private readonly tree?: {
    reserveStep: () => boolean
    count: (kind: RecoveryKind) => number
    reserveRecovery: (kind: RecoveryKind, limit: number) => boolean
  }) {}

  count(kind: RecoveryKind) { return this.tree?.count(kind) ?? this.retries[kind] }
  get recoverySpent() { return this.count('progress') > 0 }

  reserveStep() {
    if (this.steps >= this.limit || (this.tree && !this.tree.reserveStep())) return false
    this.steps++
    return true
  }

  reserveRecovery(kind: RecoveryKind = 'progress', limit = 1) {
    if (this.count(kind) >= limit || (this.tree && !this.tree.reserveRecovery(kind, limit))) return false
    this.retries[kind]++
    return true
  }

  snapshot() {
    return { elapsedMs: Math.max(0, Date.now() - this.startedAt), modelSteps: this.steps,
      toolCalls: this.toolCalls, rejections: this.rejections, observations: this.observations,
      fileStates: this.fileStates, recoveries: this.count('progress'),
      emptyRetries: this.count('empty'), adaptations: this.count('adaptation'),
      verificationRetries: this.count('verification') }
  }
}
