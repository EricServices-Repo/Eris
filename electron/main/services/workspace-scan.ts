import { offline } from './offline'
import { spawn } from 'child_process'
import { lstatSync, readdirSync, readFileSync } from 'fs'
import { posix, join, relative, sep } from 'path'
import { buildWorkspaceProcessEnv } from './workspace-env'
import {
  DEFAULT_SKIP_DIRS,
  invalidateWorkspaceIgnoreCache,
  shouldSkipDir,
  shouldSkipWorkspacePath
} from './workspace-ignore'

const TEXT_EXT = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.css',
  '.scss',
  '.html',
  '.php',
  '.phtml',
  '.sql',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.yml',
  '.yaml',
  '.toml',
  '.sh',
  '.zsh',
  '.bash',
  '.env',
  '.txt',
  '.svg'
])

export type SearchHit = {
  path: string
  line: number
  text: string
}

function isProbablyText(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return false
  return TEXT_EXT.has(lower.slice(dot))
}

function cancelled(stop?: Int32Array) {
  return !!stop && Atomics.load(stop, 0) !== 0
}

export function runRg(
  workspacePath: string,
  pattern: string,
  glob?: string,
  maxResults = 40,
  timeoutMs = 15_000,
  report: (reason: string) => void = () => {},
  stop?: Int32Array,
  progress?: (hit: SearchHit) => void
): Promise<SearchHit[] | null> {
  return new Promise((resolve) => {
    if (offline()) {
      resolve(null)
      return
    }
    const args = [
      '--json',
      '--no-config',
      '--case-sensitive',
      '--max-filesize',
      '1500000',
      '--max-count',
      String(maxResults),
      '--hidden',
      '--glob',
      '!node_modules',
      '--glob',
      '!.git',
      '--glob',
      '!out',
      '--glob',
      '!dist'
    ]
    for (const dir of DEFAULT_SKIP_DIRS) args.push('--glob', `!**/${dir}/**`)
    if (glob && !glob.startsWith('!')) args.push('--glob', glob)
    args.push('--', pattern, '.')
    const child = spawn('rg', args, {
      cwd: workspacePath,
      env: buildWorkspaceProcessEnv(workspacePath)
    })
    let stdout = ''
    let consumed = 0
    const hits: SearchHit[] = []
    const accept = (line: string) => {
      if (!line.trim() || hits.length >= maxResults || cancelled(stop)) return
      try {
        const row = JSON.parse(line)
        if (row.type !== 'match' || typeof row.data?.path?.text !== 'string') return
        const path = row.data.path.text.split(sep).join('/')
        if (shouldSkipWorkspacePath(workspacePath, path)) return
        const hit = {
          path,
          line: row.data.line_number || 0,
          text: (row.data.lines?.text || '').replace(/\n$/, '')
        }
        hits.push(hit)
        progress?.(hit)
      } catch {
        report('incomplete output')
      }
    }
    let stoppedAtLimit = false
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    const poll = stop
      ? setInterval(() => {
          if (!cancelled(stop)) return
          report('cancelled')
          stoppedAtLimit = true
          child.kill('SIGTERM')
        }, 50)
      : undefined
    child.once('close', () => clearInterval(poll))
    const timer = setTimeout(() => {
      report('time limit')
      stoppedAtLimit = true
      child.kill('SIGTERM')
    }, timeoutMs)
    child.stdout.on('data', (d) => {
      if (stoppedAtLimit) return
      stdout += String(d)
      consumed += String(d).length
      const lines = stdout.split('\n')
      stdout = lines.pop() ?? ''
      for (const line of lines) accept(line)
      if (consumed > 2_000_000) {
        report('output limit')
        stoppedAtLimit = true
        child.kill('SIGTERM')
      }
    })
    let unavailable = false
    child.on('error', () => {
      unavailable = true
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      if (unavailable) return
      clearTimeout(timer)
      if (code !== 0 && code !== 1 && !stoppedAtLimit) {
        report('ripgrep interrupted or unsupported pattern')
        resolve(null)
        return
      }
      accept(stdout)
      resolve(hits)
    })
  })
}

export function walkFiles(
  root: string,
  dir: string,
  out: string[],
  maxFiles: number,
  stop?: Int32Array
): void {
  if (out.length >= maxFiles || cancelled(stop)) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (out.length >= maxFiles || cancelled(stop)) return
    if (name === '.DS_Store') continue
    const full = join(dir, name)
    let st
    try {
      // A link may point outside the workspace; never follow one (#306 IW-03), as rg and
      // the workspace index already do not.
      st = lstatSync(full)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    const rel = relative(root, full).split(sep).join('/')
    if (st.isDirectory()) {
      if (shouldSkipDir(root, name, rel)) continue
      walkFiles(root, full, out, maxFiles, stop)
    } else if (
      st.isFile() &&
      st.size < 1_500_000 &&
      isProbablyText(full) &&
      !shouldSkipWorkspacePath(root, rel, false)
    ) {
      out.push(full)
    }
  }
}

