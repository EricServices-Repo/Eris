import { randomUUID } from 'crypto'
import { createServer, connect } from 'net'
import { request } from 'http'
import { existsSync, statSync } from 'fs'
import { relative } from 'path'
import { spawnOwnedCommand, signalOwnedCommand } from './owned-command'
import { isWorkspaceTrusted } from './workspace-trust'
import { buildAgentProcessEnv } from './workspace-env'
import { activeDiagnosticsScope } from './model-transport'
import { resolveInWorkspace } from './workspace-fs'
import {
  detectServerUrls,
  type DevServer,
  type DevServerEvent
} from '../../../src/shared/dev-servers'

/**
 * Long-running apps (dev servers, static servers, APIs) the agent starts so the user
 * can try them in a browser. Each one is bound to 127.0.0.1 through PORT/HOST, keeps
 * running after the agent's turn ends, and stops when the user stops it, the workspace
 * closes or Eris quits.
 */

const MAX_LOG_CHARS = 64_000
const MAX_SERVERS_PER_WORKSPACE = 6
const DEFAULT_READY_TIMEOUT_MS = 90_000
const BLOCKED = /(?:rm\s+-rf\s+\/|mkfs|dd\s+if=|:\(\)\s*\{\s*:\|:&\s*\})/i
const TERMINAL = new Set(['exited', 'stopped', 'failed'])

interface Entry {
  server: DevServer
  child: ReturnType<typeof spawnOwnedCommand> | null
  log: string
  stopping: boolean
  detectedPorts: number[]
  /** Command before `{port}` substitution, to recognise a restart. */
  template: string
}

const entries = new Map<string, Entry>()
const listeners = new Set<(event: DevServerEvent) => void>()

function emit(event: DevServerEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      // a listener must not break the server registry
    }
  }
}

function update(entry: Entry, patch: Partial<DevServer>): DevServer {
  entry.server = { ...entry.server, ...patch, updatedAt: new Date().toISOString() }
  emit({ type: 'upsert', server: entry.server })
  return entry.server
}

