import { projectHistory } from './history-selection'
import { INTENT_GUIDE, INTENT_RULES } from '../../../src/shared/intent-guide'
import { z } from 'zod'
import type { AppSettings, ChatIntent } from '../../../src/shared/settings-schema'
import type { IntentResolution } from '../../../src/shared/task-contract'
import { streamModelChat } from './chat-runtime'
import { createTaskDeadline, drainUntilStopped } from './task-deadline'
import { resolveFileRequest } from '../../../src/shared/file-request'
import {
  asksForDirectEdit,
  asksForEditClause,
  asksForCodeDestination,
  asksForCodeExample,
  asksForCreativeWriting,
  asksForDesignAnswer,
  asksForRecommendations,
  asksForWorkspaceInspection,
  asksForPlan,
  asksForVerification,
  asksToCodeWorkspace,
  asksToImplementChanges,
  asksWorkspaceQuestion,
  needsWebLookup,
  withoutLeadingScope
} from '../../../src/shared/agent-contract'
import {
  effectConstraints,
  providedReviewOperands,
  isQuotedContentOnly,
  requestTextForIntent
} from '../../../src/shared/task-interpretation'

const intents = [
  'answer',
  'explore',
  'review',
  'plan',
  'verify',
  'edit',
  'run',
  'capability'
] as const

/** The resolver reply is validated at runtime; a provider honoring the JSON schema is not assumed. */
const ResolverReplySchema = z
  .object({
    intent: z.enum(intents),
    confidence: z.number().min(0).max(1)
  })
  .strict()

/** Self-reported confidence below this never changes the route. */
export const RESOLVER_MIN_CONFIDENCE = 0.8
export const RESOLVER_TIMEOUT_MS = 1_500

export interface ResolveTaskInput {
  text: string
  fallback: ChatIntent
  settings: AppSettings
  model: string
  mode: 'ask' | 'agent'
  history?: Array<{ id?: string; role: string; content: string }>
  reference?: { sources?: string[]; status: 'bound' | 'ambiguous' | 'unavailable'; paths: string[] }
  signal?: AbortSignal
  getSecret: (key: string) => string | null
  timeoutMs?: number
  omitModelHistory?: boolean
  skipInference?: 'cold-native-routing-skipped' | 'remote-auto-routing-skipped' | 'helper-calls-disabled'
}

/**
 * High-confidence requests that need no inference, each with a stable rule ID.
 * Feature nouns (“test data”, “checks that verify”) are excluded by the helpers themselves.
 */
export function resolverBypassRule(text: string, fallback: ChatIntent): string | null {
  // Quoted content alone never becomes an instruction, so nothing is left to resolve.
  if (isQuotedContentOnly(text)) return 'quoted-content-only'
  if (providedReviewOperands(text).length) return 'provided-source-review'
  const t = withoutLeadingScope(requestTextForIntent(text))
  if (/^(?:please\s+)?explain\s+how\s+to\s+(?:implement|build|create|add|write)\b/i.test(t) &&
      !asksForEditClause(t) && ['answer', 'explore'].includes(fallback)) return 'explain-approach'
  if (asksForCreativeWriting(t)) return fallback === 'answer' ? 'creative-writing' : null
  if (fallback === 'capability') return 'capability-question'
  if (asksForWorkspaceInspection(t) && ['review', 'explore', 'edit'].includes(fallback)) return 'workspace-inspection'
  if (needsWebLookup(t)) return 'web-lookup'
  if (/^(?:please\s+)?review\b/i.test(t) && ['review', 'explore'].includes(fallback))
    return 'leading-review'
  // A requested code artifact with no destination may belong in chat. Resolve the
  // destination before an imperative grants edit authority; never bypass into a patch.
  if (fallback === 'edit' && unresolvedCodeDestination(t)) return null
  if (asksToCodeWorkspace(t)) return 'code-workspace'
  if (asksToImplementChanges(t)) return 'implement-changes'
  if (asksForRecommendations(t)) return 'recommendations'
  if (asksForDirectEdit(t)) return 'direct-edit'
  if (asksForPlan(t)) return 'explicit-plan'
  if (asksForVerification(t)) return 'explicit-verification'
  // Explicit imperative commands need no additional inference.
  if (
    /^(?:can|could|would)\s+you\s+(?:please\s+)?(?:implement|fix|write|build|create|add|refactor)\b/i.test(
      t
    )
  )
    return 'modal-imperative'
  if (
    /^(?:please\s+)?(?:implement|fix|write|build|create|delete|rename|add|run|execute|improve|refactor)\b/i.test(
      t
    )
  )
    return 'imperative'
  return null
}

