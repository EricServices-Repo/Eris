import { open, rename, link, unlink, readFile, lstat } from 'fs/promises'
import { randomUUID } from 'crypto'
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'fs'
import { join, basename, extname } from 'path'
import type { FileEntry } from '../../../src/shared/settings-schema'

const IGNORE = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  'release',
  '.DS_Store',
  '.eris',
  '.ericservices-ide'
])

export function listTree(root: string, depth = 0, maxDepth = 8): FileEntry[] {
  if (!existsSync(root) || depth > maxDepth) return []
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return []
  }

  const entries: FileEntry[] = []
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    if (IGNORE.has(name) || name.startsWith('.')) continue
    const full = join(root, name)
    let isDirectory = false
    try {
      isDirectory = statSync(full).isDirectory()
    } catch {
      continue
    }
    const entry: FileEntry = {
      name,
      path: full,
      isDirectory
    }
    if (isDirectory && depth < maxDepth) {
      entry.children = listTree(full, depth + 1, maxDepth)
    }
    entries.push(entry)
  }

  return entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

export function readTextFile(filePath: string): { path: string; content: string; name: string } {
  if (statSync(filePath).size > 8_000_000) throw new Error('File exceeds editor size limit')
  const content = decodeText(readFileSync(filePath))
  return { path: filePath, content, name: basename(filePath) }
}

export function writeTextFile(filePath: string, content: string): void {
  writeFileSync(filePath, content, 'utf8')
}

export function languageFromPath(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.json': 'json',
    '.md': 'markdown',
    '.css': 'css',
    '.html': 'html',
    '.py': 'python',
    '.rs': 'rust',
    '.go': 'go',
    '.swift': 'swift',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.sh': 'shell',
    '.txt': 'plaintext'
  }
  return map[ext] ?? 'plaintext'
}

/** Keep unsupported encodings out of editable buffers. Reading a preview never rewrites bytes. */
export async function previewFileBytes(path: string) {
  const stat = await lstat(path)
  if (!stat.isFile()) throw Error('Select a regular file to preview')
  const file = await open(path, 'r')
  try {
    const chunk = Buffer.alloc(4096)
    const { bytesRead } = await file.read(chunk, 0, chunk.length, 0)
    const bytes = chunk.subarray(0, bytesRead)
    const utf16 =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : null
    if (utf16) {
      const text = new TextDecoder(utf16).decode(bytes)
      return {
        format: utf16,
        content: text.slice(0, 1200),
        partial: stat.size > bytesRead || text.length > 1200
      }
    }
    if (bytes.includes(0))
      return {
        format: 'Binary hex',
        content:
          bytes
            .subarray(0, 256)
            .toString('hex')
            .match(/.{1,32}/g)
            ?.join('\n') || '',
        partial: stat.size > 256
      }
    return {
      format: 'Latin-1 interpretation',
      content: bytes.toString('latin1', 0, 1200),
      partial: stat.size > 1200
    }
  } finally {
    await file.close()
  }
}

export function decodeText(bytes: Buffer): string {
  if (bytes.includes(0)) throw new Error('Binary or UTF-16 file. Convert to UTF-8 before editing.')
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error('Unsupported encoding. Convert to UTF-8 before editing.')
  }
}

export async function saveEditorText(path: string, content: string, expected: string | null) {
  const temp = path + '.' + randomUUID() + '.tmp'
  const check = async () => {
    const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
    if (!info) return { disk: null, mode: undefined }
    if (!info.isFile() || info.nlink !== 1 || info.size > 8_000_000)
      throw new Error('Save requires a regular, unlinked text file under 8 MB')
    if (!(info.mode & 0o222)) throw new Error('File is read-only')
    return { disk: decodeText(await readFile(path)), mode: info.mode & 0o777 }
  }
  if (Buffer.byteLength(content) > 8_000_000 || content.includes('\0'))
    throw new Error('Unsupported file size or content')
  const initial = await check()
  if (initial.disk !== expected) return { conflict: initial.disk }
  const file = await open(temp, 'wx', initial.mode ?? 0o600)
  try {
    try {
      await file.writeFile(content)
      if (initial.mode !== undefined) await file.chmod(initial.mode)
      await file.sync()
    } finally {
      await file.close()
    }
    const current = await check()
    if (current.disk !== expected) return { conflict: current.disk }
    if (expected === null) {
      // Exclusive publication avoids clobbering a file recreated while saving.
      await link(temp, path)
    } else await rename(temp, path)
    return true as const
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}
