import { ipcMain, shell } from 'electron'
import { appState } from '../app-state'
import {
  devServerLogs,
  getDevServer,
  listDevServers,
  onDevServerEvent,
  removeDevServer,
  stopDevServer
} from '../services/dev-servers'
import { isLoopbackHttpUrl } from '../../../src/shared/dev-servers'

export function registerDevServersIpc(): void {
  onDevServerEvent((event) => {
    const win = appState.mainWindow
    if (!win || win.isDestroyed()) return
    win.webContents.send('devServers:event', event)
  })
  ipcMain.handle('devServers:list', () => listDevServers(appState.currentWorkspace))
  ipcMain.handle('devServers:stop', (_e, id: string) => stopDevServer(String(id)))
  ipcMain.handle('devServers:remove', (_e, id: string) => removeDevServer(String(id)))
  ipcMain.handle('devServers:logs', (_e, id: string) => devServerLogs(String(id), 20_000))
  ipcMain.handle('devServers:open', async (_e, id: string) => {
    const server = getDevServer(String(id))
    if (!server?.url || server.status !== 'ready')
      return { ok: false, error: 'Server is not running' }
    if (!isLoopbackHttpUrl(server.url))
      return { ok: false, error: 'Only 127.0.0.1 URLs can be opened' }
    await shell.openExternal(server.url)
    return { ok: true }
  })
}
