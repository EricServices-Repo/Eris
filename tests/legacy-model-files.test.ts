import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { importLegacyFile, legacyFiles, legacyModelNames, trashLegacyFile } from '../electron/main/services/legacy-model-files'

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

it('requires confirmation for a listed file and refuses a changed download', async () => {
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, name), 'old')
  writeFileSync(join(old, 'other.gguf'), 'unrelated')
  expect(legacyFiles(old)).toEqual([{ name, bytes: 3 }])
  const trashed: string[] = []
  const trash = async (path: string) => { trashed.push(path) }
  await trashLegacyFile(old, name, async () => false, trash)
  await trashLegacyFile(old, 'other.gguf', async () => true, trash)
  await expect(trashLegacyFile(old, name, async () => {
    writeFileSync(join(old, name), 'replacement')
    return true
  }, trash)).rejects.toThrow('changed during confirmation')
  expect(trashed).toEqual([])
  await trashLegacyFile(old, name, async () => true, trash)
  expect(trashed).toEqual([join(old, name)])
})
