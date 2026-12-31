import { archiveCandidates } from '../electron/main/services/context-archive-index'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ChatDatabase, chatStorageUsage } from '../electron/main/services/chat-database'
import type { ChatThread } from '../src/shared/settings-schema'

let dir: string
let db: ChatDatabase | undefined
const thread = (count: number): ChatThread => ({
  id: 'thread',
  title: 'History',
  model: 'local:test',
  createdAt: 1,
  updatedAt: 2,
  messages: Array.from({ length: count }, (_, index) => ({
    id: String(index),
    role: index % 2 ? 'assistant' : 'user',
    content: `Message ${index}`,
    createdAt: index + 1
  }))
})
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'eris-chat-db-'))
})
afterEach(() => {
  db?.close()
  db = undefined
  rmSync(dir, { recursive: true, force: true })
})

describe('transactional chat storage', () => {
  it('searches unloaded messages with ordinal and privacy controls and forgets deleted results', () => {
    db = new ChatDatabase(dir)
    db.save(thread(800))
    expect(
      db.searchMessages({ text: 'Message 15', role: 'assistant', thread: 'history' }, [])[0]
    ).toMatchObject({ ordinal: 159 })
    expect(db.searchMessages({ text: 'Message 15' }, ['thread'])).toEqual([])
    expect(db.savedMessage('thread', '15', 15)).toBe('Message 15')
    db.memoryControls('thread', { version: 1, pinned: [], forgotten: ['15'], afterOrdinal: 1 })
    expect(() => db?.savedMessage('thread', '15', 15)).toThrow()
    expect(db.searchMessages({ text: 'Message 15' }, []).some((m) => m.message === '15')).toBe(
      false
    )
    db.remove('thread')
    expect(db.searchMessages({ text: 'Message' }, [])).toEqual([])
  })
  it.each(['legacy', 'staged', 'task', 'transcript'] as const)('recovers the full reply once after restart at %s', async boundary => {
    vi.doMock('../electron/main/services/paths', () => ({ userDataRoot: () => dir }))
    try {
      vi.resetModules()
      const host = await import('../electron/main/services/chat-job-controller')
      const id = 'interrupted'
      db = new ChatDatabase(dir)
      db.save(thread(0))
      const user = db.append('thread', { id: id + ':user', role: 'user', content: 'edit', createdAt: 1 }).messages[0]
      const reply = {
        id: id + ':assistant', role: 'assistant' as const, content: 'Edited', createdAt: 2,
        contextResult: { taskId: id, terminal: 'done', projectRoot: '/repo', changedFiles: ['a.ts'] }
      }
      const anchor = { sequence: user.contextSequence!, createdAt: user.createdAt }
      host.startChatJob({ id, workspacePath: '/repo', threadId: 'thread', goal: 'edit' }, false)
      const { createTaskContract } = await import('../electron/main/services/task-intake')
      const { completeChatTurnTask } = await import('../electron/main/services/completion-reducer')
      const store = await import('../electron/main/services/task-store')
      const initial = createTaskContract({ taskId: id, workspacePath: dir, threadId: 'thread',
        text: 'Create a.ts', plan: { intent: 'edit', agentId: 'composer', agentName: 'Composer',
          models: { chat: 'test', tools: 'test' }, mode: 'agent', method: 'heuristic',
          reason: 'test', requiresTools: true, toolPolicy: 'edit' } })
      store.saveTask(initial)
      const task = completeChatTurnTask(initial, { terminal: 'complete', changedFiles: ['a.ts'], answer: 'Edited' })
      const outcome = boundary === 'legacy' ? undefined : { revision: task.revision, task, terminal: 'done' as const }
      await host.stageChatReply(id, { version: 1, userSequence: anchor.sequence, userCreatedAt: 1, reply, outcome })
      if (boundary === 'task' || boundary === 'transcript') store.saveTask(task)
      if (boundary === 'transcript') db.append('thread', reply, undefined, anchor)
      db.close()
      db = new ChatDatabase(dir)
      vi.resetModules()
      const restarted = await import('../electron/main/services/chat-job-controller')
      const job = restarted.getLatestChatJob('/repo', 'thread')!
      expect(job.status).toBe('stopped')
      const save = vi.fn<typeof import('../electron/main/services/chats').appendChatMessage>(
        async (_workspace, thread, message, model, guard) => db!.append(thread, message, model, guard))
      await restarted.recoverChatReply({ ...job, workspacePath: '/other' }, save)
      expect(save).not.toHaveBeenCalled()
      if (boundary === 'staged') {
        store.saveTask({ ...initial, taskId: 'newer' })
        const stale = await restarted.recoverChatReply(job, save)
        expect(stale.persistenceError).toBeTruthy()
        expect(save).not.toHaveBeenCalled()
        store.saveTask(initial)
      }
      const restored = await restarted.recoverChatReply(job, save)
      expect(restored.events.at(-1)?.payload.reply).toMatchObject(reply)
      expect(restored.pendingReply).toBeUndefined()
      if (outcome) {
        expect(restored.status).toBe('done')
        expect(restored.timeline?.current.phase).toBe('done')
        expect(store.previousTask(task.scope.workspaceRoot, 'thread')?.result).toEqual(task.result)
      }
      await restarted.recoverChatReply(restored, save)
      expect(save).toHaveBeenCalledTimes(1)
      expect(db.get('thread')?.messages).toHaveLength(2)
      await restarted.flushChatJobs()
    } finally {
      vi.doUnmock('../electron/main/services/paths')
      vi.resetModules()
    }
  })

  it.each(['edit', 'rewind', 'later turn', 'delete'])('rejects a stale reply after %s', change => {
    db = new ChatDatabase(dir)
    db.save(thread(0))
    const user = { id: 'r:user', role: 'user' as const, content: 'prompt', createdAt: 1 }
    const original = db.append('thread', user)
    const anchor = { sequence: original.messages[0].contextSequence!, createdAt: 1 }
    const reply = { id: 'r:assistant', role: 'assistant' as const, content: 'result', createdAt: 2,
      contextResult: { taskId: 'r', terminal: 'done', projectRoot: null, changedFiles: [] } }
    if (change === 'edit') db.save({ ...thread(0), messages: [{ ...user, content: 'new' }] })
    if (change === 'later turn') db.append('thread', { ...user, id: 's:user' })
    if (change === 'rewind') {
      db.append('thread', reply, undefined, anchor)
      db.save({ ...thread(0), messages: [user] })
    }
    if (change === 'delete') db.remove('thread')
    expect(() => db!.append('thread', reply, undefined, anchor)).toThrow(/changed|not found/)
    expect(db.get('thread')?.messages.some(m => m.id === reply.id)).toBeFalsy()
  })

  it('appends atomically, updates the title/model, and deduplicates retried message IDs', () => {
    db = new ChatDatabase(dir)
    db.save({ ...thread(0), title: 'New chat' })
    const question = {
      id: 'question',
      role: 'user' as const,
      content: 'Build a dashboard',
      createdAt: 1
    }
    db.append('thread', question, 'local:new-model')
    db.append('thread', question, 'local:new-model')
    db.append('thread', { id: 'answer', role: 'assistant', content: 'Done', createdAt: 2 })
    expect(db.get('thread')).toMatchObject({
      title: 'Build a dashboard',
      model: 'local:new-model',
      messageCount: 2
    })
  })
  it('rejects stale controls across independent connections and supports safe retry', () => {
    db = new ChatDatabase(dir)
    db.save(thread(2))
    const other = new ChatDatabase(dir)
    try {
      const a = db.memoryControls('thread'),
        b = other.memoryControls('thread')
      const first = db.memoryControls('thread', { ...a, pinned: [{ id: 'a', text: 'A' }] })
      expect(first.revision).toBe(1)
      expect(() =>
        other.memoryControls('thread', { ...b, pinned: [{ id: 'b', text: 'B' }] })
      ).toThrow('CONTEXT_CONTROLS_CONFLICT')
      expect(other.memoryControls('thread').pinned.map((p) => p.id)).toEqual(['a'])
      const latest = other.memoryControls('thread')
      const second = other.memoryControls('thread', {
        ...latest,
        pinned: [...latest.pinned, { id: 'b', text: 'B' }]
      })
      expect(second.revision).toBe(2)
      expect(db.memoryControls('thread').pinned.map((p) => p.id)).toEqual(['a', 'b'])
      expect(
        other.memoryControls('thread', {
          ...latest,
          pinned: [...latest.pinned, { id: 'b', text: 'B' }]
        })
      ).toEqual(second)
      expect(() => db!.memoryControls('thread', { ...a, afterOrdinal: 2 })).toThrow(
        'CONTEXT_CONTROLS_CONFLICT'
      )
      expect(db.memoryControls('thread').afterOrdinal).toBe(0)
      db.close()
      db = new ChatDatabase(dir)
      expect(db.memoryControls('thread').revision).toBe(2)
    } finally {
      other.close()
    }
  })
  it('rejects stale controls for a deleted and recreated conversation', () => {
    db = new ChatDatabase(dir)
    db.save(thread(1))
    const stale = db.memoryControls('thread', {
      version: 1,
      forgotten: [],
      pinned: [],
      afterOrdinal: 1
    })
    db.remove('thread')
    db.save(thread(0))
    expect(() =>
      db!.memoryControls('thread', { ...stale, pinned: [{ id: 'p', text: 'Old view' }] })
    ).toThrow('CONTEXT_CONTROLS_CONFLICT')
    expect(db.memoryControls('thread').pinned).toEqual([])
  })
  it('imports legacy history once, preserves the original, and never resurrects deleted chats', () => {
    const legacy = JSON.stringify(thread(140))
    writeFileSync(join(dir, 'thread.json'), legacy)
    db = new ChatDatabase(dir)
    expect(db.list()[0]).toMatchObject({ id: 'thread', messageCount: 140, messages: [] })
    expect(db.get('thread', { limit: 60 })).toMatchObject({ messageOffset: 80, messageCount: 140 })
    expect(readFileSync(join(dir, 'thread.json'), 'utf8')).toBe(legacy)
    db.remove('thread')
    db.close()
    db = new ChatDatabase(dir)
    expect(db.list()).toEqual([])
  })
  it('preserves unloaded messages when appending and rewinding a partial page', () => {
    db = new ChatDatabase(dir)
    db.save(thread(140))
    const recent = db.get('thread', { limit: 20 })!
    recent.messages.push({ id: 'new', role: 'user', content: 'Follow-up', createdAt: 1000 })
    db.save(recent)
    expect(db.get('thread')!.messages).toHaveLength(141)
    expect(db.get('thread')!.messages[0]!.content).toBe('Message 0')
    expect(db.get('thread', { before: 120, limit: 20 })!.messages[0]!.content).toBe('Message 100')
    recent.messages = recent.messages.slice(0, 8)
    db.save(recent)
    expect(db.get('thread')!.messages).toHaveLength(128)
    expect(db.get('thread')!.messages[127]!.content).toBe('Message 127')
  })
  it('rolls back the entire save if a message fails to serialize', () => {
    db = new ChatDatabase(dir)
    db.save(thread(4))
    const edited = thread(4)
    edited.title = 'Must roll back'
    edited.messages[0]!.content = 'Must roll back too'
    Object.assign(edited.messages[3]!, { circular: edited })
    expect(() => db!.save(edited)).toThrow()
    expect(db.get('thread')!.title).toBe('History')
    expect(db.get('thread')!.messages[0]!.content).toBe('Message 0')
  })
  it('rejects invalid offsets instead of truncating unseen history', () => {
    db = new ChatDatabase(dir)
    db.save(thread(8))
    expect(() => db!.save({ ...thread(1), messageOffset: 100 })).toThrow('Invalid chat page offset')
    expect(db.get('thread')!.messages).toHaveLength(8)
  })
  it('reports unreadable legacy transcripts and leaves their bytes untouched', () => {
    writeFileSync(join(dir, 'broken.json'), '{unfinished')
    expect(() => new ChatDatabase(dir)).toThrow('broken.json')
    expect(readFileSync(join(dir, 'broken.json'), 'utf8')).toBe('{unfinished')
  })
})

