import { CodeVectorIndex } from './services/code-vector-index'
import { createHash } from 'node:crypto'
import { createReadStream, lstatSync } from 'node:fs'
import { normalize, cosine } from './services/hash-embeddings'

type Request = {
  model: string
  query: string
  documents: string[]
  codeCache?: { file: string; workspace: string }
}
const port = process.parentPort

async function prepare(model: string, query: string) {
  if (!lstatSync(model).isFile() || lstatSync(model).size !== 36806944)
    throw new Error('Unexpected embedding input')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(model)) hash.update(chunk)
  const identity = hash.digest('hex')
  if (identity !== 'ec38e8da142596baa913124ae50550de284b6916bf59577ef2f0cb9660c2f514')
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
  return { identity, target, embed }
}

// A dedicated local search can score multiple batches against one verified model.
let prepared: ReturnType<typeof prepare> | undefined
let activeQuery = ''
let activeModel = ''
async function score({ model, query, documents, codeCache }: Request) {
  if (documents.length > 96) throw Error('Unexpected batch size')
  if (!prepared || activeQuery !== query || activeModel !== model) {
    prepared = prepare(model, query)
    activeQuery = query
    activeModel = model
  }
  const { identity, target, embed } = await prepared
  const scores = []
  const index = codeCache
    ? new CodeVectorIndex(codeCache.file, identity + ':int8-v1', codeCache.workspace)
    : null
  try {
    if (index) return (await index.embedBatch(documents, embed)).map((v) => cosine(target, v))
    for (const text of documents) {
      const vector = await embed(text)
      scores.push(cosine(target, vector))
    }
    return scores
  } finally {
    index?.close()
  }
}

port.on('message', ({ data }) => {
  void score(data).then(
    (scores) => port.postMessage(scores),
    () => port.postMessage(null)
  )
})
