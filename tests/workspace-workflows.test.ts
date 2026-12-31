import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { utilityProcess } from 'electron'
import { codeScorer } from '../electron/main/services/cpu-search'
import { userDataRoot } from '../electron/main/services/paths'
import * as verification from '../electron/main/services/verify'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { applyPlan, replacementPlan, worktreePlan } from '../electron/main/services/review-plan'
import { reviewRegions, assembleRegions } from '../src/shared/review-regions'
import { restoreCheckpoint } from '../electron/main/services/checkpoints'
import { profileDelta, deltaPayload, deltaParts } from '../electron/main/services/profile-delta'
import {
  ericServicesPushSettings,
  type ErisProfileBundle
} from '../electron/main/services/ericservices'
import {
  offlineFetch,
  loopbackRequest,
  browserRequestAllowed
} from '../electron/main/services/offline'
import { githubDashboard } from '../electron/main/services/github-dashboard'
import { discoverTests } from '../electron/main/services/test-explorer'
import { workspaceGrep, workspaceGlob } from '../electron/main/services/workspace-scan'
import { readChunks, invalidateChunks } from '../electron/main/services/semantic-code'
import { verifyIntegration } from '../electron/main/services/integrated-check'
import { checkChangedArtifacts } from '../electron/main/services/agent/artifact-check'
import { schemaChars } from '../electron/main/services/agent/tool-manifest'
import { runWorkspaceCommand } from '../electron/main/services/shell-run'
import { CodeVectorIndex } from '../electron/main/services/code-vector-index'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'eris-workflows-'))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  invalidateChunks(dir)
  rmSync(dir, { recursive: true, force: true })
})
const write = (path: string, text: string) => writeFileSync(join(dir, path), text)
const read = (path: string) => readFileSync(join(dir, path), 'utf8')
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args], {
    cwd: dir,
    encoding: 'utf8'
  }).trim()
function repo() {
  git('init', '-q', '-b', 'main')
  write('alpha.ts', 'const x = 1\n')
  write('package.json', JSON.stringify({ scripts: { test: 'vitest run' } }))
  write('alpha.test.ts', "it('one',()=>{})")
  git('add', '.')
  git('commit', '-qm', 'base')
}

