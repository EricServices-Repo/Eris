import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codeChunks, bestRank } from '../electron/main/services/code-chunker'
import { semanticCode } from '../electron/main/services/semantic-code'

it('preserves declarations, line ranges, overlap and content identities', () => {
  const first = 'function f() {\n  a()\n  b()\n  c()\n}'
  const second = 'export function g() { return 1 }'
  const chunks = codeChunks(first + '\r\n' + second)
  expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([[1, 5], [6, 6]])
  expect(chunks[1]!.hash).toEqual(codeChunks(second)[0]!.hash)
  expect(codeChunks('a\n'.repeat(60))[1]!.startLine).toBe(31)
  expect(codeChunks('a\0b')).toEqual([])
  expect(codeChunks('x'.repeat(2000))[0]!.text.length).toBe(480)
  expect(bestRank(['a', 'c'], ['b', 'a'], 3)).toEqual(['a', 'b', 'c'])
})

it('returns current code only and never fetches from a provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eris-ranking-'))
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  try {
    writeFileSync(join(root, 'auth.ts'), 'function oauthCallback() {}')
    writeFileSync(join(root, '.env'), 'TOKEN=x')
    const run = (score: () => Promise<number[] | null>) =>
      semanticCode(root, ['auth.ts', '.env', '../outside.ts'], 'log in', score)
    expect(await run(async () => [0.87])).toMatchObject([{ path: 'auth.ts', startLine: 1, endLine: 1 }])
    expect(await run(async () => null)).toEqual([])
    expect(await run(async () => {
      writeFileSync(join(root, 'auth.ts'), 'unrelated')
      return [0.87]
    })).toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  }
})
