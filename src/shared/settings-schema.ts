import { MAX_CONTEXT_TOKENS } from './model-context'
import { ContextMemorySettingsSchema } from './context-memory'
import type { TaskContract } from './task-contract'
import { z } from 'zod'
import { ImageGenerationSettingsSchema } from './image-generation-schema'
import type { GeneratedImageAsset } from './image-generation'

export const AgentToolsCeilingSchema = z.enum(['none', 'read', 'edit', 'full'])
export type AgentToolsCeiling = z.infer<typeof AgentToolsCeilingSchema>

export const ChatIntentSchema = z.enum([
  'answer',
  'capability',
  'explore',
  'plan',
  'edit',
  'review',
  'verify',
  'run'
])
export type ChatIntent = z.infer<typeof ChatIntentSchema>

export const AgentDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  /** Empty = models.defaultModel. */
  model: z.string(),
  temperature: z.number().min(0).max(2).nullable(),
  enabled: z.boolean(),
  builtin: z.boolean(),
  systemPrompt: z.string(),
  keywords: z.array(z.string()),
  /** Max tool access this agent may use (policy ceiling). */
  tools: AgentToolsCeilingSchema.default('edit'),
  /** When true and chat model is Lite, allow escalate tools role to Full. */
  /**
   * primary = models.defaultModel (multi-step and editing work);
   * fast = models.fast (short and helper work). Absent = the built-in role table.
   * An explicit `model` pin overrides the class.
   */
  modelClass: z.enum(['primary', 'fast']).optional()
})

export const ProjectAgentsSchema = z.object({
  version: z.number().int().positive(),
  orchestrator: AgentDefinitionSchema,
  subagents: z.array(AgentDefinitionSchema)
})

export const ReasoningLevelSchema = z.enum(['default', 'off', 'low', 'medium', 'high'])
export type ReasoningLevel = z.infer<typeof ReasoningLevelSchema>

export const ModelConnectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(['builtin', 'openai-compatible']),
  /** UI preset hint: ollama | lmstudio | openai | openrouter | groq | together | deepseek | custom */
  provider: z.string(),
  /** Explicit provider capability; text templates receive serialized tool envelopes. */
  toolProtocol: z.enum(['native-tools', 'text-tools']).optional(),
  enabled: z.boolean(),
  baseUrl: z.string(),
  /** Key name in local secrets.json, never raw secret in settings JSON */
  apiKeyRef: z.string(),
  models: z.array(z.string()),
  /** User-declared limits scoped to this endpoint and exact model ID. */
  modelLimits: z
    .record(
      z.string(),
      z.object({
        contextWindow: z.number().int().min(512).max(MAX_CONTEXT_TOKENS),
        maxOutputTokens: z.number().int().min(128).max(MAX_CONTEXT_TOKENS).optional()
      })
    )
    .optional(),
  /**
   * Base URL the user approved for recall. It covers that exact URL only, so editing
   * the address ends the approval. Only the user profile may set it.
   */
  recallApprovedUrl: z.string().optional(),
  /** Ollama: hold the model in memory until the server stops or unloads it. */
  keepModelLoaded: z.boolean().optional(),
  /**
   * Ollama: how Eris sizes the context window it requests (#677).
   * fit (default) = shrink the requested window until the model stays in VRAM;
   * max = grow to the largest window the VRAM holds, up to the model's own limit,
   * unless a window is set for that model; off = send the requested window unchanged.
   */
  contextFit: z.enum(['fit', 'max', 'off']).optional(),
  /** Ollama: the server's OLLAMA_KV_CACHE_TYPE, for KV cache estimates. Default f16. */
  kvCacheType: z.enum(['f16', 'q8_0', 'q4_0']).optional(),
  /** Ollama: Total VRAM across GPUs assigned to this server, in GiB. Overrides loopback device estimates. */
  vramGiB: z.number().min(1).max(4096).optional(),
  /** Model reasoning (#573): how much to ask for, and whether to show it under Thinking. */
  reasoning: z
    .object({
      /** `default` sends nothing and leaves the model and server to decide. */
      level: ReasoningLevelSchema.default('default'),
      /** false: reasoning is discarded, never shown or saved. */
      show: z.boolean().default(true)
    })
    .optional()
})