export function onDevServerEvent(cb: (event: DevServerEvent) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function listDevServers(workspacePath: string | null): DevServer[] {
  return [...entries.values()]
    .map((entry) => entry.server)
    .filter((server) => !workspacePath || server.workspacePath === workspacePath)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export function getDevServer(id: string): DevServer | null {
  return entries.get(id)?.server ?? null
}

export function devServerLogs(id: string, maxChars = 6_000): string {
  const log = entries.get(id)?.log ?? ''
  return log.length > maxChars ? `…${log.slice(-maxChars)}` : log
}

/** A free loopback port, preferring `preferred` when it is free. */
export function findFreePort(preferred?: number): Promise<number> {
  const attempt = (port: number) =>
    new Promise<number | null>((resolve) => {
      const probe = createServer()
      probe.unref()
      probe.once('error', () => resolve(null))
      probe.listen({ host: '127.0.0.1', port }, () => {
        const address = probe.address()
        const chosen = typeof address === 'object' && address ? address.port : null
        probe.close(() => resolve(chosen))
      })
    })
  return (async () => {
    if (preferred && preferred > 0 && preferred < 65536) {
      const port = await attempt(preferred)
      if (port) return port
    }
    const port = await attempt(0)
    if (!port) throw new Error('No free port on 127.0.0.1')
    return port
  })()
}

/** Something accepts TCP connections on 127.0.0.1:port. */
export function loopbackPortOpen(port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    const done = (open: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

export interface HttpProbe {
  ok: boolean
  status?: number
  title?: string
  error?: string
}

/** One GET against the running app, for evidence that it actually serves something. */
export function probeHttp(port: number, path = '/', timeoutMs = 5_000): Promise<HttpProbe> {
  return new Promise((resolve) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: path.startsWith('/') ? path : `/${path}`,
        method: 'GET',
        timeout: timeoutMs
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          if (body.length < 20_000) body += chunk
        })
        res.on('end', () => {
          const title = /<title[^>]*>([^<]{0,160})<\/title>/i.exec(body)?.[1]?.trim()
          const status = res.statusCode ?? 0
          resolve({ ok: status > 0 && status < 500, status, title })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', (error) => resolve({ ok: false, error: error.message }))
    req.end()
  })
}

export interface StartDevServerOptions {
  workspacePath: string
  command: string
  /** Directory relative to the workspace. */
  cwd?: string
  /** Preferred port; any free one is used when omitted or taken. */
  port?: number
  /** Path to GET once the port opens. */
  readyPath?: string
  readyTimeoutMs?: number
  signal?: AbortSignal
  startedBy?: string
  sourceThreadId?: string | null
  /** Live output for the caller (agent terminal). */
  onOutput?: (text: string) => void
}

export interface StartDevServerResult {
  ok: boolean
  server: DevServer | null
  probe?: HttpProbe
  logs: string
  detail: string
}

function appendLog(entry: Entry, text: string): void {
  entry.log = (entry.log + text).slice(-MAX_LOG_CHARS)
  for (const { host, port } of detectServerUrls(text)) {
    if (!entry.detectedPorts.includes(port)) entry.detectedPorts.push(port)
    if ((host === '0.0.0.0' || host === '[::]') && !entry.server.exposed)
      update(entry, { exposed: true })
  }
  emit({ type: 'log', id: entry.server.id, text })
}

export async function startDevServer(
  options: StartDevServerOptions
): Promise<StartDevServerResult> {
  const fail = (detail: string): StartDevServerResult => ({
    ok: false,
    server: null,
    logs: '',
    detail
  })
  const { workspacePath } = options
  const rawCommand = options.command?.trim() ?? ''
  if (!rawCommand) return fail('command is required')
  if (!existsSync(workspacePath)) return fail('Workspace folder missing')
  if (BLOCKED.test(rawCommand)) return fail('Command blocked for safety')
  const diagnostics = activeDiagnosticsScope()
  if (diagnostics) {
    diagnostics.onBlockedEffect('command', rawCommand)
    return fail('Host commands are disabled in diagnostics runs')
  }
  if (!isWorkspaceTrusted(workspacePath))
    return fail(
      'Trust this workspace before running host code. A dev server runs project code on this computer.'
    )
  if (options.signal?.aborted) return fail('Cancelled before the server started')

  let cwdAbs = workspacePath
  if (options.cwd && options.cwd !== '.') {
    try {
      cwdAbs = resolveInWorkspace(workspacePath, options.cwd)
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
    if (!existsSync(cwdAbs) || !statSync(cwdAbs).isDirectory())
      return fail(`cwd not found: ${options.cwd}`)
  }
  const cwd = relative(workspacePath, cwdAbs).replace(/\\/g, '/')

  // Restarting the same command replaces the old instance instead of stacking ports.
  for (const entry of entries.values()) {
    const s = entry.server
    if (
      s.workspacePath === workspacePath &&
      s.startedBy === options.startedBy &&
      s.cwd === cwd &&
      entry.template === rawCommand &&
      !TERMINAL.has(s.status)
    )
      await stopDevServer(s.id)
  }
  const live = listDevServers(workspacePath).filter((s) => !TERMINAL.has(s.status))
  if (live.length >= MAX_SERVERS_PER_WORKSPACE)
    return fail(
      `At most ${MAX_SERVERS_PER_WORKSPACE} servers may run per workspace. Stop one first (stop_server).`
    )

  const requestedPort = await findFreePort(options.port)
  const command = rawCommand.replace(/\{port\}/g, String(requestedPort))
  const env: NodeJS.ProcessEnv = {
    ...buildAgentProcessEnv(workspacePath),
    PORT: String(requestedPort),
    HOST: '127.0.0.1',
    HOSTNAME: '127.0.0.1',
    BIND: '127.0.0.1',
    BROWSER: 'none',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    ERIS_PREVIEW: '1'
  }
  const now = new Date().toISOString()
  const entry: Entry = {
    server: {
      id: randomUUID(),
      workspacePath,
      command,
      cwd,
      requestedPort,
      port: null,
      url: null,
      status: 'starting',
      pid: null,
      exitCode: null,
      exposed: false,
      startedBy: options.startedBy,
      sourceThreadId: options.sourceThreadId ?? null,
      startedAt: now,
      updatedAt: now
    },
    child: null,
    log: '',
    stopping: false,
    detectedPorts: [],
    template: rawCommand
  }
  entries.set(entry.server.id, entry)
  try {
    entry.child = spawnOwnedCommand(command, cwdAbs, env)
  } catch (error) {
    update(entry, { status: 'failed', error: String(error) })
    return {
      ok: false,
      server: entry.server,
      logs: '',
      detail: `Could not start: ${String(error)}`
    }
  }
  const child = entry.child
  update(entry, { pid: child.pid ?? null })
  const onData = (chunk: Buffer) => {
    const text = chunk.toString('utf8')
    appendLog(entry, text)
    options.onOutput?.(text)
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  child.once('error', (error) => {
    appendLog(entry, `\n${error.message}\n`)
  })
  child.once('close', (code) => {
    entry.child = null
    if (entry.stopping) {
      update(entry, { status: 'stopped', exitCode: code })
    } else {
      const tail = entry.log.trim().split('\n').slice(-3).join(' ').slice(0, 300)
      update(entry, {
        status: entry.server.status === 'starting' ? 'failed' : 'exited',
        exitCode: code,
        error: `Exited with code ${code ?? '?'}${tail ? `: ${tail}` : ''}`
      })
    }
  })

  const deadline =
    Date.now() +
    Math.max(5_000, Math.min(options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS, 300_000))
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      await stopDevServer(entry.server.id)
      return {
        ok: false,
        server: entry.server,
        logs: devServerLogs(entry.server.id),
        detail: 'Cancelled while the server was starting; it was stopped.'
      }
    }
    if (TERMINAL.has(entry.server.status)) break
    const candidates = [...entry.detectedPorts, requestedPort]
    let readyPort: number | null = null
    for (const port of candidates) {
      if (await loopbackPortOpen(port)) {
        readyPort = port
        break
      }
    }
    if (readyPort) {
      const url = `http://127.0.0.1:${readyPort}/`
      update(entry, { status: 'ready', port: readyPort, url })
      const probe = await probeHttp(readyPort, options.readyPath || '/')
      const notes = [
        readyPort !== requestedPort
          ? `The app ignored PORT=${requestedPort} and chose ${readyPort}.`
          : '',
        entry.server.exposed
          ? 'Warning: the app reported a wildcard bind (0.0.0.0), so other machines on the network may reach it. Prefer a 127.0.0.1 bind (for example --host 127.0.0.1).'
          : ''
      ].filter(Boolean)
      return {
        ok: true,
        server: entry.server,
        probe,
        logs: devServerLogs(entry.server.id, 3_000),
        detail: [
          `Server running at ${url} (id ${entry.server.id.slice(0, 8)}, pid ${entry.server.pid ?? '?'}).`,
          probe.ok
            ? `GET ${options.readyPath || '/'} → ${probe.status}${probe.title ? ` · <title>${probe.title}</title>` : ''}`
            : `GET ${options.readyPath || '/'} failed: ${probe.error ?? `status ${probe.status}`}`,
          ...notes,
          options.startedBy ? 'This server stops when its task ends.' : 'Open or stop this server from chat.'
        ].join('\n')
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  const logs = devServerLogs(entry.server.id, 4_000)
  if (TERMINAL.has(entry.server.status)) {
    return {
      ok: false,
      server: entry.server,
      logs,
      detail: `${entry.server.error || 'The server exited before it opened a port.'}\n${logs}`
    }
  }
  return {
    ok: false,
    server: entry.server,
    logs,
    detail: `No port opened on 127.0.0.1 within ${Math.round((deadline - Date.parse(entry.server.startedAt)) / 1000)}s. The process is still running (id ${entry.server.id.slice(0, 8)}); check server_logs or stop_server.\n${logs}`
  }
}

export async function stopDevServer(id: string): Promise<boolean> {
  const entry = entries.get(id)
  if (!entry) return false
  const child = entry.child
  if (!child) {
    if (!TERMINAL.has(entry.server.status)) update(entry, { status: 'stopped' })
    return true
  }
  entry.stopping = true
  await new Promise<void>((resolve) => {
    const kill = setTimeout(() => {
      try {
        signalOwnedCommand(child, 'SIGKILL')
      } catch {
        // already gone
      }
    }, 3_000)
    const giveUp = setTimeout(() => resolve(), 6_000)
    child.once('close', () => {
      clearTimeout(kill)
      clearTimeout(giveUp)
      resolve()
    })
    try {
      signalOwnedCommand(child, 'SIGTERM')
    } catch {
      clearTimeout(kill)
      clearTimeout(giveUp)
      resolve()
    }
  })
  if (!TERMINAL.has(entry.server.status)) update(entry, { status: 'stopped' })
  return true
}

/** Forget finished servers so the list only shows what is useful. */
export function removeDevServer(id: string): boolean {
  const entry = entries.get(id)
  if (!entry || entry.child) return false
  entries.delete(id)
  emit({ type: 'removed', id })
  return true
}

export async function stopTaskServers(owner: string): Promise<void> {
  await Promise.all([...entries.values()]
    .filter(({ child, server }) => child && server.startedBy === owner)
    .map(({ server }) => stopDevServer(server.id)))
}

export async function stopAllDevServers(workspacePath?: string | null): Promise<void> {
  const ids = [...entries.values()]
    .filter(
      (entry) => entry.child && (!workspacePath || entry.server.workspacePath === workspacePath)
    )
    .map((entry) => entry.server.id)
  await Promise.all(ids.map((id) => stopDevServer(id)))
}

/** Resolve an id prefix, or the newest live server, for tools that accept an optional id. */
export function findDevServer(workspacePath: string, idOrPrefix?: string, owner?: string): DevServer | null {
  const servers = listDevServers(workspacePath).filter((s) => !owner || s.startedBy === owner)
  if (idOrPrefix)
    return servers.find((s) => s.id === idOrPrefix || s.id.startsWith(idOrPrefix)) ?? null
  return servers.find((s) => !TERMINAL.has(s.status)) ?? servers[0] ?? null
}
