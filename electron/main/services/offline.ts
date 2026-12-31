/** The startup policy is device owned. A workspace cannot override it. */
export const offline = () => process.env.ERIS_DEVICE_OFFLINE === '1'
export const offlineReason =
  'Offline mode blocks external connections and unrestricted host tools. Change General settings and restart Eris.'
export function requireOnline() {
  if (offline()) throw Error(offlineReason)
}
export function loopbackRequest(input: string) {
  try {
    const url = new URL(input)
    return (
      ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}
export function offlineFetch(transport: typeof fetch): typeof fetch {
  return async (input, options) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!loopbackRequest(url)) throw Error(offlineReason)
    return transport(input, { ...options, redirect: 'error' })
  }
}
export function browserRequestAllowed(url: string) {
  return !offline() || /^(file|blob|data|about|devtools):/i.test(url) || loopbackRequest(url)
}
