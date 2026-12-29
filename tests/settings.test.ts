import { completionModel } from '../src/shared/inline-completion'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { tmpdir } from 'os'
import { setWorkspaceTrusted } from '../electron/main/services/workspace-trust'
import { describe, expect, it } from 'vitest'
import { userSettingsPath, workspaceSettingsPath } from '../electron/main/services/paths'
import { McpServerSchema, SettingsSchema } from '../src/shared/settings-schema'
import {
  getDefaults,
  getResolvedSettings,
  invalidateResolvedSettingsCache,
  setSettings
} from '../electron/main/services/settings'

function writeUserSettings(raw: unknown) {
  mkdirSync(dirname(userSettingsPath()), { recursive: true })
  writeFileSync(userSettingsPath(), JSON.stringify(raw))
  invalidateResolvedSettingsCache()
}

describe('settings defaults', () => {
  it('round-trips maximum context mode while preserving saved numeric windows and recall limits', () => {
    const defaults = getDefaults()
    const profile = { enabled: true, contextWindowMode: 'model-maximum', contextWindow: 4096,
      tier: 'standard', toolCalling: 'text', reasoning: false, vision: false, costClass: 'low' }
    const settings = SettingsSchema.parse({ ...defaults,
      models: { ...defaults.models, capabilityProfiles: { 'ollama:m': profile } },
      agent: { ...defaults.agent, contextMemory: { ...defaults.agent.contextMemory, promptTokens: 8192 } }
    })
    expect(settings.models.capabilityProfiles['ollama:m']).toEqual(profile)
    expect(settings.agent.contextMemory.promptTokens).toBe(8192)
  })
  it('loads retired escalation settings as the normal automatic profile', () => {
    const defaults = getDefaults()
    const settings = SettingsSchema.parse({
      ...defaults,
      agent: {
        ...defaults.agent,
        routing: { ...defaults.agent.routing, profile: 'max', preferCloudComposer: true, useLocalComposerFull: true }
      }
    })
    expect(settings.agent.routing.profile).toBe('auto')
    expect(settings.agent.routing).not.toHaveProperty('preferCloudComposer')
    expect(settings.agent.routing).not.toHaveProperty('useLocalComposerFull')
  })

  it('fills image defaults when older settings omit the section', () => {
    const settings = SettingsSchema.parse({ ...getDefaults(), images: undefined })
    expect(settings.images).toEqual({
      backend: 'api',
      enabled: false,
      connectionId: '',
      model: '',
      size: '1024x1024',
      quality: 'auto'
    })
  })

  it('preserves MCP environment records while rejecting non-string values', () => {
    const server = {
      id: 'example',
      name: 'Example',
      enabled: true,
      transport: 'stdio',
      command: 'node',
      args: [],
      url: '',
      env: { EXAMPLE_MODE: 'local' },
      notes: ''
    }
    expect(McpServerSchema.parse(server).env).toEqual({ EXAMPLE_MODE: 'local' })
    expect(McpServerSchema.safeParse({ ...server, env: { EXAMPLE_MODE: 7 } }).success).toBe(false)
  })

  it('default settings pass the schema and ask before agent commands', () => {
    const d = getDefaults()
    expect(d.agent.commandApproval).toBe('ask')
    expect(d.agent.allowedCommands).toEqual([])
    expect(d.models.defaultModel).toBe('auto')
  })

  it('caches resolved settings until invalidated by a write', () => {
    writeUserSettings({ editor: { chatFont: 'serif' } })
    const a = getResolvedSettings(null)
    const b = getResolvedSettings(null)
    expect(a).toBe(b)
    expect(a.editor.chatFont).toBe('serif')
    setSettings('user', { editor: { chatFont: 'sans' } }, null)
    const c = getResolvedSettings(null)
    expect(c.editor.chatFont).toBe('sans')
    expect(c).not.toBe(a)
  })
})

