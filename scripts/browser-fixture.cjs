// Bundle this fixture with esbuild (external electron) before running it under Electron.
const { app } = require('electron')
const { AgentBrowser } = require('../electron/main/services/agent-browser')
const { createServer } = require('node:http')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'eris-preview-'))
app.setPath('userData', profile)
app.on('window-all-closed', () => {})
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end(`<!doctype html><h1>Contact us</h1>
    <form><input placeholder="Name"><select><option>Red</option><option>Green</option></select>
    <button>Send</button></form><p></p>
    <script>
    document.querySelector('p').innerText = localStorage.getItem('test') || 'Fresh'
    localStorage.setItem('test', 'Leaked')
    document.querySelector('form').onsubmit = event => {
      event.preventDefault()
      const name = document.querySelector('input').value
      const color = document.querySelector('select').value
      ${req.url === '/partial' ? "document.querySelector('p').innerText = 'Sent ' + name"
        : req.url === '/alternate' ? "document.querySelector('p').textContent = ['Sent', name, color].join(' ')"
          : "document.querySelector('p').innerText = 'Sent ' + name + ' ' + color"}
    }
    ${req.url === '/broken' ? "throw Error('fixture failure')" : ''}
    </script>`)
})
const preview = new AgentBrowser(true)
async function main() {
  await app.whenReady()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  const run = (action, args = {}) => preview.run('browser_' + action, args, [url])
  await run('open', { url: url + '/broken' })
  assert.match(await run('console'), /fixture failure/)
  await assert.rejects(run('verify', { text: 'Contact us' }), /fixture failure/)
  // The same interactions must reject an apparently successful but partial
  // form submission and accept an alternate implementation.
  for (const route of ['/partial', '/alternate']) {
    await run('open', { url: url + route })
    const page = await run('snapshot')
    const target = tag => page.split('\n').find(line => line.includes('] ' + tag)).split(']')[0].slice(1)
    await assert.rejects(run('verify', { text: 'Sent Ada Green' }), /missing/)
    await run('type', { ref: target('INPUT'), value: 'Ada' })
    await run('select', { ref: target('SELECT'), value: 'Green' })
    await run('click', { ref: target('BUTTON') })
    if (route === '/partial') {
      await run('verify', { text: 'Sent Ada' })
      await assert.rejects(run('verify', { text: 'Sent Ada Green' }), /missing/)
    } else await run('verify', { text: 'Sent Ada Green' })
  }
  await run('open', { url })
  const waiting = run('wait', { ms: 40 })
  preview.setUserControl(true)
  preview.setUserControl(false)
  await assert.rejects(waiting, /control changed/)
  preview.setUserControl(true)
  await assert.rejects(run('snapshot'), /taken over/)
  await preview.shareFrame()
  assert.equal(preview.takeFrame(), undefined)
  preview.setUserControl(false)
  await run('wait', { ms: 250 })
  await preview.shareFrame()
  assert.ok(preview.takeFrame()?.startsWith('/9j/'))
  assert.equal(preview.takeFrame(), undefined)
  const snapshot = await run('snapshot')
  assert.match(snapshot, /Contact us/)
  assert.match(snapshot, /Fresh/)
  assert.match(await run('network'), /GET 200/)
  const ref = (tag) => snapshot.split('\n').find((line) => line.includes('] ' + tag)).split(']')[0].slice(1)
  await run('type', { ref: ref('INPUT'), value: 'Ada' })
  await run('select', { ref: ref('SELECT'), value: 'Green' })
  await run('click', { ref: ref('BUTTON') })
  await run('verify', { text: 'Sent Ada Green' })
  await run('snapshot')
  await assert.rejects(run('click', { ref: ref('BUTTON') }))
  await assert.rejects(run('open', { url: 'file:///etc/passwd' }))
  assert.ok(preview.isManaged([url]))
  await assert.rejects(preview.run('browser_verify', { text: 'Sent Ada Green' }, []), /no longer owned/)
  assert.ok(!preview.isManaged([]))
  console.log('PASS Electron preview fixture')
}
const timer = setTimeout(() => app.exit(2), 30000)
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  clearTimeout(timer)
  preview.close()
  server.close()
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Chromium may retain a lock on Windows */ }
  app.exit(process.exitCode || 0)
})