export const McpServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'sse', 'http']),
  /** stdio: command to launch (e.g. npx, uvx, node) */
  command: z.string(),
  args: z.array(z.string()),
  /** sse/http: server URL */
  url: z.string(),
  /** Extra env vars (values may be secret refs later) */
  env: z.record(z.string(), z.string()),
  notes: z.string()
})

export const LanguageServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean(),
  /** LSP languageId sent in didOpen (python, go, rust, …) */
  languageId: z.string().min(1),
  /** File extensions without the dot */
  extensions: z.array(z.string()),
  command: z.string(),
  args: z.array(z.string())
})

export const SettingsSchema = z.object({
  images: ImageGenerationSettingsSchema.prefault({}),
  models: z.object({
    defaultModel: z.string(),
    fallbacks: z.array(z.string().trim().min(1)).default([]),
    selectionPreference: z.enum(['best', 'local', 'cheapest']).default('best'),
    /**
     * Model for fast-class roles (Explainer, Fast) and helper work. "auto" = Auto-fast:
     * the cheapest eligible model at tier standard or below under the turn's policy.
     * models.defaultModel is the primary model.
     */
    fast: z.string().default('auto'),
    priority: z.array(z.string()).default([]),
    capabilityProfiles: z
      .record(
        z.string(),
        z.object({
          enabled: z.boolean().optional(),
          tier: z.enum(['small', 'standard', 'strong', 'frontier']),
          toolCalling: z.enum(['native', 'text', 'none']),
          contextWindowMode: z.enum(['configured', 'model-maximum']).optional(),
          contextWindow: z.number().int().min(512).max(MAX_CONTEXT_TOKENS),
          reasoning: z.boolean().default(false),
          vision: z.boolean().default(false),
          costClass: z.enum(['free-local', 'low', 'high'])
        })
      )
      .default({}),
    temperature: z.number().min(0).max(2),
    contextWindow: z.number().int().min(512).max(MAX_CONTEXT_TOKENS),
    connections: z.array(ModelConnectionSchema),
    /** Prefer an attached eGPU (or discrete GPU) for local GGUFs. */
    preferEgpu: z.boolean().default(true),
    /** After every smaller window fails, may layers run on the CPU instead of refusing? */
    allowCpuSpill: z.boolean().default(true)
  }),
  agent: z.object({
    contextMemory: ContextMemorySettingsSchema.prefault({}),
    recoveryAcrossProviders: z.boolean().default(false),
    /** Compaction is lossless without one; a summary is an optional extra model call. */
    summarizeEvictedContext: z.boolean().default(false),
    helperCalls: z.enum(['fast', 'primary', 'off']).default('fast'),
    systemPrompt: z.string(),
    includeOpenFiles: z.boolean(),
    retainLocalSequence: z.boolean().default(false),
    retainSecondSequence: z.boolean().default(false),
    maxConcurrentTasks: z.number().int().min(1).max(8).default(3),
    maxHistoryMessages: z.number().int().min(2).max(200),
    /** When true, agent file changes are kept automatically (no review required) */
    autoKeepDiffs: z.boolean(),
    /** ask = prompt before agent shell commands / pushes (safe commands skip); auto = never prompt */
    commandApproval: z.enum(['ask', 'strict', 'auto']),
    verificationByRoot: z.record(z.string(),z.array(z.enum(['node','go','rust','python'])).min(1).max(4)).optional(),
    /** Exact commands the user chose "Always allow" for (workspace scope) */
    allowedCommands: z.array(z.string()),
    /** Constrain local (GGUF) tool-call retries to valid JSON via a grammar. */
    constrainLocalToolCalls: z.boolean().default(true),
    /** Elapsed execution budget shared by all steps, retries and inline specialists. */
    maxRunMinutes: z.number().int().min(1).max(120).default(15),
    /** Stop repeated rejected prose after this much time without evidence. */
    maxNoProgressSeconds: z.number().int().min(30).max(1800).default(180),
    /**
     * Living project memory (.eris/context.md):
     * auto = write after agent runs / ask_user replies;
     * ask = propose in chat and wait for Remember;
     * off = never auto-write.
     */
    projectMemory: z.enum(['auto', 'ask', 'off']).default('auto'),
    routing: z.object({
      enabled: z.boolean(),
      mode: z.enum(['auto', 'manual', 'off']),
      routerModel: z.string(),
      useLlmRouter: z.boolean(),
      fallbackAgentId: z.string().min(1),
      profile: z.preprocess(
        (value) => (value === 'max' ? 'auto' : value),
        z.enum(['auto', 'local']).default('auto')
      ),
      /**
       * Set only from the workspace layer (`.eris/settings.json` with
       * `models.defaultModel: "auto-local"` or `agent.routing.profile: "local"`).
       * A ceiling: no model off this computer runs for the workspace, Fixed included.
       */
      workspaceLocalOnly: z.boolean().default(false),
      /** Composer picker. "auto" assigns a roster role from the message. */
      pinnedAgentId: z.string().min(1).default('auto')
    })
  }),
  intelligence: z.object({
    /** auto = embeddingModel on a connection when set, else local hashed vectors */
    cpuSemanticSearch: z.boolean().default(false),
    cacheCodeVectors: z.boolean().default(false),
    embeddingProvider: z.enum(['auto', 'local', 'connection']),
    /** Model name served by a connection, e.g. nomic-embed-text on Ollama */
    embeddingModel: z.string(),
    remoteEmbeddingPolicy: z
      .enum(['disabled', 'queries-only', 'workspace-content'])
      .default('disabled'),
    /** Extra language servers; TypeScript/JavaScript is built in */
    languageServers: z.array(LanguageServerSchema),
    /** Executable DAP adapters are accepted only from the user settings layer. */
    debugAdapters: z
      .array(
        z.object({
          id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
          command: z.string().min(1).max(4096),
          args: z.array(z.string().max(4096)).max(64),
          enabled: z.boolean()
        })
      )
      .max(16)
      .optional()
  }),
  evals: z.object({
    /** Prefer the model with the best eval success rate for a turn's intent */
    useScoresForRouting: z.boolean(),
    /** Runs per model × intent before scores influence routing */
    minRuns: z.number().int().min(1).max(50),
    /** Let eval agents run commands that would normally need approval */
    allowUnsafeCommands: z.boolean()
  }),
  backgroundAgents: z.object({
    maxParallel: z.number().int().min(1).max(6),
    /** Symlink the workspace node_modules into each worktree */
    linkNodeModules: z.boolean()
  }),
  mcp: z.object({
    servers: z.array(McpServerSchema)
  }),
  github: z.object({
    /** github.com or GitHub Enterprise host */
    host: z.string(),
    /** Local secrets.json key for personal access token */
    tokenRef: z.string(),
    preferredProtocol: z.enum(['https', 'ssh']),
    /** Workspace: owner/repo (e.g. acme/app) */
    repository: z.string(),
    remoteName: z.string(),
    defaultBranch: z.string(),
    /** When true, project is linked to the repository above */
    linked: z.boolean()
  }),
  /** EricServic.es Control Hub account link + profile settings sync */
  ericServices: z.object({
    /** Origin for the site API, e.g. https://www.ericservic.es */
    apiBase: z.string(),
    /** Local secrets.json key for Eris API bearer token (eseris_…) */
    tokenRef: z.string(),
    linked: z.boolean(),
    username: z.string(),
    email: z.string(),
    /** ISO timestamp from last successful pull/push */
    lastSyncedAt: z.string(),
    /** When true, pull remote settings on login / Sync Now */
    syncEnabled: z.boolean(),
    excludedProjects: z.array(z.string()).optional(),
    excludedChats: z.array(z.string()).optional(),
    /**
     * Plan from www.ericservic.es (admin pulldown Free/Pro on the account).
     * Synced from profile.erisPlan on login /me.
     */
    plan: z.enum(['free', 'pro']),
    /** Optional Free-tier overrides from profile.erisLimits (null fields = use defaults). */
    planLimits: z
      .object({
        dailyRequests: z.number().int().nonnegative().nullable().optional(),
        dailyTokens: z.number().int().nonnegative().nullable().optional(),
        cloudJobsPerDay: z.number().int().nonnegative().nullable().optional()
      })
      .optional()
  }),
  editor: z.object({
    fontSize: z.number().int().min(10).max(32),
    tabSize: z.number().int().min(1).max(8),
    theme: z.enum(['vs-dark', 'vs', 'hc-black']),
    /** Debounced as-you-type ghost completions (⌥\\ still forces one). */
    inlineSuggest: z.boolean(),
    nextEdit: z.enum(['off', 'conservative', 'eager']).optional(),
    /** Empty follows chat selection. A separate completion target must stay on this device. */
    completionModel: z
      .union([z.literal(''), z.string().startsWith('local:').min(7).max(512)])
      .optional(),
    /** Font family for assistant chat replies (code fences stay monospace). */
    chatFont: z.enum(['sans', 'mono', 'serif']).default('mono')
  }),
  general: z.object({
    restoreLastWorkspace: z.boolean(),
    /** GitHub Releases auto-update (electron-updater) */
    updates: z.object({
      /** Periodically check GitHub for a newer release */
      autoCheck: z.boolean(),
      /** Download in the background when an update is found */
      autoDownload: z.boolean(),
      /** stable = tagged releases only; beta = also offer GitHub prereleases */
      channel: z.enum(['stable', 'beta']).default('stable')
    }),
    logging: z.object({
      enabled: z.boolean(),
      /** Empty = app default logs folder under Application Support */
      directory: z.string(),
      level: z.enum(['debug', 'info', 'warn', 'error'])
    }),
    /** Opt-in: record anonymous agent-run outcomes locally to improve routing. */
    telemetry: z
      .object({
        agentOutcomes: z.boolean().default(false)
      })
      .default({ agentOutcomes: false })
  })
})