/**
 * “Write a clear implementation of X in Java?” asks for code but names no file or
 * project to put it in. That is a chat example unless the semantic resolver, which
 * sees the conversation, says otherwise; “add it to src/api.ts” names a destination.
 */
export function unresolvedCodeDestination(text: string): boolean {
  if (asksForCodeDestination(text)) return false
  if (asksForCodeExample(text)) return true
  // “Can you write feature flags that …?” names neither a file nor this project.
  return (
    /^(?:can|could|would)\s+you\s+(?:please\s+)?(?:write|build|create)\b/i.test(text) &&
    !asksWorkspaceQuestion(text)
  )
}

/** A question about how something would be done, rather than a request to do it. */
export function asksAboutApproach(text: string): boolean {
  const t = requestTextForIntent(text)
  if (/^\s*(?:how|what|why|can we|could we|should we)\b/i.test(t)) return true
  if (/\bwhat(?:'s| is)\s+(?:the|a)\s+(?:safest|best|right|cleanest)\s+(?:way|approach)\b/i.test(t))
    return true
  // “I'm looking for a clean way to do TOTP with Express?” asks for an approach too.
  if (
    /\blooking\s+for\s+(?:a|the)\s+(?:clean|cleaner|good|better|simple|solid|sensible|standard|best|right)\s+(?:way|approach|pattern)\b/i.test(
      t
    )
  )
    return true
  // “I want X to be easy to reason about. How would you write it?”
  return t
    .split(/(?<=[.?!;])\s+/)
    .some((sentence) =>
      /^(?:so\s+|then\s+)?(?:how\s+(?:would|should|could|might)\s+(?:you|i|we|one)|what\s+would\s+(?:you|it)|what(?:'s|\s+is)\s+the\s+(?:best|right|cleanest)\s+way)\b/i.test(
        sentence
      )
    )
}

const PRONOUN = /\b(?:this|that|it|those|these|them)\b/i
/** A demonstrative bound to something that already exists: “this code”, “that bug”. */
const PROJECT_DEMONSTRATIVE =
  /\b(?:this|that|these|those)\s+(?:code|file|files|repo|repository|project|codebase|function|method|class|module|component|bug|error|issue|implementation|change|changes|diff|pr|test|tests|endpoint|query|script|service)\b/i
const SCAFFOLDING = new Set(
  'how what why when which would could should can do does did you i we me us one so then please to the a an is are best right way approach solve fix handle implement write make do go about tackle structure'.split(
    ' '
  )
)
/**
 * Whether a pronoun may bind the request to existing material. “I keep hitting per-user
 * rate limiting problems. How would you solve it in Kotlin?” — “it” is the problem named
 * in the same request. With no antecedent in the request (“could we make this easier?”,
 * “fix it” after a finding) the referent lies outside it, so the binding is kept.
 * Quoted text is already removed by requestTextForIntent and has no routing effect.
 */
export function pronounRefersToProject(text: string): boolean {
  if (PROJECT_DEMONSTRATIVE.test(text)) return true
  const pronoun = PRONOUN.exec(text)
  if (!pronoun) return false
  // A described subject before the pronoun is its antecedent: problem-anaphora.
  // Question scaffolding (“how would you solve”) describes nothing.
  const contentWords = text
    .slice(0, pronoun.index)
    .toLowerCase()
    .split(/[^a-z0-9+#-]+/)
    .filter((word) => word && !SCAFFOLDING.has(word))
  return contentWords.length < 2
}

/** Resolve meaning independently of worker identity. A failed resolver grants no new effects. */
export async function resolveTaskIntent(input: ResolveTaskInput): Promise<ChatIntent> {
  return (await resolveTaskDecision(input)).intent
}

// Recognize a bounded set of direct wording so ambiguous workspace requests
// can ask for clarification when no classifier decision is available.
function unresolvedLocalizedEdit(text: string): boolean {
  const request = requestTextForIntent(text).trim().normalize('NFC')
  // A localized imperative is a reason to clarify when resolution fails.
  // It never grants authority. Keep questions and quoted examples out of this fallback.
  if (/[?？]$/.test(request)) return false
  if (/^(?:请|請)?(?:在|修改|创建|建立|添加).*(?:此|这个|這個|当前|當前)(?:项目|專案)/u.test(request) ||
      /^(?:この|現在の)プロジェクト.*(?:作成|修正|追加|変更)して(?:ください)?[。！!]?$/u.test(request)) return true
  // A concrete file operand or workspace destination makes an unfamiliar
  // imperative ambiguous, even when it does not use an English edit verb.
  if (/^(?:please\s+)?(?:wire up|hook up|put together|fold|swap out|port|migrate|replace|refactor|integrate|incorpora|agrega|ajoute|adaptez|integre|füge|baue|integra|implemente|umieść|dodaj|utwórz|ekle|oluştur)\s/iu.test(request) &&
      /(?:[\w-]+\.(?:tsx?|jsx?|py|html|css|php|rs|go|java|vue|json)\b|\b(?:workspace|repo|project|proyecto|projet|projekt|projeto|progetto|projekcie|projeye)\b)/iu.test(request)) return true
  const imperative = /^(?:aggiungi|crea|correggi|wijzig|maak|voeg|создай|измени|добавь|modifica|corrige|añade|crée|créez|modifiez|corrigez|ajoutez|erstelle|erstellen sie|ändere|ändern sie|korrigiere|crie|altere|corrija|adicione)\s/iu
  const project = /(?:in questo progetto|in dit project|en (?:este|el) proyecto|dans (?:ce|le) projet|in (?:diesem|dem) projekt|(?:neste|no) projeto)\b/iu
  return imperative.test(request) && (/[\w-]+\.(?:tsx?|jsx?|py|html|css|php|rs|go|java|vue|json)\b/iu.test(request) || project.test(request) || /в (?:этом |текущем )?проекте(?:\s|[.!]|$)/iu.test(request) || asksForCodeDestination(request))
}

/** The resolved intent with its source, rule, failure reason and timing. */
export async function resolveTaskDecision(input: ResolveTaskInput): Promise<IntentResolution> {
  const startedAt = Date.now()
  const done = (decision: Omit<IntentResolution, 'initialIntent' | 'durationMs'>) => ({
    ...decision,
    initialIntent: input.fallback,
    durationMs: Date.now() - startedAt
  })
  input.signal?.throwIfAborted()
  const bypass = resolverBypassRule(input.text, input.fallback)
  const text = requestTextForIntent(input.text)
  const files = input.fallback === 'edit'
    ? resolveFileRequest(input.text, input.history, input.reference)
    : null
  if (files) {
    if (files.state === 'resolved')
      return done({ intent: 'edit', source: 'bypass', rule: 'generate-referenced-files', targetFiles: files.paths })
    return done({
      intent: 'edit',
      source: 'fallback',
      rule: files.state === 'ambiguous' ? 'ambiguous-file-reference' : 'missing-file-reference'
    })
  }
  if (input.reference && input.reference.status !== 'bound')
    return done({ intent: input.fallback, source: 'bypass', rule: 'unresolved-reference' })
  if (
    !bypass &&
    input.fallback === 'answer' &&
    !input.history?.length &&
    /^(?:what|why|how|when|where|who|which)\b/i.test(text.trim()) &&
    !asksWorkspaceQuestion(text) &&
    !pronounRefersToProject(text)
  )
    return done({ intent: 'answer', source: 'bypass', rule: 'standalone-question' })
  if (bypass) return done({ intent: input.fallback, source: 'bypass', rule: bypass })

  const needsClarification = input.mode === 'agent' && input.fallback === 'answer' &&
    unresolvedLocalizedEdit(input.text)
  const clarificationRule = 'unresolved-localized-workspace-request'
  if (input.skipInference) {
    const intent = conservativeFallback(input.text, input.fallback)
    return done({
      intent,
      source: 'fallback',
      rule: needsClarification ? clarificationRule : input.skipInference,
      ...(intent !== input.fallback
        ? {
            downgrade: {
              from: input.fallback,
              to: intent,
              rule: fallbackRule(input.text, input.fallback)
            }
          }
        : {})
    })
  }
  const deadline = createTaskDeadline(input.signal, input.timeoutMs ?? RESOLVER_TIMEOUT_MS)
  let failure: IntentResolution['failure']
  let confidence: number | undefined
  try {
    let response = ''
    try {
      const ended = await drainUntilStopped(
        streamModelChat({
          settings: input.settings,
          model: input.model,
          temperature: 0,
          maxOutputTokens: 96,
          signal: deadline.signal,
          getSecret: input.getSecret,
          purpose: 'intent',
          builtinJsonSchema: {
            type: 'object',
            properties: {
              intent: { type: 'string', enum: [...intents] },
              confidence: { type: 'number', minimum: 0, maximum: 1 }
            },
            required: ['intent', 'confidence'],
            additionalProperties: false
          },
          messages: [
            {
              role: 'system',
              content:
                'Interpret the latest request. Return JSON {"intent":...,"confidence":0..1}.\n' +
                `Intents:\n${INTENT_GUIDE}\nRules:\n${INTENT_RULES}\n` +
                'Do not select an agent, invent a project, or execute anything.'
            },
            {
              role: 'user',
              content: JSON.stringify({
                history: input.omitModelHistory ? undefined : input.history && projectHistory(
                  input.history.flatMap(({ id, role, content }) => role === 'user' || role === 'assistant'
                    ? [{ id, role: role as 'user' | 'assistant', content }] : []),
                  Math.min(6, input.history.length) * 1200,
                  { request: input.text, permissions: input.mode, sources: input.reference?.sources ?? [],
                    files: input.reference?.paths ?? [], obligations: [] }, 'intake'
                ).recent.map(({ role, content }) => ({ role, content })),
                request: input.text
              })
            }
          ]
        }),
        deadline,
        (chunk) => {
          response += chunk
        }
      )
      if (ended === 'cancelled') input.signal?.throwIfAborted()
      if (ended === 'timeout') failure = 'timeout'
    } catch {
      const stop = deadline.stopReason()
      if (stop === 'cancelled' && input.signal?.aborted) {
        const error = new Error('Aborted')
        error.name = 'AbortError'
        throw error
      }
      failure = stop === 'timeout' ? 'timeout' : 'transport-error'
    }
    if (!failure) {
      let json: unknown
      try {
        json = JSON.parse(response)
      } catch {
        failure = 'malformed-json'
      }
      if (!failure) {
        const parsed = ResolverReplySchema.safeParse(json)
        if (!parsed.success) failure = 'schema-invalid'
        else if (parsed.data.confidence < RESOLVER_MIN_CONFIDENCE) {
          failure = 'low-confidence'
          confidence = parsed.data.confidence
        } else {
          confidence = parsed.data.confidence
          const proposed = parsed.data.intent
          if (needsClarification && proposed === 'answer')
            return done({ intent: 'answer', source: 'fallback', rule: clarificationRule, confidence })
          const text = requestTextForIntent(input.text)
          // A classifier may choose the workflow, but cannot change the requested
          // deliverable or invent a workspace destination from its confidence score.
          // A high score cannot supply a missing imperative or convert a question into a write.
          if (input.fallback === 'answer' && (proposed === 'edit' || proposed === 'run') &&
              !needsClarification && !asksForDirectEdit(text) && !asksForEditClause(text) &&
              !asksToImplementChanges(text) && !asksToCodeWorkspace(text) && !asksForVerification(text))
            return done({ intent: 'answer', source: 'semantic', rule: 'semantic-deliverable-guard',
              confidence, downgrade: { from: proposed, to: 'answer', rule: 'question-needs-explicit-edit' } })
          const chatExample = asksForCodeExample(text) && !asksForCodeDestination(text)
          const genericAdvice =
            asksAboutApproach(text) &&
            !asksWorkspaceQuestion(text) &&
            !pronounRefersToProject(text) &&
            !asksForCodeDestination(text) &&
            !asksForPlan(text) &&
            !asksForRecommendations(text) &&
            !/^(?:please\s+)?(?:review|audit|assess|critique|evaluate)\b/i.test(text)
          if ((chatExample || genericAdvice) && proposed !== 'answer') {
            return done({
              intent: 'answer',
              source: 'semantic',
              rule: 'semantic-deliverable-guard',
              confidence,
              downgrade: {
                from: proposed,
                to: 'answer',
                rule: chatExample ? 'chat-example-keeps-destination' : 'advice-keeps-deliverable'
              }
            })
          }
          // Ask mode never becomes an execution contract. Ambiguous mutation proposals,
          // and requests that forbid changes, need explicit wording.
          const forbidden = effectConstraints(input.text)
          if (
            ['edit', 'run'].includes(proposed) &&
            (input.mode === 'ask' ||
              asksAboutApproach(input.text) ||
              (proposed === 'edit' && forbidden.edit) ||
              (proposed === 'run' && (forbidden.execution || forbidden.verification)))
          ) {
            const to = input.fallback === 'review' ? 'review' : 'explore'
            return done({
              intent: to,
              source: 'semantic',
              rule: 'semantic-accepted',
              confidence,
              downgrade: {
                from: proposed,
                to,
                rule: input.mode === 'ask' ? 'ask-mode-read-only' : 'question-needs-explicit-edit'
              }
            })
          }
          return done({
            intent: proposed,
            source: 'semantic',
            rule: 'semantic-accepted',
            confidence
          })
        }
      }
    }
  } finally {
    deadline.dispose()
  }
  const intent = conservativeFallback(input.text, input.fallback)
  return done({
    intent,
    source: 'fallback',
    rule: needsClarification ? clarificationRule : fallbackRule(input.text, input.fallback),
    confidence,
    failure,
    ...(intent !== input.fallback
      ? {
          downgrade: {
            from: input.fallback,
            to: intent,
            rule: fallbackRule(input.text, input.fallback)
          }
        }
      : {})
  })
}

function fallbackRule(text: string, fallback: ChatIntent): string {
  if (fallback === 'edit') return editFallback(text).rule
  if (fallback === 'run') return 'run-to-explore'
  return 'retain-heuristic'
}

/**
 * The safe reading of an unconfirmed edit request: drop the mutation, keep the
 * deliverable. A code example stays chat code, “explain how to …” stays an
 * explanation, a design question stays a design answer, and an explicit plan stays a
 * plan. Only an imperative with nothing else to go on becomes a plan, and its rule
 * records that the edit was ambiguous rather than claiming a plan was asked for.
 */
function editFallback(text: string): { intent: ChatIntent; rule: string } {
  const t = requestTextForIntent(text)
  // “How would you write it?” after a described behavior asks for the code itself.
  if (
    asksForCodeExample(t) ||
    /\bhow\s+(?:would|should|could)\s+you\s+(?:write|code|implement)\s+(?:it|this|that)\b/i.test(t)
  )
    return { intent: 'answer', rule: 'edit-to-code-example-answer' }
  if (asksForPlan(t)) return { intent: 'plan', rule: 'edit-to-explicit-plan' }
  const explains =
    /^(?:please\s+)?(?:explain|describe|walk\s+me\s+through|teach\s+me)\b/i.test(t) ||
    // “Show me how to implement X” asks to be shown, not for the agent to change code.
    /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?show\s+me\s+how\b/i.test(t) ||
    /^(?:how|what|why|when|which|is|are|should|does|do)\b/i.test(t)
  const designs = asksForDesignAnswer(t)
  if (explains || designs) {
    // A question about the open project still needs to read it; a general one does not.
    const intent: ChatIntent = asksWorkspaceQuestion(t) ? 'explore' : 'answer'
    return {
      intent,
      rule: designs ? `edit-to-design-${intent}` : `edit-to-explanation-${intent}`
    }
  }
  return { intent: 'plan', rule: 'edit-to-plan' }
}

/**
 * Without a confident semantic decision, mutation fallbacks lose their effects but
 * keep the requested deliverable. No fallback grants write or run authority.
 */
export function conservativeFallback(text: string, fallback: ChatIntent): ChatIntent {
  if (fallback === 'edit') return editFallback(text).intent
  if (fallback === 'run') return 'explore'
  return fallback
}
