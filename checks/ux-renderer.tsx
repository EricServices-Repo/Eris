import { reviewFiles } from '@/features/editor/ReviewDialog'
import { TestExplorer } from '@/features/debug/TestExplorer'
import { GithubDashboard } from '@/features/git/GithubDashboard'
import { SavedChats } from '@/features/chat/SavedChats'
import { DebugPanel } from '@/features/debug/DebugPanel'
import { MemoryPanel } from '@/features/settings/panels/MemoryPanel'
import { ContextMemorySettingsSchema } from '@/shared/context-memory'
import type { MemoryUsageStatus } from '@/shared/memory-usage'
import { useModels } from '@/hooks/useModels'
import type { ModelsStatus } from '@/shared/settings-schema'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatPanel, type ChatMode } from '@/features/chat/ChatPanel'
import { PanelActions } from '@/components/PanelActions'
import { LanguageTools } from '@/features/editor/LanguageTools'
import { ThinkingBlock } from '@/features/chat/ThinkingBlock'
import type { ChatThread } from '@/shared/settings-schema'
import '@/styles/global.css'

declare global {
  interface Window {
    uxCheck: () => Promise<Record<string, boolean>>
  }
}
const noop = () => {}
const thread: ChatThread = {
  id: 'ux',
  title: 'A long conversation title that should truncate without squeezing actions',
  model: 'fixture',
  createdAt: Date.now(),
  updatedAt: Date.now(),
  messages: [
    { id: 'u', role: 'user', content: 'Find this needle', createdAt: Date.now() },
    {
      id: 'a',
      createdAt: Date.now(),
      role: 'assistant',
      content: 'A useful answer.',
      thinking: 'Inspected the project.',
      contextResult: {
        terminal: 'stopped',
        projectRoot: null,
        taskId: 'a',
        changedFiles: [],
        completion: {
          execution: 'incomplete',
          verification: 'not-run',
          persistence: 'saved',
          syntaxCheck: { checked: 1, problems: 0, taskRevision: 1 },
          previewCheck: {
            kind: 'visible-text',
            scope: 'task-preview',
            taskRevision: 1,
            requirementIds: ['visible-text-line-1'],
            status: 'failed'
          },
          remainingFileCount: 2,
          assessment: { status: 'not-run' }
        }
      },
      model: 'fixture'
    }
  ]
}
Object.assign(window, {
  ide: {
    getLatestChatJob: async () => null,
    lspCapabilities: async () => ({
      ready: false,
      reason: 'Language server unavailable or document not open'
    })
  }
})
function Fixture({
  modelsReady = true,
  reviewer = false
}: {
  modelsReady?: boolean
  reviewer?: boolean
}) {
  const [mode, setMode] = useState<ChatMode>('agent')
  return (
    <div id="layout-fixture" style={{ width: 640 }}>
      <div id="chat-fixture" style={{ height: 650 }}>
        <ChatPanel
          activeThread={thread}
          routeLabel={null}
          composerReady={modelsReady}
          modelsOk={modelsReady}
          streaming={false}
          chatError={null}
          openTabs={[]}
          mentionFiles={[]}
          attachments={[]}
          skills={[]}
          activeSkills={[]}
          chatMode={mode}
          specialist={reviewer ? { name: 'Reviewer', tools: 'read' } : undefined}
          onChatModeChange={setMode}
          models={[]}
          selectedModel="auto"
          onModelChange={noop}
          onNewChat={noop}
          onSend={noop}
          onStop={noop}
          queuedMessages={[]}
          onQueueMessage={noop}
          onRemoveQueued={noop}
          onAttachmentsChange={noop}
          onActiveSkillsChange={noop}
          onImportFiles={noop}
          onAttachOpenTab={noop}
          onOpenPath={noop}
          onOpenModelsSettings={noop}
          onOpenProviders={noop}
          onModelsChanged={async () => {}}
          onOpenSkillsSettings={noop}
          onCreateSkill={noop}
          onDismissError={noop}
        />
      </div>
      <div className="editor-header" id="editor-fixture">
        <div className="tabs">
          {['long-file-name.ts', 'another-long-file.ts', 'third-file.ts'].map((name) => (
            <button className="tab" key={name}>
              {name}
            </button>
          ))}
        </div>
        <PanelActions label="Editor actions">
          <LanguageTools
            path="/fixture.ts"
            text=""
            position={() => ({ line: 0, character: 0 })}
            onApplied={noop}
            freeze={noop}
          />
        </PanelActions>
      </div>
      <div id="progress-fixture">
        <ThinkingBlock thinking="Inspecting files" status="Working" live />
      </div>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Fixture />)
const tick = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
function assert(v: unknown, reason: string): asserts v {
  if (!v) throw new Error(reason)
}
const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
async function checkModelReadiness() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let snapshot: ReturnType<typeof useModels> | undefined
  function ModelsFixture() {
    snapshot = useModels(null)
    return null
  }
  root.render(<ModelsFixture />)
  await tick()
  const current = () => snapshot!
  assert(!current().modelsKnown, 'Startup must distinguish unknown from an empty catalog')
  const ready: ModelsStatus = {
    ok: true,
    builtin: [],
    models: [{ name: 'local:qwen25-coder-3b', source: 'local', ready: true }],
    connections: []
  }
  Object.assign(window.ide, {
    modelsStatus: async () => ready,
    listAgents: async () => {
      throw new Error('Project agents unavailable')
    }
  })
  try {
    await current().refreshModels()
    await tick()
    assert(
      current().ollamaOk && current().modelsKnown,
      'Agent listing failures must not hide ready models'
    )
    Object.assign(window.ide, {
      modelsStatus: async () => {
        throw new Error('IPC unavailable')
      }
    })
    await current().refreshModels()
    await tick()
    assert(
      current().ollamaOk && current().modelsError,
      'Failed refresh must preserve the last ready catalog'
    )
    let oldResponse!: (status: ModelsStatus) => void
    Object.assign(window.ide, {
      modelsStatus: () =>
        new Promise<ModelsStatus>((resolve) => {
          oldResponse = resolve
        })
    })
    const older = current().refreshModels()
    Object.assign(window.ide, { modelsStatus: async () => ready })
    await current().refreshModels()
    oldResponse({ ok: false, builtin: [], models: [], connections: [] })
    await older
    await tick()
    assert(
      current().ollamaOk && !current().modelsError,
      'Stale refresh must not overwrite a newer ready catalog'
    )
    Object.assign(window.ide, {
      modelsStatus: async () => ({ ok: false, builtin: [], models: [], connections: [] })
    })
    await current().refreshModels()
    await tick()
    assert(
      current().modelsKnown && !current().ollamaOk,
      'A successful empty catalog must still disable chat'
    )
  } finally {
    root.unmount()
    host.remove()
  }
}
async function checkEmptyModelComposer() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let connection = ''
  Object.assign(window.ide, {
    modelSetupOptions: async () => ({
      services: [{ id: 'ollama', name: 'Ollama', models: ['qwen'] }],
      recommended: null
    }),
    connectDetectedModelService: async (id: string) => {
      connection = id
    }
  })
  try {
    root.render(<Fixture modelsReady={false} />)
    await tick()
    const card = host.querySelector('[aria-label="Connect a model"]')
    assert(card, 'A confirmed empty catalog must show the model setup card')
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
    const setText = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setText.call(textarea, 'A task to send')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    const send = host.querySelector<HTMLButtonElement>('.composer-send-btn')!
    assert(send.disabled, 'Chat Send must remain disabled with a draft and no model')
    const connect = [...card.querySelectorAll('button')].find(
      (button) => button.textContent === 'Connect Ollama'
    )
    assert(connect, 'The detected Ollama service must have a one-click connect action')
    connect.click()
    await tick()
    assert(connection === 'ollama', 'The connect action must use the detected service')
    root.render(<Fixture modelsReady />)
    await tick()
    assert(!send.disabled, 'The existing draft must be sendable once a model is ready')
    const policy = () => host.querySelector('.composer-policy')?.textContent ?? ''
    assert(policy().includes('May edit files'), 'Agent must disclose edit permission')
    root.render(<Fixture modelsReady reviewer />)
    await tick()
    assert(
      policy().includes('Reviewer · Read only') && !policy().includes('May edit files'),
      'A pinned reviewer must disclose the edit restriction'
    )
    const permissions = host.querySelector<HTMLSelectElement>('[aria-label="Task permissions"]')!
    for (const [value, label] of [
      ['answer', 'No tools'],
      ['edit', 'Cannot edit'],
      ['run', 'Cannot run']
    ] as const) {
      permissions.value = value
      permissions.dispatchEvent(new Event('change', { bubbles: true }))
      await tick()
      assert(policy().includes(label), 'Pinned profile must disclose ' + label)
    }
    permissions.value = 'ask'
    permissions.dispatchEvent(new Event('change', { bubbles: true }))
    await tick()
    assert(policy().includes('Ask · Read only'), 'Ask must remain read only with a pinned profile')
  } finally {
    root.unmount()
    host.remove()
  }
}

