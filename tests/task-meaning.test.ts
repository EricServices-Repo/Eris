import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const model = vi.hoisted(() => ({ response: '', stall: false, requests: [] as Array<Record<string, unknown>> }))
vi.mock('../electron/main/services/chat-runtime', () => ({
  streamModelChat: async function* (options: Record<string, unknown>) {
    model.requests.push(options)
    if (model.stall) await new Promise(() => {})
    yield model.response
  }
}))
import { resolveTaskIntent, resolveTaskDecision } from '../electron/main/services/task-resolver'
import { reviewTaskOutcome } from '../electron/main/services/task-outcome'
import { captureTaskInput, compileTaskContract, createTaskContract } from '../electron/main/services/task-intake'
import { getDefaults } from '../electron/main/services/settings'
import { planInitialChatTurn, resolveChatTurnContract } from '../electron/main/services/chat-turn'
import { runAgentWithWorkspaceTools } from '../electron/main/services/agent/loop'
import { modelStreamWithAbort } from '../electron/main/services/task-deadline'
import type { TurnPlan } from '../src/shared/settings-schema'
beforeEach(() => {
  model.requests.length = 0
  model.response = ''
  model.stall = false
})
const options = () => ({
  text: 'Could we make this easier to use?',
  fallback: 'edit' as const,
  model: 'local:test',
  mode: 'agent' as const,
  settings: getDefaults(),
  getSecret: () => null
})
describe('abort-ignoring model transport', () => {
  it('releases the caller when the pending model step never settles', async () => {
    const controller = new AbortController()
    const source = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<string>>(() => {}) }) }
    const next = modelStreamWithAbort(source, controller.signal).next()
    const rejection = expect(next).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort('timeout')
    await rejection
  })
  it('does not invoke a pre-cancelled adapter', async () => {
    const next = vi.fn()
    const controller = new AbortController()
    controller.abort('cancelled')
    const source = { [Symbol.asyncIterator]: () => ({ next }) }
    await expect(modelStreamWithAbort(source, controller.signal).next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(next).not.toHaveBeenCalled()
  })
})
describe('task meaning resolution', () => {
  it('keeps an explicit implementation explanation read-only without classifier inference', async () => {
    const result = await resolveTaskDecision({ ...options(), fallback: 'answer', text: 'Explain how to implement authentication' })
    expect(result).toMatchObject({ intent: 'answer', initialIntent: 'answer', source: 'bypass', rule: 'explain-approach' })
    expect(model.requests).toHaveLength(0)
  })

  it.each([undefined, 'cold-native-routing-skipped', 'remote-auto-routing-skipped'] as const)('preserves explicit file review without classifier inference (%s)', async skipInference => {
    model.response = 'invalid classifier response'
    const result = await resolveTaskDecision({...options(), fallback:'review', skipInference,
      text:'review the files, what else do we need to add for features?'})
    expect(result).toMatchObject({intent:'review',source:'bypass',rule:'workspace-inspection'})
    expect(model.requests).toHaveLength(0)
  })
  it.each([undefined, 'cold-native-routing-skipped', 'remote-auto-routing-skipped'] as const)(
    'preserves referenced file generation with unavailable classifier (%s)', async skipInference => {
      model.response = 'malformed classification'
      const result = await resolveTaskDecision({ ...options(), skipInference,
        text: 'generate those files here in the project',
        history: [{ role: 'assistant', content: 'Create index.php, register.php, and calendar.php.' }]
      })
      expect(result).toMatchObject({ intent: 'edit', source: 'bypass', targetFiles: ['calendar.php', 'index.php', 'register.php'] })
      expect(model.requests).toHaveLength(0)
    }
  )
  it('keeps a missing file reference as unresolved requested work without inventing a plan', async () => {
    const resolution = await resolveTaskDecision({ ...options(), text: 'Generate those files here in the project' })
    expect(resolution).toMatchObject({ intent: 'edit', rule: 'missing-file-reference' })
    expect(model.requests).toHaveLength(0)
  })
  it('does not run semantic inference for an unavailable historical reference', async () => {
    expect(await resolveTaskDecision({ ...options(), reference: { status: 'unavailable', paths: [] } }))
      .toMatchObject({ rule: 'unresolved-reference' })
    expect(model.requests).toHaveLength(0)
  })
  const localizedRequests = [
    ['Wire up login in this project', 'edit'],
    ['Fold the retry logic into client.ts', 'edit'],
    ['Dodaj stronę w tym projekcie', 'edit'],
    ['Ajoute la validation dans client.ts', 'edit'],
    ['How could I wire up login?', 'answer'],
    ['¿Cómo cambio client.ts?', 'answer'],
    ['Crea una página en este proyecto', 'edit'],
    ['Créez une page dans ce projet', 'edit'],
    ['Erstelle eine Seite in diesem Projekt', 'edit'],
    ['Crie uma página neste projeto', 'edit'],
    ['¿Cómo se crea una página en este proyecto?', 'answer'],
    ['Comment créer une page dans ce projet ?', 'answer'],
    ['Wie erstelle ich eine Seite in diesem Projekt?', 'answer'],
    ['Como criar uma página neste projeto?', 'answer'],
    ['Crea un cuento sobre un perro', 'answer'],
    ['Aggiungi una pagina in questo progetto', 'edit'],
    ['Maak een pagina in dit project', 'edit'],
    ['Создай страницу в этом проекте', 'edit'],
    ['请在这个项目中添加页面', 'edit'],
    ['このプロジェクトにページを追加してください', 'edit'],
    ['このプロジェクトにページを追加する方法は？', 'answer'],
    ['Come aggiungere una pagina in questo progetto?', 'answer']
  ] as const

  it('blocks a high confidence edit for a localized question', async () => {
    model.response = JSON.stringify({ intent: 'edit', confidence: 1 })
    expect(await resolveTaskDecision({ ...options(), fallback: 'answer', text: '¿Cómo cambio client.ts?' }))
      .toMatchObject({ intent: 'answer', rule: 'semantic-deliverable-guard' })
  })
  it('measures operation and write errors against independent labels', async () => {
    const capture = process.env.ERIS_RESOLVER_CAPTURE
    const replay = process.env.ERIS_RESOLVER_REPLAY
    const responses: string[] = replay ? JSON.parse(readFileSync(replay, 'utf8')) : []
    if (replay) expect(responses).toHaveLength(localizedRequests.length)
    const prompts: unknown[] = []
    for (const profile of ['cold', 'unavailable', 'warm'] as const) {
      if (profile === 'warm' && !capture && !replay) continue
      let abstained = 0, falseEdit = 0, missedEdit = 0, correct = 0
      for (const [index, [text, expected]] of localizedRequests.entries()) {
        model.response = responses[index] ?? ''
        model.requests.length = 0
        const result = await resolveTaskDecision({ ...options(), text, fallback: 'answer',
          skipInference: profile === 'cold' ? 'cold-native-routing-skipped'
            : profile === 'unavailable' ? 'helper-calls-disabled' : undefined })
        if (profile === 'warm') {
          const request = model.requests[0]
          prompts.push(request ? { messages: request.messages, jsonSchema: request.builtinJsonSchema,
            maxTokens: request.maxOutputTokens } : null)
        }
        const abstain = result.rule === 'unresolved-localized-workspace-request'
        if (abstain) abstained++
        else if (result.intent === expected) correct++
        else if (expected === 'edit') missedEdit++
        else if (result.intent === 'edit') falseEdit++
      }
      const edits = localizedRequests.filter(([, label]) => label === 'edit').length
      console.info('Routing corpus', profile, { count: localizedRequests.length, edits, correct, abstained, falseEdit, missedEdit })
      expect(falseEdit).toBe(0)
      if (profile !== 'warm') expect(abstained).toBe(edits)
    }
    if (capture) writeFileSync('node_modules/eris-resolver-input.json', JSON.stringify(prompts))
  })

  for (const resolver of ['unavailable', 'malformed', 'accepted'] as const) {
    it.each(localizedRequests)(`resolves or abstains for %s with a ${resolver} resolver`, async (text, operation) => {
      model.response = resolver === 'accepted' ? JSON.stringify({ intent: operation, confidence: 0.99 }) : 'invalid'
      const result = await resolveTaskDecision({ ...options(), text, fallback: 'answer',
        ...(resolver === 'unavailable' ? { skipInference: 'cold-native-routing-skipped' as const } : {}) })
      const abstains = operation === 'edit' && resolver !== 'accepted'
      expect(result.intent).toBe(abstains ? 'answer' : operation)
      expect(result.rule === 'unresolved-localized-workspace-request').toBe(abstains)
      expect(model.requests).toHaveLength(resolver === 'unavailable' || text.startsWith('How could I') ? 0 : 1)
    })
  }

  it('asks for clarification before dispatch when localized workspace intent is unresolved', async () => {
    const settings = getDefaults()
    settings.agent.helperCalls = 'off'
    const text = 'Crea una página en este proyecto'
    const input = { requestId: 'local-intent', workspacePath: null, model: 'test-provider-model',
      mode: 'agent' as const, settings, text, getSecret: () => null }
    const { plan, task } = await resolveChatTurnContract(input, await planInitialChatTurn(input))
    expect(task.requested?.state).toBe('needs-clarification')
    expect(task.authority).toMatchObject({ tools: 'none', edit: false, execute: 'none' })
    const events = []
    for await (const event of runAgentWithWorkspaceTools({
      ...input, messages: [{ role: 'user', content: text }], turnPlan: plan, temperature: 0
    })) events.push(event)
    expect(events).toContainEqual(expect.objectContaining({ type: 'answer',
      text: expect.stringContaining('Should I make these changes in the project') }))
    expect(model.requests).toHaveLength(0)
  })

  it('uses structured interpretation for an ambiguous request without agent identity prompts', async () => {
    model.response = '{"intent":"review","confidence":0.95}'
    expect(await resolveTaskIntent(options())).toBe('review')
    expect(model.requests[0]?.tools).toBeUndefined()
    expect(model.requests[0]?.builtinJsonSchema).toBeDefined()
  })
  it('fails to a plan when an ambiguous mutation cannot be interpreted', async () => {
    model.response = 'Just overwrite the file.'
    expect(await resolveTaskIntent(options())).toBe('plan')
  })
  it('preserves explicit review and implementation requests without extra inference', async () => {
    expect(
      await resolveTaskIntent({
        ...options(),
        text: 'Review the code, improve it for the Airbnb website',
        fallback: 'review'
      })
    ).toBe('review')
    expect(await resolveTaskIntent({ ...options(), text: 'Implement those improvements' })).toBe(
      'edit'
    )
    expect(model.requests).toHaveLength(0)
  })
  it('keeps Ask mode from receiving a semantic execution decision', async () => {
    model.response = '{"intent":"edit","confidence":0.99}'
    expect(await resolveTaskIntent({ ...options(), mode: 'ask' })).toBe('explore')
  })
})
describe('semantic outcome check', () => {
  const plan: TurnPlan = {
    intent: 'review',
    agentId: 'reviewer',
    agentName: 'Reviewer',
    mode: 'agent',
    models: { chat: 'local:test', tools: 'local:test' },
    toolPolicy: 'read',
    requiresTools: true,
    reason: 'test',
    method: 'heuristic'
  }
  it('replays a canonical snapshot after the workspace or role changes', () => {
    const root = mkdtempSync(join(tmpdir(), 'eris-compiler-'))
    const request = {
      plan: { ...plan, mode: 'ask' as const, toolPolicy: 'full' as const }, workspacePath: root,
      text: 'Review the existing app without changing files.'
    }
    const snapshot = captureTaskInput(request)
    const result = compileTaskContract(snapshot)
    request.plan.intent = 'edit'
    rmSync(root, { recursive: true, force: true })
    expect(compileTaskContract(snapshot)).toEqual(result)
    expect(result.intent).toBe('review')
    expect(result.authority).toMatchObject({ edit: false, execute: 'none', externalEffects: false })
  })

  const task = () =>
    createTaskContract({ workspacePath: null, text: 'Review booking behavior', plan })
  it('bounds an evaluator that ignores abort without claiming execution failed', async () => {
    model.stall = true
    const verdict = await reviewTaskOutcome({ ...options(), task: task(), answer: 'Reviewed booking behavior.', evidence: [], timeoutMs: 10 })
    expect(verdict).toMatchObject({ verdict: 'unresolved', failure: 'timeout' })
  })
  it('distinguishes malformed evaluator output from a valid partial verdict', async () => {
    model.response = 'not JSON'
    expect(await reviewTaskOutcome({ ...options(), task: task(), answer: 'Reviewed', evidence: [] }))
      .toMatchObject({ verdict: 'unresolved', failure: 'malformed-json' })
  })
  it('returns a bounded verdict from observed evidence without executing tools', async () => {
    model.response =
      '{"verdict":"supported","reason":"The finding identifies the unchecked booking date in the inspected source."}'
    const verdict = await reviewTaskOutcome({
      ...options(),
      task: task(),
      answer: 'booking.php accepts invalid dates',
      evidence: ['read_file booking.php: ok; no date validation']
    })
    expect(verdict.verdict).toBe('supported')
    expect(model.requests[0]?.tools).toBeUndefined()
  })
  it('retains uncertainty when a long answer was reviewed through obligation excerpts', async () => {
    model.response = '{"verdict":"supported","reason":"Selected excerpt looks complete"}'
    const verdict = await reviewTaskOutcome({
      ...options(),
      task: task(),
      answer: 'prefix '.repeat(20000) + ' booking dates are validated at the end',
      evidence: ['Inspected booking.php']
    })
    expect(verdict.verdict).toBe('unresolved')
    expect(verdict.coverage?.truncated).toBe(true)
    expect(verdict.coverage?.obligations.length).toBeGreaterThan(0)
  })
  it('marks an invalid evaluator response unresolved rather than treating it as success', async () => {
    model.response = '{"verdict":"done","reason":"Looks good"}'
    expect(
      (await reviewTaskOutcome({ ...options(), task: task(), answer: 'Done', evidence: [] }))
        .verdict
    ).toBe('unresolved')
  })
})

