import { displayModelRef } from '@/shared/legacy-model-ref'
import { chatRestoreAction } from '@/shared/chat-jobs'
import { CONNECT_MODEL_MESSAGE } from '@/shared/model-setup'
import { taskActionSummary } from '@/shared/task-contract'
import { taskPhaseLabels } from '@/shared/task-timeline'
import { imagePromptFromCommand, type GeneratedImageAsset } from '@/shared/image-generation'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type {
  AppSettings,
  ChatDelegation,
  ChatIntent,
  ChatThread,
  ChatMessage,
  ChatPromptInput,
  ModelInfo,
  SkillRecord
} from '@/shared/settings-schema'
import { PendingStream, RequestLifecycle, reduceRequestStream, requestStream } from '@/shared/request-stream'
import { finalizePostedAnswer, upsertTerminalReply } from '@/shared/posted-answer'
import type { OpenTab } from '@/features/editor/EditorArea'
import type {
  ActiveSkillRef,
  ChatAttachment,
  ChatMode,
  PendingCommandApproval,
  PendingUserQuestion
} from '@/features/chat/ChatPanel'
import type { PendingDiff } from '@/features/chat/DiffReview'
import { joinWorkspacePath, pathBasename } from '@/shared/paths'
import type { RightPanel } from './useLayout'
import { uid } from './uid'
import {
  chatStream,
  setReasoningBuffer,
  setThinkingBuffer,
  setAnswerBuffer,
  setToolActivity,
  setAgentStatus
} from '@/state/chat-stream'
import { snapshotTab } from '@/state/documents'
import { mergeChatTail } from '@/shared/chat-pages'
import { nextQueueAction, type QueuedChatDraft, type QueuePause } from '@/shared/chat-queue'

function latestUserMessageId(messages: readonly ChatMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i]?.role === 'user') return messages[i]?.id
  return undefined
}

export type ToolActivityItem = {
  id: string
  name: string
  path?: string
  status: 'running' | 'ok' | 'error'
  effect?: 'read' | 'workspace' | 'external' | 'command' | 'orchestration'
  changedResources?: string[]
  durationMs?: number
  failure?: { code: string; retryable: boolean }
  detail: string
}

export type UseChatSessionDeps = {
  settings: AppSettings | null
  settingsRef: MutableRefObject<AppSettings | null>
  selectedModel: string
  selectedAgentId: string | 'auto'
  /** In-memory catalog from useModels — avoids modelsStatus IPC on every send. */
  models: ModelInfo[]
  setComposerReady: Dispatch<SetStateAction<boolean>>
  setOllamaOk: Dispatch<SetStateAction<boolean>>
  skills: SkillRecord[]
  refreshSkills: () => Promise<void>
  setActiveSkills: Dispatch<SetStateAction<ActiveSkillRef[]>>
  activeThread: ChatThread | null
  setActiveThread: Dispatch<SetStateAction<ChatThread | null>>
  activeThreadRef: MutableRefObject<ChatThread | null>
  setThreads: Dispatch<SetStateAction<ChatThread[]>>
  refreshChats: (preferredId?: string | null) => Promise<void>
  workspacePath: string | null
  tabsRef: MutableRefObject<OpenTab[]>
  setTabs: Dispatch<SetStateAction<OpenTab[]>>
  activeFile: string | null
  setActiveFile: Dispatch<SetStateAction<string | null>>
  openFile: (path: string, line?: number) => Promise<void>
  setRightPanel: Dispatch<SetStateAction<RightPanel>>
  setRightCollapsed: Dispatch<SetStateAction<boolean>>
  appendTerminal: (text: string) => void
}

