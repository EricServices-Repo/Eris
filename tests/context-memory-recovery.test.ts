import { HydrationScheduler } from '../electron/main/services/context-hydration-scheduler'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
vi.mock('worker_threads', async () => ({
  ...(await vi.importActual<typeof import('worker_threads')>('worker_threads')),
  parentPort: null
}))
vi.mock('../electron/main/services/workspace-worker-client', () => ({ workspaceRequest: vi.fn() }))
import { workspaceRequest } from '../electron/main/services/workspace-worker-client'
import { ChatDatabase, closeChatDatabases } from '../electron/main/services/chat-database'
import { handleWorkspaceRequest } from '../electron/main/workspace-worker'
import type { WorkspaceRequest } from '../electron/main/services/workspace-worker-protocol'
import {
  conversationContext,
  inspectConversationMemory,
  invalidateConversationMemory,
  memoryKey,
  saveMemoryControls,
  warmConversationMemory
} from '../electron/main/services/context-memory'
import { contextMemoryStore } from '../electron/main/services/context-memory-store'
import { getDefaults } from '../electron/main/services/settings'
import * as profileSettings from '../electron/main/services/settings'
import { emptyMemoryControls } from '../src/shared/context-memory'
let db: ChatDatabase, folder: string
const settings = () => {
  const value = structuredClone(getDefaults())
  // Bulk hydration tests deliberately inspect full archives, not the ordinary send deadline.
  value.agent.contextMemory.foregroundDeadlineMs = 2000
  return value
}
function save(id: string, count = 1001) {
  db.save({
    id,
    title: 'History',
    model: 'local:test',
    createdAt: 1,
    updatedAt: 1,
    messages: Array.from({ length: count }, (_, i) => ({
      id: String(i),
      role: 'user' as const,
      content: i === 2 ? 'Remember: checkout must use CAD' : `Discussion ${i}`,
      createdAt: 1
    }))
  })
}
const dispatchContextRequest = async (req: WorkspaceRequest) =>
  (await handleWorkspaceRequest({ ...req, dir: folder } as WorkspaceRequest)) as never
