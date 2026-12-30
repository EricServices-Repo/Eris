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