describe('RAM context durable recovery', () => {
  it('pages complete history with stable ordinals and revisions, independent of UI paging', () => {
    db = new ChatDatabase(dir)
    db.save(thread(1201))
    const first = db.contextPage('thread')!
    const second = db.contextPage('thread', first.before)!
    const third = db.contextPage('thread', second.before)!
    expect(first.records).toHaveLength(500)
    expect(third.done).toBe(true)
    expect([...third.records, ...second.records, ...first.records].map((r) => r.ordinal)).toEqual(
      Array.from({ length: 1201 }, (_, i) => i)
    )
    const revision = first.revision
    db.append('thread', { id: 'new', role: 'user', content: 'new', createdAt: 2 })
    expect(db.contextPage('thread')!.revision).toBeGreaterThan(revision)
    db.save({ ...db.get('thread')!, messages: thread(2).messages })
    expect(db.contextPage('thread')!.revision).toBeGreaterThan(revision + 1)
  })
  it('chunks oversized content without loading thinking or image metadata into recall', () => {
    db = new ChatDatabase(dir)
    const input = thread(3)
    input.messages[1]!.content = '界😀\n"'.repeat(1000)
    input.messages[2]!.thinking = 'private trace'.repeat(200000)
    input.messages[2]!.assets = [{ metadata: 'image metadata'.repeat(200000) }] as never
    db.save(input)
    const pages = []
    let before: number | undefined, offset: number | undefined
    for (let i = 0; i < 100; i++) {
      const page = db.contextPage('thread', before, 1000, offset)!
      pages.push(page)
      expect(page.omitted).toBe(0)
      expect(Buffer.byteLength(JSON.stringify(page.records))).toBeLessThanOrEqual(1000)
      expect(JSON.stringify(page)).not.toContain('private trace')
      expect(JSON.stringify(page)).not.toContain('image metadata')
      if (page.done) break
      before = page.before
      offset = page.beforeContentOffset
    }
    expect(pages.at(-1)?.done).toBe(true)
    const records = pages
      .flatMap((page) => page.records)
      .sort(
        (a, b) =>
          a.ordinal - b.ordinal ||
          (a.message.contextContentOffset ?? 0) - (b.message.contextContentOffset ?? 0)
      )
    expect(
      records
        .filter((row) => row.ordinal === 1)
        .map((row) => row.message.content)
        .join('')
    ).toBe(input.messages[1]!.content)
    expect(records.filter((row) => row.ordinal === 2)[0]?.message.content).toBe('Message 2')
    expect(db.get('thread')!.messages[2]!.thinking).toBe(input.messages[2]!.thinking)
  })
  it('preserves a short useful answer behind a multi-megabyte thinking trace', () => {
    db = new ChatDatabase(dir)
    const input = thread(1)
    input.messages[0] = {
      ...input.messages[0]!,
      role: 'assistant',
      content: 'Remember: booking currency CAD',
      thinking: 't'.repeat(2000000)
    }
    db.save(input)
    const page = db.contextPage('thread')!
    expect(page.records[0]?.message.content).toContain('currency CAD')
    expect(page.omitted).toBe(0)
    expect(page.done).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(2000)
  })
  it('recovers explicit controls on restart, validates them and removes them with deleted conversations', () => {
    db = new ChatDatabase(dir)
    db.save(thread(2))
    const controls = {
      version: 1 as const,
      forgotten: ['0'],
      pinned: [{ id: 'p', text: 'Use CAD' }],
      afterOrdinal: 1
    }
    db.memoryControls('thread', controls)
    db.close()
    db = new ChatDatabase(dir)
    expect(db.memoryControls('thread')).toEqual({ ...controls, revision: 1 })
    expect(() => db!.memoryControls('thread', { ...controls, afterOrdinal: -1 })).toThrow()
    db.remove('thread')
    db.save(thread(0))
    expect(db.memoryControls('thread').pinned).toEqual([])
  })
})

