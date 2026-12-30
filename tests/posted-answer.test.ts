import { chatRestoreAction } from '../src/shared/chat-jobs'
import { cleanAnswerMarkers, displayedTerminalReply, finalizePostedAnswer, modelHistoryContent, upsertTerminalReply, visibleOutcomeAssessment } from '../src/shared/posted-answer'
import type { ChatMessage, ChatThread } from '../src/shared/settings-schema'
import { describe, expect, it } from 'vitest'
import {
  capReasoning,
  MAX_REASONING_CHARS,
  promoteThinkingToAnswer,
  REASONED_WITHOUT_ANSWER,
  REASONING_TRIMMED,
  stripAnswerFromThinking
} from '../src/shared/posted-answer'

describe('failed terminal reply reconciliation (#449)', () => {
  it('preserves paged history and replaces duplicate request snapshots with their evidence', () => {
    const user: ChatMessage={id:'user',role:'user',content:'Fix booking',createdAt:1}
    const thread: ChatThread={id:'thread',title:'Booking',model:'local:test',createdAt:1,updatedAt:1,
      messages:[user],messageOffset:20,messageCount:21}
    const partial: ChatMessage={id:'request:assistant',role:'assistant',content:'Partial booking implementation',createdAt:2,
      contextResult:{taskId:'request',terminal:'failed',projectRoot:null,changedFiles:['booking.ts']}}
    const once=upsertTerminalReply(thread,partial)
    const twice=upsertTerminalReply(once,{...partial,content:'Partial booking implementation. Failed.'})
    expect(twice.messages).toHaveLength(2)
    expect(twice.messages[0]).toEqual(user)
    expect(twice.messages[1]?.contextResult?.changedFiles).toEqual(['booking.ts'])
    expect(twice.messageOffset).toBe(20)
    expect(twice.messageCount).toBe(22)
  })
})

describe('late reply ordering (#528)', () => {
  const userA: ChatMessage = { id: 'a:user', role: 'user', content: 'A', createdAt: 1 }
  const userB: ChatMessage = { id: 'b:user', role: 'user', content: 'B', createdAt: 2 }
  const reply: ChatMessage = { id: 'a:assistant', role: 'assistant', content: 'Partial', createdAt: 3 }
  const thread: ChatThread = { id: 'thread', title: 'Test', model: 'local:test', createdAt: 1, updatedAt: 2, messages: [userA, userB] }
  it('inserts a late reply immediately after its user message', () => {
    expect(upsertTerminalReply(thread, reply).messages.map(message => message.id)).toEqual(['a:user', 'a:assistant', 'b:user'])
  })
  it('appends if the user message is absent', () => {
    expect(upsertTerminalReply({ ...thread, messages: [userB] }, reply).messages.map(message => message.id)).toEqual(['b:user', 'a:assistant'])
  })
  it('replaces an existing reply in place', () => {
    const existing = { ...thread, messages: [userA, reply, userB] }
    expect(upsertTerminalReply(existing, { ...reply, content: 'Final' }).messages.map(message => message.id)).toEqual(['a:user', 'a:assistant', 'b:user'])
    expect(upsertTerminalReply(existing, { ...reply, content: 'Final' }).messages[1]?.content).toBe('Final')
  })
})

describe('promoteThinkingToAnswer', () => {
  const routing =
    'Route: Auto → Composer · edit · local:qwen25-coder-7b\nPlan: Inspect affected code and project rules → Make the requested changes → Run relevant verification → Summarize the diff.'
  it.each(['Could not identify the requested project.', 'No agents configured', 'Done.'])(
    'keeps an explicit answer even when routing text is longer: %s',
    (answer) => {
      expect(promoteThinkingToAnswer(answer, routing)).toBe(answer)
    }
  )
  it('does not present routing or a plan preamble as a missing answer', () => {
    expect(promoteThinkingToAnswer('', routing)).toBe('')
  })

  it('posts the thinking reply when the body is only the tool log', () => {
    const thinking =
      'This project is a calculator. src/main.ts adds numbers and src/App.tsx draws the keypad.'
    const content = 'Finished: Review this project\n\nWhat I did:\n• Inspected .'
    expect(promoteThinkingToAnswer(content, thinking)).toBe(thinking)
  })

  it('does not promote a tool log out of thinking', () => {
    const content = 'This project is a calculator in src/main.ts and the keypad is in src/App.tsx.'
    const thinking =
      'Finished: Review this project\n\nWhat I did:\n• Inspected .\n• Failed read_file steve-embling/.eris/rules/README.md'
    expect(promoteThinkingToAnswer(content, thinking)).toBe(content)
  })

  it('removes the reply from the thinking trace', () => {
    const answer = 'This project is a calculator in src/main.ts and the keypad is in src/App.tsx.'
    expect(stripAnswerFromThinking(answer, answer)).toBe('')
    expect(stripAnswerFromThinking(`Route: Auto\n\n${answer}`, answer)).toBe('Route: Auto')
    expect(
      stripAnswerFromThinking(
        'This is the whole reply in a paragraph.',
        'This is the whole reply in a paragraph.'
      )
    ).toBe('')
  })
})

