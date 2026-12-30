# Local qualification on Windows x64

All live tests use local models, synthetic prompts or a disposable loopback site. No external provider, signing service, real account usage or production deployment is part of this evidence. The 0.7.16 checkout uses the locked node-llama-cpp 3.22.1. The standalone worker trials record their original local build digest and source revision before the PR branch was assembled. The PR validation section in ISSUE-REVIEW.md identifies later builds separately.

## Chat and worktrees

Set **Concurrent chat tasks** from 1 to 8. The default is three. Independent read-only threads can share a checkout. Work in one thread stays ordered and a waiting writer reserves its place ahead of later readers. Choose **Run in worktree** for a standalone Agent draft against committed files. Attachments and skills are excluded. Open Agents for foreground status, pending input counts and Stop. Worktree jobs use the existing background diff, merge and discard actions.

The [worker trials](../checks/performance/observations/local-worker-windows.json) asked the built native worker to review and correct a deliberately broken addition function. Four of four passed the text oracle. Each pair requested two window preparations. The cold pair loaded the model once and took 4,931 ms. Three warm pairs loaded it zero times and took 695, 757 and 662 ms. These trials measure fixed-model inference. They do not exercise Auto selection or execute generated code.

## Preview and local model import

The preview opens in a separate sandboxed Electron window with a fresh session restricted to the approved origin. Only task-owned loopback HTTP servers at their requested ports open without confirmation. HTTPS requires confirmation. Downloads, new windows and permission requests are blocked. Use the window menu to take over or give control back. Server tools in a task are scoped to its owner. Servers stop at task completion.

The browser fixture showed a deliberate runtime error, rejected verification, then opened a clean fixture, checked the heading, entered text, selected an option, submitted the form and verified the result. It also checked session separation, stale element handles, refusal of file URLs and loss of ownership of the local server. A local browser verification records a separate visible-text result. A standalone request line such as `Show "Contact us"` is matched only when the expected string is identical. The receipt stores line identifiers and task revision without page content. This check covers neither layout nor general interaction correctness. The managed server fixture checked two concurrent local servers and verified closed ports after each cleanup.

In Settings → Local Models → On this device, **Copy to local models** copies a recognized retired download, verifies its original SHA-256 and installs it without replacing an existing file. The original stays until separately confirmed for removal. A real 1.5B file passed this workflow in temporary directories.

## Optional CPU search

