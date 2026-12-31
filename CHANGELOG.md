# Changelog

## 0.7.19 — 2026-12-31

- Review individual agent edits before applying them, resolve conflicts side by side and verify the merged result in your workspace.
- Find saved conversations across projects and preview workspace-wide replacements with one undo checkpoint.
- Run individual Vitest cases, step into and out of functions, and inspect GitHub checks and alerts inside Eris.
- Work offline with installed models, stream search results and reuse cached code embeddings.
- Update dependencies and address GitHub security findings.
- Windows x64 installers are unsigned. Windows may show an unknown publisher warning.
- Apple Silicon apps use local ad hoc signing without Apple notarization. macOS may block opening them.

## 0.7.18 — 2026-12-30

- Fix undo checkpoints for language edits in macOS workspaces opened through a folder alias.
- Update dependencies flagged by the desktop and retired worker audits, including the native build and archive tools.
- The Windows x64 installers for this version are unsigned. Windows may display an unknown publisher warning.
- The macOS Apple Silicon apps are ad hoc signed without Apple notarization. macOS may block opening the apps.

## 0.7.17 — 2026-12-30 (unpublished)

- Protect unsaved work with save conflict checks, encrypted recovery drafts and safer project-wide edits.
- Review staged and unstaged changes, stage individual hunks and preserve unmerged agent work when cleaning up worktrees.
- Follow active tasks and preview activity, resume interrupted evaluations and stop long workspace searches.
- Improve local model selection, context management and recovery during extended sessions.
- Choose which projects and chats sync across devices. Automatic profile sync starts off for new profiles.
- Review public feedback before sending, and choose strict command approval during setup.

## 0.7.16 — 2026-12-03

- Adds background agents from chat, nested sub-agents, and local app servers.

## 0.7.15 — 2026-11-18

- Adds verified maximum context for Ollama and provider-reported maximum context for Eris Cloud and hosted models.

## 0.7.14 — 2026-11-18

- Improves inline suggestions, reasoning-only recovery, and project-fact saves, and adds provider and JSON state-transition checks.

## 0.7.13 — 2026-11-18

- Shows the Eris Cloud allowance, removes retired Composer guidance, and improves chat recovery, prompt packing, and verification evidence.

## 0.7.12 — 2026-11-17

- Improved chat intake, proposal follow-ups, reasoning-only retries, and generated JSON checks.

## 0.7.11 — 2026-11-17

- Refreshes the Eris Cloud catalog, removes stale hosted models, and improves task recovery and verification evidence.

## 0.7.10 — 2026-11-17

- Improved shared and specialist prompts, verification guidance, and delegated handoffs.

## 0.7.9 — 2026-11-17

- Saved chat queues, clearer task completion evidence, and Auto model selection after task resolution.

## 0.7.8 — 2026-11-15

- Compact Text Models browsing and Hugging Face search.

## 0.7.7 — 2026-11-14

- Redesigned Settings navigation and the Usage, GPU, and Cloud Models pages.

## 0.7.6 — 2026-11-14

- Desktop rebuild.

## 0.7.5 — 2026-11-14

- Desktop rebuild.

## 0.7.4 — 2026-11-14

- Desktop rebuild.

## 0.7.3 — 2026-11-14

- Desktop rebuild.

## 0.7.2 — 2026-11-14

- Rebuild with Eris Cloud on the hosted Ollama server; Cloud Agents retired.

## 0.7.1 — 2026-11-14

- Desktop rebuild with updated model selection.

## 0.6.25 — 2026-11-14

- Rebuild with provider model selection and qualification fixes.

## 0.6.24 — 2026-11-14

- Desktop rebuild.

## 0.6.23 — 2026-11-14

- Desktop rebuild.

## 0.6.22 — 2026-11-13

- Desktop rebuild.

## 0.6.21 — 2026-11-12

- Improve model warm-up and cancellation, preserve late chat replies, and provide the current date to the agent.

## 0.6.20 — 2026-11-11

- Fix agent stalls after Stop and on follow-up chats, run requested shell commands, answer file listings, check HTML/CSS edits, and stop unverified or false capability claims in answers.

## 0.6.19 — 2026-11-08

- Improve chat routing, source-grounded reviews, structural artifact checks, and durable terminal replies.

## 0.6.18 — 2026-11-08

- Keep file reviews grounded in inspected sources, preserve read-only routing, and distinguish native token generation from visible-output latency.

## 0.6.17 — 2026-11-08

- Preserve coding intent and truthful completion, validate generated artifacts, bound agent run time, and add packaged bad-answer regression checks.

## 0.6.16 — 2026-11-05

