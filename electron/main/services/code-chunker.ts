import { createHash } from 'node:crypto'

export type CodeChunk = { startLine: number; endLine: number; text: string; hash: string }
const declaration = /^\s*(?:(?:export|default|async|public|private|static|pub)\s+)*(?:class|interface|function|def|fn|func|type|struct|enum|const)\s+/
export function codeChunks(source: string, limit = 96): CodeChunk[] {
  if (!source.trim() || source.includes('\0') || source.length > 512 * 1024) return []
  const lines = source.split(/\r?\n/)
  const chunks: CodeChunk[] = []
  for (let start = 0; start < lines.length && chunks.length < limit;) {
    let end = start
    let chars = 0
    while (end < lines.length && end - start < 32) {
      const line = lines[end]!
      if (end > start && (chars + line.length > 480 || (end - start >= 5 && declaration.test(line)))) break
      chars += line.length + 1
      end++
    }
    const text = lines.slice(start, end).join('\n').slice(0, 480)
    if (text.trim()) chunks.push({
      startLine: start + 1, endLine: end, text,
      hash: createHash('sha256').update(text).digest('hex')
    })
    if (end === lines.length) break
    start = end - start > 4 && !declaration.test(lines[end]!) ? end - 2 : end
  }
  return chunks
}

/** Interleave two independently ranked lists without comparing unlike scores. */
export function bestRank<T>(left: T[], right: T[], limit: number): T[] {
  const merged = new Set<T>()
  for (let i = 0; i < Math.max(left.length, right.length) && merged.size < limit; i++) {
    if (i < left.length) merged.add(left[i]!)
    if (i < right.length) merged.add(right[i]!)
  }
  return [...merged].slice(0, limit)
}
