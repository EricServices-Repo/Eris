import type { AgentToolsCeiling, ChatIntent } from './settings-schema'

/** What the user asked to receive, independent of which worker produces it. */
export type RequestedArtifact =
  'explanation' | 'code-example' | 'design' | 'plan' | 'review' | 'patch' | 'execution-report'

/**
 * generic: answerable without the project; selected-project: the work lands in
 * the open project; named-target: the user named a project; unverified: the
 * project may be relevant, but nothing has shown that it is.
 */
export type ScopeApplicability = 'generic' | 'selected-project' | 'named-target' | 'unverified'

/**
 * Whether the reply must cite inspected project sources. Derived from applicability,
 * never from the folder merely existing: required for project work, optional when the
 * project may be relevant, none when the request is answerable without it.
 */
export type EvidenceRequirement = 'required' | 'optional' | 'none'

export function evidenceRequirementFor(
  applicability: ScopeApplicability | undefined
): EvidenceRequirement {
  if (applicability === 'generic') return 'none'
  if (applicability === 'unverified') return 'optional'
  // Contracts saved before applicability existed keep their prior, grounded behavior.
  return 'required'
}

/** Languages and frameworks observed in the selected project's manifests. */
export interface ProjectStack {
  languages: string[]
  frameworks: string[]
}

/** Where the artifact lands. Only workspace and new-project destinations imply edits. */
export type ArtifactDestination = 'chat' | 'workspace' | 'new-project'

/** One separately checkable part of the request, in the order the user gave it. */
export interface TaskObligation {
  id: string
  kind:
    | 'answer'
    | 'implementation'
    | 'tests'
    | 'verification'
    | 'design'
    | 'plan'
    | 'review'
    | 'constraint'
  text: string
  /**
   * A named part of a multi-part deliverable (“simple”, “robust”, “comparison”). Each
   * component is satisfied on its own; one version never completes another.
   */
  component?: string
  /** The user's exact phrase this obligation came from, in the request text. */
  source?: { text: string; start: number; end: number }
}

/** A recommendation that a later turn can refer to without repeating it. */
export interface TaskRecommendation {
  /** Stable for the same text in the same source answer. */
  id: string
  text: string
  /** Digest of the answer that offered it. */
  source: string
  /** Workspace paths the recommendation names. */
  targets?: string[]
  /** The heading it appeared under, lowercased. */
  section?: string
}

/** How one selected recommendation ended; every selected item gets exactly one. */
export interface RecommendationStatus {
  id: string
  state: 'completed' | 'deferred' | 'blocked' | 'pending'
  reason?: string
}

export interface RequirementProgress {
  id: string
  text: string
  state: 'satisfied' | 'partial' | 'blocked' | 'not-attempted'
  evidenceTaskId?: string
  evidencePaths: string[]
  remainingPaths: string[]
}

export interface TaskTurnResult {
  terminal: 'complete' | 'incomplete' | 'error' | 'stopped'
  /** Recommendations offered by this turn's answer. */
  offeredRecommendations: TaskRecommendation[]
  changedFiles: string[]
  answerDigest: string
  /** Versioned digest of the named file set at an explicit continuation boundary. */
  fileReceipt?: { version: 1; digest: string }
  /** Per-recommendation accounting for a turn that implemented earlier recommendations. */
  recommendationStatus?: RecommendationStatus[]
  requirements?: RequirementProgress[]
}

/** One rendered-text observation, never proof of other behavior or an entire task. */
export interface PreviewCheckEvidence {
  kind: 'visible-text'
  scope: 'task-preview'
  status: 'passed' | 'failed'
  taskRevision: number
  requirementIds: string[]
}

export function previewCheckSummary(check: PreviewCheckEvidence): string {
  const target = check.requirementIds.length ? 'Requested visible text' : 'Agent-selected visible text'
  return target + ' check ' + check.status + ' in the local preview.'
}

/** A parser result and a project script must not be presented as UI coverage. */
export function completionCheckNotes(completion?: TaskCompletionEvidence): string[] {
  if (!completion) return []
  const { syntaxCheck, projectCheck, previewCheck } = completion
  const notes: string[] = []
  if (syntaxCheck) {
    if (syntaxCheck.problems)
      notes.push(`Syntax and structure checks failed or could not finish for ${syntaxCheck.problems} item${syntaxCheck.problems === 1 ? '' : 's'}.`)
    else if (syntaxCheck.checked)
      notes.push(`Syntax and structure checks passed for ${syntaxCheck.checked} changed file${syntaxCheck.checked === 1 ? '' : 's'}.`)
  }
  if (projectCheck) notes.push(projectCheckSummary(projectCheck))
  if (previewCheck) notes.push(previewCheckSummary(previewCheck))
  return notes
}

