import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  assembleRegions,
  reviewRegions,
  type ReviewFile,
  type ReviewSelection
} from '@/shared/review-regions'

type Choice = Record<number, 'proposed' | 'current'>

function FileReview({
  file,
  onSelect,
  editor
}: {
  file: ReviewFile
  editor: boolean
  onSelect: (choice?: ReviewSelection) => void
}) {
  const [regions] = useState(() =>
    reviewRegions(file.base ?? '', file.proposed ?? '', file.current ?? '')
  )
  const [choices, setChoices] = useState<Choice>({})
  const [enabled, setEnabled] = useState(false)
  const [manual, setManual] = useState<string>()
  const whole = file.proposed === null || file.current === null
  const content = (next: Choice) => (whole ? file.proposed : assembleRegions(regions, next))
  function choose(next: Choice, active = true) {
    setEnabled(active)
    setChoices(next)
    setManual(undefined)
    onSelect(active ? { path: file.path, content: content(next) } : undefined)
  }
  const all = (): Choice =>
    Object.fromEntries<'current' | 'proposed'>(
      regions.map((r, i) => [
        i,
        JSON.stringify(r.proposed) === JSON.stringify(r.base) && file.base !== null
          ? 'current'
          : 'proposed'
      ])
    )
  return (
    <section className="review-file">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => choose(all(), e.target.checked)}
        />
        {file.proposed === null ? 'Delete' : file.current === null ? 'Create' : 'Update'}{' '}
        {file.path}
        {file.matches !== undefined && ' · ' + file.matches + ' matches'}
      </label>
      {regions.map((r, i) =>
        r.same ? null : (
          <div key={i}>
            <small>Line {r.start + 1}</small>
            <div className="review-sides">
              {(['base', 'current', 'proposed'] as const).map((side) => (
                <div key={side}>
                  {side === 'base' || whole ? (
                    <strong>{side}</strong>
                  ) : (
                    <button
                      className={
                        'btn ' +
                        (enabled && (choices[i] ?? 'current') === side ? 'btn-primary' : '')
                      }
                      onClick={() => choose({ ...choices, [i]: side })}
                    >
                      {side === 'current' ? 'Keep disk' : editor ? 'Use editor' : 'Use proposal'}
                    </button>
                  )}
                  <pre>{r[side].join('\n') || '∅'}</pre>
                </div>
              ))}
            </div>
          </div>
        )
      )}
      {enabled && !whole && (
        <details>
          <summary>Inspect or edit final text</summary>
          <textarea
            aria-label={'Merged text for ' + file.path}
            rows={10}
            value={manual ?? content(choices) ?? ''}
            onChange={(e) => {
              const text = file.current?.includes('\r\n')
                ? e.target.value.replace(/\n/g, '\r\n')
                : e.target.value
              setManual(text)
              onSelect({ path: file.path, content: text })
            }}
          />
        </details>
      )}
    </section>
  )
}

export function reviewFiles(files: ReviewFile[], skipped: string[] = [], editor = false) {
  return new Promise<ReviewSelection[]>((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.className = 'eris-review'
    document.body.append(dialog)
    const root = createRoot(dialog)
    function close(value: ReviewSelection[]) {
      dialog.close()
      root.unmount()
      dialog.remove()
      resolve(value)
    }
    dialog.oncancel = (e) => {
      e.preventDefault()
      close([])
    }
    function Review() {
      const [selected, set] = useState(new Map<string, ReviewSelection>())
      return (
        <>
          <h2>{editor ? 'Resolve changes' : 'Review proposed edits'}</h2>
          <p>
            Compare the original, current disk and proposed versions. Select files or individual
            changes. Unselected regions keep the disk version.
          </p>
          {skipped.length > 0 && (
            <p role="alert">Excluded from this preview · {skipped.join(', ')}</p>
          )}
          {!files.length && <p>No eligible text changes</p>}
          {files.map((file) => (
            <FileReview
              key={file.path}
              file={file}
              editor={editor}
              onSelect={(choice) =>
                set((old) => {
                  const next = new Map(old)
                  if (choice) next.set(file.path, choice)
                  else next.delete(file.path)
                  return next
                })
              }
            />
          ))}
          <footer>
            <button className="btn" onClick={() => close([])}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={!selected.size}
              onClick={() => close([...selected.values()])}
            >
              {editor ? 'Save merged text' : 'Apply selected files (' + selected.size + ')'}
            </button>
          </footer>
        </>
      )
    }
    root.render(<Review />)
    dialog.showModal()
  })
}

export async function applyReview(plan: import('@/shared/review-regions').ReviewPlan) {
  const selected = await reviewFiles(plan.files, plan.skipped)
  if (!selected.length) return
  return window.ide.applyReviewedFiles(plan.token, selected)
}
