# Conversation memory, evidence and context

This guide describes how Eris keeps conversation history and gives the model the right context for each turn: what is stored, what is recalled, and what reaches the model. The [RAM architecture](RAM-CONTEXT-ARCHITECTURE.md) and its [tier amendment](RAM-CONTEXT-AMENDMENT-001.md) are design references; some names and sizing examples there are targets, not shipped APIs.

In short: the RAM store is main-process owned and bounded. Model context is limited by the model's declared capability and its measured allocation. Required task state, eligible recall, durable history and native KV each have their own owner and lifetime.

## Implemented versus target

Issue numbers point to the tracking work for each remaining target.

| Area | Implemented | Target / remaining qualification |
| --- | --- | --- |
| Canonical history | SQLite transcript, source/control revisions and bounded archive retrieval | Exact-source upgrade, deletion and recovery acceptance |
| RAM ownership | Bounded main-process cache with reservations and pressure admission | Dedicated off-heap ownership before multi-GiB tiers (#228) |
| RAM sizing | Conservative automatic tiers and explicit manual mode | Measured hardware/accounting calibration and integrated-GPU/migration safety (#330) |
| Tool evidence | Run-local recoverable handles plus bounded durable historical output when persistence is enabled (#301) | Retention/privacy and delegated-output qualification (#329) |
| Thread summaries | Source-backed deterministic worker summary through a bounded pull, without model inference (#309) | Independent recall benefit and packaged/live acceptance (#331) |
| Project facts | Explicit user promotion/revocation in the host-owned project store (#308) | Active-run invalidation and bounded fact-history lifecycle (#327/#328) |
| Specialist handoff | Bounded contracts, source-origin validation, scoped pulls and typed child outcomes | Complete task-tree and persisted derived-evidence qualification (#267/#323) |
| Model context and KV | Finite admitted model window, measured native repacking and per-run sessions | Cross-turn KV reuse only after measured benefit and safe invalidation (#233) |
| Certification | Deterministic profiles and packaged startup checks | Separate exact-source live, hardware and installed-app evidence |

## What each tier means

- SQLite holds canonical conversation sources, source/control revisions, pins/exclusions and structured task outcomes.
- The main-process RAM store retains bounded detailed history, a lexical index and derived selection state to accelerate recall.
- The run journal holds bounded recoverable tool output for an active run. It is not yet durable after that run ends.
- A compiled prompt contains only admitted recent history, selected evidence and task/instruction blocks that fit the destination.
- Native KV represents the currently seeded model session. It is reseedable runtime state, not a durable or automatically shared conversation database.

RAM makes evidence retrievable; it does not enlarge the context window. Unified-memory Macs share physical capacity between app state, model weights, KV and other workloads.

## Context-window and compaction update (#385)

The current source removes the generic native 64K/provider 128K caps. Requested windows up to 2,097,152 tokens are validated; actual native allocation still follows GGUF training metadata, settings and resource admission. Existing explicit settings remain unchanged. Provider connections can declare per-model context/output limits, and model-list capacity metadata bounds those requests when supplied. Input budgeting subtracts explicit reply/framing reserves instead of reserving 35% of every large window.

Recovery alone no longer forces compaction. Over-budget cleanup targets headroom, rechecks its result, and refuses ineffective repeated rewriting. Memory settings distinguish requested, trained, allocated and usable input values. This update (#385) does not certify native 262K hardware performance or add YaRN extension.

## Canonical send and persistence

Normal thread-bound renderer submissions carry no authoritative history. Main validates ownership, admits the task and persists `${requestId}:user`; optimistic retries use the same ID. Canonical recent messages feed intake. After task/project scope resolves, `conversationContext` selects separate historical evidence, excluding the active source and complete sources already represented by admitted recent history.

Main records/leases the selection, then passes `conversationMemory` explicitly to both answer-only and tool-worker compilation. The final visible assistant answer, assets, delegations and structured task outcome are saved before terminal delivery, including replacement events. A failed canonical write is an error, not cache-only success.

A warm append updates the resident store incrementally. Rewind, replacement, deletion, settings disable and invalidation fence pending loads. Stable `contextSequence` source identities prevent a rewind from reusing an old cutoff identity; headers carry revision/count/epoch/controls information.

Sources: [chat IPC](../electron/main/ipc/chat-stream.ts), [chat facade](../electron/main/services/chats.ts), [database](../electron/main/services/chat-database.ts), [context facade](../electron/main/services/context-memory.ts).

## Ownership and namespace

`memoryKey` binds the application user-data profile, canonical workspace identity/ID and thread. Another workspace cannot obtain its history merely by reusing a thread ID. A child worktree is a different execution identity; `sourceThreadId` alone does not map back to the original conversation namespace.

Raw RAM history remains in `context-memory-store.ts` in main. The existing dedicated worker lane pages/searches canonical data; it is not a dedicated off-heap multi-GiB memory process. Request policy is separate from process resource configuration. Main owns task authority and disclosure decisions.

## Current settings and per-turn allocation

The [schema](../src/shared/context-memory.ts) defaults to:

- enabled, in `auto` sizing mode (`manual` is the alternative);
- 128 MiB process ceiling (16–1,024 MiB configurable);
- 32 MiB/thread (4–256 MiB), bounded by effective process allowance;
- 25,000 retained messages/thread (500–100,000);
- eight warm threads (1–16), 30-minute idle expiry (1–120 minutes);
- 150 ms foreground deadline (25–2,000 ms);
- 131,072-token maximum recall setting (128–131,072);
- remote recall sharing disabled;
- tool output persisted for later recall, 16 MiB per thread (1–256 MiB).

These are schema defaults, not proof of a user's saved values. The recall setting is a ceiling, not the amount inserted into every request. `allocateContext` starts recall at 15% of the model input budget, with reachable floor 128 and cap 131,072. Agent history receives 10% of the first 32,768 input tokens and 20% above that threshold (500 floor). Tool-free chat history receives 37.5% (1,000 floor). Floors cannot consume more than 25% of a very small input budget. Remaining capacity belongs to task/instructions/tools and current evidence. Packing and final adaptation can omit optional evidence further.

The compiler's system-context share is 55%; historical evidence is bounded behind fresh source evidence. Required task/instruction blocks cannot be silently cut. Native tokenization is used when available, with bounded work and explicit fallback; many transfer/RAM/token values remain estimates.

Source: [allocation](../src/shared/context-allocation.ts), [compiler](../electron/main/services/agent/context-compiler.ts), [measured compiler](../electron/main/services/agent/measured-context.ts), [capabilities](../electron/main/services/model-capabilities.ts).

## Hydration, selection and pressure

Hydration uses bounded worker pages, concurrency admission and source/header checks. It avoids installing mixed-incarnation history. Transfer, retained rows, scratch and active snapshots have distinct accounting. The foreground deadline/cancellation path can return recent-history fallback while optional warm-up is incomplete; it must not block send on unlimited archive hydration.

Selection is deterministic lexical recall, not an extra model call. It normalizes bounded Unicode-aware query terms, looks up postings with bounded match/candidate caps, combines salient/recent rows and ranks relevant source excerpts. Current bounds include 24 terms, 2,048 postings/term, 4,096 matched rows, 128 ranked candidates, 256 salient plus 12 recent seed rows, and up to 24 selected facts. Pins get at most eight slots and half the recall-character budget. Rendered excerpts are bounded to 1,200 characters.

Current user/system/forgotten/out-of-cutoff/out-of-project sources are excluded. Ordinary excerpts already fully present in recent history are deduplicated; typed receipts can still supply distinct outcome metadata. User statements, decisions, pins, task receipts and unverified assistant claims retain different provenance.

Partial resident coverage can search the durable archive through bounded temporary admission. Critical pressure disables ordinary retention and uses a separately bounded durable/pin fallback rather than treating readable history as forgotten. Reservations and pressure tiers are logical accounting and measured host inputs, not exact RSS limits or an OOM guarantee.

Sources: [store](../electron/main/services/context-memory-store.ts), [recall index](../electron/main/services/context-recall-index.ts), [governor](../electron/main/services/inference-governor.ts).

## Privacy and request evidence scopes

Recalled text is evidence and cannot authorize effects. Ordinary recent conversation and explicit attachments/project context are separate disclosure paths; remote recall opt-out is not a promise that no user input goes to a remotely chosen model.

`modelDestination` resolves the same connection used by transport. Native execution and genuine loopback model endpoints may receive recall by default. A LAN URL remains remote unless explicitly approved for recall; URL changes invalidate that exact approval. Approval to receive recall does not make a LAN endpoint eligible under Auto-local execution policy. Cleared endpoints refuse redirects.

Each admitted chat runs in its own `AsyncLocalStorage` evidence scope. Leases remember their owner. Full exposure/derived-text withholding applies only to the owning scope or named task, so an unrelated request does not inherit another request's goal or authority. Recognized memory markers can still be stripped from another scope. Dependent background jobs capture their parent's scope before pumping; unrelated jobs start fresh scopes.

Source/control/policy changes revoke selected units and potentially derived subsequent messages. Dispatch checks run after asynchronous server preparation and after native allocation before serialization. A revoked native seed is released. Required references are revalidated and final native wire messages are repacked using measured capacity.

Remaining boundary: a background child outliving the parent's lease, restarting, or losing its scope does not have a persistent derivation/source graph. #256 remains open; request scopes alone do not solve that lifecycle.

Sources: [destination](../electron/main/services/model-destination.ts), [leases](../electron/main/services/memory-dispatch.ts), [transport](../electron/main/services/chat-runtime.ts), [native runtime](../electron/main/services/local-runtime.ts).

## Tool journal, eviction and pull

The active `RunJournal` records tool output before prompt insertion. It retains metadata even when content cannot be stored, with explicit omission reasons. Caps: 32 MiB/run, 64 MiB globally, chunks up to 1 MiB with UTF-8 boundaries. It measures bytes and hashes bounded slices before reservation; encoding happens only after admission, directly into retained chunks.

Reading reserves up to twice stored bytes for decoded strings; search reserves six times for decoded/redacted/lowercase copies. `busy` means a retained entry could not obtain scratch and may become readable later. `omitted` means the content is unavailable; `unknown` is not a matching entry. Reservation refusal does not erase retained content or fabricate an empty successful read.

Compaction can replace old tool output with reference stubs only when content remains recoverable; otherwise it records omission. The default model-summary setting is off. Optional summaries cite existing references and are not a replacement for raw evidence. These run-local handles are not durable journal storage (#225).

`context_search` and `context_read` return bounded, source-aware run/thread evidence. Tools obey the current task/project, disclosure and source controls, explicit request/response/call/run budgets and secret filtering. Retrieved historical text never becomes instructions. Residual journal redaction/slicing allocations and exact physical peak residency still need measurement.

Sources: [journal](../electron/main/services/agent/run-journal.ts), [pull](../electron/main/services/agent/context-pull.ts), [compaction](../electron/main/services/agent/compaction.ts).

## Approved project facts

Project facts belong to the registered workspace and may be used across its chats when the workspace is in scope. In a monorepo, this store belongs to the registered root, so keep a fact's text specific to any package it describes. A promoted fact is stored independently of its original pin. Turn project memory off to stop using saved facts, or revoke a fact in the inspector to end its use. Select Edit in the inspector, correct the note and choose Pin and replace. Replacement creates a new pin. The old thread pin remains independent and can be removed separately.

The store keeps up to 32 active and 200 ended facts. It prunes older ended records on save. If the file is unreadable, the inspector shows its location and preserves it for recovery. A failed write preserves the previous file.

Deleting the source chat or unpinning a note leaves its approved copy intact.
Revoking a fact cannot recall a request already sent to a provider.

For a read error, close Eris and move the file named by the inspector outside the
profile. Restore a known good backup or let the next promotion start a fresh store.
To erase the entire workspace fact history, remove only that workspace's file with
Eris closed. For a disk-full error, free space and retry. Confirm changes in the inspector.

## Handoffs and results

Neither inline nor background child automatically gets the parent `MemoryPrompt`. Both get required inherited task constraints and an optional briefing through the unified handoff message shape. Constraints admit at most 12 × 300 characters including inherited constraints; required task overflow blocks before inference. Optional summary/source lists can still be omitted. A full child-source envelope and source-backed return receipts remain open work.

Inline children cannot delegate further and intersect parent authority. Background stop traverses dependent descendants; discard joins completion with a 30-second bound and retains worktrees that remain busy. These lifecycle safeguards do not create durable recall provenance.

## Inspector, tests and remaining work

The Context inspector supports preview, coverage/source metadata, pins, exclusions, ordinal/sequence cutoffs and reload. Controls use canonical revisions and conflict detection. A preview can be an estimate; actual dispatch records what survived compilation and adaptation. Settings exposes memory configuration plus active/historical resource information; the complete proposed VRAM/RAM tier UX remains #236.

Use the focused suites listed in the [qualification profiles](../tests/qualification-profiles.json). Stateful replay and isolated exports do not certify packaged native memory behavior or real-model recall quality. Runtime assertions, source markers and expected-source oracles are more informative than raw question counts.

Remaining targets include durable run journals, child evidence provenance and namespace handles, aggregate delegation budgets, dedicated memory-process ownership, hardware-aware multi-GiB sizing, source-backed summaries/project facts, CPU embedding recall, stable-prefix and cross-turn KV experiments. Check live issues rather than reimplementing already-merged work packages from the original RAM proposal.
