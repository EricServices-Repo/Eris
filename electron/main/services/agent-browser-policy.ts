/** Keep each preview confined to one task-owned origin or an explicitly approved HTTPS origin. */
export function previewOrigin(raw: string, managed: string[]) {
  const url = new URL(raw)
  if (url.username || url.password) throw new Error('Preview URLs cannot contain credentials')
  if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) &&
    managed.some((origin) => {
      try {
        const owned = new URL(origin)
        return owned.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(owned.hostname) &&
          !owned.username && !owned.password && owned.port === url.port && url.port !== ''
      } catch { return false }
    })) {
    url.hostname = '127.0.0.1'
    return { url: url.href, origin: url.origin, approval: false }
  }
  if (url.protocol !== 'https:') throw new Error('Use a task-owned development server or HTTPS')
  return { url: url.href, origin: url.origin, approval: true }
}

export function previewAllows(raw: string, origin: string) {
  try {
    const url = new URL(raw)
    return !url.username && !url.password && ['https:', 'http:'].includes(url.protocol) && url.origin === origin
  } catch { return false }
}

export function previewVerification(visible: string, expected: string, errors: string[]) {
  if (!expected.trim()) throw new Error('Provide the expected visible text')
  if (errors.length) throw new Error(errors.slice(-5).join('\n'))
  if (!visible.includes(expected)) throw new Error('Expected visible text was missing')
  return 'Expected text found with no captured console errors.'
}

/** Only a standalone, positive visible-text requirement can be matched by this oracle.
 * Don't retain page content, selections or model-supplied strings in the receipt. */
export function previewCheck(request: string, revision: number, expected: string, ok: boolean):
  import('../../../src/shared/task-contract').PreviewCheckEvidence {
  const requirementIds: string[] = []
  request.split(/\r?\n/, 200).forEach((line, index) => {
    const literal = line.trim().match(/^(?:[-*] )?(?:show|display|render) (?:the text )?"([^"]{1,256})"[.]?$/i)
    if (literal && literal[1] === expected && expected.trim()) requirementIds.push('visible-text-line-' + (index + 1))
  })
  return { kind: 'visible-text', scope: 'task-preview', status: ok ? 'passed' : 'failed',
    taskRevision: revision, requirementIds }
}
