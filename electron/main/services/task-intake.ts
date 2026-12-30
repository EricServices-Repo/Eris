import { fileObligations } from './requirement-progress'
import { checkedMutationPath, fileIdentity } from './file-mutations'
import { bindContextOrigin } from './context-origin'
import { handoffConstraintProblem } from '../../../src/shared/agent-orchestration'
import type { ResolvedReference } from './reference-binding'
import { isPathInside } from './workspace-fs'
import { createHash, randomUUID } from 'crypto'
import { existsSync, lstatSync, opendirSync, readFileSync, readdirSync, realpathSync } from 'fs'
import { basename, join, relative, resolve } from 'path'
import {
  extractRecommendations,
  pathsIn,
  selectRecommendations
} from '../../../src/shared/recommendations'
import {
  interpretationOf,
  type InheritedRequirements,
  type IntentResolution,
  type ProjectStack,
  type TaskRecommendation,
  type ScopeApplicability,
  type TaskContract,
  type TaskInterpretation
} from '../../../src/shared/task-contract'
import {
  effectConstraints,
  providedReviewOperands,
  interpretRequest,
  namedLanguages,
  requestConstraints,
  requestTextForIntent,
  stackFit
} from '../../../src/shared/task-interpretation'
import {
  asksToLocateCode,
  asksForCodeDestination,
  asksWorkspaceQuestion,
  asksForWorkspaceInspection,
  asksForFileListing,
  mentionsSourcePath
} from '../../../src/shared/agent-contract'
import type { TurnPlan } from '../../../src/shared/settings-schema'
import { namedProjectTarget } from './agent/project-target'
import { executionPlanFor } from './execution-plan'
import { resolveFileRequest } from '../../../src/shared/file-request'

const skip = new Set([
  'node_modules',
  'vendor',
  'dist',
  'out',
  'build',
  'target',
  '__pycache__',
  '.git',
  '.eris'
])

/** Hash only named patch targets. Fail closed for links, large sets or non-files. */
export function fileReceipt(task: TaskContract) {
  const { projectRoot, workspaceRoot } = task.scope
  const source = task.requested?.resumeSource
  const targets = source?.paths ?? task.requested?.targetFiles
  if (source && task.requested?.targetFiles.some(name => !source.paths.includes(name))) return
  if (!projectRoot || !workspaceRoot || !task.authority.edit || task.recommendations.length ||
      task.requested?.artifact !== 'patch' || !targets?.length || targets.length > 100) return
  try {
    const prefix = relative(workspaceRoot, projectRoot).replace(/\\/g, '/')
    const hash = createHash('sha256')
    if (source) hash.update(JSON.stringify(['resume', source.text, task.requested.targetFiles]))
    let bytes = 0
    for (const name of targets) {
      const normalized = name.replace(/\\/g, '/')
      const path = prefix && normalized.startsWith(prefix + '/') ? normalized.slice(prefix.length + 1) : normalized
      const file = checkedMutationPath(projectRoot, path)
      const info = lstatSync(file, { throwIfNoEntry: false })
      bytes += info?.size ?? 0
      if (bytes > 16 * 1024 * 1024 || (info && !info.isFile())) return
      hash.update(JSON.stringify([name, fileIdentity(projectRoot, path)]))
    }
    return { version: 1 as const, digest: hash.digest('hex') }
  } catch {
    return
  }
}

export const asksToResumeFileRequirements = (text: string) =>
  /^(?:please\s+)?(?:finish|complete|resume|continue(?:\s+with)?)\s+(?:the\s+)?(?:remaining|unfinished)\s+(?:files|features|requirements)[.!]?$/i.test(text.trim())
const identity = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
export function projectRegistry(
  root: string
): Array<{ root: string; name: string; aliases: string[] }> {
  const projects: Array<{ root: string; name: string; aliases: string[] }> = []
  let visited = 0
  const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }]
  function visit(path: string, depth: number) {
    if (visited++ >= 250 || depth > 4) return
    let entries: string[]
    try {
      entries = readdirSync(path)
    } catch {
      return
    }
    const markers = [
      'package.json',
      'composer.json',
      'pyproject.toml',
      'Cargo.toml',
      'go.mod',
      'index.php',
      'index.html'
    ]
    const aliases = [basename(path)]
    for (const manifest of ['package.json', 'composer.json']) {
      try {
        const data = JSON.parse(readFileSync(join(path, manifest), 'utf8'))
        if (typeof data.name === 'string') aliases.push(data.name)
      } catch {
        /* optional identity */
      }
    }
    for (const entry of ['index.html', 'index.php']) {
      try {
        const title = readFileSync(join(path, entry), 'utf8')
          .slice(0, 8000)
          .match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
        if (title) aliases.push(title.trim())
      } catch {
        /* optional title */
      }
    }
    if (depth === 0 || markers.some((marker) => entries.includes(marker))) {
      projects.push({ root: path, name: aliases.at(-1)!, aliases })
    }
    for (const entry of entries) {
      if (visited + queue.length >= 250) break
      if (skip.has(entry) || entry.startsWith('.')) continue
      const child = join(path, entry)
      try {
        const stat = lstatSync(child)
        if (stat.isDirectory() && !stat.isSymbolicLink()) {
          // Named folders remain discoverable even when their manifest is deeper.
          if (depth < 3 && !projects.some((project) => project.root === child))
            projects.push({ root: child, name: entry, aliases: [entry] })
          if (depth < 4) queue.push({ path: child, depth: depth + 1 })
        }
      } catch {
        /* unavailable child */
      }
    }
  }
  while (queue.length && visited < 250) {
    const next = queue.shift()!
    visit(next.path, next.depth)
  }
  const merged = new Map<string, { root: string; name: string; aliases: string[] }>()
  for (const project of projects) {
    const prior = merged.get(project.root)
    merged.set(project.root, {
      ...project,
      aliases: [...new Set([...(prior?.aliases ?? []), ...project.aliases])]
    })
  }
  return [...merged.values()]
}