- Improve chat routing, preserve request details on agent retries, and show where chat and model processing spend time.

## 0.6.15 — 2026-11-04

- Sync project lists, repository links, full conversations, skills, MCP configuration, and Ollama connections with the EricServic.es profile; restore projects across computers and preserve diverged chat histories.

## 0.6.14 — 2026-11-04

- Rebuild with cold-start long-context fixes, shared prompt accounting, safer memory revalidation, and integrated feedback and GPU/workspace safeguards.

## 0.6.13 — 2026-11-03

- Rebuild with model-aware long context limits, reduced compaction churn, correct Eris-Dev context allocation, and integrated memory retention and dispatch fixes.

## 0.6.12 — 2026-11-03

- Rebuild with safer agent task completion, protected journal memory accounting, clearer Auto model selection, stronger workspace mutation guards, and Eris-Dev corpus validation.

## 0.6.11 — 2026-11-02

- Rebuild with durable tool-output recall, approved project facts and deterministic summaries, safer agent handoffs and task lifecycle, improved model eligibility, and filesystem protections.

## 0.6.10 — 2026-11-01

- Rebuild with task-aware local model selection, Lite-to-worker handoffs, bounded model recovery, safer RAM context dispatch, and explicit execution-policy controls.

## 0.6.9 — 2026-10-31

- Rebuild with Windows context allocation recovery and Eris-Dev discovery of shared Eris models without symlink permissions.

## 0.6.8 — 2026-10-31

- Rebuild with merged memory pressure, resident model accounting, durable recall, allocated context budgeting, and compaction summary improvements.

## 0.6.7 — 2026-10-31

- Repair development-release qualification and update vulnerable glob matching to the patched engine with legacy packaging compatibility.

- Improve memory settings, incremental history and archive recall; add stateful Eris-Dev memory testing and stricter context qualification. Rebuild Eris and Eris-Dev for macOS.

## 0.6.6 — 2026-10-30

- Fix installed local models appearing unavailable during startup and restore workspace worker loading.

## 0.6.5 — 2026-10-30

- Improve context memory pressure protection, scoped decisions, unfinished-task recall, stale evidence checks, and durable context recovery.

## 0.6.4 — 2026-10-30

- Tighten RAM context privacy and accuracy: bind memory to registered workspaces, recheck recall at dispatch, keep local-only recall from remote models within a run, and record what was actually sent. Add Unicode and code-aware recall, coherent evidence packing, byte-bounded chat history, memory previews with source navigation, memory reservations, and a context release gate.

## 0.6.3 — 2026-10-30

- Improve RAM context recall, isolate workspace policies, prioritize foreground chat and current source evidence, and avoid duplicate recent history.

## 0.6.2 — 2026-10-30

- Rebuild with agent tool recovery, safer and faster history recall, reliable memory controls, and a cleaner chat and editor layout.

## 0.6.1 — 2026-10-29

- Add bounded RAM chat context with durable memory controls, stable history cutoffs, conflict-safe updates, and canonical cache continuity checks.

## 0.5.1 — 2026-10-28

- Desktop rebuild with retrieval provenance, keyboard and dialog focus fixes, negotiated language edit previews, and optional DAP debugging.

## 0.5.0 — 2026-10-25

- Start the 0.5 release train with conflict-safe checkpoints, durable Keep/Undo review, scoped agent commits, privileged IPC validation, and isolated language-server sessions. Rebuild Eris and Eris-Dev for macOS and Windows.

## 0.4.16 — 2026-10-24

- Desktop rebuild with task lifecycle, credential storage, cloud isolation, and release validation fixes.

## 0.4.15 — 2026-10-24

- Desktop rebuild with patched dependencies and main branch workflow fixes.

## 0.4.14 — 2026-10-24

- Desktop rebuild.

## 0.4.13 — 2026-10-23

- Desktop rebuild with patched dependencies and diagnostic fixes.

## 0.4.12 — 2026-10-23

- Upgrade the build and test toolchain, patch the cloud worker's Git dependency chain, and audit both dependency trees in CI.
- Fix diagnostic export redaction and artifact comparisons found during release validation.

## 0.4.11 — 2026-10-23

- Desktop rebuild with updated agent diagnostics.

## 0.4.10 — 2026-10-23

- Rebuild the macOS desktop app with the latest agent architecture safeguards.

## 0.4.9 — 2026-10-22

- Serialize overlapping project edits, detect stale inspected files, and record context compilation manifests.

