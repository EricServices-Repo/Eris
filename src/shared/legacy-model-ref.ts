/** Retired bundled model identifiers must not remain fixed execution targets. */
export function isRetiredComposerModel(ref: string): boolean {
  return ['builtin:composer-lite', 'builtin:composer', 'composer'].includes(ref.trim())
}

export function migrateRetiredModel(ref: string): string {
  if (ref.trim() === 'builtin:composer-lite') return 'auto-local'
  return isRetiredComposerModel(ref) ? 'auto' : ref
}

/** Historical records can still contain names from an older model catalog. */
export function isLegacyModelRef(ref: string): boolean {
  return ref.startsWith('builtin:')
}

export function displayModelRef(ref: string): string {
  return ref.replace(/^builtin:/, '')
}
