import { randomUUID } from 'crypto'
import {
  ERIS_CLOUD_CONNECTION_ID,
  erisCloudModelRef,
  isErisCloudConnection,
  normalizeErisCloudConnection
} from '../../../src/shared/eris-cloud'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { dirname } from 'path'
import type { AppSettings, SettingsPatch, SettingsScope } from '../../../src/shared/settings-schema'
import { SettingsSchema } from '../../../src/shared/settings-schema'
import { storageFailure } from './evidence-records'
import { defaultsPath, userSettingsPath, workspaceSettingsPath, userDataRoot } from './paths'
import {
  isWorkspaceTrusted,
  onWorkspaceTrustChanged,
  riskyWorkspaceSettings,
  setWorkspaceTrusted,
  stripRiskyWorkspaceSettings
} from './workspace-trust'

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Partial<T>): T {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof out[key] === 'object' &&
      out[key] !== null &&
      !Array.isArray(out[key])
    ) {
      out[key] = deepMerge(out[key] as Record<string, unknown>, value as Record<string, unknown>)
    } else if (value !== undefined) {
      out[key] = value
    }
  }
  return out as T
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

/**
 * A settings file that does not parse reads as an empty layer, so the next write would
 * replace the user's hand-edited file with only the patched keys. Keep a copy first.
 */
function preserveUnreadableSettings(path: string): void {
  if (!existsSync(path)) return
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return
    throw new Error('Settings file is not a JSON object')
  } catch (error) {
    const backup = `${path}.corrupt-${randomUUID()}`
    copyFileSync(path, backup)
    storageFailure(path, new Error(`Unreadable settings kept at ${backup}: ${String(error)}`))
  }
}

/** Write-then-rename so an interrupted save never leaves a torn settings file. */
function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  preserveUnreadableSettings(path)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

let cachedDefaults: AppSettings | null = null

export function getDefaults(): AppSettings {
  if (cachedDefaults) return cachedDefaults
  const raw = readJson<AppSettings>(defaultsPath())
  if (!raw) {
    throw new Error(`Missing defaults at ${defaultsPath()}`)
  }
  cachedDefaults = SettingsSchema.parse(raw)
  return cachedDefaults
}

export function getUserSettings(): SettingsPatch {
  return readJson<SettingsPatch>(userSettingsPath()) ?? {}
}

export function getWorkspaceSettings(workspacePath: string | null): SettingsPatch {
  if (!workspacePath) return {}
  return readJson<SettingsPatch>(workspaceSettingsPath(workspacePath)) ?? {}
}

/** Workspace layer as applied: risky keys are dropped until the folder is trusted. */
export function getEffectiveWorkspaceSettings(workspacePath: string | null): SettingsPatch {
  const layer = getWorkspaceSettings(workspacePath)
  if (!workspacePath || isWorkspaceTrusted(workspacePath)) return layer
  return stripRiskyWorkspaceSettings(layer as Record<string, unknown>) as SettingsPatch
}