/** Languages and frameworks named by the project's own manifests. Unknown is not a match. */
export function detectProjectStack(root: string | null): ProjectStack | null {
  if (!root) return null
  const languages = new Set<string>()
  const frameworks = new Set<string>()
  const read = (name: string) => {
    try {
      return readFileSync(join(root, name), 'utf8').slice(0, 200_000)
    } catch {
      return ''
    }
  }
  const pkg = read('package.json')
  if (pkg) {
    languages.add(
      existsSync(join(root, 'tsconfig.json')) || /"typescript"/.test(pkg)
        ? 'TypeScript'
        : 'JavaScript'
    )
    for (const [name, pattern] of [
      ['Next.js', /"next"\s*:/],
      ['React', /"react"\s*:/],
      ['Vue', /"vue"\s*:/],
      ['Express', /"express"\s*:/]
    ] as const)
      if (pattern.test(pkg)) frameworks.add(name)
  }
  const python = read('pyproject.toml') + read('requirements.txt')
  if (python || existsSync(join(root, 'manage.py'))) {
    languages.add('Python')
    if (/django/i.test(python) || existsSync(join(root, 'manage.py'))) frameworks.add('Django')
    if (/\bflask\b/i.test(python)) frameworks.add('Flask')
    if (/fastapi/i.test(python)) frameworks.add('FastAPI')
  }
  if (existsSync(join(root, 'Cargo.toml'))) languages.add('Rust')
  if (existsSync(join(root, 'go.mod'))) languages.add('Go')
  const composer = read('composer.json')
  if (composer) {
    languages.add('PHP')
    if (/laravel/i.test(composer)) frameworks.add('Laravel')
  }
  const jvm = read('pom.xml') + read('build.gradle') + read('build.gradle.kts')
  if (jvm) {
    languages.add(/kotlin/i.test(jvm) ? 'Kotlin' : 'Java')
    if (/spring/i.test(jvm)) frameworks.add('Spring')
  }
  const gemfile = read('Gemfile')
  if (gemfile) {
    languages.add('Ruby')
    if (/\brails\b/.test(gemfile)) frameworks.add('Rails')
  }
  return languages.size || frameworks.size
    ? { languages: [...languages], frameworks: [...frameworks] }
    : null
}

/**
 * A positive reference to the open project: a source path, “this project”, “our
 * codebase”, “which file”. “How should I structure the code for X” names no project.
 */
function referencesOpenProject(text: string): boolean {
  return (
    mentionsSourcePath(text) ||
    /\b(?:our|my)\s+(?:current|existing)\b|\b(?:this|my|our|the)\s+(?:project|repo|repository|workspace|codebase)\b|\b(?:this|my|our)\s+(?:app|application|website|site|dashboard|code|component|function|service|api|file|folder|module|tests?)\b|\b(?:where is|which file|what file|in the (?:repo|project|workspace))\b/i.test(
      text
    )
  )
}

/**
 * Resolution says the folder exists; applicability says whether it is evidence for
 * this request. It is decided from references (named files, the open project, a
 * named sibling, a follow-up), the destination and the kind of work — never from the
 * folder existing, and never differently for equivalent design and plan phrasing.
 */
