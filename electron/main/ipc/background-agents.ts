import { resolveInWorkspace } from '../services/workspace-fs'
import { workspaceRequest } from '../services/workspace-worker-client'
import { ipcMain } from 'electron'
import { appState } from '../app-state'
import { getSecret } from './shared'
import type { EnqueueBackgroundJobRequest } from '../../../src/shared/background-agents'
import { formatJobResultForChat } from '../../../src/shared/agent-orchestration'
import {
  backgroundJobDiff,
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
  ipcMain.handle('agents:readJobFile', async (event, id: string, path: string) => {
    const job = reviewedJob(event, id)
    if (!job.filesTouched.includes(path)) throw new Error('File outside this job')
    const file = await workspaceRequest({
      type: 'read',
      path: resolveInWorkspace(job.worktreePath, path)
    })
    return file.content
  })
  ipcMain.handle('agents:mergeJob', (event, id: string, review) => {
    reviewedJob(event, id)
    if (!review) throw new Error('Review the diff first')
    return mergeBackgroundJob(id, review)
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
