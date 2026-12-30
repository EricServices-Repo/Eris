import { relative, resolve } from 'path'
import { isPathInside } from './workspace-fs'
import type { TaskContract, RequirementProgress } from '../../../src/shared/task-contract'

/** Shared by progress reporting and the durable terminal receipt. */
export function observedRequirements(task: TaskContract, changedFiles: string[]): RequirementProgress[] {
  const { workspaceRoot, projectRoot } = task.scope
  if (!workspaceRoot || !projectRoot || task.requested?.artifact !== 'patch') return []
  const prefix = relative(workspaceRoot, projectRoot).replace(/\\/g, '/')
  const recorded = new Set(changedFiles.map((name) => resolve(workspaceRoot, name)))
  const known = (name: string) => {
    const path = name.replace(/\\/g, '/')
    const full = resolve(prefix && path.startsWith(prefix + '/') ? workspaceRoot : projectRoot, path)
    return isPathInside(projectRoot, full) && recorded.has(full)
  }
  const source = task.requested.resumeSource
  const clauses = (source?.text ?? task.originalText).split(/[;\n]/).map(line => line.trim())
  const targets = source?.paths ?? task.requested.targetFiles
  const items = task.recommendations.length
    ? task.recommendations.map((item) => ({ id: item.id, text: item.text, paths: item.targets ?? [], artifactOnly: false }))
    : (task.requested.targetFiles ?? []).map((path) => ({
        id: 'file-' + (targets.indexOf(path) + 1),
        text: clauses.find(line => line.includes(path) && targets.filter(name => line.includes(name)).length === 1)
          ?? 'Change ' + path, paths: [path], artifactOnly: true
      }))
  return items.map((item) => {
    const evidencePaths = item.paths.filter(known)
    const remainingPaths = item.paths.filter((path) => !evidencePaths.includes(path))
    const state = !task.authority.edit || task.requested?.state !== 'resolved' ? 'blocked'
      : item.artifactOnly && !remainingPaths.length ? 'satisfied'
      : evidencePaths.length ? 'partial' : 'not-attempted'
    return { id: item.id, text: item.text, state, ...(evidencePaths.length ? { evidenceTaskId: task.taskId } : {}), evidencePaths, remainingPaths }
  })
}
