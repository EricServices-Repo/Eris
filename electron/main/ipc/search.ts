import { ipcMain } from 'electron'
import {
  buildCodeIndexAsync,
  findReferences,
  findSymbols,
  formatIndexSummary,
  loadCodeIndex,
  relatedFiles
} from '../services/code-index'
import { workspaceRequest } from '../services/workspace-worker-client'
import { inspectWorkspace } from '../services/workspace-intelligence'
import { appState } from '../app-state'
import { listRules } from '../services/rules'
import { listSkills } from '../services/skills'

export function registerSearchIpc(): void {
  const running = new Map<string, Int32Array>()
  async function scan<T>(
    sender: number,
    id: string | undefined,
    execute: (stop?: Int32Array) => Promise<T>
  ) {
    if (!id) return execute()
    if (typeof id !== 'string' || id.length > 64) throw Error('Invalid search ID')
    const key = sender + ':' + id
    if (running.has(key)) throw Error('Search ID already active')
    const stop = new Int32Array(new SharedArrayBuffer(4))
    running.set(key, stop)
    try {
      return await execute(stop)
    } finally {
      Atomics.store(stop, 0, 1)
      running.delete(key)
    }
  }
  ipcMain.handle('search:cancel', (event, id: string) => {
    const stop = running.get(event.sender.id + ':' + id)
    if (stop) Atomics.store(stop, 0, 1)
  })
  const scanOptions = (id?: string, limit?: number) => ({
    stream: Boolean(id),
    limit: id && Number.isInteger(limit) ? Math.min(4000, Math.max(400, limit!)) : undefined
  })
  const forward = (event: Electron.IpcMainInvokeEvent, id?: string) => {
    const root = appState.currentWorkspace
    return (batch: import('../services/workspace-worker-protocol').SearchProgress) => {
      if (id && !event.sender.isDestroyed() && appState.currentWorkspace === root)
        event.sender.send('search:progress', { id, ...batch })
    }
  }
  ipcMain.handle(
    'search:grep',
    async (_e, pattern: string, glob?: string, id?: string, limit?: number) => {
      if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', hits: [] }
      return scan(_e.sender.id, id, (stop) =>
        workspaceRequest(
          {
            type: 'grep',
            root: appState.currentWorkspace!,
            pattern,
            glob,
            stop,
            ...scanOptions(id, limit)
          },
          forward(_e, id)
        )
      )
    }
  )

  ipcMain.handle('search:glob', (_e, pattern: string, id?: string, limit?: number) => {
    if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', paths: [] }
    return scan(_e.sender.id, id, (stop) =>
      workspaceRequest(
        {
          type: 'glob',
          root: appState.currentWorkspace!,
          pattern,
          stop,
          ...scanOptions(id, limit)
        },
        forward(_e, id)
      )
    )
  })

  ipcMain.handle('search:symbols', (_e, query: string) => {
    if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', hits: [] }
    return findSymbols(appState.currentWorkspace, query)
  })
  ipcMain.handle('search:references', (_e, name: string) => {
    if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', hits: [] }
    return findReferences(appState.currentWorkspace, name)
  })
  ipcMain.handle('search:related', (_e, path: string) => {
    if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', paths: [] }
    return relatedFiles(appState.currentWorkspace, path)
  })

  ipcMain.handle('search:retrieve', async (_e, query: string) => {
    if (!appState.currentWorkspace) return { ok: false, detail: 'No workspace', paths: [] }
    return inspectWorkspace(appState.currentWorkspace, query)
  })

  ipcMain.handle('index:rebuild', async () => {
    if (!appState.currentWorkspace) return { ok: false, files: 0, symbols: 0 }
    const record = await buildCodeIndexAsync(appState.currentWorkspace)
    return { ok: true, files: record.files.length, symbols: record.symbols.length }
  })

  ipcMain.handle('index:stats', async () => {
    const workspace = appState.currentWorkspace
    if (!workspace) {
      return {
        ok: false,
        files: 0,
        symbols: 0,
        refs: 0,
        summary: '',
        topSymbols: [] as Array<{ name: string; kind: string; path: string; line: number }>,
        rules: 0,
        skills: 0
      }
    }
    let record = loadCodeIndex(workspace)
    if (!record) {
      record = await buildCodeIndexAsync(workspace)
    }
    const symbols = [...record.symbols]
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 80)
      .map((s) => ({ name: s.name, kind: s.kind, path: s.path, line: s.line }))
    return {
      ok: true,
      files: record.files.length,
      symbols: record.symbols.length,
      refs: record.refs?.length ?? 0,
      summary: formatIndexSummary(workspace),
      topSymbols: symbols,
      rules: listRules(workspace).length,
      skills: listSkills(workspace).length
    }
  })
}
