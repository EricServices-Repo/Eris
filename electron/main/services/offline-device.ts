import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { session } from 'electron'
import { userDataRoot } from './paths'
import { offline, offlineFetch, browserRequestAllowed } from './offline'

const marker = () => join(userDataRoot(), 'offline.enabled')
export function devicePolicy() {
  return { active: offline(), enabled: existsSync(marker()) }
}
export function saveDevicePolicy(enabled: boolean) {
  if (enabled) {
    mkdirSync(userDataRoot(), { recursive: true })
    if (!existsSync(marker())) writeFileSync(marker(), '1', { flag: 'wx' })
  } else if (existsSync(marker())) unlinkSync(marker())
  return devicePolicy()
}
export function activateDevicePolicy() {
  if (!existsSync(marker())) {
    delete process.env.ERIS_DEVICE_OFFLINE
    return
  }
  process.env.ERIS_DEVICE_OFFLINE = '1'
  globalThis.fetch = offlineFetch(globalThis.fetch.bind(globalThis))
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !browserRequestAllowed(details.url) })
  })
}
