import type { ScoreDocuments } from './cpu-search'
import { codeScorer, scoreDocuments } from './cpu-search'
import { semanticCode } from './semantic-code'
import { bestRank } from './code-chunker'
import { ensureCodeIndexAsync } from './code-index'
import { findSymbols, relatedFiles } from './code-index'
import { type RetrieveResult, retrieveContextAsync } from './workspace-search'
import { shouldSkipWorkspacePath } from './workspace-ignore'

export type WorkspaceIntelligenceResult = {
  provenance?: RetrieveResult['provenance']
  ok: boolean
  detail: string
  paths: string[]
  reasons: Array<{ path: string; signals: string[] }>
}

function querySymbols(query: string): string[] {
  return [...query.matchAll(/`([A-Za-z_$][\w$]*)`|\b([A-Za-z_$][\w$]{3,})\b/g)]
    .map((match) => match[1] || match[2] || '')
    .filter((term) => !/^(this|that|with|from|have|what|where|which|project|code)$/i.test(term))
    .slice(0, 3)
}

/** One retrieval boundary for chat, search UI, and future index implementations. */
export async function inspectWorkspace(
  workspacePath: string,
  query: string,
  maxFiles = 8,
  options?: { provider?: ScoreDocuments; cpu: boolean; cacheCode?: () => boolean; signal?: AbortSignal }
): Promise<WorkspaceIntelligenceResult> {
  const symbols = querySymbols(query)
  const [retrieval, symbolResults] = await Promise.all([
    retrieveContextAsync(workspacePath, query, maxFiles),
    Promise.all(symbols.map((symbol) => findSymbols(workspacePath, symbol, 8).catch(() => null)))
  ])
  const symbolHits = symbolResults
    .flatMap((result) => result?.hits ?? [])
    .filter((hit) => !shouldSkipWorkspacePath(workspacePath, hit.path))
  const seedPath = retrieval.paths[0] || symbolHits[0]?.path
  const related = seedPath ? await relatedFiles(workspacePath, seedPath, 6).catch(() => null) : null
  const lexical = [
    ...new Set([
      ...retrieval.paths,
      ...symbolHits.map((hit) => hit.path),
      ...(related?.paths ?? [])
    ])
  ]
    .filter((path) => !shouldSkipWorkspacePath(workspacePath, path))
    .slice(0, maxFiles)
  const index = options?.cpu || options?.provider ? await ensureCodeIndexAsync(workspacePath).catch(() => null) : null
  let coverage = ''
  const learned = index
    ? await semanticCode(
        workspacePath,
        [...new Set([...lexical, ...index.files])],
        query,
        (q, docs, signal) =>
          (
            options?.provider ??
            (options?.cacheCode?.() ? codeScorer(workspacePath) : scoreDocuments)
          )(q, docs, signal),
        options?.signal,
        Boolean(options?.provider),
        (visited, total) => {
          coverage =
            '[Partial semantic search. Processed ' +
            visited +
            ' of ' +
            total +
            ' candidate paths within the search budget.]\n'
        }
      )
    : []
  const paths = bestRank(lexical, learned.map((chunk) => chunk.path), maxFiles)
  const semantic = learned.length ? (options?.provider ? '[Provider chunk matches]\n' : '[Local BGE CPU matches, no remote transfer]\n') +
    learned.filter((chunk) => paths.includes(chunk.path)).map((chunk) =>
      '### ' + chunk.path + ':' + chunk.startLine + '-' + chunk.endLine + '\n' + chunk.text
    ).join('\n') + '\n\n' : ''
  const reasons = paths.map((path) => {
    const signals: string[] = []
    if (learned.some((chunk) => chunk.path === path)) signals.push(options?.provider ? 'Provider chunk match' : 'BGE CPU chunk match')
    if (retrieval.paths.includes(path)) signals.push('content and path relevance')
    if (symbolHits.some((hit) => hit.path === path)) signals.push('symbol match')
    if (related?.paths.includes(path)) signals.push(`related to ${seedPath}`)
    return { path, signals }
  })
  const extra = symbolHits.length
    ? `\n\n[Symbol matches]\n${symbolHits
        .slice(0, 12)
        .map((hit) => `${hit.kind} ${hit.name} — ${hit.path}:${hit.line}`)
        .join('\n')}`
    : ''
  return {
    provenance: retrieval.provenance,
    ok: retrieval.ok || learned.length > 0,
    detail: `${coverage}${semantic}${retrieval.detail}${extra}`,
    paths,
    reasons
  }
}