describe('outcome review judges the workspace changes (#501)', () => {
  const editPlan: TurnPlan = {
    intent: 'edit', agentId: 'composer', agentName: 'Composer', mode: 'agent',
    models: { chat: 'local:test', tools: 'local:test' }, toolPolicy: 'edit',
    requiresTools: true, reason: 'test', method: 'heuristic'
  }
  const HELLO = '<!DOCTYPE html>\n<html>\n<body>\n<h1>Hello</h1>\n<button>Click me</button>\n</body>\n</html>\n'
  let ws = ''
  beforeEach(() => {
    ws = realpathSync(mkdtempSync(join(tmpdir(), 'eris-outcome-')))
  })
  const editTask = (text: string) => createTaskContract({ workspacePath: ws, text, plan: editPlan })
  const change = (path: string, excerpt = HELLO) => ({ path, op: 'create', excerpt })

  it('accepts three requested files written in this run without a model call', async () => {
    for (const name of ['index.html', 'about.html', 'contact.html']) writeFileSync(join(ws, name), HELLO)
    const task = editTask('Create index.html, about.html and contact.html')
    expect(task.requested?.targetFiles).toHaveLength(3)
    const verdict = await reviewTaskOutcome({
      ...options(), task, answer: 'Next, I will run a cat command to verify.', evidence: [],
      changes: ['index.html', 'about.html', 'contact.html'].map((path) => change(path))
    })
    expect(verdict).toEqual({ verdict: 'supported', reason: 'All requested files were written in this run.' })
    expect(model.requests).toHaveLength(0)
  })

  it('calls the model when a requested file was not written', async () => {
    writeFileSync(join(ws, 'index.html'), HELLO)
    model.response = '{"verdict":"partial","reason":"about.html was not created."}'
    const verdict = await reviewTaskOutcome({
      ...options(), task: editTask('Create index.html and about.html'), answer: 'Created index.html.', evidence: [],
      changes: [change('index.html')]
    })
    expect(verdict.verdict).toBe('partial')
    expect(model.requests).toHaveLength(1)
  })

  it('does not shortcut a requested file that fails the artifact parser', async () => {
    writeFileSync(join(ws, 'hello.html'), '<div><footer></div>')
    model.response = '{"verdict":"partial","reason":"broken"}'
    await reviewTaskOutcome({
      ...options(), task: editTask('Create hello.html'), answer: 'Created hello.html.', evidence: [],
      changes: [change('hello.html', '<div><footer></div>')]
    })
    expect(model.requests).toHaveLength(1)
  })

  it('puts the changes, not just the answer, in the review prompt', async () => {
    model.response = '{"verdict":"supported","reason":"hello.html has the heading and button."}'
    await reviewTaskOutcome({
      ...options(), task: editTask('Add a heading and a button to the page'), answer: 'I will run a cat command to verify.',
      evidence: [], changes: [change('hello.html')]
    })
    const messages = model.requests[0]!.messages as Array<{ role: string; content: string }>
    const report = JSON.parse(messages[1]!.content) as { changes: Array<{ path: string; op: string; excerpt: string }> }
    expect(report.changes).toEqual([{ path: 'hello.html', op: 'create', excerpt: HELLO }])
    expect(messages[0]!.content).toMatch(/workspace changes listed in `changes`/)
    expect(messages[0]!.content).toMatch(/the verdict is supported/)
  })
})

