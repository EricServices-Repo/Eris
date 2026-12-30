import { installNextEdit } from './next-edit'
import { completionModel, completionWindow, typedRemainder, type CompletionSample } from '@/shared/inline-completion'
import { PanelActions } from '@/components/PanelActions'
import { LanguageTools } from './LanguageTools'
import { useCallback, useEffect, useRef, useState } from 'react'
import { monaco } from 'react-monaco-editor'
import type { editor as MonacoEditorNS } from 'monaco-editor'
import type { AppSettings } from '@/shared/settings-schema'
import type { PendingDiff } from '@/features/chat/DiffReview'
import { computeLineChanges } from './diff-client'
import { DocumentEditor, disposeClosedModels } from './DocumentEditor'

export interface OpenTab {
  path: string
  name: string
  content: string
  language: string
  dirty: boolean
  loaded?: boolean
  draftBaseline?: string
}

interface Props {
  tabs: OpenTab[]
  activePath: string | null
  settings: AppSettings
  pendingPatch?: PendingDiff | null
  revealLine?: number | null
  /** When true, skip as-you-type ghost completes (chat owns the model). */
  chatBusy?: boolean
  hasReadyModel?: boolean
  onOpenModels?: () => void
  onSelect: (path: string) => void
  onClose: (path: string) => void
  onPublished?: (path: string, content: string) => void
  onChange: (path: string, content: string) => void
  onAcceptPatch?: (id: string) => void
  onRejectPatch?: (id: string) => void
  onToggleBreakpoint?: (path: string, line: number) => void
  breakpoints?: Array<{ path: string; line: number }>
}

