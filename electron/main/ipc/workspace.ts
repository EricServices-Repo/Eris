import { attachRestoredProject } from '../services/profile-workspaces'
import { ipcMain, dialog } from 'electron'
import { existsSync } from 'fs'
import {
  openWorkspaceDialog,
  rememberWorkspace,
  initializeWorkspaceFolder,
  getWorkspaceMeta,
  setWorkspaceMeta,
  listWorkspaces,
  createWorkspaceDialog,
  linkWorkspaceDialog,
  getWorkspaceById,
  renameWorkspace,
  removeWorkspace
} from '../services/workspace'
import { writeTextFile, languageFromPath } from '../services/files'
import { workspaceRequest } from '../services/workspace-worker-client'
import { invalidateWorkspaceRulesCache } from '../services/chats'
import { setWorkspaceFsChangeHandler, stopWorkspaceWatcher } from '../services/workspace-watcher'
import { notifyWorkspaceFilesChanged } from '../services/code-index'
import { invalidateWorkspaceSearchCache } from '../services/workspace-search'
import { invalidateDiagnosticsCache } from '../services/diagnostics'
import { logInfo, logWarn } from '../services/logger'
import {
  invalidateWorkspaceTreeCache,
  isPathInside,
  realpathAllowMissing
} from '../services/workspace-fs'
import { userDataRoot } from '../services/paths'
import type { WorkspaceMeta } from '../../../src/shared/settings-schema'
import { appState } from '../app-state'
import { refreshIntelligence, warmSavedCode } from './shared'
import { getWorkspaceSettings, invalidateResolvedSettingsCache } from '../services/settings'
import {
  isWorkspaceTrusted,
  riskyWorkspaceSettings,
  setWorkspaceTrusted
} from '../services/workspace-trust'

/** Files the user chose in the import dialog (readable even outside the workspace). */
const pickedFiles = new Set<string>()

/** Renderer file access is limited to the open workspace and Eris's own data folder. */
function assertRendererPathAllowed(path: string, mode: 'read' | 'write'): void {
  if (typeof path !== 'string' || !path) throw new Error('Invalid path')
  const canonical = realpathAllowMissing(path)
  const privateRoot = realpathAllowMissing(userDataRoot())
  if (
    isPathInside(privateRoot, canonical) &&
    /(?:^|[\\/])(?:credentials\.json|secrets\.(?:json|bin))(?:\.|$)/.test(canonical)
  )
    throw new Error('Credential files are private to the main process')
  const ws = appState.currentWorkspace
  if (ws && isPathInside(realpathAllowMissing(ws), canonical)) return
  if (isPathInside(privateRoot, canonical)) return
  if (mode === 'read' && pickedFiles.has(realpathAllowMissing(path))) return
  logWarn('Blocked renderer file access', { path, mode })
  throw new Error(`Access outside the workspace is not allowed: ${path}`)
}