describe('RAM-CTX-013 malformed context records', () => {
  it('skips malformed JSON, field types, and receipt shapes without changing canonical rows', () => {
    db = new ChatDatabase(dir)
    db.save(thread(6))
    const raw = new DatabaseSync(join(dir, 'chats.sqlite'))
    const bad = [
      '{broken',
      JSON.stringify({ id: '1', role: 'user', content: 42 }),
      JSON.stringify({ id: '2', role: 'unsupported', content: 'Bad role' }),
      JSON.stringify({
        id: '3',
        role: 'assistant',
        content: 'False receipt',
        contextResult: { taskId: 'fake' }
      })
    ]
    for (const [ordinal, body] of bad.entries())
      raw
        .prepare('UPDATE messages SET body=? WHERE threadId=? AND ordinal=?')
        .run(body, 'thread', ordinal)
    raw
      .prepare('UPDATE messages SET body=? WHERE threadId=? AND ordinal=4')
      .run(
        JSON.stringify({ id: 'legacy', role: 'user', content: 'Remember: currency CAD' }),
        'thread'
      )
    const page = db.contextPage('thread')!
    expect(page.records.map((r) => r.message.id)).toEqual(['legacy', '5'])
    expect(page.records[0].message.createdAt).toBe(0)
    expect(page.corruptRecords).toBe(4)
    expect(page.corruptOrdinals?.slice().sort()).toEqual([0, 1, 2, 3])
    expect(page.done).toBe(true)
    expect(
      raw.prepare('SELECT body FROM messages WHERE threadId=? AND ordinal=0').get('thread')?.body
    ).toBe('{broken')
    raw.close()
  })
})