export function scopeApplicability(
  text: string,
  interpretation: Pick<TaskInterpretation, 'artifact' | 'destination'>,
  namedTarget: boolean,
  hasProject: boolean,
  intent?: TurnPlan['intent'],
  continuation = false
): { applicability: ScopeApplicability; rule: string } {
  if (namedTarget) return { applicability: 'named-target', rule: 'named-target' }
  if (interpretation.destination !== 'chat')
    return { applicability: 'selected-project', rule: 'workspace-destination' }
  if (providedReviewOperands(text).length) return { applicability: 'generic', rule: 'provided-source' }
  if (!hasProject) return { applicability: 'generic', rule: 'no-project' }
  const t = requestTextForIntent(text)
  if (referencesOpenProject(t) || asksForWorkspaceInspection(t))
    return { applicability: 'selected-project', rule: 'workspace-reference' }
  // “Which files are in src?”, “Show me the folder structure”: a listing can only
  // be of the open folder (#508).
  if (asksForFileListing(t)) return { applicability: 'selected-project', rule: 'file-listing' }
  if (continuation) return { applicability: 'unverified', rule: 'continuation' }
  // Determine the referent before inferring that a review needs existing code.
  if (/\b(?:an?|some|any)\s+(?:existing\s+|typical\s+|large\s+|small\s+)?(?:[\w.-]+\s+){0,2}(?:project|app|application|codebase|repo|service|website|site|product|dashboard)\b|\bin\s+general\b|\bgenerally\b/i.test(t))
    return { applicability: 'generic', rule: 'hypothetical-project' }
  // “The code”, “a bug”, “fails” may or may not mean this project. A tool-free answer
  // cannot inspect it either way, so only a worker that can read keeps the ambiguity.
  if (asksWorkspaceQuestion(t) && intent !== 'answer' && !structuresNewCode(t))
    return { applicability: 'unverified', rule: 'possible-reference' }
  // “How are feature flags usually done in Next.js?” asks about practice, not this
  // folder. A framework name is not a reference, whatever worker the classifier chose.
  if (asksGeneralPractice(t)) return { applicability: 'generic', rule: 'general-practice' }
  // Reviews, checks and commands act on existing code by definition.
  if (['review', 'execution-report'].includes(interpretation.artifact))
    return { applicability: 'unverified', rule: 'operates-on-existing-code' }
  // A lookup (“where is the limiter”), a check or a command may concern the open
  // project; keep that ambiguity instead of binding or discarding it. “Explain how JWT
  // works” is explore wording too, but names nothing to look up.
  if (asksToLocateCode(t) || /\b(?:find|locate|grep|search\s+for)\b/i.test(t))
    return { applicability: 'unverified', rule: 'lookup' }
  // A plan or sketch that names no project is design advice: “sketch graceful shutdown
  // for an admin dashboard” must not search an unrelated folder for a shutdown log.
  if (intent === 'run' || intent === 'verify')
    return { applicability: 'unverified', rule: `intent-${intent}` }
  return { applicability: 'generic', rule: 'no-project-reference' }
}

/**
 * Questions about usual or recommended practice, which no folder can answer. Checked
 * after explicit project references and ambiguous existing-code wording.
 */
