import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { importLegacyFile, legacyModelNames } from '../electron/main/services/legacy-model-files'

const base = mkdtempSync(join(tmpdir(), 'eris-import-'))
const old = join(base, 'builtin')
const local = join(base, 'local')
const name = legacyModelNames[0]
afterEach(() => rmSync(base, { recursive: true, force: true }))

it('rejects traversal, failed integrity and collisions without removing the source', async () => {
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, name), 'corrupt')
  await expect(importLegacyFile(old, local, '../' + name)).rejects.toThrow('unavailable')
  await expect(importLegacyFile(old, local, name)).rejects.toThrow('integrity')
  expect(readdirSync(local)).toEqual([])
  writeFileSync(join(local, name), 'owned')
  await expect(importLegacyFile(old, local, name)).rejects.toThrow('already exists')
  expect(readFileSync(join(local, name), 'utf8')).toBe('owned')
  expect(readFileSync(join(old, name), 'utf8')).toBe('corrupt')
})

if (process.env.ERIS_LEGACY_FIXTURE) {
  it('imports verified real weights into a disposable local catalog', async () => {
    mkdirSync(old, { recursive: true })
    copyFileSync(process.env.ERIS_LEGACY_FIXTURE!, join(old, name))
    await importLegacyFile(old, local, name)
    expect(readdirSync(local)).toEqual([name])
    expect(readdirSync(old)).toEqual([name])
  }, 120000)
}
