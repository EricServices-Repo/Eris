import { utilityProcess } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { userDataRoot } from './paths'

let busy = false

export type ScoreDocuments = (
  query: string, documents: string[], signal?: AbortSignal
) => Promise<number[] | null>

/** Exclusive low-priority CPU batch. Missing, busy or slow workers leave lexical ranking intact. */
export const scoreDocuments: ScoreDocuments = async (query, documents, signal) => {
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
      const timer = setTimeout(abort, 5000)
      signal?.addEventListener('abort', abort, { once: true })
      child.once('exit', abort)
      child.once('error', abort)
      child.once('message', (scores: unknown) => {
        finish(Array.isArray(scores) && scores.length === documents.length && scores.every(Number.isFinite)
          ? scores : null)
      })
      try {
        child.postMessage({ model, query: query.slice(0, 384), documents: documents.map((s) => s.slice(0, 512)) })
      } catch { abort() }
    })
  } catch { return null }
  finally { busy = false }
}
