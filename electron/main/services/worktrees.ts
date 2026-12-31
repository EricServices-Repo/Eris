import { readFileSync, existsSync, mkdirSync, symlinkSync } from 'fs'
import { join, resolve } from 'path'
import { userDataRoot } from './paths'
import { workspaceKey } from './workspace-trust'
import { runGit } from './git-service'

export interface WorktreeInfo {
  path: string
  branch: string
  dependenciesMode?: 'linked' | 'isolated' | 'missing'
  destinationBranch?: string
  baseSha?: string
}

export function worktreeRoot(workspacePath: string): string {
  return join(userDataRoot(), 'worktrees', workspaceKey(workspacePath).replace(/[\\/:]/g, '_'))
}

export function agentBranchName(jobId: string): string {
  return `eris/agent/${jobId.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24)}`
}

export async function isGitRepo(workspacePath: string): Promise<boolean> {
  const res = await runGit(workspacePath, ['rev-parse', '--is-inside-work-tree'])
  return res.code === 0 && res.stdout.trim() === 'true'
}

export async function addAgentWorktree(
  workspacePath: string,
  jobId: string,
  linkNodeModules: boolean
): Promise<WorktreeInfo> {
  if (!(await isGitRepo(workspacePath))) {
    throw new Error('Background agents need a git repository so each run can have its own worktree')
  }
  const destination = await runGit(workspacePath, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const base = await runGit(workspacePath, ['rev-parse', 'HEAD'])
  if (destination.code !== 0 || base.code !== 0)
    throw new Error('Choose an integration branch before starting a background job')
  const branch = agentBranchName(jobId)
  const dest = join(worktreeRoot(workspacePath), jobId)
  mkdirSync(worktreeRoot(workspacePath), { recursive: true })
  const add = await runGit(
    workspacePath,
    ['worktree', 'add', '-b', branch, dest, base.stdout.trim()],
    60_000
  )
  if (add.code !== 0) {
    throw new Error(add.stderr.trim() || add.stdout.trim() || 'git worktree add failed')
  }
  let dependenciesMode: WorktreeInfo['dependenciesMode'] = existsSync(join(dest, 'node_modules'))
    ? 'isolated'
    : 'missing'
  const matches = (name: string) => {
    const a = join(workspacePath, name),
      b = join(dest, name)
    if (!existsSync(a) || !existsSync(b)) return !existsSync(a) && !existsSync(b)
    return readFileSync(a).equals(readFileSync(b))
  }
  if (
    linkNodeModules &&
    ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].every(matches)
  ) {
    const src = join(workspacePath, 'node_modules')
    const target = join(dest, 'node_modules')
    if (existsSync(src) && !existsSync(target)) {
      try {
        symlinkSync(src, target, 'junction')
        dependenciesMode = 'linked'
      } catch {
        // optional
      }
    }
  }
  return {
    path: dest,
    dependenciesMode,
    branch,
    destinationBranch: destination.stdout.trim(),
    baseSha: base.stdout.trim()
  }
}

export async function removeAgentWorktree(
  workspacePath: string,
  info: WorktreeInfo
): Promise<void> {
  // A previous attempt can remove the checkout but fail to delete its merged branch.
  if (existsSync(info.path)) {
    const clean = await runGit(info.path, ['status', '--porcelain', '--untracked-files=all'])
    if (clean.code || clean.stdout)
      throw new Error('Worktree retained. Commit or export pending changes in ' + info.path)
    const removed = await runGit(workspacePath, ['worktree', 'remove', info.path], 60_000)
    if (removed.code) throw new Error(removed.stderr || 'Worktree cleanup failed')
  } else {
    const registered = await runGit(workspacePath, ['worktree', 'list', '--porcelain', '-z'])
    if (
      registered.code ||
      registered.stdout
        .split('\0')
        .some(
          (line) => line.startsWith('worktree ') && resolve(line.slice(9)) === resolve(info.path)
        )
    )
      throw Error('Worktree is inaccessible. Reconnect it and retry.')
  }
  // Keep unmerged branches as a recovery point on explicit discard.
  const integrated = await runGit(workspacePath, [
    'merge-base',
    '--is-ancestor',
    info.branch,
    'HEAD'
  ])
  if (integrated.code === 0) {
    const deleted = await runGit(workspacePath, ['branch', '-d', info.branch])
    if (deleted.code) throw new Error(deleted.stderr || 'Branch cleanup failed')
  }
}

