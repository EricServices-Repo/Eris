import { requireOnline } from './offline'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { runGit } from './git-service'
import { resolveInWorkspace } from './workspace-fs'
import { buildWorkspaceProcessEnv } from './workspace-env'
import type { SuiteReport, TestCase, TestGroup } from '../../../src/shared/workbench'

export async function discoverTests(root: string, paths: string[]): Promise<TestGroup[]> {
  const groups: TestGroup[] = []
  for (const file of paths) {
    if (!/\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(file)) continue
    const source = await readFile(resolveInWorkspace(root, file), 'utf8')
    const tests: TestGroup['tests'] = []
    source.split('\n').forEach((line, i) => {
      const match =
        /^\s*(?:it|test)(?:\.(?:only|skip|todo|concurrent))*\s*\(\s*(['"`])(.+?)\1/.exec(line)
      if (match) tests.push({ name: match[2]!, line: i + 1 })
    })
    groups.push({ file, tests })
  }
  return groups
}

export async function projectRevision(root: string) {
  const [head, status, diff] = await Promise.all([
    runGit(root, ['rev-parse', 'HEAD']),
    runGit(root, ['status', '--porcelain', '-z', '--untracked-files=all']),
    runGit(root, ['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD'])
  ])
  if (head.code || status.code || diff.code) return ''
  const hash = createHash('sha256').update(status.stdout).update(diff.stdout)
  let budget = 16 * 1024 * 1024
  for (const row of status.stdout.split('\0')) {
    if (row.startsWith('?? ')) {
      try {
        const file = resolveInWorkspace(root, row.slice(3))
        const info = await lstat(file)
        budget -= info.size
        if (!info.isFile() || budget < 0) return ''
        hash.update(await readFile(file))
      } catch {
        return ''
      }
    }
  }
  return head.stdout.trim() + ':' + hash.digest('hex')
}

type Target = { file: string; line?: number }
export async function runTestSelection(
  root: string,
  targets: Target[],
  signal: AbortSignal
): Promise<SuiteReport> {
  requireOnline()
  const revision = await projectRevision(root)
  const packages = new Map<string, string[]>()
  for (const { file, line } of targets) {
    const path = resolveInWorkspace(root, file)
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) throw Error('Expected a test file')
    let dir = dirname(path)
    while (dir !== root && dirname(dir) !== dir && !existsSync(join(dir, 'package.json')))
      dir = dirname(dir)
    const args = packages.get(dir) ?? []
    args.push('./' + relative(dir, path).split(sep).join('/') + (line ? ':' + line : ''))
    packages.set(dir, args)
  }
  if (!targets.length) packages.set(root, [])
  const cases: TestCase[] = []
  let ok = true
  const details: string[] = []
  for (const [cwd, files] of packages) {
    signal.throwIfAborted()
    const cli = 'node_modules/vitest/vitest.mjs'
    const runner = existsSync(join(cwd, cli)) ? join(cwd, cli) : join(root, cli)
    if (!existsSync(runner)) throw Error('Install Vitest in this project first.')
    const { stdout, stderr, failed } = await new Promise<{
      stdout: string
      stderr: string
      failed: boolean
    }>((resolve) => {
      execFile(
        'node',
        [runner, 'run', '--reporter=json', '--includeTaskLocation', ...files],
        {
          cwd,
          windowsHide: true,
          signal,
          timeout: 180000,
          maxBuffer: 16 * 1024 * 1024,
          encoding: 'utf8',
          env: buildWorkspaceProcessEnv(root)
        },
        (error, stdout, stderr) => resolve({ stdout, stderr, failed: Boolean(error) })
      )
    })
    if (failed) ok = false
    try {
      const body = JSON.parse(stdout)
      if (!body.success || !body.numTotalTests || !body.numPassedTests) ok = false
      for (const suite of body.testResults) {
        const file = relative(root, suite.name).split(sep).join('/')
        if (file.startsWith('../')) continue
        if (!suite.assertionResults.length && suite.message)
          details.push(String(suite.message).slice(0, 1000))
        for (const item of suite.assertionResults)
          cases.push({
            file,
            name: item.fullName,
            status: item.status,
            detail: item.failureMessages?.join('\n').slice(0, 2400),
            line: item.location?.line
          })
      }
    } catch {
      ok = false
      details.push((stderr || stdout || 'No test report').slice(-1500))
    }
  }
  const executed = cases.filter((c) => c.status === 'passed' || c.status === 'failed').length
  const passed = ok && executed > 0
  const check: SuiteReport['check'] = {
    command: 'vitest run ' + targets.map((t) => t.file + (t.line ? ':' + t.line : '')).join(' '),
    kind: 'test',
    scope: 'project',
    status: passed ? 'passed' : !executed && !details.length ? 'skipped' : 'failed',
    testCount: executed,
    requirementIds: []
  }
  return {
    revision,
    ok: passed,
    check,
    cases,
    detail: details.join('\n'),
    stale: !revision || revision !== (await projectRevision(root))
  }
}