// Replaying every schema migration for every case can exhaust the Windows hook
// deadline. Copy only a cleanly closed empty database, never an active WAL.
let template: string
beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), 'eris-memory-template-'))
  const empty = new ChatDatabase(template)
  empty.close()
})
afterAll(() => {
  if (template) rmSync(template, { recursive: true, force: true })
})
beforeEach(() => {
  contextMemoryStore.clear()
  contextMemoryStore.configure(settings().agent.contextMemory)
  folder = mkdtempSync(join(tmpdir(), 'eris-memory-'))
  copyFileSync(join(template, 'chats.sqlite'), join(folder, 'chats.sqlite'))
  db = new ChatDatabase(folder)
  vi.mocked(workspaceRequest).mockImplementation(dispatchContextRequest)
})
afterEach(() => {
  contextMemoryStore.clear()
  closeChatDatabases()
  db.close()
  rmSync(folder, { recursive: true, force: true })
})
describe('RAM-CTX-019 bounded foreground scheduler', () => {
  it('bounds saturation, sheds speculative work, promotes coalesced work and cancels queued work', async () => {
    const scheduler = new HydrationScheduler()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const signal = new AbortController()
    const first = scheduler.run('active', 'a', 'background', signal.signal, () => held)
    const queued = Array.from({ length: 8 }, (_, i) =>
      scheduler.run(String(i), 'b', 'background', signal.signal, async () => {})
    )
    const outcomes = Promise.allSettled(queued)
    expect(scheduler.counts).toEqual({ active: 1, queued: 8 })
    await expect(
      scheduler.run('overflow', 'b', 'background', signal.signal, async () => {})
    ).rejects.toThrow('full')
    await scheduler.run('chat', 'c', 'foreground', signal.signal, async () => {})
    scheduler.promote('0')
    await queued[0]
    signal.abort()
    release()
    await first
    expect((await outcomes).some((result) => result.status === 'rejected')).toBe(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(scheduler.counts).toEqual({ active: 0, queued: 0 })
  })
  it('rotates namespaces at equal priority without releasing an active cancelled RPC early', async () => {
    const scheduler = new HydrationScheduler()
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const abort = new AbortController()
    const first = scheduler.run('a0', 'a', 'background', abort.signal, () => held)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const signal = new AbortController().signal
    const requests = [
      ['a1', 'a'],
      ['a2', 'a'],
      ['b1', 'b'],
      ['b2', 'b']
    ].map(([key, namespace]) =>
      scheduler.run(key, namespace, 'background', signal, async () => {
        order.push(key)
      })
    )
    abort.abort()
    expect(scheduler.counts.active).toBe(1)
    expect(order).toEqual([])
    release()
    await Promise.all([first, ...requests])
    expect(order).toEqual(['b1', 'a1', 'b2', 'a2'])
  })
})

describe('RAM-CTX-014 independent hydration consumers', () => {
  it.each([0, 1])(
    'cancels consumer %i promptly without failing the other',
    async (cancelledIndex) => {
      save('shared')
      let release!: () => void
      let entered!: () => void
      const pageEntered = new Promise<void>((resolve) => {
        entered = resolve
      })
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let pages = 0
      vi.mocked(workspaceRequest).mockImplementation(async (req) => {
        if (req.type === 'context-page' && ++pages === 1) {
          entered()
          await held
        }
        return dispatchContextRequest(req)
      })
      const signals = [new AbortController(), new AbortController()]
      const first = warmConversationMemory(null, 'shared', settings(), signals[0].signal)
      await pageEntered
      const second = warmConversationMemory(null, 'shared', settings(), signals[1].signal)
      await new Promise<void>((resolve) => setImmediate(resolve))
      const pending = [first, second]
      const cancelled = expect(pending[cancelledIndex]).rejects.toMatchObject({
        name: 'AbortError'
      })
      signals[cancelledIndex].abort()
      await cancelled // must detach before the page is released
      release()
      await pending[1 - cancelledIndex]
      expect(
        (await conversationContext(null, 'shared', 'checkout', settings())).prompt.text
      ).toContain('CAD')
    }
  )
  it('last consumer cancellation prevents late installation, then a later load succeeds', async () => {
    save('cancelled')
    let release!: () => void
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-page' && !release)
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return dispatchContextRequest(req)
    })
    const controller = new AbortController()
    const load = warmConversationMemory(null, 'cancelled', settings(), controller.signal)
    while (!release) await new Promise<void>((resolve) => setImmediate(resolve))
    const cancelled = expect(load).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await cancelled
    release()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(contextMemoryStore.has(memoryKey(null, 'cancelled'))).toBe(false)
    await warmConversationMemory(null, 'cancelled', settings())
    expect(contextMemoryStore.has(memoryKey(null, 'cancelled'))).toBe(true)
  })
  it('shares worker failure and releases admission for a retry', async () => {
    save('failed')
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-page') throw new Error('worker failed')
      return dispatchContextRequest(req)
    })
    const outcomes = await Promise.allSettled([
      warmConversationMemory(null, 'failed', settings()),
      warmConversationMemory(null, 'failed', settings())
    ])
    expect(outcomes.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    vi.mocked(workspaceRequest).mockImplementation(dispatchContextRequest)
    await warmConversationMemory(null, 'failed', settings())
    expect(contextMemoryStore.has(memoryKey(null, 'failed'))).toBe(true)
  })
})