export type AppSettings = z.infer<typeof SettingsSchema>
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>
export type ProjectAgentsConfig = z.infer<typeof ProjectAgentsSchema>
export type ModelConnection = z.infer<typeof ModelConnectionSchema>
export type McpServerConfig = z.infer<typeof McpServerSchema>
export type LanguageServerConfig = z.infer<typeof LanguageServerSchema>
export type SubagentConfig = AgentDefinition

export type SettingsScope = 'user' | 'workspace'

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K]
}

export type SettingsPatch = DeepPartial<AppSettings>

export interface WorkspaceMeta {
  openFiles: string[]
  activeFile: string | null
  activeChatId: string | null
  lastModel: string | null
}

export interface WorkspaceRecord {
  /** Portable profile metadata; local folder paths are never uploaded. */
  repositoryUrl?: string
  cloudRestored?: boolean
  id: string
  name: string
  path: string
  createdAt: number
  lastOpenedAt: number
}

export interface ChatDelegation {
  id: string
  agentId: string
  agentName: string
  goal: string
  status: 'running' | 'done' | 'failed'
  tools: Array<{ name: string; path?: string; status: string }>
  result: string
  /** Model the child ran on (inherited from the parent turn or the role's pin). */
  model?: string
}

export interface ChatMessage {
  /** Resolved scope recorded by main for a user declaration, never inferred from its prose. */
  contextProjectRoot?: string | null
  /** Recall-only chunk position in Unicode code points; canonical rendering remains intact. */
  contextContentOffset?: number
  contextContentLength?: number
  /** Canonical nonreused source sequence, assigned only by the chat database. */
  contextSequence?: number
  assets?: GeneratedImageAsset[]
  id: string
  role: 'system' | 'user' | 'assistant'
  content: string
  /** Collapsible model/tool trace shown under Thinking */
  thinking?: string
  /**
   * The model's own reasoning (#573), shown under Thinking. Display-only: never sent
   * back to a model, recalled, or used as evidence.
   */
  reasoning?: string
  createdAt: number
  agentId?: string
  agentName?: string
  model?: string
  contextResult?: {
    completion?: import('./task-contract').TaskCompletionEvidence
    childOutcome?: import('./child-outcome').ChildOutcome
    workingState?: import('./thread-working-state').ThreadWorkingState
    taskId: string
    terminal: string
    projectRoot: string | null
    changedFiles: string[]
    dependencies?: import('./context-evidence').ContextEvidence
  }
  /** Specialists Composer handed this turn to. */
  delegations?: ChatDelegation[]
}

