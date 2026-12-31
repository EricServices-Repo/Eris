import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { posix, relative, resolve, sep } from 'node:path'
import { createCheckpoint, recordDeleteOp, recordWriteOp, restoreCheckpoint } from './checkpoints'
import { resolveInWorkspace, writeWorkspaceFile, deleteWorkspacePath } from './workspace-fs'
import { shouldSkipWorkspacePath, invalidateWorkspaceIgnoreCache } from './workspace-ignore'
import { runGit } from './git-service'
import type { ReviewFile, ReviewPlan, ReviewSelection } from '../../../src/shared/review-regions'

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })
function decode(data: Buffer) {
  if (data.length > 1_500_000 || data.includes(0)) throw Error('Unsupported text')
  return decoder.decode(data)
}

function target(root: string, path: string) {
  const file = resolveInWorkspace(root, path)
  if (
    !path ||
    file !== resolve(root, path) ||
    relative(root, file).split(sep).join('/') !== path ||
    /^\.git(?:\/|$)/i.test(path) ||
    shouldSkipWorkspacePath(root, path, false)
  )
    throw Error('Unsupported or excluded path ' + path)
  if (existsSync(file)) {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 1_500_000)
      throw Error('Only regular text files up to 1.5 MB can be reviewed')
  }
  return file
}

function current(root: string, path: string) {
  const file = target(root, path)
  return existsSync(file) ? decode(readFileSync(file)) : null
}

export async function replacementPlan(
  root: string,
  candidates: string[],
  find: string,
  replacement: string,
  include: string,
  exclude: string
) {
  if (!find || find.length > 4096 || replacement.length > 4096)
    throw Error('Supply a literal search and replacement of up to 4096 characters')
  const files: ReviewFile[] = [],
    skipped: string[] = []
  const matches = (path: string, glob: string) =>
    posix.matchesGlob(glob.includes('/') ? path : posix.basename(path), glob)
  let count = 0
  for (const path of candidates) {
    if ((include && !matches(path, include)) || (exclude && matches(path, exclude))) continue
    let text: string
    try {
      text = decode(await readFile(target(root, path)))
    } catch {
      skipped.push(path)
      continue
    }
    if (!text.includes(find)) continue
    const hits = text.split(find).length - 1
    count += text.length * 2 + hits * replacement.length
    if (files.length >= 250 || count > 4000000)
      throw Error('Preview exceeds 250 files or 4 million characters. Narrow the glob first.')
    files.push({
      path,
      base: text,
      current: text,
      proposed: text.replaceAll(find, () => replacement),
      matches: hits
    })
  }
  return { token: randomUUID(), files, skipped }
}

export async function worktreePlan(root: string, branch: string, tree: string) {
  const git = async (args: string[], cwd = root) => {
    const r = await runGit(cwd, args)
    if (r.code || r.stdout.includes('\ufffd') || r.stdout.length > 1_500_000)
      throw Error('Git could not read this text revision')
    return r.stdout
  }
  const commit = (await git(['rev-parse', '--verify', 'refs/heads/' + branch])).trim()
  const base = (await git(['merge-base', 'HEAD', commit])).trim()
  if ((await git(['rev-parse', 'HEAD'], tree)).trim() !== commit)
    throw Error('The job checkout has moved. Refresh the review.')
  // Include pending work without staging anything in either checkout.
  const changes = (
    await git(
      ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-status', '-z', base, '--'],
      tree
    )
  )
    .split('\0')
    .slice(0, -1)
  const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z'], tree))
    .split('\0')
    .filter(Boolean)
  const seen = new Set(changes.filter((_, i) => i % 2 === 1))
  for (const path of untracked) {
    if (seen.has(path))
      throw Error('Resolve staged and untracked versions of ' + path + ' before reviewing.')
    changes.push('A', path)
  }
  const files: ReviewFile[] = [],
    skipped: string[] = []
  let bytes = 0
  if (changes.length > 501) throw Error('Review smaller jobs of at most 250 files')
  for (let i = 0; i + 1 < changes.length; i += 2) {
    const status = changes[i]!,
      path = changes[i + 1]!
    try {
      const disk = current(root, path)
      if (!['M', 'A', 'D'].includes(status) || (status === 'A') !== (disk === null)) throw Error()
      const revision = async (ref: string) => {
        const listing = await git(['ls-tree', ref, '--', ':(literal)' + path])
        if (!listing.startsWith('100644 blob ')) throw Error()
        const text = await git(['show', ref + ':' + path])
        if (text.includes('\0')) throw Error()
        return disk?.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text
      }
      const original = status === 'A' ? null : await revision(base)
      const source = target(tree, path)
      if (status !== 'D') {
        const stat = lstatSync(source)
        const index = await git(['ls-files', '--stage', '--', ':(literal)' + path], tree)
        if (
          (index && !index.startsWith('100644 ')) ||
          (process.platform !== 'win32' && stat.mode & 0o111)
        )
          throw Error()
      }
      const proposed = current(tree, path)
      if ((proposed === null) !== (status === 'D')) throw Error()
      if (proposed === null && original !== disk) throw Error()
      bytes += (original?.length ?? 0) + (proposed?.length ?? 0) + (disk?.length ?? 0)
      files.push({ path, base: original, current: disk, proposed })
    } catch {
      skipped.push(path)
    }
    if (bytes > 4000000) throw Error('Review a smaller job')
  }
  return { token: randomUUID(), files, skipped }
}

export function applyPlan(root: string, plan: ReviewPlan, selection: ReviewSelection[]) {
  invalidateWorkspaceIgnoreCache(root)
  if (
    !Array.isArray(selection) ||
    !selection.length ||
    selection.length > plan.files.length ||
    new Set(selection.map((s) => s.path)).size !== selection.length
  )
    throw Error('Invalid selection')
  const edits = selection
    .map(({ path, content }) => {
      const file = plan.files.find((item) => item.path === path)
      if (
        !file ||
        (content === null) !== (file.proposed === null) ||
        (content !== null &&
          (typeof content !== 'string' || content.length > 4000000 || content.includes('\0')))
      )
        throw Error('Invalid file choice')
      if (current(root, path) !== file.current)
        throw Error('File changed. Refresh the preview for ' + path)
      return { path, before: file.current, content }
    })
    .filter((e) => e.content !== e.before)
  if (!edits.length) throw Error('No changes selected')
  const checkpoint = createCheckpoint(root)
  try {
    for (const { path, before, content } of edits) {
      if (current(root, path) !== before) throw Error('Concurrent change to ' + path)
      if (content === null) deleteWorkspacePath(root, path)
      else writeWorkspaceFile(root, path, content)
      try {
        const saved =
          content === null
            ? recordDeleteOp(root, checkpoint.id, path, before!, false)
            : recordWriteOp(root, checkpoint.id, path, before, content)
        if (!saved) throw Error('Could not save the undo checkpoint')
      } catch (error) {
        // Restore an unrecorded write only while our own postimage is still present.
        if (current(root, path) === content) {
          if (before === null) deleteWorkspacePath(root, path)
          else writeWorkspaceFile(root, path, before)
        }
        throw error
      }
    }
  } catch (error) {
    restoreCheckpoint(root, checkpoint.id)
    throw error
  }
  return checkpoint.id
}
