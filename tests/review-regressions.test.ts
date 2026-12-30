import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { readTextFile, saveEditorText, previewFileBytes } from '../electron/main/services/files'
import { workspaceGlob, workspaceGrep } from '../electron/main/services/workspace-scan'
import {
  gitStatus,
  gitDiff,
  gitStage,
  gitUnstage,
  gitCommit,
  commitGitPreview,
  gitHunks,
  stageHunk
} from '../electron/main/services/git-service'
import { semanticCode } from '../electron/main/services/semantic-code'
import { verificationPlan, verificationRoots, runVerify } from '../electron/main/services/verify'
import {
  beginEvalBatch,
  recordEvalCase,
  scoreEvalResults,
  appendEvalResults,
  listEvalResults
} from '../electron/main/services/eval-store'
import type { EvalResult } from '../src/shared/evals'
import { CredentialStore } from '../electron/main/services/credential-store'
import { commandNeedsApproval } from '../electron/main/services/command-approval'
import type { AppSettings } from '../src/shared/settings-schema'
const state = vi.hoisted(() => ({ dir: '' }))
vi.mock('../electron/main/services/paths', async (original) => ({
  ...(await original<object>()),
  userDataRoot: () => state.dir
}))
const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'eris-review-'))
  roots.push(root)
  state.dir = root
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})
it('refuses lossy decoding and checks the baseline, including deletion', async () => {
  const path = join(fixture(), 'a.txt')
  writeFileSync(path, Buffer.from([0x80, 0xff]))
  expect(() => readTextFile(path)).toThrow('encoding')
  writeFileSync(path, '\ufeffhello\r\n')
  const { content } = readTextFile(path)
  expect(content).toBe('\ufeffhello\r\n')
  expect(await saveEditorText(path, 'edit', content)).toBe(true)
  expect(await saveEditorText(path, 'late', content)).toEqual({ conflict: 'edit' })
  expect(readFileSync(path, 'utf8')).toBe('edit')
  rmSync(path)
  expect(await saveEditorText(path, 'late', 'edit')).toEqual({ conflict: null })
  expect(await saveEditorText(path, 'recreate', null)).toBe(true)
})
it('returns root and nested mention candidates and marks incomplete searches', async () => {
  const root = fixture()
  mkdirSync(join(root, 'lib'))
  writeFileSync(join(root, 'root.ts'), 'alpha\nALPHA')
  writeFileSync(join(root, 'lib', 'test.py'), 'ALPHA\nALPHA')
  expect(workspaceGlob(root, '**/*.{ts,tsx,js,jsx,py,go,rs,md}').paths.sort()).toEqual([
    'lib/test.py',
    'root.ts'
  ])
  expect((await workspaceGrep(root, 'ALPHA', { glob: '**/*.ts' })).hits.map((h) => h.line)).toEqual(
    [2]
  )
  const stop = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(stop, 0, 1)
  expect((await workspaceGrep(root, 'text', { stop })).detail).toMatch(/cancelled/i)
  expect(workspaceGlob(root, '**/*', 40, stop).detail).toMatch(/cancelled/i)
  expect((await workspaceGrep(root, '[')).ok).toBe(false)
  expect((await workspaceGrep(root, 'ALPHA', { maxResults: 1 })).detail).toMatch(/Partial/)
})
it('scores a local chunk beyond the first 96 candidates', async () => {
  const root = fixture()
  const paths = Array.from({ length: 104 }, (_, i) => i + '.ts')
  for (const path of paths) writeFileSync(join(root, path), 'const n=1')
  const hits = await semanticCode(root, paths, 'find', async (_q, docs) =>
    docs.map((s) => (s.startsWith('103.ts') ? 1 : 0))
  )
  expect(hits[0]?.path).toBe('103.ts')
})
it('preserves a partial index, dotted branches and literal names across rename and commit', async () => {
  const root = fixture()
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  git('init', '--initial-branch=release/0.7.16')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  writeFileSync(join(root, 'one.ts'), 'first')
  git('add', 'one.ts')
  git('commit', '-m', 'base')
  const name = 'two [v1] é.ts'
  renameSync(join(root, 'one.ts'), join(root, name))
  expect((await gitStage(root, ['one.ts', name])).ok).toBe(true)
  const status = await gitStatus(root)
  expect(status.branch).toBe('release/0.7.16')
  expect(status.entries).toMatchObject([{ path: name, previousPath: 'one.ts' }])
  expect((await gitUnstage(root, ['one.ts', name])).ok).toBe(true)
  await gitStage(root, ['one.ts', name])
  writeFileSync(join(root, name), 'later')
  writeFileSync(join(root, 'other.md'), 'note')
  const { diff, review } = await gitDiff(root)
  expect(diff).toContain('note')
  writeFileSync(join(root, 'other.md'), 'changed')
  expect((await commitGitPreview(root, 'stale', 'all', review!.all!, () => true)).ok).toBe(false)
  expect(diff).toContain('Staged')
  expect(diff).toContain('Unstaged')
  expect(diff).toContain('other.md')
  expect((await commitGitPreview(root, 'rename', 'staged', review!.staged, () => true)).ok).toBe(
    true
  )
  expect(git('show', 'HEAD:' + name)).toBe('first')
  expect(readFileSync(join(root, name), 'utf8')).toBe('later')
  const lines = Array.from({ length: 30 }, (_, i) => 'line' + i)
  writeFileSync(join(root, name), lines.join('\n') + '\n')
  await gitStage(root, [name])
  await gitCommit(root, 'lines')
  lines[1] = 'first hunk'
  lines[28] = 'second hunk'
  writeFileSync(join(root, name), lines.join('\n') + '\n')
  const hunks = await gitHunks(root, name, false)
  expect(hunks).toHaveLength(2)
  expect((await stageHunk(root, name, false, hunks[0].id)).ok).toBe(true)
  expect(git('diff', '--cached')).toContain('first hunk')
  expect(git('diff', '--cached')).not.toContain('second hunk')
  expect((await stageHunk(root, name, false, hunks[0].id)).ok).toBe(false)
  const [indexed] = await gitHunks(root, name, true)
  expect((await stageHunk(root, name, true, indexed.id)).ok).toBe(true)
  expect(git('diff', '--cached')).toBe('')
})
it('finds a late declaration and signals interrupted semantic coverage', async () => {
  const root = fixture()
  writeFileSync(
    join(root, 'big.ts'),
    'export function filler(){ return 1 }\n'.repeat(900) + 'export function matchTail(){ return 1 }'
  )
  const hits = await semanticCode(root, ['big.ts'], 'tail', async (_q, docs) =>
    docs.map((s) => (s.includes('matchTail') ? 1 : 0))
  )
  expect(hits[0].text).toContain('matchTail')
  const partial = vi.fn()
  await semanticCode(root, ['big.ts'], 'tail', async () => null, undefined, false, partial)
  expect(partial).toHaveBeenCalledWith(0, 1)
})
it('scopes verification and permission to the nearest changed package', async () => {
  const root = fixture()
  const pkg = join(root, 'packages', 'sub')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(root, 'pnpm-lock.yaml'), '')
  writeFileSync(join(root, 'go.mod'), '')
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }))
  const changedPaths = ['packages/sub/src/a.ts', 'packages/sub/src/b.ts']
  expect(verificationRoots(root, changedPaths)).toEqual([pkg])
  expect(verificationRoots(root, [...changedPaths, 'main.go'])).toEqual([pkg, root])
  expect(() => verificationRoots(root, ['../other/x.go'])).toThrow('outside')
  const approveCheck = vi.fn(async () => false)
  const result = await runVerify(root, undefined, { changedPaths, approveCheck })
  expect(result.ok).toBe(false)
  expect(approveCheck).toHaveBeenCalledTimes(1)
  expect(approveCheck).toHaveBeenCalledWith(expect.stringMatching(/sub.*pnpm run test/))
})
it('plans each runtime in mixed projects without implicit installation', () => {
  const root = fixture()
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }))
  for (const file of ['go.mod', 'pyproject.toml', 'pnpm-lock.yaml', 'Cargo.toml'])
    writeFileSync(join(root, file), '')
  expect(
    verificationPlan(root, { verificationByRoot: { [root.replaceAll('\\', '/')]: ['go'] } })
  ).toEqual(['go test ./...'])
  expect(verificationPlan(root)).toEqual([
    'pnpm run test',
    'go test ./...',
    'cargo test --offline',
    expect.stringMatching(/-m pytest$/)
  ])
})
it('excludes unusable evidence and resumes only a compatible batch', () => {
  const root = fixture()
  const batch = beginEvalBatch('test', 3, false)
  const row: EvalResult = {
    batchId: batch.id,
    model: 'local:fixture',
    intent: 'edit',
    steps: 1,
    durationMs: 1,
    ok: true,
    taskId: 't',
    taskTitle: 'Fixture',
    source: 'builtin',
    agentId: 'agent',
    checks: [],
    toolCalls: 0,
    toolErrors: 0,
    answer: '',
    at: new Date().toISOString()
  }
  recordEvalCase(batch, 0, row)
  recordEvalCase(batch, 1, { ...row, status: 'cancelled', ok: false })
  expect(beginEvalBatch('test', 3, true).next).toBe(1)
  expect(() => beginEvalBatch('other', 3, true)).toThrow('compatible')
  expect(
    scoreEvalResults([
      row,
      { ...row, status: 'cancelled' },
      { ...row, failureCategory: 'fixture_invalid' },
      { ...row, status: 'error' }
    ])[0].runs
  ).toBe(1)
  const path = join(root, 'eval-results.json')
  const original = readFileSync(path, 'utf8')
  writeFileSync(path, '{broken')
  expect(() => appendEvalResults([{ ...row, taskId: 'recovered' }])).toThrow('retained')
  expect(() => beginEvalBatch('test', 1, false)).toThrow()
  expect(readFileSync(path, 'utf8')).toBe('{broken')
  writeFileSync(path, original)
  expect(listEvalResults().at(-1)?.taskId).toBe('recovered')
  expect(listEvalResults().filter((r) => r.taskId === 'recovered')).toHaveLength(1)
})
it('uses the vault on fresh profiles and honors strict approval even for allowlisted inspections', () => {
  const root = fixture()
  const store = new CredentialStore(() => root, {
    available: () => true,
    encrypt: (s) => Buffer.from(s),
    decrypt: (b) => b.toString()
  })
  expect(store.status()).toEqual({ policy: 'vault', legacyPending: false, plaintextRemaining: false })
  const fallback = new CredentialStore(() => root, {
    available: () => false,
    encrypt: () => { throw new Error('No OS vault') },
    decrypt: () => { throw new Error('No OS vault') }
  })
  expect(fallback.status()).toEqual({ policy: 'local', legacyPending: false, plaintextRemaining: false })
  expect(
    commandNeedsApproval(
      { agent: { commandApproval: 'strict', allowedCommands: ['pwd'] } } as AppSettings,
      'run',
      'pwd'
    )
  ).toBe(true)
})