async function checkMemorySettings() {
  const host = document.createElement('div')
  host.style.width = '620px'
  document.body.appendChild(host)
  const root = createRoot(host)
  const config = ContextMemorySettingsSchema.parse({})
  const usage: MemoryUsageStatus = {
    at: Date.now(),
    scope: 'workspace',
    config,
    projectMemory: 'ask',
    effectivePolicy: config,
    cache: {
      activeBytes: 1024,
      historicalBytes: 2048,
      ownedBytes: 3072,
      reservedBytes: 256,
      pinnedBytes: 512,
      envelopeBytes: 128 * 1024 ** 2,
      warmConversations: 2
    },
    rendererHistoryBytes: 0,
    process: { rss: 80 * 1024 ** 2, heapUsed: 20 * 1024 ** 2 },
    archive: {
      initialized: true,
      conversations: 7,
      messages: 40,
      databaseBytes: 4096,
      journalBytes: 2048
    },
    archiveError: null
  }
  let requested: string | null | undefined
  let saves = 0
  let savedBudget = 0
  let fail = false
  Object.assign(window.ide, {
    getMemoryUsage: async ({ activeThreadId }: { activeThreadId?: string | null }) => {
      requested = activeThreadId
      if (fail) throw new Error('Fixture unavailable')
      return usage
    },
    setSettings: async (
      scope: string,
      patch: { agent: { contextMemory: { maxMemoryMiB: number } } }
    ) => {
      assert(scope === 'user', 'Memory form must always save profile settings')
      saves++
      savedBudget = patch.agent.contextMemory.maxMemoryMiB
      usage.config = { ...config, maxMemoryMiB: savedBudget }
      return {} as never
    }
  })
  try {
    root.render(<MemoryPanel activeThreadId="active-fixture" onChanged={() => {}} />)
    await tick()
    await tick()
    assert(requested === 'active-fixture', 'Memory usage must identify the selected conversation')
    assert(host.textContent?.includes('1.0 KiB'), 'Active memory must be displayed')
    assert(host.textContent?.includes('2.0 KiB'), 'Historical memory must be displayed separately')
    assert(host.textContent?.includes('6.0 KiB'), 'Archive must include database and journal sizes')
    assert(host.textContent?.includes('7 chats'), 'Durable archive counts must be shown')
    const budget = host.querySelector<HTMLInputElement>('#memory-maxMemoryMiB')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(budget, '256')
    budget.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    const refreshButton = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Refresh'
    )!
    refreshButton.click()
    await tick()
    await tick()
    assert(budget.value === '256' && saves === 0, 'Usage polling must preserve unsaved changes')
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await tick()
    await tick()
    assert(
      Number(saves) === 1 && savedBudget === 256,
      'Validated defaults must save once with the edited budget'
    )
    setter.call(budget, '')
    budget.dispatchEvent(new Event('input', { bubbles: true }))
    await tick()
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await tick()
    assert(Number(saves) === 1, 'Empty numeric values must not be saved as zero')
    fail = true
    refreshButton.click()
    await tick()
    await tick()
    assert(
      host.querySelector('[role=alert]')?.textContent?.includes('Last successful'),
      'Failed refresh must mark old figures as stale'
    )
    for (const width of [320, 620]) {
      host.style.width = `${width}px`
      await tick()
      assert(host.scrollWidth <= host.clientWidth + 1, `Memory settings overflow at ${width}`)
    }
  } finally {
    root.unmount()
    host.remove()
  }
}
window.uxCheck = async () => {
  await checkMemorySettings()

  await checkModelReadiness()
  await checkEmptyModelComposer()
  await tick()
  assert(!document.querySelector('[data-history-search]'), 'Search must be hidden initially')
  assert(
    !document.querySelector('.message-details[open]'),
    'Saved run details must start collapsed'
  )
  assert(
    !document.querySelector('#progress-fixture .thinking-body'),
    'Live tool trace must start collapsed'
  )
  assert(
    document.querySelector('#progress-fixture .thinking-status-inline')?.textContent === 'Working',
    'Live status must remain visible'
  )
  const layout = document.getElementById('layout-fixture')!
  assert(
    layout.textContent?.includes('Syntax and structure checks passed for 1 changed file'),
    'The transcript must identify syntax-only evidence'
  )
  assert(
    layout.textContent?.includes('Requested visible text check failed'),
    'A passing parser check must not conceal failed visible behavior'
  )
  const continuation = [...layout.querySelectorAll('button')].find(
    (b) => b.textContent === 'Draft continuation'
  )
  assert(continuation, 'Stopped file tasks must offer explicit continuation')
  continuation!.click()
  await tick()
  const draft = layout.querySelector<HTMLTextAreaElement>('.agent-main textarea')!
  assert(
    draft.value === 'Continue the remaining files.' && document.activeElement === draft,
    'Continuation must prepare a draft for review before sending'
  )
  assert(!layout.textContent?.includes('Draft continuation'), 'Do not replace a pending draft')
  for (const width of [320, 420, 640, 1000]) {
    layout.style.width = `${width}px`
    await tick()
    const header = document.querySelector<HTMLElement>('.agent-header')!
    assert(header.scrollWidth <= header.clientWidth + 1, `Chat header overflow at ${width}`)
    const title = header.firstElementChild!.getBoundingClientRect(),
      actions = document.querySelector('.chat-header-actions')!.getBoundingClientRect()
    assert(title.right <= actions.left + 1, `Title collides with actions at ${width}`)
    button('Find in conversation').click()
    await tick()
    const search = document.querySelector<HTMLInputElement>('[data-history-search]')!
    assert(document.activeElement === search, 'Search must receive focus')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(search, 'needle')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 200))
    await tick()
    assert(
      !document.querySelector<HTMLButtonElement>('[data-history-next]')?.disabled,
      'Search must find loaded messages'
    )
    search.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await tick()
    assert(!document.querySelector('[data-history-search]'), 'Escape must close search')
    assert(document.activeElement === button('Find in conversation'), 'Search must return focus')
    const summary = button('Editor actions')
    summary.click()
    await tick()
    const popup = document.querySelector<HTMLElement>('#editor-fixture .panel-actions-content')!
    assert(popup.getBoundingClientRect().width > 0, 'Editor actions must be discoverable')
    assert(popup.scrollWidth <= popup.clientWidth + 1, `Editor tools overflow at ${width}`)
    assert(popup.getBoundingClientRect().left >= 0, `Editor popup clipped at ${width}`)
    const refresh = popup.querySelector<HTMLButtonElement>('button')!
    refresh.focus()
    refresh.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await tick()
    assert(!summary.parentElement?.hasAttribute('open'), 'Escape must close editor actions')
    assert(document.activeElement === summary, 'Editor actions must return focus')
    const editor = document.getElementById('editor-fixture')!
    assert(editor.getBoundingClientRect().height < 64, `Editor toolbar too tall at ${width}`)
  }
  const review = reviewFiles([
    { path: 'file.ts', base: 'original', current: 'disk', proposed: 'agent' }
  ])
  await tick()
  const dialog = document.querySelector('dialog.eris-review')!
  const buttons = Array.from(dialog.querySelectorAll('button'))
  buttons.find((b) => b.textContent === 'Use proposal')!.click()
  await tick()
  dialog.querySelector<HTMLButtonElement>('footer .btn-primary')!.click()
  assert((await review)[0]?.content === 'agent', 'Selected proposal must be applied')
  const container = document.body.appendChild(document.createElement('div'))
  const fixture = createRoot(container)
  const steps: string[] = []
  let jumped = false
  Object.assign(window.ide, {
    debugListConfigs: async () => [],
    debugListBreakpoints: async () => [],
    debugState: async () => ({ paused: true, running: true, output: '' }),
    debugCapabilities: async () => ({ configured: [] }),
    onDebugState: () => noop,
    debugStepInto: async () => steps.push('into'),
    debugStepOut: async () => steps.push('out'),
    discoverTests: async () => [{ file: 'fixture.test.ts', tests: [{ name: 'sample', line: 1 }] }],
    githubDashboard: async () => ({
      sha: 'abcdef',
      rows: [{ category: 'Checks', label: 'Local check', state: 'success' }]
    }),
    searchSavedChats: async () => ({
      hits: [
        {
          project: 'demo',
          thread: 'chat',
          name: 'Demo',
          message: 'one',
          title: 'Demo chat',
          role: 'user',
          excerpt: 'Saved text',
          ordinal: 4,
          createdAt: 1
        }
      ],
      skipped: []
    })
  })
  fixture.render(
    <>
      <SavedChats
        open={async (hit) => {
          jumped = hit.ordinal === 4
        }}
      />
      <GithubDashboard open={noop} />
      <TestExplorer open={noop} />
      <DebugPanel
        open
        workspacePath="/fixture"
        activeFile={null}
        onClose={noop}
        onOpenPath={noop}
      />
    </>
  )
  await tick()
  const clickLabel = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click()
  clickLabel('Discover')
  clickLabel('Refresh GitHub')
  const input = container.querySelector<HTMLInputElement>('input[name=query]')!
  input.value = 'demo'
  input.form!.requestSubmit()
  await tick()
  assert(container.textContent?.includes('fixture.test.ts'), 'Test discovery should render files')
  assert(container.textContent?.includes('Local check'), 'GitHub results should render')
  container.querySelector<HTMLButtonElement>('.saved-chats .workbench-row')!.click()
  assert(jumped, 'Saved chat action must pass the matching ordinal')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', shiftKey: true }))
  assert(steps.join(',') === 'into,out', 'Paused debugger shortcuts should step into and out')
  fixture.unmount()
  container.remove()
  return {
    workspaceWorkflows: true,
    memorySettings: true,
    modelReadiness: true,
    responsiveHeaders: true,
    optionalSearch: true,
    searchFocusReturn: true,
    editorMenu: true,
    collapsedDiagnostics: true,
    liveStatus: true
  }
}