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