export interface ChatThread {
  /** Durable source incarnation; replaced conversations must not inherit old RAM. */
  contextEpoch?: string
  id: string
  title: string
  model: string
  messages: ChatMessage[]
  /** Position of the first loaded message; omitted means a complete transcript. */
  messageOffset?: number
  messageCount?: number
  contextRevision?: number
  contextSequence?: number
  updatedAt: number
  createdAt: number
}

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  children?: FileEntry[]
}

export interface ModelInfo {
  locality?: import('./model-destination').ModelLocality
  provider?: string
  name: string
  size?: number
  modifiedAt?: string
  source?: 'builtin' | 'local' | 'connection'
  connectionId?: string
  ready?: boolean
}

export interface GpuDeviceInfo {
  name: string
  kind: 'integrated' | 'discrete' | 'external'
  bus?: string
  /** Total VRAM (or unified memory on Apple Silicon). */
  vramBytes?: number
  /** Unused VRAM right now, when the driver reports it. */
  vramFreeBytes?: number
  /** Included in the multi-GPU layer split. */
  shared?: boolean
  index: number
}

/** Selection tier for local GGUF inference. */
export type GpuAccelTier = 'egpu' | 'gpu' | 'cpu'

/** eGPU / discrete GPU detection for Local model acceleration. */
export interface GpuAccelStatus {
  devices: GpuDeviceInfo[]
  egpu: GpuDeviceInfo | null
  /** Best device: eGPU → discrete (most VRAM) → integrated. */
  preferredGpu: GpuDeviceInfo | null
  preferEgpu: boolean
  egpuDetected: boolean
  /** eGPU present and a GPU backend can use it for Local models. */
  egpuUsable: boolean
  /** Any GPU (eGPU / discrete / integrated) can accelerate with current preference. */
  accelUsable: boolean
  /**
   * Effective target when prefer-best-GPU is on:
   * egpu → discrete/integrated GPU → CPU.
   */
  accelTier: GpuAccelTier
  backend: 'metal' | 'cuda' | 'vulkan' | false | null
  backendDeviceName: string | null
  message: string
  /** Sum of free VRAM on GPUs in the share set. Absent when the driver did not report free memory. */
  vramShareFreeBytes?: number
  /** Sum of total VRAM on GPUs in the share set. */
  vramShareTotalBytes?: number
  /**
   * Memory local models may use: shared free VRAM when several 6GB+ GPUs
   * are pooled, otherwise the best GPU's free memory (or its total minus a reserve).
   */
  vramBudgetBytes?: number
  /** The model resident now, as the runtime reports it. */
  loadedModel?: {
    contextSize: number
    gpuLayers?: number
    totalLayers?: number
    kvBytes?: number
    device?: string
  }
}