export function registerWorkspaceIpc(): void {
  setWorkspaceFsChangeHandler(({ workspacePath, path, paths }) => {
    invalidateDiagnosticsCache()
    invalidateWorkspaceTreeCache(workspacePath)
    invalidateWorkspaceSearchCache(workspacePath)
    invalidateWorkspaceRulesCache(workspacePath)
    const changed = paths?.length ? paths : path ? [path] : undefined
    notifyWorkspaceFilesChanged(workspacePath, changed)
    if (appState.mainWindow && !appState.mainWindow.isDestroyed()) {
      appState.mainWindow.webContents.send('workspace:fs-changed', {
        workspacePath,
        path: path || changed?.[0] || '',
        paths: changed
      })
    }
  })

  ipcMain.handle('workspace:list', () => listWorkspaces())

  ipcMain.handle('workspace:create', async (_e, name: string) => {
    if (!appState.mainWindow) return null
    const record = await createWorkspaceDialog(appState.mainWindow, name)
    if (record) {
      setWorkspaceTrusted(record.path, true)
      appState.currentWorkspace = record.path
      refreshIntelligence()
    }
    return record
  })

  ipcMain.handle('workspace:link', async (_e, name?: string) => {
    if (!appState.mainWindow) return null
    const record = await linkWorkspaceDialog(appState.mainWindow, name)
    if (record) {
      appState.currentWorkspace = record.path
      refreshIntelligence()
    }
    return record
  })

  ipcMain.handle('workspace:open', async () => {
    if (!appState.mainWindow) return null
    const path = await openWorkspaceDialog(appState.mainWindow)
    if (path) {
      appState.currentWorkspace = path
      refreshIntelligence()
    }
    return path
  })

  ipcMain.handle('workspace:openPath', (_e, path: string) => {
    if (!existsSync(path)) return null
    appState.currentWorkspace = path
    rememberWorkspace(path)
    refreshIntelligence()
    return path
  })

  ipcMain.handle('workspace:openById', async (_e, id: string) => {
    const record = getWorkspaceById(id)
    if (!record) return null
    if (record.cloudRestored || !existsSync(record.path)) {
      if (!appState.mainWindow) return null
      const choice = await dialog.showOpenDialog(appState.mainWindow, {
        title: `Connect folder for ${record.name}`,
        message: `This project and its chats were restored from your EricServic.es profile. Choose its local checkout or an empty folder. Project files are not uploaded.${record.repositoryUrl ? '\nRepository: ' + record.repositoryUrl : ''}`,
        properties: ['openDirectory', 'createDirectory']
      })
      if (choice.canceled || !choice.filePaths[0]) return null
      initializeWorkspaceFolder(choice.filePaths[0])
      await attachRestoredProject(record, choice.filePaths[0])
      record.path = choice.filePaths[0]
    }
    if (!existsSync(record.path)) return null
    appState.currentWorkspace = record.path
    const remembered = rememberWorkspace(record.path, { id: record.id, name: record.name })
    logInfo('Workspace opened', { id, path: record.path, name: record.name })
    refreshIntelligence()
    return remembered
  })

  ipcMain.handle('workspace:rename', (_e, id: string, name: string) => renameWorkspace(id, name))

  ipcMain.handle('workspace:remove', (_e, id: string) => {
    const record = getWorkspaceById(id)
    const state = removeWorkspace(id)
    if (record && appState.currentWorkspace === record.path) {
      appState.currentWorkspace = null
      stopWorkspaceWatcher()
    }
    return state
  })

  ipcMain.handle('workspace:getCurrent', () => appState.currentWorkspace)

  ipcMain.handle('workspace:setCurrent', (_e, path: string | null) => {
    appState.currentWorkspace = path
    if (path) rememberWorkspace(path)
    refreshIntelligence()
    return appState.currentWorkspace
  })

  ipcMain.handle('workspace:trustStatus', () => {
    const ws = appState.currentWorkspace
    if (!ws) return { workspacePath: null, trusted: false, risky: [] as string[] }
    return {
      workspacePath: ws,
      trusted: isWorkspaceTrusted(ws),
      risky: riskyWorkspaceSettings(getWorkspaceSettings(ws))
    }
  })

  ipcMain.handle('workspace:setTrust', (_e, trusted: boolean) => {
    const ws = appState.currentWorkspace
    if (!ws) return false
    setWorkspaceTrusted(ws, Boolean(trusted))
    invalidateResolvedSettingsCache()
    logInfo('Workspace trust changed', { path: ws, trusted: Boolean(trusted) })
    refreshIntelligence()
    return true
  })

  ipcMain.handle('workspace:getMeta', (_e, path: string) => getWorkspaceMeta(path))
  ipcMain.handle('workspace:setMeta', (_e, path: string, meta: WorkspaceMeta) =>
    setWorkspaceMeta(path, meta)
  )

  ipcMain.handle('fs:listTree', (_e, root: string, maxDepth = 0) => {
    assertRendererPathAllowed(root, 'read')
    return workspaceRequest({
      type: 'tree',
      root,
      maxDepth: Number.isFinite(maxDepth) ? Math.max(0, Math.min(8, Math.floor(maxDepth))) : 0
    })
  })
  ipcMain.handle('fs:read', async (_e, path: string) => {
    assertRendererPathAllowed(path, 'read')
    const file = await workspaceRequest({ type: 'read', path })
    return { ...file, language: languageFromPath(path) }
  })
  ipcMain.handle('fs:write', (_e, path: string, content: string) => {
    assertRendererPathAllowed(path, 'write')
    writeTextFile(path, content)
    warmSavedCode(path)
    return true
  })
  ipcMain.handle('fs:pickFiles', async () => {
    if (!appState.mainWindow) return [] as string[]
    const result = await dialog.showOpenDialog(appState.mainWindow, {
      title: 'Import files for agent',
      properties: ['openFile', 'multiSelections'],
      defaultPath: appState.currentWorkspace ?? undefined
    })
    if (result.canceled) return [] as string[]
    for (const p of result.filePaths) pickedFiles.add(realpathAllowMissing(p))
    return result.filePaths
  })
}
