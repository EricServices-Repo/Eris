import { infillStops } from '../../../src/shared/inline-completion'
import { ollamaNativeHost } from './ollama'

type InfillRequest = {
  baseUrl: string
  model: string
  apiKey: string | null
  ollama: boolean
  context: number | null
  prefix: string
  suffix: string
  signal?: AbortSignal
}

/** Use the already resolved connection. Do not send paths, tools, or conversation history. */
export async function providerInfill(input: InfillRequest): Promise<string | undefined> {
  const root = input.baseUrl.replace(/\/+$/, '')
  const url = input.ollama ? ollamaNativeHost(root) + '/api/generate'
    : root.replace(/\/v1$/, '') + '/v1/completions'
  const stops = infillStops(input.suffix)
  const sampling = { temperature: 0, ...(stops.length ? { stop: stops } : {}) }
  const response = await fetch(url, {
    method: 'POST', signal: input.signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json',
      ...(input.apiKey ? { Authorization: 'Bearer ' + input.apiKey } : {}) },
    body: JSON.stringify({ model: input.model, prompt: input.prefix, suffix: input.suffix, stream: false,
      ...(input.ollama ? { options: { ...sampling, num_predict: 96,
        ...(input.context ? { num_ctx: input.context } : {}) } } : { ...sampling, max_tokens: 96 }) })
  })
  if ([404, 405, 501].includes(response.status)) {
    await response.body?.cancel()
    return undefined
  }
  if (!response.ok) throw new Error('Completion failed (HTTP ' + response.status + ')')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing completion body')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > 256 * 1024) {
        await reader.cancel()
        throw new Error('Completion response exceeds the size limit')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    response?: unknown; choices?: Array<{ text?: unknown }>
  }
  const text = input.ollama ? data.response : data.choices?.[0]?.text
  if (typeof text !== 'string') throw new Error('Invalid completion response')
  return text
}