it('finalizes identical durable and visible replies for image-only, stopped and empty turns', () => {
  expect(finalizePostedAnswer('', '', false, true)).toEqual({ content: '', thinking: '', reasoning: '' })
  expect(finalizePostedAnswer('Partial answer', '— Step', true, false)).toEqual({
    content: 'Partial answer',
    thinking: '— Step',
    reasoning: ''
  })
  expect(finalizePostedAnswer('', '', false, false).content).toContain('ended without a response')
})

it('cleans protocol framing while preserving ordinary text and fenced code (#507)', () => {
  expect(cleanAnswerMarkers('[Composer]\nDONE\n## DONE Summary\nWork is done.')).toBe('## Summary\nWork is done.')
  expect(cleanAnswerMarkers('We are done with the work.')).toBe('We are done with the work.')
  expect(cleanAnswerMarkers('```text\nDONE\n## DONE Summary\n```')).toBe('```text\nDONE\n## DONE Summary\n```')
  expect(displayedTerminalReply('Partial', 'stopped')).toEqual({ content: 'Partial', badge: 'Stopped' })
  expect(displayedTerminalReply('Partial\n\n_(incomplete)_')).toEqual({ content: 'Partial', badge: 'Incomplete' })
  expect(finalizePostedAnswer('', '— Working', true, false).content).toBe('')
})

describe('host notes in model history (#502)', () => {
  it('drops outcome verdicts and status notes but keeps what the model said', () => {
    const stored =
      'Added the button to todo.html.\n\nOutcome check: unresolved. Semantic assessment timed out; this does not establish whether the implementation succeeded.'
    expect(modelHistoryContent(stored)).toBe('Added the button to todo.html.')
    expect(modelHistoryContent('Partial work.\n\nPartial response: the request failed before completion. Applied changes: a.ts.'))
      .toBe('Partial work.')
    expect(modelHistoryContent('Draft.\n\nStopped. Applied changes: a.ts. Remaining work may be incomplete.')).toBe('Draft.')
    expect(modelHistoryContent('Some text\n\n_(stopped)_')).toBe('Some text')
    expect(modelHistoryContent('Done.\n\nTask result could not be saved. Applied changes are preserved.')).toBe('Done.')
  })
  it('keeps prose that merely mentions an outcome check', () => {
    const text = 'The outcome check in task-outcome.ts uses a 15 second deadline.'
    expect(modelHistoryContent(text)).toBe(text)
  })
})

describe('visible outcome assessment (#500, #502)', () => {
  it('shows a real finding and hides a reviewer that did not run', () => {
    expect(visibleOutcomeAssessment({ status: 'partial', reason: 'Missing date check.' }))
      .toEqual({ label: 'Outcome check: partial', reason: 'Missing date check.' })
    expect(visibleOutcomeAssessment({ status: 'unresolved', failure: 'timeout', reason: 'timed out' })).toBeNull()
    expect(visibleOutcomeAssessment({ status: 'unresolved', failure: 'reference-unavailable', reason: 'gone' }))
      .toEqual({ label: 'Outcome check: unresolved', reason: 'gone' })
    expect(visibleOutcomeAssessment({ status: 'supported' })).toBeNull()
    expect(visibleOutcomeAssessment({ status: 'not-run' })).toBeNull()
    expect(visibleOutcomeAssessment(undefined)).toBeNull()
  })
})

describe('model reasoning in posted replies (#573)', () => {
  it('passes reasoning through and never promotes it into the answer', () => {
    const reasoning = 'I should read the config first and then explain the timeout setting in detail.'
    const result = finalizePostedAnswer('The timeout is 30s.', '— read_file config.ts', false, false, reasoning)
    expect(result.content).toBe('The timeout is 30s.')
    expect(result.reasoning).toBe(reasoning)
    expect(result.thinking).toBe('— read_file config.ts')
  })

  it('explains an empty reply from a model that only reasoned', () => {
    const result = finalizePostedAnswer('', '', false, false, 'long deliberation')
    expect(result.content).toBe(REASONED_WITHOUT_ANSWER)
    expect(result.reasoning).toBe('long deliberation')
  })

  it('caps saved reasoning and keeps its end', () => {
    const capped = capReasoning('a'.repeat(MAX_REASONING_CHARS) + 'END')
    expect(capped.length).toBe(MAX_REASONING_CHARS)
    expect(capped.startsWith(REASONING_TRIMMED)).toBe(true)
    expect(capped.endsWith('END')).toBe(true)
    expect(capReasoning('short')).toBe('short')
  })
})

it('rejects stale chat snapshots across sends, terminals and workspace switches', () => {
  const scope = { workspacePath: '/project-a', threadId: 'chat' }
  const slot = { activeId: null, lastIdAtLookup: null, lastId: null, terminal: false }
  const job = { ...scope, id: 'old' }
  expect(chatRestoreAction(job, scope, slot)).toBe('restore')
  expect(chatRestoreAction(job, scope, { ...slot, activeId: 'new' })).toBe('ignore')
  expect(chatRestoreAction(job, scope, { ...slot, lastId: 'new' })).toBe('ignore')
  expect(chatRestoreAction(job, scope, { ...slot, terminal: true })).toBe('refresh')
  expect(chatRestoreAction(job, { ...scope, workspacePath: '/project-b' }, slot)).toBe('ignore')
  expect(chatRestoreAction(job, { ...scope, threadId: 'other' }, slot)).toBe('ignore')
})