describe('Saved history storage telemetry', () => {
  it('never creates an archive or imports legacy transcripts when inspecting usage', () => {
    const missing = join(dir, 'absent')
    expect(chatStorageUsage(missing).initialized).toBe(false)
    expect(existsSync(missing)).toBe(false)
    writeFileSync(join(dir, 'legacy.json'), JSON.stringify(thread(3)))
    expect(chatStorageUsage(dir).initialized).toBe(false)
    expect(existsSync(join(dir, 'chats.sqlite'))).toBe(false)
  })
  it('counts durable headers without parsing message bodies and reflects deletes', () => {
    db = new ChatDatabase(dir)
    db.save(thread(3))
    db.save({ ...thread(2), id: 'another' })
    const raw = new DatabaseSync(join(dir, 'chats.sqlite'))
    raw.prepare('UPDATE messages SET body=? WHERE threadId=?').run('{broken', 'thread')
    const before = raw.prepare('SELECT body FROM messages WHERE threadId=?').all('thread')
    const usage = chatStorageUsage(dir)
    expect(usage).toMatchObject({ initialized: true, conversations: 2, messages: 5 })
    expect(usage.databaseBytes).toBeGreaterThan(0)
    expect(usage.journalBytes).toBeGreaterThanOrEqual(0)
    expect(raw.prepare('SELECT body FROM messages WHERE threadId=?').all('thread')).toEqual(before)
    db.remove('another')
    expect(db.storageUsage()).toMatchObject({ conversations: 1, messages: 3 })
    raw.close()
  })
})