## 0.4.8 — 2026-10-22

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.4.8-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.4.8-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge pull request #44 from EricServices-Repo/codex/review-project-and-recommend-6 (4a23276)
- Remove branding from the macOS title bar and bump version (d0d16fd)
- Enforce diagnostics effect boundaries and expand agent tests (1cd5190)
- Merge pull request #43 from EricServices-Repo/codex/review-project-and-recommend-6 (e61af1c)
- Enforce tool schemas and synchronize agent recovery context (b3c05dd)
- Merge pull request #41 from EricServices-Repo/worktree-smoke-debug-mode (94fd11f)
- Add simulated and real-model agent diagnostics runs (e7c99f1)

## ${next} — 2026-10-22

- Removed the app name and logo from the macOS title bar so they don’t overlap the window controls.

## ${next} — 2026-10-22

${bullet}

## 0.4.6 — 2026-10-21

- Enforced valid local tool arguments, excluded internal session data from retrieval, and added PHP and SQL indexing.

## 0.4.5 — 2026-10-21

- Fixed local agent history synchronization, tool repeat detection, and recovery context.

## 0.4.4 — 2026-10-21

- Rebuilt agent task intake, model tool protocols, project scope enforcement, and outcome verification.

## 0.4.3 — 2026-10-20

- Improved chat agent routing, context handling, specialist delegation, and Agents activity visibility.

## 0.4.2 — 2026-10-20

- Refined workspace spacing, chat composer controls, panel selection, and sent-message alignment.

## 0.4.1 — 2026-10-20

- Redesigned the Eris workspace with a modern visual system, clearer panel hierarchy, and rounded surfaces.

## 0.3.6 — 2026-10-19

- Added a chunked 10,000-question real-model smoke-test runner with persistent JSONL results and exportable review reports.
- Added typed agent workflow outcomes so edit requests cannot finish without a workspace mutation and verification attempt.
- Added durable main-process chat job snapshots with automatic renderer reconnection.
- Added shared local inference admission control for text and image models.
- Added real-model scenario eval checks for mutations, tool errors, step budgets, and latency.
- Unified agent and search retrieval behind a workspace intelligence service.
- Removed the stopped-task Resume/Rewind banner and its manual recovery APIs.

## 0.3.5 — 2026-10-18

- Added Metal memory protection, SDXL safety checks, and automatic low-memory fallback for local image generation.

## 0.3.4 — 2026-10-18

- Redesigned Image Models settings with clearer runtime status, installed models, and Hugging Face downloads.

## 0.3.3 — 2026-10-18

- Split model settings into dedicated GPU, Composer, text-model, and image-model pages.

## 0.3.2 — 2026-10-18

- Reorganized Settings into dedicated Models pages for GPUs, Composer, text models, and image models.

## 0.3.1 — 2026-10-18

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.3.1-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.3.1-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge pull request #38 from EricServices-Repo/codex/chat-agent-smoke-test (6f0b4b7)
- Add local Hugging Face image generation and agent integration (b720bb0)
- Improve agent intent routing and mutation detection (0a00caa)

## 0.3.1 — 2026-10-18

- Added local Hugging Face image generation with automatic model selection, runtime setup, model downloads, and agent tool integration.

## 0.2.67 — 2026-10-18

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.67-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.67-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge version 0.2.67 release files (ea33f8e)
- Bump version to 0.2.67 (21a07b3)
- Merge pull request #37 from EricServices-Repo/codex/fix-agent-loop-36 (d97f7d3)
- Fix local agent tool loops and model context (9ffd57a)

## 0.2.67 — 2026-10-18

- Fixed local-model context sizing, repeated agent tool loops, and empty-project scaffolding recovery.

## 0.2.66 — 2026-10-18

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.66-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.66-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge branch 'cursor/agent-web-search' (84b9f50)
- Bump version to 0.2.66 (5fcb580)
- Improve server connection handling and UI responsiveness (aa89c80)
- Improve desktop UI and service management workflows (33c3284)
- Route implementation follow-ups to an editing agent (746f235)
- Improve built-in tool discovery and local tool-call handling (d04a8be)
- Merge pull request #35 from EricServices-Repo/cursor/agent-web-search (b5c4308)
- Improve application workflows and interface (3795e55)
- Merge pull request #34 from EricServices-Repo/cursor/agent-web-search (ff49e08)
- Treat improvement questions as reviews and stop cutting runs off at a step limit. (de3f973)
- Give Composer Lite a 32k context and compact only when the token budget is full. (d069dda)
- Answer web questions from the opened page, and keep a 16k context when agents hand off. (92a5126)
- Show the finished reply as its own chat summary, not inside Thinking. (00ada2e)
- Show the finished reply as chat text instead of thinking. (694e5d4)
- Rate answers and require a real reply after web questions. (0a8a540)
- Merge pull request #33 from EricServices-Repo/cursor/agent-web-search (4e02f62)
- Let agents search the web in a browser. (520e72e)

