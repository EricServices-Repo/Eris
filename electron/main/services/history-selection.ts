import type { TaskContract } from '../../../src/shared/task-contract'
import type { ChatPromptInput } from '../../../src/shared/settings-schema'
import { modelHistoryContent } from '../../../src/shared/posted-answer'

/** Both sides of the last three exchanges fit even when each message is very long. */
const MIN_RECENT_MESSAGES = 6
const SUMMARY_MIN_CHARS = 2_200
const SUMMARY_CHARS_PER_MESSAGE = 184

export function compactHistory(
  history: ChatPromptInput['history'],
  maxChars: number
): { recent: ChatPromptInput['history']; summary: string; coveredSourceIds: string[]; omitted: number; shortened: number } {
  // Host status notes in stored replies are for the user, not the model (#502). Both
  // callers go through here, so recall coverage and the prompt see the same text.
  const messages = history
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) =>
      message.role === 'assistant' ? { ...message, content: modelHistoryContent(message.content || '') } : message
    )
    .filter((message) => message.role === 'user' || message.content)
  maxChars = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0
  if (!maxChars) return { recent: [], summary: '', coveredSourceIds: [], omitted: messages.length, shortened: 0 }
  // Reserve space for both sides of the conversation: a long model answer
  // must not evict the user's request that defines what "those changes" means.
  // Charge excerpts and recent turns against the same allocation.
  const needsSummary = messages.length > MIN_RECENT_MESSAGES &&
    messages.reduce((sum, message) => sum + message.content.length, 0) > maxChars
  const summaryChars = needsSummary ? Math.min(
    Math.floor(maxChars / 3),
    Math.max(SUMMARY_MIN_CHARS, Math.floor(maxChars / 8))
  ) : 0
  const recentChars = maxChars - summaryChars
  const perMessage = Math.floor(
    recentChars / Math.max(1, Math.min(MIN_RECENT_MESSAGES, messages.length))
  )
  if (!perMessage) return { recent: [], summary: '', coveredSourceIds: [], omitted: messages.length, shortened: 0 }
  let firstSelected = messages.length
  let spent = 0
  while (firstSelected > 0) {
    const cost = Math.min(perMessage, messages[firstSelected - 1]!.content?.length ?? 0)
    if (messages.length - firstSelected >= MIN_RECENT_MESSAGES && spent + cost > recentChars) break
    spent += cost
    firstSelected--
  }
  const tail = messages.slice(firstSelected)
  const selected = tail.map((message) => {
    const content = message.content || ''
    if (content.length <= perMessage) return message
    const marker = '\n[earlier content shortened]\n'
    if (perMessage <= marker.length) return { ...message, content: content.slice(0, perMessage) }
    const keep = perMessage - marker.length
    const head = Math.ceil(keep * 0.65)
    return {
      ...message,
      content: content.slice(0, head) + marker + (keep > head ? content.slice(-(keep - head)) : '')
    }
  })

  const older = messages.slice(0, firstSelected)
  const summary = !summaryChars ? '' : older
    .slice(-Math.ceil(summaryChars / SUMMARY_CHARS_PER_MESSAGE))
    .map((message) => {
      const who = message.role === 'user' ? 'User' : message.agentName || 'Assistant'
      const excerpt = message.content.replace(/\s+/g, ' ').trim().slice(0, 240)
      return excerpt ? `${who}: ${excerpt}` : ''
    })
    .filter(Boolean)
    .join('\n')
    .slice(-summaryChars)
  // A shortened turn/summary does not cover the complete source. Never suppress
  // its unrepresented history merely because a prefix was admitted.
  const coveredSourceIds = tail.flatMap((message) =>
    message.id && message.content.length <= perMessage ? [message.id] : []
  )
  return {
    recent: selected, summary, coveredSourceIds, omitted: firstSelected,
    shortened: tail.filter((message) => message.content.length > perMessage).length
  }
}

export function intakeHistory(history: Array<{ role: string; content: string }>) {
  const turns = history.flatMap(({ role, content }) =>
    role === 'user' || role === 'assistant' ? [{ role: role as 'user' | 'assistant', content }] : []
  ).slice(-MIN_RECENT_MESSAGES)
  return compactHistory(turns, turns.length * 1200).recent
}

type Selection = {
  request: string
  permissions: TaskContract['authority'] | ChatPromptInput['mode']
  sources: string[]
  files: string[]
  obligations: string[]
  unresolved?: string
}

export function taskSelection(task: TaskContract): Selection {
  return {
    request: task.originalText, permissions: task.authority,
    sources: task.referenceBinding?.status === 'bound'
      ? task.referenceBinding.sources.map(source => source.messageId) : [],
    files: [...new Set([...(task.requested?.targetFiles ?? []),
      ...task.recommendations.flatMap(item => item.targets ?? [])])],
    obligations: task.interpretation?.obligations.map(item => item.text) ?? [],
    unresolved: task.requested?.targetQuestion?.text ?? task.referenceBinding?.reason
  }
}

/** Required fields travel in the task/user blocks. Only evidence consumes history space. */
export function projectHistory(history: ChatPromptInput['history'], maxChars: number,
  required: Selection, stage: 'intake' | 'execution') {
  const pinned = new Set(required.sources)
  const omissions: Array<{ id: string; reason: 'unrelated' | 'budget' | 'shortened' | 'bound-record' }> = []
  const focused = pinned.size > 0 || required.files.length > 0
  const candidates = history.filter((message, index) => {
    if (!focused || history.length <= MIN_RECENT_MESSAGES || (message.id && pinned.has(message.id))) return true
    if (index >= history.length - 2 || required.files.some(file => message.content.includes(file))) return true
    if (message.id) omissions.push({ id: message.id, reason: 'unrelated' })
    return false
  })
  // A bound proposal outranks intervening discussion. Restore chronological order for delivery.
  const priority = candidates.filter(m => m.id && pinned.has(m.id))
  const ordered = priority.length ? [...candidates.filter(m => !m.id || !pinned.has(m.id)), ...priority] : candidates
  const projection = compactHistory(ordered, maxChars)
  const order = new Map(history.map((m, i) => [m.id, i]))
  if (priority.length) projection.recent.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  const admitted = new Set(projection.recent.map(m => m.id))
  const covered = new Set(projection.coveredSourceIds)
  for (const { id } of candidates) if (id && !covered.has(id))
    omissions.push({ id, reason: admitted.has(id) ? 'shortened' : 'budget' })
  for (const id of pinned) if (!order.has(id)) omissions.push({ id, reason: 'bound-record' })
  return { ...projection, omitted: projection.omitted + history.length - candidates.length,
    plan: { version: 1 as const, stage, required, omissions } }
}

export function executionHistory(history: ChatPromptInput['history'], maxChars: number, task?: TaskContract) {
  return task ? projectHistory(history, maxChars, taskSelection(task), 'execution') : compactHistory(history, maxChars)
}
