# Eris operating defaults

Generated from [resources/defaults.json](../resources/defaults.json) with `node scripts/operating-defaults.cjs`. Existing profiles can override these values. See the [operating guide](../README.md#operating-controls) for the effect of each policy.

| Setting | New profile | Effect |
| --- | --- | --- |
| `agent.maxConcurrentTasks` | `3` | Run 1–8 independent tasks. Set the limit to 1 to queue all chats. Conflicting writes stay ordered. |
| `backgroundAgents.maxParallel` | `2` | Limit simultaneous background jobs separately from interactive tasks. |
| `backgroundAgents.linkNodeModules` | `false` | Share dependencies only for compatible worktrees. Changes to linked installations can affect the original checkout. |
| `agent.commandApproval` | `"ask"` | Strict asks every time. Ask exempts recognized inspections and remembered commands. Auto skips prompts for commands, pushes and MCP calls. |
| `agent.autoKeepDiffs` | `false` | Agent edits can reach disk before review. Turn this on to accept them automatically. |
| `agent.includeOpenFiles` | `true` | Include open editor files in model context when applicable. |
| `agent.retainLocalSequence` | `false` | Retain one local model sequence for up to 60 seconds between compatible answers. |
| `agent.retainSecondSequence` | `false` | Retaining a second history requires local sequence retention, a model reload and spare memory. |
| `ericServices.syncEnabled` | `false` | Automatic profile uploads can include chats, saved thinking text, skills, settings, project names and repository links, even with local inference. |
| `intelligence.cpuSemanticSearch` | `false` | Use a local CPU model to rerank code results. |
| `intelligence.cacheCodeVectors` | `false` | Allow background warming of local code vectors. |
| `general.telemetry.agentOutcomes` | `false` | Allow agent outcome telemetry. |
