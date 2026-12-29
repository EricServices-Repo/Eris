import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { normalize, cosine } from './services/hash-embeddings'

type Request = { model: string; query: string; documents: string[] }
const port = process.parentPort

/** One bounded request per process. Never save conversation text or vectors to disk. */
async function score({ model, query, documents }: Request) {
  if (!lstatSync(model).isFile() || lstatSync(model).size !== 36806944 || documents.length > 96)
    throw new Error('Unexpected embedding input')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(model)) hash.update(chunk)
  if (hash.digest('hex') !== 'ec38e8da142596baa913124ae50550de284b6916bf59577ef2f0cb9660c2f514')
    throw new Error('Unexpected embedding model')
  const { getLlama } = await import('node-llama-cpp')
  const llama = await getLlama({ gpu: false, build: 'never' })
  if (llama.gpu !== false) throw new Error('Expected CPU runtime')
  const loaded = await llama.loadModel({ modelPath: model, gpuLayers: 0 })
  const context = await loaded.createEmbeddingContext({ threads: 2 })
  const embed = async (text: string) => {
    const vector = normalize([...(await context.getEmbeddingFor(text)).vector])
    if (vector.length !== 384 || !vector.every(Number.isFinite)) throw new Error('Bad embedding')
    return vector
  }
  const target = await embed('Represent this sentence for searching relevant passages: ' + query)
  const scores = []
  for (const text of documents) scores.push(cosine(target, await embed(text)))
  return scores
}

port.once('message', ({ data }) => {
  void score(data).then((scores) => port.postMessage(scores), () => port.postMessage(null))
})
