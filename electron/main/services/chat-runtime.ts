import { providerInfill } from './provider-infill'
import { isLegacyModelRef } from '../../../src/shared/legacy-model-ref'
import { usesModelMaximum } from '../../../src/shared/model-capability-profile'
import { recordNativeLatency } from './model-latency'
import { modelStreamWithAbort } from './task-deadline'
import { eligibleOutbound } from './eligible-outbound'
import { createPromptTokenCounter } from './agent/prompt-token-counter'
import { assertTaskReferences } from './reference-binding'
import { reportChatActivity } from './chat-activity'
import { contextProvenance, resolveModelCapabilities } from './model-capabilities'
import {
  compileModelMessages,
  budgetModelMessages,
  modelPromptMessages,
  type ModelMessage
} from './model-protocol'
import { estimateContextTokens } from '../../../src/shared/token-estimate'
import type { AppSettings, ReasoningLevel } from '../../../src/shared/settings-schema'
import {
  isNativeGgufRef,
  releaseLocalChatSession,
  streamLocalChat
} from './local-runtime'
import { reportContextDispatch, reportContextUsage } from './context-dispatch'
import { isLocalRef, resolveExactLocalRef } from './local-model'
import {
  streamOpenAICompatible,
  type ApiStreamFailure,
  type ChatRequestMessage,
  type NativeToolCall,
  type OpenAIToolDef
} from './openai-compatible'
import { resolveConnectionForModel } from './model-catalog'
import { modelDestination } from './model-destination'
import { streamOllamaChat } from './ollama-chat'
import {
  ACTIVE_SESSION_KEEP_ALIVE,
  KEEP_LOADED_INDEFINITELY,
  ensureMaximumContextAllocation,
  isOllamaConnection,
  noteOllamaOutOfMemory,
  observeOllamaPlacement,
  ollamaRequestWindow,
  prepareModelWindows,
  requestedIsExplicit
} from './ollama-runtime'
import { isOutOfMemoryError } from './ollama-context-fit'
import { modelInputBudget } from '../../../src/shared/model-context'
import { estimateMessagesTokens, estimateTokens, recordModelUsage } from './usage-stats'
import {
  activeDiagnosticsScope,
  assertProviderCallAllowed,
  type ModelPurpose,
  type ModelTermination
} from './model-transport'

import { createReasoningSplitter } from './reasoning-split'
import type { UsageDestination } from '../../../src/shared/api'
import { isLoopbackUrl } from '../../../src/shared/model-destination'
import { isErisCloudConnection, isErisCloudModelRef, providerModelId } from '../../../src/shared/eris-cloud'

export type { NativeToolCall, OpenAIToolDef }

export type StreamModelChatOptions = {
  previewFrame?: string
  settings: AppSettings
  model: string
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string } | ChatRequestMessage>
  temperature: number
  maxOutputTokens?: number
  signal?: AbortSignal
  getSecret: (key: string) => string | null
  tools?: OpenAIToolDef[]
  toolChoice?: 'auto' | 'none' | 'required'
  onNativeToolCalls?: (calls: NativeToolCall[]) => void
  /** Constrain built-in GGUF output to this JSON schema (grammar decoding). */
  builtinJsonSchema?: Record<string, unknown>
  /** Reuse local GGUF KV / chat session across agent steps. */
  sessionKey?: string
  infill?: { prefix: string; suffix: string }
  /** Which pipeline stage asked; lets diagnostics adapters answer each stage separately. */
  purpose?: ModelPurpose
  /** Called once when the provider reports how generation ended. */
  onTermination?: (termination: ModelTermination) => void
  /**
   * The model's reasoning, separate from the answer (#573). Display only: never sent
   * back to a model. Without it, reasoning is still kept out of the yielded text.
   */
  onReasoning?: (text: string) => void
  /** Signals nonempty reasoning without delivering its text when display is off. */
  onReasoningActivity?: () => void
  /** Requested reasoning level; each transport maps it to its own control. */
  reasoning?: ReasoningLevel
}

export type { ReasoningLevel }

