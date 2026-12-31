import { utilityProcess } from 'electron'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { userDataRoot } from './paths'

let warm:
  | {
      worker: ReturnType<typeof utilityProcess.fork>
      owner: symbol
      timer: ReturnType<typeof setTimeout>
    }
  | undefined
function retire() {
  if (!warm) return
  clearTimeout(warm.timer)
  warm.worker.kill()
  warm = undefined
}

let busy = false
let preempt: (() => void) | undefined
let cancelCode: (() => void) | undefined
let clearing: Promise<void> | undefined
const cachePath = () => join(userDataRoot(), 'code-vectors.sqlite')

export async function clearCodeVectors() {
  if (clearing) return clearing
  retire()
  cancelCode?.()
  clearing = (async () => {
    for (const suffix of ['', '-journal']) {
      for (let attempt = 0; ; attempt++) {
        try {
          await rm(cachePath() + suffix, { force: true })
          break
        } catch (error) {
          if (attempt === 8) throw error
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      }
    }
  })()
  try {
    await clearing
  } finally {
    clearing = undefined
  }
}

export function codeScorer(workspace?: string, background = false): ScoreDocuments {
  const owner = Symbol()
  return (query, documents, signal) =>
    runBatch(query, documents, signal, workspace, background, owner)
}

export type ScoreDocuments = (
  query: string,
  documents: string[],
  signal?: AbortSignal
) => Promise<number[] | null>

/** Exclusive low-priority CPU batch. Missing, busy or slow workers leave lexical ranking intact. */
export const scoreDocuments: ScoreDocuments = (query, documents, signal) =>
  runBatch(query, documents, signal)

async function runBatch(
  query: string,
  documents: string[],
  signal?: AbortSignal,
  workspace?: string,
  background = false,
  owner?: symbol
) {
  signal?.throwIfAborted()
  if (!query.trim() || !documents.length || documents.length > 96) return null
  const model = join(userDataRoot(), 'models', 'embeddings', 'bge-small-en-v1.5-q8_0.gguf')
  if (!existsSync(model)) return null
  // Foreground recall can interrupt cache warming, never another foreground call.
  if (busy && !background && preempt) {
    preempt()
    await Promise.resolve()
    signal?.throwIfAborted()
  }
  if (busy) return null
  busy = true
  try {
    return await new Promise<number[] | null>((resolve) => {
      if (warm && warm.owner !== owner) retire()
      const available = warm
      if (available) clearTimeout(available.timer)
      warm = undefined
      const child =
        available?.worker ??
        utilityProcess.fork(join(__dirname, 'embedding-worker.js'), [], {
          serviceName: 'Eris CPU search'
        })
      if (!available) {
        const lost = () => {
          if (warm?.worker === child) {
            clearTimeout(warm.timer)
            warm = undefined
          }
        }
        child.on('error', lost)
        child.once('exit', lost)
      }
      let done = false
      const finish = (value: number[] | null) => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        child.off('exit', abort)
        child.off('error', abort)
        if (value && owner && !signal?.aborted && !clearing) {
          warm = { worker: child, owner, timer: setTimeout(retire, 1600) }
        } else {
          try {
            child.kill()
          } catch {
            /* already gone */
          }
        }
        resolve(value)
      }
      const abort = () => finish(null)
      const codeCache =
        workspace && !clearing
          ? {
              file: cachePath(),
              workspace: createHash('sha256').update(workspace).digest('hex')
            }
          : undefined
      if (background) preempt = abort
      if (codeCache) cancelCode = abort
      const timer = setTimeout(abort, 5000)
      signal?.addEventListener('abort', abort, { once: true })
      child.once('exit', abort)
      child.once('error', abort)
      child.once('message', (scores: unknown) => {
        finish(
          Array.isArray(scores) &&
            scores.length === documents.length &&
            scores.every(Number.isFinite)
            ? scores
            : null
        )
      })
      try {
        child.postMessage({
          model,
          codeCache,
          query: query.slice(0, 384),
          documents: documents.map((s) => s.slice(0, 512))
        })
      } catch {
        abort()
      }
    })
  } catch {
    return null
  } finally {
    preempt = undefined
    busy = false
    cancelCode = undefined
  }
}