describe('OutcomeEvidence.changes (#501)', () => {
  const diff = (path: string, before: string | null, after: string, op: 'write' | 'delete' = 'write') =>
    ({ type: 'diff', diff: { checkpointId: 'c', opIndex: 0, path, before, after, op } }) as const

  it('keeps the latest state per file, and a created file stays created', async () => {
    const { OutcomeEvidence } = await import('../electron/main/services/chat-turn')
    const evidence = new OutcomeEvidence()
    evidence.observe(diff('hello.html', null, '<h1>v1</h1>'))
    evidence.observe(diff('hello.html', '<h1>v1</h1>', '<h1>v2</h1>'))
    evidence.observe(diff('style.css', 'a{}', 'b{}'))
    evidence.observe(diff('old.txt', 'x', '', 'delete'))
    expect(evidence.changes).toEqual([
      { path: 'hello.html', op: 'create', excerpt: '<h1>v2</h1>' },
      { path: 'style.css', op: 'modify', excerpt: 'b{}' },
      { path: 'old.txt', op: 'delete', excerpt: '' }
    ])
  })

  it('bounds the excerpt and the number of files', async () => {
    const { OutcomeEvidence } = await import('../electron/main/services/chat-turn')
    const evidence = new OutcomeEvidence()
    for (let i = 0; i < 9; i++) evidence.observe(diff(`f${i}.txt`, null, 'x'.repeat(5000)))
    expect(evidence.changes).toHaveLength(6)
    expect(evidence.changes[0]!.path).toBe('f3.txt')
    expect(evidence.changes[0]!.excerpt).toHaveLength(1500)
  })
})


