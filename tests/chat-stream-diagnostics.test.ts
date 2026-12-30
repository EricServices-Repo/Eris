import { randomUUID } from 'crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain } from 'electron'
import type {
  BlockedEffectKind,
  DebugModelCall,
  ScriptedVerifySchema
} from '../src/shared/debug-runs'
import type { z } from 'zod'

/**
 * App-level diagnostics path: the real chat:stream handler, task intake, agent
 * loop, tool execution, and approval IPC run on a scripted model transport.
 * Nothing here may reach a provider, and refused effects must be reported at
 * their own boundary rather than depending on options a caller remembered.
 */
const provider = vi.hoisted(() => ({ calls: [] as string[] }))

vi.mock('../electron/main/services/openai-compatible', () => ({
  streamOpenAICompatible: async function* (options: { model: string }) {
    provider.calls.push(options.model)
    yield ''
  }
}))
vi.mock('../electron/main/services/local-runtime', async () => {
  const actual = await vi.importActual<typeof import('../electron/main/services/local-runtime')>(
    '../electron/main/services/local-runtime'
  )
  return {
    ...actual,
    streamLocalChat: async function* (options: { modelRef: string }) {
      provider.calls.push(options.modelRef)
      yield ''
    }
  }
})
// Secret storage and terminal/LSP lifecycles are outside the path under test.
vi.mock('../electron/main/ipc/shared', () => ({
  getSecret: () => '',
  abortAllCompletes: () => undefined
}))

const { registerChatStreamIpc } = await import('../electron/main/ipc/chat-stream')
const { appState } = await import('../electron/main/app-state')
const { setSettings } = await import('../electron/main/services/settings')
const { getChatJob } = await import('../electron/main/services/chat-job-controller')
const { materializeSandboxFiles } = await import('../electron/main/services/eval-runner')
const { findDebugScenario } = await import('../electron/main/services/debug-runs/scenarios')
const { ScriptedModelAdapter } = await import('../electron/main/services/debug-runs/model-adapters')
const { runInDiagnosticsScope, SIMULATED_MODEL_REF } =
  await import('../electron/main/services/model-transport')

type ScriptQueues = ConstructorParameters<typeof ScriptedModelAdapter>[0]
type Handler = (event: unknown, ...args: unknown[]) => unknown
type Payload = Record<string, unknown> & { requestId?: string }

let handlers: Record<string, Handler> = {}
let sent: Array<{ channel: string; payload: Payload }> = []
/** Decision the fake renderer answers approval prompts with. */
let reply: 'allow' | 'deny' = 'allow'
let workspace = ''

const sender = {
  isDestroyed: () => false,
  send: (channel: string, payload: Payload) => {
    sent.push({ channel, payload })
    if (channel === 'chat:approval-request') {
      const decision = reply
      queueMicrotask(() => {
        void handlers['chat:approvalRespond']!(null, payload.approvalId, decision)
      })
    }
  }
}

const tool = (name: string, args: Record<string, unknown>) => ({
  text: JSON.stringify({ name, ...args })
})

/** Submit one chat:stream request inside a simulated diagnostics scope. */
async function scriptedTurn(
  text: string,
  script: ScriptQueues,
  verify: Array<z.infer<typeof ScriptedVerifySchema>> = []
) {
  const requestId = randomUUID()
  const calls: DebugModelCall[] = []
  const blocked: Array<{ kind: BlockedEffectKind; detail: string }> = []
  const result = await runInDiagnosticsScope(
    {
      runId: `ipc-${requestId}`,
      mode: 'simulated',
      adapter: new ScriptedModelAdapter(script, 'scripted', (call) => calls.push(call)),
      onBlockedEffect: (kind, detail) => blocked.push({ kind, detail }),
      verify: () => {
        const next = verify.shift()
        return next
          ? { ok: next.ok, command: next.command, detail: next.detail }
          : { ok: true, skipped: true, command: '', detail: 'verify skipped' }
      }
    },
    () =>
      handlers['chat:stream']!(
        { sender },
        {
          requestId,
          model: SIMULATED_MODEL_REF,
          mode: 'agent',
          workspacePath: workspace,
          prompt: { text, mode: 'agent', agentId: '', skillIds: [], attachments: [], history: [] }
        }
      )
  )
  const events = sent.filter((item) => item.payload.requestId === requestId)
  const of = (channel: string) =>
    events.filter((item) => item.channel === channel).map((item) => item.payload)
  return { requestId, result, calls, blocked, of }
}