describe('settings migrations', () => {
  const oldSharedPrompt =
    'You are working inside Eris with the built-in Composer agent stack. Be concise, accurate, and cite file paths when referring to code.'

  it('resolves the old stock shared prompt to the new default', () => {
    writeUserSettings({ agent: { systemPrompt: oldSharedPrompt } })
    expect(getResolvedSettings(null).agent.systemPrompt).toBe(getDefaults().agent.systemPrompt)
    expect(getResolvedSettings(null).agent.systemPrompt).not.toBe(oldSharedPrompt)
  })

  it('preserves a shared prompt customized from the old stock text', () => {
    const customized = `${oldSharedPrompt}\nWrite user-facing summaries in Spanish.`
    writeUserSettings({ agent: { systemPrompt: customized } })
    expect(getResolvedSettings(null).agent.systemPrompt).toBe(customized)
  })

  it.each([
    ['auto-local', 'auto-local'],
    ['auto-any', 'auto-any'],
    ['builtin:composer-lite', 'auto-local'],
    ['builtin:composer', 'auto'],
    ['auto', 'auto'],
    ['', 'auto']
  ])('migrates a %j default to %j without widening where code goes', (model, expected) => {
    writeUserSettings({ models: { defaultModel: model } })
    expect(getResolvedSettings(null).models.defaultModel).toBe(expected)
  })

  it('does not let the user layer set the workspace local-only ceiling', () => {
    writeUserSettings({ agent: { routing: { workspaceLocalOnly: true } } })
    expect(getResolvedSettings(null).agent.routing.workspaceLocalOnly).toBe(false)
  })

  it('upgrades legacy user settings', () => {
    writeUserSettings({
      models: { provider: 'ollama', ollama: { host: 'http://x' }, defaultModel: '' },
      agent: { routing: { fallbackAgentId: 'orchestrator', routerModel: '' }, subagents: [] },
      general: { logging: { level: 'verbose' } },
      editor: {}
    })
    const s = getResolvedSettings(null)
    const models = s.models as Record<string, unknown>
    expect(models.provider).toBeUndefined()
    expect(models.ollama).toBeUndefined()
    expect(s.models.defaultModel).toBe('auto')
    expect(s.agent.routing.fallbackAgentId).toBe('composer')
    expect(s.agent.routing.routerModel).toBe('auto')
    expect((s.agent as Record<string, unknown>).subagents).toBeUndefined()
    expect(s.general.logging.level).toBe('info')
    expect(s.editor.inlineSuggest).toBe(true)
    expect(s.editor.chatFont).toBe('mono')
    // New keys missing from old files come from defaults
    expect(s.agent.commandApproval).toBe('ask')
  })

  it('accepts chat response font choices', () => {
    writeUserSettings({ editor: { chatFont: 'serif' } })
    expect(getResolvedSettings(null).editor.chatFont).toBe('serif')
    writeUserSettings({ editor: { chatFont: 'sans' } })
    expect(getResolvedSettings(null).editor.chatFont).toBe('sans')
  })

  it('ensures builtin connections list both Composer tiers', () => {
    writeUserSettings({
      models: {
        connections: [
          {
            id: 'builtin',
            name: 'B',
            type: 'builtin',
            enabled: true,
            baseUrl: '',
            apiKeyRef: '',
            models: []
          },
          {
            id: 'o',
            name: 'Ollama',
            type: 'openai-compatible',
            enabled: true,
            baseUrl: 'http://localhost:11434/v1',
            apiKeyRef: '',
            models: ['qwen3']
          }
        ]
      }
    })
    const s = getResolvedSettings(null)
    expect(s.models.connections.some(c => c.type === 'builtin')).toBe(false)
    expect(s.models.connections.find(c => c.id === 'eris-cloud')).toMatchObject({ provider: 'ollama', enabled: false, models: [], baseUrl: 'https://agents.ericservic.es/v1', apiKeyRef: 'ericServices.token' })
  })

  it('migrates an older Eris Cloud connection to device-token auth, keeping user choices', () => {
    writeUserSettings({
      models: {
        connections: [
          {
            id: 'eris-cloud',
            name: 'Eris Cloud Ollama',
            type: 'openai-compatible',
            provider: 'ollama',
            enabled: true,
            baseUrl: 'https://example.invalid/v1',
            apiKeyRef: 'eris-cloud',
            models: ['qwen3:8b']
          }
        ]
      }
    })
    const cloud = getResolvedSettings(null).models.connections.filter(c => c.id === 'eris-cloud')
    expect(cloud).toHaveLength(1)
    expect(cloud[0]).toMatchObject({
      name: 'Eris Cloud',
      enabled: true,
      models: ['qwen3:8b'],
      baseUrl: 'https://agents.ericservic.es/v1',
      apiKeyRef: 'ericServices.token'
    })
  })

  it('coerces legacy connection type openai to openai-compatible', () => {
    writeUserSettings({
      models: {
        connections: [
          {
            id: 'builtin',
            name: 'B',
            type: 'builtin',
            enabled: true,
            baseUrl: '',
            apiKeyRef: '',
            models: []
          },
          {
            id: 'oa',
            name: 'OpenAI',
            type: 'openai',
            enabled: true,
            baseUrl: 'https://api.openai.com/v1',
            apiKeyRef: '',
            models: ['gpt-4o']
          }
        ]
      }
    })
    const s = getResolvedSettings(null)
    const oa = s.models.connections.find((c) => c.id === 'oa')!
    expect(oa.type).toBe('openai-compatible')
    expect(oa.provider).toBe('openai')
  })

  it('persists legacy connection type migration to disk', async () => {
    const { migrateLegacyConnectionTypesInUserSettings } =
      await import('../electron/main/services/settings')
    const { readFileSync } = await import('fs')
    const { userSettingsPath } = await import('../electron/main/services/paths')
    writeUserSettings({
      models: {
        connections: [
          {
            id: 'ollama',
            name: 'Ollama',
            type: 'openai',
            provider: 'ollama',
            enabled: true,
            baseUrl: 'http://localhost:11434/v1',
            apiKeyRef: '',
            models: ['qwen3']
          }
        ]
      }
    })
    migrateLegacyConnectionTypesInUserSettings()
    const disk = JSON.parse(readFileSync(userSettingsPath(), 'utf8')) as {
      models: { connections: Array<{ type: string; provider: string }> }
    }
    expect(disk.models.connections[0]!.type).toBe('openai-compatible')
    expect(disk.models.connections[0]!.provider).toBe('ollama')
  })
})

