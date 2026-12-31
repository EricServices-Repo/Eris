import type { AgentRunnerEvent } from './types'
import type { AgentWorkflow } from './workflow'

/** Publish the same terminal status to the workflow and the visible transcript. */
export function* completionEvents(
  final: { text: string; incomplete: boolean },
  workflow: Pick<AgentWorkflow, 'block' | 'complete'>,
  context: {
    step: number
    filesTouched: string[]
    actionLog: string[]
    unavailableReference?: string | null
  }
): Generator<AgentRunnerEvent> {
  if (final.incomplete) {
    workflow.block('The final answer was incomplete after a bounded repair.')
    yield {
      type: 'progress',
      step: context.step,
      actionLog: [...context.actionLog],
      filesTouched: [...context.filesTouched],
      incomplete: true
    }
    yield { type: 'status', text: 'Incomplete · answer needs review' }
  } else {
    workflow.complete()
    yield { type: 'status', text: 'Done' }
  }
  const referenceNote = context.unavailableReference
    ? '\n\nEris could not verify the reference colors at ' + context.unavailableReference + '.'
    : ''
  yield { type: 'answer', text: final.text + referenceNote, replace: true }
}
