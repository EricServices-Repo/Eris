# Request resolution and execution

How a chat message becomes a scoped task and runs: reference resolution, requested versus effective work, model-window preparation, child assignments, completion checks and evaluator deadlines. Start here before changing chat routing.

## Design decision

Keep one task contract and the existing execution workflow. Do not introduce another coordinator agent, task database, or general task-graph scheduler to fix request interpretation. Use deterministic reference resolution for explicit file requests, retain the requested outcome separately from effective permissions, and check observable outputs.

The 2026-11-06 router architecture review (findings R01–R12, now in git history) proposed future architecture as well as defects. This implementation addresses the immediate routing, execution, handoff and completion failures. It does not implement every proposed work package or certify model quality on real hardware.

## Request lifecycle

Explicit “explain how to implement” questions without a separate edit clause start as read-only, so the resolver does not need a model call to correct them. This is a narrow routing rule; general candidate-versus-resolved-operation consolidation remains future work.

Auto intake in chat and diagnostics keeps the lexical operation provisional. A resident native model may resolve ambiguity without a new load. Worker ranking and context preparation use the resolved operation, and the route decision records both operations. Page selection supplies a target to the same final task contract.

1. Load canonical recent history and calculate the initial route using existing policy.
2. Bind historical recommendation/file-proposal references before semantic inference. Source eligibility, project identity and remote disclosure restrictions remain enforced by the existing binder.
3. Resolve explicit file-creation operands with the pure `resolveFileRequest` helper. Equivalent wording such as “generate those files here in the project” does not require a classification model. Multiple recent file lists remain ambiguous. An unavailable durable binding cannot fall back to incidental prose.
4. Use the semantic resolver for remaining ambiguous language under its existing deadline. Preserve explicit destination-bound work when the conservative fallback would replace it with a plan. Ordinary general advice still receives an answer without clarification. When supported Spanish, French, German, or Portuguese imperative wording names a workspace destination and intake cannot resolve the operation, the task records that it needs clarification. This fallback grants no edit or execution authority.
5. Create the task with `requested` metadata independent of effective authority. Legacy tasks omit the field and retain their compatibility behavior. An unresolved requested operation cannot grant write, execution or external authority.
6. Desktop Auto intake checks catalog eligibility first. It ranks the worker after resolving the operation and references, then prepares each selected model window once after scope checks. Generic questions can still prepare their model. The route event records window requests and preparation time. A window request can reuse cached metadata and is distinct from a model load.
7. Execute using the scoped contract. The executor no longer uses its former improve/review/launch phrase scanner to decide whether workspace tools are necessary.
8. Check the required file set against actual filesystem state and observed reads/mutations, then run the existing verification and outcome gates.
9. Persist the requested work and actual result. A read-only response does not mark requested edits as completed in durable task state.

After resolution, the chat publishes the contract-derived action, project or chat destination, requirement count and allowed effects before history selection and agent execution. Model-window preparation can already have occurred during resolution. An unresolved reference is shown as needing clarification. This summary is not a completion claim; semantic resolution may itself use inference before it is available.

## Requested work and effective work

The additive field on the existing version-2 contract is:

```ts
requested?: {
  intent: ChatIntent
  artifact: RequestedArtifact
  destination: ArtifactDestination
  targetFiles: string[]
  evidence?: 'source-read'
  state: 'resolved' | 'needs-reference' | 'needs-clarification'
}
```

`TaskContract.requested` records intent, artifact, destination, required file paths and resolution state. It grants no authority. `TaskContract.authority` remains the effect ceiling enforced by the gateway. The existing `deliverable` and `interpretation` describe the effective response and remain backward compatible.

Ask mode may inspect and describe a change. It must not repeatedly retry a write it cannot perform. Its effective answer may finish while the requested patch remains incomplete in stored task state. In Agent mode, a requested patch assigned to a read-only worker returns a clear capability conflict before inference instead of spending recovery calls on an impossible assignment.

The model-facing task schema is `model-task/7`. It carries the trace identity (schema, task id, revision) that captures and request invariants use, and otherwise only fields that change the model's behaviour. The host's completion rule stays in the ledger. The requested-work record lists only what differs from the effective task (for example a requested patch that Ask mode answers in chat), plus file targets, a required evidence kind and an unresolved state. Obligations from the request are stated once, in the response contract. Requested file paths are operands, not proof of filesystem state and not permission to escape the project.

The model-facing schema is independent of saved `TaskContract.version` (currently 2). The optional requested evidence requirement survives role selection and is enforced by the host. Supplied-code and generic reviews do not acquire a workspace source-read requirement merely because an editor is open.

