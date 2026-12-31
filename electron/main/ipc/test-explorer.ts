import { dialog, ipcMain } from 'electron'
import { z } from 'zod'
import { appState } from '../app-state'
import { runTestSelection, discoverTests } from '../services/test-explorer'
import { isWorkspaceTrusted } from '../services/workspace-trust'
import { workspaceRequest } from '../services/workspace-worker-client'
import { acquireProjectWrite } from '../services/agent/task-scheduler'
import { activeDiagnosticsScope } from '../services/model-transport'

export function registerTestExplorer() {
  function active(event: Electron.IpcMainInvokeEvent) {
    if (
      !appState.currentWorkspace ||
      event.sender !== appState.mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw Error('Open a workspace')
    return appState.currentWorkspace
  }
  ipcMain.handle('tests:discover', async (event) => {
    const root = active(event)
    const list = await workspaceRequest({ type: 'glob', root, pattern: '**/*', limit: 8000 })
    if (!list.ok) throw Error('Workspace scan incomplete')
    return discoverTests(root, list.paths)
  })
  const request = z
    .array(
      z
        .object({ file: z.string().min(1).max(4096), line: z.number().int().positive().optional() })
        .strict()
    )
    .max(250)
  let controller: AbortController | undefined
  ipcMain.handle('tests:stop', (event) => {
    active(event)
    controller?.abort()
  })
  ipcMain.handle('tests:run', async (event, raw) => {
    const root = active(event),
      targets = request.parse(raw)
    if (!isWorkspaceTrusted(root) || activeDiagnosticsScope())
      throw Error('Tests require a trusted workspace outside diagnostics')
    const answer = await dialog.showMessageBox({
      message: 'Run local Vitest tests?',
      detail:
        root +
        '\n' +
        (targets.map((t) => t.file + (t.line ? ':' + t.line : '')).join('\n') ||
          'All project tests') +
        '\nTest code can modify files and use the network.',
      buttons: ['Cancel', 'Run'],
      cancelId: 0,
      defaultId: 0
    })
    if (answer.response !== 1 || controller) throw Error('Test run cancelled or already active')
    const task = new AbortController()
    controller = task
    try {
      const release = await acquireProjectWrite(root)
      try {
        if (active(event) !== root || !isWorkspaceTrusted(root)) throw Error('Workspace changed')
        return await runTestSelection(root, targets, task.signal)
      } finally {
        release()
      }
    } finally {
      controller = undefined
    }
  })
}