export interface ProjectCheckEvidence {
  kind: 'test' | 'typecheck' | 'lint' | 'other'
  command: string
  scope: 'project'
  status: 'passed' | 'failed' | 'skipped'
  testCount?: number
  taskRevision?: number
  requirementIds: string[]
}

export function projectCheckSummary(check: ProjectCheckEvidence): string {
  const name = { test: 'Project test command', typecheck: 'Typecheck', lint: 'Lint', other: 'Project check' }[check.kind]
  if (check.status === 'skipped') return `${name} skipped${check.testCount === 0 ? ' (zero tests)' : ''}.`
  const count = check.kind === 'test'
    ? check.testCount === undefined ? ' (test count unavailable)' : ` (${check.testCount} tests reported)` : ''
  const relevance = !check.requirementIds.length && check.status === 'passed'
    ? ' Requested behavior still needs a targeted check.' : ''
  return `${name} ${check.status}${count}.${relevance}`
}

/** Independent finalization dimensions; evaluator availability is not execution evidence. */
export interface TaskCompletionEvidence {
  execution: 'completed' | 'incomplete'
  verification: 'passed' | 'failed' | 'not-run'
  projectCheck?: ProjectCheckEvidence
  previewCheck?: PreviewCheckEvidence
  syntaxCheck?: { checked: number; problems: number; taskRevision: number }
  /** Display hint only. A new turn must revalidate the stored receipt. */
  remainingFileCount?: number
  requirements?: RequirementProgress[]
  assessment: {
    status: 'supported' | 'partial' | 'unresolved' | 'not-run'
    model?: string
    failure?: string
    reason?: string
  }
  persistence: 'saved' | 'failed' | 'not-required'
}

/** How the resolver reached the final intent. Stable rule IDs, not prose. */
export interface IntentResolution {
  intent: ChatIntent
  initialIntent: ChatIntent
  source: 'bypass' | 'semantic' | 'fallback' | 'forced'
  /** Bypass rule, semantic acceptance, or the fallback rule that produced the intent. */
  rule: string
  confidence?: number
  failure?:
    | 'timeout'
    | 'cancelled'
    | 'transport-error'
    | 'malformed-json'
    | 'schema-invalid'
    | 'low-confidence'
  /** Set when a conservative rule changed the intent the resolver would otherwise return. */
  downgrade?: { from: ChatIntent; to: ChatIntent; rule: string }
  durationMs: number
  /** Requested files resolved before model inference; never permission to write them. */
  targetFiles?: string[]
}

/** The single resolved reading of a request that routing, prompts and outcome checks share. */
export interface TaskInterpretation {
  revision: number
  artifact: RequestedArtifact
  destination: ArtifactDestination
  obligations: TaskObligation[]
  /** Explicit language and framework requirements from the request text. */
  language: string | null
  frameworks: string[]
  /** Language being converted from (“convert this Python to TypeScript”); language is the target. */
  sourceLanguage?: string | null
  /** Several explicitly named languages without a stated target. */
  languageAmbiguity?: string[]
  /** Request explicitly forbids workspace edits ("do not edit", "without changing files"). */
  forbidsMutation: boolean
  /**
   * Each effect the request forbids, with the phrase that forbade it. Absent on
   * contracts saved before effects were separated, and when nothing is forbidden.
   */
  constraints?: {
    edit: boolean
    verification: boolean
    execution: boolean
    commit: boolean
    external: boolean
    trace: Array<{
      phrase: string
      effects: Array<'edit' | 'verification' | 'execution' | 'commit' | 'external'>
    }>
  }
  /** Observed project stack, compared with the requested one. */
  projectStack?: ProjectStack | null
  stackFit?: 'match' | 'mismatch' | 'unknown' | 'not-applicable'
  /** A requested concept that belongs to another ecosystem, e.g. React error boundaries in Rust. */
  conceptFit?: { concept: string; ecosystem: string; requestedLanguage: string } | null
  route: { heuristicRule: string; overrides: string[] }
  resolution?: IntentResolution
  /**
   * Structured provenance for the artifact and scope decisions: the rule that chose
   * each and the alternatives it rejected. Program provenance, not model reasoning.
   */
  trace?: {
    version: 1
    artifactRule: string
    rejected: string[]
    scopeRule?: string
    /** Explicit clauses past the extraction bound; they remain only in the request text. */
    unparsedRequirements?: number
  }
}

