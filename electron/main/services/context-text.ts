import type { ChatMessage } from '../../../src/shared/settings-schema'

/** Each byte array has one owner. No mutable view of its backing store escapes. */
function contentReader(bytes: Buffer, encoding: BufferEncoding) {
  return () => bytes.toString(encoding)
}

/** Keep long text off the V8 heap. Lone surrogates at page boundaries must round-trip. */
export function sealContextText(message: ChatMessage, allLengths = false): ChatMessage {
  if (!message.content.length || (!allLengths && message.content.length < 512)) return message
  const encoding = /[\uD800-\uDFFF]/u.test(message.content) ? 'utf16le' : 'utf8'
  const size = Buffer.byteLength(message.content, encoding)
  const bytes = Buffer.allocUnsafeSlow(size)
  if (bytes.write(message.content, encoding) !== size) throw new Error('Context encoding incomplete')
  return Object.defineProperty({ ...message }, 'content', {
    enumerable: true, configurable: false, get: contentReader(bytes, encoding)
  })
}