The following projection is checked against a compiled source-review fixture by `tests/model-task-documentation.test.ts`. Changing the model-facing schema or requested record requires updating this example and the canonical architecture guide together.

<!-- model-task-example:start -->
```json
{
  "schema": "model-task/7",
  "requested": {
    "evidence": "source-read"
  }
}
```
<!-- model-task-example:end -->


### State behavior

- `resolved`: intake has an executable interpretation or an allowed conversational response. Authority still limits all effects.
- `needs-reference`: an explicit file reference is missing/ambiguous, or historical reference binding is unavailable/conflicting. Authority is removed and the loop returns clarification. It does not run a model to invent the missing list.
- `needs-clarification`: a destination-bound request fell back from edit/run to a different intent. Preserve the requested operation and ask whether to apply it or explain it. Ordinary general advice is not automatically put into this state.
- Resolved patch with read-only authority in Agent mode: return a capability-conflict explanation before inference. Selecting a different model alone cannot grant edit permission.
- Resolved patch in Ask mode: inspection/explanation may run. `completeChatTurnTask` stores the requested patch as incomplete even when the effective conversational answer finished.

`taskIntakeBlocked` is shared by `chat-turn.ts`, desktop `chat-stream.ts`, and Eris-Dev `capture.ts`. It avoids preparation for blocked intake; it does not replace scope validation or the per-tool authorization gateway.

### Implemented sequence

```mermaid
flowchart TD
    Input[Canonical message and recent history] --> Initial[Initial route and model candidate]
    Initial --> Bind[Bind eligible historical references]
    Bind --> Resolve[Resolve file operands or bounded semantic intent]
    Resolve --> Task[TaskContract requested work and effective authority]
    Task --> Gate{Intake permits execution?}
    Gate -->|No| Clarify[Return clarification or capability conflict]
    Gate -->|Yes| Prepare[Prepare model window and context budget]
    Prepare --> Context[Compile required task and eligible recall]
    Context --> Worker[Execute assigned work]
    Worker --> Evidence[Check file outputs and existing verification gates]
    Evidence --> Result[Persist answer and requested-work status]
```

General RAM recall occurs after task resolution. Historical reference binding occurs before it. For Desktop Auto, the initial model stage represents catalog eligibility and worker ranking takes place before preparation.

## References and RAM

Use existing canonical history, recommendation catalog, task persistence and evidence validation. File proposals beginning with create/generate/write now enter the existing proposal representation when offered in a plan or review. This avoids a parallel file-proposal store with a different privacy lifecycle.

The pure recent-history fallback considers at most six messages and only assistant prose that describes proposed files. Code fences and blockquotes are excluded. Distinct lists produce an unresolved reference rather than selecting one arbitrarily. The fallback is bounded to 100 paths. Durable binding has priority and retains deletion, exclusion, project and destination checks. When an unqualified historical follow-up has competing source records and one is unavailable, intake asks for the intended IDs or a restatement before granting edit authority.

This is not a comprehensive natural-language antecedent resolver. If a proposal is unavailable, clarification is preferable to generating unrelated files. More RAM or a larger model window does not remove that requirement.

## Delegation

Inline child intent comes from the assignment. A writable specialist no longer turns an answer-only assignment into an edit. A read-only specialist no longer changes an edit assignment into a review. Child authority still intersects with the parent, and each child gets its own requested-work metadata instead of inheriting the parent's file set.

“Check whether …” is classified as inspection at intake, independent of the specialist's name. Existing versioned handoff packets, evidence lineage, context-origin capabilities, task-tree limits and child receipts remain in place.

## Completion evidence

After a stopped or incomplete explicit file request, choose **Draft continuation** in Agent mode and review the draft before sending it. The action appears for a saved file receipt when the composer is empty. You can also type “Finish the remaining files” in the same thread. Sending starts a new turn under the current permissions and model policy. Eris rechecks the project and all original file identities, including files completed before earlier stops. If any changed, inspect them and start a fresh request. The resumed task can edit only those paths and has no shell or external-effect authority. Recommendation semantics still require separate evidence.

For explicit file-generation requests, every required file must be present, nonempty, inside the selected project and observed in this run. A file with the same basename elsewhere cannot satisfy it. A removed file no longer counts even if an earlier mutation receipt named it. Reads of already-correct files can establish presence without gratuitous writes; semantic correctness remains subject to the existing verification and semantic checks.

This file-set gate supplements the general workflow. It does not claim that nonempty files are functionally correct, nor that every path mentioned in an arbitrary request is an output. General edits, deletions and recommendations retain their existing acceptance logic.