/** What a child must honour from its parent's request. It never adds authority or work. */
export interface InheritedRequirements {
  fromTaskId: string
  /** The top-level request, bounded, so limits the parser did not recognize still reach the child. */
  parentRequest: string
  /** Stated by the coordinator. Part of the required task block, so never truncated. */
  constraints: string[]
  /** Stack the parent required and the child's own goal did not state. */
  stack: string[]
  /** The parent's explicit clauses, such as "without changing the public API". */
  requirements: string[]
  /** Files the parent named. Background for the assignment, not a list of things to do. */
  files: string[]
  /** The child's goal named something else. The parent's requirement stands. */
  conflicts: Array<{ field: 'language'; parent: string; child: string }>
}

export interface TaskContract {
  /** Requested work is retained even when mode, routing or capability blocks execution. */
  requested?: {
    intent: ChatIntent
    artifact: RequestedArtifact
    destination: ArtifactDestination
    targetFiles: string[]
    targetReason?: string
    resumeFileRequirements?: boolean
    /** Proof inputs only. Write authority stays limited to targetFiles. */
    resumeSource?: { text: string; paths: string[] }
    targetQuestion?: { text: string; choices: string[] }
    /** Compiled from the request, independently of worker/intent selection. */
    evidence?: 'source-read'
    state: 'resolved' | 'needs-reference' | 'needs-clarification'
  }
  contextOrigin?: import('./context-origin').ContextOrigin
  referenceBinding?: import('./reference-binding').TaskReferenceBinding
  version: 2
  taskId: string
  parentTaskId?: string
  revision: number
  threadId: string | null
  originalText: string
  intent: ChatIntent
  deliverable: 'answer' | 'review' | 'plan' | 'patch' | 'execution-report'
  scope: {
    workspaceRoot: string | null
    projectRoot: string | null
    projectId: string | null
    state: 'resolved' | 'ambiguous' | 'missing'
    candidates: string[]
    /**
     * Whether the resolved project is evidence for this request. A resolved root
     * only means the folder exists; it does not mean it implements the topic.
     */
    applicability?: ScopeApplicability
  }
  authority: {
    tools: AgentToolsCeiling
    edit: boolean
    execute: 'none' | 'verification' | 'approved'
    externalEffects: boolean
  }
  /** Present on a child task. */
  inherited?: InheritedRequirements
  skillIds?: string[]
  /** Recommendations this follow-up refers to (“implement those”), resolved at intake. */
  recommendations: TaskRecommendation[]
  /** How the follow-up selected them: all, by number, by name, or all except some. */
  recommendationSelection?: {
    mode: 'all' | 'numbered' | 'named' | 'except'
    excludedIds: string[]
    unresolved?: string
  }
  acceptanceCriteria: string[]
  /** Set when this turn continues an earlier task in the same thread and project. */
  continuation?: {
    priorTaskId: string
    /** Files the prior turn actually changed, for “what did you change?”. */
    changedFiles: string[]
    /** How referenced recommendations were found. */
    recommendationSource: 'prior-task' | 'prior-answer-prose' | 'historical-artifact' | 'none'
  }
  /** What this turn produced; recorded after it ends and read by the next turn. */
  result?: TaskTurnResult
  /** Absent on contracts saved before interpretations existed; read via interpretationOf. */
  interpretation?: TaskInterpretation
}

const ARTIFACT_FOR_DELIVERABLE: Record<TaskContract['deliverable'], RequestedArtifact> = {
  answer: 'explanation',
  review: 'review',
  plan: 'plan',
  patch: 'patch',
  'execution-report': 'execution-report'
}

/** Cheap intake failures must not allocate a model simply to display a clarification. */
export function taskIntakeBlocked(task: TaskContract | undefined, mode: 'ask' | 'agent'): boolean {
  if (!task) return false
  return (task.requested !== undefined && task.requested.state !== 'resolved') ||
    (task.requested?.evidence === 'source-read' && !task.scope.projectRoot) ||
    task.interpretation?.resolution?.rule === 'missing-file-reference' ||
    (mode !== 'ask' && task.requested?.artifact === 'patch' && !task.authority.edit)
}