## 0.2.66 — 2026-10-18

- Fixed workspace-safe chat persistence, long-history pagination, agent checks, and client linting.

## 0.2.65 — 2026-10-18

- Improved chat and agent performance across routing, retrieval, indexing, MCP startup, prompt context, and local model warmup.

## 0.2.64 — 2026-10-17

- Improved follow-up routing for coding requests.

## 0.2.63 — 2026-10-17

- Explicit follow-ups to add review findings now route to an editor.

## 0.2.62 — 2026-10-17

- Coding follow-ups now route to agents with write access.

## 0.2.61 — 2026-10-17

- Improved built-in tool discovery and local tool-call handling.

## 0.2.60 — 2026-10-17

- A request for improvements stays a review and lists them, and a run no longer stops at a step limit.
- Agents can query language servers, inspect and edit notebook cells, and discover MCP tools with their input schemas.
- Specialized built-in tools are discovered on demand, and constrained local tool calls can emit array and object arguments.

## 0.2.59 — 2026-10-17

- A request for improvements stays a review and lists them, and a run no longer stops at a step limit.

## 0.2.58 — 2026-10-17

- Composer Lite loads a 32k context, and compaction follows the token budget.

## 0.2.57 — 2026-10-17

- The finished reply is a separate chat summary, and Thinking only lists tool steps.

## 0.2.56 — 2026-10-17

- The finished reply is chat text, and the thinking trace only keeps tool progress.

## 0.2.55 — 2026-10-17

- Each answer can be rated, and thumbs-down opens a prefilled feedback report.

## 0.2.54 — 2026-10-17

- Agents can search the web in a browser and open a public page from the results.

## 0.2.53 — 2026-10-17

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.53-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.53-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Bump the desktop build to 0.2.53 so the full reply is posted in chat. (b9422ae)
- Post the full reply under the thinking trace when a turn finishes. (8b00003)

## 0.2.53 — 2026-10-17

- The full reply is posted under the thinking trace when a turn finishes.

## 0.2.52 — 2026-10-17

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.52-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.52-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Bump the desktop build to 0.2.52 so Composer Full can run locally. (fad8619)
- Let Composer Full run locally after it is downloaded. (ed084dc)
- Keep chat agents on the thread and answer from every discussion. (eba9b64)
- Describe the open project instead of listing tool calls. (f0a1878)
- Read project files when a path repeats the workspace folder name. (779d501)

## 0.2.52 — 2026-10-17

- Composer Full can run on this Mac after it is downloaded, instead of Cloud Composer.

## 0.2.51 — 2026-10-17

- Chat agents keep the thread, include every other agent discussion, and show the reply while the turn runs.

## 0.2.50 — 2026-10-17

- “What does this project do?” is answered from the project’s source files.

## 0.2.49 — 2026-10-17

- Project file tools open a path that repeats the workspace folder name.

## 0.2.48 — 2026-10-17

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.48-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.48-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge branch cursor/eris-feedback-issues into main for the v0.2.48 release. (9bad364)
- Bump the desktop build to 0.2.48 so feedback lands on Eris issues. (31f2c7d)
- Merge pull request #31 from EricServices-Repo/cursor/eris-feedback-issues (d81d510)
- Publish the current package version from /update-github. (bacaa4c)
- File in-app feedback on EricServices-Repo/Eris issues. (1fd786a)

## 0.2.48 — 2026-10-17

- In-app feedback files issues on EricServices-Repo/Eris.

## 0.2.47 — 2026-10-17

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.47-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.47-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge branch codex/improvements into main for the v0.2.47 release. (cbb8e2b)
- Release prep for v0.2.47. (3de98e1)
- Keep the agent menu in the status bar and bump the desktop build to 0.2.46. (361f5e4)
- Merge pull request #30 from EricServices-Repo/codex/improvements (e03f04d)
- Point updates, feedback, and the product README at the public Eris repository. (b92c077)
- Merge pull request #29 from EricServices-Repo/codex/improvements (e2c2f08)
- Expand cross-platform support and improve model setup and routing (fcb0807)
- Merge pull request #28 from EricServices-Repo/cursor/chat-model-and-agent (498538b)
- Let the chat model picker choose any ready model while agents only shape the turn. (6d446d7)

## 0.2.47 — 2026-10-17

- The chat composer keeps the model menu. The agent menu stays in the status bar.

## 0.2.46 — 2026-10-17

- Updates and bug reports use the public Eris repository, and the chat model menu lists every ready model.

