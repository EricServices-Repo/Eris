import { useState } from 'react'
import controls from '@/shared/operating-controls.json'
import type { AppSettings } from '@/shared/settings-schema'
import { ModelSetupCard } from './ModelSetupCard'
import { useDialogFocus } from '@/hooks/useDialogFocus'

interface Props {
  settings?: AppSettings | null
  onStrict?: () => Promise<void>
  open: boolean
  onFinished: () => void
  onCreateWorkspace: () => void
  onLinkWorkspace: () => void
  hasWorkspace: boolean
  hasReadyModel?: boolean
  onOpenModelsSettings: () => void
  onOpenProviders: () => void
  onModelsChanged: () => Promise<void>
  /** Start a guided first agent turn after setup */
  onStartFirstWin?: () => void
}

export function SetupWizard({
  open,
  settings,
  onStrict,
  onFinished,
  onCreateWorkspace,
  onLinkWorkspace,
  hasWorkspace,
  hasReadyModel,
  onOpenModelsSettings,
  onOpenProviders,
  onModelsChanged,
  onStartFirstWin
}: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const dialogRef = useDialogFocus(onFinished)
  if (!open) return null
  return (
    <div className="modal-backdrop">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Welcome to Eris"
        ref={dialogRef}
      >
        <h2>Welcome to Eris</h2>
        {settings && (
          <section aria-label="Operating controls">
            <p>
              <strong>Command approval · {settings.agent.commandApproval}</strong> —{' '}
              {controls['agent.commandApproval']}
            </p>
            {onStrict && settings.agent.commandApproval !== 'strict' && (
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setSaving(true)
                  setError('')
                  try {
                    await onStrict()
                  } catch (e) {
                    setError(String(e))
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                Ask before every command
              </button>
            )}
            {error && <p role="alert">{error}</p>}
            <details>
              <summary>
                {settings.agent.maxConcurrentTasks} chat slots · Profile sync{' '}
                {settings.ericServices.syncEnabled ? 'on' : 'off'}
              </summary>
              <p>{controls['agent.maxConcurrentTasks']}</p>
              <p>{controls['agent.autoKeepDiffs']}</p>
              <p>{controls['ericServices.syncEnabled']} Manage exclusions under Account.</p>
            </details>
          </section>
        )}
        {!hasReadyModel && (
          <ModelSetupCard
            onChanged={onModelsChanged}
            onOpenModels={onOpenModelsSettings}
            onOpenProviders={onOpenProviders}
          />
        )}
        {!hasWorkspace && (
          <>
            <button onClick={onCreateWorkspace}>Create workspace</button>
            <button onClick={onLinkWorkspace}>Open workspace</button>
          </>
        )}
        {hasWorkspace && hasReadyModel && onStartFirstWin && (
          <button disabled={saving} onClick={onStartFirstWin}>
            Try an agent task
          </button>
        )}
        <button onClick={onFinished}>Continue</button>
      </div>
    </div>
  )
}