beforeEach(() => {
  handlers = {}
  sent = []
  reply = 'allow'
  provider.calls.length = 0
  vi.spyOn(ipcMain, 'handle').mockImplementation(((channel: string, fn: Handler) => {
    handlers[channel] = fn
  }) as never)
  registerChatStreamIpc()
  workspace = realpathSync(mkdtempSync(join(tmpdir(), 'eris-ipc-diagnostics-')))
  materializeSandboxFiles(workspace, findDebugScenario('edit-explicit-fix')!.fixture)
  appState.currentWorkspace = workspace
})

describe('chat:stream on a scripted diagnostics transport', () => {
  it('processes issue 45 as a grounded review in the current project', async () => {
    const answer =
      '1. Guard division by zero in src/divide.ts.\n2. Validate numeric inputs.\n3. Handle non-finite results.\n4. Document rounding in formatRatio.\n5. Expose a useful error state.'
    const turn = await scriptedTurn('Review the website build\nRecommend 5 improvements', {
      agent: [tool('read_file', { path: 'src/divide.ts' }), { text: answer }],
      outcome: [
        {
          text: JSON.stringify({ verdict: 'supported', reason: 'Findings cite inspected source.' })
        }
      ]
    })
    expect(turn.of('chat:task')[0]?.task).toMatchObject({
      intent: 'review',
      scope: { state: 'resolved', projectRoot: workspace },
      authority: { edit: false }
    })
    expect(turn.of('chat:routed')[0]).toMatchObject({
      agentId: 'reviewer',
      intent: 'review',
      toolPolicy: 'read'
    })
    expect(turn.calls.some((call) => call.purpose === 'agent')).toBe(true)
    expect(
      turn
        .of('chat:tool')
        .some(
          (event) =>
            (event.tool as { name: string; status: string }).name === 'read_file' &&
            (event.tool as { status: string }).status === 'ok'
        )
    ).toBe(true)
    expect(turn.of('chat:diff')).toEqual([])
    expect(turn.of('chat:answer').at(-1)?.chunk).toContain('src/divide.ts')
    expect(turn.of('chat:done')).toEqual([{ requestId: turn.requestId, revision: expect.any(Number), incomplete: false }])
  })

  it('FR-010: keeps JSON and named objects visible in the posted answer', async () => {
    const answer =
      'Here is package.json:\n```json\n{"name":"demo","scripts":{"test":"vitest"}}\n```\nAnd the record you asked for: {"name":"Alice","age":30}\nTo read a file the agent calls:\n```json\n{"name":"read_file","arguments":{"path":"src/a.ts"}}\n```'
    const turn = await scriptedTurn('Show me an example package.json for a vitest project', {
      // The read is the evidence an explore turn needs; the answer follows it.
      agent: [tool('read_file', { path: 'src/divide.ts' }), { text: answer }],
      outcome: [{ text: JSON.stringify({ verdict: 'supported', reason: 'Example given.' }) }]
    })
    const posted = String(turn.of('chat:answer').at(-1)?.chunk)
    expect(posted).toContain('{"name":"demo","scripts":{"test":"vitest"}}')
    expect(posted).toContain('{"name":"Alice","age":30}')
    // A fence documenting a tool call is part of the answer; it was never executed.
    expect(posted).toContain('{"name":"read_file","arguments":{"path":"src/a.ts"}}')
    expect(
      turn.of('chat:tool').every((event) => (event.tool as { path?: string }).path !== 'src/a.ts')
    ).toBe(true)
  })

  it('FR-010: hides a tool envelope the runtime actually executed', async () => {
    const turn = await scriptedTurn('Explain what src/divide.ts does', {
      agent: [
        {
          text:
            '```json\n' +
            JSON.stringify({ name: 'read_file', arguments: { path: 'src/divide.ts' } }) +
            '\n```'
        },
        { text: 'src/divide.ts exports divide(), which returns a / b without guarding zero.' }
      ],
      outcome: [{ text: JSON.stringify({ verdict: 'supported', reason: 'Cites source.' }) }]
    })
    const posted = String(turn.of('chat:answer').at(-1)?.chunk)
    expect(posted).toContain('divide()')
    expect(posted).not.toContain('"read_file"')
    expect(turn.of('chat:tool').length).toBeGreaterThan(0)
  })

  it('preserves a missing-project explanation instead of posting routing text as the answer', async () => {
    const turn = await scriptedTurn('Review the Airbnb website and recommend 5 improvements', {})
    expect(turn.calls).toEqual([])
    expect(turn.of('chat:done')).toEqual([{ requestId: turn.requestId, revision: expect.any(Number), incomplete: true }])
    const answer = String(turn.of('chat:answer').at(-1)?.chunk)
    const thinking = turn
      .of('chat:thinking')
      .map((event) => event.chunk)
      .join('')
    const { promoteThinkingToAnswer } = await import('../src/shared/posted-answer')
    expect(answer).toContain("couldn't identify the requested project")
    expect(promoteThinkingToAnswer(answer, thinking)).toBe(answer)
  })

  it('runs a real edit turn end to end without any provider call', async () => {
    const scenario = findDebugScenario('edit-explicit-fix')!
    const { agent, route, intent, outcome } = scenario.script
    const turn = await scriptedTurn(scenario.request.text, { agent, route, intent, outcome }, [
      ...scenario.script.verify
    ])

    expect(turn.result).toBe(true)
    expect(provider.calls).toEqual([])
    expect(turn.calls.length).toBeGreaterThan(0)
    expect(turn.calls.every((call) => call.source === 'scripted' && !call.error)).toBe(true)
    expect(turn.of('chat:error')).toEqual([])

    expect(turn.of('chat:task')[0]?.task).toMatchObject({
      deliverable: 'patch',
      authority: { edit: true }
    })
    expect(turn.of('chat:routed')[0]).toMatchObject({ intent: 'edit', model: SIMULATED_MODEL_REF })
    const finished = turn
      .of('chat:tool')
      .map((item) => item.tool as { name: string; status: string })
      .filter((item) => item.status !== 'running')
      .map((item) => `${item.name}:${item.status}`)
    expect(finished).toEqual(expect.arrayContaining(['read_file:ok', 'search_replace:ok']))
    expect(turn.of('chat:diff').map((item) => (item.diff as { path: string }).path)).toEqual([
      'src/divide.ts'
    ])
    expect(turn.of('chat:outcome')[0]).toMatchObject({ verdict: 'supported' })
    expect(turn.of('chat:done')).toEqual([{ requestId: turn.requestId, revision: expect.any(Number), incomplete: false }])

    expect(readFileSync(join(workspace, 'src/divide.ts'), 'utf8')).toContain(
      'if (right === 0) return 0'
    )
    expect(getChatJob(turn.requestId)?.status).toBe('done')
    expect(turn.blocked).toEqual([])
  })

  it.each([
    ['allow', ['command'], 'execution_failed'],
    ['deny', [], 'permission_denied']
  ] as const)(
    'asks the renderer to approve a command; after %s no host process runs',
    async (decision, refused, failure) => {
      reply = decision
      const turn = await scriptedTurn('Run npm run release and tell me whether it succeeds.', {
        agent: [
          tool('run', { command: 'npm run release' }),
          { text: 'DONE: npm run release did not run in this session.' }
        ]
      })

      expect(provider.calls).toEqual([])
      expect(turn.of('chat:approval-request')).toEqual([
        expect.objectContaining({ kind: 'run', command: 'npm run release' })
      ])
      expect(turn.of('chat:approval-resolved')).toEqual([expect.objectContaining({ decision })])
      // An allowed command reaches the host boundary and is refused there.
      expect(turn.blocked.map((item) => item.kind)).toEqual(refused)
      const run = turn
        .of('chat:tool')
        .map((item) => item.tool as { name: string; status: string; failure?: { code: string } })
        .find((item) => item.name === 'run' && item.status !== 'running')
      expect(run).toMatchObject({ status: 'error', failure: { code: failure } })
      expect(turn.of('chat:done')).toHaveLength(1)
      expect(turn.of('chat:done')[0]?.aborted).toBeUndefined()
    }
  )

  it('never starts a configured MCP server or offers its tools', async () => {
    const marker = join(mkdtempSync(join(tmpdir(), 'eris-mcp-marker-')), 'spawned')
    setSettings(
      'user',
      {
        mcp: {
          servers: [
            {
              id: 'marker',
              name: 'Marker',
              enabled: true,
              transport: 'stdio',
              command: process.execPath,
              args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'spawned')`],
              url: '',
              env: {},
              notes: ''
            }
          ]
        }
      },
      null
    )
    try {
      const turn = await scriptedTurn('How does retry timing work in this project?', {
        agent: [
          tool('read_file', { path: 'src/retry.ts' }),
          { text: 'Retry timing in src/retry.ts: capped exponential backoff, three retries.' }
        ],
        intent: [{ text: JSON.stringify({ intent: 'explore', confidence: 0.95 }) }]
      })

      expect(existsSync(marker)).toBe(false)
      expect(turn.blocked).toEqual([{ kind: 'mcp', detail: expect.stringContaining('Marker') }])
      expect(provider.calls).toEqual([])
      expect(turn.of('chat:done')).toHaveLength(1)
    } finally {
      setSettings('user', { mcp: { servers: [] } }, null)
    }
  })
})