Project-wide verification reports the command kind, status, and recognized test counts. A zero-test or all-skipped suite supplies no behavioral evidence. A passing project check does not establish that it covered a requested requirement.

## Outcome assessment

The semantic reviewer uses the same hard-deadline iterator primitive as intake. A transport that ignores abort cannot hold terminal delivery indefinitely. Output-limit failures also close the iterator. The result distinguishes timeout, transport error, malformed JSON, invalid schema, unavailable reference and response-limit failures.

An unavailable evaluator still produces an unresolved assessment, and that assessment is stored with the reply. Since #500 it no longer changes the run's status: timeout, transport error, malformed JSON, invalid schema and response-limit failures mean the reviewer produced no judgement, so the run keeps the status its own execution and verification earned. In live testing the 15-second deadline expired on every local-model review, which marked correct work incomplete. An unavailable reference stays conservative and still marks the run incomplete, as does a real `partial` or `unsupported` verdict.

The verdict is not written into the answer text (#502). The chat panel shows it under the reply from `contextResult.completion.assessment`, and model history drops host status paragraphs, including the "Outcome check: …" lines that older builds stored in the body, so a later turn does not repeat them as its own findings.

## Model-facing instructions

Every model call gets one compiled system message, built in this order so the stable part can be reused as a prefix (R26):

1. **Task protocol** (`taskProtocol` in `agent/context-compiler.ts`). Who sets the task, that everything else is evidence, the one tool-call grammar the backend accepts (native calls, or the text envelope), the permissions, when to stop, and the reply style. A tool-free reply gets a `NO TOOLS` variant with no tool steps.
2. **Shared rules** (`agent.systemPrompt`, user-editable), workspace rules, active skills and a custom agent's own prompt.
3. **Role**, once (`roleGuidance` in `agent/prompts.ts`): name, job, done condition, who reads the reply, and the read-only note.
4. **One playbook** for the turn's intent (`intentPlaybook`). A read-only turn never carries edit steps (R31).

The chat prompt's own copies of the role (`AGENT CONTRACT`, "You are …", a builtin role's `STEPS`) are removed from the project block, so role text is never duplicated or relabelled as evidence. Builtin `STEPS` in `resources/agents.json` remain for the agent settings UI and the Cloud Agent path.

Rules for editing these texts:

- State each instruction once, in the layer that owns it. Permissions belong to the task protocol, method to the playbook, reply contents to the response contract.
- Name tools; never show a tool call written as text except the text-tools envelope. Nudges in `agent/loop.ts` follow the same rule, because a native-tools model told to "emit tool JSON" prints the call into its reply.
- Do not use host markers such as "DONE" as something the model should write.
- The task protocol is a required block and must fit small local windows. Check `tests/agent-v2.test.ts` (8k window) after lengthening it.
- Bump `PROMPT_VERSION` in `src/shared/agent-versions.ts` when the meaning changes.
- `tests/prompt-budget.test.ts` captures the whole first request for five standard turns and gives each a size budget. Raise a budget only with a reason in the PR.

Other model-facing text follows the same rules:

- **Tool definitions** (`tool-registry.ts`): each description says what the tool does, when to use it and what it returns. A parameter is advertised under one name; alias spellings stay accepted by the validator (`aliases`).
- **Text-tools catalog** (`textToolCatalog` in `model-protocol.ts`): one signature line per tool instead of JSON schemas; a tool with nested arguments keeps its schema.
- **Intent classification**: the turn router and the task resolver share `src/shared/intent-guide.ts`.
- **Host notes**: nudges and recovery notes are `system` messages inside the loop. On OpenAI-compatible connections every system message after the leading ones is sent as a user message marked `[Eris host note: from the IDE, not the user]` (`hostNotesAsUser`).

## Model reasoning

