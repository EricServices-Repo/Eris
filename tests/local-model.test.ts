import { describe, expect, it } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { legacyFiles, trashLegacyFile } from '../electron/main/services/legacy-model-files'
import { join } from 'path'
import {
  findLocalEntry,
  isLocalRef,
  listLocalCatalog,
  localEntryAsBuiltin,
  resolveExactLocalRef
} from '../electron/main/services/local-model'

describe('local models catalog', () => {
  const manifest = JSON.parse(
    readFileSync(join(__dirname, '../resources/models/manifest.json'), 'utf8')
  ) as {
    localModels?: Array<{
      id: string
      ref: string
      downloadUrl: string
      filename: string
      approxBytes: number
      sizeLabel: string
      family?: string
    }>
  }

  it('ships a non-empty localModels catalog with GGUF URLs', () => {
    const list = manifest.localModels ?? []
    expect(list.length).toBeGreaterThanOrEqual(10)
    for (const m of list) {
      expect(m.ref).toMatch(/^local:/)
      expect(m.filename).toMatch(/\.gguf$/i)
      expect(m.downloadUrl).toMatch(/^https:\/\//)
      expect(m.approxBytes).toBeGreaterThan(100_000_000)
      expect(m.sizeLabel).toBeTruthy()
    }
  })

  it('includes Qwen3, coder, Gemma, Phi, and Llama options', () => {
    const refs = (manifest.localModels ?? []).map((m) => m.ref)
    const families = new Set((manifest.localModels ?? []).map((m) => m.family))
    expect(refs.some((r) => r.includes('qwen3'))).toBe(true)
    expect(refs.some((r) => r.includes('coder'))).toBe(true)
    expect(refs.some((r) => r.includes('gemma'))).toBe(true)
    expect(refs.some((r) => r.includes('phi'))).toBe(true)
    expect(refs.some((r) => r.includes('llama'))).toBe(true)
    expect(families.has('Mistral')).toBe(true)
  })

  it('loads the same catalog through the local-model service', () => {
    const list = listLocalCatalog()
    expect(list.length).toBe((manifest.localModels ?? []).length)
    expect(isLocalRef('local:qwen3-8b')).toBe(true)
    expect(isLocalRef('builtin:composer-lite')).toBe(false)
    const entry = findLocalEntry('local:qwen3-8b')
    expect(entry?.id).toBe('qwen3-8b')
    expect(localEntryAsBuiltin(entry!).role).toBe('local')
    // Not downloaded in CI — resolveExact should be null
    expect(resolveExactLocalRef('local:qwen3-8b')).toBeNull()
  })
})

it('limits retired model cleanup to confirmed, unchanged files in the owned directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eris-legacy-'))
  const name = 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf'
  const path = join(dir, name)
  const removed: string[] = []
  const trash = async (file: string) => { removed.push(file) }
  try {
    writeFileSync(path, 'test')
    writeFileSync(join(dir, 'other.gguf'), 'user')
    expect(legacyFiles(dir)).toEqual([{ name, bytes: 4 }])
    await trashLegacyFile(dir, '../' + name, async () => true, trash)
    await trashLegacyFile(dir, 'other.gguf', async () => true, trash)
    await trashLegacyFile(dir, name, async () => false, trash)
    await expect(trashLegacyFile(dir, name, async () => {
      writeFileSync(path, 'changed')
      return true
    }, trash)).rejects.toThrow('changed')
    expect(removed).toEqual([])
    await trashLegacyFile(dir, name, async () => true, trash)
    expect(removed).toEqual([path])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
