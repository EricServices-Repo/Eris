import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { runWithChatActivity } from './chat-activity'
import { chatPublisher, type ChatEventTarget } from './chat-events'
import type { TaskPhaseEvent } from '../../../src/shared/task-timeline'
import { recordChatJobEvent } from './chat-job-controller'
import { logWarn } from './logger'
/** How long a stopped task may keep unwinding before the next task is admitted (#519). */
export const STOP_GRACE_MS = 15_000
type QueueState = {
  id: string
  phase: 'queued' | 'admitted'
  position: number
  blockedBy: string | null
  /** The window that submitted the task; receives its queued phase (#520). */
  owner: unknown
}
type Lane = { root: string | null; thread: string | null; readOnly: boolean }
type Entry = {
  controller: AbortController
  owner: unknown
  running: boolean
  lane: Lane
  admit: () => void
}
function conflicts(a: Lane, b: Lane) {
  if (a.root === b.root) return a.thread === b.thread || !a.readOnly || !b.readOnly
  if (!a.root || !b.root || (a.readOnly && b.readOnly)) return false
  // Canonical checkout paths can overlap when one window opens a repository subfolder.
  const [parent, child] = a.root.length < b.root.length ? [a.root, b.root] : [b.root, a.root]
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
/** FIFO admission with immediate queued cancellation and task-owned execution cleanup. */
export class ForegroundTasks {
  private tasks = new Map<string, Entry>()
  private cap = 1
  private closing = false
  /** Stopped tasks that overran the grace period and still run in the background. */
  private detached = new Map<string, Lane>()
  constructor(
    private observe?: (state: QueueState) => void,
    private phase?: (id: string, event: TaskPhaseEvent, owner: unknown) => void,
    private options: { stopGraceMs?: number; onDetached?: (id: string) => void } = {}
  ) {}
  private schedule() {
    const running = [...this.tasks].filter(([, task]) => task.running)
    const waiting: [string, Entry][] = []
    let position = 0
    for (const [id, task] of this.tasks) {
      if (task.running || task.controller.signal.aborted) continue
      // Preserve FIFO for conflicting lanes so a stream of readers cannot starve a writer.
      const blocker = [...running, ...waiting].find(([, other]) => conflicts(task.lane, other.lane))
      // Cancellation releases the global slot. A still-running writer keeps only
      // its checkout fence until its final filesystem operation settles.
      const draining = [...this.detached].find(([, lane]) =>
        lane.root && !lane.readOnly && conflicts(lane, task.lane))
      const blockedBy = blocker?.[0] ?? draining?.[0] ?? (running.length >= this.cap ? running[0]![0] : null)
      if (!blockedBy) {
        task.running = true
        running.push([id, task])
        task.admit()
      } else waiting.push([id, task])
      try {
        this.observe?.({
          id, owner: task.owner, blockedBy,
          phase: task.running ? 'admitted' : 'queued',
          position: task.running ? 0 : ++position
        })
      } catch {
        /* observers cannot own the queue */
      }
    }
  }
  async run<T>(
    id: string,
    owner: unknown,
    work: (controller: AbortController) => Promise<T>,
    lane?: Lane & { limit: number }
  ): Promise<T> {
    if (this.closing) throw new Error('Eris is closing; task was not started')
    if (this.tasks.has(id) || this.detached.has(id)) throw new Error('Task is already admitted')
    if (this.tasks.size >= 50) throw new Error('The foreground queue is full')
    const controller = new AbortController()
    if (lane && Number.isInteger(lane.limit)) this.cap = Math.max(1, Math.min(8, lane.limit))
    let admit!: () => void
    const ready = new Promise<void>((resolve) => { admit = resolve })
    if (lane?.root) {
      let root = resolve(lane.root)
      try { root = realpathSync.native(root) }
      catch { /* Missing checkouts still participate in lexical conflict checks. */ }
      lane = { ...lane, root: process.platform === 'win32' ? root.toLowerCase() : root }
    }
    this.tasks.set(id, {
      controller, owner, running: false, admit,
      lane: lane ?? { root: null, thread: null, readOnly: false }
    })
    controller.signal.addEventListener('abort', admit, { once: true })
    try {
      this.schedule()
      await ready
      controller.signal.removeEventListener('abort', admit)
      if (controller.signal.aborted)
        throw Object.assign(new Error('Queued task cancelled'), { name: 'AbortError' })
      return await this.runUntilStoppedOrDone(id, controller, () =>
        runWithChatActivity(
          id,
          (event) => this.phase?.(id, event, owner),
          () => work(controller)
        )
      )
    } finally {
      controller.signal.removeEventListener('abort', admit)
      this.tasks.delete(id)
      this.schedule()
    }
  }
  /**
   * Run admitted work. Once the task is stopped it gets `stopGraceMs` to return;
   * after that it is detached: the queue is released so the next chat can start,
   * and the work keeps unwinding in the background (#519).
   *
   * Only a stop (abort) starts the grace timer. A task that is never stopped is
   * never detached, however long it runs.
   */
  private async runUntilStoppedOrDone<T>(
    id: string,
    controller: AbortController,
    start: () => Promise<T>
  ): Promise<T> {
    const outcome = start()
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    let arm: () => void = () => {}
    const overrun = new Promise<'overrun'>((resolve) => {
      arm = () => {
        graceTimer = setTimeout(() => resolve('overrun'), this.options.stopGraceMs ?? STOP_GRACE_MS)
      }
      if (controller.signal.aborted) arm()
      else controller.signal.addEventListener('abort', arm, { once: true })
    })
    const settled = outcome.then((value) => ({ value }))
    try {
      const first = await Promise.race([settled, overrun])
      if (first !== 'overrun') return first.value
      // Stopped but not returned. Let the next task start; keep watching this one.
      this.detached.set(id, this.tasks.get(id)!.lane)
      // Both promises may still reject; they must not become unhandled rejections.
      void settled.catch(() => undefined)
      void outcome.catch(() => undefined).finally(() => {
        this.detached.delete(id)
        this.schedule()
      })
      try {
        this.options.onDetached?.(id)
      } catch {
        /* observers cannot own the queue */
      }
      throw Object.assign(new Error('Stopped. Cleanup is finishing in the background.'), {
        name: 'AbortError'
      })
    } finally {
      clearTimeout(graceTimer)
      controller.signal.removeEventListener('abort', arm)
    }
  }
  stop(id: string, owner: unknown) {
    const task = this.tasks.get(id)
    if (!task || task.owner !== owner) return false
    task.controller.abort()
    return true
  }
  close() {
    this.closing = true
    for (const task of this.tasks.values()) task.controller.abort()
  }
  get size() {
    return this.tasks.size
  }
  /** Stopped tasks still unwinding after their queue slot was released. */
  get detachedCount() {
    return this.detached.size
  }
}
const isEventTarget = (owner: unknown): owner is ChatEventTarget =>
  Boolean(owner) &&
  typeof (owner as ChatEventTarget).send === 'function' &&
  typeof (owner as ChatEventTarget).isDestroyed === 'function'

/**
 * Queue observer for the app's foreground queue. A queued task's phase goes to its
 * window so the chat shows "Queued (#n)" instead of "Working…" (#520). The admitted
 * state stays record-only: notify() re-reports the running task whenever the queue
 * changes, and sending it would flip the renderer's status back to "Starting" in
 * the middle of a run.
 */
export function publishQueueState(state: QueueState): void {
  const payload = {
    phase: state.phase,
    queuePosition: state.position,
    blockedBy: state.blockedBy,
    source: 'foreground',
    reason:
      state.phase === 'queued'
        ? 'Waiting for the previous task to finish'
        : 'Foreground execution admitted'
  }
  if (state.phase === 'queued' && state.blockedBy !== null && isEventTarget(state.owner))
    // chatPublisher records the job event itself, so the record matches the other branch.
    chatPublisher(state.id, () => state.owner as ChatEventTarget)('chat:phase', {
      requestId: state.id,
      ...payload
    })
  else recordChatJobEvent(state.id, 'chat:phase', payload)
}

export const foregroundTasks = new ForegroundTasks(
  publishQueueState,
  (id, event, owner) =>
    chatPublisher(id, () => owner as ChatEventTarget)('chat:phase', { requestId: id, ...event }),
  {
    onDetached: (id) =>
      logWarn('Stopped chat task is still unwinding; queue released', { taskId: id })
  }
)
