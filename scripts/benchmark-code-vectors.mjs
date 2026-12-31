/** Run with Node 24 in a development checkout. No models or network required. */
import { createServer } from 'vite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deepStrictEqual } from 'node:assert'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true }
})
const dir = mkdtempSync(join(tmpdir(), 'eris-code-vectors-'))
try {
  const { CodeVectorIndex } = await vite.ssrLoadModule(
    '/electron/main/services/code-vector-index.ts'
  )
  const cache = new CodeVectorIndex(join(dir, 'bench.sqlite'), 'fixed-384', 'synthetic-workspace')
  try {
    const docs = Array.from({ length: 96 }, (_, i) => String(i))
    let misses = 0
    const compute = async (text) => {
      misses++
      return Array.from({ length: 384 }, (_, n) => Math.cos(n + Number(text)))
    }
    const expected = await cache.embedBatch(docs, compute)
    const samples = { individual: [], batched: [] }
    for (let i = 0; i < 11; i++) {
      for (const mode of i % 2 ? ['batched', 'individual'] : ['individual', 'batched']) {
        const start = performance.now()
        const vectors = []
        if (mode === 'batched') vectors.push(...(await cache.embedBatch(docs, compute)))
        else for (const doc of docs) vectors.push(await cache.embed(doc, compute))
        const elapsed = performance.now() - start
        deepStrictEqual(vectors, expected)
        if (i) samples[mode].push(elapsed)
      }
    }
    deepStrictEqual(misses, docs.length)
    for (const [mode, times] of Object.entries(samples)) {
      times.sort((a, b) => a - b)
      console.log(
        mode,
        JSON.stringify({
          documents: docs.length,
          samples: times.length,
          medianMs: (times[4] + times[5]) / 2,
          p95Ms: times[9],
          warmMisses: misses - docs.length
        })
      )
    }
  } finally {
    cache.close()
  }
} finally {
  await vite.close()
  rmSync(dir, { recursive: true, force: true })
}
