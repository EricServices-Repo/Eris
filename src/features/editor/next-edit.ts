import { monaco } from 'react-monaco-editor'
import { matchesRename, renameLimit, updateRename, type RenameEdit } from '../../shared/next-edit'

export function installNextEdit(editor: monaco.editor.IStandaloneCodeEditor, mode: () => string, language: () => string) {
  const available = editor.createContextKey<boolean>('erisRenameAvailable', false)
  const preview = editor.createDecorationsCollection()
  const dismissed = new WeakMap<object, Set<number>>()
  let draft: RenameEdit | undefined
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let target: RenameEdit | undefined
  let version = 0
  let jumped = false
  let navigating = false
  const enabled = () => mode() !== 'off' && !editor.getOption(monaco.editor.EditorOption.readOnly)
  function clear() {
    clearTimeout(timer)
    worker?.terminate()
    worker = undefined
    draft = target = undefined
    jumped = false
    available.set(false)
    preview.clear()
  }
  function render() {
    const model = editor.getModel()
    if (!model || !target || version !== model.getVersionId() || !enabled()) return clear()
    const position = model.getPositionAt(target.start)
    const range = monaco.Range.fromPositions(position, model.getPositionAt(target.start + target.oldName.length))
    const cursor = editor.getPosition()
    if (!cursor) return clear()
    const label = jumped ? ' → ' + target.newName + ' · Tab to apply' :
      '  ↦ ' + target.oldName + ' → ' + target.newName + ' · line ' + position.lineNumber + ' · Tab to jump'
    preview.set([
      { range, options: { inlineClassName: 'eris-rename-target' } },
      { range: jumped ? range : monaco.Range.fromPositions(cursor), options: {
        showIfCollapsed: true,
        after: { content: label, inlineClassName: 'eris-rename-hint' }
      } }
    ])
    available.set(true)
    if (!jumped) return
    navigating = true
    try {
      editor.setPosition(position)
      editor.revealRangeInCenterIfOutsideViewport(range)
    } finally { navigating = false }
  }
  const subscriptions = [
    editor.onDidChangeModel(clear),
    editor.onDidBlurEditorText(clear),
    editor.onDidChangeCursorSelection(event => {
      if (navigating || event.reason === monaco.editor.CursorChangeReason.RecoverFromMarkers) return
      const model = editor.getModel()
      const selection = event.selection
      if (draft && selection.isEmpty() && model && !target &&
          model.getOffsetAt(selection.getPosition()) === draft.start + draft.newName.length) return
      clear()
      if (!enabled() || !model || selection.isEmpty() || event.secondarySelections.length ||
          selection.startLineNumber !== selection.endLineNumber || selection.endColumn - selection.startColumn > 80 ||
          !['typescript', 'javascript'].includes(language()) || model.getValueLength() > renameLimit) return
      const oldName = model.getValueInRange(selection)
      if (!/^[a-zA-Z_$][\w$]*$/.test(oldName) || model.getWordAtPosition(selection.getStartPosition())?.word !== oldName) return
      draft = { start: model.getOffsetAt(selection.getStartPosition()), oldName, newName: oldName }
    }),
    editor.onDidChangeModelContent(event => {
      const model = editor.getModel()
      const previous = draft
      clear()
      if (!previous || !model || !enabled() || !editor.hasTextFocus() || event.isFlush || event.isUndoing ||
          event.isRedoing || event.changes.length !== 1 || model.getValueLength() > renameLimit) return
      const change = event.changes[0]!
      draft = updateRename(previous, change.rangeOffset, change.rangeLength, change.text)
      if (!draft || draft.newName === draft.oldName || !draft.newName) return
      version = model.getVersionId()
      timer = setTimeout(() => {
        if (!enabled() || !draft || model !== editor.getModel() || version !== model.getVersionId()) return clear()
        const active = worker = new Worker(new URL('../../workers/next-edit.worker.ts', import.meta.url), { type: 'module' })
        active.onmessage = ({ data }: MessageEvent<RenameEdit | undefined>) => {
          if (worker !== active) return
          active.terminate()
          worker = undefined
          clearTimeout(timer)
          if (!data || dismissed.get(model)?.has(data.start) || editor.getSelections()?.length !== 1 ||
              !editor.getSelection()?.isEmpty() || !editor.hasTextFocus()) return
          target = data
          render()
        }
        active.onerror = () => { if (worker === active) clear() }
        active.postMessage({ text: model.getValue(), edit: draft, language: language() })
        timer = setTimeout(clear, 4000)
      }, mode() === 'eager' ? 200 : 650)
    }),
    editor.addAction({
      id: 'eris.nextEdit', label: 'Jump to or apply suggested rename',
      precondition: 'erisRenameAvailable && editorTextFocus && !editorReadonly && !inSnippetMode && !suggestWidgetVisible && !inlineSuggestionVisible && !editorTabMovesFocus',
      keybindings: [monaco.KeyCode.Tab],
      run() {
        const model = editor.getModel()
        if (!enabled() || !model || version !== model.getVersionId() || !target ||
            !matchesRename(model.getValue(), target)) return clear()
        if (!jumped) { jumped = true; return render() }
        const range = monaco.Range.fromPositions(model.getPositionAt(target.start),
          model.getPositionAt(target.start + target.oldName.length))
        const text = target.newName
        clear()
        editor.pushUndoStop()
        editor.executeEdits('eris.nextEdit', [{ range, text }])
        editor.pushUndoStop()
      }
    }),
    editor.addAction({
      id: 'eris.dismissNextEdit', label: 'Dismiss suggested rename',
      precondition: 'erisRenameAvailable && editorTextFocus', keybindings: [monaco.KeyCode.Escape], run: clear
    }),
    editor.addAction({
      id: 'eris.skipNextEdit', label: 'Do not suggest a rename here again',
      precondition: 'erisRenameAvailable', contextMenuGroupId: '1_modification',
      run() {
        const model = editor.getModel()
        if (model && target) {
          const ignored = dismissed.get(model) ?? new Set<number>()
          if (ignored.size < 128) ignored.add(target.start)
          dismissed.set(model, ignored)
        }
        clear()
      }
    })
  ]
  return { dispose() { clear(); subscriptions.forEach(s => s.dispose()) } }
}
