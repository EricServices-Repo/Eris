import { readFileSync } from 'node:fs'
import type { BuiltinModelManifestEntry } from '../../../src/shared/settings-schema'
import { legacyModelFilename } from './legacy-model-files'
import { modelsManifestPath } from './paths'

/** Metadata for historical transcripts only. Retired refs cannot start inference. */
export function findLegacyEntry(ref: string): BuiltinModelManifestEntry | null {
  const filename = legacyModelFilename(ref)
  if (!filename) return null
  const manifest = JSON.parse(readFileSync(modelsManifestPath(), 'utf8')) as {
    localModels?: BuiltinModelManifestEntry[]
  }
  const entry = manifest.localModels?.find((item) => item.filename === filename)
  return entry ? { ...entry, ref, role: 'local', tier: 'full' } : null
}