describe('RAM-CTX-018 optional recall deadline', () => {
  afterEach(() => vi.useRealTimers())
  it('returns recent-only fallback before a held cold worker is released', async () => {
    save('deadline', 3)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let release!: () => void
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-header')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return dispatchContextRequest(req)
    })
    const config = settings()
    config.agent.contextMemory.foregroundDeadlineMs = 25
    const request = conversationContext(null, 'deadline', 'checkout', config)
    await vi.advanceTimersByTimeAsync(26)
    const result = await request
    expect(result.prompt.text).toBe('')
    expect(result.prompt.manifest.reason).toContain('25 ms deadline')
    expect(result.prompt.manifest.coverage).toBe('unavailable')
    expect(db.get('deadline')!.messages).toHaveLength(3)
    release()
    await new Promise<void>((resolve) => setImmediate(resolve))
  })
  it('detaches foreground recall without cancelling an admitted background backfill', async () => {
    save('partial', 1001)
    const config = settings()
    config.agent.contextMemory.maxMessages = 500
    await warmConversationMemory(null, 'partial', config)
    config.agent.contextMemory.maxMessages = 1000
    config.agent.contextMemory.foregroundDeadlineMs = 25
    let release!: () => void
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-page')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return dispatchContextRequest(req)
    })
    const background = warmConversationMemory(null, 'partial', config)
    while (!release) await new Promise<void>((resolve) => setImmediate(resolve))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const foreground = conversationContext(null, 'partial', 'checkout', config)
    await vi.advanceTimersByTimeAsync(26)
    const result = await foreground
    expect(result.prompt.text).toBe('')
    expect(result.prompt.manifest.retainedMessages).toBe(500)
    expect(result.prompt.manifest.coverage).toBe('partial')
    release()
    await background
    expect(
      (await contextMemoryStore.select(memoryKey(null, 'partial'), 'Discussion')).inspection
        .manifest.retainedMessages
    ).toBe(1000)
  })
  it('propagates user abort rather than silently continuing to model dispatch', async () => {
    save('abort', 3)
    let release!: () => void
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-header')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return dispatchContextRequest(req)
    })
    const abort = new AbortController()
    const request = conversationContext(null, 'abort', 'checkout', settings(), {
      signal: abort.signal
    })
    const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' })
    abort.abort()
    await rejected
    release?.()
  })
})

it('keeps excluded pins excluded after RAM eviction and database restart', async () => {
  save('t', 1)
  await saveMemoryControls(null, 't', {
    ...emptyMemoryControls(),
    pinned: [{ id: 'p', text: 'Remember: currency CAD' }],
    forgotten: ['p']
  })
  let result = await conversationContext(null, 't', 'currency', settings())
  expect(result.prompt.text).not.toContain('CAD')
  invalidateConversationMemory(null, 't')
  db.close()
  db = new ChatDatabase(folder)
  result = await conversationContext(null, 't', 'currency', settings())
  expect(result.inspection.controls.pinned).toHaveLength(1)
  expect(result.inspection.facts.some((f) => f.sourceId === 'p')).toBe(false)
  expect(db.get('t')!.messageCount).toBe(1)
})

describe('RAM-CTX-012 normalized content hydration', () => {
  it('recalls short trace-heavy text and a decision in an older content chunk through the real worker', async () => {
    save('chunked', 2)
    const thread = db.get('chunked')!
    thread.messages[0].content = 'Remember: checkout currency CAD. ' + 'ordinary text '.repeat(8000)
    thread.messages[1].thinking = 'private reasoning '.repeat(150000)
    thread.messages[1].content = 'Remember: invoice language French'
    db.save(thread)
    const recalled = await conversationContext(
      null,
      'chunked',
      'checkout currency invoice',
      settings()
    )
    expect(recalled.prompt.text).toContain('currency CAD')
    expect(recalled.prompt.text).toContain('language French')
    expect(recalled.prompt.text).not.toContain('private reasoning')
    expect(recalled.prompt.manifest).toMatchObject({
      retainedMessages: 2,
      totalMessages: 2,
      coverage: 'complete'
    })
    expect(
      vi
        .mocked(workspaceRequest)
        .mock.calls.some(
          ([req]) => req.type === 'context-page' && req.beforeContentOffset !== undefined
        )
    ).toBe(true)
  })
})