describe('RAM-CTX-034 user-owned remote recall ceiling', () => {
  const workspace = (share?: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'eris-recall-ceiling-'))
    mkdirSync(dirname(workspaceSettingsPath(root)), { recursive: true })
    writeFileSync(
      workspaceSettingsPath(root),
      JSON.stringify({ agent: { contextMemory: { shareWithRemoteModels: share } } })
    )
    return root
  }
  it.each([false, true])(
    'a workspace cannot raise the absent/false user ceiling, trusted=%s',
    (trusted) => {
      const root = workspace(true)
      setWorkspaceTrusted(root, trusted)
      for (const value of [undefined, false]) {
        writeUserSettings({ agent: { contextMemory: { shareWithRemoteModels: value } } })
        expect(getResolvedSettings(root).agent.contextMemory.shareWithRemoteModels).toBe(false)
      }
    }
  )
  it.each([false, true])(
    'explicit profile opt-in works and repositories can only restrict it, trusted=%s',
    (trusted) => {
      for (const [preference, expected] of [
        [undefined, true],
        [true, true],
        [false, false]
      ] as const) {
        const root = workspace(preference)
        setWorkspaceTrusted(root, trusted)
        writeUserSettings({ agent: { contextMemory: { shareWithRemoteModels: true } } })
        expect(getResolvedSettings(root).agent.contextMemory.shareWithRemoteModels).toBe(expected)
      }
    }
  )
  it('uses the same ceiling after imported profile data, reset, and workspace UI writes', () => {
    const root = workspace(true)
    setWorkspaceTrusted(root, true)
    writeUserSettings({ agent: { contextMemory: { shareWithRemoteModels: 'true' } } })
    expect(getResolvedSettings(root).agent.contextMemory.shareWithRemoteModels).toBe(false)
    setSettings('user', { agent: { contextMemory: { shareWithRemoteModels: true } } }, root)
    expect(getResolvedSettings(root).agent.contextMemory.shareWithRemoteModels).toBe(true)
    setSettings('user', { agent: { contextMemory: { shareWithRemoteModels: false } } }, root)
    expect(
      setSettings('workspace', { agent: { contextMemory: { shareWithRemoteModels: true } } }, root)
        .agent.contextMemory.shareWithRemoteModels
    ).toBe(false)
  })
})

