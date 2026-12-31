import type { LocalModelServiceId, ModelSetupOptions } from './model-setup'
import type { LanguageCapabilities } from './ide-capabilities'
import type { LanguageEditInput, LanguageEditPreview } from './language-edit'
import type { LocalImageStatus, LocalImageProgress } from './image-generation'
import type {
  GeneratedImageAsset,
  ImageGenerationRequest,
  ImageGenerationResult,
  ImageGenerationProgress
} from './image-generation'
import type {
  AppSettings,
  ChatDelegation,
  ChatThread,
  ChatMessage,
  FileEntry,
  GpuAccelStatus,
  HfGgufSearchHit,
  LocalModelStatus,
  ModelsStatus,
  ProjectAgentsConfig,
  ResolvedAgent,
  RouteResult,
  TurnPlan,
  ChatIntent,
  ChatPromptInput,
  SettingsPatch,
  SettingsScope,
  SkillInput,
  SkillRecord,
  SkillScope,
  WorkspaceMeta,
  WorkspaceRecord
} from './settings-schema'
import type {
  CorpusDebugProgressEvent,
  CorpusDebugRunRequest,
  CorpusDebugRunSummary,
  EvalProgressEvent,
  EvalResult,
  EvalScoreboard,
  EvalTaskInfo,
  RejectedEvalTask
} from './evals'
import type {
  DebugExportPreview,
  DebugExportRequest,
  DebugReplayRequest,
  DebugRunDetail,
  DebugRunProgressEvent,
  DebugRunRequest,
  DebugRunSummary,
  DebugScenarioInfo
} from './debug-runs'
import type {
  BackgroundJob,
  BackgroundJobEvent,
  EnqueueBackgroundJobRequest
} from './background-agents'
import type { AgentOutcomeSummary } from './agent-telemetry'
import type { OllamaLibraryEntry, OllamaPullProgress } from './ollama-types'
import type { ChatJobSnapshot } from './chat-jobs'

export interface AppState {
  workspaces: WorkspaceRecord[]
  lastWorkspaceId: string | null
  /** ISO or epoch ms when the first-run setup wizard was finished/skipped */
  onboardingCompletedAt?: number | null
}

export interface WorkspaceTrustStatus {
  grants?: string[]
  workspacePath: string | null
  trusted: boolean
  /** Human-readable risky settings this folder's .eris/settings.json asks for */
  risky: string[]
}

export interface AgentSessionStepSummary {
  step: number
  opThrough: number
  summary: string
  ts: string
  filesTouched: string[]
}

export interface AppVersionInfo {
  version: string
  name: string
  packaged: boolean
}

export interface LayeredSettings {
  defaults: AppSettings
  user: SettingsPatch
  workspace: SettingsPatch
  resolved: AppSettings
}

export type UsageLimitMeter = {
  used: number
  limit: number | null
  remaining: number | null
  ratio: number
  exhausted: boolean
}

export type UsageEntitlement = {
  plan: 'free' | 'pro'
  planLabel: string
  authenticated: boolean
  limits: {
    dailyRequests: number | null
    dailyTokens: number | null
    cloudJobsPerDay: number | null
  }
  requests: UsageLimitMeter
  tokens: UsageLimitMeter
  cloudJobs: UsageLimitMeter
  overLimit: boolean
  blockedReason: string | null
  upgradeUrl: string
  accountUrl: string
  /** True when the rolling window includes a pull from www.ericservic.es profile usage. */
  profileSynced?: boolean
  window?: { from: string; to: string; days: number }
}

export type UsageDayTotals = {
  requests: number
  inputTokens: number
  outputTokens: number
  cloudJobs: number
}

export type UsageSyncMeta = {
  state: 'idle' | 'syncing' | 'ok' | 'offline' | 'error'
  lastSyncedAt: string | null
  lastError: string | null
  authenticated: boolean
}

export type UsageDestination = 'cloud' | 'local' | 'external'

export type UsageSnapshot = {
  today: {
    date: string
    models: Record<
      string,
      {
        model: string
        destination?: UsageDestination
        kind: 'builtin' | 'openai-compatible' | 'other'
        provider: string
        requests: number
        inputTokens: number
        outputTokens: number
      }
    >
    totalRequests: number
    totalInputTokens: number
    totalOutputTokens: number
    cloudJobs?: number
  }
  /** Rolling 30-day totals used for plan limits (max of device and profile per day). */
  window?: UsageDayTotals & { from: string; to: string; days: number }
  /** Account vs device breakdown when signed in */
  profile?: {
    sync: UsageSyncMeta
    deviceToday: UsageDayTotals
    accountToday: UsageDayTotals | null
    effectiveToday: UsageDayTotals
    deviceWindow?: UsageDayTotals
    accountWindow?: UsageDayTotals | null
    effectiveWindow?: UsageDayTotals
  }
  days: Array<{
    date: string
    totalRequests: number
    totalInputTokens: number
    totalOutputTokens: number
    cloudJobs?: number
    models?: Record<
      string,
      {
        model: string
        destination?: UsageDestination
        kind: 'builtin' | 'openai-compatible' | 'other'
        provider: string
        requests: number
        inputTokens: number
        outputTokens: number
      }
    >
  }>
  byKind: Array<{
    kind: 'builtin' | 'openai-compatible' | 'other'
    label: string
    requests: number
    inputTokens: number
    outputTokens: number
    totalTokens: number
  }>
  byModel: Array<{
    model: string
    kind: 'builtin' | 'openai-compatible' | 'other'
    provider: string
    requests: number
    inputTokens: number
    outputTokens: number
    totalTokens: number
    share: number
  }>
  entitlement?: UsageEntitlement
}

