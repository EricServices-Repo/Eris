import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  asksToRunApp,
  detectServerUrls,
  isLoopbackHttpUrl,
  looksLikeServerCommand
} from '../src/shared/dev-servers'
import { asksForBackgroundRun, asksForSubAgents } from '../src/shared/background-agents'
import {
  findDevServer,
  listDevServers,
  loopbackPortOpen,
  startDevServer,
  stopAllDevServers,
  stopTaskServers,
  stopDevServer
} from '../electron/main/services/dev-servers'
import { setWorkspaceTrusted } from '../electron/main/services/workspace-trust'
import { resolveToolCapabilities, SERVER_TOOLS } from '../electron/main/services/tool-registry'

describe('app server detection', () => {
  it('recognises long-running server commands but not builds or tests', () => {
    for (const command of [
      'npm run dev',
      'pnpm dev',
      'yarn start',
      'npx vite --port 5173',
      'next dev',
      'python3 -m http.server 8000',
      'flask run',
      'uvicorn app:app --reload',
      'cd web && npm run preview'
    ])
      expect(looksLikeServerCommand(command), command).toBe(true)
    for (const command of [
      'npm test',
      'npm run build',
      'vite build',
      'tsc --noEmit',
      'npm install',
      'ls -la'
    ])
      expect(looksLikeServerCommand(command), command).toBe(false)
  })

  it('notices when the user asks to run or preview the app', () => {
    expect(asksToRunApp('Build a todo app and run it on 127.0.0.1 so I can test it')).toBe(true)
    expect(asksToRunApp('start the dev server')).toBe(true)
    expect(asksToRunApp('serve the site on port 3000')).toBe(true)
    expect(asksToRunApp('fix the typo in README.md')).toBe(false)
  })

  it('reads printed server URLs and only opens loopback http', () => {
    expect(
      detectServerUrls('  ➜  Local:   http://localhost:5174/\n  ➜  Network: http://0.0.0.0:5174/')
    ).toEqual([
      { host: 'localhost', port: 5174 },
      { host: '0.0.0.0', port: 5174 }
    ])
    expect(isLoopbackHttpUrl('http://127.0.0.1:5173/')).toBe(true)
    expect(isLoopbackHttpUrl('https://example.com/')).toBe(false)
    expect(isLoopbackHttpUrl('http://192.168.1.4:3000/')).toBe(false)
  })

  it('notices requests for sub-agents and background runs', () => {
    expect(asksForSubAgents('spawn sub-agents to review each module')).toBe(true)
    expect(asksForSubAgents('do this in parallel')).toBe(true)
    expect(asksForBackgroundRun('run the migration in the background')).toBe(true)
    expect(asksForSubAgents('rename foo to bar')).toBe(false)
    expect(asksForBackgroundRun('rename foo to bar')).toBe(false)
  })

  it('keeps server tools discoverable but out of the prompt unless asked', () => {
    const base = {
      allowedByPolicy: () => true,
      toolPolicy: 'full',
      imagesEnabled: false,
      mcpToolCount: 0,
      verificationRun: false
    }
    const deferred = resolveToolCapabilities({ ...base, discovered: new Set<string>() }).find(
      (c) => c.name === 'start_server'
    )
    const shown = resolveToolCapabilities({ ...base, discovered: new Set(SERVER_TOOLS) }).find(
      (c) => c.name === 'start_server'
    )
    expect(deferred?.status).toBe('deferred')
    expect(shown?.status).toBe('available')
    expect(shown?.approval).toBe('command')
  })
})

describe('app servers on 127.0.0.1', () => {
  const root = mkdtempSync(join(tmpdir(), 'eris-dev-server-'))
  writeFileSync(
    join(root, 'server.js'),
    `require('http').createServer((q, s) => { s.setHeader('content-type','text/html'); s.end('<title>Hello Eris</title>ok') })
      .listen(Number(process.env.PORT), process.env.HOST, () => console.log('Local: http://' + process.env.HOST + ':' + process.env.PORT + '/'))`
  )
  afterAll(async () => {
    await stopAllDevServers()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('refuses to run in an untrusted workspace', async () => {
    const result = await startDevServer({
      workspacePath: root,
      command: `"${process.execPath}" server.js`
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toMatch(/Trust this workspace/)
  })

  it('starts, probes, survives and stops a server', async () => {
    setWorkspaceTrusted(root, true)
    const result = await startDevServer({
      workspacePath: root,
      command: `"${process.execPath}" server.js`,
      readyTimeoutMs: 20_000
    })
    expect(result.ok, result.detail).toBe(true)
    const server = result.server!
    expect(server.status).toBe('ready')
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(result.probe?.status).toBe(200)
    expect(result.probe?.title).toBe('Hello Eris')
    expect(findDevServer(root)?.id).toBe(server.id)
    expect(await loopbackPortOpen(server.port!)).toBe(true)

    await stopDevServer(server.id)
    expect(listDevServers(root).find((s) => s.id === server.id)?.status).toBe('stopped')
    expect(await loopbackPortOpen(server.port!)).toBe(false)
  }, 40_000)

  it('isolates identical server commands and cleans up only their owning task', async () => {
    setWorkspaceTrusted(root, true)
    const start = (startedBy: string) => startDevServer({
      workspacePath: root, command: '"'+process.execPath+'" server.js', startedBy
    })
    const a = (await start('first')).server!
    const b = (await start('second')).server!
    expect(findDevServer(root, b.id, 'first')).toBeNull()
    expect(await loopbackPortOpen(a.port!)).toBe(true)
    await stopTaskServers('first')
    expect(await loopbackPortOpen(a.port!)).toBe(false)
    expect(await loopbackPortOpen(b.port!)).toBe(true)
    await stopTaskServers('second')
    expect(await loopbackPortOpen(b.port!)).toBe(false)
  }, 40000)

  it('reports a server that exits before opening a port', async () => {
    setWorkspaceTrusted(root, true)
    const result = await startDevServer({
      workspacePath: root,
      command: `"${process.execPath}" -e "console.error('boom'); process.exit(3)"`,
      readyTimeoutMs: 10_000
    })
    expect(result.ok).toBe(false)
    expect(result.server?.status).toBe('failed')
    expect(result.detail).toMatch(/boom|code 3/)
  }, 20_000)
})
