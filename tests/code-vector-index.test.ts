import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { CodeVectorIndex } from '../electron/main/services/code-vector-index'
import { cosine, normalize } from '../electron/main/services/hash-embeddings'

it('reuses only unchanged code from the same workspace and model space', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eris-cache-'))
  const file = join(dir, 'index.sqlite')
  const input = 'login.ts\nfunction privateLoginHandler() {}'
  const vector = normalize(Array.from({ length: 384 }, (_, i) => Math.cos(i)))
  const compute = vi.fn(async () => vector)
  const run = async (workspace: string, space: string, text = input) => {
    const db = new CodeVectorIndex(file, space, workspace)
    try { return await db.embed(text, compute) } finally { db.close() }
  }
  try {
    const packed = await run('one', 'v1')
    expect(cosine(packed, vector)).toBeGreaterThan(0.999)
    expect(await run('one', 'v1')).toEqual(packed)
    expect(compute).toHaveBeenCalledTimes(1)
    await run('one', 'v1', input + '// changed')
    await run('two', 'v1')
    await run('one', 'v2')
    await run('one', 'v1')
    expect(compute).toHaveBeenCalledTimes(5)
    expect(readFileSync(file).includes('privateLoginHandler')).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('does not commit malformed vectors', async () => {
  const db = new CodeVectorIndex(':memory:', 'v1', 'root')
  try {
    for (const values of [[1], Array(384).fill(0), Array(384).fill(NaN)]) {
      await expect(db.embed('f', async () => values)).rejects.toThrow(/vector/)
    }
  } finally { db.close() }
})