describe('RAM-CTX-055 RAM tier sizing mode', () => {
  const resolved = (saved: Record<string, unknown>) => {
    writeUserSettings({ agent: { contextMemory: saved } })
    return getResolvedSettings(null).agent.contextMemory
  }

  it('defaults to automatic, including for a saved default budget', () => {
    expect(getDefaults().agent.contextMemory.mode).toBe('auto')
    expect(resolved({ maxMemoryMiB: 128, maxThreadMiB: 32 }).mode).toBe('auto')
  })

  it('keeps a budget chosen before automatic sizing existed', () => {
    expect(resolved({ maxMemoryMiB: 512 })).toMatchObject({ mode: 'manual', maxMemoryMiB: 512 })
    expect(resolved({ maxThreadMiB: 64 }).mode).toBe('manual')
  })

  it('lets the user return to automatic without losing the saved budget', () => {
    expect(resolved({ mode: 'auto', maxMemoryMiB: 512 })).toMatchObject({
      mode: 'auto',
      maxMemoryMiB: 512
    })
  })

  it('persists the inferred legacy mode so later default changes cannot flip it', async () => {
    const { migrateContextMemoryModeInUserSettings } =
      await import('../electron/main/services/settings')
    const { readFileSync } = await import('fs')
    const saved = () => JSON.parse(readFileSync(userSettingsPath(), 'utf8')).agent.contextMemory

    writeUserSettings({ agent: { contextMemory: { maxMemoryMiB: 512, enabled: true } } })
    migrateContextMemoryModeInUserSettings()
    expect(saved()).toEqual({ maxMemoryMiB: 512, enabled: true, mode: 'manual' })

    writeUserSettings({ agent: { contextMemory: { maxMemoryMiB: 128, maxThreadMiB: 32 } } })
    migrateContextMemoryModeInUserSettings()
    expect(saved().mode).toBe('auto')

    // A deliberate choice is never rewritten, and settings without a budget are untouched.
    writeUserSettings({ agent: { contextMemory: { mode: 'auto', maxMemoryMiB: 512 } } })
    migrateContextMemoryModeInUserSettings()
    expect(saved().mode).toBe('auto')
    writeUserSettings({ agent: { contextMemory: { shareWithRemoteModels: true } } })
    migrateContextMemoryModeInUserSettings()
    expect(saved()).toEqual({ shareWithRemoteModels: true })
  })

  it('accepts the raised manual ceiling and nothing past it', () => {
    expect(resolved({ mode: 'manual', maxMemoryMiB: 1024 }).maxMemoryMiB).toBe(1024)
    expect(resolved({ mode: 'manual', maxMemoryMiB: 2048 }).maxMemoryMiB).toBe(2048)
    expect(resolved({ mode: 'manual', maxMemoryMiB: 2049 }).maxMemoryMiB).toBe(128)
  })
})

describe('large-context settings', () => {
  it.each([250000, 262144, 1010000, 2097152])(
    'round trips a %i-token context and per-endpoint limits',
    (contextWindow) => {
      const raw = structuredClone(getDefaults())
      raw.models.contextWindow = contextWindow
      raw.models.connections.push({
        id: 'long',
        name: 'Long model',
        type: 'openai-compatible',
        provider: 'custom',
        enabled: true,
        baseUrl: 'https://example.com/v1',
        apiKeyRef: '',
        models: ['m'],
        modelLimits: { m: { contextWindow, maxOutputTokens: 32768 } }
      })
      const parsed = SettingsSchema.parse(JSON.parse(JSON.stringify(raw)))
      expect(parsed.models.contextWindow).toBe(contextWindow)
      expect(parsed.models.connections.at(-1)?.modelLimits?.m.contextWindow).toBe(contextWindow)
    }
  )
  it.each([0, -1, Infinity, 262144.5, 2097153])(
    'rejects an invalid context %s',
    (contextWindow) => {
      const raw = structuredClone(getDefaults())
      raw.models.contextWindow = contextWindow
      expect(SettingsSchema.safeParse(raw).success).toBe(false)
    }
  )
})

