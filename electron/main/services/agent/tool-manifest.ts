import {
  COMPOSER_OPENAI_TOOLS,
  isVisibleCapability,
  type resolveToolCapabilities
} from '../tool-registry'
import type { OpenAIToolDef } from '../chat-runtime'

export function composerManifest(capabilities: ReturnType<typeof resolveToolCapabilities>) {
  const visible = new Set(capabilities.filter(isVisibleCapability).map((c) => c.name))
  return COMPOSER_OPENAI_TOOLS.filter((tool) => visible.has(tool.function.name))
}

// Manifest arrays change on discovery or rerouting. Definitions are immutable registry entries.
const lengths = new WeakMap<OpenAIToolDef, number>()
export function schemaChars(tools: OpenAIToolDef[]) {
  let chars = 2 + Math.max(0, tools.length - 1)
  for (const tool of tools) {
    let size = lengths.get(tool)
    if (size === undefined) {
      size = JSON.stringify(tool).length
      lengths.set(tool, size)
    }
    chars += size
  }
  return chars
}
