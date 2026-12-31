import { open } from 'node:fs/promises'
import { resolveInWorkspace } from '../workspace-fs'
import { pathNeedsProjectVerify } from './heuristics'
import { artifactProblem, syntaxCheckable } from './requested-files'

export async function checkChangedArtifacts(root: string, files: string[], signal?: AbortSignal) {
  const product = [...new Set(files)].filter(pathNeedsProjectVerify)
  const problems: string[] = []
  let bytes = 0,
    checked = 0
  if (product.length > 100)
    return {
      checked,
      problems: ['Artifact validation exceeds the 100-file bound; verify a smaller task.']
    }
  for (const rel of product) {
    signal?.throwIfAborted()
    try {
      const abs = resolveInWorkspace(root, rel)
      const file = await open(abs, 'r')
      try {
        const stat = await file.stat()
        if (stat.isDirectory()) continue
        bytes += stat.size
        if (!stat.isFile() || stat.size > 1_000_000 || bytes > 2_000_000) {
          problems.push(rel + ': artifact validation size bound exceeded')
          break
        }
        const buffer = Buffer.alloc(stat.size + 1)
        const read = await file.read(buffer, 0, buffer.length, 0)
        if (read.bytesRead !== stat.size) throw Error('File changed during validation')
        const problem = artifactProblem(rel, buffer.toString('utf8', 0, stat.size))
        if (syntaxCheckable(rel)) checked++
        if (problem) problems.push(rel + ': ' + problem)
      } finally {
        await file.close()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        problems.push(rel + ': artifact could not be validated')
    }
  }
  signal?.throwIfAborted()
  return { checked, problems }
}