export type ConnectionModelPlacement = {
  model: string
  requestedWindow: number
  loadedWindow?: number
  sizeBytes: number
  vramBytes: number
  /** The window Eris now sends instead of the requested one (#677). */
  fittedWindow?: number
  fitReason?: 'spill' | 'out-of-memory' | 'vram-plan'
  /** An observed load still spills at the minimum supported context. */
  minimumWindowSpills?: boolean
}

export interface ModelsStatus {
  ok: boolean
  error?: string
  builtin: BuiltinModelStatus[]
  /** User-downloaded GGUFs that run inside Eris (no Ollama). */
  local?: LocalModelStatus[]
  models: ModelInfo[]
  connections: Array<
    ModelConnection & {
      reachable?: boolean
      error?: string
      /** Where the server last placed each model; Ollama only. */
      placements?: ConnectionModelPlacement[]
    }
  >
  /** Local GGUF GPU / eGPU acceleration probe. */
  gpu?: GpuAccelStatus
}

export interface RouteResult {
  agentId: string
  agentName: string
  model: string
  reason: string
  method: 'manual' | 'heuristic' | 'llm' | 'default'
}

/** Central routing decision for one chat turn (main-process authority). */
export interface TurnPlan {
  task?: TaskContract
  intent: ChatIntent
  agentId: string
  agentName: string
  mode: 'ask' | 'agent'
  models: {
    chat: string
    tools: string
    router?: string
    /** Actual model used for the bounded route hint; execution may use a different worker. */
    coordinator?: string
    /** Resolved primary-class model for this turn; children and helpers reuse it. */
    primary?: string
    /** Resolved fast-class model for this turn; equals primary when only one model fits. */
    fast?: string
    /** Which class this turn's role ran on. */
    modelClass?: 'primary' | 'fast'
  }
  modelExecution?: {
    policy: 'fixed' | 'auto-local' | 'auto-any'
    selection: string
    basis: string
    candidates: Array<{
      model: string
      eligible: boolean
      reason: string
      rank: number
      locality: string
      capabilities?: string
    }>
  }
  /** Effective tool ceiling after intersecting agent policy + intent + mode. */
  toolPolicy: AgentToolsCeiling
  requiresTools: boolean
  reason: string
  method:
    | 'manual'
    | 'heuristic'
    | 'llm'
    | 'default'
    | 'override'
    | 'learned'
    | 'eval'
    | 'telemetry'
    | 'handoff'
  /** Intent the classifier picked before any override / learned correction */
  classifiedIntent?: ChatIntent
  /** Set when the selected chat model cannot run (e.g. builtin not downloaded). */
  error?: string
  /** Routing profile that produced this plan (auto / local / max). */
  routingProfile?: 'auto' | 'local'
  /** Small, explicit work plan and completion condition shown to the user and worker. */
  executionPlan?: {
    steps: string[]
    doneWhen: string
    /** Operation each step requires, aligned with steps; checked against the turn's capabilities. */
    needs?: Array<'none' | 'read' | 'edit' | 'run'>
  }
  /** Stable IDs of the classifier rule and each later override that shaped this route. */
  routeTrace?: { heuristicRule: string; overrides: string[] }
}