For an opt-in installation, place the original [BGE small English Q8 GGUF](https://huggingface.co/CompendiumLabs/bge-small-en-v1.5-gguf) at `models/embeddings/bge-small-en-v1.5-q8_0.gguf` under the Eris user data directory. Enable **CPU semantic search**. The utility validates the pinned digest, selects the CPU backend with zero GPU layers and exits after each request. It returns only scores. Missing, busy or timed-out workers fall back to lexical retrieval. Ordinary message submission never starts this worker.

Explicit conversation search scans at most 512 recent rows to collect up to 96 eligible excerpts after scope, exclusion and sensitivity checks. Foreground search can interrupt background code cache warming. Code search takes up to 96 chunks from at most 48 candidate paths, rechecking ignore rules and text before presenting a match. This is a bounded rerank. It provides no repository-wide recall guarantee.

The [28-case labelled benchmark](../checks/performance/observations/embedding-recall-windows.json) measured 14/22 paraphrases retrieved in the first five lexical results and 21/22 for the best-rank merge. Both found 6/6 lexical controls. Reciprocal rank fusion found 14/22 paraphrases. This evaluation used whole benchmark threads, separate from the bounded production search. The Electron utility fixture checked missing-model fallback, ranking and cancellation.

**Cache local code vectors** is a separate, default-off user setting for CPU search. A workspace can opt out. A workspace or synced profile cannot grant consent. This cache stores up to 8,192 derived code vectors on this device in `code-vectors.sqlite`. The data is sensitive and unencrypted. Cache keys hash the workspace and embedding input. Raw source, filenames, queries and chat rows are excluded. Turn off the cache in user settings to remove the database. Disabling CPU search alone stops search without purging the cache.

Code search reuses unchanged vectors on the next explicit request. A model or format change clears the previous vector space. Changed or newly ignored input cannot supply stale results. Old entries can remain until eviction or deletion. No idle crawl runs. The Electron CPU fixture verified a cold score, repeat ranking after reopening the cache and deletion in a disposable profile.

## Native sequence retention

**Keep the last local answer warm** is off by default. It permits one idle answer sequence for up to 60 seconds. It checks the conversation namespace, model, allocated window, memory policy and canonical prefix before reuse. The worker still synchronizes the authoritative history. Cancellation, mismatches, conversation invalidation and critical memory pressure release the sequence. No state file is used in production.

The [24-turn benchmark](../checks/performance/observations/kv-reuse-windows.json) recorded three samples each. Median first token times were 1,587 ms fresh, 78 ms retained and 129 ms restored from a temporary file, including load. Saving took 113 ms and used 186,707,504 bytes. The first fresh run took 21,397 ms. These are direct native sequence timings. They do not establish end-to-end chat latency.

## Reproduction

Run the following from the checkout after installing locked dependencies. Model paths refer to this test host. The embedding-model file is a test dependency outside source control. The Electron fixtures use temporary profiles.

```powershell
node node_modules/electron-vite/bin/electron-vite.js build
node scripts/qualify-local-worker.cjs "$env:APPDATA\eris\models\local\Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf" checks/performance/observations/local-worker-windows.json
node scripts/measure-kv-reuse.mjs --model "$env:APPDATA\eris\models\local\Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf" --turns 24 --repeats 3 --context 8192 --out checks/performance/observations/kv-reuse-windows.json
node node_modules/vite/bin/vite.js build --config checks/vite.performance-node.config.ts; if ($LASTEXITCODE -eq 0) { node scripts/measure-embedding-recall.mjs --model node_modules/bge-small-en-v1.5-q8_0.gguf --query-prefix "Represent this sentence for searching relevant passages: " --out checks/performance/observations/embedding-recall-windows.json }
$env:ERIS_LEGACY_FIXTURE = "$env:APPDATA\eris\models\builtin\Qwen2.5-Coder-1.5B-Instruct-Q4_K_M.gguf"; node node_modules/vitest/vitest.mjs run tests/legacy-model-files.test.ts tests/local-model.test.ts tests/qualification-profile.test.ts --reporter=dot
node -e "require('esbuild').buildSync({entryPoints:['scripts/browser-fixture.cjs'],bundle:true,platform:'node',external:['electron'],outfile:'node_modules/eris-preview-fixture.cjs'})"; if ($LASTEXITCODE -eq 0) { node node_modules/electron/cli.js node_modules/eris-preview-fixture.cjs }
node -e "require('esbuild').buildSync({entryPoints:{test:'scripts/cpu-search-fixture.cjs','embedding-worker':'electron/main/embedding-worker.ts'},outdir:'node_modules/eris-cpu-test',bundle:true,platform:'node',external:['electron','node-llama-cpp']})"; if ($LASTEXITCODE -eq 0) { node node_modules/electron/cli.js node_modules/eris-cpu-test/test.js }
```


## Large conversation tiers

Automatic and manual budgets of at least 64 MiB use the memory utility process for indexed selection. Manual budgets can reach 2,048 MiB. After renderer history, the coordinator reserves one quarter of the remaining envelope, bounded to 16–64 MiB. Pressure can shrink the active tier. RSS includes process overhead beyond the logical ledger. Optional CPU search reranks eligible lexical candidates only while the namespace, query, candidate text and revocation state remain current. No conversation vectors are persisted.

The [original baseline attempt](../checks/performance/observations/memory-process-baseline-windows.json) hit the old 1,024 MiB limit. The [Electron utility benchmark](../checks/performance/observations/memory-utility-windows.json) then filled the 2,048 MiB envelope to its 85% target using 14 synthetic threads. All 12 selections at the largest step returned evidence. The p95 selection time inside the child was 3.49 ms. The child held 1,792 MiB of logical data with 1,855 MiB RSS, 3.5% above the ledger including process overhead. Main heap growth was 25,436 bytes. These observations cover a synthetic workload. They are not hard RSS bounds or UI latency measurements.

The process fixture stores a synthetic chat, checks exclusion, kills its own context utility, then checks page recovery, ranking and forget controls in the replacement. Run the production build before the fixture.

```powershell
node node_modules/vite/bin/vite.js build --config checks/vite.performance-node.config.ts *> node_modules/eris-gate-build.log; if ($LASTEXITCODE -eq 0) { node node_modules/electron/cli.js scripts/measure-memory-utility.cjs checks/performance/observations/memory-utility-windows.json }
node -e "require('esbuild').buildSync({entryPoints:['scripts/memory-process-fixture.cjs'],bundle:true,platform:'node',packages:'external',outfile:'out/main/memory-fixture.cjs'})"; if ($LASTEXITCODE -eq 0) { node node_modules/electron/cli.js out/main/memory-fixture.cjs }
```

## Local next-edit suggestions

In Settings → Editor choose **Next edit suggestions**. The default is off. Conservative waits 650 ms after typing, eager waits 200 ms. Select a complete variable name in a JavaScript or TypeScript file, then type its replacement. A hint shows the proposed name and destination line. Press Tab to jump, Tab again to apply one edit, or Escape to dismiss. Use Undo to reverse the applied edit. The command palette also offers **Do not suggest a rename here again** for the current edit location.

The renderer sends one bounded document to an isolated local worker. The TypeScript language service uses a single virtual file and has no project or filesystem access. The worker checks the original symbol, skips strings and comments and rejects conflicting names. The renderer rechecks the document version and target text. The feature accepts files of at most 131,072 UTF-16 code units. It does not predict general edits, imports or changes to other files.

`node scripts/next-edit-fixture.mjs` exercised a real Monaco instance in an isolated Electron window. Jump, accept, undo, dismissal and ordinary Tab passed. Unit cases cover JavaScript and TypeScript, shadowing, stale targets, invalid names and changes outside the selected identifier.

## Inline completions

Choose **Settings → Editor → Completion model** to select an installed local GGUF. The default follows the chat selection. A separately selected model stays local even when unavailable. The native worker uses fill-in-the-middle when supported and otherwise uses the chat prompt. Automatic requests can reuse the untyped portion of the last suggestion in the same editor model for ten seconds. During chat only a matching resident local model can take a spare slot. A busy or occupied worker may return no suggestion.

The [Windows infill report](../checks/performance/observations/infill-windows.json) records six synthetic JavaScript gaps on the installed Qwen2.5 Coder 7B Instruct model. The first run exposed extra functions after the suffix. After adding line-ending stop triggers, six of six insertions exactly matched the expected text and all six parsed. No generated code ran. Cold loading took 4,198 ms. With the worker warm, first text arrived in 54 ms at p50 and 74 ms at p95. Full responses took 105 ms at p50 and 118 ms at p95. These six observations exclude editor rendering, scheduling, model switching and concurrent agents.

```powershell
node scripts/qualify-local-worker.cjs "$env:APPDATA\eris\models\local\Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf" checks/performance/observations/infill-windows.json --infill
```
