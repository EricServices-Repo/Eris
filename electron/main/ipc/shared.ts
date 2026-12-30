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
  if (file && changed.size < 5000) changed.add(relative(root, file))
  warming?.abort()
  clearTimeout(warmTimer)
  const controller = warming = new AbortController()
  warmTimer = setTimeout(() => {
    void (async () => {
      if (!permitted() || controller.signal.aborted || appState.chatStreamActive) return
      const files = [...changed]
      changed.clear()
      const paths = files.length ? files : (await ensureCodeIndexAsync(root))?.files
      if (paths?.length) await warmCodeChunks(root, paths, codeScorer(root, true), controller.signal,
        () => !appState.chatStreamActive && permitted())
    })().catch(() => undefined)
  }, file ? 1200 : 3000)
  warmTimer.unref?.()
}

export const refreshIntelligence = () => {
  clearTimeout(warmTimer)
  warming?.abort()
  changed.clear()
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