it('defers vector cache writes until the whole batch is valid and reuses duplicates', async () => {
  const cache = new CodeVectorIndex(':memory:', 'fixture', 'fixture')
  const compute = vi.fn(async (s: string) => (s === 'bad' ? [0] : Array(384).fill(1)))
  try {
    await expect(cache.embedBatch(['a', 'bad'], compute)).rejects.toThrow()
    expect(await cache.embedBatch(['a', 'a', 'b'], compute)).toHaveLength(3)
    expect(compute).toHaveBeenCalledTimes(4)
    await cache.embedBatch(['a', 'b'], compute)
    expect(compute).toHaveBeenCalledTimes(4)
  } finally {
    cache.close()
  }
})
it('keeps one worker per search and retires aborted batches', async () => {
  vi.stubEnv('ERIS_TEST_APPDATA', dir)
  const models = join(userDataRoot(), 'models', 'embeddings')
  mkdirSync(models, { recursive: true })
  writeFileSync(join(models, 'bge-small-en-v1.5-q8_0.gguf'), 'fixture')
  const kill = vi.fn()
  const fork = vi.spyOn(utilityProcess, 'fork').mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      kill,
      postMessage: ({ query }: { query: string }) => {
        if (query !== 'cancel') queueMicrotask(() => child.emit('message', [1]))
      }
    })
    return child as unknown as ReturnType<typeof utilityProcess.fork>
  })
  const first = codeScorer(dir)
  expect(await first('q', ['a'])).toEqual([1])
  expect(await first('q', ['b'])).toEqual([1])
  expect(fork).toHaveBeenCalledTimes(1)
  const stop = new AbortController()
  const second = codeScorer(dir)('cancel', ['z'], stop.signal)
  stop.abort()
  expect(await second).toBeNull()
  expect(fork).toHaveBeenCalledTimes(2)
  expect(kill).toHaveBeenCalledTimes(2)
})
it('reuses unchanged chunks and respects change invalidation', async () => {
  write('entry.ts', 'const a = 1')
  const a = await readChunks(dir, 'entry.ts', true)
  expect(await readChunks(dir, 'entry.ts', true)).toBe(a)
  invalidateChunks(dir, ['entry.ts'])
  expect(await readChunks(dir, 'entry.ts', true)).not.toBe(a)
  write('entry.ts', 'const a = 222')
  expect((await readChunks(dir, 'entry.ts', true))[0]?.text).toContain('222')
})
it('streams grep and glob rows before returning the final bounded list', async () => {
  write('entry.ts', 'findme\nfindme\n')
  const rows: string[] = []
  const found = await workspaceGrep(dir, 'findme', { progress: (h) => rows.push(h.text) })
  expect(rows).toEqual(found.hits.map((h) => h.text))
  expect(rows).toHaveLength(2)
  const paths: string[] = []
  expect(workspaceGlob(dir, '**/*', 100, undefined, (p) => paths.push(p)).paths).toEqual(paths)
  expect(paths).toContain('entry.ts')
})
it('preserves independent changes, blank lines and line endings when combining hunks', () => {
  const base = 'a\r\nb\r\nc\r\n'
  const regions = reviewRegions(base, 'A\r\nb\r\nC\r\n', 'X\r\nb\r\nZ\r\n')
  expect(assembleRegions(regions, {})).toEqual('X\r\nb\r\nZ\r\n')
  expect(assembleRegions(regions, { 0: 'proposed' })).toEqual('A\r\nb\r\nZ\r\n')
})
it.each([
  ['a\nb\n', 'a\nnew\nb\n'],
  ['a\nb', 'b'],
  ['', 'alpha'],
  ['a\nb\nc', 'x\ny\nz'],
  ['a\nb', '']
])('round trips text edits %s', (base, value) => {
  const parts = reviewRegions(base, value, base)
  expect(assembleRegions(parts, Object.fromEntries(parts.map((_, i) => [i, 'proposed'])))).toBe(
    value
  )
})
it('previews more than 400 literal matches and restores a multi-file checkpoint', async () => {
  write('a.ts', 'foo\n'.repeat(410))
  write('b.ts', 'foo')
  write('ignore.ts', 'foo')
  const plan = await replacementPlan(
    dir,
    ['a.ts', 'b.ts', 'ignore.ts'],
    'foo',
    '$1',
    '*.ts',
    'ignore.*'
  )
  expect(plan.files.map((f) => f.matches)).toEqual([410, 1])
  const id = applyPlan(
    dir,
    plan,
    plan.files.map((f) => ({ path: f.path, content: f.proposed }))
  )
  expect(read('b.ts')).toBe('$1')
  expect(read('ignore.ts')).toBe('foo')
  expect(restoreCheckpoint(dir, id).restored).toBe(2)
  expect(read('a.ts')).toBe('foo\n'.repeat(410))
})
it('fails the whole selection before changing the first file on a stale preview', async () => {
  write('a.ts', 'foo')
  write('b.ts', 'foo')
  const plan = await replacementPlan(dir, ['a.ts', 'b.ts'], 'foo', 'bar', '', '')
  write('b.ts', 'typed')
  expect(() =>
    applyPlan(
      dir,
      plan,
      plan.files.map((f) => ({ path: f.path, content: f.proposed }))
    )
  ).toThrow(/changed/i)
  expect(read('a.ts')).toBe('foo')
  expect(read('b.ts')).toBe('typed')
})
it('supports selective application from a real worktree without merging its branch', async () => {
  repo()
  const tree = join(dir, 'job')
  git('worktree', 'add', '-q', '-b', 'proposal', tree)
  write('job/alpha.ts', 'const x = 2\n')
  write('job/beta.ts', 'const y = 3\n')
  const pending = await worktreePlan(dir, 'proposal', tree)
  expect(pending.files.map((f) => f.path)).toEqual(['alpha.ts', 'beta.ts'])
  expect(read('alpha.ts')).toContain('= 1')
  expect(git('-C', tree, 'diff', '--cached')).toBe('')
  git('-C', tree, 'add', '.')
  git('-C', tree, 'commit', '-qm', 'proposal')
  const plan = await worktreePlan(dir, 'proposal', tree)
  expect(plan.files.map((f) => f.path)).toEqual(['alpha.ts', 'beta.ts'])
  expect(read('alpha.ts')).toContain('= 1')
  applyPlan(dir, plan, [{ path: 'alpha.ts', content: plan.files[0]!.proposed }])
  expect(read('alpha.ts')).toContain('= 2')
  expect(git('branch', '--show-current')).toBe('main')
})
it('records a declined integrated check separately and detects destination changes', async () => {
  repo()
  const sha = git('rev-parse', 'HEAD')
  const check = () => verifyIntegration(dir, sha, ['alpha.ts'], undefined, async () => false)
  expect((await check()).status).toBe('not-run')
  write('alpha.ts', 'newer')
  expect((await check()).status).toBe('stale')
})
it('binds passing and failing checks to the integrated commit and invalidates edits during verification', async () => {
  repo()
  const sha = git('rev-parse', 'HEAD')
  const check = () => verifyIntegration(dir, sha, ['alpha.ts'], undefined, async () => true)
  const run = vi.spyOn(verification, 'runVerify')
  run.mockResolvedValueOnce({ command: 'test', ok: false, detail: 'incompatible change' })
  expect(await check()).toMatchObject({
    commit: sha,
    status: 'failed',
    detail: 'test\nincompatible change'
  })
  run.mockResolvedValueOnce({ command: 'test', ok: true, detail: 'ok' })
  expect((await check()).status).toBe('passed')
  run.mockImplementationOnce(async () => {
    write('alpha.ts', 'newer')
    return { command: 'test', ok: true, detail: 'ok' }
  })
  expect((await check()).status).toBe('stale')
})
it('discovers test locations and keeps package paths distinct', async () => {
  mkdirSync(join(dir, 'app'))
  write('app/a.test.ts', "\nit('same name',()=>{})")
  write('a.test.ts', "test('same name',()=>{})")
  const files = await discoverTests(dir, ['app/a.test.ts', 'a.test.ts'])
  expect(files.map((f) => f.tests[0]!.line)).toEqual([2, 1])
})
it('loads the device policy at startup and guards both transports until restart', async () => {
  vi.stubEnv('ERIS_TEST_APPDATA', dir)
  vi.stubEnv('ERIS_DEVICE_OFFLINE', undefined)
  const transport = vi.fn(async () => new Response('ok'))
  vi.stubGlobal('fetch', transport)
  const beforeRequest = vi.fn()
  vi.doMock('electron', () => ({
    session: { defaultSession: { webRequest: { onBeforeRequest: beforeRequest } } }
  }))
  try {
    const policy = await import('../electron/main/services/offline-device')
    expect(policy.saveDevicePolicy(true)).toEqual({ enabled: true, active: false })
    policy.activateDevicePolicy()
    const callback = vi.fn()
    beforeRequest.mock.calls[0]![0]({ url: 'https://example.invalid' }, callback)
    expect(callback).toHaveBeenCalledWith({ cancel: true })
    await expect(fetch('https://example.invalid')).rejects.toThrow(/offline/i)
    expect(transport).not.toHaveBeenCalled()
    await fetch('http://localhost:11434')
    expect(transport).toHaveBeenCalledTimes(1)
    expect(policy.saveDevicePolicy(false)).toEqual({ enabled: false, active: true })
  } finally {
    vi.doUnmock('electron')
  }
})
it('blocks outbound network and host commands offline while preserving loopback', async () => {
  vi.stubEnv('ERIS_DEVICE_OFFLINE', '1')
  const transport = vi.fn(async () => new Response('ok'))
  const request = offlineFetch(transport)
  await expect(request('https://example.com')).rejects.toThrow(/offline/i)
  expect(transport).not.toHaveBeenCalled()
  expect(browserRequestAllowed('https://example.com')).toBe(false)
  expect(loopbackRequest('http://[::1]:8080')).toBe(true)
  expect(loopbackRequest('https://localhost.example.com')).toBe(false)
  await request('http://127.0.0.1:11434')
  expect(transport).toHaveBeenCalledWith('http://127.0.0.1:11434', { redirect: 'error' })
  expect((await runWorkspaceCommand(dir, 'echo test')).executionBoundary).toBe('blocked')
})
it('paginates GitHub results, distinguishes scanner status and omits secret data', async () => {
  const fetcher = vi.fn(async (input: URL) => {
    const url = new URL(input.toString())
    if (url.pathname.endsWith('/check-runs'))
      return Response.json({
        check_runs: [
          {
            name: 'CI',
            conclusion: 'failure',
            id: 2,
            details_url: 'https://github.com/o/r/actions/runs/3/job/7'
          }
        ]
      })
    if (url.pathname.endsWith('/actions/jobs/7'))
      return Response.json({ head_sha: 'abcdef', steps: [{ name: 'Test', conclusion: 'failure' }] })
    if (url.pathname.endsWith('secret-scanning/alerts'))
      return Response.json([{ number: 7, secret: 'private-fixture', secret_type: 'fixture' }])
    if (url.pathname.endsWith('code-scanning/alerts'))
      return Response.json({ message: 'Code scanning is disabled' }, { status: 404 })
    if (url.pathname.endsWith('dependabot/alerts')) return Response.json({}, { status: 403 })
    if (url.pathname.endsWith('issues')) {
      if (url.searchParams.get('page') === '2')
        return Response.json([{ number: 2, title: 'second' }])
      return Response.json([{ number: 1, title: 'first' }], {
        headers: { link: '<https://api.github.com/repos/o/r/issues?page=2>; rel="next"' }
      })
    }
    return Response.json([])
  })
  vi.stubGlobal('fetch', fetcher)
  const result = await githubDashboard(
    { host: 'github.com', owner: 'o', repo: 'r' },
    'fixture',
    'main',
    'abcdef'
  )
  expect(result.rows.map((r) => r.state)).toEqual(
    expect.arrayContaining(['disabled', 'access denied'])
  )
  expect(JSON.stringify(result)).not.toContain('private-fixture')
  expect(result.rows.map((r) => r.label)).toContain('CI · Test')
  expect(result.rows.map((r) => r.label)).toContain('#2 second')
})
it('sends only versioned changes to capable endpoints and preserves legacy PUT otherwise', async () => {
  const before: ErisProfileBundle = {
    version: 2,
    settings: {},
    userSkills: [{ id: 'one', name: 'one', description: '', body: 'old' }]
  }
  const after: ErisProfileBundle = { ...before, userSkills: [] }
  const patch = profileDelta(before, after, 'rev')
  expect(patch.changes).toMatchObject([{ value: null }])
  expect(deltaPayload(patch).encoded).not.toContain('"old"')
  const requests: RequestInit[] = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    requests.push(opts)
    return Response.json({ ok: true })
  })
  await ericServicesPushSettings('https://example.invalid', 'fixture', {}, null, after, patch)
  await ericServicesPushSettings('https://example.invalid', 'fixture', {}, null, after)
  expect(requests.map((r) => r.method)).toEqual(['PATCH', 'PUT'])
  expect(JSON.parse(String(requests[0]!.body)).profileDelta).toEqual(patch)
})
it('reassembles split Unicode records and retries only transient failures with the same key', async () => {
  const before: ErisProfileBundle = { version: 2, settings: {}, userSkills: [] }
  const after: ErisProfileBundle = {
    ...before,
    userSkills: [{ id: 'a', name: 'a', description: '', body: '🍐'.repeat(100) }]
  }
  const patch = profileDelta(before, after, 'rev')
  const delta = deltaPayload(patch)
  const parts = Array.from(deltaParts(delta, 'rev', 71))
  expect(parts.length).toBeGreaterThan(1)
  expect(
    Buffer.concat(
      parts.map((p) => Buffer.from(JSON.parse(p.encoded).profileDeltaPart.data, 'base64'))
    ).toString()
  ).toEqual(delta.encoded)
  const keys: string[] = []
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    keys.push(new Headers(opts.headers).get('Idempotency-Key')!)
    return Response.json({ ok: false }, { status: keys.length === 1 ? 503 : 409 })
  })
  const result = await ericServicesPushSettings(
    'https://example.invalid',
    'fixture',
    {},
    null,
    after,
    patch
  )
  expect(result.ok).toBe(false)
  expect(keys).toEqual([delta.idempotencyKey, delta.idempotencyKey])
})
it('preserves manifest budgets and aborts artifact checks', async () => {
  const tools = [
    {
      type: 'function' as const,
      function: { name: 'read', description: 'Read', parameters: { type: 'object' } }
    }
  ]
  expect(schemaChars(tools)).toBe(JSON.stringify(tools).length)
  const signal = AbortSignal.abort()
  await expect(checkChangedArtifacts(dir, ['a.ts'], signal)).rejects.toThrow()
})
