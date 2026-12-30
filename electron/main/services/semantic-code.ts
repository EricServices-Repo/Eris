import { lstat, readFile } from 'node:fs/promises'
import { codeChunks, type CodeChunk } from './code-chunker'
import type { ScoreDocuments } from './cpu-search'
import { resolveInWorkspace } from './workspace-fs'
import { invalidateWorkspaceIgnoreCache, shouldSkipWorkspacePath } from './workspace-ignore'

export async function readChunks(root: string, path: string) {
  if (
    shouldSkipWorkspacePath(root, path) ||
    !/\.(?:[cm]?[jt]sx?|py|go|rs|css|html|java|kt|php|swift|sh|sql)$/i.test(path)
  )
    return []
  try {
    const file = resolveInWorkspace(root, path)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 512 * 1024) return []
    return codeChunks(await readFile(file, 'utf8'), Number.MAX_SAFE_INTEGER)
  } catch {
    return []
  }
}

/** A bounded, local rerank. Revalidate source text and ignore policy after the worker yields. */
export async function semanticCode(
  root: string,
  paths: string[],
  query: string,
  score: ScoreDocuments,
  signal?: AbortSignal,
  provider = false,
  onPartial?: (visited: number, total: number) => void
) {
  type Candidate = CodeChunk & { path: string }
  const chunks: Candidate[] = []
  const ranked = new Map<string, { chunk: Candidate; similarity: number }>()
  const flush = async () => {
    const batch = chunks.splice(0)
    const scores = await score(
      query,
      batch.map((chunk) => chunk.path.slice(-30) + '\n' + chunk.text),
      signal
    )
    signal?.throwIfAborted()
    if (!scores || scores.length !== batch.length) return false
    batch.forEach((chunk, i) => {
      const similarity = scores[i]!
      if (similarity >= 0.5 && similarity > (ranked.get(chunk.path)?.similarity ?? 0))
        ranked.set(chunk.path, { chunk, similarity })
    })
    return true
  }
  invalidateWorkspaceIgnoreCache(root)
  const deadline = Date.now() + 5000
  // Remote providers retain the existing disclosure budget. Local search can page
  // through the index, keeping only the strongest candidate per file.
  let visited = 0
  let partial = false
  scan: for (const path of provider ? paths.slice(0, 48) : paths) {
    signal?.throwIfAborted()
    if (Date.now() >= deadline) {
      partial = true
      break
    }
    const source = await readChunks(root, path)
    // Interleave the start and end of long files so budget pressure still permits tail matches.
    for (let index = 0; index < (provider ? Math.min(6, source.length) : source.length); index++) {
      const chunk =
        source[
          provider ? index : index % 2 === 0 ? index / 2 : source.length - Math.ceil(index / 2)
        ]!
      chunks.push({ path, ...chunk })
      if (chunks.length === 96 && (!(await flush()) || provider || Date.now() >= deadline)) {
        partial = true
        break scan
      }
    }
    visited++
  }
  if (chunks.length && !(await flush())) partial = true
  if (partial || visited < paths.length) onPartial?.(visited, paths.length)
  invalidateWorkspaceIgnoreCache(root)
  const best = new Map<string, Candidate>()
  for (const { chunk } of [...ranked.values()].sort((a, b) => b.similarity - a.similarity)) {
    if (best.has(chunk.path)) continue
    const current = await readChunks(root, chunk.path)
    if (current.some((item) => item.startLine === chunk.startLine && item.hash === chunk.hash))
      best.set(chunk.path, chunk)
    if (best.size >= 10) break
  }
  return [...best.values()]
}

/** Populate the same content-addressed CPU cache used at query time. */
export async function warmCodeChunks(root: string, paths: string[], score: ScoreDocuments,
  signal: AbortSignal, allowed: () => boolean) {
  invalidateWorkspaceIgnoreCache(root)
  const pending: string[] = []
  const flush = async () => {
    if (!pending.length || signal.aborted || !allowed()) return false
    const batch = pending.splice(0)
    const scores = await score('source code', batch, signal)
    return scores?.length === batch.length
  }
  for (const path of paths) {
    if (signal.aborted || !allowed()) return false
    for (const chunk of await readChunks(root, path)) {
      pending.push(path.slice(-30) + '\n' + chunk.text)
      if (pending.length === 96) {
        if (!(await flush())) return false
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
  }
  return !pending.length || (await flush())
}
