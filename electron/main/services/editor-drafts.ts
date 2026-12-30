import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { createHash, randomUUID } from 'crypto'
import { join } from 'path'
import { userDataRoot } from './paths'
import { electronVault } from './credential-store'

const draftPath = (path: string) =>
  join(userDataRoot(), 'editor-drafts', createHash('sha256').update(path).digest('hex') + '.bin')
export async function saveDraft(path: string, content: string, baseline: string) {
  if (!electronVault.available()) throw new Error('An OS vault is required to keep drafts')
  const bytes = electronVault.encrypt(JSON.stringify({ path, content, baseline }))
  await mkdir(join(userDataRoot(), 'editor-drafts'), { recursive: true })
  const file = draftPath(path),
    temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}
export async function readDraft(path: string) {
  const data = await readFile(draftPath(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!data) return null
  const record = JSON.parse(electronVault.decrypt(data))
  if (
    record.path !== path ||
    typeof record.content !== 'string' ||
    typeof record.baseline !== 'string'
  )
    throw new Error('Unexpected recovery draft')
  return { content: record.content as string, baseline: record.baseline as string }
}
export async function clearDraft(path: string) {
  await unlink(draftPath(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}
