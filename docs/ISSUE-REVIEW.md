# Eris issue review

This review covers the 33 open issues in the GitHub snapshot for [PR #685](https://github.com/EricServices-Repo/Eris/pull/685) on `codex/eris-local-qualification`, based on `9782ff3c2b4dd1f896b8e9e21d8007a4adcf3b79`. It records local changes and evidence. This table describes the original review snapshot. Follow-up commits and closures are recorded on the linked GitHub issues.

Each entry distinguishes local evidence from outstanding acceptance work. Live observations and reproduction steps are in [Local qualification](LOCAL-QUALIFICATION.md).

## Original findings by issue

| Issue | Request | Stage | Evidence and remaining work |
| --- | --- | --- | --- |
| [#602](https://github.com/EricServices-Repo/Eris/issues/602) | [Tracking] Agents and sub-agents after the removal of Composer Lite and Full | Tracker | Composer migration dependencies remain open. See #596, #598, #599 and #601. |
| [#601](https://github.com/EricServices-Repo/Eris/issues/601) | Test matrix and live qualification for provider-only, local-only and mixed setups | Qualification | Six scripted setups exercise admission, helpers, child selection and recovery, including refusal of remote-only fallback for old Composer Lite jobs. Capacity recovery preserves both parent model classes. Fixed local worker tests ran. Live Auto, full agent loop, Ollama and external provider qualification remain. |
| [#598](https://github.com/EricServices-Repo/Eris/issues/598) | Plan limits: meter Eris Cloud model usage now that Composer Lite is gone | Partial | Separated monthly account totals from individual Cloud Job gates in eris-entitlements.ts. Added plan regressions. The gateway must independently enforce model allowances and report usage. Server deployment has not been verified. |
| [#599](https://github.com/EricServices-Repo/Eris/issues/599) | Retune agent prompts, budgets and loop limits for provider models | Partial | Checked existing context allocation and extracted progress decisions (#447). Provider-specific prompts, tool sampling and parallel child budgets need live comparisons. |
| [#596](https://github.com/EricServices-Repo/Eris/issues/596) | Remove the remaining Composer model code, IPC, manifest entries and UI text | Local pass | Legacy references are handled at migration boundaries. Settings → Local Models → On this device offers verified import and confirmed removal. A disposable copy of real 1.5B weights passed import. Corrupt files and collisions are rejected. A packaged profile upgrade remains unverified. |
| [#584](https://github.com/EricServices-Repo/Eris/issues/584) | [Enhancement] Agent browser: managed dev servers, preview pane, browser tools and image input | Partial | Task-scoped server cleanup and isolated Electron preview support snapshots, interaction, console, network and visible-text checks. The local fixture passed. Remaining work includes embedded pane integration, pinned servers, vision transport and autonomous fixture repair. |
| [#583](https://github.com/EricServices-Repo/Eris/issues/583) | [Enhancement] Real semantic code search: chunked local embeddings with hybrid retrieval | Partial | Explicit hybrid search returns current line-ranged chunks. An opt-in SQLite cache reuses unchanged quantized vectors by workspace and model. Isolated CPU ranking, reuse and deletion passed. Background indexing, remote integration and repository-scale evaluation remain. |
| [#582](https://github.com/EricServices-Repo/Eris/issues/582) | [Enhancement] Fill-in-the-middle Tab completion and next edit suggestions | Partial | The native GGUF worker filled six synthetic gaps exactly. A dedicated model is selectable. An isolated Monaco fixture passed next-use rename jump, apply, undo and dismissal. Model-driven edits beyond renames, remote infill and interactive latency under load remain. |
| [#581](https://github.com/EricServices-Repo/Eris/issues/581) | Parallel agent sessions with worktree isolation and a shared merge-back flow | Partial | Foreground admission now shares read lanes across threads, orders same-thread tasks and serializes edits within overlapping checkouts. Run in worktree sends a text draft through the existing background diff and merge flow. Agents lists foreground status, Open and Stop. Busy state tracks all active requests and Stop follows the selected thread. Automatic conflict offers, full concurrent UI qualification and recovery remain. |
| [#576](https://github.com/EricServices-Repo/Eris/issues/576) | Bad answer: implement those enhancements | Qualification | Reasoning-only and retry paths have scripted coverage in chat-agent-smoke and reasoning-transports. The reported Ollama deepseek-r1:14b conversation still needs a live replay. |
| [#468](https://github.com/EricServices-Repo/Eris/issues/468) | [ER-42] Replace renderer stream refs with a request reducer | Partial | Sequenced stream events and snapshots now feed a request reducer that rejects duplicates, stale requests and late chunks. See tests/chat-job-terminal.test.ts. Request IDs now track queued, running, awaiting-user, partial and terminal stages. Phase revisions fence stale snapshots, and replayed diffs cannot auto-accept edits. Tool and approval collections remain separate. |
| [#467](https://github.com/EricServices-Repo/Eris/issues/467) | [ER-41] Split the execution loop by responsibility, not by more agents | Partial | Extracted progress decisions into agent/progress-policy.ts and tested transitions in tests/agent-loop.test.ts. Further separation of loop responsibilities remains. |
| [#466](https://github.com/EricServices-Repo/Eris/issues/466) | [ER-37] Grade generated artifacts independently of the generating model | Local pass | The independent evaluator checks type errors, schema constraints, state changes and reachable routes. The requireNew option compares the selected project before and after the turn. The Electron browser fixture rejects partial form delivery and accepts an alternate implementation. |
| [#461](https://github.com/EricServices-Repo/Eris/issues/461) | [ER-28] Reserve context for active requirements before historical detail | Partial | Recent turns and older excerpts now share one budget. The agent compiler already prioritizes task blocks. Explicit per-requirement allocation and end-to-end omission reporting remain. |
| [#460](https://github.com/EricServices-Repo/Eris/issues/460) | [ER-27] Use one context selection plan with different projections | Partial | Intake and prompt history use history-selection.ts with common shortening and coverage rules. See tests/context-allocation.test.ts. Agent and recall projections still need one persisted selection plan. |
| [#459](https://github.com/EricServices-Repo/Eris/issues/459) | [ER-26] Expose capability and policy; keep agent roles secondary | Partial | The composer shares execution policy with the host and displays workspace restrictions, loopback destinations, specialist limits, edit review and command approval. The Electron UX fixture covers Agent, Reviewer and Ask. Separate Answer, Inspect, Edit and Run controls remain outstanding. |
| [#455](https://github.com/EricServices-Repo/Eris/issues/455) | [ER-21] Resume from receipts and unresolved work at safe boundaries | Local pass | The scripted agent fixture stopped after a real write, reloaded the saved task and applied only the other two changes. Stopped and incomplete explicit file tasks can resume remaining files after receipt checks. See tests/requested-work.test.ts. Two successive stops preserve the original instructions and all target identities, while writes stay limited to remaining files. Tests reject a different thread and Ask-mode edits. Non-file tasks and live restart qualification remain. |
| [#453](https://github.com/EricServices-Repo/Eris/issues/453) | [ER-19] Track completion per requested requirement | Partial | Added versioned file identities to requested-work receipts and reject changed inputs on continuation. Semantic feature-level completion still needs independent evidence. |
| [#452](https://github.com/EricServices-Repo/Eris/issues/452) | [ER-18] Reconcile task, transcript and job persistence as one outcome | Partial | Terminal host state survives failed renderer delivery. See tests/chat-job-terminal.test.ts. A versioned job record now recovers the complete reply before or after a SQLite commit. Tests cover edited prompts, rewinds, later turns and deletion. The task ledger still lacks a shared outcome revision across all stores. |
| [#447](https://github.com/EricServices-Repo/Eris/issues/447) | [ER-13] Consolidate progress and recovery budgets | Local pass | Unified timeout, repeated rejection, idle and recovery decisions with explicit reasons and one recovery window. Inline specialists share the parent budget. Background siblings reserve steps and retries against their stored tree. Scripted tests cover no-progress counters, 65 productive edits and nested reservations. |
| [#445](https://github.com/EricServices-Repo/Eris/issues/445) | [ER-11] Separate verification success from verification relevance | Local pass | Chat displays independent syntax, project and visible-text evidence. Tasks without command permission skip periodic and final project scripts. Skipped and empty suites are distinct from passing checks. Local preview evidence separately records exact quoted visible-text checks, revision and matched request lines. Broader behavioral mapping and automatic check selection remain. |
| [#442](https://github.com/EricServices-Repo/Eris/issues/442) | [ER-08] Make unsupported language and ambiguous phrasing visible | Partial | Broadened ambiguous imperative handling and scripted language cases in tests/task-meaning.test.ts. Live cold and warm accuracy remains unmeasured. |
| [#439](https://github.com/EricServices-Repo/Eris/issues/439) | [ER-05] Make one request compiler own meaning | Partial | Task intake captures project, page, receipt and reference facts once. A value-only compiler uses that snapshot. Execution keeps the task intent when role selection differs. The compiler replay test passes. Inline and developer equivalence across all paraphrases remains unqualified. |
| [#435](https://github.com/EricServices-Repo/Eris/issues/435) | [Enhancements] Chat reliability and architecture simplification: 48-item review tracker | Tracker | The reliability review spans 48 items. Its remaining child work and qualification gates are not complete. |
| [#328](https://github.com/EricServices-Repo/Eris/issues/328) | Bound approved project-fact retention and provide reliable edit, revoke and recovery controls | Partial | Enforced strict UTF-8 and save bounds in project-facts.ts. Documented recovery in CONTEXT-MEMORY.md. See tests/project-fact-storage.test.ts. Interactive edit and revoke recovery still needs validation. |
| [#316](https://github.com/EricServices-Repo/Eris/issues/316) | Require verified macOS notarization and Windows signing before production publication | Partial | Production publication waits for verification of both distributions. Added scripts/verify-distributable.cjs and policy tests. Configure production-signing and WINDOWS_SIGNER_THUMBPRINT per SIGNING.md. Signing, notarization and clean-machine installation were not run. |
| [#307](https://github.com/EricServices-Repo/Eris/issues/307) | [Enhancement] Eris-Dev end-to-end agent evaluation platform with production Auto replay and independently graded artifacts | Partial | Extended the existing evaluation runner and independent oracle (#466). Full production Auto replay, developer UI and live artifact qualification remain. |
| [#267](https://github.com/EricServices-Repo/Eris/issues/267) | [HANDOFF-RAM 013] Add isolated multi-agent RAM handoff replay to Eris-Dev and CI | Partial | Handoff replay measures diagnostic jobs and validates dispatch bytes. See tests/handoff-replay.test.ts. Developer UI scheduling and live replay remain. |
| [#239](https://github.com/EricServices-Repo/Eris/issues/239) | [RAM context] Track tiered VRAM + RAM memory: lossless compaction and on-demand recall | Tracker | The Windows memory measurement is recorded below. The other memory architecture issues remain open. |
| [#234](https://github.com/EricServices-Repo/Eris/issues/234) | [RAM-CTX-062] Add optional CPU-resident embeddings for paraphrase recall without using VRAM | Partial | Explicit context searches can score up to 96 eligible recent rows with a CPU-only utility. Windows benchmark results are below. Persistent vector storage, idle indexing, journal integration and device-counter verification remain. |
| [#233](https://github.com/EricServices-Repo/Eris/issues/233) | [RAM-CTX-061] Reuse KV across turns and park idle thread state outside VRAM | Partial | Optional short-lived retention of a single local answer sequence with exact history checks, expiry and revocation. Native measurements are below. Disk parking is benchmark-only. Production end-to-end gains and invalidation across every lifecycle boundary still need verification. |
| [#231](https://github.com/EricServices-Repo/Eris/issues/231) | [RAM-CTX-059] Measure and avoid double residency of model weights in host RAM on dedicated GPUs | Measured | Selected mmap off for full dedicated Windows Vulkan offload. See tests/vram-placement.test.ts and the measurement below. Other configurations retain automatic selection. Additional hardware and cold-cache measurements remain. |
| [#228](https://github.com/EricServices-Repo/Eris/issues/228) | [RAM-CTX-056] Move the RAM context store into a dedicated memory process with off-heap segments | Partial | Moved archive and journal reads into an Electron utility. Manual tiers over 1,024 MiB also hydrate, index and select there. Long text uses off-heap bytes. See Windows utility measurements, crash recovery, exclusion and forget fixtures. End-to-end live chat under simultaneous revocation and crash, and smaller-tier migration, remain. |

## Local validation

The application code was tested at `631d98a`. On Windows x64, the locked dependency install and native command launcher were prepared before testing. The suite ran with Windows file link access. Directory link tests use junctions on Windows. File symlink tests skip on Windows when the account lacks permission. Skipped checks do not count as passes.

- `node scripts/build-owned-command.cjs`
- `node node_modules/vitest/vitest.mjs run --maxWorkers=4 --reporter=dot` ran 226 files, all passing. Of 3,249 tests, 3,241 passed, eight skipped and zero failed.
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.node.json` and the same command with `tsconfig.web.json` passed.
- ESLint with `--quiet` reported no errors across the repository.
- `node node_modules/electron-vite/bin/electron-vite.js build` passed for production and with `--config electron.dev.config.ts` for Eris-Dev. Packaging, installation, live cloud inference and release publication were outside this run.

### Windows validation scope

The local runtime was Node 24.22.3 and Python 3.12.14. The Python worker contract used simulated ML dependencies. Point the test process at the installed Python executable before running the suite when Windows otherwise resolves a Store alias.

- `node scripts/run-qualification.mjs agents` and `node scripts/run-qualification.mjs dev-app` use the existing platform exclusions. The agents profile passed 2,782 tests with two platform exclusions. Eris-Dev passed 131 with one platform exclusion. These counts overlap the full suite.
- `node --test scripts/qualification-evidence.test.mjs` passed all three report checks.
- `node scripts/check-client-workers.mjs` passed tree, import, concurrent append, paging, Unicode continuation and shutdown checks.
- Build the renderer fixtures with `node node_modules/vite/bin/vite.js build --config checks/vite.config.ts`. Run `node node_modules/electron/cli.js scripts/check-client-renderer.cjs`, then the same command with `check-capabilities.cjs`, `check-ux.cjs` and `check-accessibility.cjs`. The isolated Windows checks passed for model and cursor restoration, undo, preview confirmation, stale responses, four viewport widths and keyboard focus. Windows may retain temporary Chromium files after exit. Cleanup warnings no longer override assertion failures.
- Build the performance fixtures with `node node_modules/vite/bin/vite.js build --config checks/vite.performance-node.config.ts`. At `6427293`, `node --expose-gc scripts/check-context-gate.cjs` passed synthetic recall (14/14) at corpus sizes up to 100,000. At `a890c82`, `node node_modules/electron/cli.js scripts/check-performance.cjs --gate` completed with zero live model calls. The Windows UI fixture runs offscreen to keep animation frames active. No hardware-specific UI, workspace or absolute context latency budget matched this host.

## Dedicated GPU measurement

[Raw Windows Vulkan samples](../checks/performance/observations/mmap-windows-vulkan.json) use node-llama-cpp 3.22.1, Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf and a 2,048-token context. Three fresh processes ran for each setting. The OS file cache was not cleared between runs.

| Median | mmap on | mmap off |
| --- | ---: | ---: |
| Available system memory change | −4,333 MiB | −293 MiB |
| Load time | 2,534 ms | 3,155 ms |

Disabling mmap preserved 4,040 MiB of available system memory at a cost of 621 ms of load time on this host. This is a single-host measurement. The policy applies only to full offload on dedicated Windows Vulkan devices.

```powershell
node scripts/measure-mmap.mjs --model "$env:APPDATA\eris\models\local\Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf" --gpu vulkan --repeats 3 --out checks/performance/observations/mmap-windows-vulkan.json
```

## Task controls and recovery

Choose **Answer** for a reply without tools, **Inspect (Ask)** for read-only investigation, **Edit** for workspace changes and verification, or **Run** for commands. Commands can change files. **Agent** keeps automatic task selection. A mode is a ceiling. The request, selected profile, approvals and project restrictions can narrow it further. Switching the execution model or retrying a turn keeps the original permission choice. Fixed uses the chosen model. Auto-local includes eligible models on this device and loopback servers. Auto-any can use connected providers subject to local-only settings.

The desktop and Eris-Dev pass their request through the same turn resolver. Inline assignments compile against the parent ceiling. A missing file reference stops dispatch. The version 1 history plan keeps the request, permissions, bound message IDs, file targets and active requirements separate from optional excerpts. Intake, execution and recall share the source selection rules. A shortened excerpt cannot suppress retrieval of the complete source.

For a partial multi-file edit, ask **Finish the remaining features** or **Continue the remaining files**. Eris checks the saved file identities and limits the new assignment to outstanding targets. File evidence establishes which artifacts changed. It cannot establish that an arbitrary behavior works. Recommendations without independent evidence stay partial or unattempted.

The host flushes the ledger and journals the reply and task revision before saving the terminal task and transcript. On recovery, it checks the original user message and current task before reconciling the projections. It never repeats filesystem effects. A failed save is surfaced separately from applied edits. Request IDs and revisions prevent duplicate tool observations and stale terminal events on reconnect.

A reasoning-only response triggers a bounded retry with thinking disabled for that step on compatible models. The override ends after usable output and leaves connection settings unchanged.

### Local evidence

On the 120-message fixture at a 2,048-token window, the original selector retained 0 of 5 required details. The focused projection kept all 5, about 0.028 per estimated history token. The 200-iteration comparison measured roughly 0.028 ms versus 0.023 ms per selection on this machine. Timing is observational.

The 22 manually labeled prompts in `tests/task-meaning.test.ts` include 13 edit requests and 9 answer requests. The cold native and unavailable cases exercise the production skip paths. The warm case replays responses from the existing local Qwen2.5-Coder 7B Q4_K_M review/edit worker using the resolver prompt and JSON grammar.

| Resolver path | Correct | Abstentions | False edits | Missed edits excluding abstentions |
| --- | ---: | ---: | ---: | ---: |
| Cold native | 9/22 | 13/22 | 0/9 | 0/13 |
| Unavailable | 9/22 | 13/22 | 0/9 | 0/13 |
| Warm after guards | 22/22 | 0/22 | 0/9 | 0/13 |

One answer bypassed inference. Raw Qwen proposed edits on all 21 remaining prompts, including all 8 answer cases sent to it. These are small regression fixtures. They do not estimate general language accuracy. To reproduce, set `ERIS_RESOLVER_CAPTURE=1` for the task-meaning test and then the existing local worker script. Unset it and run the test again with `ERIS_RESOLVER_REPLAY=node_modules/eris-resolver-output.json`. The scripted reasoning-only case exercises the reported follow-up. The original macOS DeepSeek-R1 14B environment was unavailable.

## Follow-up after PR #688

- #228, #233 and #234. The memory utility can rerank eligible excerpts with local CPU search. Retained sequences require matching request metadata and settings. Saved KV state remains a benchmark experiment. See [local qualification](LOCAL-QUALIFICATION.md).
- #267. Run the handoff replay test and import out/qualification/handoff-replay.json in Eris-Dev. The report tracks scripted dispatch and child outcomes. It does not certify live model behavior.
- #316 and #328. See the [signing procedure](SIGNING.md) and [project fact controls](CONTEXT-MEMORY.md). Platform acceptance remains separate.
- #581. A canceled writer holds its checkout lock until it finishes unwinding. Independent work can start after the grace period.
- #582. Supported coder families can use suffix completions on their configured connection. This sends the prefix and suffix to that endpoint.
- #583. With CPU search and code vector caching enabled, opening a workspace or saving a file schedules local indexing. Foreground chat can interrupt indexing. Provider search needs separate disclosure permission.
- #584. Use the preview menu to share one frame with a local vision model. Taking over or navigating clears pending frames. Frame capture is opt-in and limited to managed previews.

The [chat reliability evidence index](CHAT-RELIABILITY-EVIDENCE.md) maps the 48 findings in #435 to merged work and retired requirements.
