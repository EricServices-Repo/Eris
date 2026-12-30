const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const profile = mkdtempSync(join(tmpdir(), 'eris-renderer-check-'))
app.setPath('userData', profile)
// Chromium may still hold a cache lock on Windows. Preserve the assertion exit code.
app.once('quit', () => {
  try { rmSync(profile, { recursive: true, force: true }) }
  catch (error) { console.warn('Temporary profile cleanup deferred:', error.code) }
})
app.commandLine.appendSwitch('password-store', 'basic')
app.commandLine.appendSwitch('use-mock-keychain')
const timeout = setTimeout(() => {
  console.error('Client renderer checks timed out')
  app.exit(1)
}, 30_000)
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    width: 1000,
    height: 1000,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false }
  })
  try {
    await window.loadFile(resolve('.eris/cache/client-check/index.html'))
    const result = await window.webContents.executeJavaScript('window.clientCheck()')
    console.log('Client renderer checks passed:', JSON.stringify(result))
    window.destroy()
    clearTimeout(timeout)
    app.exit(0)
  } catch (error) {
    console.error(error)
    clearTimeout(timeout)
    window.destroy()
    app.exit(1)
  }
}).catch(error => {
  console.error(error)
  app.exit(1)
})
