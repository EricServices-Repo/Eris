import { isLegacyModelRef } from '../../../src/shared/legacy-model-ref'
import { findLegacyEntry } from './legacy-model-metadata'
import { usesModelMaximum } from '../../../src/shared/model-capability-profile'
import { boundedContextWindow, modelInputBudget } from '../../../src/shared/model-context'
import type { AppSettings } from '../../../src/shared/settings-schema'
import { contextPlan, isNativeGgufRef } from './local-runtime'
import { lastGpuAccelStatus } from './gpu-accel'
import { findLocalEntry, isLocalRef, localEntryAsBuiltin } from './local-model'
import { loadedModelFacts } from './model-runtime'
import {
  advertisedModelLimits,
  modelMaximumContext,
  declaredModelLimits,
  serverWindow,
  serverWindowFacts
} from './ollama-runtime'
import { contextLimits, REPLY_MAX_TOKENS } from './vram-fit'
import { toolProtocolFor } from './tool-protocol'
export interface ModelCapabilities {
  model: string
  requestedContext: number
  contextCeiling: number
  promptBudget: number
  outputCap: number
  outputReserve: number
  /** measured-allocation > runtime-plan > unverified-window > configured-ceiling. */
  contextSource:
    | 'measured-allocation'
    | 'runtime-plan'
    | 'unverified-window'
    | 'configured-ceiling'
    | 'user-declared'
    | 'provider-declared'
  tools: 'native-tools' | 'text-tools'
  jsonSchema: 'grammar' | 'unverified'
  /** How a compile counts right now: only a resident model can tokenize. */
  tokenCounting: 'native-tokenizer' | 'character-estimate'
}
export function nativeEntry(model: string) {
  if (isLegacyModelRef(model)) return findLegacyEntry(model)
  if (!isLocalRef(model)) return null
  const local = findLocalEntry(model)
  return local && localEntryAsBuiltin(local)
}
/** The best available capacity: what was allocated, else what a load would ask for. */
function contextCapacity(settings: AppSettings, model: string, requestedContext: number) {
  const entry = nativeEntry(model)
  const measured = entry && loadedModelFacts(entry.ref)
  if (
    measured &&
    (measured.requestedContext === undefined || measured.requestedContext === requestedContext)
  )
    return { contextCeiling: measured.contextSize, contextSource: 'measured-allocation' as const }
  if (entry)
    return {
      contextCeiling: contextPlan(entry, lastGpuAccelStatus()?.vramBudgetBytes, requestedContext)
        .max,
      contextSource: 'runtime-plan' as const
    }
  const served = serverWindow(settings, model, requestedContext)
  if (served) return served
  return {
    contextCeiling: isLegacyModelRef(model)
      ? contextLimits({ settingsContext: requestedContext }).max
      : boundedContextWindow(requestedContext),
    contextSource: 'configured-ceiling' as const
  }
}
/** Recorded with each compile, so a report can tell a measurement from a plan. */
export function contextProvenance(settings: AppSettings, model: string) {
  const { contextCeiling, contextSource, requestedContext, promptBudget, outputReserve } =
    resolveModelCapabilities(settings, model)
  const entry = nativeEntry(model)
  const measured =
    contextSource === 'measured-allocation' && entry ? loadedModelFacts(entry.ref) : null
  const forecastTokens = entry
    ? contextPlan(entry, lastGpuAccelStatus()?.vramBudgetBytes, requestedContext).max
    : undefined
  return {
    source: contextSource,
    tokens: contextCeiling,
    requestedContext,
    forecastTokens,
    promptBudget,
    outputReserve,
    ...(measured
      ? {
          gpuLayers: measured.gpuLayers,
          totalLayers: measured.totalLayers,
          kvBytes: measured.kvBytes,
          device: measured.device,
          placementSteps: measured.placementSteps
        }
      : {}),
    ...serverWindowFacts(settings, model)
  }
}
/** Budgets follow the allocation; settings and the model card only bound what is requested. */
export function resolveModelCapabilities(settings: AppSettings, model: string): ModelCapabilities {
  const declared = declaredModelLimits(settings, model)
  const override = settings.models.capabilityProfiles?.[model]
  const maximum = usesModelMaximum(settings, model) ? modelMaximumContext(settings, model, false) : undefined
  const requestedContext = boundedContextWindow(
    maximum ??
      (override?.enabled !== false ? override?.contextWindow : undefined) ??
      declared?.contextWindow ?? settings.models.contextWindow
  )
  const { contextCeiling, contextSource } = contextCapacity(settings, model, requestedContext)
  const native = isNativeGgufRef(model)
  const entry = nativeEntry(model)
  const advertisedOutput = advertisedModelLimits(settings, model)?.maxOutputTokens
  const outputLimit = declared?.maxOutputTokens ?? advertisedOutput ?? 16384
  const outputReserve = Math.max(
    128,
    Math.min(
      native ? REPLY_MAX_TOKENS : Math.min(outputLimit, advertisedOutput ?? outputLimit),
      Math.floor(contextCeiling * 0.3)
    )
  )
  return {
    model,
    requestedContext,
    contextCeiling,
    promptBudget: modelInputBudget(contextCeiling, outputReserve),
    outputCap: native ? REPLY_MAX_TOKENS : outputReserve,
    outputReserve,
    contextSource:
      declared && contextSource === 'configured-ceiling' ? 'user-declared' : contextSource,
    tools: toolProtocolFor(settings, model),
    jsonSchema: native ? 'grammar' : 'unverified',
    tokenCounting: entry && loadedModelFacts(entry.ref) ? 'native-tokenizer' : 'character-estimate'
  }
}
