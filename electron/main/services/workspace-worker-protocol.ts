import type { ContextHeader, ContextPage, MemoryControls } from '../../../src/shared/context-memory'
import type { ChatThread, ChatMessage, FileEntry } from '../../../src/shared/settings-schema'
import type { IndexRecord } from './code-index'

export type ChatPage = { before?: number; limit?: number }
interface AdditionalWorkspaceResults {
  'chat-outside-message': string
  'chat-search': ReturnType<import('./chat-database').ChatDatabase['searchMessages']>
  grep: Awaited<ReturnType<typeof import('./workspace-scan').workspaceGrep>>
  glob: ReturnType<typeof import('./workspace-scan').workspaceGlob>
  'context-archive-search': import('../../../src/shared/archive-context').ArchiveContextSearch
  'context-thread-summary': import('../../../src/shared/thread-summary').ThreadSummary | null
  'context-journal-write': boolean
  'context-journal-clear': number
  'context-journal-search': import('../../../src/shared/context-journal').DurableJournalHit[]
  'context-journal-read': import('../../../src/shared/context-journal').DurableJournalRead
  'context-reference-sources': import('../../../src/shared/reference-binding').ReferenceSourceResult
  'chat-storage-usage': import('../../../src/shared/memory-usage').ArchiveMemoryUsage
  'context-replay': import('../../../src/shared/context-memory').ContextDerivationStatus
  'context-changes': ReturnType<import('./chat-database').ChatDatabase['contextChanges']>
}
interface AdditionalWorkspaceResults {
  'context-rank': import('./process-recall').ProcessRanking
  'context-release': boolean
}
export type WorkspaceRequest =
  | { type: 'chat-outside-message'; dir: string; thread: string; message: string; ordinal: number }
  | {
      type: 'chat-search'
      dir: string
      query: import('../../../src/shared/workbench').ChatQuery
      excluded: string[]
    }
  | {
      type: 'grep'
      limit?: number
      stream?: boolean
      stop?: Int32Array
      root: string
      pattern: string
      glob?: string
    }
  | {
      type: 'glob'
      stream?: boolean
      limit?: number
      stop?: Int32Array
      root: string
      pattern: string
    }
  | import('./process-recall').ProcessRecall
  | { type: 'context-release'; key?: string }
  | { type: 'tree'; root: string; maxDepth: number }
  | { type: 'read'; path: string }
  | { type: 'context-evidence-capture'; root: string; paths: string[] }
  | {
      type: 'context-evidence-validate'
      root: string
      snapshots: import('../../../src/shared/context-evidence').ContextEvidence[]
    }
  | { type: 'index'; root: string; indexPath: string }
  | { type: 'patch-index'; root: string; indexPath: string; paths: string[] }
  | { type: 'load-index'; indexPath: string }
  | { type: 'context-replay'; dir: string; limit?: number }
  | { type: 'context-changes'; dir: string; after?: number; limit?: number }
  | {
      type: 'context-reference-sources'
      dir: string
      id: string
      sources: import('../../../src/shared/reference-binding').ReferenceSource[]
    }
  | { type: 'context-header'; dir: string; id: string }
  | { type: 'context-page'; dir: string; id: string; before?: number; beforeContentOffset?: number }
  | {
      type: 'context-controls'
      dir: string
      id: string
      write?: MemoryControls
      expectedSource?: ContextHeader
    }
  | { type: 'chat-storage-usage'; dir: string }
  | {
      type: 'context-archive-search'
      dir: string
      id: string
      query: string
      projectRoot?: string | null
    }
  | {
      type: 'context-journal-write'
      dir: string
      id: string
      entry: import('../../../src/shared/context-journal').DurableJournalEntry
      maxBytes: number
    }
  | {
      type: 'context-journal-search'
      dir: string
      id: string
      query: string
      limit: number
      projectRoot?: string | null
    }
  | {
      type: 'context-journal-read'
      dir: string
      id: string
      ref: string
      projectRoot?: string | null
    }
  | { type: 'context-thread-summary'; dir: string; id: string; projectRoot?: string | null }
  | { type: 'context-journal-clear'; dir: string }
  | { type: 'chat-close'; dir: string }
  | { type: 'chat-list'; dir: string }
  | { type: 'chat-get'; dir: string; id: string; page?: ChatPage }
  | { type: 'chat-save'; dir: string; thread: ChatThread }
  | { type: 'chat-delete'; dir: string; id: string }
  | {
      type: 'chat-append'
      anchor?: { sequence: number; createdAt: number }
      dir: string
      id: string
      message: ChatMessage
      model?: string
    }
  | {
      type: 'context-source-scope'
      dir: string
      id: string
      messageId: string
      projectRoot: string | null
    }
  | { type: 'shutdown' }
type CoreWorkspaceResult<T extends WorkspaceRequest> = T extends { type: 'context-header' }
  ? ContextHeader | null
  : T extends { type: 'context-page' }
    ? ContextPage | null
    : T extends { type: 'context-controls' }
      ? MemoryControls
      : T extends { type: 'tree' }
        ? FileEntry[]
        : T extends { type: 'read' }
          ? { path: string; content: string; name: string }
          : T extends { type: 'index' }
            ? IndexRecord
            : T extends { type: 'patch-index' }
              ? IndexRecord
              : T extends { type: 'load-index' }
                ? IndexRecord | null
                : T extends { type: 'chat-list' }
                  ? ChatThread[]
                  : T extends { type: 'chat-get' }
                    ? ChatThread | null
                    : T extends { type: 'chat-save' | 'chat-append' }
                      ? ChatThread
                      : boolean
interface AdditionalWorkspaceResults {
  'context-evidence-capture': import('../../../src/shared/context-evidence').ContextEvidence
  'context-evidence-validate': boolean[]
}
export type SearchProgress = {
  paths: string[]
  hits: Array<{ path: string; line: number; text: string }>
}
export type WorkspaceReply = {
  id: number
  progress?: SearchProgress
  result?: unknown
  error?: string
}

interface AdditionalWorkspaceResults {
  shutdown: boolean
}
export type WorkspaceResult<T extends WorkspaceRequest> =
  T['type'] extends keyof AdditionalWorkspaceResults
    ? AdditionalWorkspaceResults[T['type']]
    : CoreWorkspaceResult<T>
