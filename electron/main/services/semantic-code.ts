import { lstat, readFile } from 'node:fs/promises'
import { codeChunks, type CodeChunk } from './code-chunker'
import type { ScoreDocuments } from './cpu-search'
import { resolveInWorkspace } from './workspace-fs'
import { invalidateWorkspaceIgnoreCache, shouldSkipWorkspacePath } from './workspace-ignore'

export async function readChunks(root: string, path: string) {
  if (shouldSkipWorkspacePath(root, path) || !/\.(?:[cm]?[jt]sx?|py|go|rs|css|html|java|kt|php|swift|sh|sql)$/i.test(path))
    return []
  try {
    const file = resolveInWorkspace(root, path)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 512 * 1024) return []
    return codeChunks(await readFile(file, 'utf8'), 24)
  } catch { return [] }
}

/** A bounded, local rerank. Revalidate source text and ignore policy after the worker yields. */
export async function semanticCode(
  root: string, paths: string[], query: string, score: ScoreDocuments, signal?: AbortSignal
) {
  const chunks: Array<CodeChunk & { path: string }> = []
  invalidateWorkspaceIgnoreCache(root)
  for (const path of paths.slice(0, 48)) {
    signal?.throwIfAborted()
    for (const chunk of (await readChunks(root, path)).slice(0, 6)) chunks.push({ path, ...chunk })
    if (chunks.length >= 96) break
  }
  chunks.length = Math.min(96, chunks.length)
  const scores = await score(query, chunks.map((chunk) => chunk.path.slice(-30) + '\n' + chunk.text), signal)
  signal?.throwIfAborted()
  if (!scores || scores.length !== chunks.length) return []
  invalidateWorkspaceIgnoreCache(root)
  const best = new Map<string, typeof chunks[number]>()
  for (const { chunk, similarity } of chunks.map((chunk, i) => ({ chunk, similarity: scores[i]! }))
    .filter((hit) => hit.similarity >= 0.5).sort((a, b) => b.similarity - a.similarity)) {
    if (best.has(chunk.path)) continue
    const current = await readChunks(root, chunk.path)
    if (current.some((item) => item.startLine === chunk.startLine && item.hash === chunk.hash))
      best.set(chunk.path, chunk)
    if (best.size >= 8) break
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
  for (const path of paths.slice(0, 5000)) {
    if (signal.aborted || !allowed()) return
    for (const chunk of (await readChunks(root, path)).slice(0, 6)) {
      pending.push(path.slice(-30) + '\n' + chunk.text)
      if (pending.length === 96) {
        if (!await flush()) return
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
  }
  await flush()
}
