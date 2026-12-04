import { useEffect, useMemo, useRef, useState } from 'react'
import type { BackgroundJob } from '@/shared/background-agents'
import type { DevServer } from '@/shared/dev-servers'

const LIVE_JOB = new Set(['queued', 'running'])
const FINISHED_JOB = new Set(['done', 'failed', 'stopped'])
const LIVE_SERVER = new Set(['starting', 'ready'])

function upsertById<T extends { id: string }>(items: T[], next: T): T[] {
  const index = items.findIndex((item) => item.id === next.id)
  if (index < 0) return [next, ...items]
  const copy = items.slice()
  copy[index] = next
  return copy
}

function elapsed(since: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** Depth inside the job tree, so sub-agents indent under the agent that spawned them. */
function treeDepth(job: BackgroundJob, byId: Map<string, BackgroundJob>): number {
  if (typeof job.tree?.depth === 'number') return job.tree.depth
  let depth = 0
  let parent = job.parentId ? byId.get(job.parentId) : undefined
  while (parent && depth < 8) {
    depth++
    parent = parent.parentId ? byId.get(parent.parentId) : undefined
  }
  return depth
}

/**
 * Live strip above the composer: background agents (and their sub-agents) that are
 * still working, finished ones from this chat waiting for review, and app servers
 * running on 127.0.0.1. It listens to the main process, so it keeps updating after
 * the turn that started them has ended.
 */
export function ChatLiveActivity({
  workspacePath,
  threadId,
  onOpenAgents
}: {
  workspacePath: string | null
  threadId: string | null
  onOpenAgents?: () => void
}) {
  const [jobs, setJobs] = useState<BackgroundJob[]>([])
  const [servers, setServers] = useState<DevServer[]>([])
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set())
  const [logsFor, setLogsFor] = useState<string | null>(null)
  const [logs, setLogs] = useState('')
  const [now, setNow] = useState(() => Date.now())
  // The log subscription reads the open panel without re-subscribing on every toggle.
  const logsForRef = useRef<string | null>(null)
  logsForRef.current = logsFor

  useEffect(() => {
    if (!workspacePath) {
      setJobs([])
      setServers([])
      return
    }
    let disposed = false
    void window.ide
      .listBackgroundJobs()
      .then((list) => !disposed && setJobs(list))
      .catch(() => undefined)
    void window.ide
      .listDevServers()
      .then((list) => !disposed && setServers(list))
      .catch(() => undefined)
    const offJobs = window.ide.onBackgroundJob((event) => {
      if (event.type === 'removed') setJobs((items) => items.filter((item) => item.id !== event.id))
      else if (event.job.workspacePath === workspacePath)
        setJobs((items) => upsertById(items, event.job))
    })
    const offServers = window.ide.onDevServerEvent((event) => {
      if (event.type === 'removed')
        setServers((items) => items.filter((item) => item.id !== event.id))
      else if (event.type === 'upsert') {
        if (event.server.workspacePath === workspacePath)
          setServers((items) => upsertById(items, event.server))
      } else if (event.id === logsForRef.current) {
        setLogs((text) => (text + event.text).slice(-20_000))
      }
    })
    return () => {
      disposed = true
      offJobs()
      offServers()
    }
  }, [workspacePath])

  const anyLive =
    jobs.some((job) => LIVE_JOB.has(job.status)) ||
    servers.some((server) => LIVE_SERVER.has(server.status))
  useEffect(() => {
    if (!anyLive) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [anyLive])

  const byId = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs])
  const shownJobs = useMemo(() => {
    const visible = jobs.filter(
      (job) =>
        !dismissed.has(job.id) &&
        (LIVE_JOB.has(job.status) ||
          (FINISHED_JOB.has(job.status) && (!threadId || job.sourceThreadId === threadId)))
    )
    // Parents first, each followed by its sub-agents.
    const roots = visible.filter(
      (job) => !job.parentId || !visible.some((p) => p.id === job.parentId)
    )
    const ordered: BackgroundJob[] = []
    const visit = (job: BackgroundJob) => {
      ordered.push(job)
      for (const child of visible.filter((candidate) => candidate.parentId === job.id)) visit(child)
    }
    for (const root of roots.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) visit(root)
    return ordered
  }, [jobs, dismissed, threadId])
  const shownServers = servers.filter(
    (server) =>
      LIVE_SERVER.has(server.status) || (!dismissed.has(server.id) && server.status === 'failed')
  )

  if (!workspacePath || (shownJobs.length === 0 && shownServers.length === 0)) return null

  const running = shownJobs.filter((job) => LIVE_JOB.has(job.status)).length
  const toggleLogs = async (id: string) => {
    if (logsFor === id) {
      setLogsFor(null)
      return
    }
    setLogsFor(id)
    setLogs(await window.ide.devServerLogs(id).catch(() => ''))
  }
  const dismiss = (id: string) => setDismissed((set) => new Set(set).add(id))

  return (
    <section
      className="chat-live-activity"
      aria-label="Running agents and app servers"
      aria-live="polite"
    >
      {shownJobs.length > 0 && (
        <div className="chat-live-group">
          <header>
            <span className={`chat-live-dot ${running ? 'is-live' : ''}`} aria-hidden />
            <strong>
              {running
                ? `${running} agent${running === 1 ? '' : 's'} running in the background`
                : 'Background agents finished'}
            </strong>
            {onOpenAgents && (
              <button className="btn btn-link" onClick={onOpenAgents}>
                Open Agents
              </button>
            )}
          </header>
          <ul>
            {shownJobs.map((job) => {
              const live = LIVE_JOB.has(job.status)
              const depth = treeDepth(job, byId)
              const status = live
                ? job.status === 'queued'
                  ? 'queued'
                  : job.waitReason === 'children'
                    ? 'waiting for sub-agents'
                    : job.waitReason === 'approval'
                      ? 'needs approval'
                      : job.waitReason === 'question'
                        ? 'has a question'
                        : 'working'
                : job.status === 'done'
                  ? 'ready to review'
                  : job.status
              return (
                <li
                  key={job.id}
                  className={`chat-live-job is-${job.status}`}
                  style={{ paddingLeft: `${Math.min(depth, 4) * 14}px` }}
                >
                  <span
                    className={`chat-live-dot ${live ? 'is-live' : `is-${job.status}`}`}
                    aria-hidden
                  />
                  <div className="chat-live-body">
                    <div className="chat-live-title">
                      {depth > 0 && (
                        <span className="chat-live-branch" aria-hidden>
                          ↳
                        </span>
                      )}
                      <strong>{job.agentName || job.agentId}</strong>
                      <span className="chat-live-meta">
                        {status}
                        {live
                          ? ` · step ${job.step} · ${elapsed(job.startedAt || job.createdAt, now)}`
                          : ''}
                        {job.childIds?.length
                          ? ` · ${job.childIds.length} sub-agent${job.childIds.length === 1 ? '' : 's'}`
                          : ''}
                      </span>
                    </div>
                    <div className="chat-live-goal" title={job.goal}>
                      {job.claim || job.goal}
                    </div>
                    {live && job.liveStatus && (
                      <div className="chat-live-status">{job.liveStatus}</div>
                    )}
                    {!live && job.error && (
                      <div className="chat-live-status is-error">{job.error}</div>
                    )}
                  </div>
                  <div className="chat-live-actions">
                    {live ? (
                      <button
                        className="btn"
                        onClick={() => void window.ide.stopBackgroundJob(job.id)}
                      >
                        Stop
                      </button>
                    ) : (
                      <>
                        {onOpenAgents && job.status === 'done' && (
                          <button className="btn" onClick={onOpenAgents}>
                            Review
                          </button>
                        )}
                        <button
                          className="btn btn-link"
                          aria-label="Dismiss"
                          onClick={() => dismiss(job.id)}
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {shownServers.length > 0 && (
        <div className="chat-live-group">
          <header>
            <span className="chat-live-dot is-live" aria-hidden />
            <strong>App servers on 127.0.0.1</strong>
          </header>
          <ul>
            {shownServers.map((server) => (
              <li key={server.id} className={`chat-live-server is-${server.status}`}>
                <span
                  className={`chat-live-dot ${server.status === 'ready' ? 'is-live' : `is-${server.status}`}`}
                  aria-hidden
                />
                <div className="chat-live-body">
                  <div className="chat-live-title">
                    {server.url ? (
                      <a
                        href={server.url}
                        onClick={(event) => {
                          event.preventDefault()
                          void window.ide.openDevServer(server.id)
                        }}
                      >
                        {server.url}
                      </a>
                    ) : (
                      <strong>port {server.requestedPort}</strong>
                    )}
                    <span className="chat-live-meta">
                      {server.status === 'starting' ? 'starting…' : server.status}
                      {LIVE_SERVER.has(server.status) ? ` · ${elapsed(server.startedAt, now)}` : ''}
                    </span>
                  </div>
                  <code className="chat-live-goal" title={server.command}>
                    {server.cwd && server.cwd !== '.' ? `${server.cwd}$ ` : '$ '}
                    {server.command}
                  </code>
                  {server.exposed && (
                    <div className="chat-live-status is-warning">
                      The app also listens on 0.0.0.0, so other machines on your network may reach
                      it.
                    </div>
                  )}
                  {server.error && <div className="chat-live-status is-error">{server.error}</div>}
                  {logsFor === server.id && (
                    <pre className="chat-live-logs">{logs || '(no output yet)'}</pre>
                  )}
                </div>
                <div className="chat-live-actions">
                  {server.status === 'ready' && (
                    <button
                      className="btn btn-primary"
                      onClick={() => void window.ide.openDevServer(server.id)}
                    >
                      Open
                    </button>
                  )}
                  <button className="btn" onClick={() => void toggleLogs(server.id)}>
                    {logsFor === server.id ? 'Hide logs' : 'Logs'}
                  </button>
                  {LIVE_SERVER.has(server.status) ? (
                    <button
                      className="btn"
                      onClick={() => void window.ide.stopDevServer(server.id)}
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      className="btn btn-link"
                      aria-label="Dismiss"
                      onClick={() => {
                        dismiss(server.id)
                        void window.ide.removeDevServer(server.id)
                      }}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
