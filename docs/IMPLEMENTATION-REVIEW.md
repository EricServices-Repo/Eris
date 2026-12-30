# Eris technical review implementation

This register tracks the 50 findings against the main branch baseline [f43eac6](https://github.com/EricServices-Repo/Eris/commit/f43eac6f1a5b58a9074f12f938b3b798be54b674). Source links point to the implementation in this checkout.

**39 implemented · 8 partial · 3 awaiting service or release evidence**

“Implemented” means the product behavior is present in this branch. It does not certify every acceptance scenario on every platform. “Partial” identifies a remaining engineering or measurement gap. The last three entries requiring service or external evidence have local implementation and test support, with production evidence still outstanding.

## Review these choices before rollout

- Agent edits can reach disk before review. Ask mode exempts recognized inspections and remembered commands. Strict is available during setup. [Operating defaults](OPERATING-DEFAULTS.md) are generated and tested.
- Existing profiles keep their credential policy. Unsupported text has a read-only preview. Encrypted drafts require OS protection. Conflict comparison shows the first differing region.
- New profiles start with automatic sync and linked worktree dependencies disabled. Existing users can review [profile scope and deletion](PROFILE-SYNC.md). A local inference choice alone does not disable optional online features.
- Git integration preserves dirty checkouts and unmerged branches. A changed destination requires a refreshed preview. After merging, run verification against the integrated tree.
- Only local models, test fixtures and existing test profiles were used. No hosted model, production profile, private alert export or signed installer was used. See [release evidence requirements](SIGNING.md#independent-acceptance-evidence).

## Local performance observation

A synthetic two-thread prefill trial with an installed Qwen2.5-Coder 1.5B Instruct Q4_K_M model, Vulkan and a 2,048-token context produced the following measurements. The [local benchmark](../scripts/measure-local-reuse.mjs) requires an existing GGUF and disables downloads. The times are medians over the final four requests. VRAM deltas include runtime allocations and vary by hardware.

| Sequence capacity | Median | Observed VRAM increase |
| --- | ---: | ---: |
| One | 115.5 ms | 510,722,048 bytes |
| Two | 16.5 ms | 557,121,536 bytes |

The second sequence used about 44.25 MiB more in this trial. The option remains off by default. This trial does not estimate end-to-end latency for larger models.

## Bugs

| ID | Finding | Status | Change and remaining scope |
| --- | --- | --- | --- |
| [B01](../src/hooks/useWorkspace.ts) | A completed save can erase newer typing | Implemented | The editor serializes saves per file. Completion clears dirty state only when the same document revision is still active. A delayed acknowledgement and a second save were checked locally. |
| [B02](../src/features/editor/DocumentEditor.tsx) | An inline AI edit can land in the wrong tab | Implemented | An inline edit checks the original editor model, URI, revision and selection again before applying the answer. |
| [B03](../src/hooks/useWorkspace.ts) | Closing or switching can discard unsaved buffers | Implemented | Tab close, workspace changes and window close share save, discard and cancel decisions. A fourth option retains an encrypted local draft when the OS vault works. |
| [B04](../electron/main/services/worktrees.ts) | Dismiss can destroy unmerged agent work | Implemented | Removal requires confirmation. A dirty checkout stays in place, and unmerged branch references survive clean checkout removal. |
| [B05](../src/hooks/useChatSession.ts) | An agent refresh can revert the entire set of open tabs | Implemented | Refresh reconciles each still-open path against its captured revision. Failed reads leave tabs open. |
| [B06](../electron/main/services/files.ts) | Opening and saving can corrupt non-UTF-8 text | Implemented | Binary data and invalid UTF-8 stay out of editable buffers. Optional read-only previews display UTF-16 with BOM, a Latin-1 interpretation or hex. Conversion is required to edit them. The editor preserves UTF-8 BOMs. |
| [B07](../electron/main/services/git-service.ts) | Renames and quoted filenames break Commit all | Implemented | NUL-delimited Git status keeps raw paths and the two sides of a rename. Staging treats pathspecs literally. |
| [B08](../electron/main/services/git-service.ts) | Dotted branch names are truncated in Git status | Implemented | The branch label uses Git’s branch result and preserves dots, upstream counts and the unborn name. |
| [B09](../electron/main/services/git-service.ts) | The review diff omits changes Commit all will include | Implemented | Staged and full commits use distinct review fingerprints. The host rechecks before staging. Untracked previews are bounded and oversized items require separate staging. Outside writers can still race Git operations. |
| [B10](../electron/main/services/workspace-scan.ts) | The default @-mention file query returns no candidates | Implemented | The shared workspace matcher supports root-level files, nested globbing and brace groups. |
| [B11](../electron/main/services/workspace-scan.ts) | Search meaning changes when ripgrep is unavailable | Implemented | Search aligns case sensitivity, glob filtering, ordering and invalid pattern handling. Ripgrep and JavaScript regex dialects still differ for advanced expressions. |
| [B12](../electron/main/services/eval-store.ts) | Canceled and invalid evaluations can influence Auto selection | Implemented | Auto and the scoreboard exclude cancellations, invalid fixtures and execution failures from eligible sample counts. |
| [B13](../electron/main/services/background-agents.ts) | Cleanup can fail while the job reports success | Implemented | Cleanup failures retain the job, show the error and allow a retry. A retry can finish branch cleanup after the checkout was already removed. |
| [B14](../electron/main/ipc/background-agents.ts) | Open file can show the original checkout instead of the job output | Implemented | Read-only inspection resolves touched files against the selected job checkout and separate diff preview. |
| [B15](../electron/main/services/pty-session.ts) | A late exit can disconnect the replacement terminal | Implemented | Terminal callbacks verify session identity. Restart and disposal are owned by the host so stale exits cannot disconnect replacements. |
| [B16](../electron/main/services/usage-sync.ts) | Unsent usage can stall or disappear on restart | Service check | Account- and day-specific outboxes persist events and retry with stable IDs at startup and on a timer. Duplicate suppression also requires the updated service. The PHP reference was changed locally. |
| [B17](../electron/main/services/profile-workspaces.ts) | One disconnected project stalls the entire profile push | Implemented | Unavailable folders defer independently. The client preserves remote records and reports skipped projects in Account. |
| [B18](../electron/main/services/eval-store.ts) | An unreadable results file can be overwritten as empty | Implemented | Malformed history blocks replacement. Atomic per-case writes and a pending file preserve new results for recovery once the original is repaired. |
| [B19](../src/features/search/SearchPanel.tsx) | Search can present results from the previous project or query | Implemented | Request generation, search mode, workspace and input changes invalidate old answers. |
| [B20](../src/features/debug/DebugPanel.tsx) | Variables and watch values survive the stop that produced them | Implemented | Stop and frame revisions guard asynchronous values. Resuming clears the previous variables and watches. |
| [B21](../electron/main/services/workspace-scan.ts) | An interrupted search looks like a complete search | Implemented | Search reports partial output at limits and on interruption, including incomplete scans with no hits. |
| [B22](../electron/main/services/agent-browser.ts) | A fixed page can keep failing verification because of a previous error | Implemented | Main-frame navigation resets current errors and keeps console history. Verification checks the complete visible text before returning a bounded result. |
| [B23](../electron/main/ipc/shared.ts) | Cache warming can stop permanently until the next trigger | Implemented | Idle warming drains small batches and reschedules interrupted work. Foreground chat gets priority. |
| [B24](../electron/main/services/background-agents.ts) | Merge can report success while leaving agent edits behind | Implemented | Uncommitted work blocks integration. Review binds source and destination commits. Ancestry and recorded file digests are checked under the write lock before cleanup. A mismatch keeps the checkout for inspection. |
| [B25](../src/features/agents/AgentsInboxPanel.tsx) | The inbox offers Merge for jobs the host will reject | Implemented | The host computes eligibility for both preview and merge. Stopped and failed jobs remain inspectable without ordinary merge approval. |

## Core features

| ID | Finding | Status | Change and remaining scope |
| --- | --- | --- | --- |
| [C01](../electron/main/ipc/workspace.ts) | Add conflict-safe save and external-change reconciliation | Implemented | Manual saves compare the open version and disk before and after flushing a sibling file. Conflicts offer a three-version excerpt at the first difference, reload, cancel or explicit replacement. A missing file requires explicit recreation. |
| [C02](../electron/main/services/worktrees.ts) | Finish integration when the destination branch moves | Partial | Refresh runs a merge-tree preview against the current destination and pins both commits. Conflicts leave both branches in place. Verification is marked stale. Resolution and rerunning checks still require user action. |
| [C03](../electron/main/services/verify.ts) | Add native verification for non-Node and mixed projects | Implemented | Nearest-manifest discovery, per-root user overrides, scoped approval and labeled results cover Node, pnpm, Yarn, Go, Rust and Python. Tests check package selection and denied execution. Native toolchains were not all run. |
| [C04](../electron/main/services/semantic-code.ts) | Make semantic search cover the repository | Partial | Local reranking scans indexed paths in batches, alternates long-file ends, checks freshness and reports partial coverage. A persistent searchable chunk database and a labeled 5,000-file recall benchmark remain. |
| [C05](../electron/main/services/profile-deletions.ts) | Give deletion an explicit cross-device meaning | Partial | Linked devices can delete a chat locally or propagate a marker for that exact version. Independent edits survive. Server round-trip testing, legacy-client reconciliation and project or skill deletion markers remain. |
| [C06](../src/features/agents/ChatAgentActivity.tsx) | Unify foreground and background task supervision | Implemented | A combined task list shows foreground and background IDs, status, model, checkout, wait reason, elapsed time, pending input and individual stop controls. |
| [C07](../electron/main/services/retained-sequence.ts) | Complete cross-thread local state reuse only if memory allows | Partial | An opt-in second native sequence requires sufficient estimated free memory. A local synthetic prefill trial and retention unit tests passed. Product-level validation under sustained memory pressure and multiple model sizes remains. |
| [C08](../src/features/agents/ChatAgentActivity.tsx) | Make browser repair reviewable from the task | Implemented | The task inspector shows local frames, actions, console and request history. Takeover interrupts agent control. Browser verification checks visible text and console errors with optional pathname and current element state. Repairs use the existing bounded agent loop. Frame disclosure remains a separate choice. |
| [C09](../src/features/git/GitPanel.tsx) | Add selective staging and index review | Implemented | Review staged, unstaged and untracked content separately. Stage and unstage files or eligible text hunks. Hunk identities are recomputed by the host. Commit staged preserves unrelated edits. |
| [C10](../electron/main/services/language-edits.ts) | Extend language edits to safe project-wide refactors | Implemented | Project rename previews all targets before applying a bounded set of changes. Dirty or stale files block publication. Checkpoints and rollback cover the reviewed set. |

## Enhancements

| ID | Finding | Status | Change and remaining scope |
| --- | --- | --- | --- |
| [E01](../electron/main/workspace-worker.ts) | Keep large workspace scans and manual saves off the main thread | Partial | Worker scans support Stop and stale request cancellation. Results appear in pages of 40 up to a bounded cap. Manual saves use asynchronous filesystem operations. Progressive delivery during the scan and a latency regression baseline remain. |
| [E02](../electron/main/services/profile-workspaces.ts) | Sync changed records instead of rebuilding entire profiles | Partial | Device filters, revision checks, fingerprints, payload sizing and unchanged-upload suppression reduce repeat work. Protocol v2 still transfers full bundles on change. Resumable transfer needs service support. |
| [E03](../src/features/agents/ChatAgentActivity.tsx) | Explain model selection and resource contention per turn | Implemented | Task diagnostics explain selection, eligibility, context, evidence freshness and separate queue, loading and generation timing. |
| [E04](../src/features/terminal/TerminalPanel.tsx) | Preserve terminal output across panel changes | Implemented | Separate terminal sessions retain bounded output during panel changes. Running sessions support restart and disposal and are scoped to the workspace. |
| [E05](../electron/main/services/agent/read-batch.ts) | Run independent read-only specialist reviews concurrently | Implemented | Two eligible read-only reviewers can overlap. They return buffered evidence in call order. Writes and native GGUF work retain serial execution. Tests use synthetic child streams. |
| [E06](../electron/main/services/eval-store.ts) | Make partial batches resumable and keep the original denominator | Implemented | The last batch persists its original plan, counts and next case. Resume checks a configuration fingerprint and retries a canceled case. |
| [E07](../electron/main/services/agent/verification.ts) | Separate agent execution from prompt and receipt assembly | Partial | Verification dispatch, bounded read execution and child evidence collection now have separate modules. The main loop still owns delegation decisions, prompt preparation and final persistence. Broader extraction and trace equivalence remain. |
| [E08](../scripts/operating-defaults.cjs) | Align operating guides and settings with shipped behavior | Implemented | Onboarding, settings and the generated default reference share operating descriptions. A drift test checks the shipped defaults. Architecture, sync and release documentation now match these controls. |

## Security and release controls

| ID | Finding | Status | Change and remaining scope |
| --- | --- | --- | --- |
| [S01](../electron/main/services/credential-store.ts) | Prefer OS-protected credentials for new profiles | Implemented | New profiles use OS protection when available. Existing profiles retain their storage policy and unreadable data blocks mutation. Confirm migration and rotation with each supported OS vault before release. |
| [S02](../src/features/settings/EricServicesAccountPanel.tsx) | Disclose chat sync separately from local inference before login | Partial | Automatic sync defaults off. User settings control exclusions before sign-in and prevent workspace overrides. Profile exclusions do not restrict all network tools or model connections. A comprehensive offline workspace policy remains. |
| [S03](../electron/main/ipc/bug-report.ts) | Bind public feedback to exactly what the user reviewed | Implemented | Public feedback requires an explicit review of a frozen host-side payload with optional attachments off by default. Failed attempts trigger a new preview. Private security reporting links to GitHub advisories. |
| [S04](../scripts/dependency-inventory.cjs) | Reconcile the repository's dependency alerts with shipped artifacts | External evidence | Offline tooling maps exported alerts by manifest, installed path and affected version with owner and expiry fields. Private alerts and packaged OS inventories were unavailable, so advisory disposition remains open. |
| [S05](../electron/main/services/worktrees.ts) | Make shared dependencies explicit in isolated jobs | Implemented | Dependency sharing starts disabled. Linking checks package and lockfile compatibility, shows the dependency mode and requests approval for recognized changes to shared installs. Linked jobs are still less isolated. |
| [S06](../electron/main/services/command-approval.ts) | Make approval exceptions visible before the first run | Implemented | Onboarding shows the effective command policy and a strict preset. General exposes grants and revocation. Approval requests carry workspace and policy information. |
| [S07](../scripts/acceptance-evidence.cjs) | Keep release identity and platform acceptance independently auditable | External evidence | Release provenance includes signer verification metadata. A separate validator checks per-installer QA records and log hashes. Signed host installation, update, rotation and rollback trials are outstanding. |

## Verification on Windows

| Run | Outcome |
| --- | --- |
| Full Vitest suite | 227 files passed, 3,336 checks passed, 8 skipped |
| Qualification evidence and quality harness | 11 passed with Node's test runner |
| TypeScript and ESLint | Both TypeScript projects passed with no emit. ESLint reported no errors. |
| Production build and client worker smoke test | Passed |
| Electron renderer, UX, keyboard accessibility and language editing | Four passed. The harness deferred cleanup of its temporary profiles after Windows returned EPERM. |
| Offline lockfile inventory | 456 tooling records, 181 desktop candidates, 1 Electron runtime record and 172 retired worker records. Counts refer to installed paths, not vulnerabilities. |

The regression suite includes real temporary Git repositories, simulated account responses, synthetic credential stores and a delayed-save check during development. The suite does not establish live server behavior. PHP was unavailable locally. The small BGE model required for a live repository recall test was absent from the checked local model directories. A deterministic scorer exercised tail matches and interruption reporting. The signed release workflow was not run.
