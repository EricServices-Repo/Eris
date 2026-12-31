import { browserRequestAllowed } from './offline'
import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, Menu, session } from 'electron'
import { previewAllows, previewOrigin, previewVerification } from './agent-browser-policy'

type Args = Record<string, unknown>

// This function is serialized into a separate Chromium world. Do not interpolate model code.
const interact = String.raw`function interact(action, args) {
  const state = globalThis;
  if (action === "browser_snapshot") {
    const refs = state.refs = new Map();
    const prefix = crypto.randomUUID().slice(0, 8);
    const lines = [document.title, document.body.innerText.slice(0, 6000)];
    for (const element of document.querySelectorAll(
      'h1,h2,h3,a[href],button,textarea,input,select,[role="button"]'
    )) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility !== "visible") continue;
      const ref = prefix + "-" + refs.size;
      refs.set(ref, element);
      const label = element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.innerText || element.getAttribute("name") || element.id;
      lines.push("[" + ref + "] " + element.tagName + " " + label.slice(0, 120));
      if (refs.size === 80) break;
    }
    return lines.join("\n");
  }
  if (action === "browser_verify") {
    if (args.pathname !== undefined && location.pathname !== args.pathname)
      throw new Error("Preview pathname does not match.");
    if (args.ref !== undefined || args.state !== undefined) {
      const target = state.refs?.get(String(args.ref));
      if (!target?.isConnected || !target.getClientRects().length || getComputedStyle(target).visibility !== "visible")
        throw new Error("Element is not visible. Take a fresh snapshot.");
      const disabled = target.matches(":disabled,[aria-disabled=true]");
      const checkable = target.matches("input[type=checkbox],input[type=radio]");
      const checks = {visible:true, enabled:!disabled, disabled, checked:checkable && target.checked,
        unchecked:checkable && !target.checked};
      if (checks[args.state ?? "visible"] !== true) throw new Error("Element state does not match.");
    }
    return document.body.innerText.includes(String(args.text ?? "")) ? String(args.text ?? "") : "";
  }
  if (action === "browser_scroll") {
    window.scrollBy(0, Math.max(-2000, Math.min(2000, Number(args.delta) || 0)));
    return "Scrolled";
  }
  const el = state.refs?.get(String(args.ref));
  if (!el?.isConnected || !el.getClientRects().length || el.matches(":disabled,[readonly]"))
    throw new Error("Stale or unavailable ref. Take another snapshot.");
  if (el instanceof HTMLInputElement && ["password", "file", "hidden"].includes(el.type))
    throw new Error("Sensitive fields require user takeover");
  if (action === "browser_click") el.click();
  else {
    const value = String(args.value ?? "").slice(0, 4000);
    if (action === "browser_select" && el instanceof HTMLSelectElement) {
      if (!Array.from(el.options).some((item) => item.value === value && !item.disabled))
        throw new Error("Option unavailable");
      el.value = value;
    } else if (action === "browser_type" && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
      el.focus();
      el.value = value;
    } else throw new Error("Wrong element type");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return "Action dispatched. Take another snapshot to verify the result.";
}
`

const livePreviews = new Map<string, AgentBrowser>()
export function inspectTaskPreview(task: string, paused?: boolean) {
  const preview = livePreviews.get(task)
  if (preview && typeof paused === 'boolean') preview.setUserControl(paused)
  return preview?.inspect() ?? null
}
export class AgentBrowser {
  private window?: BrowserWindow
  private paused = false
  private updateMenu?: () => void
  private controlRevision = 0
  private image?: string

  setUserControl(paused: boolean) {
    this.controlRevision++
    this.paused = paused
    this.updateMenu?.()
    this.image = undefined
  }