## 0.2.45 — 2026-10-17

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.45-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.45-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Publish release installers to the public Eris-updates feed. (f8db3bd)
- Define chat agents on Composer Lite or Full and review their edits in the open file. (dd22c21)
- Run the release upload in bash so the Windows job can attach its installer. (41e1b60)
- Upload release installers directly so Actions artifact quota cannot drop them. (fc08c11)

## 0.2.45 — 2026-10-17

- Chat agents stay on Composer Lite or Full, and their edits are reviewed in the open file.

## 0.2.44 — 2026-10-16

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.44-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.44-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Fit local models to available VRAM and connect Cloud Agents over TLS. (8e2e36c)
- Enable spelling corrections in the chat composer. (14c395a)

## 0.2.44 — 2026-10-16

- Chat spelling corrections, VRAM-sized local models, and Cloud Agents over TLS.

## 0.2.43 — 2026-10-16

Cross-platform desktop builds (macOS + Windows) from the same version tag.

| Platform | Download |
|----------|----------|
| macOS | `Eris-0.2.43-mac-*.dmg` / `.zip` |
| Windows | `Eris-0.2.43-win-*-setup.exe` |

CI builds both platforms on tag push (`.github/workflows/release.yml`).

### Changes
- Merge pull request #27 from EricServices-Repo/nightly (dd88853)
- Merge branch 'main' into nightly (66f2084)
- Share large local models across 6GB+ GPUs and show their free VRAM in Settings. (8fff0ee)
- Add browser sign-in, device revoke, and site-backed Cloud Agent caps. (1f15eb2)
- Meter Free limits over a rolling 30-day window and let Usage open any day. (e7ac1bc)
- Show the saved plan on boot and reject premature agent DONE. (fcf0c1e)
- Merge pull request #24 from EricServices-Repo/cursor/sessions-index-agents-routing (fb69c6d)
- Merge pull request #25 from EricServices-Repo/nightly (e0ddf74)
- Keep Agent mode on workspace tools for launch/fix-it and Fast explores. (f71f750)
- Ship 0.2.42: sessions, repo indexing, Agents Inbox, and routing polish. (e460dcd)

## 0.2.43 — 2026-10-16

- Local models split across every 6GB+ GPU, and Settings → GPU shows free VRAM for that shared set.

## 0.2.42 — 2026-10-16

- Browser sign-in, device revoke, and a 30-day usage window whose Free caps follow EricServic.es.

## 0.2.41 — 2026-10-16

- Boot shows the saved account plan immediately, then refreshes EricServic.es and usage in the background.
- Goal check before DONE: reject premature “Finished” when edits failed, only tiny stubs were written, or a packaged app was requested but never produced.

## 0.2.40 — 2026-10-15

- Agent mode keeps workspace tools for launch/make-it-work asks; Fast can read the repo (no more invented Finder/Xcode steps).

## 0.2.39 — 2026-10-14

- Living project memory: agent runs and ask_user replies update `.eris/context.md` (auto/ask/off); chat chip + undo.
- Composer Full local context window raised from 8k → 16k (Lite stays 4k).

## 0.2.38 — 2026-10-14

- Desktop rebuild: higher-quality Composer/tool/router prompts + force tools for review/improve (no more “paste the folder structure”).

## 0.2.37 — 2026-10-14

- Agent clarifying questions pause inline (15s shrinking bar); no reply → continue with best judgment.
- Reject “please provide project structure/files” answers; stronger Composer tool playbooks + live Thinking stream.
- Fix: “review/improve the project…” no longer routes answer-only (no tools); auto-run `tree` when the model asks for structure.
- Higher-quality internal prompts: Composer/specialists, tool playbooks, router, Ask mode, inline AI, and compaction memory.

## 0.2.36 — 2026-10-14

- Local models: show completed (and in-progress) downloads above search under On this device.

## 0.2.35 — 2026-10-14

- Local model downloads resume from `.partial` via HTTP Range after cancel/stall (Retry → Resume).
- Desktop rebuild: Providers UX refresh + local GGUF KV session reuse across agent steps.

## 0.2.34 — 2026-10-14

- Settings → Providers: clearer add flow (preset grid), focused connect/edit, Ollama moved to Advanced.
- Local GGUF agent steps reuse one LlamaChatSession / KV cache (Cloud-style); steps 2+ prompt only the new turn.

## 0.2.33 — 2026-10-14

- Desktop rebuild: stop keeps partials, faster agent/send path, settings cache, mention index + Windows paths.

## 0.2.32 — 2026-10-14

