// Exercise the built production worker with synthetic review/edit turns. Never execute model output.
const { fork } = require('node:child_process')
const { basename } = require('node:path')
const { writeFileSync } = require('node:fs')
const { performance } = require('node:perf_hooks')
const { execFileSync } = require('node:child_process')

const [, , modelPath, output] = process.argv
if (!modelPath || !output) throw new Error('Provide GGUF and report paths')
const child = fork('out/main/llama-worker.js', [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
const wait = (type, message) => new Promise((resolve, reject) => {
  const start = performance.now()
  let text = ''
  let firstTextMs
  const finish = (error, value) => {
    clearTimeout(timeout)
    child.off('message', onMessage)
    child.off('exit', exit)
    if (error) reject(error)
    else resolve(value)
  }
  const exit = () => finish(new Error('Worker exited'))
  const timeout = setTimeout(() => finish(new Error('Timed out waiting for ' + type)), 120000)
  function onMessage(event) {
    if (event.type === 'chunk') {
      firstTextMs ??= Math.round(performance.now() - start)
      text += event.text
    }
    if (event.type === 'error' || event.type === 'load-error') finish(new Error(event.error))
    if (event.type === type) finish(null, {
      text, firstTextMs, durationMs: Math.round(performance.now() - start),
      physicalLoad: event.type === 'loaded' ? Boolean(event.placement) : undefined,
      gpu: event.gpu, termination: event.termination
    })
  }
  child.on('message', onMessage)
  child.once('exit', exit)
  if (message) child.send(message)
})

async function main() {
  await wait('ready')
  const runs = []
  const identity = {
    version: require('../package.json').version,
    source: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    workerDigest: require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync('out/main/llama-worker.js')).digest('hex'),
    platform: process.platform
  }
  const prepare = (requestId) => wait('loaded', {
    type: 'load', modelPath, requestId, gpu: 'vulkan', contextSize: 8192, contextMin: 4096
  })
  const chat = (id, messages, temperature) => wait('done', {
    type: 'chat', messages, id, temperature, maxTokens: 128
  })
  if (process.argv.includes('--infill')) {
    const ts = require('typescript')
    const { completionInsertion } = require('../src/shared/inline-completion.ts')
    const cases = [
      ['function add(a, b) {\n  return a ', ';\n}', '+ b'],
      ['function square(x) {\n  return x ', ';\n}', '* x'],
      ['function isEven(n) {\n  return n % 2 ', ';\n}', '=== 0'],
      ['function first(items) {\n  return items[', '];\n}', '0'],
      ['function last(items) {\n  return items[items.length ', '];\n}', '- 1'],
      ['const pair = [1, ', '];\nconsole.log(pair[1] === 2);', '2']
    ]
    const load = await prepare('infill')
    for (const [prefix, suffix, expected] of cases) {
      const result = await wait('done', {
        type: 'chat', id: 'fim-' + runs.length, temperature: 0, maxTokens: 96,
        messages: [{ role: 'user', content: 'Fill only the gap: ' + prefix + '<gap>' + suffix }],
        infill: { prefix, suffix }
      })
      const insertion = completionInsertion(result.text, suffix)
      const code = prefix + insertion + suffix
      const parsed = ts.createSourceFile('fixture.js', code, ts.ScriptTarget.Latest)
      runs.push({ prefix, suffix, expected, ...result,
        insertion, exact: insertion.trim() === expected, parses: parsed.parseDiagnostics.length === 0 })
    }
    const timings = runs.map((r) => r.firstTextMs).filter(Number.isFinite).sort((a, b) => a - b)
    const elapsed = runs.map((r) => r.durationMs).sort((a, b) => a - b)
    const report = {
      stage: 'Local GGUF worker. Synthetic JS gaps after editor trimming. No execution.',
      ...identity,
      model: basename(modelPath), load, runs,
      durationMs: { p50: elapsed[Math.ceil(elapsed.length * 0.5) - 1], p95: elapsed[Math.ceil(elapsed.length * 0.95) - 1] },
      firstTextMs: { p50: timings[Math.ceil(timings.length * 0.5) - 1], p95: timings[Math.ceil(timings.length * 0.95) - 1] },
      exact: runs.filter((r) => r.exact).length, parses: runs.filter((r) => r.parses).length
    }
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
    console.log(report.firstTextMs, report.exact, report.parses, runs.map((r) => r.text))
    if (report.parses !== cases.length || report.exact !== cases.length) process.exitCode = 1
    return
  }
  for (const [index, temperature] of [0, 0, 0.2, 0.2].entries()) {
    const start = performance.now()
    const first = await prepare('review-' + index)
    const messages = [
      { role: 'system', content: 'You are a coding assistant. Return concise answers.' },
      { role: 'user', content: 'Review this JavaScript function for one bug. Explain it in one sentence. function add(a, b) { return a - b; }' }
    ]
    const review = await chat('review-' + index, messages, temperature)
    const second = await prepare('edit-' + index)
    const edit = await chat('edit-' + index, [
      ...messages, { role: 'assistant', content: review.text },
      { role: 'user', content: 'Implement those enhancements. Return only the corrected JavaScript function.' }
    ], temperature)
    const passed = /subtract|minus|difference|\s-\s/i.test(review.text) &&
      /return\s+a\s*\+\s*b\s*;?\s*}/.test(edit.text)
    runs.push({ temperature, physicalLoads: Number(first.physicalLoad) + Number(second.physicalLoad),
      preparationRequests: 2, first, second, review, edit, passed, elapsedMs: Math.round(performance.now() - start) })
  }
  // Replay the actual task-resolver prompts after warming the same review/edit worker.
  if (process.env.ERIS_RESOLVER_CAPTURE) {
    const prompts = JSON.parse(require('node:fs').readFileSync('node_modules/eris-resolver-input.json', 'utf8'))
    const outputs = []
    for (const prompt of prompts) {
      const result = prompt && await wait('done', {
        type: 'chat', id: 'resolve-' + outputs.length, temperature: 0,
        messages: prompt.messages, jsonSchema: prompt.jsonSchema, maxTokens: prompt.maxTokens
      })
      outputs.push(result?.text ?? '')
    }
    writeFileSync('node_modules/eris-resolver-output.json', JSON.stringify(outputs))
  }
  const report = {
    stage: 'Live built local worker, fixed model. Excludes Auto routing, tools, IPC renderer and provider endpoints.',
    ...identity, model: basename(modelPath), runs
  }
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log(runs.map(({ temperature, physicalLoads, elapsedMs, passed }) => ({ temperature, physicalLoads, elapsedMs, passed })))
  if (!runs.every((r) => r.passed)) process.exitCode = 1
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => child.kill())
