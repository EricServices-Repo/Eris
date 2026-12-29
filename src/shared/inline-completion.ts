export const COMPLETION_PREFIX_CHARS = 2400
export const COMPLETION_SUFFIX_CHARS = 800

/** Bounds both prompt assembly and the renderer's outgoing IPC payload. */
export function completionWindow(offset: number, documentLength: number) {
  return {
    start: Math.max(0, offset - COMPLETION_PREFIX_CHARS),
    end: Math.min(documentLength, offset + COMPLETION_SUFFIX_CHARS)
  }
}

/** Compare complete suffix prefixes, including closing delimiters and line breaks. */
export function completionInsertion(raw: string, suffix: string): string {
  const text = raw.replace(/\r\n/g, '\n')
    .replace(/^[ \t]*```[\w-]*[ \t]*\n/, '')
    .replace(/\n```\s*$/, '')
    .replace(/^⟨cursor⟩/i, '')
    .slice(0, 2000)
  const tail = suffix.replace(/\r\n/g, '\n')
  for (let n = Math.min(text.length, tail.length); n > 0; n--) {
    if (n < tail.length && /[\p{L}\p{N}_$]/u.test(tail[n - 1]!) && /[\p{L}\p{N}_$]/u.test(tail[n]!)) continue
    if (text.endsWith(tail.slice(0, n))) return text.slice(0, -n)
  }
  return text
}

/** Stop when the model retranscribes the existing line ending and continues past the gap. */
export function infillStops(suffix: string): string[] {
  const line = suffix.split(/\r?\n/, 1)[0]!
  if (!line.trim() || line.length > 100) return []
  return [line + '\n', line + '\r\n']
}

export interface CompletionSample {
  prefix: string
  suffix: string
  offset: number
  modelRef: string
  path: string
  language: string
}

/** Reuse only the remaining part of an insertion the user is already typing. */
export function typedRemainder(previous: CompletionSample & { text: string }, current: CompletionSample) {
  const delta = current.offset - previous.offset
  if (delta <= 0 || delta >= previous.text.length || previous.suffix !== current.suffix ||
      previous.modelRef !== current.modelRef || previous.path !== current.path ||
      previous.language !== current.language) return
  const typed = previous.text.slice(0, delta)
  if ((previous.prefix + typed).slice(-COMPLETION_PREFIX_CHARS) === current.prefix)
    return previous.text.slice(delta)
}

export function completionModel(settings: Pick<import('./settings-schema').AppSettings, 'editor' | 'models'>) {
  return settings.editor.completionModel || settings.models.defaultModel || 'auto'
}
