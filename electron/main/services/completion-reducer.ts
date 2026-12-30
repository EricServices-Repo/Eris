import { observedRequirements } from './requirement-progress'
import { fileReceipt } from './task-intake'
import { interpretationOf, type TaskContract, type TaskTurnResult } from '../../../src/shared/task-contract'
import { extractRecommendations, recommendationAccounting, stableHash } from '../../../src/shared/recommendations'

/**
 * Record what a turn produced on its task, so the next turn in the thread can
 * refer to it: recommendations as stable objects and the files actually changed.
 */
export function completeChatTurnTask(
  task: TaskContract,
  outcome: { answer: string; changedFiles: string[]; terminal: TaskTurnResult['terminal'] }
): TaskContract {
  const requirements = observedRequirements(task, outcome.changedFiles)
  const receipt = outcome.terminal !== 'error' && requirements.some(item => item.remainingPaths.length)
    ? fileReceipt(task) : undefined
  return reduceTaskOutcome(task, outcome, requirements, receipt)
}

export function reduceTaskOutcome(task: TaskContract,
  outcome: { answer: string; changedFiles: string[]; terminal: TaskTurnResult['terminal'] },
  requirements: ReturnType<typeof observedRequirements>, receipt?: TaskTurnResult['fileReceipt']): TaskContract {
  const missingTargets = requirements.some((item) => item.remainingPaths.length)
  const offersAdvice =
    ['review', 'plan'].includes(task.deliverable) ||
    ['review', 'plan', 'design'].includes(interpretationOf(task).artifact)
  return {
    ...task,
    result: {
      terminal: outcome.terminal === 'complete' && task.requested &&
        (missingTargets || task.requested.state !== 'resolved' ||
          (task.requested.artifact === 'patch' && (!task.authority.edit || outcome.changedFiles.length === 0)))
        ? 'incomplete' : outcome.terminal,
      offeredRecommendations: offersAdvice ? extractRecommendations(outcome.answer) : [],
      changedFiles: [...new Set(outcome.changedFiles)].sort(),
      answerDigest: stableHash(outcome.answer),
      ...(missingTargets && receipt ? { fileReceipt: receipt } : {}),
      ...(requirements.length ? { requirements } : {}),
      ...(task.recommendations.length && task.deliverable === 'patch'
        ? { recommendationStatus: recommendationAccounting(outcome.answer, task.recommendations) }
        : {})
    }
  }
}