export function asksGeneralPractice(text: string): boolean {
  return (
    /\b(?:usually|typically|commonly|normally|conventionally|idiomatic(?:ally)?|in\s+practice|best\s+practices?|common\s+(?:patterns?|approach(?:es)?|ways?))\b/i.test(
      text
    ) ||
    /^(?:so\s+)?how\s+(?:do|would|should|could|might)\s+(?:you|people|teams|one)\s+(?:usually\s+|typically\s+|normally\s+)?(?:implement|handle|structure|design|approach|build|do)\b/i.test(
      text
    ) ||
    /\b(?:looking\s+for|what(?:'s|\s+is))\s+(?:a|the)\s+(?:clean|good|simple|solid|sensible|common|standard|best|right|recommended|safest)\s+(?:way|approach|pattern)\b/i.test(
      text
    ) ||
    structuresNewCode(text)
  )
}

/** “How should I structure the code for X” describes code still to be written. */
function structuresNewCode(text: string): boolean {
  return /\bhow\s+(?:should|would|do|can)\s+(?:i|we|you)\s+(?:structure|organi[sz]e|lay\s+out)\s+(?:the\s+)?code\s+for\b/i.test(
    text
  )
}

export function implicitHtmlElement(text: string): string | undefined {
  if (pathsIn(text).length || effectConstraints(text).edit) return undefined
  return /^(?:please\s+)?(?:add|insert|update|change|remove|replace|fix)\s+(?:a\s+|an\s+|the\s+)?(?:(?:html|page)\s+)?(footer|header|nav(?:igation)?|section|form|heading|paragraph|button)\b(?:[.!?]|\s+(?:to|in|on)\s+(?:the\s+)?(?:current\s+)?page[.!?]?)?$/i
    .exec(requestTextForIntent(text).trim())?.[1]?.toLowerCase()
}

function htmlTargets(root: string, input: {
  openFilePath?: string
  priorTask?: TaskContract
  history?: Array<{ role: string; content: string }>
}) {
  const existing = (names: string[]) => [...new Set(names.flatMap((name) => {
    if (!/\.html?$/i.test(name)) return []
    try {
      const file = realpathSync(resolve(root, name))
      return isPathInside(root, file) && lstatSync(file).isFile() ? [relative(root, file).replace(/\\/g, '/')] : []
    } catch { return [] }
  }))]
  const previous = input.priorTask?.scope.projectRoot === root && input.priorTask.result
    ? input.priorTask.result.changedFiles.map((file) => relative(root, join(input.priorTask!.scope.workspaceRoot ?? root, file)))
    : []
  const userFiles = (input.history ?? []).filter((item) => item.role === 'user')
    .slice(-2).flatMap((item) => pathsIn(item.content))
  const sources = [
    { paths: existing(input.openFilePath ? [input.openFilePath] : []), reason: 'open editor' },
    { paths: existing(previous), reason: 'previous task' },
    { paths: existing(userFiles), reason: 'recent request' }
  ]
  const preferred = sources.find((source) => source.paths.length)
  if (preferred) return { ...preferred, truncated: false }
  const paths: string[] = []
  let scanned = 0
  const scan = (folder: string, depth: number) => {
    try {
      const dir = opendirSync(folder)
      try {
        while (scanned < 512 && paths.length < 20) {
          const entry = dir.readSync()
          if (!entry) break
          scanned++
          if (entry.name.startsWith('.') || ['node_modules', 'dist', 'build', 'vendor'].includes(entry.name)) continue
          const path = join(folder, entry.name)
          if (entry.isDirectory() && depth < 1) scan(path, depth + 1)
          else if (entry.isFile() && /\.html?$/i.test(entry.name))
            paths.push(relative(root, path).replace(/\\/g, '/'))
        }
      } finally { dir.closeSync() }
    } catch { /* Unreadable directories provide no trusted candidates. */ }
  }
  scan(root, 0)
  return { paths: paths.sort(), reason: 'matching pages in project', truncated: scanned === 512 }
}

/** Compile effects once, independently of the chosen model or worker. */
export function compileAuthority(plan: TurnPlan, text: string, blocked: boolean,
  action?: TaskInput['action'], parent?: TaskContract['authority'], resume = false): TaskContract['authority'] {
  const levels = ['none', 'read', 'edit', 'full'] as const
  const forbidden = effectConstraints(text)
  const inspect = plan.mode === 'ask' || action === 'inspect'
  const noCommands = resume || forbidden.execution || forbidden.verification || inspect ||
    parent?.execute === 'none'
  const ceiling = blocked || action === 'answer' ? 'none'
    : inspect || (forbidden.edit && (noCommands || plan.intent !== 'run')) ? 'read'
    : action === 'edit' || noCommands ? 'edit' : 'full'
  const tools = levels[Math.min(levels.indexOf(ceiling), levels.indexOf(plan.toolPolicy),
    levels.indexOf(parent?.tools ?? 'full'))]!
  const verify = ['review', 'verify'].includes(plan.intent) || (!forbidden.edit && plan.intent === 'edit')
  return {
    tools,
    edit: (tools === 'edit' || tools === 'full') && !forbidden.edit && action !== 'run' && parent?.edit !== false,
    execute: noCommands || tools === 'none' ? 'none'
      : tools === 'full' ? parent?.execute ?? 'approved' : verify ? 'verification' : 'none',
    externalEffects: tools === 'full' && !forbidden.external && !forbidden.commit &&
      parent?.externalEffects !== false && action !== 'run'
  }
}

export type TaskInput = {
  action?: import('../../../src/shared/settings-schema').ChatPromptInput['action']
  referenceBinding?: ResolvedReference
  taskId?: string
  threadId?: string | null
  workspacePath: string | null
  text: string
  plan: TurnPlan
  skillIds?: string[]
  priorTask?: TaskContract
  history?: Array<{ role: string; content: string }>
  resolution?: IntentResolution
  openFilePath?: string
  selectedEditTarget?: string
}

export function createTaskContract(input: TaskInput): TaskContract {
  return compileTaskContract(captureTaskInput(input))
}

/** Resolve filesystem state once. Replay and live execution use the same value-only compiler. */
export function captureTaskInput(input: TaskInput) {
  const root =
    input.workspacePath && existsSync(input.workspacePath)
      ? realpathSync(input.workspacePath)
      : null
  const explicit = namedProjectTarget(input.text)
  // An implementation follow-up stays bound to the project named in the prior request.
  const priorUser = [...(input.history ?? [])].reverse().find((message) => message.role === 'user')
  const target =
    explicit ??
    (/\b(those|these|them|that|continue)\b/i.test(input.text) && priorUser
      ? namedProjectTarget(priorUser.content)
      : null)
  const registry = root && target ? projectRegistry(root) : []
  const matches = target
    ? registry.filter((project) =>
        project.aliases.some((alias) => identity(alias).includes(identity(target)))
      )
    : []
  const matchedRoots = matches.filter(
    (project) =>
      !matches.some(
        (other) => other.root !== project.root && project.root.startsWith(other.root + '/')
      )
  )
  const resumeFiles = asksToResumeFileRequirements(input.text)
  const continuation = resumeFiles || /\b(those|these|them|that|continue)\b/i.test(input.text)
  const priorScope = input.priorTask?.scope
  const inheritedRoot =
    continuation &&
    !/\b(?:new|another)\s+(?:app|application|website|project)\b/i.test(input.text) &&
    !explicit &&
    priorScope?.workspaceRoot === root &&
    priorScope.state === 'resolved' &&
    !!root &&
    !!priorScope.projectRoot &&
    isPathInside(root, priorScope.projectRoot) &&
    existsSync(priorScope.projectRoot)
      ? priorScope.projectRoot
      : null
  const boundProject =
    input.referenceBinding?.binding.status === 'bound'
      ? input.referenceBinding.binding.sources[0]?.projectRoot
      : undefined
  const selected =
    !target && boundProject && root && isPathInside(root, boundProject) && existsSync(boundProject)
      ? boundProject
      : (inheritedRoot ??
        (target ? (matchedRoots.length === 1 ? matchedRoots[0]!.root : null) : root))
  const prior = input.priorTask
  const priorDigest = resumeFiles && prior?.threadId === (input.threadId ?? null) &&
    prior.scope.workspaceRoot === root &&
    prior?.scope.projectRoot === selected && prior?.result?.fileReceipt && selected
    ? fileReceipt(prior)?.digest : undefined
  const pages = selected && input.plan.mode === 'agent' && input.plan.intent === 'edit' &&
    implicitHtmlElement(input.text) ? htmlTargets(selected, input) : null
  return {
    input: structuredClone(input), root, target, selected, inheritedRoot, boundProject, registry,
    ambiguous: matches.length > 1, resumeFiles, priorDigest, pages,
    taskId: input.taskId ?? randomUUID(), projectStack: detectProjectStack(selected)
  }
}

export function compileTaskContract(snapshot: ReturnType<typeof captureTaskInput>): TaskContract {
  const { root, target, selected, inheritedRoot, boundProject, registry, ambiguous, resumeFiles,
    priorDigest, pages, taskId, projectStack } = snapshot
  const input = snapshot.input
  const priorAnswer = [...(input.history ?? [])]
    .reverse()
    .find((message) => message.role === 'assistant')
  // Follow-ups resolve against the recommendation objects the prior turn recorded;
  // older threads fall back to reading the prior answer's prose.
  const refersToPrior =
    /\b(those|these|them|recommended|suggested|recommendations?|confirm\s+(?:the\s+|all\s+)?(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:improvements?|enhancements?|changes|fixes|ideas)|all of (?:it|them)|items?\s*#?\d|#\d|(?:first|second|third|fourth|fifth|last)\s+(?:one|item|recommendation|suggestion|fix|two|three)|the\s+[\w-]+(?:\s+[\w-]+){0,3}\s+(?:one|recommendation|suggestion))\b/i.test(
      input.text
    )
  const referenceConflict =
    input.referenceBinding?.binding.status === 'bound' && boundProject !== selected
  const referenceBlocked = Boolean(
    input.referenceBinding &&
    (input.referenceBinding.binding.status !== 'bound' || referenceConflict)
  )
  const referenceReason = referenceConflict
    ? 'The referenced recommendations belong to a different project; clarify the intended scope.'
    : input.referenceBinding?.binding.reason
  const offered = input.priorTask?.result?.offeredRecommendations ?? []
  const available: TaskRecommendation[] = !refersToPrior
    ? []
    : offered.length
      ? offered
      : priorAnswer
        ? extractRecommendations(priorAnswer.content)
        : []
  // “Only 2 and 4”, “all except caching”: the selection is resolved to stable IDs
  // before any edit, and an unresolvable one is asked about instead of widened.
  const selection = input.referenceBinding
    ? referenceBlocked
      ? {
          mode: 'named' as const,
          selected: [],
          excluded: [],
          unresolved: referenceReason || 'Clarify historical references before editing.'
        }
      : { mode: 'named' as const, selected: input.referenceBinding.recommendations, excluded: [] }
    : available.length
      ? selectRecommendations(input.text, available)
      : null
  const recommendations: TaskRecommendation[] = selection?.unresolved
    ? []
    : (selection?.selected ?? [])
  const recommendationSource =
    input.referenceBinding && recommendations.length
      ? 'historical-artifact'
      : !recommendations.length
        ? 'none'
        : offered.length
          ? 'prior-task'
          : 'prior-answer-prose'
  // An explicit “do not edit / do not run” is a constraint, whatever the route says.
  // Each forbidden effect is removed on its own: no edits keeps approved checks,
  // no commands keeps the patch.
  const forbidden = effectConstraints(input.text)
  const requestedIntent = input.resolution?.source === 'fallback' &&
    asksForCodeDestination(input.text) &&
    ['edit-to-plan', 'run-to-explore'].includes(input.resolution.downgrade?.rule ?? '')
    ? input.resolution.initialIntent : input.plan.intent
  const requestedReading = interpretRequest({
    text: input.text, intent: requestedIntent, canEdit: !forbidden.edit,
    revision: 1, route: input.plan.routeTrace
  })
  const prior = input.priorTask
  const remainingFiles = resumeFiles && prior?.result &&
    ['incomplete', 'stopped'].includes(prior.result.terminal) &&
    prior.requested?.artifact === 'patch' && !prior.recommendations.length &&
    prior.scope.workspaceRoot === root && prior.scope.projectRoot === selected && Boolean(selected) &&
    prior.result.fileReceipt?.version === 1 && prior.result.fileReceipt.digest === priorDigest
    ? [...new Set((prior.result.requirements ?? []).flatMap((item) => item.remainingPaths))]
        .filter((path) => prior.requested?.targetFiles.includes(path))
    : []
  const fileRequest = requestedIntent === 'edit'
    ? resolveFileRequest(input.text, input.history, input.referenceBinding && {
        status: input.referenceBinding.binding.status,
        paths: input.referenceBinding.recommendations.flatMap(item => item.targets ?? [])
      })
    : null
  const element = requestedIntent === 'edit' && input.plan.mode === 'agent' && !fileRequest &&
    !input.resolution?.targetFiles?.length ? implicitHtmlElement(input.text) : undefined
  const pageTargets = element ? pages : null
  const chosenPage = pageTargets && (input.selectedEditTarget
    ? pageTargets.paths.find((path) => path === input.selectedEditTarget)
    : pageTargets.paths.length === 1 && !pageTargets.truncated ? pageTargets.paths[0] : undefined)
  const targetQuestion = pageTargets && !chosenPage && (input.selectedEditTarget || pageTargets.truncated || pageTargets.paths.length > 1)
    ? { text: `Which page should receive the ${element} change?`, choices: pageTargets.paths.slice(0, 20) }
    : undefined
  const requested: NonNullable<TaskContract['requested']> = {
    ...(!providedReviewOperands(input.text).length && asksForWorkspaceInspection(requestTextForIntent(input.text)) ? { evidence: 'source-read' as const } : {}),
    intent: requestedIntent,
    artifact: requestedReading.artifact,
    destination: requestedReading.destination,
    targetFiles: resumeFiles ? remainingFiles : chosenPage ? [chosenPage] : input.resolution?.targetFiles ?? fileRequest?.paths ?? [],
    ...(resumeFiles ? { resumeFileRequirements: true, targetReason: 'remaining files from the prior task' } : {}),
    ...(resumeFiles && remainingFiles.length && prior?.requested ? {
      resumeSource: prior.requested.resumeSource ?? {
        text: prior.originalText.slice(0, 1200),
        paths: [...prior.requested.targetFiles]
      }
    } : {}),
    ...(chosenPage ? { targetReason: input.selectedEditTarget === chosenPage ? 'chosen by user' : pageTargets!.reason } : {}),
    ...(targetQuestion ? { targetQuestion } : {}),
    state: referenceBlocked || (resumeFiles && !remainingFiles.length) || (fileRequest && fileRequest.state !== 'resolved')
      ? 'needs-reference'
      : targetQuestion || requestedIntent !== input.plan.intent ||
        input.resolution?.rule === 'unresolved-localized-workspace-request' ? 'needs-clarification' : 'resolved'
  }
  const requestedScope = scopeApplicability(input.text, requestedReading,
    Boolean(target && selected && !inheritedRoot), Boolean(selected), input.plan.intent,
    Boolean(inheritedRoot || recommendations.length))
  const blocked = Boolean(
    (requestedReading.artifact === 'review' && requestedScope.applicability === 'generic') ||
    providedReviewOperands(input.text).length || input.plan.toolPolicy === 'none' || referenceBlocked || requested.state !== 'resolved')
  const authority = compileAuthority(input.plan, input.text, blocked, input.action, undefined, resumeFiles)
  const canEdit = authority.edit
  const deliverable = feasibleDeliverable(
    input.plan.intent === 'edit'
      ? input.plan.mode === 'ask'
        ? 'answer'
        : 'patch'
      : input.plan.intent === 'run' || input.plan.intent === 'verify'
        ? 'execution-report'
        : input.plan.intent === 'review'
          ? 'review'
          : input.plan.intent === 'plan'
            ? 'plan'
            : 'answer',
    canEdit
  )
  const reading = interpretRequest({
    text: input.text,
    intent: input.plan.intent,
    canEdit,
    revision: 1,
    route: input.plan.routeTrace
  })
  if (reading.artifact === 'patch' && !recommendations.length && requested.targetFiles.length) {
    const files = fileObligations(input.text, requested)
    if (reading.obligations.length + files.length < 100) reading.obligations.push(...files)
  }
  if (resumeFiles && remainingFiles.length && prior && reading.artifact === 'patch') {
    reading.obligations = [...reading.obligations, {
      id: 'resume-file-requirements', kind: 'implementation',
      text: `Apply the earlier request only to the remaining target files. Earlier request: ${requested.resumeSource?.text ?? prior.originalText.slice(0, 1200)}`
    }]
  }
  // Implementing referenced recommendations makes each one a separate obligation —
  // every selected item, never an implicit first ten. The full text stays on the
  // contract's recommendations; the obligation line is only a prompt-sized pointer.
  if (reading.artifact === 'patch' && recommendations.length)
    reading.obligations = [
      ...reading.obligations,
      ...recommendations.map((recommendation, index) => ({
        id: `recommendation-${recommendation.id}`,
        kind: 'implementation' as const,
        text: `Apply recommendation ${index + 1}: ${
          recommendation.text.length > 240
            ? `${recommendation.text.slice(0, 240)}… (full text in the task's recommendations)`
            : recommendation.text
        }`
      })),
      {
        id: 'accounting-recommendations',
        kind: 'answer' as const,
        text: `Account for all ${recommendations.length} recommendations by number: completed, deferred (with reason), blocked (with reason), or pending. Doing some in this turn is fine; leaving any unaccounted is not.`
      }
    ]
  if (reading.artifact === 'patch' && selection?.unresolved)
    reading.obligations = [
      ...reading.obligations,
      {
        id: 'clarify-recommendation-selection',
        kind: 'answer' as const,
        text: `Before editing, ask which earlier recommendations to apply: ${selection.unresolved}`
      }
    ]
  const scope = scopeApplicability(
    input.text,
    reading,
    Boolean(target && selected && !inheritedRoot),
    Boolean(selected),
    input.plan.intent,
    Boolean(inheritedRoot || recommendations.length)
  )
  const applicability = scope.applicability
  const interpretation: TaskInterpretation = {
    ...reading,
    // The project stack stays as a diagnostic; it is only compared when the project is in scope.
    projectStack,
    stackFit: applicability === 'generic' ? 'not-applicable' : stackFit(reading, projectStack),
    ...(input.resolution ? { resolution: input.resolution } : {}),
    trace: {
      ...(reading.trace ?? { version: 1, artifactRule: 'unknown', rejected: [] }),
      scopeRule: scope.rule
    }
  }
  return {
    version: 2,
    requested,
    taskId,
    revision: 1,
    threadId: input.threadId ?? null,
    originalText: input.text,
    ...(input.referenceBinding
      ? {
          referenceBinding: referenceBlocked
            ? {
                ...input.referenceBinding.binding,
                status: referenceConflict
                  ? ('unavailable' as const)
                  : input.referenceBinding.binding.status,
                reason: referenceReason
              }
            : input.referenceBinding.binding
        }
      : {}),
    intent: input.plan.intent,
    deliverable,
    scope: {
      workspaceRoot: root,
      projectRoot: selected,
      projectId: selected ? createHash('sha256').update(selected).digest('hex').slice(0, 16) : null,
      state: selected ? 'resolved' : ambiguous ? 'ambiguous' : 'missing',
      candidates: (selected ? [] : registry)
        .map((project) => (root ? relative(root, project.root) || '.' : project.name))
        .slice(0, 30),
      applicability
    },
    authority,
    skillIds: input.skillIds ?? input.priorTask?.skillIds,
    recommendations,
    ...(selection && (selection.mode !== 'all' || selection.unresolved)
      ? {
          recommendationSelection: {
            mode: selection.mode,
            excludedIds: selection.excluded.map((item) => item.id),
            ...(selection.unresolved ? { unresolved: selection.unresolved } : {})
          }
        }
      : {}),
    ...(input.priorTask && input.priorTask.scope.workspaceRoot === root
      ? {
          continuation: {
            priorTaskId: input.priorTask.taskId,
            changedFiles: input.priorTask.result?.changedFiles ?? [],
            recommendationSource
          }
        }
      : {}),
    acceptanceCriteria: [
      ...acceptanceCriteriaFor(input.plan, deliverable, input.text, interpretation, applicability),
      ...(referenceBlocked
        ? [
            `Before editing or running commands, ask the user to clarify: ${referenceReason || 'which historical recommendation source to use'}`
          ]
        : [])
    ],
    interpretation
  }
}

/** A patch the authority cannot write becomes a described change in chat. */
function feasibleDeliverable(
  deliverable: TaskContract['deliverable'],
  canEdit: boolean
): TaskContract['deliverable'] {
  return deliverable === 'patch' && !canEdit ? 'answer' : deliverable
}

/**
 * Acceptance follows the deliverable the authority can produce. A mutation plan's
 * completion rule never applies to an answer that cannot edit or run anything.
 */
function acceptanceCriteriaFor(
  plan: TurnPlan,
  deliverable: TaskContract['deliverable'],
  fallback: string,
  interpretation: NonNullable<TaskContract['interpretation']>,
  applicability?: ScopeApplicability
): string[] {
  // The completion rule is built for the scope, not patched afterwards: a generic
  // request never carries a file-grounding criterion that a later line contradicts.
  const base =
    deliverable === 'answer' && (plan.intent === 'edit' || plan.intent === 'run')
      ? 'The requested change is described or shown in chat without claiming it was applied or verified.'
      : plan.executionPlan
        ? executionPlanFor(plan.mode, plan.intent, applicability).doneWhen
        : fallback
  // Each obligation is checked on its own; one satisfied part never completes the task.
  return [...new Set([base, ...interpretation.obligations.map((obligation) => obligation.text)])]
}

const MAX_INHERITED_REQUIREMENTS = 8
const MAX_PARENT_REQUEST_CHARS = 600
const MAX_INHERITED_FILES = 12

function mergedEffects(
  parent: TaskInterpretation['constraints'],
  child: TaskInterpretation['constraints']
): TaskInterpretation['constraints'] {
  if (!parent || !child) return parent ?? child
  return {
    edit: parent.edit || child.edit,
    verification: parent.verification || child.verification,
    execution: parent.execution || child.execution,
    commit: parent.commit || child.commit,
    external: parent.external || child.external,
    trace: [...parent.trace, ...child.trace]
  }
}

/**
 * A subgoal rarely restates what its parent asked for, so reading it alone loses the
 * stack and every stated limit. A child may narrow the parent's request. Picking one of
 * several languages the parent named is narrowing; naming a different one is a conflict,
 * which is recorded for the coordinator while the parent's requirement stands. Limits
 * only add up, and obligations and recommendations stay with the parent.
 */
function inheritRequirements(
  parent: TaskContract,
  goal: string,
  child: TaskInterpretation,
  constraints: readonly string[]
): { interpretation: TaskInterpretation; inherited: InheritedRequirements } {
  const carried = [...new Set([...(parent.inherited?.constraints ?? []), ...constraints])]
  const problem = handoffConstraintProblem(carried)
  if (problem) throw new Error(problem)
  const from = interpretationOf(parent)
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    Boolean(a && b && a.toLowerCase() === b.toLowerCase())
  const parentRequest =
    parent.inherited?.parentRequest ?? parent.originalText.slice(0, MAX_PARENT_REQUEST_CHARS)
  const narrows = namedLanguages(parent.originalText).some((name) => same(name, child.language))
  const namesSource = same(from.sourceLanguage, child.language)
  const conflict =
    from.language &&
    child.language &&
    !same(from.language, child.language) &&
    !namesSource &&
    !narrows
  const language = narrows && !namesSource ? child.language : (from.language ?? child.language)
  const frameworks = [...new Set([...from.frameworks, ...child.frameworks])]
  const lower = goal.toLowerCase()
  return {
    interpretation: {
      ...child,
      language,
      sourceLanguage: child.sourceLanguage ?? from.sourceLanguage,
      languageAmbiguity: language ? undefined : from.languageAmbiguity,
      frameworks,
      forbidsMutation: from.forbidsMutation || child.forbidsMutation,
      constraints: mergedEffects(from.constraints, child.constraints),
      projectStack: from.projectStack,
      stackFit: from.stackFit,
      conceptFit: child.conceptFit ?? from.conceptFit
    },
    inherited: {
      fromTaskId: parent.taskId,
      parentRequest,
      constraints: carried,
      stack: [
        ...(language && !same(language, child.language) ? [language] : []),
        ...frameworks.filter((name) => !child.frameworks.includes(name))
      ],
      requirements: [
        ...new Set([
          ...(parent.inherited?.requirements ?? []),
          ...requestConstraints(parent.originalText).phrases
        ])
      ]
        .filter((phrase) => !lower.includes(phrase.toLowerCase()))
        .slice(0, MAX_INHERITED_REQUIREMENTS),
      files: [
        ...new Set([...(parent.inherited?.files ?? []), ...pathsIn(parent.originalText)])
      ].slice(0, MAX_INHERITED_FILES),
      conflicts: [
        ...(parent.inherited?.conflicts ?? []),
        ...(conflict
          ? [{ field: 'language' as const, parent: from.language!, child: child.language! }]
          : [])
      ]
    }
  }
}

function inheritedCriteria(inherited: InheritedRequirements, deliverable: string) {
  return [
    ...(inherited.stack.length && deliverable === 'patch'
      ? [`Use ${inherited.stack.join(', ')}, as the parent request requires.`]
      : []),
    ...inherited.requirements.map((phrase) => `Keep to the parent request: ${phrase}.`),
    ...inherited.conflicts.map(
      ({ parent, child }) =>
        `This goal names ${child} but the parent request requires ${parent}. Use ${parent} and report the conflict to your coordinator.`
    )
  ]
}

export function childTaskContract(
  parent: TaskContract,
  plan: TurnPlan,
  goal: string,
  workspacePath: string,
  taskId: string,
  constraints: readonly string[] = []
): TaskContract {
  const suppliedSource = providedReviewOperands(goal).length > 0
  const files = plan.intent === 'edit' ? resolveFileRequest(goal) : undefined
  const unresolved = Boolean(files && files.state !== 'resolved')
  const request = interpretRequest({ text: goal, intent: plan.intent, canEdit: !effectConstraints(goal).edit,
    revision: parent.revision, route: plan.routeTrace })
  const authority = compileAuthority(plan, [goal, ...constraints].join('\n'),
    suppliedSource || unresolved, undefined, parent.authority)
  const edit = authority.edit
  const deliverable = feasibleDeliverable(
    plan.intent === 'edit'
      ? 'patch'
      : plan.intent === 'review'
        ? 'review'
        : plan.intent === 'plan'
          ? 'plan'
          : plan.intent === 'run' || plan.intent === 'verify'
            ? 'execution-report'
            : 'answer',
    edit
  )
  const { interpretation, inherited } = inheritRequirements(
    parent,
    goal,
    interpretRequest({
      text: goal,
      intent: plan.intent,
      canEdit: edit,
      revision: parent.revision,
      route: plan.routeTrace
    }),
    constraints
  )
  const root = realpathSync(workspacePath)
  const relativeProject =
    parent.scope.workspaceRoot && parent.scope.projectRoot
      ? relative(parent.scope.workspaceRoot, parent.scope.projectRoot)
      : ''
  const projectRoot = relativeProject ? join(root, relativeProject) : root
  if (!isPathInside(root, projectRoot))
    throw new Error('The inherited project scope escapes its workspace.')
  return {
    ...parent,
    referenceBinding: undefined,
    // A child owns its assignment; never inherit the parent's requested artifacts.
    requested: {
      ...(!providedReviewOperands(goal).length && asksForWorkspaceInspection(requestTextForIntent(goal)) ? { evidence: 'source-read' as const } : {}),
      intent: plan.intent,
      artifact: request.artifact,
      destination: request.destination,
      targetFiles: files?.paths ?? [],
      state: unresolved ? 'needs-reference' : 'resolved'
    },
    contextOrigin: parent.contextOrigin
      ? bindContextOrigin(parent.contextOrigin, { root, projectRoot, taskId })
      : undefined,
    taskId,
    parentTaskId: parent.taskId,
    originalText: goal,
    intent: plan.intent,
    deliverable,
    // A child owns a bounded assignment; the parent's follow-up state is not its own.
    continuation: undefined,
    result: undefined,
    // The parent's selected recommendations are its work, not this assignment.
    recommendations: [],
    recommendationSelection: undefined,
    inherited,
    scope: { ...parent.scope, workspaceRoot: root, projectRoot,
      ...(suppliedSource ? {applicability:'generic' as const} : {}) },
    authority,
    acceptanceCriteria: [
      ...acceptanceCriteriaFor(plan, deliverable, goal, interpretation, suppliedSource ? 'generic' : parent.scope.applicability),
      ...inheritedCriteria(inherited, deliverable)
    ],
    interpretation
  }
}