describe('unreadable settings files', () => {
  const backups = (path: string) =>
    readdirSync(dirname(path)).filter((name) => name.startsWith(`${basename(path)}.corrupt-`))
  const basename = (path: string) => path.split(/[\\/]/).pop()!

  it('keeps a hand-edited user file that does not parse before saving a change', () => {
    const broken = '{ "editor": { "fontSize": 18, }, "models": { "connections": [] } }'
    mkdirSync(dirname(userSettingsPath()), { recursive: true })
    for (const name of backups(userSettingsPath())) rmSync(join(dirname(userSettingsPath()), name))
    writeFileSync(userSettingsPath(), broken)
    invalidateResolvedSettingsCache()

    setSettings('user', { editor: { tabSize: 4 } }, null)

    const kept = backups(userSettingsPath())
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(dirname(userSettingsPath()), kept[0]!), 'utf8')).toBe(broken)
    expect(JSON.parse(readFileSync(userSettingsPath(), 'utf8'))).toEqual({ editor: { tabSize: 4 } })
    expect(
      readdirSync(dirname(userSettingsPath())).filter((name) => name.endsWith('.tmp'))
    ).toEqual([])
    writeUserSettings({})
  })

  it('does not back up a readable file', () => {
    writeUserSettings({ editor: { fontSize: 15 } })
    const before = backups(userSettingsPath()).length
    setSettings('user', { editor: { tabSize: 2 } }, null)
    expect(backups(userSettingsPath())).toHaveLength(before)
    expect(JSON.parse(readFileSync(userSettingsPath(), 'utf8')).editor).toEqual({
      fontSize: 15,
      tabSize: 2
    })
    writeUserSettings({})
  })
})

 it('keeps a workspace local-only ceiling over an any-model user default', () => {
    writeUserSettings({ models: { defaultModel: 'auto-any' } })
    const root = mkdtempSync(join(tmpdir(), 'eris-local-ceiling-'))
    try {
      mkdirSync(dirname(workspaceSettingsPath(root)), { recursive: true })
      writeFileSync(workspaceSettingsPath(root), JSON.stringify({ models: { defaultModel: 'auto-local' } }))
      invalidateResolvedSettingsCache()
      expect(getResolvedSettings(root).agent.routing.profile).toBe('local')
      expect(getResolvedSettings(root).agent.routing.workspaceLocalOnly).toBe(true)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

it('keeps dedicated completion selection local and independent of the chat destination', () => {
  const defaults = structuredClone(getDefaults())
  defaults.models.defaultModel = 'remote-coder'
  expect(completionModel(defaults)).toBe('remote-coder')
  defaults.editor.completionModel = 'local:code'
  expect(completionModel(SettingsSchema.parse(defaults))).toBe('local:code')
  expect(defaults.models.defaultModel).toBe('remote-coder')
  for (const invalid of ['remote-coder', 'auto-any', 'local:']) {
    defaults.editor.completionModel = invalid
    expect(SettingsSchema.safeParse(defaults).success).toBe(false)
  }
})

it('requires user consent for saving code vectors even in a trusted workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'eris-code-cache-'))
  try {
    writeUserSettings({})
    setWorkspaceTrusted(root, true)
    setSettings('workspace', { intelligence: { cacheCodeVectors: true } }, root)
    expect(getResolvedSettings(root).intelligence.cacheCodeVectors).toBe(false)
    setSettings('user', { intelligence: { cacheCodeVectors: true } }, root)
    expect(getResolvedSettings(root).intelligence.cacheCodeVectors).toBe(true)
    setSettings('workspace', { intelligence: { cacheCodeVectors: false } }, root)
    expect(getResolvedSettings(root).intelligence.cacheCodeVectors).toBe(false)
  } finally {
    setWorkspaceTrusted(root, false)
    writeUserSettings({})
    rmSync(root, { recursive: true, force: true })
  }
})