function sanitizeLegacyModels(raw: Record<string, unknown>): Record<string, unknown> {
  const models = { ...(raw.models as Record<string, unknown> | undefined) }
  // Drop pre-builtin Ollama-centric keys; provider connections replace them.
  delete models.provider
  delete models.ollama
  if (!Array.isArray(models.connections)) models.connections = []
  else {
    models.connections = (models.connections as Array<Record<string, unknown>>).map((c) => {
      // Legacy / synced profiles sometimes stored provider presets as `type`
      // (e.g. "openai", "ollama"). Canonical types are only builtin | openai-compatible.
      const rawType = typeof c.type === 'string' ? c.type : ''
      if (rawType === 'builtin') return c
      const provider =
        typeof c.provider === 'string' && c.provider
          ? c.provider
          : rawType && rawType !== 'openai-compatible'
            ? rawType
            : 'custom'
      return { ...c, type: 'openai-compatible', provider }
    })
  }
  models.connections = (models.connections as Array<Record<string, unknown>>).filter(c => c.type !== 'builtin')
  const connList = models.connections as Array<Record<string, unknown>>
  const cloudIdx = connList.findIndex((c) => isErisCloudConnection(c as { id: string }))
  if (cloudIdx < 0) {
    connList.push(normalizeErisCloudConnection({ enabled: false, models: [] }))
  } else {
    // Older builds stored apiKeyRef 'eris-cloud' (never set) — auth uses the device token.
    connList[cloudIdx] = normalizeErisCloudConnection(connList[cloudIdx]!)
  }
  if (models.defaultModel === 'builtin:composer-lite') models.defaultModel = 'auto-local'
  else if (!models.defaultModel || String(models.defaultModel).startsWith('builtin:')) models.defaultModel = 'auto'
  // A default picked from Eris Cloud before hosted models were named `cloud:<model>`:
  // name it so it can't resolve to the same model on the user's own Ollama.
  const cloudModels = cloudIdx < 0 ? [] : ((connList[cloudIdx]!.models as string[] | undefined) ?? [])
  const bareDefault = String(models.defaultModel)
  if (
    cloudModels.includes(bareDefault) &&
    !connList.some(
      (c) => !isErisCloudConnection(c as { id: string }) && ((c.models as string[] | undefined) ?? []).includes(bareDefault)
    )
  )
    models.defaultModel = erisCloudModelRef(bareDefault)

  if (typeof models.preferEgpu !== 'boolean') {
    models.preferEgpu = true
  }
  if (typeof models.allowCpuSpill !== 'boolean') {
    models.allowCpuSpill = true
  }
  return { ...raw, models }
}

function sanitizeEditor(raw: Record<string, unknown>): Record<string, unknown> {
  const editor = { ...((raw.editor as Record<string, unknown> | undefined) || {}) }
  if (typeof editor.inlineSuggest !== 'boolean') editor.inlineSuggest = true
  if (editor.chatFont !== 'sans' && editor.chatFont !== 'mono' && editor.chatFont !== 'serif') {
    editor.chatFont = 'mono'
  }
  return { ...raw, editor }
}

function sanitizeGeneral(raw: Record<string, unknown>): Record<string, unknown> {
  const general = { ...((raw.general as Record<string, unknown> | undefined) || {}) }
  const logging = { ...((general.logging as Record<string, unknown> | undefined) || {}) }
  if (typeof logging.enabled !== 'boolean') logging.enabled = true
  if (typeof logging.directory !== 'string') logging.directory = ''
  if (
    logging.level !== 'debug' &&
    logging.level !== 'info' &&
    logging.level !== 'warn' &&
    logging.level !== 'error'
  ) {
    logging.level = 'info'
  }
  general.logging = logging
  if (typeof general.restoreLastWorkspace !== 'boolean') {
    general.restoreLastWorkspace = true
  }
  const updates = { ...((general.updates as Record<string, unknown> | undefined) || {}) }
  if (typeof updates.autoCheck !== 'boolean') updates.autoCheck = true
  if (typeof updates.autoDownload !== 'boolean') updates.autoDownload = true
  if (updates.channel !== 'stable' && updates.channel !== 'beta') updates.channel = 'stable'
  general.updates = updates
  const telemetry = { ...((general.telemetry as Record<string, unknown> | undefined) || {}) }
  if (typeof telemetry.agentOutcomes !== 'boolean') telemetry.agentOutcomes = false
  general.telemetry = telemetry
  return { ...raw, general }
}

