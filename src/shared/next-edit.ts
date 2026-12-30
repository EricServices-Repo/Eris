export interface RenameEdit {
  start: number
  oldName: string
  newName: string
}

export const renameLimit = 128 * 1024

export function updateRename(
  selected: RenameEdit | undefined, offset: number, length: number, text: string
): RenameEdit | undefined {
  if (!selected || offset < selected.start) return
  const index = offset - selected.start
  if (index + length > selected.newName.length) return
  const newName = selected.newName.slice(0, index) + text + selected.newName.slice(index + length)
  if (newName.length > 80 || (newName && !/^[a-zA-Z_$][\w$]*$/.test(newName))) return
  return { ...selected, newName }
}

export function matchesRename(text: string, edit: RenameEdit) {
  return edit.start >= 0 && text.slice(edit.start, edit.start + edit.oldName.length) === edit.oldName &&
    !/[\p{ID_Continue}$]/u.test(text[edit.start - 1] ?? '') &&
    !/[\p{ID_Continue}$]/u.test(text[edit.start + edit.oldName.length] ?? '')
}
