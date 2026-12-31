import { useState, useEffect } from 'react'
import type { GithubRow } from '@/shared/workbench'

export function GithubDashboard({ open }: { open: (path: string) => void }) {
  const [data, setData] = useState<{ sha: string; rows: GithubRow[] }>()
  const [status, setStatus] = useState('')
  const [filter, setFilter] = useState('')
  const refresh = async () => {
    setStatus('Refreshing…')
    setData(undefined)
    try {
      setData(await window.ide.githubDashboard())
      setStatus('')
    } catch (e) {
      setStatus(String(e))
    }
  }
  useEffect(() => {
    if (!data) return
    const timer = setInterval(
      () =>
        void window.ide
          .gitHead()
          .then((head) => {
            if (head !== data.sha) {
              setData(undefined)
              setStatus('Revision changed. Refresh GitHub.')
            }
          })
          .catch(() => setData(undefined)),
      10000
    )
    return () => clearInterval(timer)
  }, [data])
  return (
    <details className="review-file">
      <summary>GitHub · issues, checks and alerts</summary>
      <button className="btn" onClick={() => void refresh()}>
        Refresh GitHub
      </button>
      <small role="status">{status}</small>
      {data && (
        <>
          <p>
            Checks at local HEAD {data.sha.slice(0, 9)} · Repository alerts include default branch
            findings
          </p>
          <input
            aria-label="Filter GitHub"
            placeholder="Filter by category or text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {data.rows
            .filter((r) =>
              [r.category, r.state, r.path, r.label]
                .join(' ')
                .toLowerCase()
                .includes(filter.toLowerCase())
            )
            .map((row, i) => (
              <div key={i} className="workbench-row">
                <strong>
                  {row.category} · {row.state}
                </strong>{' '}
                {row.label}
                {row.path && (
                  <button className="btn" onClick={() => open(row.path!)}>
                    {row.path}
                  </button>
                )}
                {row.url && (
                  <>
                    <button className="btn" onClick={() => void window.ide.openExternal(row.url!)}>
                      View on GitHub
                    </button>
                    <button
                      className="btn"
                      onClick={() =>
                        window.dispatchEvent(
                          new CustomEvent('eris:repair-draft', {
                            detail:
                              'Investigate ' +
                              row.category +
                              ' ' +
                              row.url +
                              ' in the current workspace.' +
                              (row.path ? ' Review ' + row.path + '.' : '') +
                              ' Propose a focused fix and regression test. Do not publish changes.'
                          })
                        )
                      }
                    >
                      Draft repair
                    </button>
                  </>
                )}
              </div>
            ))}
        </>
      )}
    </details>
  )
}