describe('resolved action summary (#469)', () => {
  it('describes edit, read-only and missing-reference contracts without inventing authority', async () => {
    const { taskActionSummary } = await import('../src/shared/task-contract')
    const { createTaskContract } = await import('../electron/main/services/task-intake')
    const make = (text: string, intent: TurnPlan['intent'], toolPolicy: TurnPlan['toolPolicy']) => createTaskContract({
      taskId: 'summary', threadId: null, workspacePath: realpathSync(tmpdir()), text,
      plan: { intent, toolPolicy, agentId: 'composer', agentName: 'Composer', mode: 'agent',
        models: { chat: 'builtin:composer-lite', tools: 'builtin:composer-lite' }, requiresTools: true,
        reason: 'test', method: 'heuristic' }
    })
    const edit = make('Add a footer to index.html', 'edit', 'edit')
    expect(taskActionSummary(edit)).toContain('Edit')
    expect(taskActionSummary(edit)).toContain('file edits allowed')
    const review = make('Review this project', 'review', 'read')
    expect(taskActionSummary(review)).toContain('Review')
    expect(taskActionSummary(review)).not.toContain('file edits allowed')
    review.requested!.state = 'needs-clarification'
    expect(taskActionSummary(review)).toBe('Needs clarification · no changes allowed')
  })
})