it('keeps synced copies on delete here and filters only exact deleted versions across devices', async () => {
  const { deletionLedger } = await import('../electron/main/services/profile-deletions')
  const account = {
    linked: true,
    username: 'test',
    apiBase: 'https://fixture.invalid'
  } as AppSettings['ericServices']
  const chat = {
    id: 'chat',
    title: 'Sample',
    model: 'local',
    createdAt: 1,
    updatedAt: 1,
    messages: []
  }
  const remote = { version: 2 as const, settings: {}, userSkills: [], chats: [chat] }
  fixture()
  const local = deletionLedger(account)
  local.record(null, chat, false)
  expect(local.filter(remote).chats).toHaveLength(0)
  expect(local.filter({ ...remote, chats: [] }, remote).chats).toHaveLength(1)
  expect(local.state.everywhere).toHaveLength(0)
  local.record(null, chat, true)
  fixture()
  const other = deletionLedger(account)
  other.merge(local.state.everywhere)
  expect(other.filter(remote).chats).toHaveLength(0)
  expect(other.filter({ ...remote, chats: [{ ...chat, title: 'Changed' }] }).chats).toHaveLength(1)
  expect(deletionLedger({ ...account, username: 'other' }).filter(remote).chats).toHaveLength(1)
})
it('admits a second native sequence only with a measured reserve', async () => {
  const { createChatContext, contextCreateOptions } =
    await import('../electron/main/services/vram-fit')
  const model = {
    fileInsights: {
      estimateContextResourceRequirements: () => ({ gpuVram: 100000000, cpuRam: 100000000 })
    }
  }
  const options = contextCreateOptions(512, 2048, false)
  const create = async (o: typeof options) => o.sequences
  expect(
    await createChatContext(create, options, model, async () => ({ used: 1, total: 1e9 }), true)
  ).toBe(1)
  expect(
    await createChatContext(create, options, model, async () => ({ used: 1, total: 5e9 }), true)
  ).toBe(2)
  expect(
    await createChatContext(create, options, model, async () => ({ used: 1, total: 5e9 }), false)
  ).toBe(1)
})

