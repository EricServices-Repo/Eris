import { createHash, randomUUID } from 'node:crypto'

type Message = { role: string; content?: unknown; historical?: boolean }
const digest = (messages: readonly Message[]) => {
  const hash = createHash('sha256')
  // The compiler adds this marker when a current message becomes history.
  // It is not part of the native prompt, unlike names and tool metadata.
  for (const { historical: _historical, ...message } of messages) hash.update(JSON.stringify(message))
  return hash.digest('hex')
}

type Slot = {
  key: string
  namespace: string
  identity: string
  release: (key: string) => void
  expected?: string
  expiresAt?: number
  timer?: ReturnType<typeof setTimeout>
}

/** Retain at most one idle native sequence. No state files or transcript copies. */
export class RetainedSequence {
  private idle?: Slot
  private inFlight = new Set<Slot>()
  constructor(private ttl = 60000) {}

  invalidate(namespace?: string) {
    const idle = this.idle
    if (idle && (!namespace || idle.namespace === namespace)) {
      this.idle = undefined
      clearTimeout(idle.timer)
      idle.release(idle.key)
    }
    // Never dispose a sequence while its generator is using it.
    for (const slot of this.inFlight)
      if (!namespace || slot.namespace === namespace) this.inFlight.delete(slot)
  }

  begin(namespace: string, identity: string, history: readonly Message[], release: Slot['release']) {
    const idle = this.idle
    const reuse = idle && (idle.expiresAt ?? 0) > Date.now() && idle.namespace === namespace && idle.identity === identity &&
      idle.expected === digest(history)
    if (idle) {
      clearTimeout(idle.timer)
      this.idle = undefined
      if (!reuse) idle.release(idle.key)
    }
    const slot: Slot = { namespace, identity, release, key: reuse ? idle.key : 'thread:' + randomUUID() }
    // Freeze the admitted prefix before a caller can trim or mutate its transcript.
    const prefix = digest(history)
    for (const pending of this.inFlight)
      if (pending.namespace === namespace) this.inFlight.delete(pending)
    this.inFlight.add(slot)
    let ended = false
    return {
      key: slot.key,
      reused: Boolean(reuse),
      finish: (request: string, answer?: string) => {
        if (ended) return
        ended = true
        if (!this.inFlight.delete(slot) || !answer?.trim() || digest(history) !== prefix) {
          release(slot.key)
          return
        }
        if (this.idle) {
          clearTimeout(this.idle.timer)
          this.idle.release(this.idle.key)
        }
        slot.expected = digest([...history, { role: 'user', content: request }, { role: 'assistant', content: answer }])
        slot.expiresAt = Date.now() + this.ttl
        this.idle = slot
        slot.timer = setTimeout(() => {
          if (this.idle === slot) {
            this.idle = undefined
            release(slot.key)
          }
        }, this.ttl)
        slot.timer.unref?.()
      }
    }
  }
}
export const retainedSequence = new RetainedSequence()