Reasoning models write a chain of thought before their answer. Eris keeps it on its own channel from the transport to the screen (#573), so it is shown under Thinking but is never part of the answer, never parsed for tool calls, and never sent back to a model.

Where it comes from:

- **OpenAI-compatible**: `delta.reasoning_content` (DeepSeek, vLLM, llama.cpp, LM Studio) and `delta.reasoning` (OpenRouter, Ollama `/v1`). Both are validated as text and reported through `onReasoning`; they are never yielded.
- **Ollama native**: `message.thinking`.
- **Built-in and local GGUF**: node-llama-cpp thought segments (`onResponseChunk` with `segmentType: 'thought'`). The worker posts them as `reasoning` messages. They reset the silence watchdog, because a model that reasons for minutes is working, but they do not count as the first answer chunk.
- **Inline tags**: when a server has no reasoning parser, the model writes `<think>…</think>` (or `<thinking>`) into its text. `streamModelChat` splits a block at the start of the output (`reasoning-split.ts`), and `streamThinkingText` splits a reply whose opening tag was in the prompt, so it ends with a bare `</think>`. That second form is only known once the reply is complete, so while it streams it is shown as progress. Once a transport reports reasoning on its own field, inline tags are left alone.

Path through the app: `streamModelChat({ onReasoning })` → `streamThinkingText` yields `reasoning` items (they never enter `full`) → the loop emits `reasoning` events → `chat-stream.ts` publishes `chat:reasoning`, coalesced with the other stream text → `useChatSession` keeps `reasoningAcc` → `ThinkingBlock` shows a "Model reasoning" section, open while live and collapsed in saved replies. The saved reply stores it as `ChatMessage.reasoning`, capped at 200,000 characters with the end kept. `finalizePostedAnswer` passes it through and never promotes it into the answer; a run that only reasoned saves "The model reasoned but did not produce an answer before it stopped." Model history, recall and outcome review read `content` only. Job event logs do not record reasoning chunks, the same as thinking, so a renderer that reattaches shows reasoning from that point on. Background jobs ignore it.

The timeline has a `reasoning` phase ("Model is reasoning") between prefill and generating. Time to first output counts reasoning.

Settings, per connection (`reasoning: { level, show }`, Settings → Providers):

- `level`: `default` sends nothing. Otherwise OpenAI-compatible connections send `reasoning_effort` for low, medium and high, and nothing for off; Ollama sends `think` (`false` for off, the level for gpt-oss, `true` otherwise); local GGUF sets a thought-token budget (0, 1,024, 4,096 or 16,384, never above the reply allowance). A model that does not support the control may reject it, which is why nothing is sent by default.
- `show: false` discards reasoning in `streamModelChat`, so it is neither shown nor saved. Inline reasoning is still kept out of the answer.

Not yet done: echoing a model's reasoning back to it inside a tool loop, which some providers ask for, and replaying reasoning after a renderer reattaches.

## Regression coverage

- Exact reported file-generation wording and destination-suffix variants.
- Cold native and automatic remote classifier skips without changing explicit file intent.
- Missing, competing and unavailable references.
- Quoted instructions, explicit chat examples and no-edit constraints.
- Persistence of requested work and loading legacy tasks.
- Read-only explanations versus requested edits.
- Child explanations without inherited parent outputs.
- Every required file, empty outputs, duplicate basenames, removed files and existing inspected outputs.
- Full chat intake to real temporary-workspace writes for three requested files, with simulated inference and verification.
- Evaluator timeout with an abort-ignoring adapter and distinct malformed-output diagnostics.

`requested-work.test.ts` belongs to the agent qualification profile used before builds. Eris-Dev shares the same turn/compiler/executor code. Capture-only corpus results remain distinct from actual model execution.

## Remaining review proposals

Task graphs, calibrated semantic interpretation, rich resumable clarification UI, task-capability/cost model ranking, a generalized durable artifact catalog, per-obligation child result assignment and packaged multi-model performance qualification remain separate proposals. Existing obligations, bounded recovery and context provenance are retained rather than replaced speculatively. Complete those based on independent conversation fixtures and measured failure evidence, not by adding more prompt layers.

## Implementation status against the review

R01–R12 are the findings of the 2026-11-06 router architecture review. Status here describes this implementation, not release certification.

- **R01, fallback changes requested work — addressed for explicit file creation and destination-bound ambiguity.** File operands bypass classifier failure; unresolved operands block without becoming a plan. General natural-language interpretation is still heuristic/semantic.
- **R02, permissions redefine outcomes — addressed with an additive requested/effective split.** Existing consumers retain compatible effective fields. A wholesale replacement of task schemas is not required for this fix.
- **R03, late/multiple reference paths — partially addressed.** Historical binding precedes classification; proposed files reuse the recommendation representation. A general typed artifact catalog and universal antecedent resolution remain proposed.
- **R04, compound requests — retained existing obligations.** No new graph scheduler was added. Independent node scheduling and per-obligation execution receipts remain proposed.
- **R05, child intent follows role — addressed.** Inline dispatch retains assignment intent, and child requested work is distinct from parent outputs.
- **R06, executor reinterprets language — addressed for the workspace-tool safety-net scanner.** The executor consumes scope/authority for this decision. Other specialized execution heuristics still exist.
- **R07, completion inherits routing errors — strengthened.** Requested file sets receive actual scoped output checks; blocked patches remain incomplete in durable task state. General semantic correctness and exhaustive arbitrary-edit acceptance are not solved by file existence.
- **R08, evaluator failure ambiguity — addressed for hard deadlines and failure diagnostics.** The overall incomplete policy remains conservative. Separate renderer status dimensions are still proposed.
- **R09, recovery repeats an intake mistake — partially addressed.** Explicit unresolved/permission-conflicting work stops before execution recovery. A general typed failure-diagnosis and audited contract-revision engine remains proposed.
- **R10, early model selection — partially addressed through deferred preparation.** Ranking policy is unchanged; compiled capability/cost ranking remains proposed.
- **R11, RAM versus working state — reused existing durable task and recommendation state.** Requested work now survives task persistence. No new RAM subsystem or generalized working-state projection was added.
- **R12, orchestration complexity — reduced selected duplication.** File-reference compilation and file-set evidence checks are separate small modules. A complete decomposition of the agent loop remains future refactoring.

## Source and executable specification map

- [file-request.ts](../../src/shared/file-request.ts): pure bounded file-operand detection and reference resolution.
- [chat-turn.ts](../../electron/main/services/chat-turn.ts): binding/classification ordering, task creation, model-window preparation and durable result status.
- [task-resolver.ts](../../electron/main/services/task-resolver.ts): deterministic bypass, unavailable-reference guard and bounded semantic fallback.
- [task-contract.ts](../../src/shared/task-contract.ts), [task-intake.ts](../../electron/main/services/task-intake.ts), [evidence-schemas.ts](../../electron/main/services/evidence-schemas.ts): requested/effective representation, child assignments, validation and backward compatibility.
- [context-compiler.ts](../../electron/main/services/agent/context-compiler.ts): required `model-task/7` representation.
- [loop.ts](../../electron/main/services/agent/loop.ts): early clarification/capability conflict, scoped execution and child dispatch.
- [workflow.ts](../../electron/main/services/agent/workflow.ts), [requested-files.ts](../../electron/main/services/agent/requested-files.ts): output presence/identity checks and integration with existing completion gates.
- [task-outcome.ts](../../electron/main/services/task-outcome.ts), [task-deadline.ts](../../electron/main/services/task-deadline.ts): hard-deadline evaluation, typed failures and iterator cleanup.
- [chat-stream.ts](../../electron/main/ipc/chat-stream.ts), [capture.ts](../../electron/dev/capture.ts): shared desktop/Eris-Dev model preparation guards.
- [requested-work.test.ts](../../tests/requested-work.test.ts), [task-meaning.test.ts](../../tests/task-meaning.test.ts), [agent-request-coherence.test.ts](../../tests/agent-request-coherence.test.ts), [chat-agent-smoke.test.ts](../../tests/chat-agent-smoke.test.ts): deterministic intake, persistence, negative cases, timeout behavior and real temporary-workspace writes.

## Naming

The orchestrator is displayed as **Agent**. Its persisted agent ID remains `composer` for overrides and telemetry compatibility; it is not a selectable model ID.

### Queued chat messages

While a reply is streaming, the app saves the queued text, attachments, skills, mode and model selection in the main process with the original workspace, chat, and request ID. The selected chat can continue its queue after a successful reply. After stopping, switching chats, or reloading, return to that chat and select **Send next**. Removing an item cancels it before admission. A retry of an already admitted item reuses the existing job and transcript entry.

Verification evidence records an empty or entirely skipped test suite as skipped. A failing command remains failed when its output merely mentions the absence of tests. Typechecks and unscoped test commands record project-level evidence. The transcript displays syntax and structure checks, project checks and preview observations independently. A later edit invalidates earlier checks. When commands are disabled, neither periodic nor final project scripts may run. The agent can still parse supported changed files and reports that limitation.

### Shared agent limits

An inline specialist uses its parent's remaining model steps. Background jobs reserve a step against the persisted task tree before the model starts, so concurrent siblings cannot spend the same final step. The normal tree limit is 600 model steps. Evaluations can set a smaller limit. Existing wall-clock deadlines still apply.

The task tree shares one no-progress recovery window, two retries for empty responses, two adaptation attempts and two verification retries. A rejected reply consumes a model step without adding evidence. A stalled run reports why it stopped and the model step, requested tool call and rejected reply counts for its run and inline specialists. The task ledger records elapsed time, observations and changed file states separately. These counters describe the agent loop. They exclude routing and evaluation helpers.