it('rejects late shell exits and isolates the scrollback of each terminal', async () => {
  const { ensurePtySession, disposePtySession, writePty, listPtySessions } =
    await import('../electron/main/services/pty-session')
  const root = fixture()
  const exits: Array<(event: { exitCode: number }) => void> = []
  const output: Array<(text: string) => void> = []
  const input: string[] = []
  const spawn = (() => ({
    pid: output.length + 1,
    onExit: (cb: (typeof exits)[number]) => exits.push(cb),
    onData: (cb: (typeof output)[number]) => output.push(cb),
    resize: () => {},
    kill: () => {},
    write: (data: string) => input.push(data)
  })) as unknown as typeof import('node-pty').spawn
  try {
    ensurePtySession(root, 80, 24, 'A', spawn)
    disposePtySession('A')
    ensurePtySession(root, 80, 24, 'A', spawn)
    ensurePtySession(root, 80, 24, 'B', spawn)
    output[0]('old')
    exits[0]({ exitCode: 0 })
    output[1]('active')
    expect(ensurePtySession(root, 80, 24, 'A', spawn).history).toBe('active')
    expect(ensurePtySession(root, 80, 24, 'B', spawn).history).toBe('')
    expect(listPtySessions(root)).toHaveLength(2)
    expect(writePty('hello', 'A').ok).toBe(true)
    expect(input).toEqual(['hello'])
  } finally {
    disposePtySession()
  }
})

