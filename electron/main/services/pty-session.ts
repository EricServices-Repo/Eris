import { offline, offlineReason } from './offline'
import { existsSync } from 'fs'
import { homedir } from 'os'
import type { IPty } from 'node-pty'
import { buildWorkspaceProcessEnv } from './workspace-env'
import { logError, logInfo, logWarn } from './logger'

type DataHandler = (data: string, name: string) => void
type ExitHandler = (info: { name: string; exitCode: number; signal?: number }) => void

const sessions = new Map<string, { pty: IPty; cwd: string; history: string }>()
export function listPtySessions(cwd: string) {
  return [...sessions]
    .filter(([, v]) => v.cwd === cwd)
    .map(([name, v]) => ({ name, pid: v.pty.pid }))
}
const dataHandlers = new Set<DataHandler>()
const exitHandlers = new Set<ExitHandler>()

function defaultShell(): string {
  const envShell = process.env.SHELL
  if (envShell && existsSync(envShell)) return envShell
  if (process.platform === 'darwin' && existsSync('/bin/zsh')) return '/bin/zsh'
  if (existsSync('/bin/bash')) return '/bin/bash'
  return process.platform === 'win32' ? 'powershell.exe' : '/bin/sh'
}

export function onPtyData(handler: DataHandler): () => void {
  dataHandlers.add(handler)
  return () => dataHandlers.delete(handler)
}

export function onPtyExit(handler: ExitHandler): () => void {
  exitHandlers.add(handler)
  return () => exitHandlers.delete(handler)
}

export function disposePtySession(name?: string): void {
  for (const [key, session] of sessions) {
    if (name !== undefined && key !== name) continue
    sessions.delete(key)
    try {
      session.pty.kill()
    } catch {
      /* process already exited */
    }
  }
}

export function ensurePtySession(
  cwd: string,
  cols = 80,
  rows = 24,
  name = 'Shell 1',
  spawnOverride?: typeof import('node-pty').spawn
): { ok: boolean; error?: string; history?: string } {
  if (offline()) return { ok: false, error: offlineReason }
  if (typeof name !== 'string' || !/^[\w .-]{1,40}$/.test(name))
    return { ok: false, error: 'Invalid terminal name' }
  const existing = sessions.get(name)
  if (existing && existing.cwd === cwd) {
    const { pty, history } = existing
    try {
      pty.resize(Math.max(2, cols), Math.max(1, rows))
    } catch {
      // ignore
    }
    return { ok: true, history }
  }

  disposePtySession(name)
  if (sessions.size >= 8) return { ok: false, error: 'Close another terminal first' }

  let spawn: typeof import('node-pty').spawn
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    spawn = spawnOverride ?? (require('node-pty').spawn as typeof import('node-pty').spawn)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('node-pty load failed', { error: message })
    return { ok: false, error: `Interactive terminal unavailable: ${message}` }
  }

  const shell = defaultShell()
  const env = {
    ...buildWorkspaceProcessEnv(cwd),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    HOME: process.env.HOME || homedir()
  }

  try {
    const session = spawn(shell, process.platform === 'win32' ? [] : ['-l'], {
      name: 'xterm-256color',
      cols: Math.max(2, cols),
      rows: Math.max(1, rows),
      cwd,
      env
    })
    const record = { pty: session, cwd, history: '' }
    sessions.set(name, record)
    logInfo('PTY session started', { shell, cwd })

    session.onData((data) => {
      if (sessions.get(name) !== record) return
      record.history = (record.history + data).slice(-262144)
      for (const h of dataHandlers) {
        try {
          h(data, name)
        } catch {
          // ignore
        }
      }
    })

    session.onExit(({ exitCode, signal }) => {
      if (sessions.get(name) !== record) return
      sessions.delete(name)
      logWarn('PTY exited', { exitCode, signal })
      for (const h of exitHandlers) {
        try {
          h({ name, exitCode, signal })
        } catch {
          // ignore
        }
      }
    })

    return { ok: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('PTY spawn failed', { error: message })
    return { ok: false, error: message }
  }
}

export function writePty(data: string, name = 'Shell 1'): { ok: boolean; error?: string } {
  const pty = sessions.get(name)?.pty
  if (!pty) return { ok: false, error: 'No terminal session' }
  try {
    pty.write(data)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function resizePty(
  cols: number,
  rows: number,
  name = 'Shell 1'
): { ok: boolean; error?: string } {
  const pty = sessions.get(name)?.pty
  if (!pty) return { ok: false, error: 'No terminal session' }
  try {
    pty.resize(Math.max(2, cols), Math.max(1, rows))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
