// Offline, synthetic two-thread prefill benchmark. Never downloads weights or a runtime.
import { getLlama, LlamaChatSession } from 'node-llama-cpp'
import { resolve } from 'node:path'
import { statSync } from 'node:fs'
const modelPath = resolve(process.argv[2] || '')
if (!modelPath.endsWith('.gguf') || !statSync(modelPath).isFile())
  throw Error('Specify an installed GGUF file')
const llama = await getLlama({
  gpu: 'auto',
  build: 'never',
  skipDownload: true,
  progressLogs: false
})
const snapshot = async () => ({
  vram: (await llama.getVramState()).used,
  rss: process.memoryUsage().rss
})
const model = await llama.loadModel({ modelPath })
try {
  for (const capacity of [1, 2]) {
    const before = await snapshot()
    const context = await model.createContext({
      contextSize: 2048,
      sequences: capacity,
      flashAttention: true
    })
    const sessions = new Map()
    const measurements = []
    try {
      for (const id of ['A', 'B', 'A', 'B', 'A', 'B', 'A', 'B']) {
        const reused = sessions.has(id)
        if (!reused && sessions.size === capacity) {
          const first = sessions.keys().next().value
          await sessions.get(first).sequence.dispose()
          sessions.delete(first)
        }
        if (!reused) {
          const sequence = context.getSequence()
          sessions.set(id, { sequence, chat: new LlamaChatSession({ contextSequence: sequence }) })
        }
        const { chat } = sessions.get(id)
        const start = performance.now()
        let first
        await chat.prompt(
          (reused ? '' : ('Test document ' + id + ' has a blue entry. ').repeat(100)) +
            'What color? Answer in a word.',
          {
            maxTokens: 5,
            temperature: 0,
            onToken: () => {
              first ??= performance.now()
            }
          }
        )
        measurements.push({ thread: id, reused, firstMs: first ? Math.round(first - start) : null })
      }
      const after = await snapshot()
      const steady = measurements
        .slice(4)
        .map((x) => x.firstMs)
        .sort((a, b) => a - b)
      console.log(
        JSON.stringify({
          gpu: llama.gpu,
          medianLastFourMs: (steady[1] + steady[2]) / 2,
          capacity,
          context: context.contextSize,
          measurements,
          vramDelta: after.vram - before.vram,
          rssDelta: after.rss - before.rss
        })
      )
    } finally {
      await context.dispose()
    }
  }
} finally {
  await model.dispose()
  await llama.dispose()
}