- Stop keeps partial replies (sticky request id) instead of discarding streamed text.
- Agent TTFT: MCP sync + retrieval run in parallel after early status; LLM router capped at 400ms.
- Chat send skips `modelsStatus` IPC (uses in-memory catalog), optimistic user turn, parallel save.
- Cache resolved settings between writes; @-mention index no longer rebuilds on every tree tick.
- Windows-safe workspace path joins for open/attach/diff.

## 0.2.31 — 2026-10-14

- Faster chat: light `modelsStatus` on send/boot (no provider probes); Settings → Providers still probes live.
- Idle-warm default local GGUF after launch so the first local turn isn’t a cold load.
- Streaming replies paint as plain text with stick-to-bottom scroll (full markdown after the turn).

## 0.2.30 — 2026-10-14

- Fix: downloading a Local / Hugging Face model adds it to the catalog list immediately and shows live progress.
- Chat thinking: compact activity view (status + recent tools + short steps); full log stays behind a toggle; less verbose tool breadcrumbs.

## 0.2.29 — 2026-10-14

- Settings → Local models → GPU: compact device list only; Apple Silicon shows Metal + unified memory (no raw bus keys).

## 0.2.28 — 2026-10-14

- Settings → Editor: **Chat response font** (Sans / Mono / Serif) for assistant replies; code fences stay monospace.
- EricServic.es profile sync covers far more preferences (updates, telemetry, agent approvals, eGPU, intelligence, evals routing, background agents, GitHub prefs) while still keeping secrets, log paths, and workspace git links local.
- Fix model downloads (esp. Windows): stable monotonic progress, correct totals (`x-linked-size` / approx), Verifying/Installing phases after bytes finish, idle-timeout + rename retries so large files no longer sit at ~90%.
- Local models GPU selection: prefer **best GPU → eGPU → GPU → CPU**; Settings → Local models lists every detected GPU and highlights the selected one.

## 0.2.26 — 2026-10-13

- Desktop rebuild of Local models / Composer settings split / eGPU preference / update-banner semver guard.

## 0.2.25 — 2026-10-13

- Settings Models split into **Composer**, **Local models** (GGUF + eGPU), and **Providers** (Ollama + APIs).
- Fix: update banner no longer offers an older public feed release (e.g. 0.2.16) when this build is newer (unsigned Mac path).
- Settings → Composer shows the underlying GGUF identity (family, size, quant) for Lite and Full.

## 0.2.24 — 2026-10-13

- Chat model dropdown lists only ready/downloaded models (full catalog stays in Settings).
- **eGPU support**: detect attached eGPUs, prefer them for Local/Composer GGUFs (CUDA/Vulkan device env; Metal high-perf), and show status in Settings → Local models → GPU / eGPU.

## 0.2.23 — 2026-10-13

- Local models catalog expanded (Gemma, Phi-4 Mini, Mistral, more Qwen/Llama sizes) plus **Browse more on Hugging Face** and live Hub GGUF name search (paste repo / `.gguf` URL).
- Fix: chatting with `local:*` GGUFs no longer demands Ollama (`ollama serve`); readiness uses Local models status.

## 0.2.22 — 2026-10-13

- Settings → Models → **Local models**: download GGUFs that run inside Eris via node-llama-cpp — **no Ollama app required**.
- Ollama is optional (connect an existing daemon only); curated downloads no longer call `ollama pull`.

## 0.2.21 — 2026-10-13

- Settings → Models → Ollama: pick and download more local models (incl. **qwen3.8**), search/filter the catalog, or paste an ollama.com/library URL; pulled models register for chat.
- Ollama download errors: replace opaque `fetch failed` with a clear “start Ollama / ollama serve” message and Install Ollama link when the local API is down.

## 0.2.20 — 2026-10-13

- Settings → Usage: account vs device totals, last sync time, and a soft “Syncing…” state when profile `usage.php` is slow/offline.
- Faster first Cloud job: prefetch health/model status after login; chat shows “Composer Full warming on cloud…” instead of a silent wait.
- Diff Review: primary **Commit & Push** (stage → commit → push) with a default message after Keep.
- Builtin model install UX: Retry / Open URL on Hugging Face failures; download progress survives closing Settings.
- Usage metrics sync to **www.ericservic.es** profile (`/api/eris/v1/usage.php`) — desktop + Cloud Agent; Free caps use max(local, profile).

## 0.2.19 — 2026-10-12

