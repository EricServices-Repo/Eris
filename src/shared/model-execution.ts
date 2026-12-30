import type { AppSettings } from './settings-schema'

export type ExecutionPolicy = 'fixed' | 'auto-local' | 'auto-any'

/** The composer and host must agree even when a workspace restricts Auto-any. */
export function executionPolicy(settings: AppSettings | null, selected: string): ExecutionPolicy {
  if (selected.trim() && !isAutomaticModelSelection(selected)) return 'fixed'
  const routing = settings?.agent.routing
  if (selected === 'auto-local' || routing?.workspaceLocalOnly || routing?.profile === 'local')
    return 'auto-local'
  if (selected === 'auto-any') return 'auto-any'
  return settings?.models.defaultModel === 'auto-local' ? 'auto-local' : 'auto-any'
}

/** Stable persisted values shared by the renderer, intake and context inspector. */
export function isAutomaticModelSelection(value: string | undefined): boolean {
  return value === 'auto' || value === 'auto-local' || value === 'auto-any'
}
