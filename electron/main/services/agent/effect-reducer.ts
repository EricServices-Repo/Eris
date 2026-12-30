import type { AgentRunnerEvent } from './types'
import type { TaskCompletionEvidence } from '../../../../src/shared/task-contract'

export interface Effects {
  verifiedAfterLastEdit: boolean
  verificationState: 'passed' | 'failed' | 'not-run'
  syntaxCheck?: TaskCompletionEvidence['syntaxCheck']
  previewCheck?: TaskCompletionEvidence['previewCheck']
  projectCheck?: TaskCompletionEvidence['projectCheck']
  editOwner?: string
  mixedEditOwners: boolean
  observedCheck: boolean
}

export function reduceEffects(state: Effects, evt: AgentRunnerEvent, resolvedModel: string): Effects {
  let { verifiedAfterLastEdit, verificationState, syntaxCheck, previewCheck, projectCheck, editOwner, mixedEditOwners, observedCheck } = state
  if (evt.type === 'diff' || (evt.type === 'evidence' && evt.evidence.mutated)) {
    verifiedAfterLastEdit = false
    verificationState = 'not-run'
    syntaxCheck = undefined
    previewCheck = undefined
    projectCheck = undefined
    editOwner ??= resolvedModel
    if (editOwner !== resolvedModel) mixedEditOwners = true
  }
  if (evt.type === 'syntax-check') syntaxCheck = evt.check
  if (evt.type === 'preview-check') previewCheck = evt.check
  if (evt.type === 'project-check') {
    projectCheck = evt.check
    observedCheck = evt.check.status !== 'skipped'
    verifiedAfterLastEdit = evt.check.status === 'passed'
    verificationState = evt.check.status === 'skipped' ? 'not-run' : evt.check.status
  }
  if (evt.type === 'tool' && evt.tool.name === 'verify') {
    observedCheck = true
    if (evt.tool.status !== 'running') {
      verifiedAfterLastEdit = evt.tool.status === 'ok'
      verificationState = verifiedAfterLastEdit ? 'passed' : 'failed'
    }
  }
  return { verifiedAfterLastEdit, verificationState, syntaxCheck, previewCheck, projectCheck, editOwner, mixedEditOwners, observedCheck }
}
