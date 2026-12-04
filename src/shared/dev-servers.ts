/** A long-running app the agent started so the user can try it on 127.0.0.1. */
export type DevServerStatus = 'starting' | 'ready' | 'exited' | 'stopped' | 'failed'

export interface DevServer {
  id: string
  workspacePath: string
  /** Command as approved, after `{port}` substitution. */
  command: string
  /** Directory relative to the workspace ('' for the root). */
  cwd: string
  /** Port Eris asked for through PORT; the app may pick another. */
  requestedPort: number
  /** Port the app is actually reachable on, once known. */
  port: number | null
  /** Always loopback: http://127.0.0.1:<port>/ */
  url: string | null
  status: DevServerStatus
  pid: number | null
  exitCode: number | null
  /** The app printed a wildcard bind (0.0.0.0 / ::), so other machines may reach it. */
  exposed: boolean
  /** Short reason for failed/exited. */
  error?: string
  /** Who started it (job id of the agent run, or 'user'). */
  startedBy?: string
  sourceThreadId?: string | null
  startedAt: string
  updatedAt: string
}

export type DevServerEvent =
  | { type: 'upsert'; server: DevServer }
  | { type: 'removed'; id: string }
  | { type: 'log'; id: string; text: string }

/** Only loopback HTTP may be opened from a dev server card. */
export function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

const SERVER_COMMAND =
  /(?:^|[\s;&|])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)\b|npx\s+(?:vite|next|serve|http-server|live-server)\b|vite(?:\s|$)(?!\s*build)|next\s+(?:dev|start)\b|nuxt\s+dev\b|astro\s+dev\b|ng\s+serve\b|python3?\s+-m\s+http\.server\b|python3?\s+manage\.py\s+runserver\b|flask\s+run\b|uvicorn\s+\S|gunicorn\s+\S|rails\s+s(?:erver)?\b|php\s+-S\b|hugo\s+server\b|jekyll\s+serve\b|http-server\b|live-server\b|nodemon\b)/i

/**
 * True when a shell command starts something that keeps running and listens on a port,
 * so `run` (which waits for exit) is the wrong tool for it.
 */
export function looksLikeServerCommand(command: string): boolean {
  const cmd = command.trim()
  if (!cmd) return false
  if (
    /\b(?:build|test|lint|typecheck|tsc|vitest|jest|install|ci)\b/i.test(cmd) &&
    !/\b(?:dev|serve|start|preview|runserver)\b/i.test(cmd)
  )
    return false
  return SERVER_COMMAND.test(cmd)
}

/** The user asked to run, serve or preview the app (not just build or test it). */
export function asksToRunApp(text: string): boolean {
  return /\b(?:run|start|launch|serve|preview|host|spin\s+up|boot|open)\b[^.?!\n]{0,60}\b(?:app|site|website|server|dev\s*server|frontend|backend|api|page|project|it)\b|\b(?:localhost|127\.0\.0\.1|dev\s*server|on\s+(?:a\s+)?port|port\s+\d{2,5}|in\s+(?:the|my|a)\s+browser|test\s+it\s+(?:live|locally))\b/i.test(
    text
  )
}

/** Host and port of every server URL a process printed (Local: http://localhost:5173/ …). */
export function detectServerUrls(text: string): Array<{ host: string; port: number }> {
  const found: Array<{ host: string; port: number }> = []
  const clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
  const re = /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\]|[\w.-]+):(\d{2,5})/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(clean))) {
    const port = Number(match[2])
    if (port > 0 && port < 65536) found.push({ host: match[1].toLowerCase(), port })
  }
  return found
}
