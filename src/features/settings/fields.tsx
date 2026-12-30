import controls from '@/shared/operating-controls.json'
import type { AppSettings, SettingsPatch } from '@/shared/settings-schema'
import type { LayeredSettings } from '@/shared/api'

export type Category =
  | 'general'
  | 'account'
  | 'gpu'
  | 'composer'
  | 'textModels'
  | 'imageModels'
  | 'cloudModels'
  | 'providers'
  | 'usage'
  | 'memory'
  | 'agent'
  | 'subagents'
  | 'skills'
  | 'rules'
  | 'context'
  | 'mcp'
  | 'github'
  | 'feedback'
  | 'logging'
  | 'editor'
  | 'workspace'

export type ApplySetting = (path: string[], value: unknown) => Promise<void>

export interface SettingField {
  cat: Category
  label: string
  hint: string
  path: string[]
  type: 'boolean' | 'string' | 'number' | 'textarea' | 'select'
  options?: string[]
  /** Optional display labels for select option values. */
  optionLabels?: Record<string, string>
}

export function getAt(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj
  for (const key of path) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

export function setAt(path: string[], value: unknown): SettingsPatch {
  const root: Record<string, unknown> = {}
  let cursor = root
  for (let i = 0; i < path.length - 1; i++) {
    cursor[path[i]] = {}
    cursor = cursor[path[i]] as Record<string, unknown>
  }
  cursor[path[path.length - 1]] = value
  return root as SettingsPatch
}

export function settingFields(agentIds: string[], completions: Record<string, string> = {}): SettingField[] {
  return [
    {
      cat: 'general',
      label: 'Restore last workspace',
      hint: 'Reopen the previous folder on launch',
      path: ['general', 'restoreLastWorkspace'],
      type: 'boolean'
    },
    {
      cat: 'logging',
      label: 'Enable file logging',
      hint: 'Write app events to a daily log file',
      path: ['general', 'logging', 'enabled'],
      type: 'boolean'
    },
    {
      cat: 'logging',
      label: 'Log level',
      hint: 'Minimum severity written to disk',
      path: ['general', 'logging', 'level'],
      type: 'select',
      options: ['debug', 'info', 'warn', 'error']
    },
    {
      cat: 'composer',
      label: 'Temperature',
      hint: 'Default sampling temperature for agents without an override',
      path: ['models', 'temperature'],
      type: 'number'
    },
    {
      cat: 'composer',
      label: 'Context window',
      hint: 'Requested tokens (512–2,097,152). Native metadata and available memory determine the actual window; provider models can have individual overrides.',
      path: ['models', 'contextWindow'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Shared system prompt',
      hint: 'Prefixed for every agent before its own prompt — environment + universal rules',
      path: ['agent', 'systemPrompt'],
      type: 'textarea'
    },
    {
      cat: 'agent',
      label: 'Include open files',
      hint: 'Attach active editor content to chat context',
      path: ['agent', 'includeOpenFiles'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Always keep all changes',
      hint: 'Skip review — keep every agent edit as it lands (user setting)',
      path: ['agent', 'autoKeepDiffs'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Command approval',
      hint: controls['agent.commandApproval'],
      path: ['agent', 'commandApproval'],
      type: 'select',
      options: ['ask', 'strict', 'auto']
    },
    {
      cat: 'memory',
      label: 'Project memory',
      hint: 'auto = write .eris/context.md after agent runs; ask = confirm in chat; off = never',
      path: ['agent', 'projectMemory'],
      type: 'select',
      options: ['auto', 'ask', 'off']
    },
    {
      cat: 'memory',
      hint: 'Retains detailed saved history for recall on later messages.',
      label: 'Keep detailed conversation history in RAM',
      path: ['agent', 'contextMemory', 'enabled'],
      type: 'boolean'
    },
    {
      cat: 'memory',
      hint: 'Auto sizes the RAM tier from your memory, GPU type and loaded model. Manual uses the two budgets below.',
      label: 'RAM tier sizing',
      options: ['auto', 'manual'],
      path: ['agent', 'contextMemory', 'mode'],
      type: 'select'
    },
    {
      cat: 'memory',
      hint: 'Manual sizing from 16 to 2048 MiB. Above 1024 MiB the conversation index runs in a separate process.',
      label: 'Conversation RAM budget (MiB, logical estimate)',
      path: ['agent', 'contextMemory', 'maxMemoryMiB'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Manual sizing only. Each conversation is limited by this and the global budget. Range: 4–256.',
      label: 'RAM budget per conversation (MiB)',
      path: ['agent', 'contextMemory', 'maxThreadMiB'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Full transcripts stay on disk when older messages are evicted. Range: 500–100000.',
      label: 'Maximum retained messages per conversation',
      path: ['agent', 'contextMemory', 'maxMessages'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Tool output stays searchable after a run, with secrets filtered first. Turning this off stops new saves and keeps what was saved; use Delete saved tool output in Memory to remove it. The current run is not changed.',
      label: 'Save tool output with the conversation',
      path: ['agent', 'contextMemory', 'persistToolOutput'],
      type: 'boolean'
    },
    {
      cat: 'memory',
      hint: 'Oldest output is removed first and leaves a marker. Range: 1–256.',
      label: 'Saved tool output per conversation (MiB)',
      path: ['agent', 'contextMemory', 'journalThreadMiB'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Least recently used conversations are evicted first. Range: 1–16.',
      label: 'Maximum warm conversations',
      path: ['agent', 'contextMemory', 'warmThreads'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Idle RAM entries expire; saved history remains available. Range: 1–120.',
      label: 'Evict idle conversations after minutes',
      path: ['agent', 'contextMemory', 'idleMinutes'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Maximum optional recall wait before sending with canonical recent history only. Range: 25–2000 ms.',
      label: 'Historical recall deadline (ms)',
      path: ['agent', 'contextMemory', 'foregroundDeadlineMs'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: "Recall normally takes up to 15% of the model's input window. This only lowers that. Range: 128–131072.",
      label: 'Recalled context token ceiling (estimate)',
      path: ['agent', 'contextMemory', 'promptTokens'],
      type: 'number'
    },
    {
      cat: 'memory',
      hint: 'Off by default, and not needed for models on this machine. Enable in User settings to permit sharing; workspace settings can only turn it off. The resolved value is the effective permission. Existing recent chat history still goes to the selected model.',
      label: 'Allow older recalled context in remote model requests',
      path: ['agent', 'contextMemory', 'shareWithRemoteModels'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Keep the last local answer warm',
      hint: controls['agent.retainLocalSequence'],
      path: ['agent', 'retainLocalSequence'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Keep a second local conversation warm',
      hint: controls['agent.retainSecondSequence'],
      path: ['agent', 'retainSecondSequence'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Concurrent chat tasks',
      hint: controls['agent.maxConcurrentTasks'],
      path: ['agent', 'maxConcurrentTasks'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Max history messages',
      hint: 'Trim older turns from context',
      path: ['agent', 'maxHistoryMessages'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Enable routing',
      hint: 'Route messages to the orchestrator or a specialist',
      path: ['agent', 'routing', 'enabled'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Routing mode',
      hint: 'auto picks an agent; manual uses the composer picker',
      path: ['agent', 'routing', 'mode'],
      type: 'select',
      options: ['auto', 'manual', 'off']
    },
    {
      cat: 'agent',
      label: 'Routing profile',
      hint: 'Auto can use connected providers. Local limits execution to this computer.',
      path: ['agent', 'routing', 'profile'],
      type: 'select',
      options: ['auto', 'local']
    },
    {
      cat: 'agent',
      label: 'Fallback agent',
      hint: 'Used when routing is off or no keywords match',
      path: ['agent', 'routing', 'fallbackAgentId'],
      type: 'select',
      options: agentIds
    },
    {
      cat: 'agent',
      label: 'Use LLM router',
      hint: 'Ask routerModel to classify intent + agent (Auto enables this automatically)',
      path: ['agent', 'routing', 'useLlmRouter'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Helper calls',
      hint: 'Choose Fast or Primary for optional routing, summaries, and outcome checks, or turn them off.',
      path: ['agent', 'helperCalls'],
      type: 'select',
      options: ['fast', 'primary', 'off']
    },
    {
      cat: 'agent',
      label: 'Max run time (minutes)',
      hint: '1–120 minutes across model calls, tools and retries. Stops incomplete and preserves applied changes.',
      path: ['agent', 'maxRunMinutes'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Router model',
      hint: 'Empty = default model. Prefer a small/fast Ollama model.',
      path: ['agent', 'routing', 'routerModel'],
      type: 'string'
    },
    {
      cat: 'agent',
      label: 'Route from eval scores',
      hint: 'Prefer the model with the best success rate for this intent',
      path: ['evals', 'useScoresForRouting'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Min eval runs',
      hint: 'Runs required per model × intent before scores change routing',
      path: ['evals', 'minRuns'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Evals may run unsafe commands',
      hint: 'Off = evals only auto-allow node/npm test commands',
      path: ['evals', 'allowUnsafeCommands'],
      type: 'boolean'
    },
    {
      cat: 'agent',
      label: 'Max parallel background agents',
      hint: 'Each job uses its own git worktree',
      path: ['backgroundAgents', 'maxParallel'],
      type: 'number'
    },
    {
      cat: 'agent',
      label: 'Link node_modules into worktrees',
      hint: 'Shares writable dependencies with the primary checkout. Keep off to isolate installs.',
      path: ['backgroundAgents', 'linkNodeModules'],
      type: 'boolean'
    },
    {
      cat: 'editor',
      label: 'CPU semantic search',
      hint: 'Use the optional local BGE model for explicit code and conversation searches.',
      path: ['intelligence', 'cpuSemanticSearch'],
      type: 'boolean'
    },
    {
      cat: 'editor',
      label: 'Cache local code vectors',
      hint: 'Warm local code vectors when opening a workspace or saving a file and keep them on disk. Turn off in user settings to delete all cached vectors.',
      path: ['intelligence', 'cacheCodeVectors'],
      type: 'boolean'
    },
    {
      cat: 'editor',
      label: 'Embedding provider',
      hint: 'Connection can rank explicit code searches when workspace-content is enabled. Background indexing stays local.',
      path: ['intelligence', 'embeddingProvider'],
      type: 'select',
      options: ['auto', 'local', 'connection']
    },
    {
      cat: 'editor',
      label: 'Embedding model',
      hint: 'Optional external utility model. Changing it does not change the workspace index or enable remote transfer.',
      path: ['intelligence', 'embeddingModel'],
      type: 'string'
    },
    {
      cat: 'editor',
      label: 'Remote embedding transfer policy',
      hint: 'Disabled by default. Workspace-content permits explicit searches to send the query and up to 12 code chunks to the chosen embedding connection. Local-only tasks stay local.',
      path: ['intelligence', 'remoteEmbeddingPolicy'],
      type: 'select',
      options: ['disabled', 'queries-only', 'workspace-content']
    },
    {
      cat: 'editor',
      label: 'Font size',
      path: ['editor', 'fontSize'],
      type: 'number',
      hint: 'Editor font size in pixels'
    },
    {
      cat: 'editor',
      label: 'Chat response font',
      path: ['editor', 'chatFont'],
      type: 'select',
      options: ['sans', 'mono', 'serif'],
      optionLabels: {
        sans: 'Sans (UI)',
        mono: 'Monospace',
        serif: 'Serif'
      },
      hint: 'Font for assistant replies; code blocks stay monospace'
    },
    {
      cat: 'editor',
      label: 'Tab size',
      path: ['editor', 'tabSize'],
      type: 'number',
      hint: 'Spaces per tab'
    },
    {
      cat: 'editor',
      label: 'Theme',
      path: ['editor', 'theme'],
      type: 'select',
      options: ['vs-dark', 'vs', 'hc-black'],
      hint: 'Monaco color theme'
    },
    {
      cat: 'editor',
      label: 'Next edit suggestions',
      path: ['editor', 'nextEdit'],
      type: 'select',
      options: ['off', 'conservative', 'eager'],
      hint: 'Select and replace a JavaScript or TypeScript variable. Tab jumps to a related use, then Tab applies the rename.'
    },
    {
      cat: 'editor',
      label: 'Completion model',
      path: ['editor', 'completionModel'],
      type: 'select',
      options: ['', ...Object.keys(completions)],
      optionLabels: { '': 'Use chat selection', ...completions },
      hint: 'Choose an installed local model for inline suggestions. Switching models can add load time.'
    },
    {
      cat: 'editor',
      label: 'Inline suggestions',
      path: ['editor', 'inlineSuggest'],
      type: 'boolean',
      hint: 'As-you-type ghost completions (⌥\\ still forces one)'
    }
  ]
}

export function SettingRows({
  rows,
  resolved,
  layered,
  apply,
  onChanged,
  onReload
}: {
  rows: SettingField[]
  resolved: AppSettings
  layered: LayeredSettings
  apply: ApplySetting
  onChanged: (resolved: AppSettings) => void
  onReload: () => Promise<void>
}) {
  if (rows.length === 0) return null

  return (
    <div className="settings-rows">
      {rows.map((row) => {
        const value = getAt(resolved, row.path)
        const overridden =
          getAt(layered.workspace, row.path) !== undefined
            ? 'workspace'
            : getAt(layered.user, row.path) !== undefined
              ? 'user'
              : 'default'
        return (
          <div className={`setting-row setting-row--${row.type}`} key={row.path.join('.')}>
            <div className="setting-row-copy">
              <label>{row.label}</label>
              <div className="hint">
                {row.hint} · <span className="badge">{overridden}</span>
              </div>
            </div>
            <div className="setting-row-control">
              {row.type === 'boolean' && (
                <input
                  type="checkbox"
                  checked={Boolean(value)}
                  onChange={(e) => void apply(row.path, e.target.checked)}
                />
              )}
              {row.type === 'string' && (
                <input
                  value={String(value ?? '')}
                  onChange={(e) => void apply(row.path, e.target.value)}
                />
              )}
              {row.type === 'number' && (
                <input
                  type="number"
                  value={Number(value)}
                  step={row.path.includes('temperature') ? 0.1 : 1}
                  onChange={(e) => void apply(row.path, Number(e.target.value))}
                />
              )}
              {row.type === 'textarea' && (
                <textarea
                  rows={4}
                  value={String(value ?? '')}
                  onChange={(e) => void apply(row.path, e.target.value)}
                />
              )}
              {row.type === 'select' && (
                <select
                  value={String(value)}
                  onChange={(e) => void apply(row.path, e.target.value)}
                >
                  {row.options?.map((o) => (
                    <option key={o} value={o}>
                      {row.optionLabels?.[o] ?? o}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <button
              className="btn-ghost"
              disabled={overridden === 'default'}
              onClick={() =>
                void window.ide
                  .resetSettingKey(overridden === 'workspace' ? 'workspace' : 'user', row.path)
                  .then(async (next) => {
                    onChanged(next)
                    await onReload()
                  })
              }
            >
              Reset
            </button>
          </div>
        )
      })}
    </div>
  )
}
