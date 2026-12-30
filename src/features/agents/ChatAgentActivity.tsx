import type { BackgroundJob } from '@/shared/background-agents'
import { TaskTimelineView } from '../chat/TaskTimeline'
import { useEffect, useRef, useState } from 'react'
import type { TaskContract } from '@/shared/task-contract'
import type { ChatActivity, ChatJobSnapshot } from '@/shared/chat-jobs'

const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** Main-process activity survives panel switches and renderer reconnection. */
export function ChatAgentActivity({
  onOpen,
  background = []
}: {
  onOpen?: (id: string) => void
  background?: BackgroundJob[]
}) {
  const [sessions, setSessions] = useState<ChatActivity[]>([])
  const [job, setJob] = useState<ChatJobSnapshot | null>(null)
  const [frame, setFrame] =
    useState<Awaited<ReturnType<typeof window.ide.inspectTaskPreview>>>(null)
  const previewRevision = useRef(0)
  useEffect(() => {
    previewRevision.current++
    setFrame(null)
  }, [job?.id, job?.status])
  const [error, setError] = useState('')
  const inspect = async (id: string, paused?: boolean) => {
    const revision = ++previewRevision.current
    try {
      const result = await window.ide.inspectTaskPreview(id, paused)
      if (revision === previewRevision.current) setFrame(result)
    } catch {
      if (revision === previewRevision.current)
        setError('Preview unavailable. Refresh to confirm control.')
    }
  }
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try {
        const [next, activity] = await Promise.all([
          window.ide.getLatestChatJob(),
          window.ide.listChatActivity()
        ])
        if (!disposed) {
          setSessions(activity)
          setJob(next)
          setError('')
        }
      } catch {
        if (!disposed) setError('Could not load chat activity.')
      } finally {
        if (!disposed) timer = setTimeout(refresh, 2000)
      }
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [])
  const route = job?.events
    .slice()
    .reverse()
    .find((event) => event.channel === 'chat:routed')?.payload
  const decision = route?.decision as
    | {
        policy: string
        basis: string
        context?: number
        candidates: { model: string; locality: string; eligible: boolean; reason: string }[]
      }
    | undefined
  const browser = (job?.events ?? []).flatMap((event) => {
    const tool = event.payload.tool as { name?: string; status?: string } | undefined
    return event.channel === 'chat:tool' && tool?.name?.startsWith('browser_')
      ? [{ id: event.sequence, at: event.at, name: tool.name, status: tool.status }]
      : []
  })
  const tasks = [
    ...sessions.map((s) => ({ ...s, background: false })),
    ...background.map((j) => ({
      id: j.id,
      goal: j.goal,
      model: j.model,
      startedAt: j.startedAt || j.createdAt,
      updatedAt: j.updatedAt,
      workspacePath: j.worktreePath || j.workspacePath,
      blocker: j.waitReason,
      queue: undefined,
      pending: j.waitReason === 'approval' || j.waitReason === 'question' ? 1 : 0,
      status: j.status,
      statusText: j.liveStatus,
      threadId: j.sourceThreadId,
      background: true
    }))
  ].sort(
    (a, b) =>
      Number(['queued', 'running'].includes(b.status)) -
        Number(['queued', 'running'].includes(a.status)) || b.updatedAt.localeCompare(a.updatedAt)
  )
  const task = route?.task as TaskContract | undefined
  const plan =
    route?.executionPlan && typeof route.executionPlan === 'object'
      ? (route.executionPlan as Record<string, unknown>)
      : null
  const steps = Array.isArray(plan?.steps)
    ? plan.steps.filter((step): step is string => typeof step === 'string')
    : []
  const delegates = new Map<string, Record<string, unknown>>()
  for (const event of job?.events ?? []) {
    const value = event.payload.delegation
    if (event.channel === 'chat:delegation' && value && typeof value === 'object') {
      const delegation = value as Record<string, unknown>
      delegates.set(text(delegation.id), delegation)
    }
  }
  return (
    <section className="agent-chat-activity" aria-label="Latest chat activity">
      {tasks.length > 0 && (
        <details open={tasks.some((item) => item.status === 'running' || item.status === 'queued')}>
          <summary>Tasks ({tasks.length})</summary>
          {tasks.map((item) => (
            <article key={String(item.background) + item.id} className="agent-session">
              <div className="agent-section-heading">
                <strong>
                  {item.background ? 'Job' : 'Chat'} · {item.status}
                </strong>
                <code>{item.id.slice(0, 8)}</code>
                {item.threadId && onOpen && (
                  <button type="button" onClick={() => onOpen(item.threadId!)}>
                    Open
                  </button>
                )}
                {item.pending > 0 && <span>{item.pending} awaiting input</span>}
                {(item.status === 'running' || item.status === 'queued') && (
                  <button
                    type="button"
                    onClick={() =>
                      void (
                        item.background
                          ? window.ide.stopBackgroundJob(item.id)
                          : window.ide.stopChat(item.id)
                      ).catch(() => setError('Could not stop this chat.'))
                    }
                  >
                    Stop
                  </button>
                )}
              </div>
              <p className="agent-current-goal">{item.goal}</p>
              <small>
                {item.model || 'Routing'} · {item.workspacePath || 'No checkout'}
                {item.startedAt &&
                  ' · ' +
                    Math.max(
                      0,
                      Math.round(
                        ((['running', 'queued'].includes(item.status)
                          ? Date.now()
                          : Date.parse(item.updatedAt)) -
                          Date.parse(item.startedAt)) /
                          1000
                      )
                    ) +
                    ' s'}
                {item.queue != null && ' · Queue ' + item.queue}
                {item.blocker && ' · Waiting for ' + item.blocker}
              </small>
              {item.statusText && <small>{item.statusText}</small>}
            </article>
          ))}
        </details>
      )}
      <div className="agent-section-heading">
        <h3>Latest chat</h3>
        <span className={`agents-inbox-status ${job?.status === 'running' ? 'is-live' : ''}`}>
          {job?.status ?? 'Ready'}
        </span>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !job ? (
        <p>Send a message in chat to see its agent, plan, and specialist results here.</p>
      ) : (
        <>
          <p className="agent-current-goal">{job.goal}</p>
          {task && (
            <p className="agents-inbox-live">
              {task.deliverable} ·{' '}
              {task.scope.projectRoot?.split(/[\\/]/).pop() || 'Project unresolved'} ·{' '}
              {task.authority.edit ? 'Changes allowed' : 'Read only'}
            </p>
          )}
          <dl className="agent-route-facts">
            <div>
              <dt>Owner</dt>
              <dd>{text(route?.agentName) || 'Routing…'}</dd>
            </div>
            <div>
              <dt>Task</dt>
              <dd>{text(route?.intent) || 'Classifying…'}</dd>
            </div>
            <div>
              <dt>Tools</dt>
              <dd>{text(route?.toolPolicy) || 'Resolving…'}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{job.model || text(route?.model) || 'Resolving…'}</dd>
            </div>
          </dl>
          <TaskTimelineView job={job} />
          {browser.length > 0 && (
            <details open>
              <summary>Preview activity ({browser.length})</summary>
              {job.status === 'running' && (
                <button className="btn" type="button" onClick={() => void inspect(job.id)}>
                  Refresh local frame
                </button>
              )}
              {frame && (
                <figure>
                  <img
                    src={frame.image}
                    style={{ maxWidth: '100%' }}
                    alt="Task preview at last refresh"
                  />
                  <figcaption>
                    {frame.url} · {frame.errors} console errors ·{' '}
                    {frame.paused ? 'User control' : 'Agent control'}
                  </figcaption>
                  {job.status === 'running' && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void inspect(job.id, !frame.paused)}
                    >
                      {frame.paused ? 'Return control to agent' : 'Take over preview'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      previewRevision.current++
                      setFrame(null)
                    }}
                  >
                    Hide frame
                  </button>
                  <details>
                    <summary>Recent console and requests</summary>
                    <pre>{frame.consoleLines.join('\n')}</pre>
                    <pre>{frame.network.join('\n')}</pre>
                  </details>
                </figure>
              )}
              <ol>
                {browser.map((action) => (
                  <li key={action.id}>
                    {new Date(action.at).toLocaleTimeString()} · {action.name} · {action.status}
                  </li>
                ))}
              </ol>
            </details>
          )}
          <details>
            <summary>Internal diagnostics</summary>
            <p>{job.statusText}</p>
          </details>
          {route && (
            <details className="agent-evidence">
              <summary>Routing decision</summary>
              <p>{text(route.reason)}</p>
              {decision && (
                <p>
                  {decision.policy} · {decision.basis}
                  {decision.context && ' · Resident window ' + decision.context + ' tokens'}
                </p>
              )}
              {job.timeline && (
                <p>
                  Queue {job.timeline.queueWaitMs ?? '—'} ms · Load {job.timeline.loadingMs} ms ·
                  First chunk {job.timeline.dispatchToFirstChunkMs ?? '—'} ms
                </p>
              )}
              {decision?.candidates.map((c) => (
                <p key={c.model}>
                  {c.model} · {c.locality} · {c.eligible ? 'Eligible' : 'Excluded'} · {c.reason}
                </p>
              ))}
            </details>
          )}
          {steps.length > 0 && (
            <details className="agent-evidence">
              <summary>Plan and completion criteria</summary>
              <ol>
                {steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
              {text(plan?.doneWhen) && <p>Done when: {text(plan?.doneWhen)}</p>}
            </details>
          )}
          {[...delegates.values()].map((delegation) => (
            <details className="agent-evidence agent-specialist" key={text(delegation.id)}>
              <summary>
                {text(route?.agentName) || 'Coordinator'} → {text(delegation.agentName)} ·{' '}
                {text(delegation.status)}
              </summary>
              <p>{text(delegation.goal)}</p>
              <pre>{text(delegation.result) || 'Waiting for the specialist’s result.'}</pre>
            </details>
          ))}
          {job.answer && (
            <details className="agent-evidence">
              <summary>Response</summary>
              <pre>{job.answer}</pre>
            </details>
          )}
        </>
      )}
    </section>
  )
}