describe('canonical context hydration', () => {
  it('hydrates 10,001 saved messages, keeps them warm and reconstructs after RAM eviction', async () => {
    save('t', 10001)
    // Full archive recovery is background work; foreground sends may legitimately
    // reach their deadline on a saturated test runner before a cold load completes.
    await warmConversationMemory(null, 't', settings())
    let result = await conversationContext(null, 't', 'checkout currency', settings())
    expect(result.prompt.text).toContain('CAD')
    expect(result.prompt.manifest.retainedMessages).toBe(10001)
    const calls = vi.mocked(workspaceRequest).mock.calls.length
    await conversationContext(null, 't', 'checkout', settings())
    expect(vi.mocked(workspaceRequest).mock.calls).toHaveLength(calls + 1)
    expect(vi.mocked(workspaceRequest).mock.calls.at(-1)?.[0].type).toBe('context-header')
    await saveMemoryControls(null, 't', {
      ...emptyMemoryControls(),
      pinned: [{ id: 'p', text: 'Test money rounding' }]
    })
    invalidateConversationMemory(null, 't')
    await warmConversationMemory(null, 't', settings())
    result = await conversationContext(null, 't', 'money', settings())
    expect(result.prompt.text).toContain('Test money rounding')
    expect(memoryKey(null, 't')).not.toBe(memoryKey(folder, 't'))
  })
  it('does not resurrect a cleared thread when its page finishes late', async () => {
    save('t')
    let release: (() => void) | undefined
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-controls') return emptyMemoryControls() as never
      if (req.type === 'context-page') {
        await new Promise<void>((r) => {
          release = r
        })
        return db.contextPage('t') as never
      }
      return dispatchContextRequest(req)
    })
    const warming = warmConversationMemory(null, 't', settings())
    while (!release) await new Promise<void>((r) => setImmediate(r))
    const cancelled = expect(warming).rejects.toMatchObject({ name: 'AbortError' })
    invalidateConversationMemory(null, 't')
    release()
    await cancelled
    expect(contextMemoryStore.has(memoryKey(null, 't'))).toBe(false)
  })
  it('retries mixed-revision reads and publishes only one consistent snapshot', async () => {
    save('t')
    let pages = 0
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-controls') return emptyMemoryControls() as never
      if (req.type === 'context-page') {
        const page = db.contextPage('t', req.before)
        if (++pages === 1)
          db.append('t', {
            id: 'new',
            role: 'user',
            content: 'Remember: current receipt',
            createdAt: 2
          })
        return page as never
      }
      return dispatchContextRequest(req)
    })
    const result = await conversationContext(null, 't', 'receipt', settings())
    expect(result.prompt.manifest.totalMessages).toBe(1002)
    expect(result.prompt.text).toContain('current receipt')
    expect(result.prompt.manifest.revision).toBe(db.contextPage('t')!.revision)
  })
  it('reports partial coverage at the configured message cap and clears immediately when disabled', async () => {
    save('t')
    const config = settings()
    config.agent.contextMemory.maxMessages = 500
    const result = await conversationContext(null, 't', 'Discussion', config)
    expect(result.prompt.manifest).toMatchObject({
      retainedMessages: 500,
      totalMessages: 1001,
      coverage: 'partial'
    })
    config.agent.contextMemory.enabled = false
    const disabled = await conversationContext(null, 't', 'Discussion', config)
    expect(disabled.prompt.manifest.coverage).toBe('disabled')
    expect(contextMemoryStore.logicalBytes).toBe(0)
  })
})

it('does not inherit remote-sharing policy from another workspace warming concurrently', async () => {
  save('t')
  const own = settings()
  own.agent.contextMemory.shareWithRemoteModels = false
  vi.mocked(workspaceRequest).mockImplementation(async (req) => {
    if (req.type === 'context-controls') return emptyMemoryControls() as never
    if (req.type === 'context-page') {
      const page = db.contextPage('t', req.before)
      contextMemoryStore.configure({ ...own.agent.contextMemory, shareWithRemoteModels: true })
      return page as never
    }
    return dispatchContextRequest(req)
  })
  const result = await conversationContext(null, 't', 'checkout', own)
  expect(result.prompt.allowRemote).toBe(false)
})

