import type { ReviewPlan, ReviewSelection } from '../../../src/shared/review-regions'
import { acquireProjectWrite } from '../services/agent/task-scheduler'
import { replacementPlan, worktreePlan, applyPlan } from '../services/review-plan'
import { resolveInWorkspace } from '../services/workspace-fs'
import { workspaceRequest } from '../services/workspace-worker-client'
import { isWorkspaceTrusted } from '../services/workspace-trust'
import { dialog, ipcMain } from 'electron'
import { appState } from '../app-state'
import { getSecret } from './shared'
import type { EnqueueBackgroundJobRequest } from '../../../src/shared/background-agents'
import { formatJobResultForChat } from '../../../src/shared/agent-orchestration'
import {
  backgroundJobDiff,
  integrationBlock,
  getBackgroundJob,
  bringJobIntoChat,
  configureBackgroundAgents,
  discardBackgroundJob,
  planAndEnqueueBackgroundJob,
  listBackgroundJobs,
  mergeBackgroundJob,
  onBackgroundJobEvent,
  resumeBackgroundJob,
  stopBackgroundJob
} from '../services/background-agents'
import { getCloudJob } from '../services/cloud-agents-client'
import { appendMessage, createChat, getChat } from '../services/chats'

export function registerBackgroundAgentsIpc(): void {
  onBackgroundJobEvent((event) => {
    const win = appState.mainWindow
    if (!win || win.isDestroyed()) return
    win.webContents.send('agents:job', event)
  })

  ipcMain.handle('agents:jobs', () => listBackgroundJobs(appState.currentWorkspace))
  ipcMain.handle('agents:enqueue', (event, payload: EnqueueBackgroundJobRequest) => {
    if (!appState.currentWorkspace) throw new Error('Open a workspace first')
    configureBackgroundAgents({ sender: event.sender, getSecret })
    return planAndEnqueueBackgroundJob(appState.currentWorkspace, payload)
  })
  ipcMain.handle('agents:resumeJob', (event, id: string) => {
    if (!appState.currentWorkspace) throw new Error('Open a workspace first')
    configureBackgroundAgents({ sender: event.sender, getSecret })
    return resumeBackgroundJob(appState.currentWorkspace, String(id))
  })
  ipcMain.handle('agents:stopJob', (_e, id: string) => stopBackgroundJob(String(id)))
  ipcMain.handle('agents:discardJob', (event, id: string) =>
    discardBackgroundJob(reviewedJob(event, id).id)
  )
  function reviewedJob(event: Electron.IpcMainInvokeEvent, id: string) {
    const job = getBackgroundJob(id)
    if (
      !job ||
      !job.worktreePath ||
      job.workspacePath !== appState.currentWorkspace ||
      event.sender !== appState.mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Job is unavailable in this workspace')
    return job
  }
  let preview: { root: string; plan: ReviewPlan; expires: number } | undefined
  function reviewRoot(event: Electron.IpcMainInvokeEvent) {
    const root = appState.currentWorkspace
    if (
      !root ||
      event.sender !== appState.mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw Error('Open the workspace before reviewing changes')
    return root
  }
  function remember(root: string, plan: ReviewPlan) {
    if (root !== appState.currentWorkspace) throw Error('Workspace changed')
    preview = { root, plan, expires: Date.now() + 600000 }
    return plan
  }
  ipcMain.handle('review:replace', async (event, find, replacement, include, exclude) => {
    const root = reviewRoot(event)
    if (
      ![find, replacement, include, exclude].every((v) => typeof v === 'string' && v.length <= 4096)
    )
      throw Error('Invalid replacement request')
    const scan = await workspaceRequest({ type: 'glob', root, pattern: '**/*', limit: 8000 })
    if (!scan.ok)
      throw Error('File scan incomplete. Replacement requires a complete text file list.')
    return remember(
      root,
      await replacementPlan(root, scan.paths, find, replacement, include, exclude)
    )
  })
  ipcMain.handle('review:job', async (event, id: string) => {
    const root = reviewRoot(event)
    const job = reviewedJob(event, id)
    const blocked = integrationBlock(job)
    if (blocked || !job.branch || !job.worktreePath || job.worktreePath === root)
      throw Error(blocked || 'Select an isolated job')
    return remember(root, await worktreePlan(root, job.branch, job.worktreePath))
  })
  ipcMain.handle('review:apply', async (event, token: string, selected: ReviewSelection[]) => {
    const root = reviewRoot(event),
      session = preview
    if (
      !session ||
      root !== session.root ||
      session.expires < Date.now() ||
      session.plan.token !== token
    )
      throw Error('Preview expired. Review the changes again.')
    preview = undefined
    const release = await acquireProjectWrite(root)
    try {
      if (reviewRoot(event) !== root) throw Error('Workspace changed')
      return applyPlan(root, session.plan, selected)
    } finally {
      release()
    }
  })
  ipcMain.handle('agents:readJobFile', async (event, id: string, path: string) => {
    const job = reviewedJob(event, id)
    if (!job.filesTouched.includes(path)) throw new Error('File outside this job')
    const file = await workspaceRequest({
      type: 'read',
      path: resolveInWorkspace(job.worktreePath, path)
    })
    return file.content
  })
  ipcMain.handle('agents:mergeJob', (event, id: string, review, verify?: boolean) => {
    const job = reviewedJob(event, id)
    if (!review) throw new Error('Review the diff first')
    return mergeBackgroundJob(
      id,
      review,
      verify === true
        ? async (command) => {
            if (
              !isWorkspaceTrusted(job.workspacePath) ||
              appState.currentWorkspace !== job.workspacePath
            )
              return false
            const answer = await dialog.showMessageBox({
              message: 'Run checks on the merged commit?',
              detail: job.workspacePath + '\n' + command,
              buttons: ['Skip', 'Run'],
              cancelId: 0,
              defaultId: 0
            })
            return (
              answer.response === 1 &&
              appState.currentWorkspace === job.workspacePath &&
              isWorkspaceTrusted(job.workspacePath)
            )
          }
        : undefined
    )
  })
  ipcMain.handle('agents:jobDiff', (event, id: string) =>
    backgroundJobDiff(reviewedJob(event, id).id)
  )
  ipcMain.handle('agents:bringToChat', async (_e, id: string, threadId?: string | null) => {
    const raw = String(id)
    if (raw.startsWith('cloud:')) {
      const job = await getCloudJob(raw.replace(/^cloud:/, ''))
      if (!job) return { ok: false, threadId: '', content: '', error: 'Cloud job not found' }
      const content = formatJobResultForChat({
        goal: job.goal,
        agentName: job.agentName,
        status: job.status,
        answer: job.answer,
        filesTouched: job.filesTouched,
        routeReason: 'Cloud · agents.ericservic.es:443 (https)'
      })
      try {
        let thread = threadId ? await getChat(appState.currentWorkspace, threadId) : null
        if (!thread) {
          thread = await createChat(appState.currentWorkspace, job.model || 'auto')
        }
        const saved = await appendMessage(
          appState.currentWorkspace,
          thread.id,
          'assistant',
          content
        )
        return { ok: true, threadId: saved.id, content }
      } catch (err) {
        return {
          ok: false,
          threadId: '',
          content,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    return bringJobIntoChat(appState.currentWorkspace, raw, threadId ?? null)
  })
}