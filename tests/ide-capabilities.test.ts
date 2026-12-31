import { providerInfill } from '../electron/main/services/provider-infill'
import { typedRemainder, infillStops, completionInsertion, completionWindow } from '../src/shared/inline-completion'
import * as settingsService from '../electron/main/services/settings'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync } from 'fs'
import { restoreCheckpoint } from '../electron/main/services/checkpoints'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'
import { languageCapabilities } from '../src/shared/ide-capabilities'
import {
  applyLanguageTextEdits,
  singleDocumentEdits,
  previewLanguageEdit,
  applyLanguageEdit
} from '../electron/main/services/language-edits'
import { setWorkspaceTrusted } from '../electron/main/services/workspace-trust'
import { DapSession } from '../electron/main/services/dap-session'
import { DapDebugger } from '../electron/main/services/dap-debugger'
import {
  listLaunchConfigs,
  saveLaunchConfigs,
  debugStepInto,
  debugStepOver,
  debugStepOut,
  startDebug,
  stopDebug,
  getDebugState
} from '../electron/main/services/debug-service'
const edits = vi.hoisted(() => ({ response: [] as unknown }))
vi.mock('../electron/main/services/language-servers', () => ({
  lspDidChange: vi.fn(),
  negotiatedEditRequest: vi.fn(async () => ({ response: edits.response, version: 2 }))
}))
vi.mock('../electron/main/services/code-index', () => ({ notifyWorkspaceFilesChanged: vi.fn() }))
vi.mock('../electron/main/services/workspace-search', () => ({
  invalidateWorkspaceSearchCache: vi.fn()
}))
const roots: string[] = []
function root() {
  const p = mkdtempSync(join(tmpdir(), 'eris-capability-'))
  roots.push(p)
  return p
}
afterEach(() => {
  vi.useRealTimers()
  for (const p of roots.splice(0))
    rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
const replacement = [
  { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: 'new' }
]
describe('negotiated language edits', () => {
  it('records and restores a rename across a workspace alias and physical file URIs', async () => {
    const physical = realpathSync(root())
    const alias = join(root(), 'opened')
    symlinkSync(physical, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const path = join(alias, 'a.ts')
    const other = join(physical, 'b.ts')
    writeFileSync(path, 'old')
    writeFileSync(other, 'old')
    edits.response = {
      changes: { [pathToFileURL(path).href]: replacement, [pathToFileURL(other).href]: replacement }
    }
    const [preview] = await previewLanguageEdit(
      alias, { path, text: 'old', kind: 'rename', params: {} }, 1, () => true
    )
    const result = await applyLanguageEdit(alias, preview.id!, 1, () => true)
    const contents = () => [path, other].map((p) => readFileSync(p, 'utf8'))
    expect(contents()).toEqual(['new', 'new'])
    expect(restoreCheckpoint(alias, result.checkpointId).restored).toBe(2)
    expect(contents()).toEqual(['old', 'old'])
  })
  it('preflights every target of a project rename and applies only the reviewed versions', async () => {
    const workspace = root(),
      path = join(workspace, 'a.ts'),
      other = join(workspace, 'b.ts')
    writeFileSync(path, 'old')
    writeFileSync(other, 'old')
    edits.response = {
      changes: { [pathToFileURL(path).href]: replacement, [pathToFileURL(other).href]: replacement }
    }
    const preview = async () =>
      (
        await previewLanguageEdit(
          workspace,
          { path, text: 'old', kind: 'rename', params: {} },
          1,
          () => true
        )
      )[0]
    const stale = await preview()
    expect(stale.files).toHaveLength(2)
    writeFileSync(other, 'changed')
    await expect(applyLanguageEdit(workspace, stale.id!, 1, () => true)).rejects.toThrow('changed')
    expect(readFileSync(path, 'utf8')).toBe('old')
    writeFileSync(other, 'old')
    const fresh = await preview()
    await applyLanguageEdit(workspace, fresh.id!, 1, () => true)
    expect([path, other].map((p) => readFileSync(p, 'utf8'))).toEqual(['new', 'new'])
  })
  it('does not advertise missing, false or unready server capabilities', () => {
    expect(languageCapabilities('fixture', {}).formatting).toBe(false)
    expect(
      languageCapabilities('fixture', { renameProvider: { prepareProvider: true } }).rename
    ).toBe(true)
    expect(languageCapabilities('fixture', { renameProvider: true }, false).rename).toBe(false)
  })
  it('uses UTF-16 positions, preserves CRLF and rejects overlapping/outside edits', () => {
    expect(applyLanguageTextEdits('old\r\nnext', replacement)).toBe('new\r\nnext')
    expect(
      applyLanguageTextEdits('😀x', [
        {
          range: { start: { line: 0, character: 2 }, end: { line: 0, character: 3 } },
          newText: 'y'
        }
      ])
    ).toBe('😀y')
    expect(() => applyLanguageTextEdits('old', [...replacement, ...replacement])).toThrow(
      'Overlapping'
    )
    expect(() => applyLanguageTextEdits('a', replacement)).toThrow('outside')
  })
  it('refuses multi-file/resource changes and mismatched document versions', () => {
    const path = join(root(), 'a.ts'),
      uri = pathToFileURL(path).href
    expect(
      singleDocumentEdits(
        { documentChanges: [{ textDocument: { uri, version: 2 }, edits: replacement }] },
        path,
        2
      )
    ).toEqual(replacement)
    expect(() =>
      singleDocumentEdits(
        { documentChanges: [{ textDocument: { uri, version: 1 }, edits: replacement }] },
        path,
        2
      )
    ).toThrow('Stale')
    expect(() =>
      singleDocumentEdits(
        { changes: { [uri]: replacement, 'file:///outside.ts': replacement } },
        path,
        2
      )
    ).toThrow('Multi-file')
    expect(() =>
      singleDocumentEdits({ documentChanges: [{ kind: 'delete', uri }] }, path, 2)
    ).toThrow('Resource')
  })
  it('preserves dirty and raced disk changes; binds previews to owner, expiry, workspace and one confirmation', async () => {
    const workspace = root(),
      path = join(workspace, 'a.ts')
    writeFileSync(path, 'old')
    edits.response = replacement
    await expect(
      previewLanguageEdit(
        workspace,
        { path, text: 'dirty', kind: 'formatting', params: {} },
        1,
        () => true
      )
    ).rejects.toThrow('dirty')
    const input = { path, text: 'old', kind: 'formatting' as const, params: {} }
    const [preview] = await previewLanguageEdit(workspace, input, 1, () => true)
    await expect(applyLanguageEdit(workspace, preview.id!, 2, () => true)).rejects.toThrow('owner')
    writeFileSync(path, 'raced')
    await expect(applyLanguageEdit(workspace, preview.id!, 1, () => true)).rejects.toThrow(
      'changed'
    )
    expect(readFileSync(path, 'utf8')).toBe('raced')
    writeFileSync(path, 'old')
    const [fresh] = await previewLanguageEdit(workspace, input, 1, () => true)
    const result = await applyLanguageEdit(workspace, fresh.id!, 1, () => true)
    expect(result.content).toBe('new')
    expect(readFileSync(path, 'utf8')).toBe('new')
    await expect(applyLanguageEdit(workspace, fresh.id!, 1, () => true)).rejects.toThrow('expired')
    writeFileSync(path, 'old')
    const [expires] = await previewLanguageEdit(workspace, input, 1, () => true)
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 130000)
    await expect(applyLanguageEdit(workspace, expires.id!, 1, () => true)).rejects.toThrow(
      'expired'
    )
  })
})
describe('debug adapter fixtures', () => {
  const fixture = resolve('tests/fixtures/dap-adapter.cjs')
  it('preserves unsupported launch configuration types and rejects them before process launch', async () => {
    const workspace = root()
    saveLaunchConfigs(workspace, [
      { id: 'python', name: 'unsupported', type: 'python', request: 'attach', program: '' }
    ])
    expect(listLaunchConfigs(workspace)[0]).toMatchObject({ type: 'python', request: 'attach' })
    await expect(
      startDebug({ workspacePath: workspace, config: listLaunchConfigs(workspace)[0] })
    ).rejects.toThrow('Unsupported')
  })
  it('retains real Node inspector launch and clean stop without an installed DAP adapter', async () => {
    const workspace = root(),
      path = join(workspace, 'node-fixture.cjs')
    writeFileSync(path, 'setInterval(()=>{},1000)')
    setWorkspaceTrusted(workspace, true)
    try {
      expect(
        await startDebug({
          workspacePath: workspace,
          config: {
            id: 'node',
            name: 'Node',
            type: 'node',
            request: 'launch',
            program: 'node-fixture.cjs'
          }
        })
      ).toMatchObject({ running: true })
      await expect(
        startDebug({
          workspacePath: workspace,
          config: {
            id: 'unsupported',
            name: 'unsupported',
            type: 'python',
            request: 'attach',
            program: ''
          }
        })
      ).rejects.toThrow('Unsupported')
      expect(getDebugState()).toMatchObject({ running: true, configId: 'node' })
    } finally {
      await stopDebug()
    }
  }, 20000)
  it('steps through a nested Node call and resolves the script for each frame', async () => {
    const workspace = root()
    const path = join(workspace, 'nested.cjs')
    writeFileSync(
      path,
      'function call(){\n  const a = 2\n  return a\n}\nconst answer=call()\nsetInterval(()=>answer,1000)\n'
    )
    setWorkspaceTrusted(workspace, true)
    // The Node inspector resolves symlinks, including the macOS /var temp directory.
    const scriptUrl = pathToFileURL(realpathSync(path)).href
    const at = (lineNumber: number) =>
      vi.waitFor(
        () =>
          expect(getDebugState().callFrames?.[0]).toMatchObject({
            url: scriptUrl,
            lineNumber
          }),
        { timeout: 4000 }
      )
    try {
      await startDebug({
        workspacePath: workspace,
        config: { id: 'node', name: 'Node', type: 'node', request: 'launch', program: 'nested.cjs' }
      })
      await at(5)
      await debugStepInto()
      await at(2)
      await debugStepOver()
      await at(3)
      await debugStepOut()
      await at(6)
    } finally {
      await stopDebug()
    }
  }, 25000)
  it('serializes replacement launches and cancels an initializing adapter without stopping the replacement', async () => {
    const workspace = root()
    writeFileSync(join(workspace, 'target.py'), 'print(1)')
    setWorkspaceTrusted(workspace, true)
    const mock = vi.spyOn(settingsService, 'getUserSettings').mockReturnValue({
      intelligence: {
        debugAdapters: [
          { id: 'slow', enabled: true, command: process.execPath, args: [fixture, 'silent'] },
          { id: 'ready', enabled: true, command: process.execPath, args: [fixture] }
        ]
      }
    })
    const slow = startDebug({
      workspacePath: workspace,
      config: {
        id: 'slow',
        name: 'slow',
        type: 'dap:slow',
        request: 'launch',
        program: 'target.py'
      }
    })
    const rejected = expect(slow).rejects.toThrow()
    try {
      await vi.waitFor(() =>
        expect(getDebugState()).toMatchObject({ configId: 'slow', running: true })
      )
      const ready = await startDebug({
        workspacePath: workspace,
        config: {
          id: 'ready',
          name: 'ready',
          type: 'dap:ready',
          request: 'launch',
          program: 'target.py'
        }
      })
      await rejected
      expect(ready).toMatchObject({ running: true, configId: 'ready' })
    } finally {
      await stopDebug()
      mock.mockRestore()
    }
  }, 20000)
  it('parses split frames and refuses reverse process requests', async () => {
    const session = new DapSession(
      root(),
      process.execPath,
      [fixture],
      () => {},
      () => {}
    )
    try {
      expect(await session.request('reverseProbe')).toMatchObject({ denied: true })
    } finally {
      await session.stop(true)
    }
  })
  it('terminates oversized frames and cancels bounded unanswered requests', async () => {
    for (const mode of ['malformed', 'silent']) {
      const session = new DapSession(
        root(),
        process.execPath,
        [fixture, mode],
        () => {},
        () => {}
      )
      try {
        await expect(session.request('initialize', {}, 100)).rejects.toThrow()
        expect(session.active).toBe(false)
      } finally {
        await session.stop(false)
      }
    }
  })
  it('negotiates launch, paused stack variables/watch/exception controls and stop using an independent stdio fixture', async () => {
    const workspace = root(),
      session = new DapDebugger(
        workspace,
        process.execPath,
        [fixture],
        {
          id: 'dap-test',
          name: 'fixture',
          type: 'dap:fixture',
          request: 'launch',
          program: fixture
        },
        () => {}
      )
    try {
      await session.start(workspace, fixture, [])
      await vi.waitFor(() => expect(session.state.callFrames?.length).toBe(1))
      expect(await session.variables()).toEqual([{ name: 'fixture', value: '42' }])
      expect(await session.evaluate('fixture')).toMatchObject({ result: 'fixture-result' })
      await session.exceptions(['uncaught'])
      await expect(session.exceptions(['unsupported'])).rejects.toThrow('advertised')
      for (const [command, lineNumber] of [
        ['stepIn', 3],
        ['next', 4],
        ['stepOut', 7]
      ] as const) {
        await session.command(command)
        await vi.waitFor(() =>
          expect(session.state.callFrames?.[0]).toMatchObject({
            url: pathToFileURL(fixture).href,
            lineNumber
          })
        )
      }
      await session.command('continue')
      await vi.waitFor(() => expect(session.state.paused).toBe(false))
    } finally {
      await session.stop()
    }
    expect(session.client.active).toBe(false)
  })
})

it('limits inline completion IPC to the cursor window', () => {
  expect(completionWindow(50_000, 120_000)).toEqual({ start: 47_600, end: 50_800 })
  expect(completionWindow(0, 500)).toEqual({ start: 0, end: 500 })
  expect(completionWindow(500, 500)).toEqual({ start: 0, end: 500 })
})

it('keeps indentation and trims repeated suffixes for inline suggestions', () => {
  expect(completionInsertion('  cursorPosition()', ')')).toBe('  cursorPosition(')
  expect(completionInsertion('  return value\n}', '\r\n}\r\n')).toBe('  return value')
  expect(completionInsertion(');', ');')).toBe('')
  expect(completionInsertion('data', 'and')).toBe('data')
  expect(completionInsertion('cursorIndex', '')).toBe('cursorIndex')
  expect(completionInsertion('⟨cursor⟩value', ';')).toBe('value')
})

it('stops at a repeated suffix line without cutting individual nested delimiters', () => {
  expect(infillStops('];\r\n}')).toEqual(['];\n', '];\r\n'])
  expect(infillStops('\n}')).toEqual([])
  expect(infillStops('   ')).toEqual([])
})

it('reuses a typed prefix only in matching file, model and suffix context', () => {
  const old = { offset: 2400, prefix: 'x'.repeat(2400), suffix: ';', text: 'abc', path: 'p', language: 'ts', modelRef: 'local:a' }
  const current = { ...old, offset: 2401, prefix: old.prefix.slice(1) + 'a' }
  expect(typedRemainder(old, current)).toBe('bc')
  for (const change of [{ suffix: ')' }, { path: 'q' }, { prefix: 'a' }, { modelRef: 'auto' }, { offset: 2400 }])
    expect(typedRemainder(old, { ...current, ...change })).toBeUndefined()
})

it.each([true, false])('uses provider suffix infill without shipping chat history (Ollama %s)', async ollama => {
  const { vi } = await import('vitest')
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(ollama ? { response: 'sum)' } : { choices: [{ text: 'sum)' }] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const text = await providerInfill({ baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder',
      apiKey: null, ollama, context: 4096, prefix: 'return (', suffix: ')' })
    expect(completionInsertion(text!, ')')).toBe('sum')
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('http://localhost:11434' + (ollama ? '/api/generate' : '/v1/completions'))
    expect(init.redirect).toBe('error')
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ prompt: 'return (', suffix: ')', stream: false })
    expect(body.messages).toBeUndefined()
    expect(ollama ? body.options.num_predict : body.max_tokens).toBe(96)
  } finally { vi.unstubAllGlobals() }
})

it('falls back only when the suffix route is unavailable', async () => {
  const { vi } = await import('vitest')
  const request = { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder',
    apiKey: null, ollama: false, context: 4096, prefix: 'return (', suffix: ')' }
  try {
    for (const status of [404, 405, 501, 401, 429, 500]) {
      vi.stubGlobal('fetch', async () => new Response('', { status }))
      if ([404, 405, 501].includes(status)) expect(await providerInfill(request)).toBeUndefined()
      else await expect(providerInfill(request)).rejects.toThrow(String(status))
    }
  } finally { vi.unstubAllGlobals() }
})
