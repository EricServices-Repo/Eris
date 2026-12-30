import { expect, it } from 'vitest'
import { updateRename, matchesRename } from '../src/shared/next-edit'
import { nextRename } from '../src/workers/rename-symbol'

it.each(['javascript', 'typescript'])('finds the next use in %s past comments, strings and shadowed names', language => {
  const source = 'const total = 1; // x\nfunction f(x) { return x }\nconsole.log("x", x)'
  const edit = { start: 6, oldName: 'x', newName: 'total' }
  const target = nextRename(source, edit, language)!
  expect(target).toEqual({ ...edit, start: source.lastIndexOf('x') })
  expect(matchesRename(source, target)).toBe(true)
  expect(matchesRename(source.replace(', x)', ', xy)'), target)).toBe(false)
  expect(source.slice(0, target.start) + target.newName + source.slice(target.start + 1)).toContain('log("x", total)')
})

it('wraps to a previous use and ignores strings or unrelated names', () => {
  const source = 'let count = 0; value++'
  const edit = { start: source.indexOf('value'), oldName: 'count', newName: 'value' }
  expect(nextRename(source, edit, 'typescript')?.start).toBe(4)
  expect(nextRename('let z = 0; "x"', { start: 4, oldName: 'x', newName: 'z' }, 'javascript')).toBeUndefined()
  expect(nextRename(source, { ...edit, start: 3 }, 'typescript')).toBeUndefined()
})

it('tracks one replacement while typing and drops unrelated edits', () => {
  const first = updateRename({ start: 5, oldName: 'key', newName: 'key' }, 5, 3, 'i')
  const last = updateRename(first, 6, 0, 'd')
  expect(last).toEqual({ start: 5, oldName: 'key', newName: 'id' })
  expect(updateRename(last, 10, 0, 'x')).toBeUndefined()
  expect(updateRename(last, 5, 2, 'a()')).toBeUndefined()
})

it('does not suggest reserved words or conflicting identifiers', () => {
  for (const newName of ['class', 'occupied']) {
    const after = 'let ' + newName + ' = 1; let occupied = 2; console.log(x)'
    expect(nextRename(after, { start: 4, oldName: 'x', newName }, 'typescript')).toBeUndefined()
  }
})
