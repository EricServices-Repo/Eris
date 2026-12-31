import { activateDevicePolicy } from './services/offline-device'
import { offline } from './services/offline'
import { workspaceRequest } from './services/workspace-worker-client'
import { electronVault } from './services/credential-store'
import { stopDebug } from './services/debug-service'
import { foregroundTasks } from './services/foreground-tasks'
import { flushChatJobs } from './services/chat-job-controller'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync } from 'fs'
import { tmpdir, cpus, totalmem } from 'os'
import { join, dirname } from 'path'
import { createHash } from 'crypto'
declare const __ERIS_SOURCE_IDENTITY__: {
  gitSha: string
  dirty: boolean
  lockSha256: string
  buildId: string
}
import { stopLocalImageProcesses } from './services/local-image-model'
import { setDefaultResultOrder } from 'dns'
import { app, BrowserWindow, protocol } from 'electron'
import { registerImageProtocol } from './ipc/images'

protocol.registerSchemesAsPrivileged([
  { scheme: 'eris-media', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

// Windows/Node undici: prefer IPv4 so HTTPS downloads do not die with opaque "fetch failed".
try {
  setDefaultResultOrder('ipv4first')
} catch {
  // ignore
}
import {
  getResolvedSettings,
  migrateContextMemoryModeInUserSettings,
  migrateLegacyConnectionTypesInUserSettings,
  stripLegacySubagentsFromUserSettings
} from './services/settings'
import { startAutoUpdates } from './services/auto-update'
import { stopWorkspaceWatcher } from './services/workspace-watcher'
import { disposeMcpRuntime } from './services/mcp-runtime'
import { warmLoginShellPath } from './services/workspace-env'
import { setDiagnosticsPaused } from './services/diagnostics'
import { disposePtySession } from './services/pty-session'
import { disposeLanguageServers } from './services/language-servers'
import { stopAllBackgroundJobs } from './services/background-agents'
import { stopAllDevServers } from './services/dev-servers'
import { cancelEvalRun } from './services/eval-runner'
import { disposeRuntime } from './services/local-runtime'
import { disposeWorkspaceWorkers } from './services/workspace-worker-client'
import { configureLogger, logInfo, logWarn } from './services/logger'
import { startHostMemorySampling } from './services/host-memory'
import { refreshContextMemoryPressure } from './services/inference-governor'
import { appState } from './app-state'
import { createWindow, resolveAppIcon } from './window'
import { buildMenu } from './menu'
import { registerIpc } from './ipc'

// Chromium cookie storage stays local. Provider vault access is explicit in credential-store.
app.commandLine.appendSwitch('password-store', 'basic')

// macOS may deliver files dropped on the Dock/icon; never load them into the shell.
app.on('open-file', (event) => {
  event.preventDefault()
})

const smokeTest =
  process.argv.includes('--eris-smoke-test') &&
  Boolean(process.env.ERIS_SMOKE_ROOT && process.env.ERIS_SMOKE_OUTPUT)
if (smokeTest) {
  mkdirSync(process.env.ERIS_SMOKE_ROOT!, { recursive: true })
  app.setPath('appData', process.env.ERIS_SMOKE_ROOT!)
  app.setPath('userData', process.env.ERIS_SMOKE_ROOT!)
}
const contextQualification = process.argv.includes('--eris-context-qualification')
const qualificationRoot = contextQualification
  ? mkdtempSync(join(tmpdir(), 'eris-context-qualification-'))
  : null
if (qualificationRoot) {
  app.setPath('appData', qualificationRoot)
  app.setPath('userData', qualificationRoot)
}
app.whenReady().then(async () => {
  activateDevicePolicy()
  startHostMemorySampling(refreshContextMemoryPressure)
  if (contextQualification) {
    let code = 0
    try {
      if (!process.env.ERIS_CONTEXT_OUTPUT) throw new Error('ERIS_CONTEXT_OUTPUT is required')
      const { runContextGate } = await import('../../checks/context-gate')
      const report = await runContextGate({
        gitSha: __ERIS_SOURCE_IDENTITY__.gitSha,
        hardware: {
          platform: process.platform,
          arch: process.arch,
          cpu: cpus()[0]?.model,
          totalMemoryBytes: totalmem()
        },
        runtime: {
          node: process.versions.node,
          electron: process.versions.electron,
          packaged: String(app.isPackaged),
          appVersion: app.getVersion(),
          sourceDirty: String(__ERIS_SOURCE_IDENTITY__.dirty),
          lockSha256: __ERIS_SOURCE_IDENTITY__.lockSha256,
          entrySha256: createHash('sha256')
            .update(readFileSync(join(__dirname, 'index.js')))
            .digest('hex')
        }
      })
      mkdirSync(dirname(process.env.ERIS_CONTEXT_OUTPUT), { recursive: true })
      writeFileSync(process.env.ERIS_CONTEXT_OUTPUT, JSON.stringify(report, null, 2))
    } catch (error) {
      console.error('Context qualification failed', error)
      code = 1
    } finally {
      await disposeWorkspaceWorkers()
      if (qualificationRoot) rmSync(qualificationRoot, { recursive: true, force: true })
      app.exit(code)
    }
    return
  }
  if (process.platform === 'win32') {
    app.setAppUserModelId('app.eris.ide')
  }

  const icon = resolveAppIcon()
  if (icon && process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(icon)
  }

  try {
    stripLegacySubagentsFromUserSettings()
    migrateLegacyConnectionTypesInUserSettings()
    migrateContextMemoryModeInUserSettings()
  } catch {
    // ignore migrate errors
  }

  try {
    configureLogger(getResolvedSettings(null))
    logInfo('Eris started', { version: app.getVersion(), packaged: app.isPackaged })
  } catch (err) {
    // logger may still work with defaults
    logWarn('Logger configure failed at launch', {
      error: err instanceof Error ? err.message : String(err)
    })
  }

  registerImageProtocol()
  registerIpc()
  if (!smokeTest && !offline()) {
    void import('./services/usage-sync')
      .then(({ flushUsageDelta }) => flushUsageDelta())
      .catch(() => logWarn('Pending usage will be retried on account refresh'))
  }
  buildMenu()
  createWindow()
  if (smokeTest) {
    const win = appState.mainWindow!
    const timeout = setTimeout(() => app.exit(1), 45000)
    win.webContents.once('did-finish-load', () => {
      void win.webContents
        .executeJavaScript(
          `(async()=>{
        const version=await window.ide.getAppVersion()
        const credentials=await window.ide.getCredentialStatus()
        const catalog=await window.ide.modelsStatus()
        const invalid=await window.ide.streamChat({requestId:'smoke-invalid',model:'invalid',unexpected:true})
        return {version,credentials,invalid,catalogChecked:Array.isArray(catalog.models),rendererMounted:Boolean(document.getElementById('root')?.childElementCount),nodeIsolated:typeof window.require==='undefined'}
      })()`
        )
        .then(async (result) => {
          // Exercise the built worker, where accidental Electron imports cannot run.
          const tree = await workspaceRequest({
            type: 'tree',
            root: process.env.ERIS_SMOKE_ROOT!,
            maxDepth: 0
          })
          result.workerReady = Array.isArray(tree)
          const { runBadAnswerSmoke } = await import('../../checks/bad-answer-smoke')
          result.chatAcceptance = await runBadAnswerSmoke(process.env.ERIS_SMOKE_ROOT!)
          const checks = {
            worker: result.workerReady,
            chat: result.chatAcceptance.total === 4 && result.chatAcceptance.passed === 4,
            catalog: result.catalogChecked,
            renderer: result.rendererMounted,
            isolation: result.nodeIsolated,
            invalidRequestRejected: result.invalid === false,
            freshCredentials:
              result.credentials.policy === (electronVault.available() ? 'vault' : 'local') &&
              result.credentials.legacyPending === false &&
              result.credentials.plaintextRemaining === false
          }
          const failed = Object.entries(checks)
            .filter(([, passed]) => !passed)
            .map(([name]) => name)
          const ok = failed.length === 0
          writeFileSync(
            process.env.ERIS_SMOKE_OUTPUT!,
            JSON.stringify({
              ok,
              ...(!ok && { error: 'Failed smoke checks: ' + failed.join(', ') }),
              packaged: app.isPackaged,
              platform: process.platform,
              arch: process.arch,
              source: __ERIS_SOURCE_IDENTITY__,
              ...result
            }),
            { mode: 0o600 }
          )
          clearTimeout(timeout)
          app.exit(ok ? 0 : 1)
        })
        .catch((error) => {
          writeFileSync(
            process.env.ERIS_SMOKE_OUTPUT!,
            JSON.stringify({ ok: false, error: String(error) })
          )
          clearTimeout(timeout)
          app.exit(1)
        })
    })
    return // No updater, shell warmup or model warmup in the isolated smoke profile.
  }
  if (!offline()) startAutoUpdates(() => appState.mainWindow)

  // Warm login-shell PATH in the background (never block IPC — zsh -ilc can take seconds).
  setImmediate(() => {
    try {
      warmLoginShellPath()
    } catch {
      // ignore
    }
  })

  // Idle-warm default local GGUF after UI is up (first chat shouldn't cold-load).
  setTimeout(() => {
    void import('./services/local-runtime')
      .then(({ warmLocalInference }) => warmLocalInference(getResolvedSettings(null)))
      .catch(() => undefined)
  }, 2_500)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let isQuitting = false
function quitAfterWindowClose() {
  if (!isQuitting) app.quit()
}
app.on('before-quit', (event) => {
  if (isQuitting) return
  event.preventDefault()
  const win = appState.mainWindow
  if (win && !win.isDestroyed()) {
    // Let renderer beforeunload finish Save / Discard / Cancel before teardown.
    win.removeListener('closed', quitAfterWindowClose)
    win.once('closed', quitAfterWindowClose)
    win.close()
    return
  }
  isQuitting = true
  foregroundTasks.close()
  cancelEvalRun()
  stopLocalImageProcesses()
  void stopAllBackgroundJobs()
  void stopAllDevServers()
  setDiagnosticsPaused(false)
  stopWorkspaceWatcher()
  disposePtySession()
  void stopDebug().catch(() => undefined)
  void disposeLanguageServers().catch(() => undefined)
  void disposeMcpRuntime().catch(() => undefined)
  void Promise.all([disposeRuntime(), disposeWorkspaceWorkers()])
    .catch(() => undefined)
    .finally(async () => {
      await flushChatJobs()
      app.exit(0)
    })
})