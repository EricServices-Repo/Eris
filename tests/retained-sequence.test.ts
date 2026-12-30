import { expect, it, vi } from 'vitest'
import { RetainedSequence } from '../electron/main/services/retained-sequence'

const seed = [{ role: 'system', content: 'system' }]
const history = [...seed, { role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }]

it('retains only an exact continuation and expires the idle sequence', () => {
  vi.useFakeTimers()
  try {
    const release = vi.fn()
    const cache = new RetainedSequence(50)
    const first = cache.begin('thread', 'model', seed, release)
    first.finish('hello', 'hi')
    const second = cache.begin('thread', 'model', history, release)
    expect(second).toMatchObject({ key: first.key, reused: true })
    vi.advanceTimersByTime(500)
    expect(release).not.toHaveBeenCalled()
    second.finish('next', 'answer')
    vi.advanceTimersByTime(50)
    expect(release).toHaveBeenCalledExactlyOnceWith(first.key)
  } finally { vi.useRealTimers() }
})

it.each([
  ['other', 'model', history],
  ['thread', 'new allocation or policy', history],
  ['thread', 'model', seed],
  ['thread', 'model', history.slice(1)]
] as const)('rejects changes in scope, model policy or prefix (%s, %s)', (scope, identity, turns) => {
  const release = vi.fn()
  const cache = new RetainedSequence()
  const first = cache.begin('thread', 'model', seed, release)
  first.finish('hello', 'hi')
  const next = cache.begin(scope, identity, turns, release)
  expect(next.reused).toBe(false)
  expect(release).toHaveBeenCalledWith(first.key)
  next.finish('stop')
  expect(release).toHaveBeenCalledWith(next.key)
})

it('does not resurrect revoked state when a running turn finishes late', () => {
  const release = vi.fn()
  const cache = new RetainedSequence()
  const first = cache.begin('thread', 'model', seed, release)
  cache.invalidate('thread')
  expect(release).not.toHaveBeenCalled()
  first.finish('hello', 'hi')
  expect(release).toHaveBeenCalledExactlyOnceWith(first.key)
  const next = cache.begin('thread', 'model', history, release)
  expect(next.reused).toBe(false)
  next.finish('next', 'answer')
  cache.invalidate()
  expect(release).toHaveBeenCalledWith(next.key)
})

it('rejects changed message metadata, mutable seeds and late completions', () => {
  const release = vi.fn()
  const cache = new RetainedSequence()
  const mutable = seed.map(item => ({ ...item }))
  const first = cache.begin('t', 'm', mutable, release)
  mutable.push({ role: 'system' as const, content: 'changed' })
  first.finish('hello', 'hi')
  expect(release).toHaveBeenCalledWith(first.key)
  const old = cache.begin('t', 'm', seed, release)
  const current = cache.begin('t', 'm', seed, release)
  current.finish('hello', 'hi')
  old.finish('hello', 'hi')
  expect(release).toHaveBeenCalledWith(old.key)
  const next = cache.begin('t', 'm', history.map(m => ({ ...m, name: 'other' })), release)
  expect(next.reused).toBe(false)
  next.finish('cancelled')
})

it('allows the compiler to mark the previous exchange historical on the same prefix', () => {
  const cache = new RetainedSequence()
  const release = vi.fn()
  cache.begin('thread', 'm', seed, release).finish('hello', 'hi')
  const next = cache.begin('thread', 'm', history.map(m => ({ ...m, historical: true })), release)
  expect(next.reused).toBe(true)
  next.finish('next')
})

it('never resumes expired state after suspend even before the timer runs', () => {
  vi.useFakeTimers()
  try {
    const release = vi.fn()
    const cache = new RetainedSequence(1000)
    const first = cache.begin('t', 'm', seed, release)
    first.finish('hello', 'hi')
    vi.setSystemTime(Date.now() + 1001)
    const next = cache.begin('t', 'm', history, release)
    expect(next.reused).toBe(false)
    expect(release).toHaveBeenCalledWith(first.key)
    next.finish('stop')
  } finally { vi.useRealTimers() }
})

it('keeps two separate histories only with headroom and fences model or prefix changes', () => {
  const release = vi.fn()
  const slots = new RetainedSequence()
  const a = slots.begin('a', 'model', seed, release, 2)
  a.finish('hello', 'hi')
  const b = slots.begin('b', 'model', seed, release, 2)
  b.finish('hello', 'hi')
  expect(release).not.toHaveBeenCalled()
  const again = slots.begin('a', 'model', history, release, 2)
  expect(again).toMatchObject({ key: a.key, reused: true })
  slots.invalidate('a')
  again.finish('repeat', 'ok')
  expect(release).toHaveBeenCalledWith(a.key)
  const switched = slots.begin('b', 'other-model', history, release, 2)
  expect(switched.reused).toBe(false)
  expect(release).toHaveBeenCalledWith(b.key)
  switched.finish('hello', 'hi')
  slots.invalidate()
  expect(release).toHaveBeenCalledWith(switched.key)
})
