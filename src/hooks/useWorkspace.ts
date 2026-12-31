import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { AppSettings, ChatThread, FileEntry, WorkspaceRecord } from '@/shared/settings-schema'
import type { OpenTab } from '@/features/editor/EditorArea'
import type { ActiveSkillRef } from '@/features/chat/ChatPanel'
import { joinWorkspacePath, pathBasename } from '@/shared/paths'
import type { RightPanel } from './useLayout'
import { forgetDocument, seedDocument, documentSnapshot, documentMatches } from '@/state/documents'

export type UseWorkspaceDeps = {
  setSettings: Dispatch<SetStateAction<AppSettings | null>>
  refreshSettings: () => Promise<AppSettings>
  refreshModels: (resolved?: AppSettings) => Promise<void>
  selectedModel: string
  setSelectedModel: Dispatch<SetStateAction<string>>
  activeThreadId: string | null
  setThreads: Dispatch<SetStateAction<ChatThread[]>>
  setActiveThread: Dispatch<SetStateAction<ChatThread | null>>
  refreshChats: (preferredId?: string | null) => Promise<void>
  refreshSkills: () => Promise<void>
  setActiveSkills: Dispatch<SetStateAction<ActiveSkillRef[]>>
  showRightPanel: (panel: RightPanel) => void
}

