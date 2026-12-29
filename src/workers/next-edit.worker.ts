import { nextRename } from './rename-symbol'
import type { RenameEdit } from '../shared/next-edit'

self.onmessage = ({ data }: MessageEvent<{ text: string; edit: RenameEdit; language: string }>) => {
  try { self.postMessage(nextRename(data.text, data.edit, data.language)) }
  catch { self.postMessage(undefined) }
}
