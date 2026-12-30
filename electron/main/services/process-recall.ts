import { createHash } from 'node:crypto'
import type { ContextMemorySettings, ContextPage } from '../../../src/shared/context-memory'
import type { ChatDatabase } from './chat-database'
import { ContextMemoryStore } from './context-memory-store'

type Selection = Awaited<ReturnType<ContextMemoryStore['select']>>
export type ProcessRecall = {
  type: 'context-rank'
  dir: string
  id: string
  key: string
  budget: ContextMemorySettings
  policy: ContextMemorySettings
  query?: string
  queryExpansion?: string
  coveredSourceIds?: string[]
  excludeId?: string
  projectRoot?: string | null
  tokens?: number
  explicitSearch?: boolean
  semantic?: 'collect' | { digest: string; scores: number[] }
}
export type ProcessRanking = {
  result?: Selection
  candidates?: { digest: string; documents: string[] }
  rss: number
  owned: number
}

/** This store lives only in the context utility. The caller never transfers a transcript. */
export class ProcessRecallStore {
  private store = new ContextMemoryStore(undefined, undefined, true)

  clear(key?: string) {
    this.store.clear(key)
  }

  async rank(db: ChatDatabase, request: ProcessRecall): Promise<ProcessRanking> {
    const { key, id, policy, budget } = request
    const store = this.store
    const metrics = () => ({ rss: process.memoryUsage.rss(), owned: store.logicalBytes })
    store.configure(budget)
    store.configureNamespace(key, policy)
    const controls = db.contextControls(id)
    const header = db.contextHeader(id)
    if (!header || !policy.enabled || !budget.enabled) {
      store.clear(key)
      return metrics()
    }
    if (!store.matchesSource(key, header)) {
      store.clear(key)
      if ((controls.revision ?? 0) !== header.controlsRevision) return metrics()
      const lease = store.token(key)
      const cap = Math.min(policy.maxThreadMiB, budget.maxThreadMiB) * 1024 ** 2
      const maxRecords = Math.min(policy.maxMessages, budget.maxMessages)
      const reservation = store.reserve(key, cap + 4000000)
      if (!reservation) return metrics()
      const segments: ContextPage['records'][] = []
      let before: number | undefined
      let offset: number | undefined
      let bytes = 0
      let count = 0
      let partial = false
      let corruptRecords = 0
      const corruptOrdinals = new Set<number>()
      try {
        for (let n = 0; n < 256; n++) {
          if (lease !== store.token(key)) return metrics()
          const page = db.contextPage(id, before, 2000000, offset)
          if (!page || page.revision !== header.revision || page.sourceEpoch !== header.sourceEpoch)
            return metrics()
          // Pages are newest first, with records in chronological order within each page.
          // Keep only a suffix that fits before retaining a page across an await.
          let start = page.records.length
          while (start && count < maxRecords) {
            const cost = Buffer.byteLength(JSON.stringify(page.records[start - 1]!.message)) * 4 + 512
            if (bytes + cost > cap) break
            bytes += cost
            count++
            start--
          }
          if (start < page.records.length) segments.push(page.records.slice(start))
          partial ||= start > 0
          partial ||= page.omitted > 0 || Boolean(page.metadataOmitted)
          for (const ordinal of page.corruptOrdinals ?? []) corruptOrdinals.add(ordinal)
          corruptRecords += page.corruptRecords ?? 0
          if (page.done) break
          if (start > 0 || bytes >= cap || count >= maxRecords || n === 255) {
            partial = true
            break
          }
          before = page.before
          offset = page.beforeContentOffset
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        const latest = db.contextHeader(id)
        if (!latest || latest.revision !== header.revision || latest.sourceEpoch !== header.sourceEpoch ||
          latest.controlsRevision !== header.controlsRevision) return metrics()
        await store.installSegments(key, {
          segments: segments.reverse(), controls, total: header.messageCount, revision: header.revision,
          sourceEpoch: header.sourceEpoch, partial, corruptOrdinals: [...corruptOrdinals], corruptRecords
        }, lease, reservation)
      } finally { reservation.release() }
    }
    if (request.query === undefined || !store.has(key)) return metrics()
    let candidates: ProcessRanking['candidates']
    const result = await store.select(key, request.query, {
      policy, projectRoot: request.projectRoot, excludeId: request.excludeId, tokens: request.tokens,
      queryExpansion: request.queryExpansion, coveredSourceIds: request.coveredSourceIds,
      explicitSearch: request.explicitSearch,
      semanticScores: request.semantic ? async (query, documents) => {
        const digest = candidateDigest(key, header, query, documents)
        if (request.semantic === 'collect') candidates = { digest, documents }
        else if (request.semantic?.digest === digest && documents.length === request.semantic.scores.length &&
          request.semantic.scores.every(Number.isFinite)) return request.semantic.scores
        return null
      } : undefined
    })
    const current = db.contextHeader(id)
    if (!current || !store.matchesSource(key, current) || current.controlsRevision !== header.controlsRevision) {
      store.clear(key)
      return metrics()
    }
    return { ...metrics(), result, candidates }
  }
}

/** A ranking is valid only for this ordered, filtered source set and policy revision. */
export function candidateDigest(key: string, header: unknown, query: string, documents: string[]) {
  return createHash('sha256').update(JSON.stringify([key, header, query, documents])).digest('hex')
}
