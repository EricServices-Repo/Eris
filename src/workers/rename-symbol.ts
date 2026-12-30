import ts from 'typescript'
import { matchesRename, renameLimit, type RenameEdit } from '../shared/next-edit'

/** Resolve the original symbol in a single virtual file with no filesystem or project access. */
export function nextRename(after: string, edit: RenameEdit, language: string): RenameEdit | undefined {
  const { start, oldName, newName } = edit
  if (after.length > renameLimit || oldName === newName ||
    ![oldName, newName].every(name => /^[a-zA-Z_$][\w$]{0,79}$/.test(name))) return
  if (!matchesRename(after, { ...edit, oldName: newName })) return
  const before = after.slice(0, start) + oldName + after.slice(start + newName.length)
  // A lexical collision can change binding. Decline even when another scope might be safe.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, newName)
  if (scanner.scan() !== ts.SyntaxKind.Identifier) return
  scanner.setText(before)
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    if (scanner.getToken() === ts.SyntaxKind.Identifier && scanner.getTokenValue() === newName) return
  }
  const name = language === 'javascript' ? 'edit.jsx' : 'edit.tsx'
  const snapshot = ts.ScriptSnapshot.fromString(before)
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve }),
    getScriptFileNames: () => [name],
    getScriptVersion: () => '1',
    getScriptSnapshot: file => file === name ? snapshot : undefined,
    getCurrentDirectory: () => '',
    getDefaultLibFileName: () => '',
    fileExists: file => file === name,
    readFile: file => file === name ? before : undefined
  })
  try {
    const info = service.getRenameInfo(name, start, {})
    if (!info.canRename || info.displayName !== oldName ||
        ![ts.ScriptElementKind.variableElement, ts.ScriptElementKind.letElement,
          ts.ScriptElementKind.constElement, ts.ScriptElementKind.parameterElement,
          ts.ScriptElementKind.localVariableElement].includes(info.kind)) return
    const refs = service.findRenameLocations(name, start, false, false, true)
    if (!refs?.some(r => r.textSpan.start === start && r.textSpan.length === oldName.length &&
      !r.prefixText && !r.suffixText)) return
    const candidates = refs.filter(r => r.fileName === name && r.textSpan.start !== start &&
      r.textSpan.length === oldName.length && !r.prefixText && !r.suffixText)
    const location = candidates.find(r => r.textSpan.start > start) ?? candidates[0]
    if (!location) return
    const offset = location.textSpan.start
    const target = { ...edit, start: offset + (offset > start ? newName.length - oldName.length : 0) }
    return matchesRename(after, target) ? target : undefined
  } finally { service.dispose() }
}