- Builtin model download: Electron `net.fetch` + Node fallback and clearer Windows errors (fixes opaque `TypeError: fetch failed`).
- Desktop rebuild: Cloud Agent work runs inline in chat thinking; Agents tree / right-column Agents tab / Background hand-off removed.
- Cloud Agent **0.2.22**: report Cloud Agent jobs to profile `usage.php`; Free gate uses max(local, profile).
- Cloud Agent **0.2.21**: fleet management — enroll/heartbeat with EricServic.es, pull/push remote settings (`/v1/fleet/*`), website API stubs under `cloud-agent/website-stubs/`.
- Cloud Agent **0.2.20**: stop VM crash loop on CPU boot — defer GGUF RAM load until first job, stop queued+running on safe-boot, default ctx **2048**, slower systemd restart backoff.
- Cloud Agent **0.2.19**: port **:80** status page is a usage overview (live capacity, today outcomes, free-plan caps, process metrics, plan/status bars, masked top users, recent audit).
- Cloud Agent **0.2.18**: keep GGUF loaded; reuse KV/`LlamaChatSession` across tool steps; tool `maxTokens` ~512; auth cache; desktop SSE (poll fallback); skip file seed when cloning; debounced `jobs.json` writes; CPU mem cap 8g.
- Cloud Agent **0.2.17**: CPU-only hosts cap llama to **2 threads** + 4k context and Quadlet `--cpus=2` so inference cannot peg the VM and kill SSH.
- Cloud Agent **0.2.16**: status page **Force kill all** (nginx `:80` → `:8080`); auto `admin.token`; `POST /admin/kill-all`; Settings → Agent **Stop all my jobs**.

## 0.2.18 — 2026-10-12

- Agent mode runs Cloud Composer **inline in chat** (thinking / tools / answer / diffs); local Lite is a silent fallback — not a background Agents-panel job.
- Removed left-sidebar Agents tree and right-column Agents tab; no Background hand-off — all agent work stays in the main chat thinking stream.

## 0.2.17 — 2026-10-12

- Agents panel and chat UI no longer expose Cloud vs Local labels or buttons.
- Connection strip no longer banners Cloud Agents offline/timeout (status bar only).
- Cloud Agent: CPU-only install (`--cpu`), private-repo clone docs, Podman Quadlet as systemd, public status page on port 80, root-store image build fix.

## 0.2.16 — 2026-10-12

- Local ↔ cloud handoff: **Continue on cloud** / **Continue local** (chat context attached).
- Explorer **Agents** home lists local + cloud jobs; open Agents panel from there.
- Diff Review: **Stage kept**, **Commit…**, **Open PR…**.
- Faster Tab/ghost complete (280ms); hint when chat owns the model.
- **Codemap** panel: index stats, symbols, links to Context/Rules/Skills.
- Settings: search across all pages + preference fields.
- Connection strip: Cloud Agents / models degraded states (dismissible).
- Feedback: recent submissions history on this Mac.
- Onboarding: **Try it** step + **Start guided chat** first-win path.
- Cloud Agent **0.2.13**: EricServic.es Bearer auth + plan limits, durable resume/continue, SSE job events, shell sandbox, private clone + optional PR, richer artifacts, structured tool parsing, metrics/audit, fair multi-tenant queue. Desktop sends account + GitHub tokens automatically.

## 0.2.15 — 2026-10-12

- Report a Bug stays fully in-app: no GitHub browser draft, no Help-menu “open feedback on GitHub”. Submits via EricServic.es relay or built-in credential.
- Settings → **Feedback** page: Bug / Idea / Question chooser, attach toggles, env chips, in-place success — Help and Command Palette open this page.
- Settings UX: grouped sidebar (App / AI / Project / Editor), shared section chrome, **Logging** as its own page (viewer + preferences).
- CI: Windows Authenticode signing when `WIN_CSC_*` / `WINDOWS_CERT_*` secrets are set (see `docs/SIGNING.md`).

## 0.2.14 — 2026-10-12

- In-app **Report a Bug** (Help menu, Command Palette, Settings → General): submits diagnostics + redacted logs to `EricServices-Repo/Eris-feedback` via the EricServic.es relay (preferred) or a build-in credential — no user GitHub token or browser draft. See `docs/FEEDBACK.md`.

## 0.2.13 — 2026-10-12

- Multi-file Diff Review: file tree with +/- stats, Monaco side-by-side / inline DiffEditor, hunk navigation (n/p), expand/compact drawer.
- Keyboard: `j`/`k` next/previous file while reviewing agent or Cloud Apply changes.
- Client updates use the public `EricServices-Repo/Eris-updates` feed (no GitHub token on clients); CI mirrors installers there.

## 0.2.12 — 2026-10-12

- In-app updater against GitHub Releases (banner, Settings → General, status-bar check); see `docs/UPDATES.md`.
- Cloud Agent jobs return a patch artifact bundle; Eris **Apply changes** opens Diff Review.
- Cloud Agent Docker: reproducible builds, tini/SIGTERM, resumable model download, `ready` health, VM `INSTALL.md` + `rebuild.sh`.

