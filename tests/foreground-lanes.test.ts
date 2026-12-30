import { describe, expect, it } from 'vitest'
import { ForegroundTasks } from '../electron/main/services/foreground-tasks'

function fixture() {
  const queue = new ForegroundTasks()
  const order: string[] = []
  const releases = new Map<string, () => void>()
  const start = (id: string, thread = id, root = 'root', readOnly = true, limit = 3) =>
    queue.run(id, queue, async () => {
      order.push(id)
      await new Promise<void>((resolve) => releases.set(id, resolve))
    }, { root, thread, readOnly, limit })
  return { start, queue, order, finish: (id: string) => releases.get(id)!() }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('parallel foreground admission', () => {
  it('shares reads, preserves thread order and enforces the global cap', async () => {
    const { start, finish, order } = fixture()
    const all = [start('a'), start('next', 'a'), start('b'), start('c'), start('d')]
    await tick()
    expect(order).toEqual(['a', 'b', 'c'])
    finish('a')
    await tick()
    expect(order).toEqual(['a', 'b', 'c', 'next'])
    finish('next')
    await tick()
    expect(order.at(-1)).toBe('d')
    for (const id of ['b', 'c', 'd']) finish(id)
    await Promise.all(all)
  })

  it('protects a waiting writer from later readers while admitting another checkout', async () => {
    const { start, finish, order } = fixture()
    const all = [start('a'), start('w', 'b', 'root', false), start('c'), start('d', 'd', 'other', false)]
    await tick()
    expect(order).toEqual(['a', 'd'])
    finish('a')
    await tick()
    expect(order).toEqual(['a', 'd', 'w'])
    finish('w')
    await tick()
    expect(order.at(-1)).toBe('c')
    finish('c')
    finish('d')
    await Promise.all(all)
  })

  it('releases a queued writer on owned cancellation without stopping readers', async () => {
    const { start, finish, order, queue } = fixture()
    const a = start('a')
    const w = start('w', 'b', 'root', false)
    const c = start('c')
    expect(queue.stop('w', {})).toBe(false)
    expect(queue.stop('w', queue)).toBe(true)
    await expect(w).rejects.toMatchObject({ name: 'AbortError' })
    await tick()
    expect(order).toEqual(['a', 'c'])
    finish('a')
    finish('c')
    await Promise.all([a, c])
  })

  it.each([['repo', 'repo/sub'], ['repo/sub', 'repo']])('orders overlapping writes to %s and %s', async (a, b) => {
    const { start, finish, order } = fixture()
    const jobs = [start('a', 'one', a, false), start('b', 'two', b, false), start('c', 'three', 'repo-other', false)]
    await tick()
    expect(order).toEqual(['a', 'c'])
    finish('a')
    await tick()
    expect(order).toEqual(['a', 'c', 'b'])
    finish('b')
    finish('c')
    await Promise.all(jobs)
  })

  it('normalizes path aliases before comparing thread ownership', async () => {
    const { start, finish, order } = fixture()
    const a = start('first', 'thread', 'missing/../checkout')
    const b = start('second', 'thread', './checkout')
    await tick()
    expect(order).toEqual(['first'])
    finish('first')
    await a
    await tick()
    expect(order).toEqual(['first', 'second'])
    finish('second')
    await b
  })

  it('retains serial behavior at limit one', async () => {
    const { start, finish, order } = fixture()
    const a = start('a', 'a', 'one', false, 1)
    const b = start('b', 'b', 'two', false, 1)
    await tick()
    expect(order).toEqual(['a'])
    finish('a')
    await a
    await tick()
    finish('b')
    await b
  })
})

it('retains the checkout fence during slow writer cancellation but frees other work', async () => {
  const queue = new ForegroundTasks(undefined, undefined, { stopGraceMs: 1 })
  const lane = { root: 'repo', thread: 'a', readOnly: false, limit: 1 }
  let finish!: () => void
  const writer = queue.run('a', queue, () => new Promise<void>(resolve => { finish = resolve }), lane)
  await tick()
  const order: string[] = []
  const next = queue.run('b', queue, async () => order.push('b'), { ...lane, root: 'repo/sub', thread: 'b' })
  const other = queue.run('c', queue, async () => order.push('c'), { ...lane, root: 'elsewhere', thread: 'c' })
  queue.stop('a', queue)
  await expect(writer).rejects.toMatchObject({ name: 'AbortError' })
  await other
  expect(order).toEqual(['c'])
  finish()
  await next
  expect(order).toEqual(['c', 'b'])
})