function matches(rel: string, pattern: string) {
  return posix.matchesGlob(pattern.includes('/') ? rel : posix.basename(rel), pattern)
}

function fallbackGrep(
  workspacePath: string,
  pattern: string,
  globHint?: string,
  maxResults = 40,
  report: (reason: string) => void = () => {},
  stop?: Int32Array,
  progress?: (hit: SearchHit) => void
): SearchHit[] {
  const re = new RegExp(pattern)
  const files: string[] = []
  walkFiles(workspacePath, workspacePath, files, 4000, stop)
  if (files.length >= 4000) report('file limit')
  const hits: SearchHit[] = []
  for (const abs of files) {
    const rel = relative(workspacePath, abs).split(sep).join('/')
    if (cancelled(stop)) break
    if (globHint && !matches(rel, globHint)) continue
    let content: string
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if ((i & 255) === 0 && cancelled(stop)) return hits
      if (!re.test(lines[i]!)) continue
      hits.push({ path: rel, line: i + 1, text: lines[i]!.slice(0, 240) })
      progress?.(hits[hits.length - 1]!)
      if (hits.length >= maxResults) return hits
    }
  }
  return hits
}

export async function workspaceGrep(
  workspacePath: string,
  pattern: string,
  options?: {
    glob?: string
    maxResults?: number
    stop?: Int32Array
    progress?: (hit: SearchHit) => void
  }
): Promise<{ ok: boolean; detail: string; hits: SearchHit[] }> {
  if (!pattern.trim()) {
    return { ok: false, detail: 'pattern is required', hits: [] }
  }
  invalidateWorkspaceIgnoreCache(workspacePath)
  const maxResults = options?.maxResults ?? 40
  try {
    new RegExp(pattern)
  } catch {
    return { ok: false, detail: 'Invalid regular expression', hits: [] }
  }
  const reasons = new Set<string>()
  const report = (reason: string) => reasons.add(reason)
  if (cancelled(options?.stop)) return { ok: false, detail: 'Search cancelled', hits: [] }
  const rgHits = await runRg(
    workspacePath,
    pattern,
    options?.glob,
    maxResults,
    15000,
    report,
    options?.stop,
    options?.progress
  )
  const hits =
    rgHits ??
    fallbackGrep(
      workspacePath,
      pattern,
      options?.glob,
      maxResults,
      report,
      options?.stop,
      options?.progress
    )
  if (cancelled(options?.stop)) report('cancelled')
  if (hits.length >= maxResults) report('result limit')
  if (reasons.size)
    return {
      ok: false,
      detail:
        'Partial search (' +
        [...reasons].join(', ') +
        ') · ' +
        hits.length +
        ' matches\n' +
        hits.map((h) => h.path + ':' + h.line + ': ' + h.text).join('\n'),
      hits
    }
  if (hits.length === 0) {
    return {
      ok: true,
      detail: `No matches in scanned files for /${pattern}/${options?.glob ? ` in ${options.glob}` : ''}`,
      hits
    }
  }
  const detail = hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join('\n')
  return {
    ok: true,
    detail: `${hits.length} hit(s)${rgHits ? ' (rg)' : ' (scan)'}:\n${detail}`,
    hits
  }
}

export function workspaceGlob(
  workspacePath: string,
  pattern: string,
  maxResults = 80,
  stop?: Int32Array,
  progress?: (path: string) => void
): { ok: boolean; detail: string; paths: string[] } {
  const raw = pattern.trim() || '**/*'
  invalidateWorkspaceIgnoreCache(workspacePath)
  const files: string[] = []
  walkFiles(workspacePath, workspacePath, files, 8000, stop)
  if (cancelled(stop)) return { ok: false, detail: 'File scan cancelled', paths: [] }

  const paths: string[] = []
  for (const abs of files) {
    const rel = relative(workspacePath, abs).split(sep).join('/')
    if (matches(rel, raw)) {
      paths.push(rel)
      progress?.(rel)
      if (paths.length >= maxResults) break
    }
  }
  if (paths.length >= maxResults || files.length >= 8000)
    return { ok: false, detail: 'Partial file list (limit reached)\n' + paths.join('\n'), paths }
  return {
    ok: true,
    detail: paths.length === 0 ? `No files matching ${raw}` : paths.map((p) => p).join('\n'),
    paths
  }
}
