import { lineChanges } from './line-diff'

export type ReviewFile = {
  path: string
  base: string | null
  proposed: string | null
  current: string | null
  matches?: number
}
export type ReviewPlan = { token: string; files: ReviewFile[]; skipped: string[] }
export type ReviewSelection = { path: string; content: string | null }
type Side = 'proposed' | 'current'
type Edit = { start: number; end: number; lines: string[]; side: Side }
export type Region = {
  start: number
  base: string[]
  proposed: string[]
  current: string[]
  same: boolean
}

function edits(base: string, text: string, side: Side): Edit[] {
  if (base === text) return []
  return lineChanges(base, text).map((change) => {
    const start = change.oldLine - Number(change.kind === 'delete')
    return {
      start,
      end: start + (change.kind === 'delete' ? change.lines.length : 0),
      lines: change.kind === 'insert' ? change.lines : [],
      side
    }
  })
}

export function reviewRegions(original: string, proposed: string, current: string): Region[] {
  const base = original.split('\n')
  const all = [
    ...edits(original, proposed, 'proposed'),
    ...edits(original, current, 'current')
  ].sort((a, b) => a.start - b.start || a.end - b.end)
  const result: Region[] = []
  let cursor = 0
  function stable(end: number) {
    if (end <= cursor) return
    const lines = base.slice(cursor, end)
    result.push({ start: cursor, base: lines, proposed: lines, current: lines, same: true })
  }
  for (let i = 0; i < all.length;) {
    const start = all[i]!.start
    let end = start
    const group: Edit[] = []
    while (i < all.length && all[i]!.start <= end) {
      const item = all[i++]!
      group.push(item)
      end = Math.max(end, item.end)
    }
    stable(start)
    function render(side: Side) {
      let offset = start
      const rows: string[] = []
      for (const edit of group) {
        if (edit.side !== side) continue
        for (let i = offset; i < edit.start; i++) rows.push(base[i]!)
        for (const line of edit.lines) rows.push(line)
        offset = edit.end
      }
      return rows.concat(base.slice(offset, end))
    }
    result.push({
      start,
      base: base.slice(start, end),
      proposed: render('proposed'),
      current: render('current'),
      same: false
    })
    cursor = end
  }
  stable(base.length)
  return result
}

export function assembleRegions(regions: Region[], choices: Record<number, Side>) {
  return regions.flatMap((region, i) => region[choices[i] ?? 'current']).join('\n')
}
