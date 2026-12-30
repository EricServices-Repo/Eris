import { relative } from 'node:path'
import { codeScorer } from '../services/cpu-search'
import { warmCodeChunks } from '../services/semantic-code'
import { stopDebug } from '../services/debug-service'
import { getResolvedSettings } from '../services/settings'
import { startWorkspaceWatcher, stopWorkspaceWatcher } from '../services/workspace-watcher'
import { disposeMcpRuntime, syncMcpRuntime } from '../services/mcp-runtime'
import { ensureCodeIndexAsync } from '../services/code-index'
import { disposePtySession } from '../services/pty-session'
import { disposeLanguageServers, configureLanguageServers } from '../services/language-servers'
import { appState } from '../app-state'

export { getSecret, storeSecret } from '../services/credentials'

let warming: AbortController | undefined
let warmTimer: ReturnType<typeof setTimeout> | undefined
const changed = new Set<string>()
let fullScan = false
export function warmSavedCode(file?: string) {
  const root = appState.currentWorkspace
  if (!root) return
  const permitted = () => {
    if (appState.currentWorkspace !== root) return false
    try {
      const policy = getResolvedSettings(root).intelligence
      return policy.cpuSemanticSearch && policy.cacheCodeVectors
    } catch { return false } // Optional indexing must never fail a completed save.
  }
  if (!permitted()) return
  if (file) changed.add(relative(root, file))
  else fullScan = true
  if (warming && !warming.signal.aborted) return
  const controller = (warming = new AbortController())
  let retries = 0
  const schedule = (delay: number) => {
    warmTimer = setTimeout(() => void work(), delay)
    warmTimer.unref?.()
  }
  const work = async () => {
    const allowed = () => !controller.signal.aborted && permitted()
    if (!allowed()) {
      if (warming === controller) warming = undefined
      return
    }
    if (appState.chatStreamActive) {
      schedule(2000)
      return
    }
    let batch: string[] = []
    try {
      if (fullScan) {
        const index = await ensureCodeIndexAsync(root)
        if (!allowed()) return
        if (!index) throw new Error('Index pending')
        for (const path of index.files) changed.add(path)
        fullScan = false
      }
      batch = [...changed].slice(0, 16)
      for (const path of batch) changed.delete(path)
      if (
        batch.length &&
        !(await warmCodeChunks(
          root,
          batch,
          codeScorer(root, true),
          controller.signal,
          () => !appState.chatStreamActive && allowed()
        ))
      )
        throw new Error('Scorer busy')
      retries = 0
    } catch {
      if (!allowed()) return
      for (const path of batch) changed.add(path)
      retries++
    } finally {
      if (warming === controller) {
        if (allowed() && (changed.size || fullScan))
          schedule(retries ? Math.min(60000, 1000 * 2 ** retries) : 100)
        else warming = undefined
      }
    }
  }
  schedule(file ? 1200 : 3000)
}

export const refreshIntelligence = () => {
  clearTimeout(warmTimer)
  warming?.abort()
  changed.clear()
  fullScan = false
  disposePtySession()
  void stopDebug().catch(() => undefined)
  void disposeLanguageServers()
  if (!appState.currentWorkspace) {
    stopWorkspaceWatcher()
    void disposeMcpRuntime()
    return
  }
  startWorkspaceWatcher(appState.currentWorkspace)
  warmSavedCode()
  const settings = getResolvedSettings(appState.currentWorkspace)
  configureLanguageServers(settings, appState.currentWorkspace)
  void syncMcpRuntime(settings, appState.currentWorkspace).catch(() => undefined)
  // Index off the interactive path — open workspace should not wait on it.
  setImmediate(() => {
    try {
      if (appState.currentWorkspace)
        void ensureCodeIndexAsync(appState.currentWorkspace).catch(() => undefined)
    } catch {
      // optional
    }
  })
}

export const completeControllers = new Map<string, AbortController>()
export const abortAllCompletes = () => {
  for (const [id, ac] of completeControllers) {
    ac.abort()
    completeControllers.delete(id)
  }
}