describe('Bounded durable archive index', () => {
  it('retrieves an old source without hydrating the full transcript and survives restart', () => {
    db = new ChatDatabase(dir)
    const original = thread(1000)
    original.messages[0].content = 'Remember bookingConfirmation must use CAD'
    db.save(original)
    const found = db.archiveSearch('thread', 'bookingConfirmation')
    expect(found.records.some((row) => row.message.id === '0')).toBe(true)
    expect(found.index.builtChunks).toBeLessThanOrEqual(32)
    expect(found.index.complete).toBe(false)
    expect(found.records.length).toBeLessThanOrEqual(12)
    db.close()
    db = new ChatDatabase(dir)
    expect(db.archiveSearch('thread', 'bookingConfirmation').records[0]?.message.id).toBe('0')
  })
  it('resumes bounded Unicode chunks beyond the first excerpt and filters controls and scope', () => {
    db = new ChatDatabase(dir)
    const original = thread(2)
    original.messages[0].content =
      'x '.repeat(40000) + '決済通貨はカナダドルです bookingConfirmationCurrency CAD'
    original.messages[0].contextProjectRoot = '/A'
    db.save(original)
    let result = db.archiveSearch('thread', 'bookingConfirmationCurrency', '/A')
    for (let i = 0; i < 8 && !result.index.complete; i++)
      result = db.archiveSearch('thread', 'bookingConfirmationCurrency', '/A')
    expect(result.records.some((row) => row.message.content.includes('CAD'))).toBe(true)
    expect(result.records[0].message.contextContentOffset).toBeGreaterThan(32768)
    expect(db.archiveSearch('thread', 'bookingConfirmationCurrency', '/B').records).toEqual([])
    const controls = db.contextControls('thread')
    db.contextControls('thread', { ...controls, forgotten: ['0'] })
    expect(db.archiveSearch('thread', 'bookingConfirmationCurrency', '/A').records).toEqual([])
  })
  it('removes stale rewritten/deleted sources from the index and never returns another thread', () => {
    db = new ChatDatabase(dir)
    const original = thread(2)
    original.messages[0].content = 'Remember uniqueBookingRule CAD'
    db.save(original)
    expect(db.archiveSearch('thread', 'uniqueBookingRule').records.length).toBe(1)
    original.messages[0].content = 'Rewritten unrelated body'
    db.save(original)
    expect(db.archiveSearch('thread', 'uniqueBookingRule').records).toEqual([])
    db.save({
      ...original,
      id: 'other',
      messages: [{ ...original.messages[0], content: 'uniqueBookingRule secret' }]
    })
    expect(db.archiveSearch('thread', 'uniqueBookingRule').records).toEqual([])
    db.remove('other')
    expect(db.archiveSearch('other', 'uniqueBookingRule').records).toEqual([])
  })
})

it('reserves candidate capacity for rare identifiers beside very common archive terms', () => {
  db = new ChatDatabase(dir)
  const raw = new DatabaseSync(join(dir, 'chats.sqlite'))
  raw.exec('BEGIN')
  const chunk = raw.prepare(
    'INSERT INTO context_archive_chunks(threadId,ordinal,offset,text,sequence) VALUES(?,?,0,?,1) RETURNING chunkId'
  )
  const term = raw.prepare('INSERT INTO context_archive_terms VALUES(?,?,?)')
  for (let i = 0; i < 5000; i++) {
    const row = chunk.get('t', i, 'commonword')!
    term.run('t', 'commonword', row.chunkId!)
  }
  const rare = chunk.get('t', 5000, 'zebra')!
  term.run('t', 'zebra', rare.chunkId!)
  raw.exec('COMMIT')
  const hits = archiveCandidates(raw, 't', 'commonword zebra')
  expect(hits.some((hit) => hit.chunkId === rare.chunkId)).toBe(true)
  expect(hits.length).toBeLessThanOrEqual(64)
  expect(archiveCandidates(raw, 'other', 'commonword zebra')).toEqual([])
  raw.close()
})