it('inspects durable controls and cutoff counts while recall is disabled', async () => {
  save('t', 4)
  const saved = {
    ...emptyMemoryControls(),
    forgotten: ['0'],
    pinned: [{ id: 'old', text: 'Saved note' }],
    afterOrdinal: 2
  }
  db.memoryControls('t', saved)
  const config = settings()
  config.agent.contextMemory.enabled = false
  const inspected = await inspectConversationMemory(null, 't', '', config)
  expect(inspected.controls).toMatchObject(saved)
  expect(inspected.controlsAvailable).toBe(true)
  expect(inspected.manifest).toMatchObject({
    coverage: 'disabled',
    totalMessages: 4,
    retainedMessages: 0
  })
  await saveMemoryControls(null, 't', {
    ...inspected.controls,
    pinned: [...inspected.controls.pinned, { id: 'new', text: 'New note' }]
  })
  expect(db.memoryControls('t')).toMatchObject({ forgotten: ['0'], afterOrdinal: 2 })
  expect(db.memoryControls('t').pinned.map((p) => p.id)).toEqual(['old', 'new'])
  invalidateConversationMemory(null, 't')
  db.close()
  db = new ChatDatabase(folder)
  config.agent.contextMemory.enabled = true
  expect((await inspectConversationMemory(null, 't', 'note', config)).controls.pinned).toHaveLength(
    2
  )
})
it('preserves editable canonical controls when hydration fails', async () => {
  save('t', 3)
  db.memoryControls('t', {
    ...emptyMemoryControls(),
    forgotten: ['0'],
    pinned: [{ id: 'old', text: 'Saved note' }]
  })
  vi.mocked(workspaceRequest).mockImplementation(async (req) => {
    if (req.type === 'context-page') throw Error('Hydration unavailable')
    return dispatchContextRequest(req)
  })
  const inspected = await inspectConversationMemory(null, 't', 'note', settings())
  expect(inspected.controlsAvailable).toBe(true)
  expect(inspected.controls.pinned[0]?.id).toBe('old')
  expect(inspected.manifest).toMatchObject({
    coverage: 'unavailable',
    totalMessages: 3,
    reason: 'Hydration unavailable'
  })
})
it('fails closed when canonical controls cannot be read', async () => {
  save('t', 1)
  vi.mocked(workspaceRequest).mockRejectedValue(Error('Controls unavailable'))
  await expect(inspectConversationMemory(null, 't', '', settings())).rejects.toThrow(
    'Controls unavailable'
  )
})

it('reserves a foreground slot while background hydrations are held', async () => {
  save('t', 2)
  db.save({ ...db.get('t')!, id: 'warm-a' })
  db.save({ ...db.get('t')!, id: 'warm-b' })
  db.memoryControls('t', { ...emptyMemoryControls(), pinned: [{ id: 'p', text: 'Saved note' }] })
  const releases: Array<() => void> = []
  vi.mocked(workspaceRequest).mockImplementation(async (req) => {
    if (req.type === 'context-page' && req.id === 'warm-a')
      await new Promise<void>((resolve) => releases.push(resolve))
    return dispatchContextRequest(req)
  })
  const warms = [
    warmConversationMemory(null, 'warm-a', settings()),
    warmConversationMemory(null, 'warm-b', settings())
  ]
  while (releases.length < 1) await new Promise<void>((resolve) => setImmediate(resolve))
  try {
    const inspected = await inspectConversationMemory(null, 't', 'note', settings())
    expect(inspected.manifest.coverage).toBe('complete')
    expect(inspected.controlsAvailable).toBe(true)
    expect(inspected.controls.pinned[0]?.id).toBe('p')
  } finally {
    releases.forEach((release) => release())
    await Promise.all(warms)
  }
})