/** User-facing summary of the resolved gateway contract, not a promise of completion. */
export function taskActionSummary(task: TaskContract): string {
  const blocked = task.requested && task.requested.state !== 'resolved'
  const parts = task.scope.projectRoot?.split(/[\\/]/).filter(Boolean) ?? []
  const root = parts[parts.length - 1]
  if (blocked) return 'Needs clarification · no changes allowed'
  const action = task.deliverable === 'patch' ? (task.authority.edit ? 'Edit' : 'Cannot edit')
    : task.deliverable === 'review' ? 'Review'
    : task.deliverable === 'plan' ? 'Plan'
    : task.deliverable === 'execution-report' ? 'Run commands or checks'
    : 'Answer in chat'
  const destination = task.deliverable === 'answer' ? 'chat'
    : task.scope.applicability === 'generic' ? 'provided material'
    : task.requested?.targetReason ? task.requested.targetFiles.join(', ')
    : root || 'project unresolved'
  const count = task.interpretation?.obligations.length ?? 0
  const requirements = count > 0 ? ` · ${count} requirement${count === 1 ? '' : 's'}` : ''
  const effects = task.authority.edit ? 'file edits allowed'
    : task.authority.execute === 'approved' ? 'approved commands allowed'
    : task.authority.execute === 'verification' ? 'verification commands allowed'
    : 'no file edits or commands'
  return `${action} · ${destination}${requirements} · ${effects}`
}

/** Compatibility default for contracts persisted before interpretations were recorded. */
export function interpretationOf(contract: TaskContract): TaskInterpretation {
  if (contract.interpretation) return contract.interpretation
  const artifact = ARTIFACT_FOR_DELIVERABLE[contract.deliverable]
  return {
    revision: contract.revision,
    artifact,
    destination: artifact === 'patch' ? 'workspace' : 'chat',
    obligations: [],
    language: null,
    frameworks: [],
    forbidsMutation: false,
    route: { heuristicRule: 'legacy', overrides: [] }
  }
}

/** A worker or recovery route may reduce authority, never increase it. */
export function intersectToolPolicy(
  policy: AgentToolsCeiling,
  contract: TaskContract
): AgentToolsCeiling {
  const levels: AgentToolsCeiling[] = ['none', 'read', 'edit', 'full']
  return levels[Math.min(levels.indexOf(policy), levels.indexOf(contract.authority.tools))]!
}

/**
 * Internally impossible contracts: a deliverable or acceptance rule the granted
 * authority cannot satisfy. Callers reject these before inference.
 */
export function taskContractConflicts(contract: TaskContract): string[] {
  const conflicts: string[] = []
  const { authority, deliverable } = contract
  if (contract.requested?.evidence === 'source-read' && contract.scope.projectRoot &&
      (authority.tools === 'none' || contract.scope.applicability === 'generic'))
    conflicts.push('The request requires source inspection, but the contract removes project evidence or read tools.')
  if (contract.requested?.state !== undefined && contract.requested.state !== 'resolved' &&
      (authority.edit || authority.execute !== 'none' || authority.externalEffects))
    conflicts.push('Unresolved requested work cannot authorize effects.')
  if (deliverable === 'patch' && !authority.edit)
    conflicts.push('A patch deliverable requires edit authority.')
  if (authority.edit && authority.tools !== 'edit' && authority.tools !== 'full')
    conflicts.push('Edit authority exceeds the tool ceiling.')
  if (authority.execute === 'approved' && authority.tools !== 'full')
    conflicts.push('Approved execution requires the full tool ceiling.')
  if (authority.externalEffects && authority.tools !== 'full')
    conflicts.push('External effects require the full tool ceiling.')
  if (deliverable === 'answer' && authority.tools === 'none' && authority.execute !== 'none')
    conflicts.push('A tool-free answer cannot execute commands.')
  const interpretation = contract.interpretation
  if (interpretation) {
    if (interpretation.destination !== 'chat' && !authority.edit)
      conflicts.push('A workspace destination requires edit authority.')
    if (interpretation.artifact === 'patch' && deliverable !== 'patch')
      conflicts.push('A patch artifact requires a patch deliverable.')
    const constraints = interpretation.constraints
    if (constraints) {
      if (constraints.edit && authority.edit)
        conflicts.push('The request forbids edits, but the contract grants them.')
      if ((constraints.execution || constraints.verification) && authority.execute !== 'none')
        conflicts.push('The request forbids running commands, but the contract grants it.')
    } else if (
      interpretation.forbidsMutation &&
      (authority.edit || authority.execute === 'approved')
    )
      conflicts.push('The request forbids changes, but the contract grants them.')
  }
  return conflicts
}
