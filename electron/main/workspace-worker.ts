import { workspaceGlob, workspaceGrep } from './services/workspace-scan'
import { ProcessRecallStore } from './services/process-recall'
import { captureContextEvidence, validateContextEvidence } from './services/context-evidence-worker'
import { parentPort } from 'worker_threads'
import { readFileSync } from 'fs'
import { listTree, readTextFile } from './services/files'
import { scanWorkspaceIndex, patchWorkspaceIndex } from './services/workspace-index-job'
import {
  chatDatabase,
  closeChatDatabases,
  closeChatDatabase,
  chatStorageUsage
} from './services/chat-database'
import type { WorkspaceRequest } from './services/workspace-worker-protocol'

const recall = new ProcessRecallStore()
export async function handleWorkspaceRequest(
  request: WorkspaceRequest,
  progress?: (row: string | import('./services/workspace-scan').SearchHit) => void
): Promise<unknown> {
  switch (request.type) {
    case 'grep':
      return workspaceGrep(request.root, request.pattern, {
        progress,
        glob: request.glob,
        stop: request.stop,
        maxResults: request.limit ?? (request.stop ? 400 : undefined)
      })
    case 'glob':
      return workspaceGlob(
        request.root,
        request.pattern,
        request.limit ?? (request.stop ? 400 : undefined),
        request.stop,
        progress
      )
    case 'tree':
      return listTree(request.root, 0, request.maxDepth)
    case 'read':
      return readTextFile(request.path)
    case 'context-evidence-capture':
      return captureContextEvidence(request.root, request.paths)
    case 'context-evidence-validate':
      return validateContextEvidence(request.root, request.snapshots)
    case 'index':
      return scanWorkspaceIndex(request.root, request.indexPath)
    case 'patch-index':
      return patchWorkspaceIndex(request.root, request.indexPath, request.paths)
    case 'load-index': {
      try {
        return JSON.parse(readFileSync(request.indexPath, 'utf8'))
      } catch {
        return null
      }
    }
    case 'context-rank':
      return recall.rank(chatDatabase(request.dir), request)
    case 'context-release':
      recall.clear(request.key)
      return true
    case 'context-replay':
      return chatDatabase(request.dir).replayContextChanges(request.limit)
    case 'context-changes':
      return chatDatabase(request.dir).contextChanges(request.after, request.limit)
    case 'context-reference-sources':
      return chatDatabase(request.dir).referenceSources(request.id, request.sources)
    case 'context-header': {
      const db = chatDatabase(request.dir)
      db.replayContextChanges()
      return db.contextHeader(request.id)
    }
    case 'context-archive-search':
      return chatDatabase(request.dir).archiveSearch(request.id, request.query, request.projectRoot)
    case 'context-thread-summary':
      return chatDatabase(request.dir).threadSummary(request.id, request.projectRoot)
    case 'context-journal-clear':
      return chatDatabase(request.dir).journalClear()
    case 'context-journal-write':
      return chatDatabase(request.dir).journalWrite(request.id, request.entry, request.maxBytes)
    case 'context-journal-search':
      return chatDatabase(request.dir).journalSearch(
        request.id,
        request.query,
        request.limit,
        request.projectRoot
      )
    case 'context-journal-read':
      return chatDatabase(request.dir).journalRead(request.id, request.ref, request.projectRoot)
    case 'context-page':
      return chatDatabase(request.dir).contextPage(
        request.id,
        request.before,
        undefined,
        request.beforeContentOffset
      )
    case 'context-controls':
      return chatDatabase(request.dir).contextControls(
        request.id,
        request.write,
        request.expectedSource
      )
    case 'chat-storage-usage':
      return chatStorageUsage(request.dir)
    case 'chat-close':
      return closeChatDatabase(request.dir)
    case 'chat-outside-message':
      return chatDatabase(request.dir).savedMessage(
        request.thread,
        request.message,
        request.ordinal
      )
    case 'chat-search':
      return chatDatabase(request.dir).searchMessages(request.query, request.excluded)
    case 'chat-list':
      return chatDatabase(request.dir).list()
    case 'chat-get':
      return chatDatabase(request.dir).get(request.id, request.page)
    case 'chat-save':
      return chatDatabase(request.dir).save(request.thread)
    case 'chat-delete':
      return chatDatabase(request.dir).remove(request.id)
    case 'chat-append':
      return chatDatabase(request.dir).append(
        request.id,
        request.message,
        request.model,
        request.anchor
      )
    case 'context-source-scope':
      return chatDatabase(request.dir).scopeContextSource(
        request.id,
        request.messageId,
        request.projectRoot
      )
    case 'shutdown':
      closeChatDatabases()
      return true
  }
}
let queue = Promise.resolve()
type Envelope = { id: number; request: WorkspaceRequest }
const reply = (value: object) => {
  if (parentPort) parentPort.postMessage(value)
  else process.parentPort?.postMessage(value)
}
function receive({ id, request }: Envelope) {
  queue = queue.then(async () => {
    try {
      const batch: import('./services/workspace-worker-protocol').SearchProgress = {
        hits: [],
        paths: []
      }
      let first = true
      const result = await handleWorkspaceRequest(request, (row) => {
        if (!('stream' in request) || !request.stream) return
        if (typeof row === 'string') batch.paths.push(row)
        else batch.hits.push(row)
        if (first || batch.paths.length + batch.hits.length >= 32) {
          reply({ id, progress: batch })
          batch.paths.length = batch.hits.length = 0
          first = false
        }
      })
      reply({ id, result })
    } catch (error) {
      reply({ id, error: error instanceof Error ? error.message : String(error) })
    }
  })
}

if (parentPort) parentPort.on('message', receive)
else process.parentPort?.on('message', ({ data }) => {
  if (typeof data?.request?.type === 'string' &&
    (data.request.type.startsWith('context-') || data.request.type === 'shutdown')) receive(data)
})
