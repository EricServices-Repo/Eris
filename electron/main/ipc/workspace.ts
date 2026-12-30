import { attachRestoredProject } from '../services/profile-workspaces'
import { readDraft, saveDraft, clearDraft } from '../services/editor-drafts'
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
import { saveEditorText, languageFromPath, previewFileBytes } from '../services/files'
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
  workspaceAllowedCommands,
  revokeWorkspaceCommands,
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
      grants: workspaceAllowedCommands(ws),
      risky: riskyWorkspaceSettings(getWorkspaceSettings(ws))
    }
  })

  ipcMain.handle('workspace:revokeCommands', (event, root: string) => {
    if (
      root !== appState.currentWorkspace ||
      !root ||
      event.sender !== appState.mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Workspace changed')
    revokeWorkspaceCommands(root)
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
  ipcMain.handle('editor:previewBytes', async (event, path: string) => {
    const win = appState.mainWindow
    const root = appState.currentWorkspace
    if (
      !win ||
      !root ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      typeof path !== 'string'
    )
      return
    assertRendererPathAllowed(path, 'read')
    const preview = await previewFileBytes(path)
    if (root !== appState.currentWorkspace || win.isDestroyed()) return
    await dialog.showMessageBox(win, {
      message: 'Read-only preview · ' + preview.format + (preview.partial ? ' · excerpt' : ''),
      detail: preview.content.replaceAll('\0', '�'),
      buttons: ['Close']
    })
  })
  ipcMain.handle('fs:read', async (_e, path: string) => {
    assertRendererPathAllowed(path, 'read')
    const file = await workspaceRequest({ type: 'read', path })
    return { ...file, language: languageFromPath(path) }
  })
  ipcMain.handle('fs:write', async (_e, path: string, content: string, expected: string | null) => {
    assertRendererPathAllowed(path, 'write')
    const result = await saveEditorText(path, content, expected)
    if (result !== true) return result
    await clearDraft(path).catch(() => logWarn('Editor draft cleanup pending'))
    warmSavedCode(path)
    return true
  })
  ipcMain.handle('editor:recover', async (event, path: string) => {
    const win = appState.mainWindow
    const root = appState.currentWorkspace
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      !root
    )
      return null
    assertRendererPathAllowed(path, 'read')
    const draft = await readDraft(path)
    if (!draft || root !== appState.currentWorkspace) return null
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: 'Restore the encrypted draft?',
      detail: path + '\nThe draft stays on this device until saved or deleted.',
      buttons: ['Restore', 'Delete draft', 'Later'],
      defaultId: 0,
      cancelId: 2
    })
    if (response === 1) await clearDraft(path)
    return response === 0 && root === appState.currentWorkspace ? draft : null
  })
  ipcMain.handle(
    'editor:decision',
    async (
      event,
      kind: string,
      path: string,
      content: string,
      baseline: string,
      original?: string
    ) => {
      const win = appState.mainWindow
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        typeof path !== 'string'
      )
        return 2
      if (
        typeof content !== 'string' ||
        typeof baseline !== 'string' ||
        content.length > 8000000 ||
        baseline.length > 8000000
      )
        return 2
      assertRendererPathAllowed(path, 'read')
      const conflict = kind === 'changed' || kind === 'deleted'
      const result = await dialog.showMessageBox(win, {
        type: 'warning',
        defaultId: conflict ? 2 : 0,
        cancelId: 2,
        message: conflict ? 'File ' + kind + ' on disk' : 'Save changes before closing?',
        detail:
          path.slice(0, 4096) +
          (conflict ? '' : '\nEncrypted drafts stay on this computer until saved or deleted.'),
        buttons: conflict
          ? [
              kind === 'deleted' ? 'Recreate' : 'Overwrite',
              kind === 'deleted' ? 'Keep editing' : 'Reload disk version',
              'Cancel',
              ...(kind === 'changed' ? ['Compare'] : [])
            ]
          : ['Save', 'Discard', 'Cancel', 'Keep encrypted draft']
      })
      if (result.response === 3 && !conflict) {
        try {
          await saveDraft(path, content, baseline)
          return 1
        } catch (error) {
          dialog.showErrorBox('Could not keep recovery draft', String(error))
          return 2
        }
      }
      if (result.response === 3 && conflict) {
        let i = 0
        while (i < content.length && content[i] === baseline[i]) i++
        const sample = (value: string) => value.slice(Math.max(0, i - 120), i + 550)
        await dialog.showMessageBox(win, {
          message: 'First difference near line ' + content.slice(0, i).split('\n').length,
          detail:
            (typeof original === 'string' ? 'Opened version\n' + sample(original) + '\n\n' : '') +
            'Editor\n' +
            sample(content) +
            '\n\nDisk\n' +
            sample(baseline),
          buttons: ['Return to decision']
        })
      }
      if (!conflict && result.response === 1) await clearDraft(path)
      return result.response
    }
  )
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