## 0.2.11 — 2026-10-12

- Cleaner EricServic.es account/sync Settings UX; session expiry prompts re-login.
- Status strip for Cloud/Ollama/auth/quota issues; StatusBar shows Free/Pro remaining requests.
- Faster first paint (lazy chat/git/search/debug); defer model probes on workspace open; cache secrets.json in memory.
- Simplify Models Settings (default picker, compact Composer/Ollama rows, cloud providers behind Manage).
- Redesign Context Settings around a pinned Summary, quick notes, and a quieter full-document editor.
- Remove Thunderbird/Outlook email-context pull and the `read_email` agent tool.

## 0.2.10 — 2026-10-12

- macOS app icon uses a rounded white badge behind the logo so it stays visible in Dock/Finder.

## 0.2.9 — 2026-10-12

- App icon is the logo alone on a transparent background (no black/charcoal square).

## 0.2.8 — 2026-10-12

- Rebuild of boot/settings hardening from 0.2.7 (splash gate, non-throwing settings resolve, legacy connection type migration).

## 0.2.7 — 2026-10-12

- Fix infinite “Loading Eris…”: splash no longer requires both settings + a flag (error path previously set the flag while leaving `settings` null forever).
- Boot has an 8s hard ceiling, settings resolve never throws into IPC, and legacy connection types are rewritten on disk at startup.
- Add a UI error boundary / retry screen instead of a permanent splash.

## 0.2.6 — 2026-10-12

- Stop blocking the Electron main thread on login-shell PATH (`zsh -ilc`) at startup — that was stalling boot IPC and prolonging “Loading Eris…”.
- Show an HTML splash immediately; load settings/state in parallel and defer the first Cloud Agents health probe.

## 0.2.5 — 2026-10-12

- Coerce legacy/synced model connection `type: "openai"` (and similar presets) to `openai-compatible` so EricServices login/sync no longer fails schema validation.

## 0.2.4 — 2026-10-12

- Clear the launch “Loading Eris…” screen after settings load; probe models/skills in the background.
- Cap OpenAI-compatible / Ollama model listing at 2.5s and probe connections in parallel so a dead local server cannot stall boot.

## 0.2.3 — 2026-10-12

- Store API tokens in local `secrets.json` only — no macOS Keychain / Electron `safeStorage`.
- Disable Chromium Keychain password-store so login/sync no longer prompts for Keychain access.
- Pass the issued EricServices token into post-login sync so profile sync does not depend on a secret re-read.

## 0.2.1 — 2026-10-12

macOS build (Apple Silicon). Download the `.dmg` or `.zip`, open, and move Eris to Applications.

### Changes
- Ship Cloud Agents HTTP hardening and Settings metrics for 0.2.1. (46e0870)
- Add multi-agent orchestration and a self-hosted Cloud Agent worker. (a7cf157)
- Merge pull request #3 from EricServices-Repo/cursor/ollama-model-usage (63ac618)
- Ship 0.2.0: evals, code intelligence, and background worktree agents. (fff14e5)
- Harden trust and packaging, upgrade Electron, and add CI quality gates. (cdace1e)
- Merge pull request #2 from EricServices-Repo/cursor/ollama-model-usage (2dfe3d1)
- Add TurnPlan chat routing for agents and models. (e445fd0)
- Fix packaged shell load and ship GitHub release tooling. (f856c66)

All notable releases of Eris are listed here. Versions follow [semver](https://semver.org/) in `package.json` and ship as GitHub Releases tagged `vX.Y.Z`.

## 0.2.1 — 2026-10-11

- Route “build/create an app or project” prompts as edit turns so the agent writes files instead of answering with setup instructions.
- Stop treating conversational “make a …” as a Makefile `run` intent.

## 0.2.0 — 2026-10-11

- Eval harness with built-in tasks, scoreboard, and routing that prefers models with better intent scores.
- Code intelligence: tree-sitter symbols, local/connection embeddings, multi-language LSP (Python/Go/Rust), and agent tools `find_references` / `semantic_search` / `related_files`.
- Background agents that each run in a private git worktree, with Agents inbox merge/discard.
- Workspace trust, sandboxed renderer FS scoping, Electron 44, smaller package, lazy-loaded editor/terminal/settings.

## 0.1.0 — 2026-10-10

- Initial public packaging baseline for macOS (Apple Silicon).
- Local distribution via `npm run dist:mac` / `dist:release`.
- GitHub Release publishing via `npm run release` and `.github/workflows/release.yml`.