describe('RAM-CTX-004 growing context capacity', () => {
  it('backfills a partial tail once, fetching only older pages while keeping recent context available', async () => {
    save('growing', 1001)
    const config = settings()
    config.agent.contextMemory.maxMessages = 500
    expect(
      (await conversationContext(null, 'growing', 'checkout', config)).inspection.manifest
        .retainedMessages
    ).toBe(500)
    const beforeCalls = vi.mocked(workspaceRequest).mock.calls.length
    config.agent.contextMemory.maxMessages = 1000
    let retainedWhileLoading = 0
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-page')
        retainedWhileLoading = (
          await contextMemoryStore.select(memoryKey(null, 'growing'), 'Discussion')
        ).inspection.manifest.retainedMessages
      return dispatchContextRequest(req)
    })
    const result = await conversationContext(null, 'growing', 'checkout', config)
    expect(retainedWhileLoading).toBe(500)
    expect(result.inspection.manifest.retainedMessages).toBe(1000)
    const pages = vi
      .mocked(workspaceRequest)
      .mock.calls.slice(beforeCalls)
      .map(([req]) => req)
      .filter((req) => req.type === 'context-page')
    expect(pages).toHaveLength(1)
    expect(pages[0]).toMatchObject({ before: 501 })
    const calls = vi
      .mocked(workspaceRequest)
      .mock.calls.filter(([req]) => req.type !== 'context-archive-search').length
    await conversationContext(null, 'growing', 'checkout', config)
    expect(
      vi
        .mocked(workspaceRequest)
        .mock.calls.filter(([req]) => req.type !== 'context-archive-search')
    ).toHaveLength(calls + 1)
    config.agent.contextMemory.maxMessages = 500
    expect(
      (await conversationContext(null, 'growing', 'checkout', config)).inspection.manifest
        .retainedMessages
    ).toBe(500)
  })
  it('backfills after byte-budget growth and reloads an evicted thread when warm slots grow', async () => {
    save('bytes', 1001)
    const thread = db.get('bytes')!
    thread.messages = thread.messages.map((m) => ({
      ...m,
      content: 'Discussion ' + 'x'.repeat(3000)
    }))
    db.save(thread)
    const config = settings()
    config.agent.contextMemory.mode = 'manual'
    config.agent.contextMemory.maxThreadMiB = 4
    const small = await conversationContext(null, 'bytes', 'Discussion', config)
    config.agent.contextMemory.maxThreadMiB = 8
    const larger = await conversationContext(null, 'bytes', 'Discussion', config)
    expect(larger.inspection.manifest.retainedMessages).toBeGreaterThan(
      small.inspection.manifest.retainedMessages
    )
    expect(contextMemoryStore.logicalBytes).toBeLessThanOrEqual(8 * 1024 ** 2)
    save('other', 1)
    // Warm-thread slots are profile-wide allocator settings, not workspace policy.
    vi.spyOn(profileSettings, 'getResolvedSettings').mockReturnValue(config)
    config.agent.contextMemory.warmThreads = 1
    await conversationContext(null, 'other', 'Discussion', config)
    expect(contextMemoryStore.has(memoryKey(null, 'bytes'))).toBe(false)
    config.agent.contextMemory.warmThreads = 2
    await conversationContext(null, 'bytes', 'Discussion', config)
    expect(contextMemoryStore.has(memoryKey(null, 'other'))).toBe(true)
    expect(contextMemoryStore.has(memoryKey(null, 'bytes'))).toBe(true)
  })
  it('never publishes a backfill over a concurrent canonical append', async () => {
    save('append', 1001)
    const config = settings()
    config.agent.contextMemory.maxMessages = 500
    await conversationContext(null, 'append', 'checkout', config)
    config.agent.contextMemory.maxMessages = 1500
    let changed = false
    vi.mocked(workspaceRequest).mockImplementation(async (req) => {
      if (req.type === 'context-page' && !changed) {
        changed = true
        db.append('append', {
          id: 'late',
          role: 'user',
          content: 'Remember: checkout uses SEK',
          createdAt: 2
        })
      }
      return dispatchContextRequest(req)
    })
    const current = await conversationContext(null, 'append', 'checkout', config)
    expect(current.prompt.text).toContain('SEK')
    expect(current.inspection.manifest.totalMessages).toBe(1002)
  })
})

it('RAM-CTX-013 hydrates valid records around corrupt rows and retains explicit coverage gaps', async () => {
  save('mixed', 3)
  const raw = new DatabaseSync(join(folder, 'chats.sqlite'))
  raw.prepare('UPDATE messages SET body=? WHERE threadId=? AND ordinal=0').run('{broken', 'mixed')
  raw.close()
  const result = await conversationContext(null, 'mixed', 'checkout', settings())
  expect(result.prompt.text).toContain('CAD')
  expect(result.inspection.manifest.corruptRecords).toBe(1)
  expect(result.inspection.manifest.coverage).toBe('partial')
  const expanded = settings()
  expanded.agent.contextMemory.maxMessages *= 2
  const backfilled = await conversationContext(null, 'mixed', 'checkout', expanded)
  expect(backfilled.inspection.manifest.corruptRecords).toBe(1)
  expect(backfilled.inspection.manifest.reason).toContain('corrupt')
})

it('recalls an eligible evicted source through the archive without widening the warm cache', async () => {
  save('archived', 1001)
  const config = settings()
  config.agent.contextMemory.maxMessages = 500
  await warmConversationMemory(null, 'archived', config)
  const result = await conversationContext(null, 'archived', 'checkout currency CAD', config)
  expect(result.prompt.text).toContain('CAD')
  expect(result.prompt.manifest.archive?.backend).toBe('sqlite-postings')
  expect(result.prompt.sourceVersion?.messageCount).toBe(1001)
  expect(result.prompt.namespace).toBe(memoryKey(null, 'archived'))
  expect(result.prompt.manifest.retainedMessages).toBe(500)
  expect(contextMemoryStore.ledger.reservedBytes).toBe(0)
})
