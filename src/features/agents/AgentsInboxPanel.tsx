import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChatAgentActivity } from './ChatAgentActivity'
import { formatBackgroundJobDetail } from '@/shared/background-job-detail'
import type { BackgroundJob } from '@/shared/background-agents'

type Props = {
  hasReadyModel?: boolean
  onOpenModels?: () => void
  onOpenPath?: (path: string) => void
  onOpenChat?: (id?: string) => void
}

function isCloud(job: BackgroundJob): boolean {
  return job.id.startsWith('cloud:')
}

function statusTone(status: BackgroundJob['status'] | string): string {
  if (status === 'done' || status === 'merged') return 'ok'
  if (status === 'failed' || status === 'stopped' || status === 'discarded') return 'bad'
  if (status === 'running' || status === 'queued') return 'live'
  return ''
}

export function AgentsInboxPanel({ hasReadyModel = true, onOpenModels, onOpenChat }: Props) {
  const [jobs, setJobs] = useState<BackgroundJob[]>([])
  const [checkpoint, setCheckpoint] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [diffPreview, setDiffPreview] = useState<{
    id: string
    text: string
    review?: { source: string; destination: string }
  } | null>(null)
  const [goal, setGoal] = useState('')
  const [enqueueing, setEnqueueing] = useState(false)
  const [archived, setArchived] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('eris.archivedJobs') || '[]')
    } catch {
      return []
    }
  })
  const [filter, setFilter] = useState<'archived' | 'all' | 'running' | 'attention'>('all')

  const refresh = useCallback(async () => {
    try {
      const [local, cloud] = await Promise.all([
        window.ide.listBackgroundJobs(),
        window.ide.listCloudJobs().catch(() => [] as BackgroundJob[])
      ])
      const byId = new Map<string, BackgroundJob>()
      for (const j of [...local, ...cloud]) byId.set(j.id, j)
      const list = [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      setJobs(list)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agents')
    }
  }, [])

  useEffect(() => {
    void refresh()
    const off = window.ide.onBackgroundJob((evt) => {
      if (evt.type === 'removed') {
        setJobs((prev) => prev.filter((j) => j.id !== evt.id))
        return
      }
      setJobs((prev) => {
        const next = prev.filter((j) => j.id !== evt.job.id)
        next.unshift(evt.job)
        return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      })
    })
    const timer = setInterval(() => void refresh(), 12_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [refresh])

  const active = useMemo(
    () =>
      jobs
        .filter(
          (j) =>
            j.status !== 'discarded' &&
            (j.status !== 'merged' || j.worktreeRetained || j.integratedCheck)
        )
        .filter((j) => archived.includes(j.id) === (filter === 'archived'))
        .filter(
          (j) =>
            filter === 'all' ||
            filter === 'archived' ||
            (filter === 'running'
              ? ['running', 'queued'].includes(j.status)
              : ['done', 'failed', 'stopped'].includes(j.status))
        ),
    [jobs, filter, archived]
  )

  const runAction = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id)
    setError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setBusyId(null)
    }
  }

  const enqueueLocal = async () => {
    const text = goal.trim()
    if (!hasReadyModel || !text || enqueueing) return
    setEnqueueing(true)
    setError(null)
    try {
      await window.ide.enqueueBackgroundJob({
        goal: text,
        model: '',
        mode: 'agent',
        source: 'panel'
      })
      setGoal('')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to enqueue')
    } finally {
      setEnqueueing(false)
    }
  }

  return (
    <div className="agents-inbox" tabIndex={-1} role="region" aria-label="Agents inbox">
      <header className="agents-inbox-header">
        <div>
          <h2>Agents</h2>
          <p>Follow the active chat, specialist handoffs, and background work.</p>
        </div>
        <button type="button" className="btn" onClick={() => void refresh()}>
          Refresh
        </button>
      </header>

      <ChatAgentActivity onOpen={onOpenChat} background={active} />
      <div className="agent-section-heading">
        <h3>Background work</h3>
        <select
          aria-label="Filter background agents"
          value={filter}
          onChange={(event) => setFilter(event.target.value as typeof filter)}
        >
          <option value="all">All tasks</option>
          <option value="running">In progress</option>
          <option value="archived">Archived</option>
          <option value="attention">Needs review</option>
        </select>
      </div>
      <div className="agents-inbox-compose">
        {!hasReadyModel && (
          <button type="button" className="btn" onClick={onOpenModels}>
            Connect a model
          </button>
        )}
        <textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="Describe a separate task, its scope, and what a good result looks like…"
          rows={2}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={!hasReadyModel || !goal.trim() || enqueueing}
          onClick={() => void enqueueLocal()}
        >
          {enqueueing ? 'Starting…' : 'Run in background'}
        </button>
      </div>

      <p className="agents-inbox-live">Local jobs run one at a time.</p>

      {error && (
        <div className="agents-inbox-error" role="alert">
          {error}
        </div>
      )}

      {active.length === 0 ? (
        <div className="agents-inbox-empty">
          No active jobs. Delegate from chat or start a task above.
        </div>
      ) : (
        <ul className="agents-inbox-list">
          {active.map((job) => {
            const cloud = isCloud(job)
            const busy = busyId === job.id
            return (
              <li key={job.id} className={`agents-inbox-card tone-${statusTone(job.status)}`}>
                <div className="agents-inbox-card-top">
                  <span className={`agents-inbox-badge ${cloud ? 'cloud' : 'local'}`}>
                    {cloud ? 'Cloud' : 'Local'}
                  </span>
                  <span className="agents-inbox-status">{job.blackboard || job.status}</span>
                  <span className="agents-inbox-meta">
                    {job.agentName || job.agentId} · step {job.step}
                  </span>
                </div>
                <div className="agents-inbox-goal" title={job.goal}>
                  {job.goal}
                </div>
                {job.handoff && (
                  <div className="agent-handoff-label">
                    {job.handoff.fromAgentId} → {job.handoff.toAgentId}
                  </div>
                )}
                {job.model && (
                  <div className="agents-inbox-live" title={job.model}>
                    {job.model}
                  </div>
                )}
                {job.worktreePath && (
                  <small>
                    {job.branch} · {job.worktreePath} · Dependencies{' '}
                    {job.dependenciesMode ?? 'unknown'}
                  </small>
                )}
                {job.routeReason && <p className="agents-inbox-live">{job.routeReason}</p>}
                {job.liveStatus && <div className="agents-inbox-live">{job.liveStatus}</div>}
                {job.integration && (
                  <div className="agents-inbox-live">
                    {job.integration.state === 'shared-parent'
                      ? 'Applied to parent worktree · awaiting parent integration'
                      : `Integrated into ${job.destinationBranch ?? 'destination'}${job.integration.commit ? ' · ' + job.integration.commit.slice(0, 8) : ''}`}
                  </div>
                )}
                {job.integratedCheck && (
                  <details open={job.integratedCheck.status !== 'passed'}>
                    <summary>
                      Checks at {job.integratedCheck.commit.slice(0, 8)} ·{' '}
                      {job.integratedCheck.status}
                    </summary>
                    {job.integratedCheck.checks?.map((check, i) => (
                      <p key={i}>
                        {check.status} · {check.command}{' '}
                        {check.testCount !== undefined && ' · ' + check.testCount + ' tests'}
                      </p>
                    ))}
                    <pre>{job.integratedCheck.detail}</pre>
                    {job.integratedCheck.status !== 'passed' && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setGoal(
                            'Review and repair the failed checks for ' +
                              job.integratedCheck!.commit +
                              ' in the current workspace. Rerun the affected tests.'
                          )
                        }
                      >
                        Draft repair task
                      </button>
                    )}
                  </details>
                )}
                {job.error && (
                  <div className="agents-inbox-error" role="alert">
                    {job.error}
                  </div>
                )}
                {job.prUrl && (
                  <a className="agents-inbox-pr" href={job.prUrl} target="_blank" rel="noreferrer">
                    Open pull request
                  </a>
                )}
                <details className="agent-evidence">
                  <summary>Assignment, handoff & evidence</summary>
                  <pre>{formatBackgroundJobDetail(job, '')}</pre>
                </details>
                <div className="agents-inbox-actions">
                  {!cloud && job.status === 'done' && job.worktreePath && (
                    <button
                      className="btn"
                      disabled={busy}
                      title="Select changes to apply without merging the entire branch"
                      onClick={() =>
                        void runAction(job.id, async () => {
                          const { applyReview } = await import('../editor/ReviewDialog')
                          const id = await applyReview(await window.ide.previewJobFiles(job.id))
                          if (id) setCheckpoint(id)
                        })
                      }
                    >
                      Review individual edits
                    </button>
                  )}
                  {!cloud &&
                    job.status === 'done' &&
                    diffPreview?.id === job.id &&
                    diffPreview.review && (
                      <>
                        <button
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                'Merge the reviewed changes and request verification in the destination workspace?'
                              )
                            )
                              void runAction(job.id, () =>
                                window.ide.mergeBackgroundJob(job.id, diffPreview.review, true)
                              )
                          }}
                        >
                          Merge and verify
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={() =>
                            window.confirm(
                              'Merge reviewed commit ' +
                                diffPreview.review?.source +
                                ' into ' +
                                job.destinationBranch +
                                ' at ' +
                                diffPreview.review?.destination +
                                '?'
                            ) &&
                            void runAction(job.id, () =>
                              window.ide.mergeBackgroundJob(job.id, diffPreview.review)
                            )
                          }
                        >
                          Merge only
                        </button>
                      </>
                    )}
                  {cloud && job.hasArtifacts && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(job.id, async () => {
                          const applied = await window.ide.applyCloudJobArtifacts(job.id)
                          if (!applied.ok)
                            throw new Error(applied.error || 'Cloud patch was not applied')
                        })
                      }
                    >
                      Apply patches
                    </button>
                  )}
                  {!cloud && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(job.id, async () => {
                          const diff = await window.ide.backgroundJobDiff(job.id)
                          setDiffPreview({
                            id: job.id,
                            review: diff.review,
                            text:
                              job.worktreePath +
                              '\n' +
                              (diff.ok ? diff.diff : diff.error || 'No diff')
                          })
                        })
                      }
                    >
                      Refresh diff & merge preview
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void runAction(job.id, async () => {
                        await window.ide.bringJobIntoChat(job.id)
                        onOpenChat?.()
                      })
                    }
                  >
                    Open in chat
                  </button>
                  {!cloud && job.resumable && job.status === 'stopped' && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(job.id, () => window.ide.resumeBackgroundJob(job.id))
                      }
                    >
                      Resume
                    </button>
                  )}
                  {['running', 'queued'].includes(job.status) && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(job.id, () =>
                          cloud
                            ? window.ide.stopCloudJob(job.id.replace(/^cloud:/, ''))
                            : window.ide.stopBackgroundJob(job.id)
                        )
                      }
                    >
                      Stop
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => {
                      const next = archived.includes(job.id)
                        ? archived.filter((id) => id !== job.id)
                        : [...archived, job.id]
                      localStorage.setItem('eris.archivedJobs', JSON.stringify(next))
                      setArchived(next)
                    }}
                  >
                    {archived.includes(job.id) ? 'Restore' : 'Archive'}
                  </button>
                  {!cloud && job.worktreePath && !['running', 'queued'].includes(job.status) && (
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            'Remove clean checkout ' +
                              job.worktreePath +
                              ' on ' +
                              job.branch +
                              '? Child agents will stop. Unmerged branches are kept.'
                          )
                        )
                          void runAction(job.id, () => window.ide.discardBackgroundJob(job.id))
                      }}
                    >
                      Remove clean checkout
                    </button>
                  )}
                  {!cloud &&
                    job.worktreePath &&
                    job.filesTouched?.map((path) => (
                      <button
                        type="button"
                        className="btn"
                        key={path}
                        disabled={busy}
                        onClick={() =>
                          void runAction(job.id, async () => {
                            const content = await window.ide.readJobFile(job.id, path)
                            setDiffPreview({
                              id: job.id,
                              text: 'Read only · ' + job.branch + ' · ' + path + '\n' + content
                            })
                          })
                        }
                      >
                        View {path}
                      </button>
                    ))}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {checkpoint && (
        <button
          className="btn"
          onClick={() =>
            void runAction('undo', async () => {
              await window.ide.restoreCheckpoint(checkpoint)
              setCheckpoint('')
            })
          }
        >
          Undo applied proposal
        </button>
      )}
      {diffPreview && (
        <div className="agents-inbox-diff">
          <div className="agents-inbox-diff-bar">
            <strong>Diff · {diffPreview.id.slice(0, 8)}</strong>
            <button type="button" className="btn" onClick={() => setDiffPreview(null)}>
              Close
            </button>
          </div>
          <pre>{diffPreview.text}</pre>
        </div>
      )}
    </div>
  )
}
