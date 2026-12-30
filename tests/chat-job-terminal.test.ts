import { PendingStream, RequestLifecycle, requestStream, reduceRequestStream } from '../src/shared/request-stream'
import { randomUUID } from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  admitChatJob,
  finishChatJob,
  flushChatJobs,
  getChatJob,
  listChatActivity,
  isChatJobTerminal,
  markChatJobRunning,
  recordChatJobEvent
} from '../electron/main/services/chat-job-controller'
import { chatPublisher, replayChatJob } from '../electron/main/services/chat-events'

/** What the renderer would receive. */
function renderer() {
  const sent: Array<[string, Record<string, unknown>]> = []
  const target = {
    isDestroyed: () => false,
    send: (channel: string, data: Record<string, unknown>) => void sent.push([channel, data])
  }
  return { sent, target: () => target as never }
}

/** #303 EX-02: a terminal task is final; late events are evidence, never a new state. */
async function admitted() {
  const id = randomUUID()
  await admitChatJob({
    id,
    workspacePath: '/fixture',
    threadId: 'thread',
    goal: 'fixture',
    submissionDigest: 'digest'
  })
  markChatJobRunning(id)
  return id
}

describe('terminal chat jobs stay terminal (#303)', () => {
  it('marks replayed diffs as observations and hides the uncommitted reply', async () => {
    const id = await admitted()
    recordChatJobEvent(id, 'chat:diff', { requestId: id, diff: { checkpointId: 'c', opIndex: 1 } })
    const { sent, target } = renderer()
    replayChatJob({ ...getChatJob(id)!, pendingReply: { version: 1, userSequence: 1, userCreatedAt: 1,
      reply: { id: id + ':assistant', role: 'assistant', content: 'unsaved', createdAt: 2 } } }, target())
    expect(sent.find(([channel]) => channel === 'chat:diff')?.[1]).toMatchObject({ requestId: id, replayed: true })
    expect(sent.find(([channel]) => channel === 'chat:job-snapshot')?.[1].job).not.toHaveProperty('pendingReply')
    finishChatJob(id, 'stopped')
    await flushChatJobs()
  })

  it('keeps heartbeats transient while updating activity and rejects them after terminal state (#511)', async () => {
    const id = await admitted()
    const before = getChatJob(id)!
    const now = new Date(Date.parse(before.updatedAt) + 2_000)
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      expect(recordChatJobEvent(id, 'chat:progress', { step: 1, chars: 12, elapsedMs: 2000 })).toBe(true)
      const after = getChatJob(id)!
      expect(Date.parse(after.updatedAt)).toBe(now.getTime())
      expect(after.events).toEqual(before.events)
      finishChatJob(id, 'done')
      expect(recordChatJobEvent(id, 'chat:progress', { step: 1, chars: 20, elapsedMs: 4000 })).toBe(false)
    } finally { vi.useRealTimers() }
    await flushChatJobs()
  })
  it('a later failure does not rewrite a completed task', async () => {
    const id = await admitted()
    recordChatJobEvent(id, 'chat:answer', { chunk: 'All checks passed.' })
    finishChatJob(id, 'done')
    finishChatJob(id, 'failed')
    const job = getChatJob(id)!
    expect(job).toMatchObject({ status: 'done', statusText: 'Done', lateEvents: 1 })
    expect(job.timeline?.current.phase).toBe('done')
    expect(job.events.at(-1)).toMatchObject({
      channel: 'chat:late-event',
      payload: { channel: 'terminal', status: 'failed' }
    })
    await flushChatJobs()
  })

  it('completion after a stop is recorded as late, not as done', async () => {
    const id = await admitted()
    finishChatJob(id, 'stopped')
    finishChatJob(id, 'done')
    expect(getChatJob(id)).toMatchObject({ status: 'stopped', statusText: 'Stopped' })
    await flushChatJobs()
  })

  it('late chunks, status and model events do not change the recorded result', async () => {
    const id = await admitted()
    recordChatJobEvent(id, 'chat:answer', { chunk: 'partial' })
    recordChatJobEvent(id, 'chat:model', { model: 'first' })
    finishChatJob(id, 'stopped')
    recordChatJobEvent(id, 'chat:answer', { chunk: ' and more' })
    recordChatJobEvent(id, 'chat:answer', { chunk: 'replaced', replace: true })
    recordChatJobEvent(id, 'chat:status', { text: 'Editing files…' })
    recordChatJobEvent(id, 'chat:model', { model: 'second' })
    recordChatJobEvent(id, 'chat:phase', { phase: 'tool', source: 'tool-event' })
    const job = getChatJob(id)!
    expect(job).toMatchObject({
      status: 'stopped',
      statusText: 'Stopped',
      answer: 'partial',
      model: 'first',
      lateEvents: 4
    })
    expect(job.timeline?.current.phase).toBe('stopped')
    await flushChatJobs()
  })

  it('a terminal task cannot be marked running again', async () => {
    const id = await admitted()
    finishChatJob(id, 'stopped')
    markChatJobRunning(id)
    expect(getChatJob(id)).toMatchObject({ status: 'stopped', lateEvents: 1 })
    await flushChatJobs()
  })

  it('bounds the late-event records while counting every late event', async () => {
    const id = await admitted()
    finishChatJob(id, 'done')
    for (let i = 0; i < 20; i++) recordChatJobEvent(id, 'chat:answer', { chunk: 'x' })
    const job = getChatJob(id)!
    expect(job.lateEvents).toBe(20)
    expect(job.events.filter((event) => event.channel === 'chat:late-event')).toHaveLength(8)
    await flushChatJobs()
  })

  it('a running task still records events and finishes normally', async () => {
    const id = await admitted()
    recordChatJobEvent(id, 'chat:answer', { chunk: 'a' })
    recordChatJobEvent(id, 'chat:answer', { chunk: 'b' })
    recordChatJobEvent(id, 'chat:status', { text: 'Verifying' })
    expect(getChatJob(id)).toMatchObject({
      status: 'running',
      answer: 'ab',
      statusText: 'Verifying'
    })
    finishChatJob(id, 'incomplete')
    expect(getChatJob(id)).toMatchObject({ status: 'incomplete' })
    expect(getChatJob(id)!.lateEvents).toBeUndefined()
    await flushChatJobs()
  })

  it('does not send the renderer an error, chunk or second outcome after the task ended', async () => {
    const id = await admitted()
    const { sent, target } = renderer()
    const publish = chatPublisher(id, target)
    publish('chat:answer', { requestId: id, chunk: 'Done.' })
    publish('chat:done', { requestId: id })
    expect(isChatJobTerminal(id)).toBe(true)
    // The outer chat:stream catch after chat:done, then stragglers.
    publish('chat:error', { requestId: id, error: 'late failure' })
    publish('chat:answer', { requestId: id, chunk: ' more' })
    publish('chat:done', { requestId: id, aborted: true })
    expect(sent.map(([channel]) => channel)).toEqual(['chat:answer', 'chat:done'])
    expect(getChatJob(id)).toMatchObject({ status: 'done', answer: 'Done.', lateEvents: 3 })
    await flushChatJobs()
  })

  it('still forwards every event while the task runs, and for unknown tasks', async () => {
    const id = await admitted()
    const { sent, target } = renderer()
    chatPublisher(id, target)('chat:error', { requestId: id, error: 'real failure' })
    expect(sent.map(([channel]) => channel)).toEqual(['chat:error'])
    expect(getChatJob(id)).toMatchObject({ status: 'failed' })
    const unknown = renderer()
    chatPublisher('not-admitted', unknown.target)('chat:status', { text: 'x' })
    expect(unknown.sent).toHaveLength(1)
    expect(isChatJobTerminal('not-admitted')).toBe(false)
    await flushChatJobs()
  })
})


