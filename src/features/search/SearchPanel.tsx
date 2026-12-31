import { useCallback, useEffect, useRef, useState } from 'react'

type Mode = 'grep' | 'files' | 'symbols'

interface Props {
  open: boolean
  workspacePath: string | null
  onClose: () => void
  onOpenPath: (path: string, line?: number) => void
}

export function SearchPanel({ open, workspacePath, onClose, onOpenPath }: Props) {
  const [mode, setMode] = useState<Mode>('grep')
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [exclude, setExclude] = useState('')
  const [checkpoint, setCheckpoint] = useState('')
  const [glob, setGlob] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [grepHits, setGrepHits] = useState<Array<{ path: string; line: number; text: string }>>([])
  const [paths, setPaths] = useState<string[]>([])
  const [symbols, setSymbols] = useState<
    Array<{ name: string; kind: string; path: string; line: number }>
  >([])

  const active = useRef<string | undefined>(undefined)
  const [ceiling, setCeiling] = useState(400)
  const [limit, setLimit] = useState(40)
  const stop = useCallback(() => {
    const id = active.current
    if (id) void window.ide.cancelSearch(id).catch(() => {})
    active.current = undefined
  }, [])
  const revision = useRef(0)
  useEffect(
    () =>
      window.ide.onSearchProgress?.((batch) => {
        if (batch.id !== active.current) return
        if (batch.hits.length) setGrepHits((rows) => [...rows, ...batch.hits])
        if (batch.paths.length) setPaths((rows) => [...rows, ...batch.paths])
      }),
    []
  )
  const invalidate = useCallback(() => {
    revision.current++
    stop()
  }, [stop])
  useEffect(() => {
    setPaths([])
    setGrepHits([])
    setSymbols([])
    setBusy(false)
    setError(null)
    return invalidate
  }, [query, mode, workspacePath, glob, open, invalidate])
  const run = useCallback(
    async (cap = 400) => {
      if (!workspacePath || !query.trim()) return
      stop()
      const token = ++revision.current
      setLimit(cap === 400 ? 40 : Math.min(ceiling + 40, cap))
      setCeiling(cap)
      setGrepHits([])
      setPaths([])
      const id = crypto.randomUUID()
      active.current = id
      setBusy(true)
      setError(null)
      try {
        if (mode === 'grep') {
          const r = await window.ide.searchGrep(query.trim(), glob.trim() || undefined, id, cap)
          if (token !== revision.current) return
          if (!r.ok) setError(r.detail.split('\n')[0] || 'Search failed')
          setGrepHits(r.hits || [])
          setPaths([])
          setSymbols([])
        } else if (mode === 'files') {
          const r = await window.ide.searchGlob(query.trim(), id, cap)
          if (token !== revision.current) return
          if (!r.ok) setError(r.detail.split('\n')[0] || 'File search failed')
          setPaths(r.paths || [])
          setGrepHits([])
          setSymbols([])
        } else {
          const r = await window.ide.searchSymbols(query.trim())
          if (token !== revision.current) return
          setSymbols(r.hits || [])
          setGrepHits([])
          setPaths([])
        }
      } catch (err) {
        if (token !== revision.current) return
        setError(err instanceof Error ? err.message : 'Search failed')
      } finally {
        if (token === revision.current) {
          active.current = undefined
          setBusy(false)
        }
      }
    },
    [workspacePath, query, glob, mode, stop, ceiling]
  )

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="search-panel">
      <div className="terminal-bar">
        <strong>Search</strong>
        <div className="diff-actions">
          <button
            type="button"
            className={`btn ${mode === 'grep' ? 'btn-primary' : ''}`}
            onClick={() => setMode('grep')}
          >
            Text
          </button>
          <button
            type="button"
            className={`btn ${mode === 'files' ? 'btn-primary' : ''}`}
            onClick={() => setMode('files')}
          >
            Files
          </button>
          <button
            type="button"
            className={`btn ${mode === 'symbols' ? 'btn-primary' : ''}`}
            onClick={() => setMode('symbols')}
          >
            Symbols
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <form
        className="search-form"
        onSubmit={(e) => {
          e.preventDefault()
          void run()
        }}
      >
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={
            mode === 'grep' ? 'Search text / regex' : mode === 'files' ? '**/*.tsx' : 'Symbol name'
          }
        />
        {mode === 'grep' && (
          <input
            value={glob}
            onChange={(e) => setGlob(e.target.value)}
            placeholder="glob (optional) e.g. *.ts"
            style={{ maxWidth: 160 }}
          />
        )}
        <button type="submit" className="btn btn-primary" disabled={busy || !query.trim()}>
          {busy ? '…' : 'Search'}
        </button>
        {busy && (
          <button
            className="btn"
            type="button"
            onClick={() => {
              stop()
              revision.current++
              setBusy(false)
              setError('Search cancelled')
            }}
          >
            Stop
          </button>
        )}
      </form>
      {error && <div className="git-error">{error}</div>}
      {mode === 'grep' && (
        <details className="review-file">
          <summary>Replace literal text across files</summary>
          <p>
            Uses the exact search text and include glob above. Reviews eligible workspace text files
            independently of the result list.
          </p>
          <input
            aria-label="Replace with"
            placeholder="Replace with"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <input
            aria-label="Exclude glob"
            placeholder="Exclude glob"
            value={exclude}
            onChange={(e) => setExclude(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={busy || !query}
            onClick={async () => {
              const version = ++revision.current
              setBusy(true)
              setError(null)
              try {
                const { applyReview } = await import('../editor/ReviewDialog')
                const plan = await window.ide.previewReplacement(
                  query,
                  replacement,
                  glob.trim(),
                  exclude.trim()
                )
                if (version !== revision.current) return
                const id = await applyReview(plan)
                if (id) {
                  setCheckpoint(id)
                  setGrepHits([])
                }
              } catch (err) {
                setError(String(err))
              } finally {
                if (version === revision.current) setBusy(false)
              }
            }}
          >
            Preview replacements
          </button>
          {checkpoint && (
            <button
              className="btn"
              type="button"
              onClick={async () => {
                try {
                  await window.ide.restoreCheckpoint(checkpoint)
                  setCheckpoint('')
                  setGrepHits([])
                } catch (err) {
                  setError(String(err))
                }
              }}
            >
              Undo replacement
            </button>
          )}
        </details>
      )}
      {!busy && ceiling < 4000 && Math.max(grepHits.length, paths.length) >= ceiling && (
        <button type="button" className="btn" onClick={() => void run(Math.min(4000, ceiling * 2))}>
          Extend scan to {Math.min(4000, ceiling * 2)} results
        </button>
      )}
      {Math.max(grepHits.length, paths.length, symbols.length) > limit && (
        <button type="button" className="btn" onClick={() => setLimit((n) => n + 40)}>
          Show more results
        </button>
      )}
      <div className="search-results">
        {mode === 'grep' &&
          grepHits.slice(0, limit).map((h, i) => (
            <button
              key={`${h.path}:${h.line}:${i}`}
              type="button"
              className="search-hit"
              onClick={() => onOpenPath(h.path, h.line)}
            >
              <span className="search-hit-path">
                {h.path}:{h.line}
              </span>
              <span className="search-hit-text">{h.text}</span>
            </button>
          ))}
        {mode === 'files' &&
          paths.slice(0, limit).map((p) => (
            <button key={p} type="button" className="search-hit" onClick={() => onOpenPath(p)}>
              <span className="search-hit-path">{p}</span>
            </button>
          ))}
        {mode === 'symbols' &&
          symbols.slice(0, limit).map((s, i) => (
            <button
              key={`${s.path}:${s.line}:${i}`}
              type="button"
              className="search-hit"
              onClick={() => onOpenPath(s.path, s.line)}
            >
              <span className="diff-op">{s.kind}</span>
              <span className="search-hit-path">
                {s.name} — {s.path}:{s.line}
              </span>
            </button>
          ))}
        {!busy && !error && grepHits.length === 0 && paths.length === 0 && symbols.length === 0 && (
          <div className="chat-empty">Enter a query and search the workspace.</div>
        )}
      </div>
    </div>
  )
}
