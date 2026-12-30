// Run with Node. Build the actual editor adapter and exercise it in an isolated Electron renderer.
import { build } from 'vite'
import { resolve, join } from 'node:path'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import electron from 'electron'

const root = mkdtempSync(resolve('node_modules/eris-next-'))
try {
  const entry = join(root, 'fixture.js')
  writeFileSync(entry, `
    import { monaco } from 'react-monaco-editor'
    import { installNextEdit } from '../../src/features/editor/next-edit.ts'
    const editor = window.editor = monaco.editor.create(document.getElementById('host'), {
      value: 'let x = 1; console.log(x)', language: 'typescript', minimap: { enabled: false }
    })
    installNextEdit(editor, () => 'eager', () => 'typescript')
    window.start = () => {
      editor.setValue('let x = 1; console.log(x)')
      editor.focus()
      editor.setSelection(new monaco.Selection(1, 5, 1, 6))
      editor.trigger('keyboard', 'type', {text:'total'})
    }
  `)
  await build({ configFile: false, base: './', logLevel: 'error',
    build: { outDir: join(root, 'out'), minify: false, rollupOptions: {
      input: entry, output: { entryFileNames: 'fixture.js', assetFileNames: asset => asset.names?.[0]?.endsWith('.css') ? 'style.css' : '[name][extname]' }
    } } })
  writeFileSync(join(root, 'out/index.html'), '<link rel="stylesheet" href="./style.css"><div style="width:720px;height:400px" id="host"></div><script type="module" src="./fixture.js"></script>')
  const main = join(root, 'main.cjs')
  writeFileSync(main, `
    const { app, BrowserWindow } = require('electron')
    const assert = require('node:assert/strict')
    const wait = ms => new Promise(r => setTimeout(r,ms))
    app.setPath('userData', __dirname + '/profile')
    app.whenReady().then(async () => {
      const win = new BrowserWindow({show:false, webPreferences:{sandbox:true,backgroundThrottling:false}})
      const wc = win.webContents
      wc.on('console-message', event => { if (event.level === 'error') console.log(event.message) })
      await win.loadFile(__dirname + '/out/index.html')
      const js = code => wc.executeJavaScript(code)
      const key = async keyCode => {
        for (const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode})
        await wait(120)
      }
      async function offer(){
        await js('start()')
        for(let i=0;i<60;i++) {
          if (await js('document.body.innerText.replaceAll(String.fromCharCode(160)," ").includes("Tab to jump")')) return
          await wait(100)
        }
        throw Error(await js('JSON.stringify([editor.hasTextFocus(),editor.getValue(),document.body.innerText,editor.getModel().getAllDecorations().map(d=>d.options.after?.content)])'))
      }
      await offer()
      await key('Tab')
      assert.equal(await js('editor.getPosition().column'), 28)
      assert.equal(await js('editor.getValue()'), 'let total = 1; console.log(x)')
      await key('Tab')
      assert.equal(await js('editor.getValue()'), 'let total = 1; console.log(total)')
      await js('editor.trigger("keyboard","undo",{})')
      assert.equal(await js('editor.getValue()'), 'let total = 1; console.log(x)')
      await offer()
      await key('Escape')
      await key('Tab')
      assert.match(await js('editor.getValue()'), /^let total\\s+ = 1; console.log\\(x\\)$/)
      console.log('PASS Monaco jump, accept, undo, dismiss, normal Tab')
      app.exit(0)
    }).catch(e=>{console.error(e);app.exit(1)})
  `)
  const result = spawnSync(electron, [main], { stdio: 'inherit', timeout: 30000 })
  if (result.status !== 0) process.exitCode = 1
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