  /** One user action authorizes only the frame visible now, never a future navigation. */
  async shareFrame() {
    const win = this.window
    if (!win || this.paused || !this.origin.startsWith('http://')) return
    this.image = undefined
    const revision = ++this.controlRevision
    const frame = await win.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: true
    })
    if (
      win !== this.window ||
      win.isDestroyed() ||
      revision !== this.controlRevision ||
      !previewAllows(win.webContents.getURL(), this.origin) ||
      frame.isEmpty()
    )
      return
    const bytes = frame.resize({ width: 768 }).toJPEG(72)
    if (bytes.length && bytes.length <= 512 * 1024) this.image = bytes.toString('base64')
  }

  takeFrame() {
    const image = this.image
    this.image = undefined
    return image
  }
  private origin = ''
  private logs: string[] = []
  private errors: string[] = []
  private network: string[] = []

  constructor(
    private hidden = false,
    private taskId?: string
  ) {}

  /** One local frame for the task inspector. Never attach it to the model or job log. */
  async inspect() {
    const win = this.window
    const revision = this.controlRevision
    if (
      !win ||
      win.isDestroyed() ||
      this.hidden ||
      !previewAllows(win.webContents.getURL(), this.origin)
    )
      return null
    const frame = await win.webContents.capturePage()
    if (
      this.window !== win ||
      win.isDestroyed() ||
      this.controlRevision !== revision ||
      !previewAllows(win.webContents.getURL(), this.origin) ||
      frame.isEmpty()
    )
      return null
    const url = new URL(win.webContents.getURL())
    const bytes = frame.resize({ width: 720 }).toJPEG(70)
    if (bytes.length > 512 * 1024) return null
    return {
      url: url.origin + url.pathname,
      paused: this.paused,
      errors: this.errors.length,
      consoleLines: this.logs.slice(-20),
      network: this.network.slice(-20),
      image: 'data:image/jpeg;base64,' + bytes.toString('base64')
    }
  }

  private async open(raw: string, servers: string[], signal?: AbortSignal) {
    const revision = this.controlRevision
    const target = previewOrigin(raw, servers)
    if (target.approval && target.origin !== this.origin) {
      const answer = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Cancel', 'Allow for this preview'],
        defaultId: 0,
        cancelId: 0,
        message: 'Allow agent browser access to ' + target.origin + '?',
        detail: 'The agent can interact with this site and send page text to the selected model.'
      })
      if (answer.response !== 1) throw new Error('Preview access declined')
    }
    signal?.throwIfAborted()
    if (this.paused || revision !== this.controlRevision) throw new Error('Preview control changed')
    this.close()
    this.logs = []
    this.errors = []
    this.network = []
    this.origin = target.origin
    const isolated = session.fromPartition('agent-' + randomUUID(), { cache: false })
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.on('will-download', (event) => event.preventDefault())
    isolated.webRequest.onBeforeRequest((details, callback) => {
      callback({
        cancel: !browserRequestAllowed(details.url) || !previewAllows(details.url, target.origin)
      })
    })
    const record = (line: string) => {
      this.network.push(line.slice(0, 300))
      if (this.network.length > 60) this.network.shift()
    }
    isolated.webRequest.onCompleted((event) =>
      record(event.method + ' ' + event.statusCode + ' ' + new URL(event.url).pathname)
    )
    isolated.webRequest.onErrorOccurred((event) => record(event.method + ' ' + event.error))
    const win = (this.window = new BrowserWindow({
      width: 1024,
      height: 740,
      show: !this.hidden,
      title: 'Eris preview',
      webPreferences: {
        session: isolated,
        offscreen: this.hidden,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        disableDialogs: true,
        devTools: false
      }
    }))
    if (this.taskId && !this.hidden) livePreviews.set(this.taskId, this)
    const wc = win.webContents
    wc.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        this.errors = []
        this.logs.push('New navigation')
        if (this.logs.length > 60) this.logs.shift()
      }
      this.controlRevision++
      this.image = undefined
    })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-attach-webview', (event) => event.preventDefault())
    wc.on('will-navigate', (event, url) => {
      if (!previewAllows(url, target.origin)) event.preventDefault()
    })
    wc.on('page-title-updated', (event) => event.preventDefault())
    wc.on('console-message', (event) => {
      const line = event.level + ' ' + event.message.slice(0, 512)
      this.logs.push(line)
      if (this.logs.length > 60) this.logs.shift()
      if (event.level === 'error' && this.errors.length < 20) this.errors.push(line)
    })
    const update = () => {
      win.setTitle(
        'Eris preview · ' + target.origin + (this.paused ? ' · User control' : ' · Agent control')
      )
      win.setMenu(
        Menu.buildFromTemplate([
          {
            label: this.paused ? 'Give back' : 'Take over',
            click: () => this.setUserControl(!this.paused)
          },
          {
            label: 'Share current frame once with local vision model',
            enabled: !this.paused && target.origin.startsWith('http://'),
            click: () => {
              void this.shareFrame().catch(() => undefined)
            }
          }
        ])
      )
    }
    this.updateMenu = update
    update()
    const abort = () => this.close()
    signal?.addEventListener('abort', abort, { once: true })
    win.once('closed', () => {
      if (this.updateMenu === update) this.updateMenu = undefined
      signal?.removeEventListener('abort', abort)
      isolated.webRequest.onBeforeRequest(null)
      isolated.webRequest.onCompleted(null)
      isolated.webRequest.onErrorOccurred(null)
      void isolated.clearStorageData().catch(() => undefined)
      if (this.taskId && this.window === win && livePreviews.get(this.taskId) === this)
        livePreviews.delete(this.taskId)
      if (this.window === win) {
        this.window = undefined
        this.origin = ''
        this.setUserControl(false)
      }
    })
    const timeout = setTimeout(() => {
      if (!win.isDestroyed()) wc.stop()
    }, 15000)
    try {
      await wc.loadURL(target.url)
      return 'Preview opened. Use browser_snapshot to inspect it.'
    } catch (error) {
      if (this.window === win) this.close()
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  isManaged(servers: string[]) {
    return (
      this.origin.startsWith('http://') &&
      servers.some((url) => {
        try {
          return previewOrigin(url, servers).origin === this.origin
        } catch {
          return false
        }
      })
    )
  }

  async run(action: string, args: Args, servers: string[], signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    if (this.paused) throw new Error('User has taken over the preview')
    if (action === 'browser_open') return this.open(String(args.url), servers, signal)
    const revision = this.controlRevision
    const wc = this.window?.webContents
    if (!wc || !previewAllows(wc.getURL(), this.origin)) throw new Error('Open a preview first')
    if (this.origin.startsWith('http://') && !this.isManaged(servers)) {
      this.close()
      throw new Error('Preview server is no longer owned by this task')
    }
    if (action === 'browser_console') return this.logs.join('\n') || 'No console messages'
    if (action === 'browser_network') return this.network.join('\n') || 'No network activity'
    if (action === 'browser_wait') {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(3000, Math.max(0, Number(args.ms) || 0)))
      )
      signal?.throwIfAborted()
      if (revision !== this.controlRevision) throw new Error('Preview control changed')
      return 'Wait finished'
    }
    const code = '(' + interact + ')(' + JSON.stringify(action) + ',' + JSON.stringify(args) + ')'
    const result = await wc.executeJavaScriptInIsolatedWorld(1001, [{ code }])
    signal?.throwIfAborted()
    if (revision !== this.controlRevision || this.paused || this.window?.webContents !== wc)
      throw new Error('Preview control changed')
    if (typeof result !== 'string') throw new Error('No preview result')
    return action === 'browser_verify'
      ? previewVerification(result, String(args.text ?? ''), this.errors)
      : result
  }

  close() {
    if (this.taskId && livePreviews.get(this.taskId) === this) livePreviews.delete(this.taskId)
    this.setUserControl(false)
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
  }
}