export function useChatSession({
  settings,
  settingsRef,
  selectedModel,
  selectedAgentId,
  models,
  setComposerReady,
  setOllamaOk,
  skills,
  refreshSkills,
  setActiveSkills,
  activeThread,
  setActiveThread,
  activeThreadRef,
  setThreads,
  refreshChats,
  workspacePath,
  tabsRef,
  setTabs,
  activeFile,
  setActiveFile,
  openFile,
  setRightPanel,
  setRightCollapsed,
  appendTerminal
}: UseChatSessionDeps) {
  const [streaming, setStreaming] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)
  const [blockedRetry, setBlockedRetry] = useState<{ threadId: string; reason: 'model-not-using-tools' | 'empty-responses' } | null>(null)
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [routeLabel, setRouteLabel] = useState<string | null>(null)
  const [delegations, setDelegations] = useState<ChatDelegation[]>([])
  const delegationsRef = useRef<ChatDelegation[]>([])
  const [pendingApprovals, setPendingApprovals] = useState<PendingCommandApproval[]>([])
  const pendingApproval = pendingApprovals[0]
    ? { ...pendingApprovals[0], queuedCount: pendingApprovals.length }
    : null
  const [pendingQuestion, setPendingQuestion] = useState<PendingUserQuestion | null>(null)
  const [memoryNotice, setMemoryNotice] = useState<{
    kind: 'updated' | 'proposal'
    preview: string
    note?: string
    summary?: string
  } | null>(null)
  const [liveSessionSteps, setLiveSessionSteps] = useState<
    Array<{ step: number; summary: string; opThrough: number }>
  >([])
  const lastTurnRef = useRef<{
    messageId: string
    threadId: string
    workspacePath: string | null
    model: string
    prompt: ChatPromptInput
    intent: ChatIntent
    agentId: string
  } | null>(null)
  const [chatMode, setChatMode] = useState<ChatMode>('agent')
  const mode = chatMode === 'ask' || chatMode === 'answer' ? 'ask' : 'agent'
  const action = chatMode === 'ask' ? 'inspect' : chatMode === 'agent' ? undefined : chatMode
  const [queuedDrafts, setQueuedDrafts] = useState<QueuedChatDraft[]>([])
  const queueScopeRef = useRef({ workspacePath, threadId: activeThread?.id })
  queueScopeRef.current = { workspacePath, threadId: activeThread?.id }
  const messageQueue = queuedDrafts.filter((item) =>
    item.workspacePath === workspacePath && item.threadId === activeThread?.id
  )
  const [pendingDiffs, setPendingDiffs] = useState<PendingDiff[]>([])
  const pendingDiffsRef = useRef(pendingDiffs)
  pendingDiffsRef.current = pendingDiffs
  const [activeCheckpointId, setActiveCheckpointId] = useState<string | null>(null)
  const lookupStream = useRef<PendingStream | null>(null)
  const lifecycle = useRef(new RequestLifecycle())
  const typedPhaseRequestRef = useRef<string | null>(null)
  const currentPhaseRef = useRef<string>('')
  const currentStatusRef = useRef('')
  const lastToolRef = useRef('')
  const requestIdRef = useRef<string | null>(null)
  /** Survives Stop so late chat:done/error still match the turn we aborted. */
  const lastRequestIdRef = useRef<string | null>(null)
  const requestThreadIdRef = useRef<string | null>(null)
  const recentRequestsRef = useRef(new Map<string, { threadId: string; workspacePath: string | null }>())
  const requestWorkspacePathRef = useRef<string | null>(null)
  const stream = useRef(requestStream(null))
  const imageAssetsRef = useRef<GeneratedImageAsset[]>([])
  const directImageRequestRef = useRef<string | null>(null)
  const routeMetaRef = useRef<{ agentId?: string; agentName?: string; model?: string; modelDetails?: string }>({})
  const taskSummaryRef = useRef<string | null>(null)
  const paintRaf = useRef(0)
  /** Set when user clicks Stop — unlock UI immediately and skip queue drain. */
  const userStoppedRef = useRef(false)
  /** The last reply ended with chat:error; the queue waits for "Send next" (#521). */
  const lastTerminalWasErrorRef = useRef(false)
  /** Why queued messages are not being sent automatically, if they are not (#521). */
  const [queuePaused, setQueuePaused] = useState<QueuePause>(null)
  const changedFiles = useRef(new Set<string>())

  const selectedLocalModelReady =
    selectedModel.startsWith('local:') &&
    models.some((model) => model.name === selectedModel && model.ready === true)

  // A renderer reload should reconnect to the active main-process job instead of
  // presenting a manual recovery banner or silently losing its progress.
  useEffect(() => {
    let cancelled = false
    const selectedThread = activeThread?.id ?? null
    if (requestThreadIdRef.current !== selectedThread || requestWorkspacePathRef.current !== workspacePath) {
      requestIdRef.current = null
      lastRequestIdRef.current = null
      stream.current = requestStream(null)
      typedPhaseRequestRef.current = null
      currentPhaseRef.current = ''
      currentStatusRef.current = ''
      lastToolRef.current = ''
      routeMetaRef.current = {}
      taskSummaryRef.current = null
      changedFiles.current.clear()
      imageAssetsRef.current = []
      delegationsRef.current = []
      setDelegations([])
      setRouteLabel(null)
      setLiveSessionSteps([])
      setAgentStatus(null)
      setChatError(null)
      setPendingQuestion(null)
      setPendingApprovals((current) => current.filter((approval) => approval.kind === 'mcp'))
      setToolActivity([])
      setPendingDiffs([])
      setActiveCheckpointId(null)
      setAnswerBuffer('')
      setThinkingBuffer('')
      setReasoningBuffer('')
      setStreaming(false)
    }
    const pending = new PendingStream()
    lookupStream.current = pending
    const lastIdAtLookup = lastRequestIdRef.current
    void window.ide
      .getLatestChatJob(selectedThread)
      .then(async (job) => {
        if (lookupStream.current === pending) lookupStream.current = null
        if (cancelled || !job || (activeThreadRef.current?.id ?? null) !== selectedThread) return
        const action = chatRestoreAction(job, { threadId: selectedThread, workspacePath }, {
          activeId: requestIdRef.current,
          lastIdAtLookup,
          lastId: lastRequestIdRef.current,
          terminal: lifecycle.current.get(job.id)?.stage === 'terminal'
        })
        if (action === 'ignore') return
        if (job.persistenceError) setChatError(job.persistenceError)
        if (action === 'refresh' || (job.status !== 'running' && job.status !== 'queued')) {
          lifecycle.current.advance(job.id, 'terminal')
          if (
            job.threadId &&
            !activeThreadRef.current?.messages.some(
              (message) => message.id === `${job.id}:assistant`
            )
          ) {
            // Only the host can commit a reply. A streamed answer lacks the
            // terminal evidence and may already have been removed by a rewind.
            const saved = await window.ide.getChat(job.threadId)
            if (saved && !cancelled && activeThreadRef.current?.id === saved.id &&
                !requestIdRef.current && lastRequestIdRef.current === lastIdAtLookup &&
                saved.messages.some(message => message.id === job.id + ':assistant')) {
              const merged = mergeChatTail(activeThreadRef.current, saved)
              activeThreadRef.current = merged
              setActiveThread(merged)
            }
          }
          return
        }
        if (job.timeline) lifecycle.current.phase(job.id, job.timeline.current.phase, job.cursor)
        else lifecycle.current.advance(job.id, job.status, job.cursor)
        const restoredPhase = lifecycle.current.get(job.id)?.phase
        if (restoredPhase) {
          typedPhaseRequestRef.current = job.id
          currentPhaseRef.current = restoredPhase
        }
        if (job.interactions) {
          setPendingApprovals(job.interactions.approvals)
          const question = job.interactions.questions[0]
          if (question) setPendingQuestion(question)
        }
        requestIdRef.current = job.id
        lastRequestIdRef.current = job.id
        requestThreadIdRef.current = job.threadId
        if (job.threadId) recentRequestsRef.current.set(job.id, { threadId: job.threadId, workspacePath: job.workspacePath })
        requestWorkspacePathRef.current = job.workspacePath
        stream.current = pending.restore(job.id, job.answer, job.streamSequence)
        const restoredTools = new Map<string, ToolActivityItem>()
        const restoredDiffs = new Map<string, PendingDiff>()
        let restoredCheckpoint: string | null = null
        for (const event of job.events) {
          if (event.channel === 'chat:tool' && event.payload.tool) {
            const tool = event.payload.tool as ToolActivityItem
            if (typeof tool.id === 'string') restoredTools.set(tool.id, tool)
          } else if (event.channel === 'chat:diff' && event.payload.diff) {
            const diff = event.payload.diff as {
              checkpointId: string
              opIndex: number
              path: string
              before: string | null
              after: string
              op: PendingDiff['op']
            }
            if (typeof diff.path === 'string' && typeof diff.checkpointId === 'string') {
              restoredCheckpoint = diff.checkpointId
              restoredDiffs.set(`${diff.checkpointId}:${diff.opIndex}:${diff.path}`, {
                id: `${job.id}:${diff.opIndex}:${diff.path}`,
                checkpointId: diff.checkpointId,
                opIndex: diff.opIndex,
                path: diff.path,
                before: diff.before,
                after: diff.after,
                op: diff.op,
                status: 'pending'
              })
            }
          } else if (event.channel === 'chat:checkpoint') {
            const checkpointId = event.payload.checkpointId
            if (typeof checkpointId === 'string') restoredCheckpoint = checkpointId
          } else if (event.channel === 'chat:model') {
            const model = event.payload.model
            if (typeof model === 'string') routeMetaRef.current.model = model
          } else if (event.channel === 'chat:routed') {
            const { agentId, agentName, model } = event.payload
            if (typeof agentId === 'string') routeMetaRef.current.agentId = agentId
            if (typeof agentName === 'string') routeMetaRef.current.agentName = agentName
            if (typeof model === 'string') routeMetaRef.current.model = model
          }
        }
        setToolActivity([...restoredTools.values()])
        setPendingDiffs([...restoredDiffs.values()])
        setActiveCheckpointId(restoredCheckpoint)
        setAnswerBuffer(stream.current.answer)
        setThinkingBuffer(stream.current.thinking)
        setReasoningBuffer(stream.current.reasoning)
        setAgentStatus(
          restoredPhase ? taskPhaseLabels[restoredPhase] : job.statusText || 'Working…'
        )
        setStreaming(true)
        // Install the snapshot before awaiting receipts. Live updates can now
        // advance any field without an older snapshot replacing it afterwards.
        for (const checkpointId of new Set([...restoredDiffs.values()].map(d => d.checkpointId))) {
          const receipts = await window.ide.checkpointReview(checkpointId).catch((error) => {
            if (!cancelled && requestIdRef.current === job.id) setChatError(String(error))
            return []
          })
          if (cancelled || requestIdRef.current !== job.id) return
          setPendingDiffs(current => current.map(diff => {
            if (diff.checkpointId !== checkpointId || diff.status !== 'pending' ||
                restoredDiffs.get(`${checkpointId}:${diff.opIndex}:${diff.path}`) !== diff) return diff
            const receipt = receipts.find(r => r.opIndex === diff.opIndex)
            return receipt ? {
              ...diff,
              status: receipt.status === 'conflicted' ? 'pending' : receipt.status,
              conflict: receipt.reason
            } : diff
          }))
        }
      })
      .catch(() => { if (lookupStream.current === pending) lookupStream.current = null })
    return () => {
      if (lookupStream.current === pending) lookupStream.current = null
      cancelled = true
    }
  }, [activeThread?.id, activeThreadRef, setActiveThread, settingsRef, workspacePath])

  useEffect(() => {
    if (streaming || !selectedLocalModelReady) return
    const timer = window.setTimeout(() => {
      void window.ide.warmLocalModel(selectedModel)
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [selectedModel, selectedLocalModelReady, streaming])

  const stopChat = useCallback(() => {
    userStoppedRef.current = true
    setStreaming(false)
    setAgentStatus(null)
    setPendingQuestion(null)
    lastRequestIdRef.current = requestIdRef.current
    requestIdRef.current = null
    // Keep thinking/answer buffers visible until done flushes the partial reply.
    if (directImageRequestRef.current)
      void window.ide.cancelImageGeneration(directImageRequestRef.current)
    void window.ide.stopChat(lastRequestIdRef.current ?? undefined)
  }, [])

  const schedulePaint = useCallback(() => {
    if (paintRaf.current) return
    paintRaf.current = requestAnimationFrame(() => {
      paintRaf.current = 0
      chatStream.set((previous) => ({
        ...previous,
        thinkingBuffer: stream.current.thinking,
        reasoningBuffer: stream.current.reasoning,
        answerBuffer: stream.current.answer
      }))
    })
  }, [])

  const newChat = useCallback(async () => {
    const model = selectedModel || settings?.models.defaultModel || ''
    const thread = await window.ide.createChat(model)
    await refreshChats(thread.id)
  }, [selectedModel, settings, refreshChats])

  const addAttachments = useCallback((files: ChatAttachment[]) => {
    setAttachments((prev) => {
      const next = [...prev]
      for (const file of files) {
        if (!next.some((a) => a.path === file.path)) next.push(file)
      }
      return next
    })
  }, [])

  const importFiles = useCallback(async () => {
    const paths = await window.ide.pickFiles()
    addAttachments(
      paths.map((path) => ({
        path,
        name: pathBasename(path)
      }))
    )
  }, [addAttachments])

  const sendMessage = useCallback(
    async (
      text: string,
      files: ChatAttachment[],
      skillIds: string[] = [],
      opts?: {
        forceRoute?: 'tools' | 'answer'
        thread?: ChatThread
        retry?: { prompt: ChatPromptInput; model: string }
        agentId?: string
        queued?: QueuedChatDraft
      }
    ) => {
      if (streaming) return
      if (!settings) {
        setChatError('Settings are still loading. Wait a moment and try again.')
        return
      }
      setChatError(null)
      taskSummaryRef.current = null
      setBlockedRetry(null)
      setQueuePaused(null)
      lastTerminalWasErrorRef.current = false
      changedFiles.current.clear()
      imageAssetsRef.current = []
      setThinkingBuffer('')
      setReasoningBuffer('')
      setAnswerBuffer('')
      setToolActivity([])
      delegationsRef.current = []
      setDelegations([])
      setPendingQuestion(null)
      setLiveSessionSteps([])
      // Paint Working immediately — don't wait on status/plan probes for first UI feedback.
      setAgentStatus('Working…')
      setStreaming(true)
      if (mode === 'agent') {
        setPendingDiffs([])
        setActiveCheckpointId(null)
      }

      const requestId = opts?.queued?.requestId ?? uid()
      currentPhaseRef.current = ''
      currentStatusRef.current = ''
      lastToolRef.current = ''
      requestIdRef.current = requestId
      stream.current = requestStream(requestId)
      lifecycle.current.advance(requestId, 'queued')
      requestThreadIdRef.current = null
      requestWorkspacePathRef.current = workspacePath
      lastRequestIdRef.current = requestId
      userStoppedRef.current = false

      try {
        const imagePrompt = imagePromptFromCommand(text)
        if (imagePrompt !== null) {
          if (!imagePrompt) throw new Error('Use /image followed by a description of the image.')
          if (files.length || skillIds.length)
            throw new Error(
              '/image currently accepts a text prompt. Remove attachments and skills to generate an image.'
            )
          let thread = opts?.thread ?? activeThread
          if (!thread)
            thread = await window.ide.createChat(selectedModel || settings.models.defaultModel)
          requestThreadIdRef.current = thread.id
          const userSaved = await window.ide.appendChatMessage(
            thread.id,
            {
              id: uid(),
              role: 'user',
              content: text,
              createdAt: Date.now()
            },
            undefined,
            workspacePath
          )
          setActiveThread(userSaved)
          activeThreadRef.current = userSaved
          setThreads((previous) => [
            userSaved,
            ...previous.filter((item) => item.id !== userSaved.id)
          ])
          setAttachments([])
          setActiveSkills([])
          setRouteLabel('Image generation')
          setAgentStatus('Generating image…')
          directImageRequestRef.current = requestId
          try {
            // Stop may have been clicked while the user message was being saved.
            if (userStoppedRef.current) return
            const result = await window.ide.generateImage({ requestId, prompt: imagePrompt })
            if (!result.ok) {
              if (!result.aborted) throw new Error(result.error)
              return
            }
            const saved = await window.ide.appendChatMessage(
              thread.id,
              {
                id: `${requestId}:assistant`,
                role: 'assistant',
                content: 'Generated image.',
                assets: [result.asset],
                model: result.asset.model,
                agentName: 'Image generation',
                createdAt: Date.now()
              },
              undefined,
              workspacePath
            )
            if (activeThreadRef.current?.id === saved.id) {
              const merged = mergeChatTail(activeThreadRef.current, saved)
              setActiveThread(merged)
              activeThreadRef.current = merged
            }
            setThreads((previous) => [saved, ...previous.filter((item) => item.id !== saved.id)])
          } finally {
            if (directImageRequestRef.current === requestId) directImageRequestRef.current = null
            if (requestIdRef.current === requestId || lastRequestIdRef.current === requestId) {
              requestIdRef.current = null
              setStreaming(false)
              setAgentStatus(null)
            }
          }
          return
        }
        // Prefer in-memory catalog from boot/refresh — no modelsStatus IPC on the hot path.
        let catalog = models
        if (catalog.length === 0) {
          const status = await window.ide.modelsStatus()
          catalog = status.models
        }
        const localReady = catalog.some((m) => m.source === 'local' && m.ready)
        const hasConnection = catalog.some((m) => m.source === 'connection' && m.ready)
        setComposerReady(localReady)
        setOllamaOk(localReady || hasConnection)
        if (!localReady && !hasConnection) {
          throw new Error(CONNECT_MODEL_MESSAGE)
        }

        if (opts?.queued && (queueScopeRef.current.workspacePath !== opts.queued.workspacePath ||
            queueScopeRef.current.threadId !== opts.queued.threadId))
          throw new Error('Return to the original chat to send this queued message.')
        let thread = opts?.thread ?? activeThread
        if (!thread) {
          thread = await window.ide.createChat(
            selectedModel || settings.models.defaultModel || 'auto'
          )
          setActiveThread(thread)
          setThreads((prev) => [thread!, ...prev.filter((t) => t.id !== thread!.id)])
        }
        requestThreadIdRef.current = thread.id
        recentRequestsRef.current.set(requestId, { threadId: thread.id, workspacePath })
        if (recentRequestsRef.current.size > 20)
          recentRequestsRef.current.delete(recentRequestsRef.current.keys().next().value!)

        const selected = selectedModel || settings.models.defaultModel || 'auto'
        const runModel = opts?.retry?.model ?? selected
        const original = opts?.retry?.prompt ?? opts?.queued?.prompt
        const runMode = original?.mode ?? mode
        const runAgentId = opts?.agentId ?? opts?.retry?.prompt.agentId ?? selectedAgentId
        setRouteLabel('Resolving task and project…')
        routeMetaRef.current = {
          agentId: selectedAgentId,
          agentName: 'Resolving…',
          model: selected
        }

        const selectedTab = tabsRef.current.find((t) => t.path === activeFile)
        const openTab =
          selectedTab && selectedTab.loaded !== false ? snapshotTab(selectedTab) : undefined

        const skillNames = skillIds
          .map((id) => skills.find((s) => s.id === id)?.name || id)
          .filter(Boolean)
        const extras = [
          files.length > 0 ? `Attached: ${files.map((f) => f.name).join(', ')}` : '',
          skillNames.length > 0 ? `Skills: ${skillNames.join(', ')}` : ''
        ].filter(Boolean)
        const displayContent =
          opts?.retry?.prompt.displayContent ??
          (extras.length > 0 ? `${text}\n\n${extras.join('\n')}` : text)

        const userMsg = {
          id: `${requestId}:user`,
          role: 'user' as const,
          content: displayContent,
          createdAt: Date.now()
        }
        const withUser: ChatThread = {
          ...thread,
          model: runModel,
          messages: [...thread.messages.filter((message) => message.id !== userMsg.id), userMsg]
        }
        // Optimistic paint + persist in parallel with stream start.
        setActiveThread(withUser)
        activeThreadRef.current = withUser
        setThreads((prev) => [withUser, ...prev.filter((t) => t.id !== withUser.id)])
        setAttachments([])
        setActiveSkills([])
        if (!opts?.queued) void window.ide
          .appendChatMessage(thread.id, userMsg, runModel, workspacePath)
          .then((saved) => {
            if (requestIdRef.current !== requestId && lastRequestIdRef.current !== requestId) return
            if (activeThreadRef.current?.id === saved.id) {
              const merged = mergeChatTail(activeThreadRef.current, saved)
              setActiveThread(merged)
              activeThreadRef.current = merged
            }
            setThreads((prev) => [saved, ...prev.filter((t) => t.id !== saved.id)])
          })
          .catch((error) => setChatError(`Could not save your message: ${String(error)}`))

        setThinkingBuffer('')
        setReasoningBuffer('')
        setAnswerBuffer('')

        const prompt: ChatPromptInput = {
          ...(opts?.retry?.prompt ?? {
            text,
            displayContent,
            skillIds,
            openFile: openTab
              ? { path: openTab.path, language: openTab.language, content: openTab.content }
              : null,
            attachments: files.map((f) => {
              const tab = tabsRef.current.find((t) => t.path === f.path)
              const open = tab && tab.loaded !== false ? snapshotTab(tab) : undefined
              return open
                ? { path: f.path, name: f.name, language: open.language, content: open.content }
                : { path: f.path, name: f.name }
            }),
            history: []
          }),
          mode: runMode,
          action: original ? original.action : action,
          agentId: runAgentId,
          threadId: thread.id
        }
        lastTurnRef.current = {
          messageId: userMsg.id,
          threadId: thread.id,
          workspacePath,
          model: runModel,
          prompt,
          intent: 'answer',
          agentId: runAgentId
        }
        const ok = await window.ide.streamChat(opts?.queued
          ? { ...opts.queued, queueResume: true }
          : {
          requestId,
          model: runModel,
          agentId: runAgentId === 'auto' ? undefined : runAgentId,
          mode: runMode,
          forceRoute: prompt.action === 'answer' ? 'answer' : opts?.forceRoute,
          preserveModelSelection: opts?.retry !== undefined,
          workspacePath,
          threadId: thread.id,
          prompt
        })
        if (!ok && opts?.queued) setQueuePaused('error')
        if (!ok && requestIdRef.current === requestId) {
          setStreaming(false)
          setAgentStatus(null)
          requestIdRef.current = null
          setChatError(
            (prev) => prev || 'Chat failed — check Settings → Models (see logs for details)'
          )
        }
      } catch (err) {
        if (lastRequestIdRef.current !== requestId) return
        setStreaming(false)
        setAgentStatus(null)
        requestIdRef.current = null
        if (opts?.queued) setQueuePaused('error')
        setChatError(err instanceof Error ? err.message : 'Chat failed')
      }
    },
    [
      settings,
      activeThread,
      selectedModel,
      selectedAgentId,
      models,
      tabsRef,
      activeFile,
      streaming,
      skills,
      chatMode,
      setComposerReady,
      setOllamaOk,
      setActiveThread,
      activeThreadRef,
      setThreads,
      setActiveSkills,
      workspacePath
    ]
  )

  const rerouteLast = useCallback(
    async (choice: { route?: 'tools' | 'answer'; agentId?: string; model?: string }) => {
      const thread = activeThreadRef.current
      const original = lastTurnRef.current
      if (
        !thread ||
        streaming ||
        !original ||
        original.threadId !== thread.id ||
        original.workspacePath !== workspacePath ||
        latestUserMessageId(thread.messages) !== original.messageId
      )
        return
      if (choice.route)
        void window.ide.recordRoutingFeedback({
          text: original.prompt.text,
          from: original.intent,
          to: choice.route,
          agentId: original.agentId
        })
      // Append a new attempt. The prior transcript, evidence and checkpoint receipts
      // must survive a retry, including runs that already changed files.
      await sendMessage(original.prompt.text, [], [], {
        forceRoute: choice.route,
        agentId: choice.agentId,
        retry: { prompt: original.prompt, model: choice.model || original.model },
        thread
      })
    },
    [sendMessage, streaming, activeThreadRef, workspacePath]
  )

  const queueThreadId = activeThread?.id
  useEffect(() => {
    let current = true
    setQueuedDrafts([])
    setQueuePaused(null)
    if (queueThreadId) {
      void window.ide.listQueuedChat(workspacePath, queueThreadId).then((drafts) => {
        if (!current) return
        setQueuedDrafts(drafts)
        if (drafts.length) setQueuePaused('deferred')
      }).catch((error) => {
        if (current) setChatError(String(error))
      })
    }
    return () => { current = false }
  }, [queueThreadId, workspacePath])

  const enqueueMessage = useCallback(async (text: string, files: ChatAttachment[], skillIds: string[]) => {
    const threadId = activeThreadRef.current?.id
    if (!threadId || imagePromptFromCommand(text) !== null) {
      setChatError('Open a chat to queue a text message. Send image requests when the chat is idle.')
      return false
    }
    const draft: QueuedChatDraft = {
      requestId: uid(),
      threadId,
      workspacePath,
      model: selectedModel || settings?.models.defaultModel || 'auto',
      agentId: selectedAgentId,
      mode,
      prompt: {
        threadId, text, mode, action, agentId: selectedAgentId, skillIds, history: [],
        attachments: files.map((file) => {
          const tab = tabsRef.current.find((entry) => entry.path === file.path)
          const open = tab && tab.loaded !== false ? snapshotTab(tab) : undefined
          return open ? { ...file, language: open.language, content: open.content } : file
        })
      }
    }
    try {
      await window.ide.saveQueuedChat(draft)
      const scope = queueScopeRef.current
      if (scope.workspacePath === workspacePath && scope.threadId === threadId)
        setQueuedDrafts((prior) => [...prior, draft])
      return true
    } catch (error) {
      setChatError(String(error))
      return false
    }
  }, [activeThreadRef, workspacePath, selectedModel, settings, selectedAgentId, chatMode, tabsRef])

  const removeQueuedMessage = useCallback(async (requestId: string) => {
    if (!queueThreadId) return
    try {
      await window.ide.removeQueuedChat(workspacePath, queueThreadId, requestId)
      setQueuedDrafts((prior) => prior.filter((item) => item.requestId !== requestId))
    } catch (error) {
      setChatError(String(error))
    }
  }, [queueThreadId, workspacePath])

  useEffect(() => window.ide.onChatAccepted(({ requestId }) => {
    setQueuedDrafts((prior) => prior.filter((item) => item.requestId !== requestId))
  }), [])

  const next = messageQueue[0]
  const resumeQueue = useCallback(() => {
    const thread = activeThreadRef.current
    if (!next || streaming || thread?.id !== next.threadId || workspacePath !== next.workspacePath) return
    void sendMessage(next.prompt.text, [], [], {
      thread,
      queued: next,
      retry: { model: next.model, prompt: next.prompt }
    })
  }, [next, streaming, workspacePath, activeThreadRef, sendMessage])

  const wasStreamingRef = useRef(false)
  useEffect(() => {
    const justFinished = wasStreamingRef.current && !streaming
    wasStreamingRef.current = streaming
    if (!justFinished || requestThreadIdRef.current !== queueThreadId ||
        requestWorkspacePathRef.current !== workspacePath || queuePaused !== null) return
    const action = nextQueueAction({
      stopped: userStoppedRef.current,
      errored: lastTerminalWasErrorRef.current,
      queued: next ? 1 : 0
    })
    if (action === 'pause-stopped') setQueuePaused('stopped')
    else if (action === 'pause-error') setQueuePaused('error')
    else if (action === 'drain') resumeQueue()
  }, [streaming, queueThreadId, workspacePath, queuePaused, next, resumeQueue])

  useEffect(() => {
    if (!next) setQueuePaused(null)
  }, [next])

  useEffect(() => {
    const offAsset = window.ide.onChatAsset(({ requestId, asset }) => {
      if (requestId !== requestIdRef.current) return
      if (!imageAssetsRef.current.some((item) => item.id === asset.id))
        imageAssetsRef.current.push(asset)
    })
    const offImageProgress = window.ide.onImageProgress(({ requestId, stage, detail }) => {
      if (requestId !== requestIdRef.current) return
      setAgentStatus(
        detail ??
          (stage === 'saving'
            ? 'Saving image…'
            : stage === 'complete'
              ? 'Image ready'
              : 'Generating image…')
      )
    })
    const receive = (type: 'thinking' | 'reasoning' | 'answer') =>
      (event: { requestId: string; chunk: string; replace?: boolean; streamSequence?: number }) => {
        if (event.requestId !== requestIdRef.current) {
          lookupStream.current?.record({ ...event, type })
          return
        }
        const next = reduceRequestStream(stream.current, { ...event, type })
        if (next === stream.current) return
        stream.current = next
        if (type === 'answer') lifecycle.current.advance(event.requestId, 'partial')
        schedulePaint()
      }
    const offThinking = window.ide.onChatThinking(receive('thinking'))
    const offReasoning = window.ide.onChatReasoning(receive('reasoning'))
    const offAnswer = window.ide.onChatAnswer(receive('answer'))
    const offRouted = window.ide.onChatRouted(
      ({
        requestId,
        agentId,
        agentName,
        model,
        reason,
        toolsModel,
        task,
        intent,
        modelSelection,
        modelDetails
      }) => {
        if (requestId !== requestIdRef.current) return
        routeMetaRef.current = { agentId, agentName, model, modelDetails }
        if (lastTurnRef.current && intent)
          lastTurnRef.current = {
            ...lastTurnRef.current,
            intent: intent as ChatIntent,
            model: modelSelection || lastTurnRef.current.model,
            agentId: agentId ?? ''
          }
        if (task) {
          taskSummaryRef.current = taskActionSummary(task)
          setRouteLabel(`${taskSummaryRef.current} · ${model}${modelDetails ? ` · ${modelDetails}` : ''}`)
        }
        else if (reason) setRouteLabel(reason)
        else if (agentName) {
          const tools =
            toolsModel && toolsModel !== model ? ` → ${displayModelRef(toolsModel)}` : ''
          setRouteLabel(`${agentName} · ${displayModelRef(model)}${tools}`)
        }
      }
    )
    const offDelegation = window.ide.onChatDelegation(({ requestId, delegation }) => {
      if (requestId !== requestIdRef.current) return
      const prev = delegationsRef.current
      const idx = prev.findIndex((item) => item.id === delegation.id)
      const next =
        idx < 0 ? [...prev, delegation] : prev.map((item, i) => (i === idx ? delegation : item))
      delegationsRef.current = next
      setDelegations(next)
    })
    const offTool = window.ide.onChatTool(({ requestId, tool, revision }) => {
      if (requestId !== requestIdRef.current || !lifecycle.current.observe(requestId, revision)) return
      if (tool.status !== 'running') {
        lastToolRef.current = `${tool.name}${tool.path ? ` ${tool.path}` : ''}`
      }
      if (tool.status === 'ok' && tool.effect === 'workspace') {
        for (const path of tool.changedResources?.length
          ? tool.changedResources
          : tool.path
            ? [tool.path]
            : [])
          changedFiles.current.add(path.replace(/\\/g, '/'))
      }
      setToolActivity((prev) => {
        const idx = prev.findIndex((t) => t.id === tool.id)
        if (idx < 0) return [...prev, tool]
        const next = [...prev]
        next[idx] = tool
        return next
      })
    })
    const offDiff = window.ide.onChatDiff(({ requestId, diff, replayed, revision }) => {
      if (requestId !== requestIdRef.current || !lifecycle.current.observe(requestId, revision)) return
      for (const path of diff.path.split(' → ')) changedFiles.current.add(path.replace(/\\/g, '/'))
      setActiveCheckpointId(diff.checkpointId)
      const autoKeep = Boolean(settingsRef.current?.agent.autoKeepDiffs)
      // Auto-keep: skip review UI entirely (edits are already on disk).
      if (autoKeep && !replayed) {
        void window.ide
          .decideCheckpointReview({
            checkpointId: diff.checkpointId,
            opIndices: [diff.opIndex],
            decision: 'keep'
          })
          .catch((error) => {
            if (requestId === requestIdRef.current) setChatError(String(error))
          })
        return
      }
      setPendingDiffs((prev) => {
        if (prev.some((d) => d.checkpointId === diff.checkpointId && d.opIndex === diff.opIndex))
          return prev
        return [...prev, { id: uid(), ...diff, status: 'pending' }]
      })
      void window.ide
        .checkpointReview(diff.checkpointId)
        .then((receipts) => {
          if (requestId !== requestIdRef.current) return
          const receipt = receipts.find((item) => item.opIndex === diff.opIndex)
          if (!receipt) return
          setPendingDiffs((prev) =>
            prev.map((item) =>
              item.checkpointId === diff.checkpointId &&
              item.opIndex === diff.opIndex &&
              item.status === 'pending'
                ? {
                    ...item,
                    status: receipt.status === 'conflicted' ? 'pending' : receipt.status,
                    conflict: receipt.reason
                  }
                : item
            )
          )
        })
        .catch((error) => {
          if (requestId === requestIdRef.current) setChatError(String(error))
        })
      if (!replayed && workspacePath && diff.op !== 'binary') {
        void openFile(joinWorkspacePath(workspacePath, diff.path)).catch(() => undefined)
      }
    })
    const offCheckpoint = window.ide.onChatCheckpoint(({ requestId, checkpointId }) => {
      if (requestId !== requestIdRef.current) return
      setActiveCheckpointId(checkpointId)
    })
    const offSessionStep = window.ide.onChatSessionStep(
      ({ requestId, step, summary, opThrough }) => {
        if (requestId !== requestIdRef.current) return
        setLiveSessionSteps((prev) => {
          const next = prev.filter((s) => s.step !== step)
          next.push({ step, summary, opThrough })
          return next.sort((a, b) => a.step - b.step)
        })
      }
    )
    const offTerminal = window.ide.onChatTerminal(({ requestId, text }) => {
      if (requestId !== requestIdRef.current) return
      setRightCollapsed(false)
      setRightPanel('terminal')
      appendTerminal(text)
    })
    let workspaceRefreshTimer: ReturnType<typeof setTimeout> | null = null
    const offWorkspaceChanged = window.ide.onChatWorkspaceChanged(({ requestId }) => {
      if (requestId !== requestIdRef.current) return
      if ([...changedFiles.current].some((path) => path.includes('.eris/skills/')))
        void refreshSkills()
      if (!workspacePath) return
      // Debounce tree/tab reloads across rapid agent write rounds
      if (workspaceRefreshTimer) clearTimeout(workspaceRefreshTimer)
      workspaceRefreshTimer = setTimeout(async () => {
        workspaceRefreshTimer = null
        const root = workspacePath
        if (!root || requestIdRef.current !== requestId) return
        // The workspace watcher owns tree reconciliation. Only touched open
        // documents reload here, preserving pending previews and dirty text.
        const touched = [...changedFiles.current]
        changedFiles.current.clear()
        const prev = tabsRef.current
        const updates: OpenTab[] = []
        let changed = false
        for (const tab of prev) {
          const normalized = tab.path.replace(/\\/g, '/')
          if (
            tab.dirty ||
            tab.loaded === false ||
            !touched.some((path) => normalized === path || normalized.endsWith('/' + path))
          ) {
            updates.push(tab)
            continue
          }
          const held = pendingDiffsRef.current.some((diff) => {
            if (diff.status !== 'pending') return false
            const path = diff.path.split(' → ')[0] || ''
            return tab.path === path || tab.path.endsWith('/' + path) || tab.path.endsWith(path)
          })
          if (held) {
            updates.push(tab)
            continue
          }
          try {
            const file = await window.ide.readFile(tab.path)
            if (file.content !== tab.content) {
              changed = true
              updates.push({ ...tab, content: file.content, dirty: false })
            } else {
              updates.push(tab)
            }
          } catch {
            changed = true
          }
        }
        if (changed) {
          setTabs(updates)
          setActiveFile((cur) =>
            cur && updates.some((t) => t.path === cur) ? cur : (updates[0]?.path ?? null)
          )
        }
      }, 400)
    })
    const offPhase = window.ide.onChatPhase(({ requestId, phase, reason, queuePosition, revision }) => {
      if (!lifecycle.current.phase(requestId, phase, revision)) return
      if (requestId !== requestIdRef.current) return
      typedPhaseRequestRef.current = requestId
      currentPhaseRef.current = phase
      // A chat waiting behind another task (or one still unwinding after Stop)
      // says so, instead of "Working…" (#520).
      setAgentStatus(
        phase === 'queued'
          ? `Queued${queuePosition ? ` (#${queuePosition})` : ''} · finishing the previous task…`
          : reason && (phase === 'loading' || phase === 'prefill')
            ? `${taskPhaseLabels[phase]} · ${reason}`
            : ['generating', 'reasoning', 'tool', 'prefill', 'integrating'].includes(phase) && currentStatusRef.current
              ? currentStatusRef.current
              : taskPhaseLabels[phase]
      )
    })
    const offStatus = window.ide.onChatStatus(({ requestId, text }) => {
      if (requestId !== requestIdRef.current) return
      currentStatusRef.current = text
      if (typedPhaseRequestRef.current !== requestId || ['generating', 'reasoning', 'tool', 'prefill', 'integrating'].includes(currentPhaseRef.current)) setAgentStatus(text)
    })
    const offProgress = window.ide.onChatProgress(({ requestId, step, chars, elapsedMs }) => {
      if (requestId !== requestIdRef.current || !['generating', 'reasoning', 'tool', 'prefill', 'integrating'].includes(currentPhaseRef.current)) return
      const status = currentStatusRef.current || `Step ${step}`
      const last = lastToolRef.current ? ` · last: ${lastToolRef.current}` : ''
      setAgentStatus(`${status} · ${Math.round(elapsedMs / 1000)}s · ~${Math.floor(chars / 4)} tokens${last}`)
    })
    const offApproval = window.ide.onChatApprovalRequest(
      ({ requestId, approvalId, kind, command, toolName, canAlwaysAllow }) => {
        if (requestId !== requestIdRef.current && kind !== 'mcp') {
          // The main process holds tickets while their thread is in the background.
          if (recentRequestsRef.current.has(requestId)) return
          void window.ide.respondCommandApproval(approvalId, 'deny')
          return
        }
        setPendingApprovals((current) =>
          current.some((approval) => approval.approvalId === approvalId)
            ? current
            : [...current, { approvalId, kind, command, toolName, canAlwaysAllow }]
        )
      }
    )
    const offApprovalResolved = window.ide.onChatApprovalResolved(({ approvalId }) => {
      setPendingApprovals((current) =>
        current.filter((approval) => approval.approvalId !== approvalId)
      )
    })
    const offQuestion = window.ide.onChatQuestionRequest(
      ({ requestId, questionId, question, choices, timeoutMs }) => {
        if (requestId !== requestIdRef.current) {
          if (recentRequestsRef.current.has(requestId)) return
          void window.ide.respondUserQuestion(questionId, null)
          return
        }
        setPendingQuestion({ questionId, question, choices, timeoutMs })
      }
    )
    const offQuestionResolved = window.ide.onChatQuestionResolved(({ questionId }) => {
      setPendingQuestion((cur) => (cur?.questionId === questionId ? null : cur))
    })
    const offMemoryUpdated = window.ide.onChatMemoryUpdated(({ preview }) => {
      setMemoryNotice({ kind: 'updated', preview })
    })
    const offMemoryProposal = window.ide.onChatMemoryProposal(({ preview, note, summary }) => {
      setMemoryNotice({ kind: 'proposal', preview, note, summary })
    })
    const offModel = window.ide.onChatModel(({ requestId, model, agentId, agentName }) => {
      if (requestId !== requestIdRef.current) return
      const modelDetails = routeMetaRef.current.model === model ? routeMetaRef.current.modelDetails : undefined
      routeMetaRef.current = {
        ...routeMetaRef.current,
        model,
        modelDetails,
        agentId: agentId ?? routeMetaRef.current.agentId,
        agentName: agentName ?? routeMetaRef.current.agentName
      }
      const name = agentName || routeMetaRef.current.agentName || 'Agent'
      const modelLabel = `${model}${modelDetails ? ` · ${modelDetails}` : ''}`
      setRouteLabel(taskSummaryRef.current ? `${taskSummaryRef.current} · ${modelLabel}` : `${name} · ${modelLabel}`)
    })
    // Reconcile old snapshots without touching the active request's buffers or status.
    const reconcileLateReply = (requestId: string, reply?: ChatMessage, revision?: number) => {
      const recent = recentRequestsRef.current.get(requestId)
      if (!lifecycle.current.advance(requestId, 'terminal', revision)) return
      if (!recent || recent.workspacePath !== workspacePath || !reply) return
      if (activeThreadRef.current?.id === recent.threadId) {
        const merged = upsertTerminalReply(activeThreadRef.current, reply)
        activeThreadRef.current = merged
        setActiveThread(merged)
      }
      setThreads(previous => previous.map(thread => thread.id === recent.threadId ? upsertTerminalReply(thread, reply) : thread))
    }
    const offDone = window.ide.onChatDone(({ requestId, revision, aborted, reply, blockedReason }) => {
      const matches = requestId === requestIdRef.current || requestId === lastRequestIdRef.current
      if (!matches) {
        reconcileLateReply(requestId, reply, revision)
        return
      }
      if (!lifecycle.current.advance(requestId, 'terminal', revision)) return
      lastTerminalWasErrorRef.current = false
      if (blockedReason && requestId === requestIdRef.current && lastTurnRef.current) setBlockedRetry({ threadId: lastTurnRef.current.threadId, reason: blockedReason })
      if (paintRaf.current) {
        cancelAnimationFrame(paintRaf.current)
        paintRaf.current = 0
      }
      const thinkingRaw = stream.current.thinking
      const { content, thinking, reasoning } = finalizePostedAnswer(
        stream.current.answer,
        thinkingRaw,
        Boolean(aborted),
        imageAssetsRef.current.length > 0,
        stream.current.reasoning
      )
      const threadId = requestThreadIdRef.current
      const meta = routeMetaRef.current
      setAgentStatus(null)
      setPendingApprovals((current) => current.filter((approval) => approval.kind === 'mcp'))
      setPendingQuestion(null)
      requestIdRef.current = null
      if (aborted) userStoppedRef.current = true
      stream.current = reduceRequestStream(stream.current, { type: 'terminal', requestId })
      const savedDelegations = delegationsRef.current
      delegationsRef.current = []
      setDelegations([])
      const message: ChatMessage = reply ?? {
        id: `${requestId}:assistant`,
        role: 'assistant', content, thinking: thinking || undefined,
        reasoning: reasoning || undefined, createdAt: Date.now(),
        agentId: meta.agentId, agentName: meta.agentName, model: meta.model,
        ...(aborted ? { contextResult: { taskId: requestId, terminal: 'stopped', projectRoot: null, changedFiles: [] } } : {}),
        assets: imageAssetsRef.current.length ? [...imageAssetsRef.current] : undefined,
        delegations: savedDelegations.length ? savedDelegations : undefined
      }
      // Only main writes terminal assistant results. The event contains its
      // canonical revision and evidence; legacy/no-thread events are local views.
      if ((message.content || message.assets?.length || ['stopped', 'incomplete'].includes(message.contextResult?.terminal ?? '')) && threadId) {
        if (activeThreadRef.current?.id === threadId) {
          const merged = upsertTerminalReply(activeThreadRef.current, message)
          activeThreadRef.current = merged
          setActiveThread(merged)
        }
        setThreads(previous => previous.map(thread =>
          thread.id === threadId ? upsertTerminalReply(thread, message) : thread))
      }
      setThinkingBuffer('')
      setReasoningBuffer('')
      setAnswerBuffer('')
      setStreaming(false)
    })
    const offError = window.ide.onChatError(({ requestId, revision, error, reply }) => {
      if (requestId !== requestIdRef.current && requestId !== lastRequestIdRef.current) {
        reconcileLateReply(requestId, reply, revision)
        return
      }
      if (!lifecycle.current.advance(requestId, 'terminal', revision)) return
      lastTerminalWasErrorRef.current = true
      if (paintRaf.current) { cancelAnimationFrame(paintRaf.current); paintRaf.current = 0 }
      const threadId = requestThreadIdRef.current
      const meta = routeMetaRef.current
      const partial = reply ?? (stream.current.answer.trim() || imageAssetsRef.current.length ? {
        id: `${requestId}:assistant`, role: 'assistant' as const,
        content: `${stream.current.answer}${stream.current.answer ? '\n\n' : ''}Partial response: the request failed before completion.`,
        createdAt: Date.now(), model: meta.model, agentId: meta.agentId, agentName: meta.agentName,
        assets: imageAssetsRef.current.length ? [...imageAssetsRef.current] : undefined
      } : undefined)
      // Main persists the terminal snapshot. On storage failure the same snapshot
      // remains visible locally; the error explicitly reports failed durability.
      if (partial && threadId) {
        if (activeThreadRef.current?.id === threadId) {
          const merged = upsertTerminalReply(activeThreadRef.current, partial)
          activeThreadRef.current = merged
          setActiveThread(merged)
        }
        setThreads(previous => previous.map(thread => thread.id === threadId ? upsertTerminalReply(thread, partial) : thread))
      }
      stream.current = reduceRequestStream(stream.current, { type: 'terminal', requestId })
      setStreaming(false)
      setThinkingBuffer('')
      setReasoningBuffer('')
      setAnswerBuffer('')
      setAgentStatus(null)
      setPendingQuestion(null)
      setChatError(error)
      requestIdRef.current = null
    })
    return () => {
      if (workspaceRefreshTimer) clearTimeout(workspaceRefreshTimer)
      offAsset()
      offImageProgress()
      offThinking()
      offReasoning()
      offAnswer()
      offRouted()
      offDelegation()
      offTool()
      offDiff()
      offCheckpoint()
      offSessionStep()
      offTerminal()
      offWorkspaceChanged()
      offPhase()
      offStatus()
      offProgress()
      offApproval()
      offApprovalResolved()
      offQuestion()
      offQuestionResolved()
      offMemoryUpdated()
      offMemoryProposal()
      offModel()
      offDone()
      offError()
      if (paintRaf.current) cancelAnimationFrame(paintRaf.current)
    }
  }, [
    refreshChats,
    refreshSkills,
    workspacePath,
    schedulePaint,
    openFile,
    settingsRef,
    activeThreadRef,
    tabsRef,
    setActiveThread,
    setThreads,
    setTabs,
    setActiveFile,
    setRightPanel,
    setRightCollapsed,
    appendTerminal
  ])

  return {
    streaming,
    setThinkingBuffer,
    setAnswerBuffer,
    chatError,
    setChatError,
    attachments,
    setAttachments,
    addAttachments,
    importFiles,
    routeLabel,
    delegations,
    setAgentStatus,
    pendingApproval,
    pendingQuestion,
    setPendingQuestion,
    memoryNotice,
    setMemoryNotice,
    liveSessionSteps,
    chatMode,
    setChatMode,
    messageQueue: messageQueue.map((draft) => ({
      id: draft.requestId, text: draft.prompt.text,
      attachments: draft.prompt.attachments, skillIds: draft.prompt.skillIds
    })),
    enqueueMessage,
    removeQueuedMessage,
    queuePaused,
    resumeQueue,
    pendingDiffs,
    setPendingDiffs,
    activeCheckpointId,
    sendMessage,
    rerouteLast,
    blockedReason: blockedRetry && blockedRetry.threadId === activeThread?.id ? blockedRetry.reason : undefined,
    canRerouteLast:
      Boolean(lastTurnRef.current) &&
      lastTurnRef.current?.threadId === activeThread?.id &&
      lastTurnRef.current?.workspacePath === workspacePath &&
      latestUserMessageId(activeThread?.messages ?? []) === lastTurnRef.current?.messageId,
    stopChat,
    newChat
  }
}
