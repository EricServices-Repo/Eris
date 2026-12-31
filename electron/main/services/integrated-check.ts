import { runGit } from './git-service'
import { runVerify, type VerificationSelection } from './verify'

export async function cleanRevision(root: string, expected: string) {
  const head = await runGit(root, ['rev-parse', 'HEAD'])
  const status = await runGit(root, ['status', '--porcelain', '--untracked-files=all'])
  return Boolean(
    expected && !head.code && !status.code && !status.stdout && head.stdout.trim() === expected
  )
}

export async function verifyIntegration(
  root: string,
  commit: string,
  changedPaths: string[],
  verificationByRoot: VerificationSelection | undefined,
  approve: (command: string) => Promise<boolean>
) {
  const stale = {
    status: 'stale' as const,
    detail: 'Destination changed. Verify the current tree again.',
    commit
  }
  try {
    if (!(await cleanRevision(root, commit))) return stale
    const result = await runVerify(root, undefined, {
      changedPaths,
      verificationByRoot,
      allowInstall: false,
      approveCheck: async (cmd) => (await approve(cmd)) && (await cleanRevision(root, commit))
    })
    if (!(await cleanRevision(root, commit))) return stale
    const status = result.skipped
      ? ('not-run' as const)
      : result.ok
        ? ('passed' as const)
        : ('failed' as const)
    return {
      status,
      detail: result.command.slice(0, 500) + '\n' + result.detail.slice(-3000),
      commit,
      checks: result.checks ?? (result.check ? [result.check] : [])
    }
  } catch {
    return {
      status: 'not-run' as const,
      detail: 'Checks unavailable. Review the integrated tree.',
      commit
    }
  }
}