export interface ChatTurnContext {
  /** Main-process task intake only. */
  resolvedIntent?: ChatIntent
  skipModelRouter?: boolean
  preserveModelSelection?: boolean
  text: string
  fileNames?: string[]
  manualAgentId?: string | null
  selectedModel: string
  mode: 'ask' | 'agent'
  respectProfile?: boolean
  /** User override from "Needed tools" / "Just a question" */
  forceRoute?: 'tools' | 'answer'
  /** Agent that spoke last in this thread, so a follow-up can stay with them. */
  previousAgentId?: string | null
  /**
   * A delegated child's parent models. The child runs on the one its role class names
   * instead of running Auto again; a role pin must satisfy the parent's policy.
   */
  inheritedModels?: { primary: string; fast: string }
  /** Recent turns provided to resolve references such as “that” or “the second option”. */
  previousMessages?: Array<{ role: 'user' | 'assistant'; content: string; agentId?: string }>
}

/** Structured chat turn; the main process assembles the final prompt from this. */
export interface ChatPromptInput {
  action?: 'answer' | 'inspect' | 'edit' | 'run'
  text: string
  displayContent?: string
  mode: 'ask' | 'agent'
  agentId: string
  agentName?: string
  skillIds: string[]
  /** Active editor tab (may hold unsaved content) */
  openFile?: { path: string; language?: string; content: string } | null
  /** content set when the file is open in a tab; otherwise main reads from disk */
  attachments: Array<{ path: string; name: string; language?: string; content?: string }>
  history: Array<{
    /** Canonical source identity, assigned by main for persisted chat turns. */
    id?: string
    role: 'user' | 'assistant' | 'system'
    content: string
    agentId?: string
    agentName?: string
  }>
  /** Thread these messages belong to, for conversation continuation metadata. */
  threadId?: string | null
}

