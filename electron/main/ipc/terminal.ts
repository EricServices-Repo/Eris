import { ipcMain } from 'electron'
import { runWorkspaceCommand } from '../services/shell-run'
import {
  disposePtySession,
  listPtySessions,
  ensurePtySession,
  onPtyData,
  onPtyExit,
  resizePty,
  writePty
} from '../services/pty-session'
import { appState } from '../app-state'

export function registerTerminalIpc(): void {
  ipcMain.handle('terminal:run', async (e, command: string) => {
    if (!appState.currentWorkspace) throw new Error('No workspace open')
    const sender = e.sender
    return runWorkspaceCommand(appState.currentWorkspace, command, {
      environment: 'terminal',
      onChunk: (chunk, stream) => {
        if (!sender.isDestroyed()) {
          sender.send('terminal:data', { chunk, stream })
        }
      }
    })
  })

  onPtyData((data, name) => {
    if (appState.mainWindow && !appState.mainWindow.isDestroyed()) {
      appState.mainWindow.webContents.send('pty:data', { data, name })
    }
  })
  onPtyExit((info) => {
    if (appState.mainWindow && !appState.mainWindow.isDestroyed()) {
      appState.mainWindow.webContents.send('pty:exit', info)
    }
  })

  ipcMain.handle('pty:list', () => listPtySessions(appState.currentWorkspace ?? ''))
  ipcMain.handle(
    'pty:restart',
    (_event, root: string, size: { cols: number; rows: number; name: string }) => {
      if (!root || root !== appState.currentWorkspace)
        return { ok: false, error: 'Workspace changed' }
      disposePtySession(size.name ?? 'Shell 1')
      return ensurePtySession(root, size.cols, size.rows, size.name)
    }
  )
  ipcMain.handle(
    'pty:ensure',
    (_e, size?: { cols?: number; rows?: number; name?: string; root?: string }) => {
      if (!appState.currentWorkspace || (size?.root && size.root !== appState.currentWorkspace))
        return { ok: false, error: 'No matching workspace open' }
      return ensurePtySession(
        appState.currentWorkspace,
        size?.cols ?? 80,
        size?.rows ?? 24,
        size?.name
      )
    }
  )
  ipcMain.handle('pty:write', (_e, data: string, name: string) =>
    writePty(String(data ?? ''), name)
  )
  ipcMain.handle('pty:resize', (_e, size: { cols: number; rows: number; name?: string }) =>
    resizePty(Number(size?.cols) || 80, Number(size?.rows) || 24, size?.name)
  )
  ipcMain.handle('pty:kill', (_e, name?: string) => {
    disposePtySession(name ?? 'Shell 1')
    return { ok: true }
  })
}
