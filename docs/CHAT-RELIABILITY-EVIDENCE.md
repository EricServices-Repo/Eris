# Chat reliability review evidence

[Tracker #435](https://github.com/EricServices-Repo/Eris/issues/435) contains 48 findings. This index links each finding to merged work or the recorded reason for retirement. A link identifies related implementation work. It does not establish that every acceptance criterion passed.

The map uses first-parent merge history through `42b3070`, including the grouped implementations in #687–689. Rows marked retired refer to the original scope only. ER-30 still needs production KV parking. Production fault injection, actual provider serialization and a live end-to-end release run remain unverified.

| Review | Issue | Merged work or disposition |
| --- | --- | --- |
| ER-01 | [#434 Recognize ordinary short implementation requests](https://github.com/EricServices-Repo/Eris/issues/434) | [#474](https://github.com/EricServices-Repo/Eris/pull/474) |
| ER-02 | [#436 Preserve the edit clause in combined review-and-change requests](https://github.com/EricServices-Repo/Eris/issues/436) | [#475](https://github.com/EricServices-Repo/Eris/pull/475) |
| ER-03 | [#437 Treat supplied code as its own evidence destination](https://github.com/EricServices-Repo/Eris/issues/437) | [#476](https://github.com/EricServices-Repo/Eris/pull/476) |
| ER-04 | [#438 Eliminate disagreement between initial intent and resolved intent](https://github.com/EricServices-Repo/Eris/issues/438) | [#662](https://github.com/EricServices-Repo/Eris/pull/662), [#570](https://github.com/EricServices-Repo/Eris/pull/570) |
| ER-05 | [#439 Make one request compiler own meaning](https://github.com/EricServices-Repo/Eris/issues/439) | [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-06 | [#440 Bind follow-ups to stable proposal and requirement identities](https://github.com/EricServices-Repo/Eris/issues/440) | [#659](https://github.com/EricServices-Repo/Eris/pull/659) |
| ER-07 | [#441 Resolve generic reviews before assuming existing-project evidence](https://github.com/EricServices-Repo/Eris/issues/441) | [#480](https://github.com/EricServices-Repo/Eris/pull/480) |
| ER-08 | [#442 Make unsupported language and ambiguous phrasing visible](https://github.com/EricServices-Repo/Eris/issues/442) | [#660](https://github.com/EricServices-Repo/Eris/pull/660), [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-09 | [#443 Require a real mutation or verified no-op for explicit patch tasks](https://github.com/EricServices-Repo/Eris/issues/443) | [#477](https://github.com/EricServices-Repo/Eris/pull/477) |
| ER-10 | [#444 Require relevant source evidence rather than any successful read](https://github.com/EricServices-Repo/Eris/issues/444) | [#483](https://github.com/EricServices-Repo/Eris/pull/483) |
| ER-11 | [#445 Separate verification success from verification relevance](https://github.com/EricServices-Repo/Eris/issues/445) | [#665](https://github.com/EricServices-Repo/Eris/pull/665), [#652](https://github.com/EricServices-Repo/Eris/pull/652), [#630](https://github.com/EricServices-Repo/Eris/pull/630), [#687](https://github.com/EricServices-Repo/Eris/pull/687) |
| ER-12 | [#446 Replace byte-size stub detection with structural evidence](https://github.com/EricServices-Repo/Eris/issues/446) | [#481](https://github.com/EricServices-Repo/Eris/pull/481) |
| ER-13 | [#447 Consolidate progress and recovery budgets](https://github.com/EricServices-Repo/Eris/issues/447) | [#687](https://github.com/EricServices-Repo/Eris/pull/687) |
| ER-14 | [#448 Use typed tool failures as recovery inputs](https://github.com/EricServices-Repo/Eris/issues/448) | [#493](https://github.com/EricServices-Repo/Eris/pull/493) |
| ER-15 | [#449 Preserve partial text when a stream errors](https://github.com/EricServices-Repo/Eris/issues/449) | [#478](https://github.com/EricServices-Repo/Eris/pull/478) |
| ER-16 | [#450 Give queued user messages a durable thread-bound identity](https://github.com/EricServices-Repo/Eris/issues/450) | [#638](https://github.com/EricServices-Repo/Eris/pull/638) |
| ER-17 | [#451 Make one owner persist the terminal assistant result](https://github.com/EricServices-Repo/Eris/issues/451) | [#479](https://github.com/EricServices-Repo/Eris/pull/479) |
| ER-18 | [#452 Reconcile task, transcript and job persistence as one outcome](https://github.com/EricServices-Repo/Eris/issues/452) | [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-19 | [#453 Track completion per requested requirement](https://github.com/EricServices-Repo/Eris/issues/453) | [#651](https://github.com/EricServices-Repo/Eris/pull/651), [#637](https://github.com/EricServices-Repo/Eris/pull/637), [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-20 | [#454 Bound answer repair and preserve evidence-specific truth](https://github.com/EricServices-Repo/Eris/issues/454) | [#494](https://github.com/EricServices-Repo/Eris/pull/494) |
| ER-21 | [#455 Resume from receipts and unresolved work at safe boundaries](https://github.com/EricServices-Repo/Eris/issues/455) | [#687](https://github.com/EricServices-Repo/Eris/pull/687) |
| ER-22 | [#456 Protect against external edits between read and write](https://github.com/EricServices-Repo/Eris/issues/456) | [#492](https://github.com/EricServices-Repo/Eris/pull/492) |
| ER-23 | [#457 Explain already-correct and intentionally unchanged outcomes](https://github.com/EricServices-Repo/Eris/issues/457) | [#495](https://github.com/EricServices-Repo/Eris/pull/495) |
| ER-24 | [#334 Qualify commands that outlive the chat stream](https://github.com/EricServices-Repo/Eris/issues/334) | [Retired scope](https://github.com/EricServices-Repo/Eris/issues/334#issuecomment-6895194916) |
| ER-25 | [#458 Choose the execution model after the task is resolved](https://github.com/EricServices-Repo/Eris/issues/458) | [#650](https://github.com/EricServices-Repo/Eris/pull/650), [#636](https://github.com/EricServices-Repo/Eris/pull/636) |
| ER-26 | [#459 Expose capability and policy; keep agent roles secondary](https://github.com/EricServices-Repo/Eris/issues/459) | [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-27 | [#460 Use one context selection plan with different projections](https://github.com/EricServices-Repo/Eris/issues/460) | [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-28 | [#461 Reserve context for active requirements before historical detail](https://github.com/EricServices-Repo/Eris/issues/461) | [#666](https://github.com/EricServices-Repo/Eris/pull/666), [#633](https://github.com/EricServices-Repo/Eris/pull/633), [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-29 | [#327 Prove memory revocation and summary lineage across active runs](https://github.com/EricServices-Repo/Eris/issues/327) | [#382](https://github.com/EricServices-Repo/Eris/pull/382) |
| ER-30 | [#233 Evaluate safe cross-turn KV reuse only after correctness fixes](https://github.com/EricServices-Repo/Eris/issues/233) | [#689](https://github.com/EricServices-Repo/Eris/pull/689) |
| ER-31 | [#462 Make the actual dispatched prompt inspectable](https://github.com/EricServices-Repo/Eris/issues/462) | [#632](https://github.com/EricServices-Repo/Eris/pull/632) |
| ER-32 | [#463 Measure user-visible latency across the whole request](https://github.com/EricServices-Repo/Eris/issues/463) | [#571](https://github.com/EricServices-Repo/Eris/pull/571) |
| ER-33 | [#464 Turn the reproduced failures into permanent regression cases](https://github.com/EricServices-Repo/Eris/issues/464) | [#635](https://github.com/EricServices-Repo/Eris/pull/635) |
| ER-34 | [#465 Generate compositional tests instead of isolated keyword fixtures](https://github.com/EricServices-Repo/Eris/issues/465) | [#566](https://github.com/EricServices-Repo/Eris/pull/566) |
| ER-35 | [#342 Report what the 10,000-question corpus actually exercised](https://github.com/EricServices-Repo/Eris/issues/342) | [#422](https://github.com/EricServices-Repo/Eris/pull/422) |
| ER-36 | [#315 Add a small repeatable live-model release benchmark](https://github.com/EricServices-Repo/Eris/issues/315) | [Retired scope](https://github.com/EricServices-Repo/Eris/issues/315#issuecomment-6895185637) |
| ER-37 | [#466 Grade generated artifacts independently of the generating model](https://github.com/EricServices-Repo/Eris/issues/466) | [#674](https://github.com/EricServices-Repo/Eris/pull/674), [#661](https://github.com/EricServices-Repo/Eris/pull/661), [#634](https://github.com/EricServices-Repo/Eris/pull/634), [#687](https://github.com/EricServices-Repo/Eris/pull/687) |
| ER-38 | [#325 Qualify each tool protocol and final serializer](https://github.com/EricServices-Repo/Eris/issues/325) | [Retired scope](https://github.com/EricServices-Repo/Eris/issues/325#issuecomment-6895190447) |
| ER-39 | [#322 Exercise failures between effects and acknowledgements](https://github.com/EricServices-Repo/Eris/issues/322) | [#421](https://github.com/EricServices-Repo/Eris/pull/421) |
| ER-40 | [#347 Bind qualification to immutable source and build identities](https://github.com/EricServices-Repo/Eris/issues/347) | [#423](https://github.com/EricServices-Repo/Eris/pull/423) |
| ER-41 | [#467 Split the execution loop by responsibility, not by more agents](https://github.com/EricServices-Repo/Eris/issues/467) | [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-42 | [#468 Replace renderer stream refs with a request reducer](https://github.com/EricServices-Repo/Eris/issues/468) | [#668](https://github.com/EricServices-Repo/Eris/pull/668), [#688](https://github.com/EricServices-Repo/Eris/pull/688) |
| ER-43 | [#469 Show the resolved action and destination before expensive work](https://github.com/EricServices-Repo/Eris/issues/469) | [#567](https://github.com/EricServices-Repo/Eris/pull/567) |
| ER-44 | [#470 Replace repetitive status prose with evidence-based progress](https://github.com/EricServices-Repo/Eris/issues/470) | [#569](https://github.com/EricServices-Repo/Eris/pull/569) |
| ER-45 | [#351 Publish one current architecture instead of stacked historical snapshots](https://github.com/EricServices-Repo/Eris/issues/351) | [#424](https://github.com/EricServices-Repo/Eris/pull/424) |
| ER-46 | [#471 Update and automatically check model-facing schema documentation](https://github.com/EricServices-Repo/Eris/issues/471) | [#482](https://github.com/EricServices-Repo/Eris/pull/482) |
| ER-47 | [#472 Turn broad recommendations into an evidence-linked acceptance backlog](https://github.com/EricServices-Repo/Eris/issues/472) | [Retired scope](https://github.com/EricServices-Repo/Eris/issues/472#issuecomment-6895213182) |
| ER-48 | [#473 Make installed build identity visible in every feedback export](https://github.com/EricServices-Repo/Eris/issues/473) | [#491](https://github.com/EricServices-Repo/Eris/pull/491) |