export async function diffWorktree(
  workspacePath: string,
  branch: string,
  tree?: string
): Promise<{
  ok: boolean
  diff: string
  error?: string
  review?: { source: string; destination: string }
}> {
  const [head, job] = await Promise.all(
    ['HEAD', 'refs/heads/' + branch].map((ref) =>
      runGit(workspacePath, ['rev-parse', '--verify', ref])
    )
  )
  if (!head || !job || head.code || job.code)
    return { ok: false, diff: '', error: 'Missing job or destination' }
  const review = { source: job.stdout.trim(), destination: head.stdout.trim() }
  const res = await runGit(
    workspacePath,
    ['diff', review.destination + '...' + review.source],
    60_000
  )
  if (res.code !== 0 && !res.stdout) {
    return { ok: false, diff: '', error: res.stderr.trim() || 'diff failed' }
  }
  if (res.code) return { ok: false, diff: '', error: 'Incomplete branch diff' }
  const diff = res.stdout
  if (tree) {
    const status = await runGit(tree, ['status', '--short', '--untracked-files=all'])
    const pending = await runGit(tree, ['diff', 'HEAD', '--'])
    if (status.code || pending.code)
      return { ok: false, diff: '', error: 'Cannot inspect job files' }
    if (status.stdout)
      return {
        ok: true,
        diff:
          'Pending work in ' +
          tree +
          '\nCommit changes here before merging.\n' +
          status.stdout +
          '\n' +
          pending.stdout +
          '\nCommitted changes\n' +
          diff
      }
  }
  const preview = await runGit(
    workspacePath,
    ['merge-tree', '--write-tree', review.destination, review.source],
    60000
  )
  if (preview.code)
    return {
      ok: true,
      diff:
        'Merge preview failed. Resolve in the job checkout.\n' +
        preview.stdout +
        preview.stderr +
        '\n' +
        diff
    }
  return {
    ok: true,
    review,
    diff:
      'Job ' +
      review.source +
      ' → destination ' +
      review.destination +
      '\n' +
      (diff || '(no changes)')
  }
}

export async function mergeAgentBranch(
  workspacePath: string,
  branch: string,
  expected?: { branch: string; baseSha: string; tree?: string; sourceSha?: string }
): Promise<{ ok: boolean; error?: string; output?: string; commit?: string }> {
  if (!expected) return { ok: false, error: 'An integration baseline is required' }
  const target = await runGit(workspacePath, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const head = await runGit(workspacePath, ['rev-parse', 'HEAD'])
  const dirty = await runGit(workspacePath, ['status', '--porcelain'])
  if (
    target.code !== 0 ||
    head.code !== 0 ||
    target.stdout.trim() !== expected.branch ||
    head.stdout.trim() !== expected.baseSha
  )
    return {
      ok: false,
      error: 'Integration branch or baseline changed. Rebase and review the job before merging.'
    }
  if (dirty.code !== 0 || dirty.stdout.trim())
    return { ok: false, error: 'Save or commit destination changes before integrating the job.' }
  const source = await runGit(workspacePath, ['rev-parse', '--verify', 'refs/heads/' + branch])
  const sha = source.stdout.trim()
  if (source.code || !sha || (expected.sourceSha && expected.sourceSha !== sha))
    return { ok: false, error: 'Job commit changed. Review again.' }
  if (expected.tree) {
    const current = await runGit(expected.tree, ['rev-parse', 'HEAD'])
    const changes = await runGit(expected.tree, ['status', '--porcelain', '--untracked-files=all'])
    if (current.code || current.stdout.trim() !== sha || changes.code || changes.stdout)
      return {
        ok: false,
        error:
          'Job has pending changes or a different checkout. Review and commit in ' + expected.tree
      }
  }
  const res = await runGit(workspacePath, ['merge', '--no-ff', '--no-edit', sha], 60_000)
  const output = [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
  if (res.code !== 0) return { ok: false, error: output || 'merge failed', output }
  const commit = await runGit(workspacePath, ['rev-parse', 'HEAD'])
  const check = await runGit(workspacePath, ['merge-base', '--is-ancestor', sha, 'HEAD'])
  if (check.code || commit.code || !commit.stdout.trim())
    return { ok: false, error: 'Could not confirm integration. Worktree retained.' }
  return { ok: true, output, commit: commit.stdout.trim() }
}
