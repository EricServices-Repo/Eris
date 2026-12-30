import { ipcMain } from 'electron'
import {
  gitBranches,
  gitCheckout,
  commitGitPreview,
  gitCommitReviewed,
  type ReviewedCommitRequest,
  gitDiff,
  gitStage,
  gitUnstage,
  gitHunks,
  stageHunk,
  gitStash,
  gitStatus,
  runGit
} from '../services/git-service'
import { acquireProjectWrite } from '../services/agent/task-scheduler'
import { appState } from '../app-state'

export function registerGitIpc(): void {
  ipcMain.handle('git:commitReviewed', async (_event, input: ReviewedCommitRequest) => {
    const root = appState.currentWorkspace
    if (!root || input?.root !== root) throw new Error('Workspace changed; review again')
    const release = await acquireProjectWrite(root)
    try {
      return await gitCommitReviewed(root, input, () => appState.currentWorkspace === root)
    } finally {
      release()
    }
  })
  ipcMain.handle('git:head', async () => {
    if (!appState.currentWorkspace) throw new Error('No workspace open')
    const result = await runGit(appState.currentWorkspace, ['rev-parse', 'HEAD'])
    if (result.code) throw new Error(result.stderr || 'Cannot resolve HEAD')
    return result.stdout.trim()
  })
  ipcMain.handle('git:status', async () => {
    if (!appState.currentWorkspace) {
      return {
        ok: false,
        error: 'No workspace open',
        branch: null,
        ahead: 0,
        behind: 0,
        entries: []
      }
    }
    return gitStatus(appState.currentWorkspace)
  })

  ipcMain.handle('git:diff', async (_e, path?: string) => {
    if (!appState.currentWorkspace) return { ok: false, diff: '', error: 'No workspace open' }
    return gitDiff(appState.currentWorkspace, path)
  })

  ipcMain.handle('git:hunks', async (_e, path: string, staged: boolean) => {
    if (!appState.currentWorkspace) return []
    return (await gitHunks(appState.currentWorkspace, path, staged)).map(({ id, text }) => ({
      id,
      text
    }))
  })
  ipcMain.handle('git:stageHunk', (_e, path: string, staged: boolean, id: string) => {
    if (!appState.currentWorkspace) return { ok: false, error: 'No workspace' }
    return stageHunk(appState.currentWorkspace, path, staged, id)
  })
  ipcMain.handle('git:unstage', async (_e, paths: string[]) => {
    if (!appState.currentWorkspace) return { ok: false, error: 'No workspace open' }
    return gitUnstage(appState.currentWorkspace, paths)
  })
  ipcMain.handle('git:stage', async (_e, paths: string[]) => {
    if (!appState.currentWorkspace) return { ok: false, error: 'No workspace open' }
    return gitStage(appState.currentWorkspace, paths)
  })

  ipcMain.handle(
    'git:commit',
    async (_e, message: string, mode: 'all' | 'staged', token: string) => {
      const root = appState.currentWorkspace
      if (!root) return { ok: false, error: 'No workspace open' }
      // The privileged mutation adapter already holds the workspace write lock.
      return commitGitPreview(root, message, mode, token, () => root === appState.currentWorkspace)
    }
  )

  ipcMain.handle('git:branches', async () => {
    if (!appState.currentWorkspace) {
      return { ok: false, current: null, branches: [], error: 'No workspace open' }
    }
    return gitBranches(appState.currentWorkspace)
  })

  ipcMain.handle('git:checkout', async (_e, payload: { branch: string; create?: boolean }) => {
    if (!appState.currentWorkspace) return { ok: false, error: 'No workspace open' }
    return gitCheckout(appState.currentWorkspace, payload.branch, Boolean(payload.create))
  })

  ipcMain.handle(
    'git:stash',
    async (_e, payload?: { action?: 'push' | 'pop' | 'list'; message?: string }) => {
      if (!appState.currentWorkspace) return { ok: false, error: 'No workspace open' }
      return gitStash(appState.currentWorkspace, payload?.action || 'push', payload?.message)
    }
  )
}
