import type { AppSettings } from '../../../src/shared/settings-schema'
import { routingEvidenceKey, ROUTING_EVIDENCE_MAX_AGE_MS } from './routing-evidence'
import { randomUUID } from 'crypto'
import { renameSync, rmSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { ChatIntent } from '../../../src/shared/settings-schema'
import type { EvalResult, EvalScore, EvalScoreboard } from '../../../src/shared/evals'
import { userDataRoot } from './paths'

const MAX_RESULTS = 400

export type EvalBatch = {
  id: string
  identity: string
  planned: number
  started: number
  next: number
  counts: { passed: number; failed: number; invalid: number; cancelled: number }
}
interface Store {
  batch?: EvalBatch
  results: EvalResult[]
}

function storePath(): string {
  return join(userDataRoot(), 'eval-results.json')
}

function readStore(): Store {
  let store: Store
  try {
    store = readHistory()
  } catch {
    throw new Error(
      'Evaluation history is unreadable. Back up and repair ' + storePath() + ' before retrying.'
    )
  }
  const sidecar = storePath() + '.pending'
  if (existsSync(sidecar)) {
    const pending = JSON.parse(readFileSync(sidecar, 'utf8')) as {
      results: EvalResult[]
      batch?: EvalBatch
    }
    for (const row of pending.results) {
      if (!store.results.some((r) => JSON.stringify(r) === JSON.stringify(row)))
        store.results.push(row)
    }
    if (
      pending.batch &&
      store.batch?.id === pending.batch.id &&
      pending.batch.next >= store.batch.next
    )
      store.batch = pending.batch
    writeStore(store)
    rmSync(sidecar)
  }
  return store
}
function readHistory(): Store {
  if (!existsSync(storePath())) return { results: [] }
  const raw = JSON.parse(readFileSync(storePath(), 'utf8')) as Partial<Store>
  if (
    !Array.isArray(raw.results) ||
    !raw.results.every(
      (row) =>
        row &&
        typeof row.model === 'string' &&
        typeof row.intent === 'string' &&
        typeof row.ok === 'boolean' &&
        Number.isFinite(row.steps) &&
        Number.isFinite(row.durationMs)
    )
  )
    throw new Error('Invalid evaluation history. Back up and repair ' + storePath())
  return { results: raw.results, batch: raw.batch }
}

function writeStore(store: Store): void {
  mkdirSync(userDataRoot(), { recursive: true })
  const tmp = storePath() + '.' + randomUUID()
  try {
    writeFileSync(
      tmp,
      JSON.stringify({ batch: store.batch, results: store.results.slice(-MAX_RESULTS) }, null, 2),
      { flag: 'wx', mode: 0o600, flush: true }
    )
    renameSync(tmp, storePath())
  } finally {
    rmSync(tmp, { force: true })
  }
}

export function beginEvalBatch(identity: string, planned: number, resume: boolean): EvalBatch {
  const store = readStore()
  if (resume) {
    const saved = store.batch
    if (
      !saved ||
      saved.identity !== identity ||
      saved.planned !== planned ||
      !Number.isInteger(saved.next) ||
      saved.next < 0 ||
      saved.next >= planned
    )
      throw new Error(
        'No compatible unfinished batch. Check the tasks, model, build, settings and repeat count.'
      )
    return saved
  }
  store.batch = {
    identity,
    id: randomUUID(),
    planned,
    started: 0,
    next: 0,
    counts: { passed: 0, failed: 0, invalid: 0, cancelled: 0 }
  }
  writeStore(store)
  return store.batch
}
function preserveOnFailure(results: EvalResult[], operation: () => void, batch?: EvalBatch) {
  try {
    operation()
  } catch (error) {
    if (!results.length) throw error
    const sidecar = storePath() + '.pending'
    mkdirSync(userDataRoot(), { recursive: true })
    writeFileSync(sidecar, JSON.stringify({ results, batch }), {
      flag: 'wx',
      mode: 0o600,
      flush: true
    })
    throw Error(
      String(error) + ' New results retained in ' + sidecar + ' for recovery after repair.'
    )
  }
}
export function recordEvalCase(batch: EvalBatch, index: number, result?: EvalResult) {
  if (result && result.batchId !== batch.id) throw new Error('Result belongs to another batch')
  preserveOnFailure(
    result ? [result] : [],
    () => {
      const store = readStore()
      if (store.batch?.id !== batch.id || batch.next !== index || index >= batch.planned)
        throw new Error('Evaluation batch changed')
      batch.started = index + 1
      if (result) {
        const cancelled = result.status === 'cancelled'
        const category = cancelled
          ? 'cancelled'
          : result.status === 'error' || result.failureCategory === 'fixture_invalid'
            ? 'invalid'
            : result.ok
              ? 'passed'
              : 'failed'
        batch.counts[category]++
        if (!cancelled) batch.next++
        store.results.push(result)
      }
      store.batch = batch
      writeStore(store)
    },
    batch
  )
}

export function appendEvalResults(results: EvalResult[]): void {
  if (results.length === 0) return
  preserveOnFailure(results, () => {
    const store = readStore()
    store.results.push(...results)
    writeStore(store)
  })
}

export function listEvalResults(limit = 80): EvalResult[] {
  return readStore().results.slice(-limit)
}

export function clearEvalResults(): void {
  readStore()
  writeStore({ results: [] })
}

export function routingEvalEvidence(settings: AppSettings, model: string, intent: ChatIntent) {
  const key = routingEvidenceKey(settings, model)
  const rows = readStore().results.filter(
    (r) =>
      r.model === model &&
      r.intent === intent &&
      r.routingKey === key &&
      Number.isFinite(Date.parse(r.at)) &&
      Date.now() - Date.parse(r.at) <= ROUTING_EVIDENCE_MAX_AGE_MS &&
      eligibleOutcome(r)
  )
  return { runs: rows.length, updatedAt: Math.max(0, ...rows.map((r) => Date.parse(r.at))) }
}
function eligibleOutcome(r: EvalResult) {
  return (
    r.status !== 'cancelled' &&
    r.status !== 'error' &&
    !['fixture_invalid', 'execution_error', 'user_cancelled'].includes(r.failureCategory ?? '')
  )
}
export function scoreEvalResults(results: EvalResult[] = readStore().results): EvalScore[] {
  const buckets = new Map<
    string,
    {
      model: string
      intent: ChatIntent
      runs: number
      passed: number
      steps: number
      duration: number
    }
  >()
  for (const r of results) {
    if (!eligibleOutcome(r)) continue
    const key = `${r.model}\0${r.intent}`
    const cur = buckets.get(key) ?? {
      model: r.model,
      intent: r.intent,
      runs: 0,
      passed: 0,
      steps: 0,
      duration: 0
    }
    cur.runs += 1
    if (r.ok) cur.passed += 1
    cur.steps += r.steps
    cur.duration += r.durationMs
    buckets.set(key, cur)
  }
  return [...buckets.values()]
    .map((b) => ({
      model: b.model,
      intent: b.intent,
      runs: b.runs,
      passed: b.passed,
      successRate: b.runs === 0 ? 0 : b.passed / b.runs,
      avgSteps: b.runs === 0 ? 0 : b.steps / b.runs,
      avgDurationMs: b.runs === 0 ? 0 : b.duration / b.runs
    }))
    .sort((a, b) => b.successRate - a.successRate || b.runs - a.runs)
}

export function getEvalScoreboard(): EvalScoreboard {
  const { results, batch } = readStore()
  return {
    ...(batch && {
      batch: {
        planned: batch.planned,
        started: batch.started,
        next: batch.next,
        counts: batch.counts
      }
    }),
    scores: scoreEvalResults(results),
    recent: results.slice(-40).reverse(),
    totalRuns: results.length
  }
}

/** Best-scoring model for an intent among `candidates`, or null if too few runs. */
export function bestEvalModelForIntent(
  intent: ChatIntent,
  candidates: string[],
  minRuns: number,
  results?: EvalResult[],
  settings?: AppSettings
): string | null {
  const ready = new Set(candidates.filter(Boolean))
  if (ready.size === 0) return null
  const fresh = settings
    ? (results ?? readStore().results).filter(
        (r) =>
          r.routingKey === routingEvidenceKey(settings, r.model) &&
          Number.isFinite(Date.parse(r.at)) &&
          Date.now() - Date.parse(r.at) <= ROUTING_EVIDENCE_MAX_AGE_MS
      )
    : results
  const ranked = scoreEvalResults(fresh).filter(
    (s) => s.intent === intent && ready.has(s.model) && s.runs >= minRuns
  )
  if (ranked.length === 0) return null
  ranked.sort((a, b) => b.successRate - a.successRate || a.avgSteps - b.avgSteps)
  const top = ranked[0]
  if (!top || top.successRate <= 0) return null
  return top.model
}