export function EditorArea({
  tabs,
  activePath,
  settings,
  pendingPatch,
  revealLine,
  chatBusy = false,
  hasReadyModel = true,
  onOpenModels,
  onSelect,
  onClose,
  onChange,
  onPublished,
  onAcceptPatch,
  onRejectPatch,
  onToggleBreakpoint,
  breakpoints = []
}: Props) {
  const active = tabs.find((t) => t.path === activePath) ?? null
  const activeRef = useRef(active)
  activeRef.current = active
  const runtimeRef = useRef({ onToggleBreakpoint, settings, chatBusy, hasReadyModel })
  runtimeRef.current = { onToggleBreakpoint, settings, chatBusy, hasReadyModel }
  const diffGeneration = useRef(0)
  useEffect(() => {
    disposeClosedModels(tabs.map((tab) => tab.path))
  }, [tabs])
  const editorRef = useRef<MonacoEditorNS.IStandaloneCodeEditor | null>(null)
  const editRequest = useRef(0)
  useEffect(
    () => () => {
      editRequest.current++
    },
    [activePath]
  )
  const [editOpen, setEditOpen] = useState(false)
  const [editInstruction, setEditInstruction] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [completeHint, setCompleteHint] = useState<string | null>(null)
  const bpDecorationRef = useRef<string[]>([])
  const patchDecorationRef = useRef<string[]>([])
  const hunkZoneRef = useRef<string[]>([])
  const disposablesRef = useRef<monaco.IDisposable[]>([])
  const lspTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const applyMarkerList = useCallback(
    (
      path: string,
      diagnostics: Array<{
        path: string
        line: number
        column: number
        endLine?: number
        endColumn?: number
        severity: 'error' | 'warning' | 'info'
        message: string
      }>,
      owner: string
    ) => {
      const ed = editorRef.current
      const model = ed?.getModel()
      if (!model || activePath !== path) return
      monaco.editor.setModelMarkers(
        model,
        owner,
        diagnostics.map((d) => ({
          startLineNumber: d.line,
          startColumn: d.column || 1,
          endLineNumber: d.endLine || d.line,
          endColumn: d.endColumn || (d.column || 1) + 1,
          message: d.message,
          severity:
            d.severity === 'error'
              ? monaco.MarkerSeverity.Error
              : d.severity === 'warning'
                ? monaco.MarkerSeverity.Warning
                : monaco.MarkerSeverity.Info
        }))
      )
    },
    [activePath]
  )

  const applyDiagnostics = useCallback(
    async (path: string) => {
      try {
        const result = await window.ide.getDiagnostics()
        const rel = path.includes('/') ? path.split('/').slice(-3).join('/') : path
        const forFile = result.diagnostics.filter(
          (d) =>
            path.endsWith(d.path) ||
            d.path === path ||
            path.endsWith('/' + d.path) ||
            rel.endsWith(d.path)
        )
        applyMarkerList(path, forFile, 'eris-tsc')
      } catch {
        // optional
      }
    },
    [applyMarkerList]
  )

  useEffect(() => {
    return window.ide.onLspDiagnostics(({ path, diagnostics }) => {
      applyMarkerList(path, diagnostics, 'eris-lsp')
    })
  }, [applyMarkerList])

  const syncBreakpoints = useCallback(() => {
    const ed = editorRef.current
    if (!ed || !active) return
    const forFile = breakpoints.filter(
      (b) =>
        active.path.endsWith(b.path) || b.path === active.path || active.path.endsWith('/' + b.path)
    )
    bpDecorationRef.current = ed.deltaDecorations(
      bpDecorationRef.current,
      forFile.map((b) => ({
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName: 'eris-breakpoint-glyph',
          glyphMarginHoverMessage: { value: 'Breakpoint' }
        }
      }))
    )
  }, [active, breakpoints])

  const syncPatchDecorations = useCallback(async () => {
    const generation = ++diffGeneration.current
    const ed = editorRef.current
    if (!ed || !active || !pendingPatch || pendingPatch.status !== 'pending') {
      if (ed) {
        patchDecorationRef.current = ed.deltaDecorations(patchDecorationRef.current, [])
        if (hunkZoneRef.current.length) {
          ed.changeViewZones((accessor) => {
            for (const id of hunkZoneRef.current) accessor.removeZone(id)
          })
          hunkZoneRef.current = []
        }
      }
      return
    }
    const patchPath = pendingPatch.path.split(' → ')[0] || pendingPatch.path
    if (!(active.path.endsWith(patchPath) || active.path.endsWith('/' + patchPath))) {
      patchDecorationRef.current = ed.deltaDecorations(patchDecorationRef.current, [])
      return
    }
    // Highlight changed lines roughly by comparing before/after line counts
    let changes
    try {
      changes = await computeLineChanges(pendingPatch.before ?? '', pendingPatch.after || '')
    } catch {
      setCompleteHint('Patch preview unavailable')
      return
    }
    if (
      generation !== diffGeneration.current ||
      editorRef.current !== ed ||
      activeRef.current?.path !== active.path
    )
      return
    const decorations: MonacoEditorNS.IModelDeltaDecoration[] = []
    ed.changeViewZones((accessor) => {
      for (const id of hunkZoneRef.current) accessor.removeZone(id)
      hunkZoneRef.current = []
      for (const change of changes) {
        if (change.kind === 'delete') {
          const start = Math.max(1, change.oldLine)
          const end = start + change.lines.length - 1
          decorations.push({
            range: new monaco.Range(start, 1, end, 1),
            options: {
              isWholeLine: true,
              className: 'eris-hunk-del',
              linesDecorationsClassName: 'eris-hunk-gutter-del'
            }
          })
        } else {
          const node = document.createElement('div')
          node.className = 'eris-hunk-add'
          node.textContent = change.lines.join('\n')
          hunkZoneRef.current.push(
            accessor.addZone({
              afterLineNumber: Math.max(0, change.oldLine),
              heightInLines: Math.max(1, change.lines.length),
              domNode: node,
              suppressMouseDown: true
            })
          )
        }
      }
    })
    patchDecorationRef.current = ed.deltaDecorations(patchDecorationRef.current, decorations)
  }, [active, pendingPatch])

  useEffect(() => {
    syncBreakpoints()
  }, [syncBreakpoints])

  useEffect(() => {
    syncPatchDecorations()
  }, [syncPatchDecorations])

  const activeTabPath = active?.path
  useEffect(() => {
    if (!activeTabPath) return
    const timer = window.setTimeout(() => {
      void applyDiagnostics(activeTabPath)
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [activeTabPath, applyDiagnostics])

  useEffect(() => {
    const ed = editorRef.current
    if (!ed || !revealLine || revealLine < 1) return
    ed.revealLineInCenter(revealLine)
    ed.setPosition({ lineNumber: revealLine, column: 1 })
  }, [revealLine, activePath])

  const runInlineEdit = useCallback(async () => {
    const ed = editorRef.current
    if (!ed || !active || !hasReadyModel) return
    const model = ed.getModel()
    if (!model) return
    const sel = ed.getSelection()
    if (!sel) return
    const request = ++editRequest.current
    const version = model.getVersionId()
    const selection = model.getValueInRange(sel)
    const before = model.getValueInRange({
      startLineNumber: Math.max(1, sel.startLineNumber - 12),
      startColumn: 1,
      endLineNumber: sel.startLineNumber,
      endColumn: sel.startColumn
    })
    const after = model.getValueInRange({
      startLineNumber: sel.endLineNumber,
      startColumn: sel.endColumn,
      endLineNumber: Math.min(model.getLineCount(), sel.endLineNumber + 12),
      endColumn: model.getLineMaxColumn(Math.min(model.getLineCount(), sel.endLineNumber + 12))
    })
    setEditBusy(true)
    setEditError(null)
    try {
      const result = await window.ide.aiInlineEdit({
        path: active.path,
        language: active.language,
        selection: selection || '',
        instruction: editInstruction.trim() || 'Improve this code',
        before,
        after
      })
      if (!result.ok || result.text == null) {
        setEditError(result.error || 'Edit failed')
        return
      }
      if (
        request !== editRequest.current ||
        ed !== editorRef.current ||
        activeRef.current?.path !== active.path ||
        model.isDisposed() ||
        ed.getModel() !== model ||
        version !== model.getVersionId() ||
        !ed.getSelection()?.equalsSelection(sel)
      ) {
        setEditError('File or selection changed. Run the edit again.')
        return
      }
      ed.executeEdits('eris-inline-edit', [
        { range: sel, text: result.text, forceMoveMarkers: true }
      ])
      onChange(active.path, ed.getValue())
      setEditOpen(false)
      setEditInstruction('')
    } finally {
      setEditBusy(false)
    }
  }, [active, editInstruction, hasReadyModel, onChange])

  const requestTabComplete = () => {
    const editor = editorRef.current
    editor?.focus()
    editor?.trigger('eris', 'editor.action.inlineSuggest.trigger', {})
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && active && hasReadyModel) {
        e.preventDefault()
        setEditOpen(true)
        setEditError(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, hasReadyModel])

  useEffect(() => {
    return () => {
      for (const d of disposablesRef.current) d.dispose()
      disposablesRef.current = []
    }
  }, [])

  const showPatchBar =
    pendingPatch &&
    pendingPatch.status === 'pending' &&
    active &&
    (active.path.endsWith(pendingPatch.path.split(' → ')[0] || '') ||
      active.path.endsWith('/' + (pendingPatch.path.split(' → ')[0] || '')))

  if (tabs.length === 0) {
    return (
      <div className="editor-area">
        <div className="editor-empty">
          Open a folder and select a file to start editing.
          <br />
          <span style={{ opacity: 0.75 }}>
            ⌘K edit · ⌥\ complete · F12 go to definition · gutter breakpoints
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className="editor-area">
      <div className="editor-header">
        <div className="tabs">
          {tabs.map((tab) => (
            <button
              key={tab.path}
              className={`tab ${tab.path === activePath ? 'active' : ''}`}
              onClick={() => onSelect(tab.path)}
              title={tab.path}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{tab.name}</span>
              {tab.dirty && <span className="dirty">●</span>}
              <span
                role="button"
                tabIndex={0}
                style={{ marginLeft: 6, opacity: 0.6 }}
                onClick={(e) => {
                  e.stopPropagation()
                  onClose(tab.path)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.stopPropagation()
                    onClose(tab.path)
                  }
                }}
              >
                ×
              </span>
            </button>
          ))}
        </div>
        <PanelActions label="Editor actions">
          <div className="editor-ai-actions">
            {!hasReadyModel && (
              <button type="button" className="btn" onClick={onOpenModels}>
                Connect a model
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={!active || !hasReadyModel}
              onClick={() => {
                setEditOpen(true)
                setEditError(null)
              }}
            >
              Edit ⌘K
            </button>
            <button
              type="button"
              className="btn"
              disabled={!active || !hasReadyModel}
              onClick={() => void requestTabComplete()}
            >
              Complete ⌥\
            </button>
            <button
              type="button"
              className="btn"
              disabled={!active}
              title="Refresh TypeScript diagnostics"
              onClick={() => active && void applyDiagnostics(active.path)}
            >
              Diagnose
            </button>
            {completeHint && <span className="editor-ai-hint">{completeHint}</span>}
          </div>
          {active && (
            <LanguageTools
              key={active.path}
              path={active.path}
              text={active.content}
              position={() => {
                const p = editorRef.current?.getPosition()
                return { line: (p?.lineNumber ?? 1) - 1, character: (p?.column ?? 1) - 1 }
              }}
              freeze={(locked) => editorRef.current?.updateOptions({ readOnly: locked })}
              onApplied={(content) => (onPublished ?? onChange)(active.path, content)}
            />
          )}
        </PanelActions>
      </div>
      {showPatchBar && pendingPatch && (
        <div className="inline-patch-bar">
          <strong>Agent change</strong>
          <span className="subtitle">{pendingPatch.path}</span>
          <div className="diff-actions" style={{ marginLeft: 'auto' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onAcceptPatch?.(pendingPatch.id)}
            >
              Accept
            </button>
            <button type="button" className="btn" onClick={() => onRejectPatch?.(pendingPatch.id)}>
              Reject
            </button>
          </div>
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {active?.loaded === false && <div className="editor-empty">Loading file…</div>}
        {active && active.loaded !== false && (
          <DocumentEditor
            path={active.path}
            dirty={active.dirty}
            editorWillUnmount={() => {
              for (const d of disposablesRef.current) d.dispose()
              disposablesRef.current = []
              editorRef.current = null
            }}
            language={active.language}
            theme={settings.editor.theme}
            value={
              showPatchBar && pendingPatch?.before != null ? pendingPatch.before : active.content
            }
            onChange={(value) => {
              if (showPatchBar) return
              onChange(active.path, value ?? '')
              const text = value ?? ''
              if (lspTimerRef.current) clearTimeout(lspTimerRef.current)
              lspTimerRef.current = setTimeout(() => {
                void window.ide.lspDidChange({
                  path: active.path,
                  language: active.language,
                  text
                })
              }, 250)
            }}
            editorDidMount={(editor) => {
              editorRef.current = editor
              for (const d of disposablesRef.current) d.dispose()
              disposablesRef.current = []

              editor.onMouseDown((e) => {
                if (
                  e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN &&
                  e.target.position &&
                  runtimeRef.current.onToggleBreakpoint
                ) {
                  runtimeRef.current.onToggleBreakpoint(
                    activeRef.current!.path,
                    e.target.position.lineNumber
                  )
                }
              })

              const lang = [
                'typescript',
                'javascript',
                'python',
                'go',
                'rust',
                'json',
                'html',
                'css',
                'plaintext',
                'shell',
                'markdown',
                'yaml'
              ]

              disposablesRef.current.push(
                monaco.languages.registerHoverProvider(lang, {
                  provideHover: async (model, position) => {
                    const lsp = await window.ide.lspHover({
                      path: model.uri.fsPath,
                      line: position.lineNumber,
                      character: position.column
                    })
                    if (lsp.contents) {
                      return {
                        range: new monaco.Range(
                          position.lineNumber,
                          position.column,
                          position.lineNumber,
                          position.column
                        ),
                        contents: [{ value: lsp.contents }]
                      }
                    }
                    const word = model.getWordAtPosition(position)
                    if (!word) return null
                    const hover = await window.ide.languageHover(model.uri.fsPath, word.word)
                    if (!hover.contents) return null
                    return {
                      range: new monaco.Range(
                        position.lineNumber,
                        word.startColumn,
                        position.lineNumber,
                        word.endColumn
                      ),
                      contents: [{ value: hover.contents }]
                    }
                  }
                })
              )

              disposablesRef.current.push(
                monaco.languages.registerDefinitionProvider(lang, {
                  provideDefinition: async (model, position) => {
                    const lsp = await window.ide.lspDefinition({
                      path: model.uri.fsPath,
                      line: position.lineNumber,
                      character: position.column
                    })
                    let loc = lsp.locations[0]
                    if (!loc) {
                      const word = model.getWordAtPosition(position)
                      if (!word) return null
                      const defs = await window.ide.goToDefinition(word.word)
                      loc = defs.locations[0]
                    }
                    if (!loc) return null
                    const sameFile =
                      model.uri.fsPath.endsWith(loc.path) ||
                      model.uri.fsPath.endsWith('/' + loc.path) ||
                      loc.path === model.uri.fsPath
                    if (!sameFile) {
                      window.dispatchEvent(
                        new CustomEvent('eris:goto', {
                          detail: { path: loc.path, line: loc.line }
                        })
                      )
                      return null
                    }
                    return {
                      uri: model.uri,
                      range: new monaco.Range(loc.line, 1, loc.line, 1)
                    }
                  }
                })
              )

              disposablesRef.current.push(
                monaco.languages.registerCompletionItemProvider(lang, {
                  triggerCharacters: ['.', '"', "'", '/', '@'],
                  provideCompletionItems: async (model, position) => {
                    const lsp = await window.ide.lspCompletion({
                      path: model.uri.fsPath,
                      line: position.lineNumber,
                      character: position.column
                    })
                    if (!lsp.items.length) {
                      return { suggestions: [] }
                    }
                    const word = model.getWordUntilPosition(position)
                    const range = new monaco.Range(
                      position.lineNumber,
                      word.startColumn,
                      position.lineNumber,
                      word.endColumn
                    )
                    return {
                      suggestions: lsp.items.map((item, i) => ({
                        label: item.label,
                        kind: monaco.languages.CompletionItemKind.Text,
                        insertText: item.insertText || item.label,
                        detail: item.detail,
                        range,
                        sortText: String(i).padStart(4, '0')
                      }))
                    }
                  }
                })
              )

              editor.addCommand(monaco.KeyCode.F12, () => {
                void (async () => {
                  const model = editor.getModel()
                  const pos = editor.getPosition()
                  if (!model || !pos) return
                  const lsp = await window.ide.lspDefinition({
                    path: model.uri.fsPath,
                    line: pos.lineNumber,
                    character: pos.column
                  })
                  let loc = lsp.locations[0]
                  if (!loc) {
                    const word = model.getWordAtPosition(pos)
                    if (!word) return
                    const defs = await window.ide.goToDefinition(word.word)
                    loc = defs.locations[0]
                  }
                  if (!loc) {
                    setCompleteHint('No definition found')
                    setTimeout(() => setCompleteHint(null), 2000)
                    return
                  }
                  window.dispatchEvent(
                    new CustomEvent('eris:goto', {
                      detail: { path: loc.path, line: loc.line }
                    })
                  )
                })()
              })

              editor.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.Backslash, requestTabComplete)
              disposablesRef.current.push(
                installNextEdit(
                  editor,
                  () => runtimeRef.current.settings.editor.nextEdit ?? 'off',
                  () => activeRef.current?.language ?? ''
                )
              )
              const recent = new WeakMap<
                object,
                CompletionSample & { text: string; time: number }
              >()
              // Monaco owns multiline rendering, partial acceptance, typing through and Tab.
              disposablesRef.current.push(
                monaco.languages.registerInlineCompletionsProvider('*', {
                  async provideInlineCompletions(model, position, context, token) {
                    const tab = activeRef.current
                    const explicit =
                      context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit
                    const current = () => {
                      const live = runtimeRef.current
                      return (
                        !token.isCancellationRequested &&
                        !model.isDisposed() &&
                        editorRef.current === editor &&
                        editor.getModel() === model &&
                        activeRef.current?.path === tab?.path &&
                        live.hasReadyModel &&
                        (!live.chatBusy || completionModel(live.settings).startsWith('local:')) &&
                        (explicit || live.settings.editor.inlineSuggest) &&
                        editor.getPosition()?.equals(position) &&
                        editor.getSelection()?.isEmpty()
                      )
                    }
                    if (!tab || !current()) return
                    const version = model.getVersionId()
                    const offset = model.getOffsetAt(position)
                    const { start, end } = completionWindow(offset, model.getValueLength())
                    const prefix = model.getValueInRange(
                      monaco.Range.fromPositions(model.getPositionAt(start), position)
                    )
                    const suffix = model.getValueInRange(
                      monaco.Range.fromPositions(position, model.getPositionAt(end))
                    )
                    if ((prefix + suffix).trim().length < 2) return
                    const modelRef = completionModel(runtimeRef.current.settings)
                    const sample = {
                      prefix,
                      suffix,
                      offset,
                      modelRef,
                      path: tab.path,
                      language: tab.language
                    }
                    const cached = recent.get(model)
                    if (!explicit && cached && performance.now() - cached.time < 10000) {
                      const rest = typedRemainder(cached, sample)
                      if (rest)
                        return {
                          items: [{ insertText: rest, range: monaco.Range.fromPositions(position) }]
                        }
                    }
                    recent.delete(model)
                    const requestId = crypto.randomUUID()
                    const cancel = token.onCancellationRequested(
                      () => void window.ide.aiCompleteCancel(requestId)
                    )
                    try {
                      const result = await window.ide.aiComplete({
                        path: tab.path,
                        language: tab.language,
                        prefix,
                        suffix,
                        requestId
                      })
                      if (!current() || model.getVersionId() !== version) return
                      if (!result.ok || !result.text) {
                        if (explicit) {
                          setCompleteHint(result.error || 'No suggestion')
                          setTimeout(() => setCompleteHint(null), 2500)
                        }
                        return
                      }
                      if (completionModel(runtimeRef.current.settings) !== modelRef) return
                      recent.set(model, { ...sample, text: result.text, time: performance.now() })
                      return {
                        items: [
                          { insertText: result.text, range: monaco.Range.fromPositions(position) }
                        ]
                      }
                    } finally {
                      cancel.dispose()
                    }
                  },
                  freeInlineCompletions() {}
                })
              )

              void applyDiagnostics(active.path)
              syncBreakpoints()
              syncPatchDecorations()
            }}
            options={{
              fontSize: settings.editor.fontSize,
              tabSize: settings.editor.tabSize,
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              padding: { top: 12 },
              glyphMargin: true,
              readOnly: Boolean(showPatchBar)
            }}
          />
        )}
        {editOpen && active && (
          <div className="inline-edit-panel">
            <div className="inline-edit-head">
              <strong>Inline edit</strong>
              <span className="subtitle">{active.name}</span>
            </div>
            <input
              autoFocus
              value={editInstruction}
              onChange={(e) => setEditInstruction(e.target.value)}
              placeholder="Describe the change (uses selection when present)"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void runInlineEdit()
                }
                if (e.key === 'Escape') {
                  editRequest.current++
                  setEditOpen(false)
                }
              }}
            />
            {editError && (
              <div className="subtitle" style={{ color: 'var(--danger)' }}>
                {editError}
              </div>
            )}
            <div className="diff-actions" style={{ marginLeft: 0 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={editBusy || !hasReadyModel}
                onClick={() => void runInlineEdit()}
              >
                {editBusy ? 'Editing…' : 'Apply'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  editRequest.current++
                  setEditOpen(false)
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
