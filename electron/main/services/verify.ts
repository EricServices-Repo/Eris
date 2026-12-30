import type { ProjectCheckEvidence } from '../../../src/shared/task-contract'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve, isAbsolute, sep } from 'path'
import { isPathInside } from './workspace-boundary'
import { runWorkspaceCommand } from './shell-run'
import { activeDiagnosticsScope } from './model-transport'

/**
 * Why a verification was skipped. `no-project-check` and `no-tests` mean the project
 * has nothing that could exercise the change; `diagnostics` means checks are disabled.
 */
export type VerifySkipReason = 'no-project-check' | 'no-tests' | 'diagnostics' | 'permission'

export type VerifyResult = {
  ok: boolean
  command: string
  detail: string
  skipped?: boolean
  /** Set whenever `skipped` is true. */
  skipReason?: VerifySkipReason
  checks?: ProjectCheckEvidence[]
  check?: ProjectCheckEvidence
}

type PkgJson = {
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function readPackageJson(workspacePath: string): PkgJson | null {
  const pkgPath = join(workspacePath, 'package.json')
  if (!existsSync(pkgPath)) return null
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')) as PkgJson
  } catch {
    return null
  }
}

function allDeps(pkg: PkgJson): Record<string, string> {
  return { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
}

/** True when local npm tooling looks incomplete (missing .bin or empty install). */
export function workspaceDepsNeedInstall(workspacePath: string): boolean {
  const pkg = readPackageJson(workspacePath)
  if (!pkg) return false
  const hasDeps = Object.keys(allDeps(pkg)).length > 0
  if (!hasDeps) return false

  const modules = join(workspacePath, 'node_modules')
  const bin = join(modules, '.bin')
  if (!existsSync(modules) || !existsSync(bin)) return true

  try {
    const pkgPath = join(workspacePath, 'package.json')
    if (statSync(pkgPath).mtimeMs > statSync(modules).mtimeMs + 1000) return true
  } catch {
    return true
  }
  return false
}

function looksLikeMissingLocalBin(output: string): boolean {
  return (
    /sh:\s+\S+:\s+command not found/i.test(output) ||
    /'\S+'\s+is not recognized/i.test(output) ||
    /ENOENT.*node_modules[/\\]\.bin/i.test(output) ||
    /Cannot find module/i.test(output)
  )
}

function looksLikeNoTestsFound(output: string): boolean {
  return /^No tests found(?:, exiting with code [01])?\s*$/i.test(output.trim())
}

function verifyCommandKind(command: string): ProjectCheckEvidence['kind'] {
  if (/^(?:go test|cargo test|python3? -m pytest|(?:pnpm|yarn) run test)\b/.test(command))
    return 'test'
  if (/\b(?:react-scripts test|npm (?:run )?test)\b/.test(command)) return 'test'
  if (/\b(?:type-?check|tsc)\b/.test(command)) return 'typecheck'
  return /\blint\b/.test(command) ? 'lint' : 'other'
}

function emptyTestRun(
  command: string,
  output: string,
  code: number | null,
  timedOut: boolean
): boolean {
  if (timedOut || verifyCommandKind(command) !== 'test') return false
  if (code === 0) return looksLikeNoTestsFound(output)
  // Jest may exit 1 for an empty suite. Preserve other process failures.
  return code === 1 && /^No tests found, exiting with code 1\s*$/i.test(output.trim())
}

/** Tests import @testing-library/* but packages were never added to package.json. */
function missingTestingLibraryPackages(output: string): string[] {
  const pkgs = new Set<string>()
  const re = /Cannot find module ['"](@testing-library\/[a-z0-9-]+)['"]/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(output)) !== null) {
    pkgs.add(m[1]!)
  }
  return [...pkgs]
}

/** CRA + bare `jest` creates conflicting runners (jest-circus Validation Error). */
function looksLikeJestRunnerConflict(output: string): boolean {
  return /testRunner option was not found/i.test(output) || /jest-circus\/runner/i.test(output)
}

function craTestCommand(viaNpmScript: boolean): string {
  // --passWithNoTests: empty projects must not fail Eris verify
  const flags = '--watchAll=false --passWithNoTests'
  return viaNpmScript ? `CI=true npm test -- ${flags}` : `CI=true npx react-scripts test ${flags}`
}

function isBareJestScript(script: string | undefined): boolean {
  if (!script) return false
  const s = script.trim()
  return /^jest(\s|$)/.test(s) || /^npx\s+jest(\s|$)/.test(s)
}

export type VerificationSelection = Record<string, ('node' | 'go' | 'rust' | 'python')[]>
export type VerifyOptions = {
  verificationByRoot?: VerificationSelection
  changedPaths?: string[]
  workspaceRoot?: string
  /** Prefer typecheck/lint over full test suite (mid-loop). */
  preferTypecheck?: boolean
  /** When false, never run npm install during verify. */
  allowInstall?: boolean
  /** Asked before each install; resolve false to skip it. */
  approveCheck?: (command: string) => Promise<boolean>
  approveInstall?: (command: string) => Promise<boolean>
}

/**
 * Pick a verify command from package.json.
 * Prefer Create React App's runner over bare jest (avoids jest-circus conflicts).
 */
function detectNodeCommand(
  workspacePath: string,
  opts?: Pick<VerifyOptions, 'preferTypecheck'>
): string | null {
  const pkg = readPackageJson(workspacePath)
  if (!pkg) {
    if (
      existsSync(join(workspacePath, 'pyproject.toml')) ||
      existsSync(join(workspacePath, 'requirements.txt'))
    ) {
      return null
    }
    return null
  }

  const scripts = pkg.scripts || {}
  const deps = allDeps(pkg)
  const hasReactScripts = Boolean(deps['react-scripts'])
  const hasTsconfig =
    existsSync(join(workspacePath, 'tsconfig.json')) ||
    existsSync(join(workspacePath, 'tsconfig.web.json'))

  // Mid-loop: cheap checks only
  if (opts?.preferTypecheck) {
    for (const name of ['typecheck', 'type-check', 'tsc', 'lint']) {
      if (scripts[name]) return `npm run ${name}`
    }
    if (hasTsconfig) return 'npx tsc --noEmit'
    // Fall through to test only when nothing cheaper exists
  }

  // CRA projects: never invoke bare jest — react-scripts owns the Jest version.
  if (hasReactScripts) {
    const testScript = scripts.test
    if (testScript && /react-scripts/.test(testScript)) {
      return craTestCommand(true)
    }
    if (!testScript || isBareJestScript(testScript)) {
      return craTestCommand(false)
    }
  }

  for (const name of ['test', 'typecheck', 'type-check', 'tsc', 'lint']) {
    if (!scripts[name]) continue
    if (name === 'test') {
      if (/react-scripts/.test(scripts[name])) {
        return craTestCommand(true)
      }
      if (isBareJestScript(scripts[name])) {
        return craTestCommand(true)
      }
      return `npm run ${name}`
    }
    return `npm run ${name}`
  }

  if (hasTsconfig) return 'npx tsc --noEmit'
  return null
}

function remediationForVerifyFailure(workspacePath: string, output: string): string {
  const pkg = readPackageJson(workspacePath)
  const deps = pkg ? allDeps(pkg) : {}
  const missingTl = missingTestingLibraryPackages(output)
  if (missingTl.length > 0) {
    return (
      `\n\nHint: Install test helpers into this workspace:\n` +
      `  npm install -D ${missingTl.join(' ')} @testing-library/jest-dom\n` +
      `Add src/setupTests.ts with: import '@testing-library/jest-dom'`
    )
  }
  if (looksLikeNoTestsFound(output)) {
    return '\n\nHint: No test files matched yet — add src/**/*.test.tsx (or use --passWithNoTests).'
  }
  if (
    looksLikeJestRunnerConflict(output) ||
    (deps['react-scripts'] && /jest-circus/i.test(output))
  ) {
    return (
      '\n\nHint: Create React App must use `react-scripts test`, not bare `jest`. ' +
      'Fix package.json: set `"test": "react-scripts test"`, remove a top-level `jest` dependency, ' +
      'then run `npm install` and re-test.'
    )
  }
  if (looksLikeMissingLocalBin(output)) {
    return '\n\nHint: Run `npm install` in this workspace so node_modules/.bin tools exist.'
  }
  return ''
}

async function ensureNpmInstall(
  workspacePath: string,
  signal?: AbortSignal,
  approveInstall?: (command: string) => Promise<boolean>
): Promise<{ ran: boolean; ok: boolean; detail: string }> {
  if (!workspaceDepsNeedInstall(workspacePath)) {
    return { ran: false, ok: true, detail: '' }
  }
  if (approveInstall && !(await approveInstall('npm install'))) {
    return { ran: true, ok: false, detail: 'npm install was denied by the user.' }
  }
  const install = await runWorkspaceCommand(workspacePath, 'npm install', {
    signal,
    timeoutMs: 300_000
  })
  const out = [install.stdout, install.stderr].filter(Boolean).join('\n').trim()
  return {
    ran: true,
    ok: install.ok && !install.timedOut,
    detail: install.timedOut
      ? `npm install timed out\n${out}`
      : `npm install exit ${install.code ?? '?'}\n${out || '(no output)'}`
  }
}

export function verificationPlan(
  root: string,
  opts?: Pick<VerifyOptions, 'preferTypecheck' | 'workspaceRoot' | 'verificationByRoot'>
) {
  const has = (path: string) => existsSync(join(root, path))
  const commands: string[] = []
  const selection = opts?.verificationByRoot?.[resolve(root).split(sep).join('/')]
  const use = (id: 'node' | 'go' | 'rust' | 'python', found: boolean) =>
    selection ? selection.includes(id) : found
  const node = detectNodeCommand(root, opts)
  const lockRoot =
    has('pnpm-lock.yaml') || has('yarn.lock') || has('package-lock.json')
      ? root
      : (opts?.workspaceRoot ?? root)
  const manager = existsSync(join(lockRoot, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : existsSync(join(lockRoot, 'yarn.lock'))
      ? 'yarn'
      : 'npm'
  if (node && use('node', true))
    commands.push(
      node
        .replace(/\bnpm\b/, manager)
        .replace(/^npx /, manager === 'npm' ? 'npx --no-install ' : manager + ' exec ')
    )
  if (use('go', has('go.mod'))) commands.push('go test ./...')
  if (use('rust', has('Cargo.toml'))) commands.push('cargo test --offline')
  if (use('python', has('pyproject.toml') || has('requirements.txt') || has('pytest.ini')))
    commands.push(process.platform === 'win32' ? 'python -m pytest' : 'python3 -m pytest')
  return commands
}

export function detectVerifyCommand(root: string, opts?: Pick<VerifyOptions, 'preferTypecheck'>) {
  return verificationPlan(root, opts)[0] ?? null
}

async function executeVerification(
  workspacePath: string,
  signal?: AbortSignal,
  opts?: VerifyOptions,
  command?: string
): Promise<VerifyResult> {
  // Diagnostics runs never spawn verification processes; scenarios script them.
  const diagnostics = activeDiagnosticsScope()
  if (diagnostics) {
    const preferTypecheck = opts?.preferTypecheck === true
    if (diagnostics.verify) return diagnostics.verify({ root: workspacePath, preferTypecheck })
    diagnostics.onBlockedEffect('verify', 'Verification commands are disabled in diagnostics runs')
    return {
      ok: true,
      command: '',
      detail: 'Diagnostics run: verification commands are disabled; verify was skipped.',
      skipped: true,
      skipReason: 'diagnostics'
    }
  }
  const allowInstall =
    opts?.allowInstall === true &&
    !!opts.approveInstall &&
    !!command?.match(/^(CI=true )?(npm|npx) /)
  const approve = async (cmd: string) => !opts?.approveInstall || opts.approveInstall(cmd)
  const denied = (cmd: string): VerifyResult => ({
    ok: false,
    command: cmd,
    skipped: true,
    skipReason: 'permission',
    detail: 'Permission denied for ' + cmd
  })
  if (!command) {
    return {
      ok: true,
      command: '',
      detail: 'No typecheck/test/lint script found — skipped verify.',
      skipped: true,
      skipReason: 'no-project-check'
    }
  }

  if (opts?.approveCheck && !(await opts.approveCheck(command))) return denied(command)
  let installNote = ''
  let ensured = { ran: false, ok: true, detail: '' }
  if (allowInstall) {
    ensured = await ensureNpmInstall(workspacePath, signal, opts?.approveInstall)
    if (ensured.ran) {
      installNote = `Ensured workspace deps:\n${ensured.detail}\n\n`
      if (!ensured.ok) {
        return {
          ok: false,
          command: 'npm install',
          detail: `${installNote}Verify aborted — install dependencies in this workspace first.`
        }
      }
    }
  }

  let ran = await runWorkspaceCommand(workspacePath, command, {
    signal,
    timeoutMs: 120_000
  })
  let out = [ran.stdout, ran.stderr].filter(Boolean).join('\n').trim()
  let usedCommand = command

  // CRA's --passWithNoTests can exit successfully without running a test.
  if (emptyTestRun(usedCommand, out, ran.code, ran.timedOut)) {
    return {
      ok: true,
      command: usedCommand,
      detail: `${installNote}Verify skipped tests: no test files found yet.\n${out}`,
      skipped: true,
      skipReason: 'no-tests'
    }
  }

  // If we still hit a jest-circus conflict via npm test, retry CRA runner explicitly.
  if (!ran.ok && looksLikeJestRunnerConflict(out) && !opts?.preferTypecheck) {
    const pkg = readPackageJson(workspacePath)
    if (pkg && allDeps(pkg)['react-scripts']) {
      const fallback = craTestCommand(false)
      if (fallback !== command) {
        if (opts?.approveCheck && !(await opts.approveCheck(fallback))) return denied(fallback)
        const retry = await runWorkspaceCommand(workspacePath, fallback, {
          signal,
          timeoutMs: 120_000
        })
        const retryOut = [retry.stdout, retry.stderr].filter(Boolean).join('\n').trim()
        installNote += `Retried with Create React App test runner:\n$ ${fallback}\n`
        ran = retry
        out = retryOut
        usedCommand = fallback
        if (emptyTestRun(usedCommand, out, ran.code, ran.timedOut)) {
          return {
            ok: true,
            command: usedCommand,
            detail: `${installNote}Verify skipped tests: no test files found yet.\n${out}`,
            skipped: true,
            skipReason: 'no-tests'
          }
        }
      }
    }
  }

  // Tests import @testing-library/* that aren't installed — add them once, then retry.
  const missingTl = missingTestingLibraryPackages(out)
  const toInstall = [...new Set([...missingTl, '@testing-library/jest-dom'])]
  const installCmd = `npm install -D ${toInstall.join(' ')}`
  if (allowInstall && !ran.ok && missingTl.length > 0 && (await approve(installCmd))) {
    const tlInstall = await runWorkspaceCommand(workspacePath, installCmd, {
      signal,
      timeoutMs: 300_000
    })
    const tlOut = [tlInstall.stdout, tlInstall.stderr].filter(Boolean).join('\n').trim()
    installNote += `Missing test libraries — ran:\n$ ${installCmd}\n${tlOut}\n\n`
    if (tlInstall.ok && !tlInstall.timedOut) {
      // Ensure CRA jest-dom matchers are wired
      const setupTs = join(workspacePath, 'src', 'setupTests.ts')
      const setupJs = join(workspacePath, 'src', 'setupTests.js')
      if (!existsSync(setupTs) && !existsSync(setupJs)) {
        try {
          mkdirSync(join(workspacePath, 'src'), { recursive: true })
          writeFileSync(setupTs, "import '@testing-library/jest-dom'\n", 'utf8')
          installNote += 'Created src/setupTests.ts\n\n'
        } catch {
          // ignore
        }
      }
      ran = await runWorkspaceCommand(workspacePath, usedCommand, {
        signal,
        timeoutMs: 120_000
      })
      out = [ran.stdout, ran.stderr].filter(Boolean).join('\n').trim()
      if (emptyTestRun(usedCommand, out, ran.code, ran.timedOut)) {
        return {
          ok: true,
          command: usedCommand,
          detail: `${installNote}Verify skipped tests: no test files found yet.\n${out}`,
          skipped: true,
          skipReason: 'no-tests'
        }
      }
    }
  }

  // Script binary / missing module — reinstall once (only when installs allowed).
  if (
    allowInstall &&
    !ran.ok &&
    looksLikeMissingLocalBin(out) &&
    missingTestingLibraryPackages(out).length === 0 &&
    existsSync(join(workspacePath, 'package.json')) &&
    !ensured.ran &&
    (await approve('npm install'))
  ) {
    const retryInstall = await runWorkspaceCommand(workspacePath, 'npm install', {
      signal,
      timeoutMs: 300_000
    })
    const installOut = [retryInstall.stdout, retryInstall.stderr].filter(Boolean).join('\n').trim()
    installNote += `Missing local tool — ran npm install:\n${installOut}\n\n`
    if (retryInstall.ok && !retryInstall.timedOut) {
      ran = await runWorkspaceCommand(workspacePath, usedCommand, {
        signal,
        timeoutMs: 120_000
      })
      out = [ran.stdout, ran.stderr].filter(Boolean).join('\n').trim()
      if (emptyTestRun(usedCommand, out, ran.code, ran.timedOut)) {
        return {
          ok: true,
          command: usedCommand,
          detail: `${installNote}Verify skipped tests: no test files found yet.\n${out}`,
          skipped: true,
          skipReason: 'no-tests'
        }
      }
    } else {
      return {
        ok: false,
        command: 'npm install',
        detail: `${installNote}Verify aborted — npm install failed.`
      }
    }
  }

  const hint = !ran.ok ? remediationForVerifyFailure(workspacePath, out) : ''

  return {
    ok: ran.ok && !ran.timedOut,
    command: usedCommand,
    detail: ran.timedOut
      ? `${installNote}Verify timed out: ${usedCommand}\n${out}`
      : `${installNote}Verify ${ran.ok ? 'passed' : 'failed'}: ${usedCommand}\nexit ${ran.code ?? '?'}\n${out || '(no output)'}${hint}`
  }
}

/** Pick the nearest manifest for each changed file. Never fall back from an unchecked package to unrelated root tests. */
export function verificationRoots(root: string, paths: string[]) {
  const base = resolve(root)
  const roots = new Set<string>()
  const markers = [
    'package.json',
    'go.mod',
    'Cargo.toml',
    'pyproject.toml',
    'requirements.txt',
    'pytest.ini'
  ]
  for (const file of new Set(paths)) {
    const target = resolve(base, file)
    const rel = relative(base, target)
    if (!rel) {
      roots.add(base)
      continue
    }
    if (isAbsolute(rel) || rel.split(sep)[0] === '..' || !isPathInside(base, target))
      throw Error('Cannot verify changes outside the workspace')
    let dir = dirname(target)
    while (dir !== base && !markers.some((name) => existsSync(join(dir, name)))) {
      const next = dirname(dir)
      if (next === dir) throw Error('Cannot locate package in workspace')
      dir = next
    }
    roots.add(dir)
    if (roots.size > 16) throw Error('More than 16 affected packages. Verify in smaller groups.')
  }
  return roots.size ? [...roots] : [base]
}

export async function runVerify(
  workspacePath: string,
  signal?: AbortSignal,
  opts?: VerifyOptions
): Promise<VerifyResult> {
  if (activeDiagnosticsScope())
    return withEvidence(await executeVerification(workspacePath, signal, opts))
  if (opts?.changedPaths?.length) {
    const roots = verificationRoots(workspacePath, opts.changedPaths)
    if (roots.length !== 1 || roots[0] !== resolve(workspacePath)) {
      const packages: VerifyResult[] = []
      for (const dir of roots) {
        signal?.throwIfAborted()
        const label = JSON.stringify(relative(workspacePath, dir) || '.')
        const approve = (command: string) =>
          opts.approveCheck!('Package ' + label + ' — ' + command)
        const result = await runVerify(dir, signal, {
          ...opts,
          workspaceRoot: workspacePath,
          changedPaths: undefined,
          allowInstall: false,
          approveCheck: opts.approveCheck ? approve : undefined
        })
        const prefix = 'Package ' + label + ' — '
        const checks = result.checks ?? (result.check ? [result.check] : [])
        const scoped = checks.map((check) => ({ ...check, command: prefix + check.command }))
        packages.push({
          ...result,
          command: prefix + result.command,
          detail: prefix + result.detail,
          checks: scoped,
          check: scoped.find((check) => check.command === prefix + result.command) ?? scoped[0]
        })
        if (!result.ok) break
      }
      const primary = packages.find((r) => !r.ok) ?? packages.find((r) => r.skipped) ?? packages[0]!
      return {
        ...primary,
        checks: packages.flatMap((r) => r.checks ?? []),
        detail: packages.map((r) => r.detail).join('\n')
      }
    }
  }
  const commands = verificationPlan(workspacePath, opts)
  if (!commands.length) return executeVerification(workspacePath, signal, opts)
  const results: VerifyResult[] = []
  for (const command of commands) {
    signal?.throwIfAborted()
    const result = withEvidence(await executeVerification(workspacePath, signal, opts, command))
    results.push(result)
    if (!result.ok || opts?.preferTypecheck) break
  }
  const primary = results.find((r) => !r.ok) ?? results.find((r) => r.skipped) ?? results[0]!
  if (results.length === 1) return primary
  return {
    ...primary,
    detail: results.map((r) => '$ ' + r.command + '\n' + r.detail).join('\n'),
    checks: results.flatMap((r) => (r.check ? [r.check] : []))
  }
}

function withEvidence(result: VerifyResult): VerifyResult {
  if (!result.command || result.command === 'npm install') return result
  const kind = verifyCommandKind(result.command)
  const output = result.detail.replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), '')
  const countMatch =
    kind === 'test'
      ? (/^\s*Tests:\s*(?:.*?,\s*)?(\d+) total\s*$/im.exec(output) ??
        /^\s*[#ℹ] tests (\d+)\s*$/im.exec(output) ??
        /^\s*Tests\s+[^\n]*\((\d+)\)\s*$/m.exec(output))
      : null
  const testCount = countMatch ? Number(countMatch[1]) : undefined
  const emptyOutput =
    /^(?:No (?:test files|tests) found(?:, exiting with code 0)?|TAP version \d+\n1\.\.0)\s*$/im.test(
      output
    )
  // Jest and Vitest may combine pending, skipped and todo counts. A mixed
  // suite with even one pass must keep its project-level result.
  const onlySkipped =
    /^\s*Tests[:\s]+\d+ (?:skipped|todo|pending)(?:\s*[,|]\s*\d+ (?:skipped|todo|pending))*(?:,\s*\d+ total|\s*\(\d+\))\s*$/im.test(
      output
    )
  const nodeNoExecutedTests =
    kind === 'test' &&
    testCount !== undefined &&
    /^[#ℹ] pass 0\s*$/m.test(output) &&
    /^[#ℹ] fail 0\s*$/m.test(output) &&
    Number(/^[#ℹ] skipped (\d+)\s*$/m.exec(output)?.[1] ?? 0) +
      Number(/^[#ℹ] todo (\d+)\s*$/m.exec(output)?.[1] ?? 0) ===
      testCount
  const empty =
    kind === 'test' &&
    result.ok &&
    (testCount === 0 ||
      /no tests ran|running 0 tests(?![\s\S]*running [1-9])|\[no test files\]/i.test(output) ||
      result.skipReason === 'no-tests' ||
      onlySkipped ||
      nodeNoExecutedTests ||
      (testCount === undefined && emptyOutput))
  const skipped = result.skipped || empty
  const check: ProjectCheckEvidence = {
    kind,
    command: result.command,
    scope: 'project',
    status: skipped ? 'skipped' : result.ok ? 'passed' : 'failed',
    testCount: empty ? 0 : testCount,
    // Project scripts have no requirement mapping. Successful checks are project evidence.
    requirementIds: []
  }
  return {
    ...result,
    ...(empty
      ? {
          skipped: true,
          skipReason: 'no-tests' as const,
          detail: result.detail.replace('Verify passed:', 'Verify skipped (zero tests executed):')
        }
      : {}),
    check
  }
}