export interface IdeApi {
  offlinePolicy(enabled?: boolean): Promise<{ active: boolean; enabled: boolean }>
  githubDashboard(): Promise<{ sha: string; rows: import('./workbench').GithubRow[] }>
  stopTests(): Promise<void>
  discoverTests(): Promise<import('./workbench').TestGroup[]>
  runTests(
    targets: Array<{ file: string; line?: number }>
  ): Promise<import('./workbench').SuiteReport>
  outsideChatMessage: (thread: string, message: string, ordinal: number) => Promise<string>
  searchSavedChats(
    query: import('./workbench').ChatQuery
  ): Promise<{ hits: import('./workbench').ChatHit[]; skipped: string[] }>
  previewReplacement(
    find: string,
    replacement: string,
    include: string,
    exclude: string
  ): Promise<import('./review-regions').ReviewPlan>
  previewJobFiles(id: string): Promise<import('./review-regions').ReviewPlan>
  applyReviewedFiles(
    token: string,
    selected: import('./review-regions').ReviewSelection[]
  ): Promise<string>
  localImageStatus: () => Promise<LocalImageStatus>
  setupLocalImageRuntime: (options?: {
    backend: 'auto' | 'cpu' | 'cuda'
    reuseVersions?: boolean
  }) => Promise<{ ok: boolean; status?: LocalImageStatus; error?: string }>
  downloadLocalImageModel: (
    repoId: string
  ) => Promise<{ ok: boolean; status?: LocalImageStatus; error?: string }>
  deleteLocalImageModel: (
    id: string
  ) => Promise<{ ok: boolean; status?: LocalImageStatus; error?: string }>
  cancelLocalImageOperation: () => Promise<boolean>
  onLocalImageProgress: (cb: (progress: LocalImageProgress) => void) => () => void
  generateImage: (request: ImageGenerationRequest) => Promise<ImageGenerationResult>
  cancelImageGeneration: (requestId: string) => Promise<boolean>
  saveImageToWorkspace: (id: string, path: string) => Promise<{ ok: boolean; error?: string }>
  onImageProgress: (cb: (progress: ImageGenerationProgress) => void) => () => void
  onChatAsset: (cb: (data: { requestId: string; asset: GeneratedImageAsset }) => void) => () => void
  storageInspect: (root: string | null) => Promise<import('./storage').StorageInventory>
  storageCleanup: (root: string | null) => Promise<import('./storage').StorageCleanup>
  storagePolicy: (
    root: string | null,
    enabled?: boolean
  ) => Promise<{ version: 1; enabled: boolean }>
  storageBackup: (root: string | null) => Promise<string | null>
  storageRestore: (root: string | null) => Promise<{ restored: number; conflicts: string[] } | null>
  getAppState: () => Promise<AppState>
  getAppVersion: () => Promise<AppVersionInfo>
  openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>
  completeOnboarding: () => Promise<AppState>
  resetOnboarding: () => Promise<AppState>
  listWorkspaces: () => Promise<WorkspaceRecord[]>
  createWorkspace: (name: string) => Promise<WorkspaceRecord | null>
  linkWorkspace: (name?: string) => Promise<WorkspaceRecord | null>
  openWorkspace: () => Promise<string | null>
  openWorkspacePath: (path: string) => Promise<string | null>
  openWorkspaceById: (id: string) => Promise<WorkspaceRecord | null>
  renameWorkspace: (id: string, name: string) => Promise<WorkspaceRecord | null>
  removeWorkspace: (id: string) => Promise<AppState>
  getCurrentWorkspace: () => Promise<string | null>
  setCurrentWorkspace: (path: string | null) => Promise<string | null>
  getWorkspaceMeta: (path: string) => Promise<WorkspaceMeta>
  setWorkspaceMeta: (path: string, meta: WorkspaceMeta) => Promise<WorkspaceMeta>
  getLayeredSettings: () => Promise<LayeredSettings>
  getResolvedSettings: () => Promise<AppSettings>
  setSettings: (scope: SettingsScope, patch: SettingsPatch) => Promise<AppSettings>
  resetSettingKey: (scope: SettingsScope, pathKeys: string[]) => Promise<AppSettings>
  getCredentialStatus: () => Promise<{
    policy: 'local' | 'vault'
    legacyPending: boolean
    plaintextRemaining: boolean
  }>
  setCredentialPolicy: (
    policy: 'local' | 'vault'
  ) => Promise<{ policy: 'local' | 'vault'; legacyPending: boolean; plaintextRemaining: boolean }>
  setSecret: (key: string, value: string) => Promise<boolean>
  hasSecret: (key: string) => Promise<boolean>
  listTree: (root: string, maxDepth?: number) => Promise<FileEntry[]>
  previewFileBytes: (path: string) => Promise<void>
  readFile: (
    path: string
  ) => Promise<{ path: string; content: string; name: string; language: string }>
  recoverDraft: (path: string) => Promise<{ content: string; baseline: string } | null>
  editorDecision: (
    kind: 'close' | 'changed' | 'deleted',
    path: string,
    content: string,
    baseline: string,
    original?: string
  ) => Promise<number>
  writeFile: (
    path: string,
    content: string,
    expected: string | null
  ) => Promise<true | { conflict: string | null }>
  pickFiles: () => Promise<string[]>
  /** Light by default (no connection probes). Pass `{ probe: true }` from Settings → Providers. */
  inferenceAdmission: () => Promise<import('./inference').InferenceSnapshot>
  modelSetupOptions: () => Promise<ModelSetupOptions>
  connectDetectedModelService: (id: LocalModelServiceId) => Promise<void>
  modelsStatus: (opts?: {
    probe?: boolean
    probeCloud?: boolean
    includeGpu?: boolean
    /** Connection id whose fitted Ollama windows to forget (#677). */
    resetContextFit?: string
  }) => Promise<ModelsStatus>
  /** Background-load a selected or default ready GGUF into the llama worker. */
  warmLocalModel: (modelRef?: string) => Promise<{ ok: boolean; model?: string; error?: string }>
  legacyModelFiles: () => Promise<Array<{ name: string; bytes: number }>>
  importLegacyModel: (name: string) => Promise<void>
  trashLegacyModel: (name: string) => Promise<Array<{ name: string; bytes: number }>>
  /** Local GGUFs that run inside Eris (no Ollama). */
  localModelStatus: () => Promise<LocalModelStatus[]>
  downloadLocalModel: (id: string) => Promise<LocalModelStatus>
  deleteLocalModel: (id: string) => Promise<LocalModelStatus | null>
  cancelLocalDownload: () => Promise<boolean>
  onLocalDownloadProgress: (cb: (status: LocalModelStatus) => void) => () => void
  /** Hugging Face Hub — browse / search / download GGUFs into Text Models. */
  hfGgufBrowseUrl: () => Promise<string>
  searchHfGgufModels: (query: string) => Promise<HfGgufSearchHit[]>
  downloadLocalModelFromHf: (repoIdOrUrl: string) => Promise<LocalModelStatus>
  gpuAccelStatus: () => Promise<GpuAccelStatus>
  reloadLlamaGpu: () => Promise<GpuAccelStatus>
  /** #10 opt-in telemetry: record the user's Keep/Undo decisions for the last run. */
  recordDiffDecision: (payload: { kept?: number; undone?: number }) => Promise<boolean>
  getAgentTelemetry: () => Promise<AgentOutcomeSummary[]>
  /** Optional external Ollama daemon (advanced). Prefer downloadLocalModel. */
  ollamaLibrary: () => Promise<OllamaLibraryEntry[]>
  ollamaInstalled: () => Promise<{ ok: boolean; models: string[]; error?: string }>
  ollamaPull: (name: string) => Promise<{ ok: boolean; model?: string; error?: string }>
  ollamaDelete: (name: string) => Promise<{ ok: boolean; error?: string }>
  onOllamaPullProgress: (cb: (p: OllamaPullProgress) => void) => () => void
  listAgents: () => Promise<ResolvedAgent[]>
  getProjectAgents: () => Promise<ProjectAgentsConfig>
  saveProjectAgents: (config: ProjectAgentsConfig) => Promise<ProjectAgentsConfig>
  resetProjectAgents: () => Promise<ProjectAgentsConfig>
  routeAgent: (payload: {
    text: string
    fileNames: string[]
    manualAgentId?: string | null
  }) => Promise<RouteResult>
  planChatTurn: (payload: {
    text: string
    fileNames?: string[]
    manualAgentId?: string | null
    selectedModel: string
    mode?: 'ask' | 'agent'
    forceRoute?: 'tools' | 'answer'
    previousAgentId?: string | null
    previousMessages?: Array<{ role: 'user' | 'assistant'; content: string; agentId?: string }>
  }) => Promise<TurnPlan>
  recordRoutingFeedback: (payload: {
    text: string
    from: ChatIntent
    to: 'tools' | 'answer'
    agentId: string
  }) => Promise<boolean>
  listSessionSteps: (sessionId: string) => Promise<AgentSessionStepSummary[]>
  getAgentSession: (sessionId: string) => Promise<{
    id: string
    goal: string
    status: string
    step: number
    checkpointId: string | null
  } | null>
  revokeWorkspaceCommands: (root: string) => Promise<void>
  getWorkspaceTrust: () => Promise<WorkspaceTrustStatus>
  setWorkspaceTrust: (trusted: boolean) => Promise<boolean>
  listChats: () => Promise<ChatThread[]>
  reportRendererHistoryBytes: (bytes: number) => void
  notifyDocumentChange: (path: string, dirty: boolean) => void
  getMemoryUsage: (input: {
    activeThreadId?: string | null
  }) => Promise<import('./memory-usage').MemoryUsageStatus>
  inspectContextMemory: (input: {
    workspacePath?: string | null
    snapshotHandle?: string
    id: string
    query?: string
    model?: string
    controls?: import('./context-memory').MemoryControls
    evict?: boolean
  }) => Promise<import('./context-memory').MemoryInspection>
  listProjectFacts: () => Promise<import('./project-facts').ProjectFact[]>
  promoteProjectFact: (input: {
    threadId: string
    pinId: string
    supersedes?: string
  }) => Promise<import('./project-facts').ProjectFact>
  revokeProjectFact: (id: string) => Promise<boolean>
  /** Deletes saved tool output for the open workspace's chats and chats outside any workspace. */
  clearSavedToolOutput: () => Promise<{ removed: number }>
  getChat: (id: string, page?: { before?: number; limit?: number }) => Promise<ChatThread | null>
  appendChatMessage: (
    id: string,
    message: ChatMessage,
    model?: string,
    workspacePath?: string | null
  ) => Promise<ChatThread>
  createChat: (model: string) => Promise<ChatThread>
  saveChat: (thread: ChatThread) => Promise<ChatThread>
  deleteChat: (id: string) => Promise<boolean>
  loadRules: () => Promise<string>
  listSkills: () => Promise<SkillRecord[]>
  getSkill: (id: string, scope?: SkillScope) => Promise<SkillRecord | null>
  createSkill: (input: SkillInput) => Promise<SkillRecord>
  updateSkill: (
    id: string,
    scope: SkillScope,
    patch: Partial<Pick<SkillInput, 'name' | 'description' | 'body'>>
  ) => Promise<SkillRecord>
  deleteSkill: (id: string, scope: SkillScope) => Promise<boolean>
  loadSkillsPrompt: (ids: string[]) => Promise<string>
  streamChat: (payload: {
    requestId: string
    model: string
    messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
    prompt?: ChatPromptInput
    agentId?: string
    mode?: 'ask' | 'agent'
    workspacePath?: string | null
    forceRoute?: 'tools' | 'answer'
    queueResume?: true
    preserveModelSelection?: boolean
    turnPlan?: TurnPlan
    threadId?: string | null
    planningDurationMs?: number
  }) => Promise<boolean>
  saveQueuedChat: (draft: import('./chat-queue').QueuedChatDraft) => Promise<void>
  listQueuedChat: (
    workspacePath: string | null,
    threadId: string
  ) => Promise<import('./chat-queue').QueuedChatDraft[]>
  removeQueuedChat: (
    workspacePath: string | null,
    threadId: string,
    requestId: string
  ) => Promise<void>
  onChatAccepted: (cb: (data: { requestId: string }) => void) => () => void
  listChatActivity: () => Promise<import('./chat-jobs').ChatActivity[]>
  inspectTaskPreview: (
    id: string,
    paused?: boolean
  ) => Promise<{
    image: string
    url: string
    paused: boolean
    errors: number
    consoleLines: string[]
    network: string[]
  } | null>
  getLatestChatJob: (threadId?: string | null) => Promise<ChatJobSnapshot | null>
  stopChat: (requestId?: string) => Promise<boolean>
  /** Absolute path of a dropped File ('' when it has none) */
  getPathForFile: (file: File) => string
  respondCommandApproval: (
    approvalId: string,
    decision: 'allow' | 'always' | 'deny'
  ) => Promise<boolean>
  onChatApprovalRequest: (
    cb: (data: {
      requestId: string
      approvalId: string
      kind: 'run' | 'push' | 'mcp'
      command: string
      toolName?: string
      root?: string
      policy?: string
      canAlwaysAllow?: boolean
    }) => void
  ) => () => void
  onChatApprovalResolved: (
    cb: (data: {
      requestId: string
      approvalId: string
      decision: 'allow' | 'always' | 'deny'
    }) => void
  ) => () => void
  respondUserQuestion: (questionId: string, reply: string | null) => Promise<boolean>
  onChatQuestionRequest: (
    cb: (data: {
      requestId: string
      questionId: string
      question: string
      choices?: string[]
      timeoutMs: number
    }) => void
  ) => () => void
  onChatQuestionResolved: (
    cb: (data: {
      requestId: string
      questionId: string
      timedOut?: boolean
      dismissed?: boolean
      reply?: string
    }) => void
  ) => () => void
  onChatThinking: (
    cb: (data: { requestId: string; chunk: string; streamSequence?: number }) => void
  ) => () => void
  /** The model's own reasoning, separate from tool progress (#573). */
  onChatReasoning: (
    cb: (data: { requestId: string; chunk: string; streamSequence?: number }) => void
  ) => () => void
  onChatProgress: (
    cb: (data: { requestId: string; step: number; chars: number; elapsedMs: number }) => void
  ) => () => void
  onChatAnswer: (
    cb: (data: {
      requestId: string
      chunk: string
      streamSequence?: number
      replace?: boolean
    }) => void
  ) => () => void
  onChatDone: (
    cb: (data: {
      requestId: string
      revision?: number
      aborted?: boolean
      incomplete?: boolean
      blockedReason?: 'model-not-using-tools' | 'empty-responses'
      reply?: ChatMessage
    }) => void
  ) => () => void
  onChatError: (
    cb: (data: { requestId: string; revision?: number; error: string; reply?: ChatMessage }) => void
  ) => () => void
  onChatDelegation: (
    cb: (data: { requestId: string; delegation: ChatDelegation }) => void
  ) => () => void
  onChatTool: (
    cb: (data: {
      requestId: string
      revision?: number
      tool: {
        id: string
        name: string
        path?: string
        status: 'running' | 'ok' | 'error'
        effect?: 'read' | 'workspace' | 'external' | 'command' | 'orchestration'
        changedResources?: string[]
        durationMs?: number
        failure?: { code: string; retryable: boolean; cause?: string }
        detail: string
      }
    }) => void
  ) => () => void
  onChatDiff: (
    cb: (data: {
      requestId: string
      revision?: number
      replayed?: boolean
      diff: {
        checkpointId: string
        opIndex: number
        path: string
        before: string | null
        after: string
        op: 'write' | 'delete' | 'rename' | 'mkdir' | 'binary'
      }
    }) => void
  ) => () => void
  onChatCheckpoint: (cb: (data: { requestId: string; checkpointId: string }) => void) => () => void
  onChatSession: (
    cb: (data: { requestId: string; sessionId: string; checkpointId: string }) => void
  ) => () => void
  onChatSessionStep: (
    cb: (data: {
      requestId: string
      sessionId: string
      step: number
      summary: string
      opThrough: number
      filesTouched: string[]
    }) => void
  ) => () => void
  onChatTerminal: (cb: (data: { requestId: string; text: string }) => void) => () => void
  onChatWorkspaceChanged: (cb: (data: { requestId: string }) => void) => () => void
  onChatPhase: (
    cb: (
      data: import('./task-timeline').TaskPhaseEvent & { requestId: string; revision?: number }
    ) => void
  ) => () => void
  onChatStatus: (cb: (data: { requestId: string; text: string }) => void) => () => void
  onChatModel: (
    cb: (data: { requestId: string; model: string; agentId?: string; agentName?: string }) => void
  ) => () => void
  onChatRouted: (
    cb: (data: {
      requestId: string
      agentId?: string
      agentName?: string
      model: string
      reason?: string
      intent?: string
      task?: import('./task-contract').TaskContract
      toolsModel?: string
      modelSelection?: string
      modelDetails?: string
    }) => void
  ) => () => void
  checkpointReview: (
    checkpointId: string
  ) => Promise<import('./checkpoint-review').CheckpointReviewItem[]>
  decideCheckpointReview: (
    input: import('./checkpoint-review').CheckpointReviewRequest
  ) => Promise<import('./checkpoint-review').CheckpointReviewItem[]>
  restoreCheckpoint: (checkpointId: string) => Promise<{ restored: number }>
  restoreCheckpointOp: (
    checkpointId: string,
    opIndex: number
  ) => Promise<{ restored: number; path?: string }>
  runCommand: (command: string) => Promise<{
    ok: boolean
    code: number | null
    stdout: string
    stderr: string
    timedOut: boolean
    command: string
  }>
  onTerminalData: (
    cb: (payload: { chunk: string; stream: 'stdout' | 'stderr' }) => void
  ) => () => void
  ptyList: () => Promise<Array<{ name: string; pid: number }>>
  ptyRestart: (
    root: string,
    size: { cols: number; rows: number; name: string }
  ) => Promise<{ ok: boolean; error?: string }>
  ptyEnsure: (size?: {
    name?: string
    root?: string
    cols?: number
    rows?: number
  }) => Promise<{ ok: boolean; history?: string; error?: string }>
  ptyWrite: (data: string, name?: string) => Promise<{ ok: boolean; error?: string }>
  ptyResize: (size: {
    name?: string
    cols: number
    rows: number
  }) => Promise<{ ok: boolean; error?: string }>
  ptyKill: (name?: string) => Promise<{ ok: boolean }>
  onPtyData: (cb: (event: { data: string; name: string }) => void) => () => void
  onPtyExit: (
    cb: (payload: { name: string; exitCode: number; signal?: number }) => void
  ) => () => void
  gitStatus: () => Promise<{
    ok: boolean
    error?: string
    branch: string | null
    ahead: number
    behind: number
    entries: Array<{ path: string; index: string; worktree: string; status: string }>
  }>
  gitDiff: (path?: string) => Promise<{
    ok: boolean
    diff: string
    error?: string
    review?: { staged: string; all?: string }
  }>
  gitHunks: (path: string, staged: boolean) => Promise<Array<{ id: string; text: string }>>
  gitStageHunk: (
    path: string,
    staged: boolean,
    id: string
  ) => Promise<{ ok: boolean; error?: string }>
  gitUnstage: (paths: string[]) => Promise<{ ok: boolean; error?: string }>
  gitStage: (paths: string[]) => Promise<{ ok: boolean; error?: string }>
  gitCommitReviewed: (input: {
    root: string
    branch: string
    head: string
    message: string
    action?: 'stage' | 'commit'
    changes: { checkpointId: string; opIndex: number }[]
  }) => Promise<{ ok: boolean; error?: string; root?: string; branch?: string; commit?: string }>
  gitHead: () => Promise<string>
  gitCommit: (
    message: string,
    mode: 'staged' | 'all',
    token: string
  ) => Promise<{ ok: boolean; error?: string }>
  gitBranches: () => Promise<{
    ok: boolean
    current: string | null
    branches: string[]
    error?: string
  }>
  gitCheckout: (payload: {
    branch: string
    create?: boolean
  }) => Promise<{ ok: boolean; error?: string }>
  gitStash: (payload?: {
    action?: 'push' | 'pop' | 'list'
    message?: string
  }) => Promise<{ ok: boolean; output?: string; error?: string }>
  githubStatus: () => Promise<{
    ok: boolean
    error?: string
    linked: boolean
    host: string
    repository: string
    remoteName: string
    defaultBranch: string
    preferredProtocol: 'https' | 'ssh'
    hasToken: boolean
    remoteUrl: string | null
    pageUrl: string | null
    cloneUrlHttps: string | null
    cloneUrlSsh: string | null
    isGitRepo: boolean
    branch: string | null
    ahead: number
    behind: number
    apiUser?: string | null
  }>
  githubTestToken: (token?: string) => Promise<{ ok: boolean; login?: string; error?: string }>
  githubSetToken: (
    token: string
  ) => Promise<{ ok: boolean; login?: string; error?: string; cleared?: boolean }>
  githubLink: (payload: {
    repository: string
    remoteName?: string
    defaultBranch?: string
    preferredProtocol?: 'https' | 'ssh'
    host?: string
    setGitRemote?: boolean
  }) => Promise<Record<string, unknown>>
  githubUnlink: () => Promise<Record<string, unknown>>
  githubDetectRemote: () => Promise<{
    ok: boolean
    error?: string
    repository?: string
    host?: string
    pageUrl?: string
  }>
  githubOpen: (
    which?: 'page' | 'issues' | 'prs' | 'actions'
  ) => Promise<{ ok: boolean; url?: string; error?: string }>
  githubSync: (
    action: 'fetch' | 'pull' | 'push'
  ) => Promise<{ ok: boolean; output?: string; error?: string }>
  githubCreateRepo: (payload: {
    name: string
    description?: string
    privateRepo?: boolean
    autoInit?: boolean
    link?: boolean
  }) => Promise<{
    ok: boolean
    fullName?: string
    htmlUrl?: string
    cloneUrl?: string
    error?: string
    link?: Record<string, unknown>
  }>
  githubListPullRequests: () => Promise<{
    ok: boolean
    error?: string
    pullRequests: Array<{
      number: number
      title: string
      htmlUrl: string
      state: string
      head: string
      base: string
    }>
  }>
  githubCreatePullRequest: (payload: {
    title: string
    body?: string
    head?: string
    base?: string
    draft?: boolean
  }) => Promise<{ ok: boolean; error?: string; number?: number; htmlUrl?: string }>
  onWorkspaceFsChanged: (
    cb: (payload: { workspacePath: string; path: string; paths?: string[] }) => void
  ) => () => void
  ericServicesStatus: (opts?: { cached?: boolean }) => Promise<{
    ok: boolean
    error?: string
    linked: boolean
    hasToken: boolean
    needsReauth?: boolean
    hostedAllowance?: import('./eris-cloud').ErisHostedModels['allowance']
    apiBase: string
    username: string
    email: string
    lastSyncedAt: string
    syncEnabled: boolean
    plan?: 'free' | 'pro' | string
    profile?: {
      username: string
      email: string
      isAdmin?: boolean
      accountUrl?: string
      plan?: string
      planLabel?: string
      erisPlan?: string
      features?: Record<string, unknown>
      erisLimits?: Record<string, unknown>
    } | null
    remoteUpdatedAt?: string | null
  }>
  ericServicesLogin: (payload: {
    username: string
    password: string
    apiBase?: string
    syncAfter?: boolean
  }) => Promise<{
    ok: boolean
    error?: string
    profile?: {
      username: string
      email: string
      isAdmin?: boolean
      accountUrl?: string
      plan?: string
      planLabel?: string
      erisPlan?: string
      features?: Record<string, unknown>
      erisLimits?: Record<string, unknown>
    }
    status?: Record<string, unknown>
    sync?: {
      ok: boolean
      error?: string
      direction?: string
      changes?: string[]
      missingKeys?: Array<{ id: string; name: string }>
    }
  }>
  ericServicesLoginBrowser: (payload?: { apiBase?: string }) => Promise<{
    ok: boolean
    error?: string
    userCode?: string
    profile?: {
      username: string
      email: string
      plan?: string
      planLabel?: string
      erisPlan?: string
    }
    sync?: {
      ok: boolean
      error?: string
      direction?: string
      changes?: string[]
      missingKeys?: Array<{ id: string; name: string }>
    }
  }>
  ericServicesDevices: () => Promise<{
    ok: boolean
    error?: string
    devices?: Array<{
      id: number
      name: string
      prefix: string
      lastUsedAt: string | null
      createdAt: string | null
      current: boolean
    }>
  }>
  ericServicesRevokeDevice: (id: number) => Promise<{
    ok: boolean
    error?: string
    revokedCurrent?: boolean
  }>
  ericServicesLogout: () => Promise<{
    ok: boolean
    linked: boolean
    hasToken: boolean
    apiBase: string
    username: string
    email: string
    lastSyncedAt: string
    syncEnabled: boolean
  }>
  onEricServicesProfileSynced: (cb: () => void) => () => void
  ericServicesSync: (direction?: 'pull' | 'push' | 'bidirectional') => Promise<{
    ok: boolean
    error?: string
    direction?: string
    updatedAt?: string | null
    changes?: string[]
    missingKeys?: Array<{ id: string; name: string }>
    status?: Record<string, unknown>
  }>
  ericServicesOpenAccount: () => Promise<{ ok: boolean; url?: string; error?: string }>
  ericServicesOpenUpgrade: () => Promise<{ ok: boolean; url?: string; error?: string }>
  mcpStatus: () => Promise<{
    servers: Array<{
      id: string
      name: string
      transport: 'stdio' | 'sse' | 'http'
      connected: boolean
      toolCount: number
      error?: string
    }>
    tools: Array<{
      serverId: string
      serverName: string
      name: string
      description: string
      fqName: string
    }>
  }>
  mcpReconnect: () => Promise<{
    servers: Array<{
      id: string
      name: string
      transport: 'stdio' | 'sse' | 'http'
      connected: boolean
      toolCount: number
      error?: string
    }>
    tools: Array<{
      serverId: string
      serverName: string
      name: string
      description: string
      fqName: string
    }>
  }>
  cancelSearch: (id: string) => Promise<void>
  onSearchProgress: (
    cb: (batch: {
      id: string
      paths: string[]
      hits: Array<{ path: string; line: number; text: string }>
    }) => void
  ) => () => void
  searchGrep: (
    pattern: string,
    glob?: string,
    id?: string,
    limit?: number
  ) => Promise<{
    ok: boolean
    detail: string
    hits: Array<{ path: string; line: number; text: string }>
  }>
  searchGlob: (
    pattern: string,
    id?: string,
    limit?: number
  ) => Promise<{ ok: boolean; detail: string; paths: string[] }>
  searchSymbols: (query: string) => Promise<{
    ok: boolean
    detail: string
    hits: Array<{ name: string; kind: string; path: string; line: number }>
  }>
  searchRetrieve: (query: string) => Promise<{ ok: boolean; detail: string; paths: string[] }>
  rebuildCodeIndex: () => Promise<{ ok: boolean; files: number; symbols: number }>
  codeIndexStats: () => Promise<{
    ok: boolean
    files: number
    symbols: number
    refs: number
    summary: string
    topSymbols: Array<{ name: string; kind: string; path: string; line: number }>
    rules: number
    skills: number
  }>
  getCloudJob: (id: string) => Promise<BackgroundJob | null>
  searchReferences: (name: string) => Promise<{
    ok: boolean
    detail: string
    hits: Array<{ name: string; path: string; line: number }>
  }>
  searchRelated: (path: string) => Promise<{ ok: boolean; detail: string; paths: string[] }>
  listEvalTasks: () => Promise<EvalTaskInfo[]>
  getEvalScoreboard: () => Promise<EvalScoreboard>
  runEvals: (payload: {
    resume?: boolean
    taskIds: string[]
    models: string[]
    repeats?: number
  }) => Promise<EvalResult[]>
  cancelEvals: () => Promise<boolean>
  evalsRunning: () => Promise<boolean>
  clearEvalResults: () => Promise<EvalScoreboard>
  onEvalProgress: (cb: (event: EvalProgressEvent) => void) => () => void
  listCorpusDebugRuns: () => Promise<CorpusDebugRunSummary[]>
  runCorpusDebug: (payload: CorpusDebugRunRequest) => Promise<CorpusDebugRunSummary>
  cancelCorpusDebug: () => Promise<boolean>
  corpusDebugRunning: () => Promise<boolean>
  exportCorpusDebug: (runId: string) => Promise<string | null>
  openCorpusDebugFolder: () => Promise<boolean>
  onCorpusDebugProgress: (cb: (event: CorpusDebugProgressEvent) => void) => () => void
  listRejectedEvalTasks: () => Promise<RejectedEvalTask[]>
  listDebugScenarios: () => Promise<DebugScenarioInfo[]>
  listDebugRuns: () => Promise<DebugRunSummary[]>
  getDebugRun: (runId: string) => Promise<DebugRunDetail>
  debugRunActive: () => Promise<boolean>
  startDebugRun: (request: DebugRunRequest) => Promise<DebugRunSummary>
  replayDebugRun: (request: DebugReplayRequest) => Promise<DebugRunSummary>
  cancelDebugRun: () => Promise<boolean>
  previewDebugRunExport: (request: DebugExportRequest) => Promise<DebugExportPreview>
  exportDebugRun: (
    request: DebugExportRequest
  ) => Promise<{ jsonPath: string; markdownPath: string } | null>
  deleteDebugRun: (runId: string) => Promise<boolean>
  deleteAllDebugRuns: () => Promise<number>
  onDebugRunEvent: (cb: (event: DebugRunProgressEvent) => void) => () => void
  listBackgroundJobs: () => Promise<BackgroundJob[]>
  enqueueBackgroundJob: (payload: EnqueueBackgroundJobRequest) => Promise<BackgroundJob>
  resumeBackgroundJob: (id: string) => Promise<BackgroundJob>
  stopBackgroundJob: (id: string) => Promise<boolean>
  discardBackgroundJob: (id: string) => Promise<BackgroundJob>
  readJobFile: (id: string, path: string) => Promise<string>
  mergeBackgroundJob: (
    id: string,
    review?: { source: string; destination: string },
    verify?: boolean
  ) => Promise<BackgroundJob>
  backgroundJobDiff: (id: string) => Promise<{
    review?: { source: string; destination: string }
    ok: boolean
    diff: string
    error?: string
  }>
  bringJobIntoChat: (
    id: string,
    threadId?: string | null
  ) => Promise<{ ok: boolean; threadId: string; content: string; error?: string }>
  onBackgroundJob: (cb: (event: BackgroundJobEvent) => void) => () => void
  listDevServers: () => Promise<import('./dev-servers').DevServer[]>
  stopDevServer: (id: string) => Promise<boolean>
  removeDevServer: (id: string) => Promise<boolean>
  devServerLogs: (id: string) => Promise<string>
  openDevServer: (id: string) => Promise<{ ok: boolean; error?: string }>
  onDevServerEvent: (cb: (event: import('./dev-servers').DevServerEvent) => void) => () => void
  /** Always https://agents.ericservic.es:443 — not user-configurable */
  cloudAgentsBaseUrl: () => Promise<string>
  cloudAgentsHealth: () => Promise<import('./cloud-agents').CloudHealth>
  listCloudJobs: () => Promise<BackgroundJob[]>
  enqueueCloudJob: (
    payload: import('./cloud-agents').EnqueueCloudJobRequest
  ) => Promise<BackgroundJob>
  continueCloudJob: (
    id: string,
    payload?: Partial<import('./cloud-agents').EnqueueCloudJobRequest>
  ) => Promise<BackgroundJob>
  stopCloudJob: (id: string) => Promise<boolean>
  /** Stop all queued/running Cloud jobs for the signed-in account */
  stopAllCloudJobs: () => Promise<{ count: number; stopped: string[] }>
  cloudJobArtifacts: (id: string) => Promise<import('./cloud-agents').CloudJobArtifacts>
  applyCloudJobArtifacts: (id: string) => Promise<{
    ok: boolean
    checkpointId: string
    truncated: boolean
    error?: string
    diffs: Array<{
      id: string
      checkpointId: string
      opIndex: number
      path: string
      before: string | null
      after: string
      op: 'write'
      status: 'pending'
    }>
  }>
  aiComplete: (payload: {
    path: string
    language: string
    prefix: string
    suffix: string
    requestId?: string
  }) => Promise<{ ok: boolean; text?: string; error?: string; requestId?: string }>
  aiCompleteCancel: (requestId?: string) => Promise<{ ok: boolean }>
  aiInlineEdit: (payload: {
    path: string
    language: string
    selection: string
    instruction: string
    before?: string
    after?: string
  }) => Promise<{ ok: boolean; text?: string; error?: string }>
  getDiagnostics: () => Promise<{
    ok: boolean
    diagnostics: Array<{
      path: string
      line: number
      column: number
      endLine?: number
      endColumn?: number
      severity: 'error' | 'warning' | 'info'
      message: string
      source: string
    }>
    detail: string
  }>
  languageHover: (filePath: string, word: string) => Promise<{ ok: boolean; contents: string }>
  goToDefinition: (word: string) => Promise<{
    ok: boolean
    locations: Array<{ path: string; line: number; name: string; kind: string }>
  }>
  lspCapabilities: (path: string) => Promise<LanguageCapabilities>
  lspPreviewEdit: (input: LanguageEditInput) => Promise<LanguageEditPreview[]>
  lspApplyEdit: (id: string) => Promise<{ path: string; content: string }>
  lspDidOpen: (payload: {
    path: string
    language: string
    text: string
  }) => Promise<{ ok: boolean }>
  lspDidChange: (payload: {
    path: string
    language: string
    text: string
  }) => Promise<{ ok: boolean }>
  lspDidClose: (path: string) => Promise<{ ok: boolean }>
  lspHover: (payload: {
    path: string
    line: number
    character: number
  }) => Promise<{ ok: boolean; contents: string }>
  lspDefinition: (payload: { path: string; line: number; character: number }) => Promise<{
    ok: boolean
    locations: Array<{ path: string; line: number; name: string; kind: string }>
  }>
  lspCompletion: (payload: { path: string; line: number; character: number }) => Promise<{
    ok: boolean
    items: Array<{ label: string; detail?: string; insertText?: string }>
  }>
  onLspDiagnostics: (
    cb: (payload: {
      path: string
      diagnostics: Array<{
        path: string
        line: number
        column: number
        endLine?: number
        endColumn?: number
        severity: 'error' | 'warning' | 'info'
        message: string
        source: string
      }>
    }) => void
  ) => () => void
  runVerify: () => Promise<{
    ok: boolean
    command: string
    detail: string
    skipped?: boolean
  }>
  debugCapabilities: () => Promise<{
    node: typeof import('./ide-capabilities').NODE_DEBUG_CAPABILITIES
    configured: Array<{ adapter: string; launch: boolean; attach: boolean }>
    active: { adapter: string; capabilities: Record<string, unknown> } | null
  }>
  debugVariables: () => Promise<Array<{ name: string; value: string }>>
  debugEvaluate: (expression: string) => Promise<string>
  debugExceptions: (filters: string[]) => Promise<void>
  debugListConfigs: () => Promise<
    Array<{
      id: string
      name: string
      type: string
      request: string
      program: string
      args?: string[]
      cwd?: string
      env?: Record<string, string>
      runtimeArgs?: string[]
      port?: number
      host?: string
    }>
  >
  debugSaveConfigs: (
    configs: Array<{
      id: string
      name: string
      type: string
      request: string
      program: string
      args?: string[]
      cwd?: string
      env?: Record<string, string>
      runtimeArgs?: string[]
      port?: number
      host?: string
    }>
  ) => Promise<
    Array<{
      id: string
      name: string
      type: string
      request: string
      program: string
      args?: string[]
      cwd?: string
      env?: Record<string, string>
      runtimeArgs?: string[]
      port?: number
      host?: string
    }>
  >
  debugListBreakpoints: () => Promise<
    Array<{ id: string; path: string; line: number; enabled: boolean }>
  >
  debugSaveBreakpoints: (
    bps: Array<{ id: string; path: string; line: number; enabled: boolean }>
  ) => Promise<Array<{ id: string; path: string; line: number; enabled: boolean }>>
  debugState: () => Promise<{
    running: boolean
    paused: boolean
    configId: string | null
    program: string | null
    port: number | null
    output: string
    reason?: string
    callFrames?: Array<{ functionName: string; url: string; lineNumber: number }>
  }>
  debugStart: (
    configId: string,
    activeFile?: string | null
  ) => Promise<{
    running: boolean
    paused: boolean
    configId: string | null
    program: string | null
    port: number | null
    output: string
  }>
  debugStop: () => Promise<{
    running: boolean
    paused: boolean
    configId: string | null
    program: string | null
    port: number | null
    output: string
  }>
  debugContinue: () => Promise<void>
  debugStepOver: () => Promise<void>
  debugStepInto: () => Promise<void>
  debugStepOut: () => Promise<void>
  onDebugState: (
    cb: (state: {
      running: boolean
      paused: boolean
      configId: string | null
      program: string | null
      port: number | null
      output: string
      reason?: string
      callFrames?: Array<{ functionName: string; url: string; lineNumber: number }>
    }) => void
  ) => () => void
  listRules: () => Promise<Array<{ id: string; name: string; body: string }>>
  saveRule: (
    name: string,
    body: string,
    previousId?: string
  ) => Promise<{ id: string; name: string; body: string }>
  deleteRule: (id: string) => Promise<boolean>
  getWorkspaceContext: () => Promise<{
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  /** Short pinned summary for chat system prompt (empty if none). */
  loadWorkspaceContextPin: () => Promise<string>
  saveWorkspaceContext: (body: string) => Promise<{
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  setWorkspaceContextSummary: (summary: string) => Promise<{
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  appendWorkspaceContextNote: (note: string) => Promise<{
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  resetWorkspaceContext: () => Promise<{
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  canUndoProjectMemory: () => Promise<boolean>
  undoProjectMemory: () => Promise<{
    ok: boolean
    body: string
    pin: string
    updatedAt: number
    empty: boolean
  }>
  confirmProjectMemory: (proposal: {
    note?: string
    summary?: string
  }) => Promise<{ wrote: boolean; kind?: string; preview: string }>
  onChatMemoryUpdated: (
    cb: (data: { requestId: string; kind?: string; preview: string }) => void
  ) => () => void
  onChatMemoryProposal: (
    cb: (data: { requestId: string; note?: string; summary?: string; preview: string }) => void
  ) => () => void
  getUsageStats: (days?: number, opts?: { refresh?: boolean }) => Promise<UsageSnapshot>
  clearUsageStats: (payload?: { todayOnly?: boolean }) => Promise<UsageSnapshot>
  onMenu: (channel: string, cb: () => void) => () => void
  getLogsInfo: () => Promise<{
    enabled: boolean
    level: 'debug' | 'info' | 'warn' | 'error'
    directory: string
    defaultDirectory: string
    currentFile: string
    files: Array<{ name: string; path: string; size: number; mtime: number }>
  }>
  readLogs: (fileName?: string) => Promise<{ path: string; content: string; truncated: boolean }>
  clearLogs: () => Promise<{ cleared: number }>
  openLogsFolder: () => Promise<string>
  pickLogsDirectory: () => Promise<string | null>
  writeLog: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: unknown
  ) => Promise<boolean>
  getUpdateStatus: () => Promise<UpdateStatusSnapshot>
  checkForAppUpdates: (silent?: boolean) => Promise<UpdateStatusSnapshot>
  downloadAppUpdate: () => Promise<UpdateStatusSnapshot>
  installAppUpdate: () => Promise<{ ok: boolean }>
  openAppReleasesPage: () => Promise<void>
  dismissAppUpdate: () => Promise<{ ok: boolean }>
  onUpdateStatus: (cb: (status: UpdateStatusSnapshot) => void) => () => void
  previewBugReport: (input: BugReportInput) => Promise<BugReportPreview>
  submitBugReport: (input: BugReportInput) => Promise<BugReportResult>
  listFeedbackHistory: () => Promise<FeedbackHistoryItem[]>
}

export interface FeedbackHistoryItem {
  id: string
  title: string
  number?: number
  htmlUrl?: string
  via?: 'ericservices' | 'builtin'
  submittedAt: string
}

export interface BugReportInput {
  previewId?: string
  title: string
  description: string
  includeLogs?: boolean
  includeDiagnostics?: boolean
}

export interface BugReportDiagnostics {
  appName: string
  appVersion: string
  sourceCommit: string
  sourceDirty: boolean | null
  packaged: boolean
  electron: string
  chrome: string
  node: string
  platform: string
  release: string
  arch: string
  locale: string
  cpuCount: number
  totalMemGb: number
  workspaceLinked: boolean
  workspaceName: string | null
  defaultModel: string | null
  ericServicesLinked: boolean
  ericServicesPlan: string | null
  githubHost: string | null
  githubLinked: boolean
  loggingEnabled: boolean
  loggingLevel: string
  logDirectory: string
  currentLogFile: string
  logFileCount: number
  build: {
    role: 'eris' | 'eris-dev'
    version: string
    packaged: boolean
    gitSha: string
    dirty: boolean | null
    buildId: string
    lockSha256: string
    platform: string
    arch: string
    provenance: 'injected' | 'unknown'
  }
  commandApproval: string | null
  traceId: string
}

export interface BugReportPreview {
  previewId?: string
  title: string
  body: string
  diagnostics: BugReportDiagnostics
  logIncluded: boolean
  logTruncated: boolean
  logPath: string | null
  hasGithubToken: boolean
  targetRepo: string
}

export interface BugReportResult {
  ok: boolean
  error?: string
  number?: number
  htmlUrl?: string
  via?: 'ericservices' | 'builtin'
}

export type UpdateState =
  | 'idle'
  | 'disabled'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface UpdateStatusSnapshot {
  state: UpdateState
  currentVersion: string
  availableVersion?: string
  releaseName?: string
  releaseNotes?: string
  percent?: number
  bytesPerSecond?: number
  transferred?: number
  total?: number
  error?: string
  canOpenReleases: boolean
  autoCheck: boolean
  autoDownload: boolean
  packaged: boolean
  lastCheckedAt?: string
  /** Unsigned macOS build — open Releases instead of in-place Squirrel install */
  manualInstallOnly?: boolean
}