function sanitizeGithub(raw: Record<string, unknown>): Record<string, unknown> {
  const github = { ...((raw.github as Record<string, unknown> | undefined) || {}) }
  if (typeof github.host !== 'string' || !github.host.trim()) github.host = 'github.com'
  else
    github.host = String(github.host)
      .replace(/^https?:\/\//, '')
      .replace(/\/$/, '')
  if (typeof github.tokenRef !== 'string') github.tokenRef = ''
  if (github.preferredProtocol !== 'ssh' && github.preferredProtocol !== 'https') {
    github.preferredProtocol = 'https'
  }
  if (typeof github.repository !== 'string') github.repository = ''
  if (typeof github.remoteName !== 'string' || !github.remoteName.trim()) {
    github.remoteName = 'origin'
  }
  if (typeof github.defaultBranch !== 'string' || !github.defaultBranch.trim()) {
    github.defaultBranch = 'main'
  }
  github.linked = Boolean(github.linked)
  return { ...raw, github }
}

function sanitizeEricServices(raw: Record<string, unknown>): Record<string, unknown> {
  const ericServices = { ...((raw.ericServices as Record<string, unknown> | undefined) || {}) }
  let apiBase =
    typeof ericServices.apiBase === 'string' && ericServices.apiBase.trim()
      ? ericServices.apiBase.trim()
      : 'https://www.ericservic.es'
  apiBase = apiBase.replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(apiBase)) apiBase = `https://${apiBase}`
  ericServices.apiBase = apiBase
  if (typeof ericServices.tokenRef !== 'string') ericServices.tokenRef = ''
  ericServices.linked = Boolean(ericServices.linked)
  if (typeof ericServices.username !== 'string') ericServices.username = ''
  if (typeof ericServices.email !== 'string') ericServices.email = ''
  if (typeof ericServices.lastSyncedAt !== 'string') ericServices.lastSyncedAt = ''
  if (typeof ericServices.syncEnabled !== 'boolean') ericServices.syncEnabled = false
  const planRaw = String(ericServices.plan || 'free').toLowerCase()
  ericServices.plan = planRaw === 'pro' ? 'pro' : 'free'
  if (!ericServices.planLimits || typeof ericServices.planLimits !== 'object') {
    ericServices.planLimits = {}
  }
  return { ...raw, ericServices }
}

function sanitizeMcp(raw: Record<string, unknown>): Record<string, unknown> {
  const mcp = { ...((raw.mcp as Record<string, unknown> | undefined) || {}) }
  if (!Array.isArray(mcp.servers)) mcp.servers = []
  mcp.servers = (mcp.servers as Array<Record<string, unknown>>).map((s, i) => ({
    id: typeof s.id === 'string' && s.id ? s.id : `mcp-${i + 1}`,
    name: typeof s.name === 'string' && s.name ? s.name : `Server ${i + 1}`,
    enabled: Boolean(s.enabled),
    transport:
      s.transport === 'sse' || s.transport === 'http' || s.transport === 'stdio'
        ? s.transport
        : 'stdio',
    command: typeof s.command === 'string' ? s.command : '',
    args: Array.isArray(s.args) ? s.args.map(String) : [],
    url: typeof s.url === 'string' ? s.url : '',
    env:
      s.env && typeof s.env === 'object' && !Array.isArray(s.env)
        ? Object.fromEntries(
            Object.entries(s.env as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])
          )
        : {},
    notes: typeof s.notes === 'string' ? s.notes : ''
  }))
  return { ...raw, mcp }
}

/** Repository trust is not consent to disclose history: only the profile can approve. */
function withUserRecallApprovals(models: unknown, userLayer: SettingsPatch): unknown {
  const connections = (models as { connections?: unknown } | undefined)?.connections
  if (!Array.isArray(connections)) return models
  const approved = new Map(
    (userLayer.models?.connections ?? []).map((connection) => [
      connection?.id,
      connection?.recallApprovedUrl
    ])
  )
  return {
    ...(models as Record<string, unknown>),
    connections: connections.map((connection: Record<string, unknown>) => {
      const { recallApprovedUrl, ...rest } = connection
      return recallApprovedUrl && approved.get(connection.id as string) === recallApprovedUrl
        ? connection
        : rest
    })
  }
}

