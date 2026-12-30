import { utilityProcess } from 'electron'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { userDataRoot } from './paths'

let busy = false
let cancelCode: (() => void) | undefined
let clearing: Promise<void> | undefined
const cachePath = () => join(userDataRoot(), 'code-vectors.sqlite')

export async function clearCodeVectors() {
  if (clearing) return clearing
  cancelCode?.()
  clearing = (async () => {
    for (const suffix of ['', '-journal']) {
      for (let attempt = 0; ; attempt++) {
        try { await rm(cachePath() + suffix, { force: true }); break }
        catch (error) {
          if (attempt === 8) throw error
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
    }
  })()
  try { await clearing } finally { clearing = undefined }
}

export const codeScorer = (workspace: string): ScoreDocuments =>
  (query, documents, signal) => runBatch(query, documents, signal, workspace)

export type ScoreDocuments = (
  query: string, documents: string[], signal?: AbortSignal
) => Promise<number[] | null>

/** Exclusive low-priority CPU batch. Missing, busy or slow workers leave lexical ranking intact. */
export const scoreDocuments: ScoreDocuments = (query, documents, signal) => runBatch(query, documents, signal)

async function runBatch(query: string, documents: string[], signal?: AbortSignal, workspace?: string) {
  signal?.throwIfAborted()
  if (busy || !query.trim() || !documents.length || documents.length > 96) return null
  const model = join(userDataRoot(), 'models', 'embeddings', 'bge-small-en-v1.5-q8_0.gguf')
  if (!existsSync(model)) return null
  busy = true
  try {
    return await new Promise<number[] | null>((resolve) => {
      const child = utilityProcess.fork(join(__dirname, 'embedding-worker.js'), [], {
        serviceName: 'Eris CPU search'
      })
      let done = false
      const finish = (value: number[] | null) => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        try { child.kill() } catch { /* already gone */ }
        resolve(value)
      }
      const abort = () => finish(null)
      const codeCache = workspace && !clearing ? {
        file: cachePath(), workspace: createHash('sha256').update(workspace).digest('hex')
      } : undefined
      if (codeCache) cancelCode = abort
      const timer = setTimeout(abort, 5000)
      signal?.addEventListener('abort', abort, { once: true })
      child.once('exit', abort)
      child.once('error', abort)
      child.once('message', (scores: unknown) => {
        finish(Array.isArray(scores) && scores.length === documents.length && scores.every(Number.isFinite)
          ? scores : null)
      })
      try {
        child.postMessage({ model, codeCache, query: query.slice(0, 384), documents: documents.map((s) => s.slice(0, 512)) })
      } catch { abort() }
    })
  } catch { return null }
  finally { busy = false; cancelCode = undefined }
}
