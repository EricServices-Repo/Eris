import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { ChatThread } from '@/shared/settings-schema'
import {
  pageAround,
  windowAt,
  addEarlierPage,
  addLaterPage,
  boundTail,
  emptyHistoryWindow,
  historyView,
  HISTORY_PAGE_MESSAGES,
  windowEnd,
  windowStart
} from '@/shared/chat-history-window'

export function useChatThreads() {
  const [threads, updateThreads] = useState<ChatThread[]>([])
  const [activeThread, setBoundedThread] = useState<ChatThread | null>(null)
  const activeThreadRef = useRef<ChatThread | null>(null)
  activeThreadRef.current = activeThread
  const [storedWindow, setHistoryWindow] = useState(emptyHistoryWindow)
  const historyWindow =
    storedWindow.threadId === activeThread?.id
      ? storedWindow
      : emptyHistoryWindow(activeThread?.id ?? null)
  const historyWindowRef = useRef(historyWindow)
  historyWindowRef.current = historyWindow
  const history = useMemo(
    () => historyView(historyWindow, activeThread),
    [historyWindow, activeThread]
  )
  useEffect(() => {
    window.ide.reportRendererHistoryBytes?.(history.bytes)
  }, [history.bytes])
  useEffect(
    () => () => {
      window.ide.reportRendererHistoryBytes?.(0)
    },
    []
  )
  const setActiveThread: Dispatch<SetStateAction<ChatThread | null>> = useCallback((next) => {
    setBoundedThread((previous) => {
      const value = typeof next === 'function' ? next(previous) : next
      return value && boundTail(value)
    })
  }, [])
  // A new message belongs after the tail, so a reader parked in old pages returns to it.
  const tailId = activeThread?.id
  const tailLength = (activeThread?.messageOffset ?? 0) + (activeThread?.messages.length ?? 0)
  const previousTail = useRef({ id: tailId, length: tailLength })
  useEffect(() => {
    const previous = previousTail.current
    previousTail.current = { id: tailId, length: tailLength }
    if (
      previous.id === tailId &&
      previous.length < tailLength &&
      historyView(historyWindowRef.current, activeThreadRef.current).gap
    )
      setHistoryWindow(emptyHistoryWindow())
  }, [tailId, tailLength])

  const selection = useRef(0)
  const setThreads: Dispatch<SetStateAction<ChatThread[]>> = useCallback((next) => {
    updateThreads((previous) => {
      const value = typeof next === 'function' ? next(previous) : next
      return value.map((thread) => ({
        ...thread,
        messageCount: thread.messageCount ?? (thread.messageOffset ?? 0) + thread.messages.length,
        messages: []
      }))
    })
  }, [])
  const selectThread = useCallback(async (id: string | null) => {
    const generation = ++selection.current
    if (!id) {
      setActiveThread(null)
      return
    }
    const thread = await window.ide.getChat(id)
    if (selection.current === generation) setActiveThread(thread)
  }, [setActiveThread])
  const refreshChats = useCallback(
    async (preferredId?: string | null) => {
      const generation = ++selection.current
      const list = await window.ide.listChats()
      if (generation !== selection.current) return
      setThreads(list)
      const id =
        preferredId ??
        (list.some((thread) => thread.id === activeThreadRef.current?.id)
          ? activeThreadRef.current?.id
          : list[0]?.id)
      const thread = id ? await window.ide.getChat(id) : null
      if (generation === selection.current) setActiveThread(thread)
    },
    [setThreads, setActiveThread]
  )
  const loadEarlier = useCallback(async () => {
    const current = activeThreadRef.current
    if (!current) return
    const before = windowStart(historyWindowRef.current) ?? current.messageOffset ?? 0
    if (!before) return
    const generation = selection.current
    const page = await window.ide.getChat(current.id, {
      before,
      limit: HISTORY_PAGE_MESSAGES
    })
    if (!page || generation !== selection.current) return
    setHistoryWindow((latest) => {
      const base = latest.threadId === current.id ? latest : emptyHistoryWindow(current.id)
      if ((windowStart(base) ?? current.messageOffset ?? 0) !== before) return latest
      return addEarlierPage(base, page.messageOffset ?? 0, page.messages)
    })
  }, [])
  /** Reload pages evicted between the window and the live tail. */
  const loadNewer = useCallback(async () => {
    const current = activeThreadRef.current
    const end = windowEnd(historyWindowRef.current)
    if (!current || end === undefined) return
    const tailStart = current.messageOffset ?? 0
    if (end >= tailStart) return
    const generation = selection.current
    const limit = Math.min(HISTORY_PAGE_MESSAGES, tailStart - end)
    const page = await window.ide.getChat(current.id, { before: end + limit, limit })
    if (!page || generation !== selection.current) return
    setHistoryWindow((latest) =>
      latest.threadId === current.id && windowEnd(latest) === end
        ? addLaterPage(latest, end, page.messages)
        : latest
    )
  }, [])
  const jumpToHit = useCallback(
    async (hit: import('@/shared/workbench').ChatHit) => {
      const generation = ++selection.current
      const latest = await window.ide.getChat(hit.thread)
      if (!latest || generation !== selection.current) return null
      const tail = boundTail(latest)
      const start = tail.messageOffset ?? 0
      const page =
        hit.ordinal >= start
          ? tail
          : await window.ide.getChat(hit.thread, pageAround(hit.ordinal, start))
      if (
        !page ||
        generation !== selection.current ||
        page.messages[hit.ordinal - (page.messageOffset ?? 0)]?.id !== hit.message
      )
        return null
      setActiveThread(tail)
      setHistoryWindow(
        page === tail
          ? emptyHistoryWindow()
          : windowAt(hit.thread, page.messageOffset ?? 0, page.messages)
      )
      return hit.message
    },
    [setActiveThread]
  )
  const jumpToLatest = useCallback(() => setHistoryWindow(emptyHistoryWindow()), [])
  /** Load only the page holding a recalled source and return its message id to reveal. */
  const openMessage = useCallback(async (ordinal: number) => {
    const current = activeThreadRef.current
    if (!current) return null
    const tailStart = current.messageOffset ?? 0
    if (ordinal >= tailStart) {
      setHistoryWindow(emptyHistoryWindow())
      return current.messages[ordinal - tailStart]?.id ?? null
    }
    const generation = selection.current
    const page = await window.ide.getChat(current.id, pageAround(ordinal, tailStart))
    if (!page || generation !== selection.current) return null
    const start = page.messageOffset ?? 0
    setHistoryWindow(windowAt(current.id, start, page.messages))
    return page.messages[ordinal - start]?.id ?? null
  }, [])

  return {
    threads,
    setThreads,
    activeThread,
    setActiveThread,
    activeThreadRef,
    refreshChats,
    selectThread,
    loadEarlier,
    loadNewer,
    jumpToLatest,
    openMessage,
    jumpToHit,
    history
  }
}