describe('observed chat progress (#470)', () => {
  it('reports only successful reads, actual diff events, verification and repeated failures', async () => {
    const { observedChatProgress } = await import('../src/shared/chat-progress')
    const id = await admitted()
    recordChatJobEvent(id, 'chat:tool', { tool: { name: 'read_file', status: 'ok', path: 'src/a.ts' } })
    expect(observedChatProgress(getChatJob(id)!.events)).toMatchObject({ lastSuccess: { name: 'read_file', path: 'src/a.ts' }, changedFiles: [] })
    recordChatJobEvent(id, 'chat:tool', { tool: { name: 'write_file', status: 'error', path: 'src/b.ts', failure: { code: 'DENIED' } } })
    recordChatJobEvent(id, 'chat:tool', { tool: { name: 'write_file', status: 'error', path: 'src/b.ts', failure: { code: 'DENIED' } } })
    let progress = observedChatProgress(getChatJob(id)!.events)
    expect(progress.changedFiles).toEqual([])
    expect(progress.lastFailure).toEqual({ name: 'write_file', code: 'DENIED', repeats: 2 })
    recordChatJobEvent(id, 'chat:diff', { diff: { path: 'src/b.ts', op: 'write' } })
    recordChatJobEvent(id, 'chat:tool', { tool: { name: 'verify', status: 'ok', path: 'npm test' } })
    progress = observedChatProgress(getChatJob(id)!.events)
    expect(progress.changedFiles).toEqual(['src/b.ts'])
    expect(progress.verification).toEqual({ command: 'npm test', result: 'passed' })
    recordChatJobEvent(id, 'chat:diff', { diff: { path: 'src/a.ts', op: 'write' } })
    expect(observedChatProgress(getChatJob(id)!.events).verification).toBeUndefined()
    finishChatJob(id, 'done')
    await flushChatJobs()
  })
})

