import type { BrowserWindow } from 'electron'

let currentWorkspace: string | null = null
let workspaceEpoch = 0
export const appState = {
  mainWindow: null as BrowserWindow | null,
  get currentWorkspace() {
    return currentWorkspace
  },
  set currentWorkspace(value: string | null) {
    if (value !== currentWorkspace) {
      currentWorkspace = value
      workspaceEpoch++
    }
  },
  get workspaceEpoch() {
    return workspaceEpoch
  },
  /** All live requests, including stopped work still unwinding. */
  chatStreamActive: false
}
