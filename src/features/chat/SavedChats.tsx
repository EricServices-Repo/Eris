import { useState } from 'react'
import type { ChatHit, ChatQuery } from '@/shared/workbench'

export function SavedChats({ open }: { open: (hit: ChatHit) => Promise<void> }) {
  const [outside, setOutside] = useState<string>()
  const [hits, setHits] = useState<ChatHit[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <details className="review-file saved-chats">
      <summary>Search all saved chats</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          const field = (key: string) => String(data.get(key) || '').trim()
          setOutside(undefined)
          setBusy(true)
          setNote('Searching local history…')
          setHits([])
          try {
            const result = await window.ide.searchSavedChats({
              text: field('query'),
              role: (field('role') || undefined) as ChatQuery['role'],
              since: field('since') ? Date.parse(field('since') + 'T00:00:00') : undefined,
              project: field('project'),
              thread: field('thread')
            })
            setHits(result.hits)
            setNote(
              (result.hits.length === 100
                ? 'Showing 100 matches. Narrow your search.'
                : result.hits.length + ' matches') +
                (result.skipped.length
                  ? ' · Unavailable projects ' + result.skipped.join(', ')
                  : '')
            )
          } catch (error) {
            setNote(String(error))
          } finally {
            setBusy(false)
          }
        }}
      >
        <input
          name="query"
          aria-label="Find saved text"
          placeholder="Message text"
          required
          maxLength={256}
        />
        <input name="project" aria-label="Project name" placeholder="Any project" />
        <input name="thread" aria-label="Conversation title" placeholder="Any conversation" />
        <input name="since" aria-label="Since date" type="date" />
        <select name="role" aria-label="Author">
          <option value="">Any author</option>
          <option value="user">Me</option>
          <option value="assistant">Assistant</option>
        </select>
        <button className="btn" disabled={busy}>
          Search
        </button>
      </form>
      <small role="status">{note}</small>
      {outside !== undefined && (
        <section>
          <button type="button" className="btn" onClick={() => setOutside(undefined)}>
            Close message
          </button>
          <pre>{outside}</pre>
        </section>
      )}
      {hits.map((hit) => (
        <button
          type="button"
          className="workbench-row"
          key={hit.project + ':' + hit.thread + ':' + hit.message}
          onClick={() =>
            void (
              hit.project
                ? open(hit)
                : window.ide
                    .outsideChatMessage(hit.thread, hit.message, hit.ordinal)
                    .then(setOutside)
            ).catch((e) => setNote(String(e)))
          }
        >
          <strong>
            {hit.name} · {hit.title}
          </strong>{' '}
          · {new Date(hit.createdAt).toLocaleDateString()}
          <br />
          {hit.excerpt}
        </button>
      ))}
    </details>
  )
}
