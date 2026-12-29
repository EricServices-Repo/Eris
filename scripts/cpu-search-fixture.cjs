const { app } = require('electron')
const { scoreDocuments } = require('../electron/main/services/cpu-search')
const { mkdtempSync, mkdirSync, copyFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const profile = mkdtempSync(join(tmpdir(), 'eris-cpu-'))
app.setPath('appData', profile)
app.setPath('userData', profile)
app.on('window-all-closed', () => {})
async function main() {
  await app.whenReady()
  const dir = join(profile, 'Eris', 'models', 'embeddings')
  mkdirSync(dir, { recursive: true })
  const name = 'bge-small-en-v1.5-q8_0.gguf'
  const args = ['sign in', ['OAuth login handler', 'resize a blue image']]
  assert.equal(await scoreDocuments(...args), null)
  copyFileSync(join(process.cwd(), 'node_modules', name), join(dir, name))
  const start = Date.now()
  const scores = await scoreDocuments(...args)
  console.log('CPU search', scores, Date.now() - start, 'ms')
  assert.ok(scores && scores[0] > scores[1])
  const controller = new AbortController()
  const pending = scoreDocuments(...args, controller.signal)
  controller.abort()
  assert.equal(await pending, null)
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 2 }) } catch { /* Chromium locks */ }
  app.exit(process.exitCode || 0)
})