export function useWorkspace({
  setSettings,
  refreshSettings,
  refreshModels,
  selectedModel,
  setSelectedModel,
  activeThreadId,
  setThreads,
  setActiveThread,
  refreshChats,
  refreshSkills,
  setActiveSkills,
  showRightPanel
}: UseWorkspaceDeps) {
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([])
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceRecord | null>(null)
  const workspacePath = activeWorkspace?.path ?? null
  const [tree, setTree] = useState<FileEntry[]>([])
  const baselines = useRef(new Map<string, string>())
  const [tabs, updateTabs] = useState<OpenTab[]>([])
  const tabsRef = useRef<OpenTab[]>([])
  const recoveryChecked = useRef(new Set<string>())
  const setTabs: Dispatch<SetStateAction<OpenTab[]>> = useCallback((action) => {
    // Run document-store side effects once, outside React's replayable updater.
    const previous = tabsRef.current
    const next = typeof action === 'function' ? action(previous) : action
    for (const tab of next) {
      const before = previous.find((entry) => entry.path === tab.path)
      if (
        !before ||
        (tab.draftBaseline !== undefined && before.draftBaseline !== tab.draftBaseline) ||
        before.content !== tab.content ||
        (before.dirty !== tab.dirty && !tab.dirty)
      ) {
        baselines.current.delete(tab.path)
        seedDocument(tab)
      }
    }
    const open = new Set(next.map((tab) => tab.path))
    for (const tab of previous)
      if (!open.has(tab.path)) {
        baselines.current.delete(tab.path)
        recoveryChecked.current.delete(tab.path)
        forgetDocument(tab.path)
      }
    tabsRef.current = next
    updateTabs(next)
  }, [])
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [revealLine, setRevealLine] = useState<number | null>(null)
  const [indexMentions, setIndexMentions] = useState<Array<{ path: string; name: string }>>([])
  const workspaceGeneration = useRef(0)
  const fileSelection = useRef(0)
  const treeRef = useRef(tree)
  treeRef.current = tree

  const persistMeta = useCallback(
    async (
      path: string,
      nextTabs: OpenTab[],
      nextActive: string | null,
      chatId: string | null,
      model: string
    ) => {
      await window.ide.setWorkspaceMeta(path, {
        openFiles: nextTabs.map((t) => t.path),
        activeFile: nextActive,
        activeChatId: chatId,
        lastModel: model || null
      })
    },
    []
  )

  const refreshWorkspaceList = useCallback(async () => {
    const list = await window.ide.listWorkspaces()
    setWorkspaces(list)
    return list
  }, [])

  const saves = useRef(new Map<string, Promise<boolean>>())
  useEffect(() => {
    const tab = tabs.find((t) => t.path === activeFile)
    if (!tab || tab.loaded === false || tab.dirty || recoveryChecked.current.has(tab.path)) return
    recoveryChecked.current.add(tab.path)
    const snap = documentSnapshot(tab.path, tab.content)
    void window.ide
      .recoverDraft(tab.path)
      .then((draft) => {
        if (!draft || !documentMatches(tab.path, snap)) return
        setTabs((prev) =>
          prev.map((t) =>
            t === tab && documentMatches(t.path, snap)
              ? { ...t, content: draft.content, dirty: true, draftBaseline: draft.baseline }
              : t
          )
        )
      })
      .catch((error) => window.alert('Draft recovery failed. ' + String(error)))
  }, [activeFile, tabs, setTabs])
  const saveFile = useCallback(
    async (path: string): Promise<boolean> => {
      const pending = saves.current.get(path)
      if (pending) {
        if (!(await pending) && saves.current.get(path) === pending) return false
        if (saves.current.get(path) === pending) saves.current.delete(path)
        return saveFile(path)
      }
      const selected = tabsRef.current.find((t) => t.path === path)
      if (!selected || selected.loaded === false) return false
      const version = documentSnapshot(path, selected.content)
      const work = async () => {
        try {
          let expected: string | null =
            baselines.current.get(path) ?? selected.draftBaseline ?? selected.content
          const original = expected
          let saved = version.content
          if (expected.startsWith('\uFEFF') && !saved.startsWith('\uFEFF')) saved = '\uFEFF' + saved
          for (;;) {
            const result = await window.ide.writeFile(path, saved, expected)
            if (result === true) break
            const disk = result.conflict
            let decision
            do {
              // Recheck the editor revision after the comparison closes.
              decision = await window.ide.editorDecision(
                disk === null ? 'deleted' : 'changed',
                path,
                saved,
                disk ?? '',
                original
              )
              if (decision === 3 && disk !== null && documentMatches(path, version)) {
                const { reviewFiles } = await import('@/features/editor/ReviewDialog')
                const [selection] = await reviewFiles(
                  [{ path, base: original, proposed: saved, current: disk }],
                  [],
                  true
                )
                if (!selection || selection.content === null) return false
                saved = selection.content
                decision = 0
              }
            } while (decision === 3 && documentMatches(path, version))
            if (!documentMatches(path, version)) return false
            if (decision === 1 && disk !== null) {
              saved = disk
              break
            }
            if (decision !== 0) return false
            expected = disk
          }
          if (!tabsRef.current.some((t) => t.path === path)) return false
          baselines.current.set(path, saved)
          const clean = documentMatches(path, version)
          setTabs((prev) =>
            prev.map((t) =>
              t.path !== path
                ? t
                : clean && documentMatches(path, version)
                  ? { ...t, content: saved, dirty: false, draftBaseline: undefined }
                  : { ...t, dirty: true }
            )
          )
          return clean
        } catch (error) {
          window.alert('Save failed. Your changes remain open.\n' + String(error))
          return false
        }
      }
      const task = work()
      saves.current.set(path, task)
      try {
        return await task
      } finally {
        if (saves.current.get(path) === task) saves.current.delete(path)
      }
    },
    [setTabs]
  )
  const saveActive = useCallback(async () => {
    if (activeFile) await saveFile(activeFile)
  }, [activeFile, saveFile])
  const prepareClose = useCallback(
    async (only?: string) => {
      const discarded = new Map<string, ReturnType<typeof documentSnapshot>>()
      for (const tab of tabsRef.current) {
        if (only && tab.path !== only) continue
        const pending = saves.current.get(tab.path)
        if (pending && !(await pending)) return false
        const snapshot = documentSnapshot(tab.path, tab.content)
        if (!snapshot.dirty && !tab.dirty) continue
        const decision = await window.ide.editorDecision(
          'close',
          tab.path,
          snapshot.content,
          baselines.current.get(tab.path) ?? tab.draftBaseline ?? tab.content
        )
        if (decision === 0) {
          if (!(await saveFile(tab.path))) return false
        } else if (decision === 1) discarded.set(tab.path, snapshot)
        else return false
      }
      return tabsRef.current.every((t) => {
        if (only && t.path !== only) return true
        const discardedVersion = discarded.get(t.path)
        return discardedVersion
          ? documentMatches(t.path, discardedVersion)
          : !t.dirty && !documentSnapshot(t.path).dirty
      })
    },
    [saveFile]
  )
  useEffect(() => {
    let closing = false
    let approved = false
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (approved || !tabsRef.current.some((t) => t.dirty || documentSnapshot(t.path).dirty))
        return
      event.preventDefault()
      event.returnValue = false
      if (closing) return
      closing = true
      void prepareClose().then((ok) => {
        closing = false
        if (ok) {
          approved = true
          window.close()
        }
      })
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [prepareClose])
  const loadWorkspace = useCallback(
    async (record: WorkspaceRecord, approved = false) => {
      if (!approved && !(await prepareClose())) return
      const generation = ++workspaceGeneration.current
      fileSelection.current++
      const opened = await window.ide.openWorkspaceById(record.id)
      if (generation !== workspaceGeneration.current) return
      if (!opened) {
        await refreshWorkspaceList()
        return
      }
      setActiveWorkspace(opened)
      setTabs([])
      setActiveFile(null)
      // Interactive shell first: tree + meta + settings. Models/index come after paint.
      const [entries, list, meta, resolved] = await Promise.all([
        window.ide.listTree(opened.path),
        refreshWorkspaceList(),
        window.ide.getWorkspaceMeta(opened.path),
        refreshSettings()
      ])
      if (generation !== workspaceGeneration.current) return
      setTree(entries)
      setWorkspaces(list)
      setSettings(resolved)

      const restored: OpenTab[] = meta.openFiles.map((path) => ({
        path,
        name: pathBasename(path),
        content: '',
        language: 'plaintext',
        dirty: false,
        loaded: false
      }))
      const selected = restored.find((tab) => tab.path === meta.activeFile) ?? restored[0]
      if (selected) {
        try {
          const file = await window.ide.readFile(selected.path)
          Object.assign(selected, file, { loaded: true })
        } catch {
          restored.splice(restored.indexOf(selected), 1)
        }
      }
      if (generation !== workspaceGeneration.current) return
      setTabs(restored)
      setActiveFile(selected?.loaded ? selected.path : null)

      if (meta.lastModel) setSelectedModel(meta.lastModel)
      await refreshChats(meta.activeChatId)
      setActiveSkills([])

      // Defer provider probes / skills so the editor shell becomes interactive sooner.
      void refreshModels(resolved)
      void refreshSkills()
      return true
    },
    [
      prepareClose,
      refreshSettings,
      refreshModels,
      refreshChats,
      refreshWorkspaceList,
      refreshSkills,
      setSettings,
      setSelectedModel,
      setActiveSkills,
      setTabs
    ]
  )

  const activateWorkspaceRecord = useCallback(
    async (record: WorkspaceRecord | null) => {
      if (!record) return
      await loadWorkspace(record)
    },
    [loadWorkspace]
  )

  const linkFolder = useCallback(
    async (name?: string) => {
      if (!(await prepareClose())) return
      const record = await window.ide.linkWorkspace(name || undefined)
      if (record) await loadWorkspace(record, true)
    },
    [loadWorkspace, prepareClose]
  )

  const createWorkspace = useCallback(
    async (name: string) => {
      if (!(await prepareClose())) return
      const record = await window.ide.createWorkspace(name)
      if (record) await loadWorkspace(record, true)
    },
    [loadWorkspace, prepareClose]
  )

  const removeWorkspace = useCallback(
    async (id: string) => {
      if (activeWorkspace?.id === id && !(await prepareClose())) return
      const state = await window.ide.removeWorkspace(id)
      setWorkspaces(state.workspaces)
      if (activeWorkspace?.id === id) {
        setActiveWorkspace(null)
        setTree([])
        setTabs([])
        setActiveFile(null)
        setThreads([])
        setActiveThread(null)
        const next = state.workspaces[0]
        if (next) await loadWorkspace(next, true)
      }
    },
    [activeWorkspace?.id, prepareClose, loadWorkspace, setThreads, setActiveThread, setTabs]
  )

  const openFile = useCallback(
    async (path: string, line?: number) => {
      const selection = ++fileSelection.current
      const generation = workspaceGeneration.current
      const existing = tabsRef.current.find((t) => t.path === path)
      if (existing && existing.loaded !== false) {
        setActiveFile(path)
        if (line) setRevealLine(line)
        showRightPanel('editor')
        return
      }
      const file = await window.ide.readFile(path).catch(async(error) => {
        if(generation!==workspaceGeneration.current || selection!==fileSelection.current)return null
        if(/binary or UTF-16|unsupported encoding/i.test(String(error))){
          if(window.confirm(String(error)+'\nView a read-only preview?'))
            await window.ide.previewFileBytes(path).catch(err=>window.alert(String(err)))
        } else window.alert(String(error))
        return null
      })
      if (!file) {
        if (existing) setActiveFile(null)
        return
      }
      if (generation !== workspaceGeneration.current) return
      if (existing && !tabsRef.current.some((tab) => tab.path === path)) return
      const loaded = { ...file, dirty: false, loaded: true }
      setTabs((previous) => {
        if (existing && !previous.some((tab) => tab.path === path)) return previous
        return previous.some((tab) => tab.path === path)
          ? previous.map((tab) => (tab.path === path ? loaded : tab))
          : [...previous, loaded]
      })
      if (selection !== fileSelection.current) return
      setActiveFile(path)
      if (line) setRevealLine(line)
      showRightPanel('editor')
    },
    [setTabs, showRightPanel]
  )

  useEffect(() => {
    if (tabs.some((tab) => tab.path === activeFile && tab.loaded === false))
      void openFile(activeFile!).catch(() => setActiveFile(null))
  }, [activeFile, tabs, openFile])

  const resolveWorkspacePath = useCallback(
    (path: string) => {
      if (!workspacePath) return path
      return joinWorkspacePath(workspacePath, path)
    },
    [workspacePath]
  )

  // Index @-mentions once per workspace — not on every tree rebuild (FS storms).
  useEffect(() => {
    if (!workspacePath) {
      setIndexMentions([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.ide
        .searchGlob('**/*.{ts,tsx,js,jsx,py,go,rs,md}')
        .then((r) => {
          if (cancelled) return
          setIndexMentions(
            (r.paths || []).slice(0, 200).map((path) => ({
              path,
              name: pathBasename(path)
            }))
          )
        })
        .catch(() => {
          if (!cancelled) setIndexMentions([])
        })
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [workspacePath])

  useEffect(() => {
    const onGoto = (e: Event) => {
      const detail = (e as CustomEvent<{ path: string; line: number }>).detail
      if (!detail?.path) return
      void openFile(resolveWorkspacePath(detail.path), detail.line)
    }
    window.addEventListener('eris:goto', onGoto)
    return () => window.removeEventListener('eris:goto', onGoto)
  }, [openFile, resolveWorkspacePath])

  useEffect(() => {
    if (!workspacePath) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let revision = 0
    const pending = new Set<string>()
    const off = window.ide.onWorkspaceFsChanged(({ workspacePath: root, paths, path }) => {
      if (root !== workspacePath) return
      for (const changed of paths?.length ? paths : [path]) pending.add(changed.replace(/\\/g, '/'))
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        const current = ++revision
        const changes = [...pending]
        pending.clear()
        try {
          for (const tab of tabsRef.current) {
            const name = tab.path.replace(/\\/g, '/')
            if (
              tab.loaded === false ||
              tab.dirty ||
              !changes.some((c) => name === c || name.endsWith('/' + c))
            )
              continue
            const snapshot = documentSnapshot(tab.path, tab.content)
            if (snapshot.dirty || snapshot.content !== tab.content) continue
            const file = await window.ide.readFile(tab.path).catch(() => null)
            if (file && current === revision && file.content !== tab.content)
              setTabs((prev) =>
                prev.map((t) =>
                  t === tab && documentMatches(t.path, snapshot)
                    ? { ...t, content: file.content }
                    : t
                )
              )
          }
          const previous = treeRef.current
          if (changes.some((changed) => !changed.includes('/'))) {
            const result = await window.ide.listTree(workspacePath, 0)
            if (current === revision)
              setTree(
                result.map((entry) => ({
                  ...entry,
                  children: entry.isDirectory
                    ? previous.find((old) => old.path === entry.path)?.children
                    : undefined
                }))
              )
          } else {
            const branches = new Set(changes.map((changed) => changed.split('/')[0]))
            const updates = await Promise.all(
              previous
                .filter(
                  (entry) =>
                    entry.isDirectory && entry.children !== undefined && branches.has(entry.name)
                )
                .map(async (entry) => ({
                  ...entry,
                  children: await window.ide.listTree(entry.path, 0)
                }))
            )
            if (current === revision)
              setTree((latest) =>
                latest.map((entry) => updates.find((update) => update.path === entry.path) ?? entry)
              )
          }
        } catch {
          /* A later watcher event retries inaccessible directories. */
        }
      }, 400)
    })
    return () => {
      if (timer) clearTimeout(timer)
      revision++
      off()
    }
  }, [workspacePath, setTabs])

  useEffect(() => {
    if (!workspacePath) return
    const timer = setTimeout(() => {
      void persistMeta(workspacePath, tabs, activeFile, activeThreadId, selectedModel)
    }, 250)
    return () => clearTimeout(timer)
  }, [workspacePath, tabs, activeFile, activeThreadId, selectedModel, persistMeta])

  return {
    workspaces,
    setWorkspaces,
    activeWorkspace,
    setActiveWorkspace,
    workspacePath,
    tree,
    setTree,
    tabs,
    setTabs,
    tabsRef,
    activeFile,
    setActiveFile,
    revealLine,
    indexMentions,
    refreshWorkspaceList,
    loadWorkspace,
    activateWorkspaceRecord,
    linkFolder,
    createWorkspace,
    removeWorkspace,
    openFile,
    resolveWorkspacePath,
    prepareClose,
    saveActive
  }
}