/**
 * Keep reasoning out of the text every caller reads (#573). A transport that reports
 * reasoning in its own field calls `onReasoning` itself; for one that writes inline
 * `<think>` blocks, the splitter moves them there. Either way the yielded stream is
 * the answer only, so tool-call parsing and completion checks never see reasoning.
 */
async function* withoutInlineReasoning(
  stream: AsyncGenerator<string, void, unknown>,
  onReasoning: ((text: string) => void) | undefined,
  separated: () => boolean
): AsyncGenerator<string, void, unknown> {
  const splitter = createReasoningSplitter()
  const emit = (part: { answer: string; reasoning: string }) => {
    if (part.reasoning) onReasoning?.(part.reasoning)
    return part.answer
  }
  for await (const chunk of stream) {
    // A transport with a reasoning field does not also write inline tags.
    if (separated()) {
      const rest = emit(splitter.flush())
      if (rest) yield rest
      yield chunk
      continue
    }
    const answer = emit(splitter.push(chunk))
    if (answer) yield answer
  }
  const rest = emit(splitter.flush())
  if (rest) yield rest
}

/**
 * The single model transport entry point. A diagnostics scope substitutes its
 * adapter here; simulated settings that lose their scope are refused rather
 * than falling through to a provider. Recalled memory is rechecked here, last, so
 * every route (retries, compaction, recovery, review) sends current evidence only.
 */
export async function* streamModelChat(
  options: StreamModelChatOptions
): AsyncGenerator<string, void, unknown> {
  for (const message of options.messages) {
    const task = (message as ModelMessage).contextBundle?.referenceTask
    if (task) await assertTaskReferences(task, options.settings, options.model)
  }
  const { messages, revoked } = await eligibleOutbound(
    options.messages,
    options.model,
    options.settings
  )
  // A live local session holds its seeded prompt; only a reseed removes revoked text.
  if (revoked && options.sessionKey) releaseLocalChatSession(options.sessionKey)
  let separated = false
  const showReasoning = reasoningShown(options.settings, options.model)
  let reasoned = false
  const forward = (text: string) => {
    if (!reasoned && text.trim()) {
      reasoned = true
      options.onReasoningActivity?.()
    }
    // Keep the text at the transport boundary when reasoning display is off.
    if (showReasoning) options.onReasoning?.(text)
  }
  const request = {
    ...options,
    messages,
    onReasoning: (text: string) => {
      separated = true
      if (text) forward(text)
    }
  }
  const scope = activeDiagnosticsScope()
  if (scope) {
    reportContextDispatch({ compiled: options.messages, outbound: messages, ...request })
    yield* modelStreamWithAbort(
      withoutInlineReasoning(
        scope.adapter.stream({ ...request, purpose: request.purpose ?? 'agent' }),
        forward,
        () => separated
      ),
      options.signal
    )
    return
  }
  yield* modelStreamWithAbort(
    withoutInlineReasoning(streamProviderChat(request), forward, () => separated),
    options.signal
  )
}

/** false when the model's connection turned reasoning display off (#573). */
export function reasoningShown(settings: AppSettings, model: string): boolean {
  // Preserve display preferences for historical replies without routing retired models.
  if (isLegacyModelRef(model))
    return settings.models.connections.find((c) => c.type === 'builtin')?.reasoning?.show !== false
  return resolveConnectionForModel(settings, model)?.reasoning?.show !== false
}

/** The requested reasoning level: the call's own, else the connection's (#573). */
function reasoningLevelFor(options: StreamModelChatOptions, model: string): ReasoningLevel {
  return (
    options.reasoning ??
    resolveConnectionForModel(options.settings, model)?.reasoning?.level ??
    'default'
  )
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
}

/** OpenAI-style finish_reason of a stream that ended normally. */
function apiFinishReason(finishReason: string | null): ModelTermination['reason'] {
  switch (finishReason) {
    case 'stop':
      return 'eos'
    case 'length':
      return 'output-limit'
    case 'tool_calls':
    case 'function_call':
      return 'tool-call'
    case 'content_filter':
      return 'content-filter'
    default:
      return 'unknown'
  }
}

