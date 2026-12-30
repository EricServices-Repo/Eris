import { capReasoning } from './posted-answer'

export function requestStream(requestId: string | null, answer = '', streamSequence = 0) {
  return { requestId, streamSequence, answer, thinking: '', reasoning: '', terminal: false }
}

type Stream = ReturnType<typeof requestStream>
type Event = { requestId: string } & (
  | { type: 'terminal' }
  | { type: 'answer' | 'thinking' | 'reasoning'; chunk: string; replace?: boolean; streamSequence?: number }
)

/** IPC is ordered. Snapshot and live delivery may overlap during reattachment. */
export function reduceRequestStream(state: Stream, event: Event): Stream {
  if (state.terminal || state.requestId !== event.requestId) return state
  if (event.type === 'terminal') return { ...requestStream(event.requestId), terminal: true }
  const sequence = event.streamSequence
  if (sequence !== undefined && sequence <= state.streamSequence) return state
  const text = event.replace ? event.chunk : state[event.type] + event.chunk
  return {
    ...state,
    streamSequence: sequence ?? state.streamSequence,
    [event.type]: event.type === 'reasoning' ? capReasoning(text) : text
  }
}

type Stage = 'queued' | 'running' | 'awaiting-user' | 'partial' | 'terminal'
type Progress = { stage: Stage; revision: number; phase?: import('./task-timeline').TaskPhase }

/** Keep only request metadata for background tabs. Text belongs to the selected
 * transcript. A terminal event can arrive before the first lookup resolves. */
export class RequestLifecycle {
  private readonly states = new Map<string, Progress>()

  get(id: string) { return this.states.get(id) }

  advance(id: string, stage: Stage, revision?: number, phase?: Progress['phase']): boolean {
    const prior = this.states.get(id)
    if (prior?.stage === 'terminal') return false
    if (revision !== undefined && prior && revision <= prior.revision) return false
    if (stage === 'partial' && prior?.stage === 'awaiting-user') return false
    this.states.delete(id)
    this.states.set(id, {
      stage,
      revision: revision ?? prior?.revision ?? -1,
      phase: phase ?? prior?.phase
    })
    if (this.states.size > 256) this.states.delete(this.states.keys().next().value!)
    return true
  }

  observe(id: string, revision?: number) {
    const prior = this.states.get(id)
    return this.advance(id, prior?.stage ?? 'running', revision)
  }

  phase(id: string, phase: NonNullable<Progress['phase']>, revision?: number) {
    return this.advance(id, phase === 'approval' ? 'awaiting-user' :
      phase === 'queued' ? 'queued' : 'running', revision, phase)
  }
}

/** Lives only for the duration of one thread lookup. Never reuse across switches. */
export class PendingStream {
  private readonly chunks: Event[] = []

  record(event: Event) {
    if (event.type === 'terminal' || event.streamSequence === undefined) return
    this.chunks.push(event)
  }

  restore(id: string, answer: string, sequence = 0) {
    return this.chunks.reduce(reduceRequestStream, requestStream(id, answer, sequence))
  }
}
