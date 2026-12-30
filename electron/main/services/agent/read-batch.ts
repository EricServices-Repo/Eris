export async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const index = next++
        if (index >= items.length) return
        out[index] = await run(items[index]!, index)
      }
    })
  )
  return out
}

/** Consume a child in isolation. Parent publishes buffered events and receipts in call order. */
export async function collectReview<
  Event extends { type: string },
  Result,
  Receipt extends unknown[]
>(start: (record: (...args: Receipt) => void) => AsyncGenerator<Event, Result, unknown>) {
  const events: Event[] = []
  const receipts: Receipt[] = []
  try {
    const run = start((...args) => receipts.push(args))
    for (;;) {
      const next = await run.next()
      if (next.done) return { events, receipts, result: next.value }
      if (['delegation', 'tool', 'evidence'].includes(next.value.type)) events.push(next.value)
    }
  } catch (error) {
    return { events, receipts, result: { ok: false, detail: String(error), mutated: false } }
  }
}