/** Packs for the window a load really produced, and says so when that is what failed. */
function packForAllocation(
  messages: ModelMessage[],
  allocated: ReturnType<typeof resolveModelCapabilities>,
  plannedTokens: number,
  countWire: Awaited<ReturnType<typeof createPromptTokenCounter>>['countWire']
) {
  try {
    return budgetModelMessages(messages, allocated.promptBudget, 'text-tools', countWire)
  } catch (err) {
    if (allocated.contextCeiling >= plannedTokens) throw err
    const size = (tokens: number) => tokens.toLocaleString('en-US')
    throw new Error(
      `The model loaded with a ${size(allocated.contextCeiling)}-token context instead of the planned ${size(plannedTokens)}, and this request does not fit. ${(err as Error).message} Freeing GPU memory may also help.`,
      { cause: err }
    )
  }
}

/** Provider transport only. Diagnostics live adapters call this directly. */
export async function* streamProviderChat(
  options: StreamModelChatOptions
): AsyncGenerator<string, void, unknown> {
  let model = options.model || options.settings.models.defaultModel || 'auto'
  if (['auto', 'auto-local', 'auto-any'].includes(model)) {
    const { chooseExecutionModel } = await import('./auto-model-policy')
    model = (await chooseExecutionModel(options.settings, 'answer', model)).model
  }
  if (!model || isLegacyModelRef(model)) throw new Error('Select a downloaded model or connect a provider in Settings → Models.')
  for (const message of options.messages) {
    const task = (message as ModelMessage).contextBundle?.referenceTask
    if (task) await assertTaskReferences(task, options.settings, model)
  }
  assertProviderCallAllowed(options.settings, model)
  {
    const { workspaceLocalityViolation } = await import('./auto-model-policy')
    const violation = workspaceLocalityViolation(options.settings, model)
    if (violation) throw new Error(violation)
  }
  await prepareModelWindows(options.settings, [model], options.getSecret, options.signal)
  if (usesModelMaximum(options.settings, model))
    reportChatActivity('loading', {
      source: 'transport', purpose: options.purpose ?? 'agent', model,
      reason: 'Loading and verifying the model maximum context window'
    })
  const maximumConnection = resolveConnectionForModel(options.settings, model)
  await ensureMaximumContextAllocation(
    options.settings, model,
    maximumConnection?.apiKeyRef ? options.getSecret(maximumConnection.apiKeyRef) : null,
    options.signal
  )
  throwIfAborted(options.signal)
  // Preparation can load/reconfigure a server model asynchronously. Validate again
  // after that await, immediately before serializing the actual provider request.
  for (const message of options.messages) {
    const task = (message as ModelMessage).contextBundle?.referenceTask
    if (task) await assertTaskReferences(task, options.settings, model)
  }
  const eligible = await eligibleOutbound(options.messages, model, options.settings)
  if (eligible.revoked && options.sessionKey) releaseLocalChatSession(options.sessionKey)
  // That check can wait on the canonical source, and nothing below it awaits before sending.
  throwIfAborted(options.signal)
  options = { ...options, messages: eligible.messages }
  if (
    options.maxOutputTokens !== undefined &&
    (!Number.isSafeInteger(options.maxOutputTokens) || options.maxOutputTokens < 1)
  )
    throw new Error('Invalid output-token reservation')
  const { settings: requestSettings, maxOutputTokens } = options
  const currentCapabilities = () => {
    const resolved = resolveModelCapabilities(requestSettings, model)
    if (maxOutputTokens !== undefined)
      resolved.outputCap = Math.min(resolved.outputCap, maxOutputTokens)
    return resolved
  }
  const capabilities = currentCapabilities()
  const plannedTokens = capabilities.contextCeiling
  const protocol = capabilities.tools
  const inputMessages = modelPromptMessages(
    options.messages as ModelMessage[],
    options.tools ?? [],
    protocol
  )
  const schemaTokens =
    protocol === 'text-tools' || !options.tools?.length
      ? 0
      : estimateContextTokens(JSON.stringify(options.tools))
  // A native forecast can be deliberately smaller than what placement will fit.
  // Validate the transcript now, but defer fitting until prepareMessages observes
  // the actual allocation. Otherwise a cold 262K request can fail against an 8K
  // planning forecast without ever giving the allocator a chance to run.
  const budgeted = isNativeGgufRef(model)
    ? { messages: inputMessages, estimatedTokens: 0 }
    : budgetModelMessages(inputMessages, capabilities.promptBudget - schemaTokens, protocol)
  let compiled = compileModelMessages(budgeted.messages, {
    protocol,
    contextWindow: capabilities.contextCeiling,
    outputReserve: capabilities.outputReserve
  })
  let inputEstimate =
    estimateMessagesTokens(
      compiled.map((message) => ({
        role: message.role === 'tool' ? 'user' : message.role,
        content: message.content ?? ''
      }))
    ) + schemaTokens
  const purpose = options.purpose ?? 'agent'
  const phase = (
    value: 'loading' | 'prefill' | 'reasoning' | 'generating' | 'integrating',
    reason: string
  ) =>
    reportChatActivity(
      purpose === 'outcome'
        ? 'review'
        : purpose === 'intent' || purpose === 'route'
        ? 'routing'
        : purpose === 'agent' || value === 'loading'
          ? value
          : 'integrating',
      { source: 'transport', purpose, model, reason }
    )
  let firstChunk = true
  let dispatchedAt: number | undefined
  let dispatchToFirstChunkMs: number | undefined
  const dispatched = (reason: string) => {
    dispatchedAt = performance.now()
    phase('prefill', reason)
  }
  let reasoningStarted = false
  const firstOutputSeen = () => {
    if (reasoningStarted) return
    if (dispatchedAt !== undefined)
      dispatchToFirstChunkMs = Math.round(performance.now() - dispatchedAt)
  }
  /** Reasoning arrived on its own channel before any answer text (#573). */
  const reasoningSeen = () => {
    if (!firstChunk || reasoningStarted) return
    firstOutputSeen()
    reasoningStarted = true
    phase('reasoning', 'Model reasoning received')
  }
  const onReasoning = (text: string) => {
    if (text) reasoningSeen()
    options.onReasoning?.(text)
  }
  const chunkSeen = () => {
    if (firstChunk) {
      firstChunk = false
      if (reasoningStarted) {
        phase('generating', 'First model output chunk received')
        return
      }
      if (dispatchedAt !== undefined) {
        dispatchToFirstChunkMs = Math.round(performance.now() - dispatchedAt)
        if (
          purpose === 'agent' &&
          isNativeGgufRef(model) &&
          !options.tools?.length &&
          inputEstimate <= 4096 &&
          !activeDiagnosticsScope()
        )
          recordNativeLatency(options.settings, model, 'warm-answer', dispatchToFirstChunkMs)
      }
      phase('generating', 'First model output chunk received')
    }
  }
  let outputText = ''
  let provider: string | null = null
  let destination: UsageDestination | undefined
  let reportedPrompt: number | null = null
  let reportedCompletion: number | null = null

  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    reportContextUsage({
      compiled: options.messages,
      outbound: compiled,
      model,
      measuredPromptTokens: reportedPrompt,
      dispatchToFirstChunkMs
    })
    if (!destination || dispatchedAt === undefined) return
    try {
      recordModelUsage({
        destination,
        model,
        provider,
        inputTokens: reportedPrompt ?? inputEstimate,
        outputTokens: reportedCompletion ?? estimateTokens(outputText),
        inputSource: reportedPrompt === null ? 'estimated' : 'measured',
        outputSource: reportedCompletion === null ? 'estimated' : 'measured'
      })
    } catch {
      /* never break chat on usage accounting */
    }
  }

  try {
    if (isNativeGgufRef(model)) {
      if (isLocalRef(model)) {
        const ready = resolveExactLocalRef(model)
        if (!ready) {
          throw new Error(
            `Local model “${model}” is not ready. Open Settings → Models → Local and download it.`
          )
        }
        model = ready
        provider = 'local'
      } else {
        throw new Error('Select a downloaded local model in Settings → Models.')
      }
      destination = 'local'
      phase('loading', 'Waiting for local resources and model readiness')
      for await (const chunk of streamLocalChat({
        onLoaded: () => dispatched('Local model ready; request dispatched'),
        onReasoning,
        reasoning: reasoningLevelFor(options, model),
        prepareMessages: async () => {
          if (purpose === 'agent')
            reportChatActivity('prompt', {
              source: 'transport',
              purpose,
              model,
              reason: 'Packing and validating native input'
            })
          throwIfAborted(options.signal)
          for (const message of options.messages) {
            const task = (message as ModelMessage).contextBundle?.referenceTask
            if (task) await assertTaskReferences(task, options.settings, model)
          }
          const countable = await eligibleOutbound(options.messages, model, options.settings)
          if (countable.revoked && options.sessionKey) releaseLocalChatSession(options.sessionKey)
          const counter = await createPromptTokenCounter(
            model,
            countable.messages as ModelMessage[],
            options.tools ?? [],
            'text-tools',
            options.signal
          )
          // Tokenization may wait on the worker. Recheck source controls after it,
          // and do no more asynchronous work before returning the final prompt.
          for (const message of options.messages) {
            const task = (message as ModelMessage).contextBundle?.referenceTask
            if (task) await assertTaskReferences(task, options.settings, model)
          }
          const latest = await eligibleOutbound(options.messages, model, options.settings)
          if (latest.revoked && options.sessionKey) releaseLocalChatSession(options.sessionKey)
          throwIfAborted(options.signal)
          const allocated = currentCapabilities()
          const wire = modelPromptMessages(
            latest.messages as ModelMessage[],
            options.tools ?? [],
            'text-tools'
          )
          const packed = packForAllocation(wire, allocated, plannedTokens, counter.countWire)
          compiled = compileModelMessages(packed.messages, {
            protocol: 'text-tools',
            contextWindow: allocated.contextCeiling,
            outputReserve: allocated.outputReserve
          })
          Object.assign(capabilities, allocated)
          inputEstimate = estimateMessagesTokens(
            compiled.map((m) => ({
              role: m.role === 'tool' ? 'user' : m.role,
              content: m.content ?? ''
            }))
          )
          const outbound = compiled
            .filter((m) => m.role === 'system' || m.role === 'user' || m.role === 'assistant')
            .map((m) => ({
              role: m.role as 'system' | 'user' | 'assistant',
              content: String(m.content ?? '')
            }))
          reportContextDispatch({
            compiled: latest.messages,
            outbound,
            model,
            settings: options.settings,
            adapted: true,
            transport: 'native-gguf',
            toolProtocol: 'text-tools',
            schema: options.tools?.length ? options.tools : undefined,
            packing: {
              method: counter.method,
              tokenizer: counter.tokenizer,
              inputTokens: packed.estimatedTokens,
              maxOutputTokens: allocated.outputCap
            },
            context: {
              ...contextProvenance(options.settings, model),
              ...(allocated.contextCeiling === plannedTokens ? {} : { plannedTokens })
            }
          })
          return outbound
        },
        modelRef: model,
        contextWindow: capabilities.requestedContext,
        maxOutputTokens: capabilities.outputCap,
        messages: compiled
          .filter((m) => m.role === 'system' || m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            role: m.role as 'system' | 'user' | 'assistant',
            content: typeof m.content === 'string' ? m.content : ''
          })),
        temperature: options.temperature,
        signal: options.signal,
        jsonSchema: options.builtinJsonSchema,
        sessionKey: options.sessionKey,
        infill: options.infill,
        onTermination: (termination) => {
          reportedPrompt = termination.promptTokens ?? null
          reportedCompletion = termination.outputTokens ?? null
          if (purpose === 'agent' && (termination.firstTokenMs !== undefined || termination.firstTextMs !== undefined)) {
            reportChatActivity('generating', {
              source: 'native-metrics', purpose, model,
              reason: 'Native generation timing',
              ...(termination.promptTokens !== undefined ? { promptTokens: termination.promptTokens } : {}),
              ...(termination.firstTokenMs !== undefined ? { nativeFirstTokenMs: termination.firstTokenMs } : {}),
              ...(termination.firstTextMs !== undefined ? { nativeFirstTextMs: termination.firstTextMs } : {})
            })
          }
          options.onTermination?.({
            ...termination,
            capabilities,
            inputTokenSource: reportedPrompt === null ? 'unavailable' : 'measured',
            outputTokenSource: reportedCompletion === null ? 'unavailable' : 'measured'
          })
        }
      })) {
        if (chunk) chunkSeen()
        outputText += chunk
        yield chunk
      }
      finish()
      return
    }

    const connection = resolveConnectionForModel(options.settings, model)
    if (!connection && isErisCloudModelRef(model))
      throw new Error(`“${model}” is unavailable in the Eris Cloud catalog. Refresh Cloud Models or select another model.`)
    if (!connection || connection.type !== 'openai-compatible') {
      throw new Error(
        `No model connection for “${model}”. Connect Ollama or another API in Settings → Models, or download a local text model. Refresh the model list after pulling an Ollama model.`
      )
    }
    if (!connection.baseUrl) {
      throw new Error(`Connection “${connection.name}” has no base URL`)
    }

    provider = connection.provider || connection.name || 'custom'
    destination = isErisCloudConnection(connection)
      ? 'cloud'
      : isLoopbackUrl(connection.baseUrl)
        ? 'local'
        : 'external'
    const apiKey = connection.apiKeyRef ? options.getSecret(connection.apiKeyRef) : null
    dispatched('Provider request dispatched; network time is included')
    const windowRequest = {
      requested: capabilities.requestedContext,
      explicit: requestedIsExplicit(options.settings, model),
      modelMaximum: usesModelMaximum(options.settings, model)
    }
    let numCtx = ollamaRequestWindow(connection, model, windowRequest.requested, windowRequest)
    const directOllama = isOllamaConnection(connection) && !isErisCloudConnection(connection)
    if (windowRequest.modelMaximum && (numCtx !== null || directOllama) && numCtx !== windowRequest.requested)
      throw new Error(`Maximum context for ${model} changed before dispatch. Retry after refreshing the model metadata.`)
    // Only recognized infill families on a user-owned connection support suffix completion.
    if (options.infill && !isErisCloudConnection(connection) &&
        /(?:qwen[\d.]*[-_:]coder|starcoder|deepseek[-_:]coder|codestral|codellama)/i.test(model) &&
        compiled.some(message => typeof message.content === 'string' &&
          message.content.includes(options.infill!.prefix) && message.content.includes(options.infill!.suffix))) {
      const insertion = await providerInfill({ baseUrl: connection.baseUrl, apiKey,
        ollama: directOllama, context: numCtx, model: providerModelId(model),
        ...options.infill, signal: options.signal })
      // A compatible chat endpoint may not expose a suffix completion route.
      if (insertion !== undefined) {
        if (insertion) {
          chunkSeen()
          outputText += insertion
          yield insertion
        }
        finish()
        return
      }
    }
    const streamFor = (window: number | null) =>
      window === null
        ? streamOpenAICompatible
        : (request: Parameters<typeof streamOpenAICompatible>[0]) =>
            streamOllamaChat({
              ...request,
              numCtx: window,
              keepAlive: connection.keepModelLoaded
                ? KEEP_LOADED_INDEFINITELY
                : ACTIVE_SESSION_KEEP_ALIVE
            })
    const nativeTools = protocol === 'native-tools' ? options.tools : undefined
    reportContextDispatch({
      compiled: options.messages,
      outbound: compiled,
      model,
      settings: options.settings,
      tools: nativeTools,
      adapted: true,
      transport: numCtx === null ? 'openai-compatible' : 'ollama',
      toolProtocol: protocol,
      schema: options.tools?.length ? options.tools : undefined,
      packing: {
        method: 'serialized-character-estimate',
        inputTokens: budgeted.estimatedTokens + schemaTokens,
        maxOutputTokens: capabilities.outputCap
      },
      context: contextProvenance(options.settings, model)
    })
    // `onFinish` runs once the server has answered with a stream. Before that, an
    // out-of-memory refusal can be retried at a smaller window (#677).
    let streamOpened = false
    const onTermination:
      | ((finishReason: string | null, complete: boolean, failure?: ApiStreamFailure) => void)
      | undefined = options.onTermination
        ? (finishReason, complete, failure) =>
          options.onTermination!({
            reason: complete
              ? apiFinishReason(finishReason)
              : (failure?.reason ?? 'connection-closed'),
            ...(failure?.code ? { failureCode: failure.code } : {}),
            capabilities,
            maxOutputTokens: capabilities.outputCap,
            inputTokenSource: reportedPrompt === null ? 'unavailable' : 'measured',
            outputTokenSource: reportedCompletion === null ? 'unavailable' : 'measured',
            ...(finishReason ? { raw: finishReason } : {}),
            ...(reportedPrompt !== null ? { promptTokens: reportedPrompt } : {}),
            ...(reportedCompletion !== null ? { outputTokens: reportedCompletion } : {})
          })
        : undefined
    for (let attempt = 0; ; attempt++) {
      const stream = streamFor(numCtx)
      try {
        for await (const chunk of stream({
          baseUrl: connection.baseUrl,
          apiKey,
          // The provider knows the bare id; `cloud:` is Eris's name for hosted models.
          model: providerModelId(model),
          messages: compiled,
          previewFrame: destination === 'local' && options.settings.models.capabilityProfiles?.[model]?.vision
            ? options.previewFrame : undefined,
          temperature: options.temperature,
          maxOutputTokens: capabilities.outputCap,
          signal: options.signal,
          refuseRedirects: Boolean(options.previewFrame) || modelDestination(options.settings, model).recallAllowed,
          tools: nativeTools,
          erisCloud: isErisCloudConnection(connection),
          toolChoice: options.toolChoice,
          onNativeToolCalls: options.onNativeToolCalls,
          onReasoning,
          reasoning: reasoningLevelFor(options, model),
          onUsage: (usage) => {
            reportedPrompt = usage.promptTokens
            reportedCompletion = usage.completionTokens
          },
          onFinish: (finishReason, complete, failure) => {
            streamOpened = true
            onTermination?.(finishReason, complete, failure)
          }
        })) {
          if (chunk) chunkSeen()
          outputText += chunk
          yield chunk
        }
        break
      } catch (error) {
        if (numCtx === null || windowRequest.modelMaximum || !isOutOfMemoryError(error) || options.signal?.aborted) throw error
        const smaller = noteOllamaOutOfMemory(connection, model, {
          requested: windowRequest.requested,
          window: numCtx
        })
        if (smaller === null) throw error
        // Retry only if nothing was streamed and the packed prompt fits the smaller window.
        const promptFits = inputEstimate + capabilities.outputCap <= modelInputBudget(smaller, 0)
        if (attempt === 0 && !streamOpened && !outputText && promptFits) {
          numCtx = smaller
          continue
        }
        // Keep the original code, so recovery still classifies the failure the same way.
        throw Object.assign(
          new Error(
            `Ollama could not load ${model} with a ${numCtx.toLocaleString()}-token window (out of memory). Eris will use ${smaller.toLocaleString()} tokens from the next request. ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          ),
          (error as { code?: unknown }).code === undefined ? {} : { code: (error as { code?: unknown }).code }
        )
      }
    }
    finish()
    if (numCtx !== null && !isErisCloudConnection(connection))
      void observeOllamaPlacement(connection, model, numCtx, apiKey, windowRequest)
  } catch (err) {
    reportChatActivity('integrating', {
      source: 'transport',
      purpose,
      origin:
        (err as { code?: string }).code === 'INFERENCE_QUEUE_TIMEOUT'
          ? 'inference-queue'
          : (err as { code?: string }).code === 'LOCAL_MODEL_WORKER_FAILED'
            ? 'local-worker'
            : options.signal?.aborted
              ? 'cancelled'
              : 'provider',
      errorCode: (err as { code?: string }).code ?? 'UNCLASSIFIED',
      reason: 'Model call did not complete; preserving partial evidence'
    })
    throw err
  } finally {
    // An agent can close a stream as soon as a complete tool call arrives.
    if (outputText) finish()
  }
}
