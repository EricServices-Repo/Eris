import type { GeneratedImageAsset } from '../../../../src/shared/image-generation'
import type { ModelMessage } from '../model-protocol'
export type AgentChatMessage = ModelMessage
export type AgentMode = 'ask' | 'agent'

export type AgentToolEvent = {
  id: string
  name: string
  path?: string
  status: 'running' | 'ok' | 'error'
  effect?: 'read' | 'workspace' | 'external' | 'command' | 'orchestration'
  changedResources?: string[]
  durationMs?: number
  failure?: { code: string; retryable: boolean; cause?: string }
  detail: string
}

export type AgentDiffEvent = {
  checkpointId: string
  /** Index into the checkpoint ops list for per-file undo */
  opIndex: number
  path: string
  before: string | null
  after: string
  op: 'write' | 'delete' | 'rename' | 'mkdir' | 'binary'
}

export type AgentRunnerEvent =
  | { type: 'evidence'; evidence: import('./tool-gateway').EvidenceRecord }
  | { type: 'asset'; asset: GeneratedImageAsset }
  | { type: 'thinking'; text: string }
  /** The model's own reasoning (#573). Display only: never parsed or sent back. */
  | { type: 'reasoning'; text: string }
  | { type: 'answer'; text: string; replace?: boolean }
  | { type: 'tool'; tool: AgentToolEvent }
  | { type: 'diff'; diff: AgentDiffEvent }
  | { type: 'checkpoint'; checkpointId: string }
  | { type: 'workspace-changed' }
  | { type: 'status'; text: string }
  | { type: 'heartbeat'; step: number; chars: number; elapsedMs: number }
  | { type: 'model'; model: string; agentId?: string; agentName?: string }
  | { type: 'terminal'; text: string }
  | { type: 'preview-check'; check?: import('../../../../src/shared/task-contract').PreviewCheckEvidence }
  | { type: 'syntax-check'; check: NonNullable<import('../../../../src/shared/task-contract').TaskCompletionEvidence['syntaxCheck']> }
  | { type: 'project-check'; check: import('../../../../src/shared/task-contract').ProjectCheckEvidence }
  | {
      type: 'progress'
      step: number
      actionLog: string[]
      filesTouched: string[]
      /** Set when the loop stopped before finishing (verify budget or an abort). */
      incomplete?: boolean
      blockedReason?: 'model-not-using-tools' | 'empty-responses'
    }
  | {
      /** Persisted agent-session step (after a tool batch) for resume/rewind. */
      type: 'session-step'
      step: number
      opThrough: number
      summary: string
      actionLog: string[]
      filesTouched: string[]
      workerMessages: AgentChatMessage[]
    }
  | {
      type: 'adapt'
      kind: 'escalate' | 'reroute' | 'delegate'
      reason: string
      agentId?: string
      agentName?: string
      model?: string
      childJobId?: string
    }
  | {
      type: 'delegation'
      delegation: {
        id: string
        agentId: string
        agentName: string
        goal: string
        status: 'running' | 'done' | 'failed'
        tools: Array<{ name: string; path?: string; status: string }>
        result: string
        model?: string
      }
    }

export interface ToolCall {
  id?: string
  parseError?: string
  name: string
  args: Record<string, unknown>
  raw: string
}