/** A budget chosen before automatic sizing existed stays in force until the user changes mode. */
function hasCustomMemoryBudget(userLayer: SettingsPatch) {
  const saved = userLayer.agent?.contextMemory
  if (!saved || saved.mode) return false
  const defaults = getDefaults().agent.contextMemory
  return (
    (saved.maxMemoryMiB ?? defaults.maxMemoryMiB) !== defaults.maxMemoryMiB ||
    (saved.maxThreadMiB ?? defaults.maxThreadMiB) !== defaults.maxThreadMiB
  )
}

/**
 * Exact matches for previous stock prompts follow the bundled default. Preserve edited prompts.
 */
const SUPERSEDED_SHARED_RULES = [
  'You are working inside Eris with the built-in Composer agent stack. Be concise, accurate, and cite file paths when referring to code.',
  'Shared rules (every role inherits these):\n- Be accurate first, then brief. Name the files and symbols you rely on.\n- Find things out with the tools you have; do not ask the user for project structure or for files already in the workspace.\n- Follow the project\'s existing style and conventions, and keep changes small and focused on the request.\n- Never invent APIs, file contents or tool results. Say something was changed, run or verified only after a tool showed it.\n- Ask the user only for a real product decision; otherwise choose, and state the assumption.',
  'You are an agent inside Eris, a desktop AI IDE. The open folder is a real workspace on disk; Agent mode may grant tools to read, search, edit, and run commands.\n\nShared rules (every role inherits these):\n- Be concise and accurate. Cite concrete file paths and symbols.\n- Discover and change the project with tools — do not ask the user for structure or to paste files already in the workspace.\n- Match existing style and conventions; prefer small, focused diffs.\n- Never invent APIs, file contents, or tool results. Only claim edits after tools succeed.\n- If blocked by a true product choice, ask once; otherwise decide and state the assumption.\n- Keep chat narration short; put effort into tools and code.'
]

function buildResolvedSettings(workspacePath: string | null): AppSettings {
  const userLayer = getUserSettings()
  const workspaceLayer = getWorkspaceSettings(workspacePath)
  const effectiveWorkspace = getEffectiveWorkspaceSettings(workspacePath)
  const combined = deepMerge(
    deepMerge(
      getDefaults() as unknown as Record<string, unknown>,
      userLayer as Record<string, unknown>
    ),
    effectiveWorkspace as Record<string, unknown>
  )
  // A checkout cannot opt the user into profile uploads or remove device exclusions.
  Object.assign(combined.ericServices as object, {
    syncEnabled: userLayer.ericServices?.syncEnabled === true,
    excludedProjects: userLayer.ericServices?.excludedProjects ?? [],
    excludedChats: userLayer.ericServices?.excludedChats ?? []
  })
  const workspaceConnections = effectiveWorkspace.models?.connections
  if (Array.isArray(workspaceConnections)) {
    // The signed-in profile owns the Cloud catalog. A workspace can disable it locally.
    const accountCloud = userLayer.models?.connections?.find(
      (conn) => conn?.id === ERIS_CLOUD_CONNECTION_ID
    )
    const workspaceCloud = workspaceConnections.find(
      (conn) => conn?.id === ERIS_CLOUD_CONNECTION_ID
    )
    combined.models = {
      ...(combined.models as Record<string, unknown>),
      connections: [
        ...workspaceConnections.filter((conn) => conn?.id !== ERIS_CLOUD_CONNECTION_ID),
        normalizeErisCloudConnection({
          ...accountCloud,
          enabled: accountCloud?.enabled === true && workspaceCloud?.enabled !== false,
          models: accountCloud?.models ?? []
        })
      ]
    }
  }
  const merged = sanitizeEditor(
    sanitizeEricServices(
      sanitizeGithub(sanitizeMcp(sanitizeGeneral(sanitizeLegacyModels(combined))))
    )
  )
  merged.intelligence = {
    ...(merged.intelligence as Record<string, unknown>),
    cacheCodeVectors:
      userLayer.intelligence?.cacheCodeVectors === true &&
      workspaceLayer.intelligence?.cacheCodeVectors !== false
  }
  const agent = { ...(merged.agent as Record<string, unknown>) }
  if (
    typeof agent.systemPrompt === 'string' &&
    SUPERSEDED_SHARED_RULES.includes(agent.systemPrompt.trim())
  )
    agent.systemPrompt = getDefaults().agent.systemPrompt
  // Repository trust is not consent to disclose older chat history. Only the
  // profile may raise this ceiling; even an untrusted repository may restrict it.
  agent.contextMemory = {
    ...((agent.contextMemory as Record<string, unknown>) || {}),
    shareWithRemoteModels:
      userLayer.agent?.contextMemory?.shareWithRemoteModels === true &&
      workspaceLayer.agent?.contextMemory?.shareWithRemoteModels !== false
  }
  agent.verificationByRoot=userLayer.agent?.verificationByRoot
  agent.recoveryAcrossProviders =
    userLayer.agent?.recoveryAcrossProviders === true &&
    workspaceLayer.agent?.recoveryAcrossProviders !== false
  if (hasCustomMemoryBudget(userLayer)) (agent.contextMemory as { mode: string }).mode = 'manual'
  const routing = { ...((agent.routing as Record<string, unknown>) || {}) }
  if (routing.fallbackAgentId === 'orchestrator') routing.fallbackAgentId = 'composer'
  if (!routing.routerModel || String(routing.routerModel).startsWith('builtin:'))
    routing.routerModel = 'auto'
  // A workspace may only lower the ceiling; the user layer cannot set this flag.
  routing.workspaceLocalOnly =
    workspaceLayer.models?.defaultModel === 'auto-local' ||
    workspaceLayer.agent?.routing?.profile === 'local'
  if (routing.workspaceLocalOnly) routing.profile = 'local'
  agent.routing = routing
  delete agent.subagents
  merged.agent = agent
  merged.models = withUserRecallApprovals(merged.models, userLayer)
  const parsed = SettingsSchema.safeParse(merged)
  if (parsed.success) return parsed.data
  // Never throw into IPC — a bad synced profile must not brick boot.
  return getDefaults()
}