export interface ResolvedAgent extends AgentDefinition {
  resolvedModel: string
  role: 'orchestrator' | 'specialist'
  source: 'builtin' | 'project'
}

export interface BuiltinModelManifestEntry {
  id: string
  ref: string
  name: string
  displayName: string
  description: string
  family: string
  quant: string
  parameters: string
  contextWindow: number
  filename: string
  downloadUrl: string
  approxBytes: number
  sha256: string | null
  role: string
  /** lite = small/fast; full = larger quality model */
  tier?: 'lite' | 'full'
}

export interface BuiltinModelStatus {
  id: string
  ref: string
  name: string
  displayName: string
  description: string
  family: string
  parameters: string
  quant: string
  filename: string
  downloadUrl: string
  approxBytes: number
  installed: boolean
  ready: boolean
  localPath: string | null
  downloadedBytes: number
  progress: number
  tier?: 'lite' | 'full'
  /** True while a download is in progress (survives Settings close). */
  downloading?: boolean
  /** Post-transfer work (checksum / install) after bytes finish. */
  downloadPhase?: 'downloading' | 'verifying' | 'finalizing' | null
  /** Last download error for this model, if any. */
  downloadError?: string | null
}

/** Curated GGUF that downloads/runs inside Eris (Settings → Text Models). */
export interface ModelRoutingCapabilities {
  /** Declared compatibility, not measured quality. Omitted means unknown. */
  intents?: ChatIntent[]
  tools?: boolean
}

export interface LocalModelManifestEntry {
  routingCapabilities?: ModelRoutingCapabilities
  id: string
  ref: string
  name: string
  displayName: string
  description: string
  family: string
  quant: string
  parameters: string
  contextWindow: number
  filename: string
  downloadUrl: string
  approxBytes: number
  sha256: string | null
  sizeLabel: string
}

export interface LocalModelStatus {
  routingCapabilities?: ModelRoutingCapabilities
  contextWindow?: number
  id: string
  ref: string
  name: string
  displayName: string
  description: string
  family: string
  parameters: string
  quant: string
  filename: string
  downloadUrl: string
  approxBytes: number
  sizeLabel: string
  installed: boolean
  ready: boolean
  localPath: string | null
  downloadedBytes: number
  progress: number
  downloading?: boolean
  /** Post-transfer work (checksum / install) after bytes finish. */
  downloadPhase?: 'downloading' | 'verifying' | 'finalizing' | null
  downloadError?: string | null
}

/** Hugging Face Hub GGUF search hit (Settings → Text Models). */
export interface HfGgufSearchHit {
  repoId: string
  url: string
  downloads: number
  likes: number
  name: string
}

export type SkillScope = 'user' | 'workspace'

export interface SkillRecord {
  id: string
  name: string
  description: string
  body: string
  content: string
  scope: SkillScope
  path: string
  updatedAt: number
}

export interface SkillInput {
  id?: string
  name: string
  description: string
  body: string
  scope: SkillScope
}
