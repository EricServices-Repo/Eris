const { app, utilityProcess } = require('electron')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const assert = require('node:assert/strict')
const { ContextMemorySettingsSchema } = require('../src/shared/context-memory')
const { workspaceRequest, disposeWorkspaceWorkers } = require('../electron/main/services/workspace-worker-client')
const dir = mkdtempSync(join(tmpdir(), 'eris-context-'))
app.setPath('userData', dir)
app.on('window-all-closed', () => {})
const timeout = setTimeout(() => app.exit(2), 30000)
async function main() {
  await app.whenReady()
  const original = utilityProcess.fork
  const workers = []
  utilityProcess.fork = (...args) => {
    const worker = original.apply(utilityProcess, args)
    workers.push(worker)
    return worker
  }
  const id = 'fixture'
  const message = { id: 'source', role: 'user', content: 'Project color is green.', createdAt: Date.now() }
  await workspaceRequest({ type: 'chat-save', dir, thread: { id, messages: [message], model: 'local:test', title: 'Fixture', createdAt: Date.now(), updatedAt: Date.now() } })
  const page = () => workspaceRequest({ type: 'context-page', dir, id })
  const policy = ContextMemorySettingsSchema.parse({ maxMemoryMiB: 2048, mode: 'manual' })
  const rank = (excludeId) => workspaceRequest({
    type: 'context-rank', id, dir, key: 'test-fixture', query: 'green', policy, budget: policy, excludeId
  })
  const small = { ...policy, maxMemoryMiB: 96, maxThreadMiB: 32 }
  const search = { type: 'context-rank', id, dir, key: 'test-fixture', query: 'green', policy: small,
    budget: small, explicitSearch: true, semantic: 'collect' }
  const collected = await workspaceRequest(search)
  assert.equal(collected.candidates.documents.length, 1)
  const replay = await workspaceRequest({ ...search, excludeId: message.id,
    semantic: { digest: collected.candidates.digest, scores: [1] } })
  assert.equal(replay.result.prompt.text, '')
  const before = await page()
  const firstSelection = await rank()
  assert.ok(firstSelection.owned > 0 && firstSelection.rss > 0)
  assert.match(firstSelection.result.prompt.text, /green/)
  assert.equal((await rank(message.id)).result.prompt.text, '')
  assert.ok(JSON.stringify(before).includes(message.content))
  assert.equal(workers.length, 1)
  const first = workers[0]
  const exited = new Promise((resolve) => first.once('exit', resolve))
  first.kill()
  await exited
  const after = await page()
  assert.deepEqual(after, before)
  assert.equal(workers.length, 2)
  assert.match((await rank()).result.prompt.text, /green/)
  const controls = await workspaceRequest({ type: 'context-controls', id, dir })
  await workspaceRequest({ type: 'context-controls', id, dir, write: { ...controls, forgotten: [message.id] } })
  assert.equal((await rank()).result.prompt.text, '')
  const forgotten = await workspaceRequest({ ...search, semantic: { digest: collected.candidates.digest, scores: [1] } })
  assert.equal(forgotten.result.prompt.text, '')
  assert.equal((await workspaceRequest(search)).candidates, undefined)
  console.log('PASS context utility restarted and recovered durable page')
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await disposeWorkspaceWorkers()
  clearTimeout(timeout)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 2 }) } catch { /* Chromium locks */ }
  app.exit(process.exitCode || 0)
})