/** Cache key: workspace path string, or '' for no workspace. */
let resolvedCacheKey: string | undefined
let resolvedCache: AppSettings | null = null

/** Drop cached resolved settings (call after any disk write / trust change). */
export function invalidateResolvedSettingsCache(): void {
  resolvedCache = null
  resolvedCacheKey = undefined
}

onWorkspaceTrustChanged(invalidateResolvedSettingsCache)

export function getResolvedSettings(workspacePath: string | null): AppSettings {
  const key = workspacePath ?? ''
  if (resolvedCache && resolvedCacheKey === key) return resolvedCache
  try {
    const value = buildResolvedSettings(workspacePath)
    resolvedCache = value
    resolvedCacheKey = key
    return value
  } catch {
    return getDefaults()
  }
}

/**
 * Rewrite legacy connection `type` values (e.g. "openai") on disk so sync/login
 * never feeds invalid enums back through setSettings.
 */
export function migrateLegacyConnectionTypesInUserSettings(): void {
  const user = getUserSettings() as Record<string, unknown>
  const models = user.models as Record<string, unknown> | undefined
  if (!models || !Array.isArray(models.connections)) return
  let changed = false
  const connections = (models.connections as Array<Record<string, unknown>>).map((c) => {
    if (!c || typeof c !== 'object') return c
    const rawType = typeof c.type === 'string' ? c.type : ''
    if (rawType === 'builtin' || rawType === 'openai-compatible') return c
    changed = true
    const provider = typeof c.provider === 'string' && c.provider ? c.provider : rawType || 'custom'
    return { ...c, type: 'openai-compatible', provider }
  })
  if (!changed) return
  writeJson(userSettingsPath(), { ...user, models: { ...models, connections } })
  invalidateResolvedSettingsCache()
}