it('replays a request once across reload, replacement, duplicate delivery and terminal events', async () => {
  const id = await admitted()
  const { sent, target } = renderer()
  const publish = chatPublisher(id, target)
  publish('chat:answer', { requestId: id, chunk: 'A' })
  const snapshot = getChatJob(id)!
  let state = requestStream(id, snapshot.answer, snapshot.streamSequence)
  publish('chat:answer', { requestId: id, chunk: 'A' })
  for (const [, event] of [...sent, ...sent]) {
    state = reduceRequestStream(state, { type: 'answer', requestId: id, chunk: String(event.chunk),
      streamSequence: Number(event.streamSequence) })
  }
  expect(state.answer).toBe('AA')
  expect(reduceRequestStream(state, { type: 'answer', requestId: 'other', chunk: 'wrong' })).toBe(state)
  state = reduceRequestStream(state, { type: 'answer', requestId: id, chunk: 'B', replace: true })
  expect(state.answer).toBe('B')
  state = reduceRequestStream(state, { type: 'terminal', requestId: id })
  expect(reduceRequestStream(state, { type: 'reasoning', requestId: id, chunk: 'late' })).toBe(state)
  publish('chat:done', { requestId: id })
  await flushChatJobs()
})

it.each(['chat:done', 'chat:error'])('keeps %s terminal when IPC delivery fails', async (channel) => {
  const id = await admitted()
  const publish = chatPublisher(id, () => ({
    isDestroyed: () => false,
    send: () => { throw new Error('renderer gone') }
  }))
  expect(() => publish(channel, { requestId: id })).toThrow('renderer gone')
  expect(getChatJob(id)?.status).toBe(channel === 'chat:done' ? 'done' : 'failed')
  expect(recordChatJobEvent(id, 'chat:answer', { chunk: 'late' })).toBe(false)
  await flushChatJobs()
})

it('limits chat summaries to the selected workspace and omits private transcripts', async () => {
  const id = await admitted()
  recordChatJobEvent(id, 'chat:chunk', { chunk: 'private answer' })
  expect(listChatActivity('/other').some((item) => item.id === id)).toBe(false)
  const item = listChatActivity('/fixture').find((item) => item.id === id)
  expect(item).toMatchObject({ id, status: 'running', goal: 'fixture' })
  expect(item).not.toHaveProperty('answer')
  expect(item).not.toHaveProperty('events')
  finishChatJob(id, 'done')
  await flushChatJobs()
})

it('keeps phase revisions separate across tabs and fences a late lookup after termination', async () => {
  const ledger = new RequestLifecycle()
  const id = await admitted()
  const { sent, target } = renderer()
  const publish = chatPublisher(id, target)
  publish('chat:phase', { requestId: id, phase: 'queued' })
  publish('chat:phase', { requestId: id, phase: 'approval' })
  const revision = Number(sent[1][1].revision)
  expect(revision).toBeGreaterThan(Number(sent[0][1].revision))
  expect(ledger.phase(id, 'approval', revision)).toBe(true)
  expect(ledger.phase(id, 'queued', Number(sent[0][1].revision))).toBe(false)
  expect(ledger.advance(id, 'partial')).toBe(false)
  expect(ledger.get(id)?.stage).toBe('awaiting-user')
  expect(ledger.phase('other', 'queued', 1)).toBe(true)
  expect(ledger.phase(id, 'generating', revision + 1)).toBe(true)
  expect(ledger.advance(id, 'partial')).toBe(true)
  expect(ledger.advance(id, 'terminal')).toBe(true)
  expect(ledger.advance(id, 'terminal')).toBe(false)
  expect(ledger.phase(id, 'generating', revision + 2)).toBe(false)
  expect(ledger.get('other')?.stage).toBe('queued')
  publish('chat:done', { requestId: id })
  await flushChatJobs()
})

it('does not reapply effects or stale terminal revisions after restoring a snapshot', () => {
  const requests = new RequestLifecycle()
  requests.phase('a', 'approval', 15)
  expect(requests.observe('a', 14)).toBe(false)
  expect(requests.observe('a', 16)).toBe(true)
  expect(requests.get('a')?.stage).toBe('awaiting-user')
  expect(requests.observe('a', 16)).toBe(false)
  expect(requests.advance('a', 'terminal', 15)).toBe(false)
  expect(requests.advance('a', 'terminal', 17)).toBe(true)
  expect(requests.observe('a', 18)).toBe(false)
  expect(requests.observe('b', 1)).toBe(true)
})

it('overlaps a snapshot with a live suffix without duplicating or crossing chats', () => {
  const lookup = new PendingStream()
  for (const requestId of ['a', 'b'])
    for (const streamSequence of [1, 2, 2])
      lookup.record({ requestId, streamSequence, type: 'answer', chunk: requestId + streamSequence })
  expect(lookup.restore('a', 'a1', 1).answer).toBe('a1a2')
  expect(lookup.restore('b', 'b1b2', 2).answer).toBe('b1b2')
})
