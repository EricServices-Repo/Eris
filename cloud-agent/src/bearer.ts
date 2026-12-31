/** Accept a single Bearer credential, with optional HTTP whitespace. */
export function bearerToken(authorization: string | undefined): string {
  const header = authorization?.trim() ?? ''
  if (!/^Bearer[ \t]/i.test(header)) return ''
  const token = header.slice(7).trim()
  return /\s/.test(token) ? '' : token
}