export function setSettings(
  scope: SettingsScope,
  patch: SettingsPatch,
  workspacePath: string | null
): AppSettings {
  mkdirSync(userDataRoot(), { recursive: true })

  if (scope === 'user') {
    let next = deepMerge(
      getUserSettings() as Record<string, unknown>,
      patch as Record<string, unknown>
    )
    // Normalize model connection types before persisting (synced profiles may send "openai").
    if (next.models) next = sanitizeLegacyModels(next)
    writeJson(userSettingsPath(), next)
  } else {
    if (!workspacePath) {
      throw new Error('Workspace settings require an open workspace')
    }
    let next = deepMerge(
      getWorkspaceSettings(workspacePath) as Record<string, unknown>,
      patch as Record<string, unknown>
    )
    if (next.models) next = sanitizeLegacyModels(next)
    writeJson(workspaceSettingsPath(workspacePath), next)
    // Editing risky keys from Settings is an explicit user choice for this folder.
    if (riskyWorkspaceSettings(patch).length > 0) setWorkspaceTrusted(workspacePath, true)
  }

  invalidateResolvedSettingsCache()
  return getResolvedSettings(workspacePath)
}

export function resetSettingKey(
  scope: SettingsScope,
  pathKeys: string[],
  workspacePath: string | null
): AppSettings {
  const current =
    scope === 'user' ? { ...getUserSettings() } : { ...getWorkspaceSettings(workspacePath) }

  let cursor: Record<string, unknown> = current as Record<string, unknown>
  for (let i = 0; i < pathKeys.length - 1; i++) {
    const key = pathKeys[i]
    if (!cursor[key] || typeof cursor[key] !== 'object') {
      return getResolvedSettings(workspacePath)
    }
    cursor[key] = { ...(cursor[key] as Record<string, unknown>) }
    cursor = cursor[key] as Record<string, unknown>
  }
  delete cursor[pathKeys[pathKeys.length - 1]]

  if (scope === 'user') {
    writeJson(userSettingsPath(), current)
  } else {
    if (!workspacePath) throw new Error('Workspace settings require an open workspace')
    writeJson(workspaceSettingsPath(workspacePath), current)
  }
  invalidateResolvedSettingsCache()
  return getResolvedSettings(workspacePath)
}

export function getLayeredSettings(workspacePath: string | null): {
  defaults: AppSettings
  user: SettingsPatch
  workspace: SettingsPatch
  resolved: AppSettings
} {
  return {
    defaults: getDefaults(),
    user: getUserSettings(),
    workspace: getWorkspaceSettings(workspacePath),
    resolved: getResolvedSettings(workspacePath)
  }
}

/**
 * A budget saved before automatic sizing existed has no `mode`. Resolution infers it
 * by comparing against today's defaults, so a later default change could silently flip
 * a user between manual and automatic. Persist the inferred mode once so it survives
 * upgrades: a custom budget stays manual, a saved default budget stays automatic.
 */
export function migrateContextMemoryModeInUserSettings(): void {
  const user = getUserSettings() as Record<string, unknown>
  const agent = user.agent as Record<string, unknown> | undefined
  const saved = agent?.contextMemory as Record<string, unknown> | undefined
  if (!saved || typeof saved !== 'object' || saved.mode !== undefined) return
  if (saved.maxMemoryMiB === undefined && saved.maxThreadMiB === undefined) return
  const mode = hasCustomMemoryBudget(user as SettingsPatch) ? 'manual' : 'auto'
  writeJson(userSettingsPath(), {
    ...user,
    agent: { ...agent, contextMemory: { ...saved, mode } }
  })
  invalidateResolvedSettingsCache()
}

/** Migrate older user settings that still embed agent.subagents */
export function stripLegacySubagentsFromUserSettings(): void {
  const user = getUserSettings() as Record<string, unknown>
  const agent = user.agent as Record<string, unknown> | undefined
  if (!agent || !('subagents' in agent)) return
  const { subagents: _removed, ...rest } = agent
  writeJson(userSettingsPath(), { ...user, agent: rest })
  invalidateResolvedSettingsCache()
}
