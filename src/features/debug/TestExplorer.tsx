import { useState, useEffect } from 'react'
import type { TestGroup, SuiteReport } from '@/shared/workbench'

export function TestExplorer({ open }: { open: (path: string, line?: number) => void }) {
  const [groups, setGroups] = useState<TestGroup[]>([])
  const [report, setReport] = useState<SuiteReport>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState('')
  useEffect(
    () => window.ide.onWorkspaceFsChanged?.(() => setReport((r) => r && { ...r, stale: true })),
    []
  )
  const run = async (targets: Array<{ file: string; line?: number }>) => {
    setBusy(true)
    setError('')
    try {
      setReport(await window.ide.runTests(targets))
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const failed = report?.cases.filter((c) => c.status === 'failed') ?? []
  return (
    <details className="review-file">
      <summary>Test explorer · Vitest</summary>
      <div className="diff-actions">
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            setError('')
            void window.ide
              .discoverTests()
              .then(setGroups)
              .catch((e) => setError(String(e)))
          }}
        >
          Discover
        </button>
        <button className="btn" disabled={busy} onClick={() => void run([])}>
          Run root suite
        </button>
        {busy && (
          <button className="btn" onClick={() => void window.ide.stopTests()}>
            Stop tests
          </button>
        )}
        {failed.length > 0 && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => void run(failed.map(({ file, line }) => ({ file, line })))}
          >
            Rerun failures
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {report && (
        <section aria-live="polite">
          <strong>
            {report.check?.status === 'skipped' ? 'Skipped' : report.ok ? 'Passed' : 'Failed'} ·{' '}
            {report.check?.testCount ?? report.cases.length} cases · {report.revision.slice(0, 9)}{' '}
            {report.stale ? ' · stale' : ''}
          </strong>
          {report.detail && <pre>{report.detail}</pre>}
          {failed.map((c, i) => (
            <details key={i}>
              <summary>
                {c.file} · {c.name}
              </summary>
              <button className="btn" onClick={() => open(c.file, c.line)}>
                Open failure
              </button>
              <pre>{c.detail}</pre>
            </details>
          ))}
        </section>
      )}
      <input
        aria-label="Filter tests"
        placeholder="Filter test files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {groups
        .filter((g) => g.file.toLowerCase().includes(filter.toLowerCase()))
        .map((g) => (
          <details key={g.file}>
            <summary>{g.file}</summary>
            <button className="btn" disabled={busy} onClick={() => void run([{ file: g.file }])}>
              Run file
            </button>
            {g.tests.map((t) => (
              <button
                className="workbench-row"
                disabled={busy}
                key={t.line}
                onClick={() => void run([{ file: g.file, line: t.line }])}
              >
                Run · {t.name}
              </button>
            ))}
          </details>
        ))}
    </details>
  )
}
