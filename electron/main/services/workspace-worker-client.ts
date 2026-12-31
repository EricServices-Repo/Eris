import { acquireInferenceLease } from './inference-governor'
import { Worker } from 'worker_threads'
import { join } from 'path'
import { app, utilityProcess } from 'electron'
import type { WorkspaceRequest, WorkspaceReply, WorkspaceResult } from './workspace-worker-protocol'

type Lane = 'search' | 'io' | 'index' | 'chat' | 'context'
type Pending = {
  progress?: (batch: NonNullable<WorkspaceReply['progress']>) => void
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
type Channel = {
  postMessage(message: unknown): void
  listen(reply: (value: WorkspaceReply) => void, fail: (error: Error) => void): void
  ref(): void
  unref(): void
  terminate(): Promise<number>
}

/** Context archive and journal lookups run outside the main process. Keep other lanes independent. */
function openLane(lane: Lane): Channel {
  const script = join(__dirname, 'workspace-worker.js')
  const env = {
    ...process.env,
    ERIS_RESOURCES_PATH: process.resourcesPath,
    ERIS_APP_PATH: app.getAppPath()
  }
  const exitError = (code: number) => new Error('Workspace ' + lane + ' worker exited (' + code + ')')
  if (lane !== 'context' || process.type !== 'browser') {
    const worker = new Worker(script, { env })
    return {
      postMessage: (message) => worker.postMessage(message),
      listen(reply, fail) {
        worker.on('message', reply)
        worker.on('error', fail)
        worker.on('exit', (code) => fail(exitError(code)))
      },
      ref: () => worker.ref(),
      unref: () => worker.unref(),
      terminate: () => worker.terminate()
    }
  }
  const child = utilityProcess.fork(script, [], { serviceName: 'Eris context memory', env })
  const channel: Channel = {
    postMessage: (message: unknown) => child.postMessage(message),
    listen(reply, fail) {
      child.on('message', reply)
      child.on('exit', (code) => fail(exitError(code)))
      child.on('error', (type, location) => fail(new Error(type + ' at ' + location)))
    },
    ref: () => {},
    unref: () => {},
    terminate: async () => { child.kill(); return 0 }
  }
  return channel
}

const lanes = new Map<Lane, { worker: Channel; pending: Map<number, Pending> }>()
let sequence = 0
let stopping = false
const indexAdmission = new AbortController()

/** Separate queues keep repository indexing from delaying file opens or chat saves. */
function dispatchWorkspaceRequest<T extends WorkspaceRequest>(
  request: T,
  progress?: Pending['progress']
): Promise<WorkspaceResult<T>> {
  if (stopping) return Promise.reject(new Error('Eris is shutting down'))
  const lane: Lane =
    request.type === 'grep' || request.type === 'glob'
      ? 'search'
      : request.type.startsWith('context-')
        ? 'context'
        : request.type.startsWith('chat-')
          ? 'chat'
          : request.type === 'index' || request.type === 'patch-index'
            ? 'index'
            : 'io'
  let state = lanes.get(lane)
  if (!state) {
    const worker = openLane(lane)
    const pending = new Map<number, Pending>()
    state = { worker, pending }
    lanes.set(lane, state)
    const fail = (error: Error) => {
      if (lanes.get(lane)?.worker === worker) lanes.delete(lane)
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(error)
      }
      pending.clear()
    }
    worker.listen((reply) => {
      const entry = pending.get(reply.id)
      if (!entry) return
      if (reply.progress) {
        entry.progress?.(reply.progress)
        return
      }
      pending.delete(reply.id)
      clearTimeout(entry.timer)
      if (reply.error) entry.reject(new Error(reply.error))
      else entry.resolve(reply.result)
      if (!pending.size) worker.unref()
    }, fail)
    worker.unref()
  }
  const { worker, pending } = state
  if (lane === 'search' && pending.size >= 8)
    return Promise.reject(new Error('Search queue full. Retry after pending scans finish.'))
  if (lane === 'context' && pending.size >= 64)
    return Promise.reject(new Error('Context queue full'))
  worker.ref()
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(
      () => {
        // A dead worker must not leave queued reads or writes hanging forever.
        void worker.terminate()
      },
      lane === 'index' ? 180_000 : lane === 'search' ? 20000 : 60_000
    )
    pending.set(id, { progress, resolve: resolve as (value: unknown) => void, reject, timer })
    try {
      worker.postMessage({ id, request })
    } catch (error) {
      clearTimeout(timer)
      pending.delete(id)
      if (!pending.size) worker.unref()
      reject(error)
    }
  })
}

export async function disposeWorkspaceWorkers(): Promise<void> {
  stopping = true
  indexAdmission.abort()
  await Promise.all(
    [...lanes.values()].map(async ({ worker, pending }) => {
      // Drain queued writes and close WAL files before terminating the worker.
      await new Promise<void>((resolve) => {
        const id = ++sequence
        const timer = setTimeout(resolve, 5000)
        pending.set(id, {
          resolve: () => {
            clearTimeout(timer)
            resolve()
          },
          reject: () => {
            clearTimeout(timer)
            resolve()
          },
          timer
        })
        worker.ref()
        worker.postMessage({ id, request: { type: 'shutdown' } })
      })
      await worker.terminate()
    })
  )
  lanes.clear()
}

/** Index memory is accounted by the main process, not an isolated worker copy of the governor. */
export async function workspaceRequest<T extends WorkspaceRequest>(
  request: T,
  progress?: Pending['progress']
): Promise<WorkspaceResult<T>> {
  if (request.type !== 'index' && request.type !== 'patch-index')
    return dispatchWorkspaceRequest(request, progress)
  if (stopping) throw new Error('Eris is shutting down')
  const lease = await acquireInferenceLease({
    workload: 'index',
    signal: indexAdmission.signal,
    requestedBytes: 64 * 1024 ** 2,
    gpu: false,
    owner: 'workspace-index',
    priority: 1
  })
  try {
    return await dispatchWorkspaceRequest(request)
  } finally {
    lease.release()
  }
}
