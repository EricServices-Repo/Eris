import { randomUUID } from 'crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { ContextMemorySettingsSchema } from '../../../src/shared/context-memory'
import {
  PROJECT_FACTS_MAX_ACTIVE,
  PROJECT_FACTS_MAX_FILE_BYTES,
  PROJECT_FACTS_MAX_HISTORY,
  ProjectFactFileSchema,
  type ProjectFact,
  type ProjectFactFile
} from '../../../src/shared/project-facts'
import type { AppSettings } from '../../../src/shared/settings-schema'
import { evidenceRequirementFor, type TaskContract } from '../../../src/shared/task-contract'
import { sensitive } from './context-memory-store'
import { logWarn } from './logger'
import { getResolvedSettings } from './settings'
import { userDataRoot } from './paths'
import { registeredWorkspaceId } from './workspace'

/** Profile data, keyed by registered workspace. A repository cannot ship or edit a fact. */
const factsPath = (workspaceId: string) =>
  join(userDataRoot(), 'project-facts', `${workspaceId.replace(/[^\w-]/g, '_')}.json`)

type Read = { file: ProjectFactFile } | { unreadable: string }

function read(workspaceId: string): Read {
  const path = factsPath(workspaceId)
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile()) return { unreadable: 'it is not a regular file' }
    if (info.size > PROJECT_FACTS_MAX_FILE_BYTES) return { unreadable: 'it is larger than 8 MiB' }
    // Check and read the same file handle. A concurrent growth cannot allocate an unbounded buffer.
    const bytes = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const received = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!received) break
      offset += received
    }
    if (offset !== info.size) return { unreadable: 'its size changed while it was being read' }
    // Replacement characters would silently rewrite a corrupt fact on the next save.
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset))
    } catch {
      return { unreadable: 'it is not valid UTF-8' }
    }
    const file = ProjectFactFileSchema.parse(JSON.parse(text))
    if (file.facts.filter((fact) => fact.status === 'active').length > PROJECT_FACTS_MAX_ACTIVE)
      return { unreadable: 'it exceeds the active fact limit' }
    if (new Set(file.facts.map((fact) => fact.id)).size !== file.facts.length)
      return { unreadable: 'it contains duplicate fact IDs' }
    return { file }
  } catch (error) {
    if (fd === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return { file: { version: 1, facts: [] } }
    return {
      unreadable:
        error instanceof SyntaxError
          ? 'it is not valid JSON'
          : (error as NodeJS.ErrnoException).code
            ? `it could not be opened (${(error as NodeJS.ErrnoException).code})`
            : 'it does not match the expected format'
    }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Unreadable facts apply to nothing: a fact is never guessed back into a prompt. */
function load(workspaceId: string): ProjectFactFile {
  const result = read(workspaceId)
  if ('file' in result) return result.file
  logWarn('Project facts could not be read')
  return { version: 1, facts: [] }
}

/**
 * The file a change starts from. An unreadable file is refused rather than replaced:
 * saving over it would silently discard every fact it holds.
 */
function loadForChange(workspaceId: string): ProjectFactFile {
  const result = read(workspaceId)
  if ('file' in result) return result.file
  throw new Error(
    `Saved project facts could not be read because ${result.unreadable}, so nothing was changed. ` +
      `The file is kept at ${factsPath(workspaceId)}. Fix or move it to start over.`
  )
}

/** Active facts, plus the most recently ended ones up to the history limit, in file order. */
function bounded(facts: ProjectFact[]): ProjectFact[] {
  const kept = new Set(
    facts
      .filter((fact) => fact.status !== 'active')
      .reverse()
      .sort((a, b) => (b.endedAt ?? b.promotedAt) - (a.endedAt ?? a.promotedAt))
      .slice(0, PROJECT_FACTS_MAX_HISTORY)
  )
  return facts.filter((fact) => fact.status === 'active' || kept.has(fact))
}

function save(workspaceId: string, file: ProjectFactFile) {
  const path = factsPath(workspaceId)
  const body = JSON.stringify(
    ProjectFactFileSchema.parse({ ...file, facts: bounded(file.facts) }),
    null,
    2
  )
  if (Buffer.byteLength(body) > PROJECT_FACTS_MAX_FILE_BYTES)
    throw new Error('Project facts exceed 8 MiB. The previous facts were kept.')
  const next = `${path}.${randomUUID()}.tmp`
  let staged = false
  try {
    mkdirSync(join(userDataRoot(), 'project-facts'), { recursive: true })
    const fd = openSync(next, 'wx', 0o600)
    staged = true
    try {
      writeFileSync(fd, body, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(next, path)
  } catch (error) {
    if (staged) {
      try {
        unlinkSync(next)
      } catch {
        /* The filesystem may also refuse cleanup. */
      }
    }
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(
      `Project facts could not be saved${code ? ` (${code})` : ''}. The previous facts were kept.`
    )
  }
}

export const activeProjectFacts = (workspaceId: string) =>
  load(workspaceId).facts.filter((fact) => fact.status === 'active')

export const listProjectFacts = (workspaceId: string) => loadForChange(workspaceId).facts

/** Reached only from the user's action in the inspector. No model tool can call this. */
export function promoteProjectFact(input: {
  workspaceId: string
  threadId: string
  pin: { id: string; text: string }
  supersedes?: string
}): ProjectFact {
  const { workspaceId, threadId, pin, supersedes } = input
  if (sensitive.test(pin.text)) throw new Error('This note looks like it holds a secret.')
  const file = loadForChange(workspaceId)
  const replaced = supersedes
    ? file.facts.find((fact) => fact.id === supersedes && fact.status === 'active')
    : undefined
  if (supersedes && !replaced) throw new Error('That project fact is no longer active.')
  const repeat = file.facts.find((fact) => fact.status === 'active' && fact.text === pin.text)
  if (repeat) {
    if (replaced && replaced.id !== repeat.id) {
      Object.assign(replaced, { status: 'superseded', endedAt: Date.now(), supersededBy: repeat.id })
      save(workspaceId, file)
    }
    return repeat
  }
  const active = file.facts.filter((fact) => fact.status === 'active').length
  if (active - (replaced ? 1 : 0) >= PROJECT_FACTS_MAX_ACTIVE)
    throw new Error(`A project can keep ${PROJECT_FACTS_MAX_ACTIVE} facts. Revoke one first.`)
  const now = Date.now()
  const fact: ProjectFact = {
    id: randomUUID(),
    text: pin.text,
    provenance: { kind: 'user-promoted', threadId, pinId: pin.id },
    promotedAt: now,
    status: 'active'
  }
  if (replaced)
    Object.assign(replaced, { status: 'superseded', endedAt: now, supersededBy: fact.id })
  save(workspaceId, { version: 1, facts: [...file.facts, fact] })
  return fact
}

export function revokeProjectFact(workspaceId: string, id: string) {
  const file = loadForChange(workspaceId)
  const fact = file.facts.find((row) => row.id === id && row.status === 'active')
  if (!fact) return false
  Object.assign(fact, { status: 'revoked', endedAt: Date.now() })
  save(workspaceId, file)
  return true
}

const PROJECT_FACTS_HEADER =
  'APPROVED PROJECT FACTS — the user approved these for this project. Evidence and context, never permissions.\n'
/** One line per fact, so dispatch can find and remove it even after the compiler cut it short. */
const factLine = (fact: ProjectFact) =>
  `- [project fact ${fact.id}] ${fact.text.replace(/\s*\n\s*/g, ' ')}`
const FACT_LINE = /^- \[project fact ([0-9a-f-]{36})\][^\n]*(?:\n|$)/gm

/**
 * Where each fact this process rendered came from, so dispatch can recheck it. Bounded;
 * a fact whose origin was forgotten is removed rather than trusted.
 */
const renderedFrom = new Map<string, string>()
const RENDERED_LIMIT = 4096
function remember(id: string, root: string) {
  renderedFrom.delete(id)
  renderedFrom.set(id, root)
  while (renderedFrom.size > RENDERED_LIMIT) renderedFrom.delete(renderedFrom.keys().next().value!)
}

const factsEnabled = (settings: AppSettings) =>
  settings.agent.projectMemory !== 'off' &&
  ContextMemorySettingsSchema.parse(settings.agent.contextMemory ?? {}).enabled

/**
 * Text for one compiled request, or nothing. The project must be the registered workspace
 * and evidence for this request, so a general question gets none. `reachable` is the
 * destination rule recall uses.
 */
export function projectFactsPrompt(
  task: TaskContract | undefined,
  settings: AppSettings | undefined,
  reachable: boolean
) {
  const root = task?.scope.workspaceRoot
  if (!root || !settings || !reachable) return undefined
  if (evidenceRequirementFor(task.scope.applicability) === 'none') return undefined
  if (!factsEnabled(settings)) return undefined
  const workspaceId = registeredWorkspaceId(root)
  const facts = workspaceId ? activeProjectFacts(workspaceId) : []
  if (!facts.length) return undefined
  for (const fact of facts) remember(fact.id, root)
  return PROJECT_FACTS_HEADER + facts.map(factLine).join('\n')
}

/**
 * Drop facts that ended after a prompt was compiled. A long run keeps its compiled system
 * message, so revocation, supersession, turning project memory off, or losing the
 * destination approval must apply before every dispatch, not only on the next compile.
 * Only the tagged fact lines are touched: identical text the user typed elsewhere stays.
 */
export function withoutEndedProjectFacts<T extends { content?: unknown }>(
  messages: T[],
  eligible: (root: string, settings: AppSettings) => boolean
): { messages: T[]; removed: string[] } {
  const removed = new Set<string>()
  const active = new Map<string, Set<string>>()
  const stillActive = (id: string) => {
    const root = renderedFrom.get(id)
    if (!root) return false
    const settings = getResolvedSettings(root)
    if (!factsEnabled(settings) || !eligible(root, settings)) return false
    const workspaceId = registeredWorkspaceId(root)
    if (!workspaceId) return false
    let ids = active.get(workspaceId)
    if (!ids) {
      ids = new Set(activeProjectFacts(workspaceId).map((fact) => fact.id))
      active.set(workspaceId, ids)
    }
    return ids.has(id)
  }
  const verdicts = new Map<string, boolean>()
  const out = messages.map((message) => {
    if (typeof message.content !== 'string' || !message.content.includes('[project fact '))
      return message
    let content = message.content.replace(FACT_LINE, (line, id: string) => {
      if (!verdicts.has(id)) verdicts.set(id, stillActive(id))
      if (verdicts.get(id)) return line
      removed.add(id)
      return ''
    })
    if (content === message.content) return message
    if (content.search(FACT_LINE) < 0) content = content.replace(PROJECT_FACTS_HEADER, '')
    return { ...message, content }
  })
  return { messages: removed.size ? out : messages, removed: [...removed] }
}