it('recovers an explicitly saved draft with its original disk baseline and clears it', async () => {
  const { electronVault } = await import('../electron/main/services/credential-store')
  const { saveDraft, readDraft, clearDraft } =
    await import('../electron/main/services/editor-drafts')
  const path = join(fixture(), 'source.ts')
  vi.spyOn(electronVault, 'available').mockReturnValue(true)
  vi.spyOn(electronVault, 'encrypt').mockImplementation((s) => Buffer.from(s).reverse())
  vi.spyOn(electronVault, 'decrypt').mockImplementation((b) => b.reverse().toString())
  try {
    await saveDraft(path, 'unsaved', 'old')
    expect(await readDraft(path)).toEqual({ content: 'unsaved', baseline: 'old' })
    await clearDraft(path)
    expect(await readDraft(path)).toBe(null)
  } finally {
    vi.restoreAllMocks()
  }
})

import { mapWithLimit, collectReview } from '../electron/main/services/agent/read-batch'
it('drains independent reviewers and returns evidence and failures in the original order', async () => {
  const events: string[] = []
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const reviews = await mapWithLimit(['a', 'b'], 2, (child) =>
    collectReview<{ type: string }, string, [string]>(async function* (record) {
      events.push(child)
      if (child === 'a') await gate
      else resume()
      record(child)
      yield { type: 'tool' }
      yield { type: 'answer' }
      if (child === 'b') throw Error('child stopped')
      return child
    })
  )
  expect(events).toEqual(['a', 'b'])
  expect(reviews.map((r) => r.receipts)).toEqual([[['a']], [['b']]])
  expect(reviews[0].events).toEqual([{ type: 'tool' }])
  expect(reviews[0].result).toBe('a')
  expect(reviews[1].result).toMatchObject({ ok: false, mutated: false })
})

it('previews legacy and binary files without turning them into editable text', async () => {
  const path = join(fixture(), 'sample.txt')
  for (const [bytes, text] of [
    [Buffer.from('\uFEFFRésumé', 'utf16le'), 'Résumé'],
    [Buffer.from('café', 'latin1'), 'café'],
    [Buffer.from([0, 1, 255]), '0001ff']
  ] as const) {
    writeFileSync(path, bytes)
    expect(() => readTextFile(path)).toThrow()
    expect((await previewFileBytes(path)).content).toBe(text)
    expect(readFileSync(path)).toEqual(bytes)
  }
})
