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
