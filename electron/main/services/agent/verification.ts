import { runVerify, type VerificationSelection } from '../verify'

/** One permission path for mid-turn and final project verification. */
export function verifyAgentWork(
  root: string,
  signal: AbortSignal | undefined,
  final: boolean,
  approve?: (command: string) => Promise<boolean>,
  changedPaths?: string[],
  verificationByRoot?: VerificationSelection
) {
  return runVerify(root, signal, {
    changedPaths,
    verificationByRoot,
    preferTypecheck: !final,
    allowInstall: final && Boolean(approve),
    approveCheck: approve,
    approveInstall: approve
  })
}
