import { profileDelta, projectTransferSizes } from '../services/profile-delta'
import { ipcMain, shell } from 'electron'
import os from 'os'
import { isDeepStrictEqual } from 'node:util'
import { getResolvedSettings, setSettings } from '../services/settings'
import {
  applyProfileBundle,
  buildEricServicesStatus,
  buildProfileBundle,
  buildSyncableSettings,
  ericServicesFetchMe,
  connectionsMissingKeys,
  ericServicesListDevices,
  ericServicesLogin,
  ericServicesLogout,
  ericServicesPollDeviceLogin,
  ericServicesPullSettings,
  ericServicesPushSettings,
  ericServicesRevokeDevice,
  ericServicesStartDeviceLogin,
  ericServicesTokenRef,
  isEricServicesAuthFailure,
  mergePulledUserSettings,
  planPatchFromProfile,
  summarizeProfileChanges
} from '../services/ericservices'
import { syncMcpRuntime } from '../services/mcp-runtime'
import {
  applyHostedModelsRefresh,
  enableErisCloudAfterSignIn,
  setErisCloudEnabled
} from '../services/eris-cloud-connection'
import { existsSync } from 'fs'
import { appState } from '../app-state'
import { getSecret, storeSecret } from './shared'

export function registerEricServicesIpc(): void {
  let syncNotice = ''
  let backgroundSyncRunning = false
  const profileTimer = setInterval(() => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    if (
      backgroundSyncRunning ||
      !settings.ericServices.linked ||
      settings.ericServices.syncEnabled === false
    )
      return
    backgroundSyncRunning = true
    void (async () => {
      const result = await syncEricServicesProfile('bidirectional')
      syncNotice = result.ok
        ? result.changes?.filter((c) => c.startsWith('Skipped')).join(' ') || ''
        : result.error || 'Sync failed'
    })()
      .catch((error) => {
        syncNotice = String(error)
      })
      .finally(() => {
        backgroundSyncRunning = false
      })
  }, 60000)
  profileTimer.unref()

  ipcMain.handle('ericServices:status', async (_e, opts?: { cached?: boolean }) => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const token = settings.ericServices.tokenRef ? getSecret(settings.ericServices.tokenRef) : null
    const base = { ...buildEricServicesStatus(settings, Boolean(token)), syncNotice }
    if (opts?.cached || !token || !settings.ericServices.linked) return base
    const me = await ericServicesFetchMe(settings.ericServices.apiBase, token)
    const stillCurrent = () => {
      const current = getResolvedSettings(appState.currentWorkspace).ericServices
      return (
        current.linked &&
        current.apiBase === settings.ericServices.apiBase &&
        current.tokenRef === settings.ericServices.tokenRef &&
        getSecret(current.tokenRef) === token
      )
    }
    if (!stillCurrent())
      return buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), false)
    if (!me.ok) {
      const needsReauth = isEricServicesAuthFailure(me.error, me.status)
      return {
        ...base,
        ok: false,
        error: me.error,
        needsReauth,
        // Keep username/email for the re-auth prompt, but treat session as expired.
        linked: needsReauth ? false : base.linked
      }
    }
    applyHostedModelsRefresh(me.hostedModels)
    if (me.profile) {
      const planPatch = planPatchFromProfile(me.profile)
      setSettings(
        'user',
        {
          ericServices: {
            username: me.profile.username || settings.ericServices.username,
            email: me.profile.email || settings.ericServices.email,
            ...planPatch
          }
        },
        appState.currentWorkspace
      )
    }
    try {
      const { pullUsageFromProfile } = await import('../services/usage-sync')
      await pullUsageFromProfile()
    } catch {
      /* usage.php may not be deployed yet */
    }
    return {
      ...buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true),
      syncNotice,
      profile: me.profile ?? null,
      hostedAllowance: stillCurrent() ? me.hostedModels?.allowance : undefined
    }
  })

  ipcMain.handle(
    'ericServices:login',
    async (
      _e,
      payload: { username: string; password: string; apiBase?: string; syncAfter?: boolean }
    ) => {
      const settings = getResolvedSettings(appState.currentWorkspace)
      const apiBase = payload.apiBase?.trim() || settings.ericServices.apiBase
      const username = payload.username?.trim() || ''
      const password = payload.password || ''
      if (!username || !password) {
        return { ok: false, error: 'Username and password are required' }
      }
      const result = await ericServicesLogin(apiBase, username, password, 'Eris')
      if (!result.ok || !result.token) {
        return { ok: false, error: result.error || 'Login failed' }
      }
      const ref = ericServicesTokenRef()
      storeSecret(ref, result.token)
      await enableErisCloudAfterSignIn(apiBase, result.token)
      const planPatch = planPatchFromProfile(result.profile)
      setSettings(
        'user',
        {
          ericServices: {
            apiBase,
            tokenRef: ref,
            linked: true,
            username: result.profile?.username || username,
            email: result.profile?.email || '',
            ...planPatch
          }
        },
        appState.currentWorkspace
      )

      let sync: { ok: boolean; error?: string; direction?: string } | undefined
      if (payload.syncAfter !== false && settings.ericServices.syncEnabled !== false) {
        // Use the just-issued token so sync never depends on a re-read race.
        sync = await syncEricServicesProfile('pull', result.token)
        if (!sync.ok) {
          // Push local prefs if nothing remote yet
          sync = await syncEricServicesProfile('push', result.token)
        }
      }

      try {
        const { pullUsageFromProfile } = await import('../services/usage-sync')
        await pullUsageFromProfile()
      } catch {
        /* usage.php optional until deployed */
      }

      // Warm Cloud health/model status so the first Agent job isn't a silent cold start.
      try {
        const resolved = getResolvedSettings(appState.currentWorkspace)
        const { prefetchCloudAgentsWarm } = await import('../services/cloud-agent-inline')
        void prefetchCloudAgentsWarm(resolved, getSecret)
      } catch {
        /* best effort */
      }

      return {
        ok: true,
        profile: result.profile,
        status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true, {
          profile: result.profile ?? null
        }),
        sync
      }
    }
  )

  ipcMain.handle('ericServices:loginBrowser', async (_e, payload?: { apiBase?: string }) => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const apiBase = payload?.apiBase?.trim() || settings.ericServices.apiBase
    const started = await ericServicesStartDeviceLogin(apiBase, `Eris on ${os.hostname()}`)
    if (!started.ok || !started.deviceCode) {
      return { ok: false, error: started.error || 'Could not start browser sign-in' }
    }
    const path = started.verificationUrl || '/account/eris-device.php'
    const verify = /^https?:\/\//i.test(path)
      ? path
      : `${apiBase.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`
    await shell.openExternal(verify)
    const deadline = Date.now() + 5 * 60 * 1000
    const waitMs = Math.max(2, started.interval || 3) * 1000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      const polled = await ericServicesPollDeviceLogin(apiBase, started.deviceCode)
      if (!polled.ok)
        return {
          ok: false,
          error: polled.error || 'Browser sign-in failed',
          userCode: started.userCode
        }
      if (polled.status === 'expired' || polled.status === 'denied') {
        return { ok: false, error: 'Browser sign-in was not approved.', userCode: started.userCode }
      }
      if (polled.status === 'approved' && polled.token) {
        const ref = ericServicesTokenRef()
        storeSecret(ref, polled.token)
        await enableErisCloudAfterSignIn(apiBase, polled.token)
        const planPatch = planPatchFromProfile(polled.profile)
        setSettings(
          'user',
          {
            ericServices: {
              apiBase,
              tokenRef: ref,
              linked: true,
              username: polled.profile?.username || '',
              email: polled.profile?.email || '',
              ...planPatch
            }
          },
          appState.currentWorkspace
        )
        let sync:
          { ok: boolean; error?: string; direction?: string; changes?: string[] } | undefined
        if (settings.ericServices.syncEnabled !== false) {
          sync = await syncEricServicesProfile('pull', polled.token)
          if (!sync.ok) sync = await syncEricServicesProfile('push', polled.token)
        }
        try {
          const { pullUsageFromProfile } = await import('../services/usage-sync')
          await pullUsageFromProfile()
        } catch {
          /* usage optional */
        }
        return {
          ok: true,
          userCode: started.userCode,
          profile: polled.profile,
          sync,
          status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true, {
            profile: polled.profile ?? null
          })
        }
      }
    }
    return {
      ok: false,
      error: 'Timed out waiting for approval in the browser.',
      userCode: started.userCode
    }
  })

  ipcMain.handle('ericServices:devices', async () => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const token = settings.ericServices.tokenRef ? getSecret(settings.ericServices.tokenRef) : null
    if (!token) return { ok: false, error: 'Sign in first', devices: [] }
    return ericServicesListDevices(settings.ericServices.apiBase, token)
  })

  ipcMain.handle('ericServices:revokeDevice', async (_e, id: number) => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const token = settings.ericServices.tokenRef ? getSecret(settings.ericServices.tokenRef) : null
    if (!token) return { ok: false, error: 'Sign in first' }
    const result = await ericServicesRevokeDevice(settings.ericServices.apiBase, token, Number(id))
    if (result.ok && result.revokedCurrent) {
      storeSecret(ericServicesTokenRef(), '')
      setErisCloudEnabled(false)
      setSettings(
        'user',
        {
          ericServices: {
            tokenRef: '',
            linked: false,
            username: '',
            email: '',
            lastSyncedAt: '',
            plan: 'free',
            planLimits: {}
          }
        },
        appState.currentWorkspace
      )
    }
    return result
  })

  ipcMain.handle('ericServices:logout', async () => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const token = settings.ericServices.tokenRef ? getSecret(settings.ericServices.tokenRef) : null
    if (token) {
      await ericServicesLogout(settings.ericServices.apiBase, token).catch(() => undefined)
    }
    storeSecret(ericServicesTokenRef(), '')
    setErisCloudEnabled(false)
    setSettings(
      'user',
      {
        ericServices: {
          tokenRef: '',
          linked: false,
          username: '',
          email: '',
          lastSyncedAt: '',
          plan: 'free',
          planLimits: {}
        }
      },
      appState.currentWorkspace
    )
    return buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), false)
  })

  let syncQueue: Promise<unknown> = Promise.resolve()
  function syncEricServicesProfile(
    direction: 'pull' | 'push' | 'bidirectional',
    tokenOverride?: string | null
  ): ReturnType<typeof performEricServicesProfileSync> {
    const next = syncQueue
      .then(() => performEricServicesProfileSync(direction, tokenOverride))
      .then((result) => {
        if (
          result.ok &&
          direction !== 'push' &&
          appState.mainWindow &&
          !appState.mainWindow.isDestroyed()
        )
          appState.mainWindow.webContents.send('ericServices:profile-synced')
        return result
      })
    syncQueue = next.catch(() => undefined)
    return next
  }

  async function performEricServicesProfileSync(
    direction: 'pull' | 'push' | 'bidirectional',
    tokenOverride?: string | null
  ): Promise<{
    ok: boolean
    error?: string
    direction?: string
    updatedAt?: string | null
    status?: ReturnType<typeof buildEricServicesStatus>
    changes?: string[]
    missingKeys?: Array<{ id: string; name: string }>
  }> {
    const missingKeys = () => connectionsMissingKeys(getResolvedSettings(appState.currentWorkspace))
    const settings = getResolvedSettings(appState.currentWorkspace)
    const token =
      tokenOverride ||
      (settings.ericServices.tokenRef ? getSecret(settings.ericServices.tokenRef) : null)
    if (!token || !settings.ericServices.linked) {
      return { ok: false, error: 'Sign in to EricServic.es first' }
    }

    const { deletionLedger, chatVersion } = await import('../services/profile-deletions')
    const ledger = settings.ericServices.username ? deletionLedger(settings.ericServices) : null
    const { excludedChats = [], excludedProjects = [] } = settings.ericServices
    const sameAccount = () => {
      const current = getResolvedSettings(appState.currentWorkspace).ericServices
      return (
        isDeepStrictEqual(current.excludedChats ?? [], excludedChats) &&
        isDeepStrictEqual(current.excludedProjects ?? [], excludedProjects) &&
        current.linked &&
        current.username === settings.ericServices.username &&
        current.apiBase === settings.ericServices.apiBase &&
        current.tokenRef &&
        getSecret(current.tokenRef) === token
      )
    }
    const reconcile = async (
      bundle: Awaited<ReturnType<typeof ericServicesPullSettings>>['bundle']
    ) => {
      if (!sameAccount()) throw new Error('Account changed before sync')
      if (!bundle) return bundle
      const include = (chat: { id: string }) => !excludedChats.includes(chat.id)
      bundle = {
        ...bundle,
        chats: bundle.chats?.filter(include),
        projects: bundle.projects
          ?.filter((p) => !excludedProjects.includes(p.id))
          .map((p) => ({ ...p, chats: p.chats.filter(include) }))
      }
      if (!ledger) return bundle
      ledger.merge(bundle.deletedChats)
      if (!appState.chatStreamActive && ledger.state.everywhere.length) {
        const { getChat, deleteChat } = await import('../services/chats')
        const { getAppState } = await import('../services/workspace')
        const { deleteConversationEvidence } = await import('./storage')
        const { removeQueuedChat } = await import('../services/queued-chat')
        const workspaces = getAppState().workspaces
        for (const m of ledger.state.everywhere) {
          if (
            m.acknowledged.includes(ledger.state.device) ||
            excludedChats.includes(m.chat) ||
            (m.project && excludedProjects.includes(m.project))
          )
            continue
          const root = m.project === null ? null : workspaces.find((w) => w.id === m.project)?.path
          if (root === undefined || (root && !existsSync(root))) continue
          const local = await getChat(root, m.chat)
          if (!sameAccount() || appState.chatStreamActive) break
          if (local && chatVersion(local) === m.digest) {
            deleteConversationEvidence(root, m.chat)
            await deleteChat(root, m.chat)
            removeQueuedChat(root, m.chat)
          }
          if (m.acknowledged.length < 128) m.acknowledged.push(ledger.state.device)
        }
        ledger.save()
      }
      return ledger.filter(bundle)
    }
    let deltaRevision: string | undefined
    let previous: Awaited<ReturnType<typeof ericServicesPullSettings>>['bundle']
    if (direction === 'pull' || direction === 'bidirectional') {
      const remote = await ericServicesPullSettings(settings.ericServices.apiBase, token)
      if (!remote.ok) return { ok: false, error: remote.error, direction: 'pull' }
      previous = remote.bundle
      deltaRevision = remote.deltaRevision
      const filtered = await reconcile(previous)
      const remoteAt = remote.updatedAt || ''
      const localAt = settings.ericServices.lastSyncedAt || ''
      const remoteNewer = Boolean(remoteAt) && remoteAt !== localAt
      const applied =
        remoteNewer || direction === 'pull'
          ? await applyProfileBundle(filtered)
          : { settings: null, skillsImported: 0, projectsImported: 0, chatsImported: 0 }
      const settingsPatch = applied.settings || remote.settings
      if (settingsPatch && Object.keys(settingsPatch).length > 0 && remoteNewer) {
        const localResolved = getResolvedSettings(appState.currentWorkspace)
        const changes = summarizeProfileChanges(localResolved, settingsPatch)
        if (applied.projectsImported || applied.chatsImported)
          changes.push(
            `${applied.projectsImported || 0} projects and ${applied.chatsImported || 0} chats restored`
          )
        if (applied.skillsImported > 0) {
          changes.push(
            `${applied.skillsImported} user skill${applied.skillsImported === 1 ? '' : 's'} imported`
          )
        }
        setSettings(
          'user',
          mergePulledUserSettings(settingsPatch, localResolved),
          appState.currentWorkspace
        )
        setSettings(
          'user',
          {
            ericServices: {
              lastSyncedAt: remote.updatedAt || new Date().toISOString()
            }
          },
          appState.currentWorkspace
        )
        void syncMcpRuntime(
          getResolvedSettings(appState.currentWorkspace),
          appState.currentWorkspace
        ).catch(() => undefined)
        if (direction === 'pull')
          return {
            ok: true,
            direction: 'pull',
            updatedAt: remote.updatedAt,
            changes,
            missingKeys: missingKeys(),
            status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
          }
      }
      if (!remoteNewer && direction === 'pull') {
        return {
          ok: true,
          direction: 'pull',
          updatedAt: remote.updatedAt,
          changes: remote.updatedAt
            ? ['Kept settings on this device. The EricServic.es copy is not newer.']
            : ['Nothing stored on EricServic.es yet.'],
          missingKeys: missingKeys(),
          status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
        }
      }
      if (direction === 'pull' && remoteNewer && applied.skillsImported > 0) {
        setSettings(
          'user',
          {
            ericServices: {
              lastSyncedAt: remote.updatedAt || new Date().toISOString()
            }
          },
          appState.currentWorkspace
        )
        return {
          ok: true,
          direction: 'pull',
          updatedAt: remote.updatedAt,
          changes: [
            `${applied.skillsImported} user skill${applied.skillsImported === 1 ? '' : 's'} imported`
          ],
          missingKeys: missingKeys(),
          status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
        }
      }
      if (direction === 'pull') {
        return {
          ok: true,
          direction: 'pull',
          updatedAt: null,
          status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
        }
      }
    }

    const resolved = getResolvedSettings(appState.currentWorkspace)
    const local = buildSyncableSettings(resolved)
    if (direction === 'push') {
      const remote = await ericServicesPullSettings(settings.ericServices.apiBase, token)
      if (!remote.ok) return { ok: false, error: remote.error || 'Cannot preserve remote projects' }
      previous = remote.bundle
      deltaRevision = remote.deltaRevision
      await reconcile(previous)
    }
    const deferred: string[] = []
    const localBundle = await buildProfileBundle(resolved, previous, deferred)
    const bundle = ledger?.filter(localBundle, previous ?? null) ?? localBundle
    const current = getResolvedSettings(appState.currentWorkspace).ericServices
    if (
      !sameAccount() ||
      !current.linked ||
      current.apiBase !== settings.ericServices.apiBase ||
      !current.tokenRef ||
      getSecret(current.tokenRef) !== token ||
      (direction === 'bidirectional' &&
        current.syncEnabled === false &&
        settings.ericServices.syncEnabled)
    )
      return { ok: false, error: 'Account or sync settings changed' }
    const delta =
      previous?.version === 2 && bundle.version === 2 && deltaRevision
        ? profileDelta(previous, bundle, deltaRevision)
        : undefined
    if (
      delta
        ? !delta.changes.length
        : previous &&
          isDeepStrictEqual(
            JSON.parse(JSON.stringify(previous)),
            JSON.parse(JSON.stringify(bundle))
          )
    )
      return { ok: true, direction, changes: ['Already up to date', ...deferred] }
    const sizes = delta ? projectTransferSizes(delta) : undefined
    const transfer = (bundle.projects ?? [])
      .filter((p) => sizes?.has(p.id))
      .map((p) => p.name + ' · ' + sizes!.get(p.id) + ' changed record bytes')
    const pushed = await ericServicesPushSettings(
      settings.ericServices.apiBase,
      token,
      local,
      resolved.ericServices.lastSyncedAt || null,
      bundle,
      delta
    )
    if (!pushed.ok) {
      // Conflict: remote newer — pull instead when bidirectional
      if (direction === 'bidirectional' && (pushed.bundle || pushed.settings)) {
        const applied = await applyProfileBundle(await reconcile(pushed.bundle))
        const settingsPatch = applied.settings || pushed.settings
        const localResolved = getResolvedSettings(appState.currentWorkspace)
        const changes = settingsPatch
          ? summarizeProfileChanges(localResolved, settingsPatch)
          : ['Pulled the newer EricServic.es profile']
        if (settingsPatch) {
          setSettings(
            'user',
            mergePulledUserSettings(settingsPatch, localResolved),
            appState.currentWorkspace
          )
        }
        setSettings(
          'user',
          {
            ericServices: {
              lastSyncedAt: pushed.updatedAt || new Date().toISOString()
            }
          },
          appState.currentWorkspace
        )
        void syncMcpRuntime(
          getResolvedSettings(appState.currentWorkspace),
          appState.currentWorkspace
        ).catch(() => undefined)
        return {
          ok: true,
          direction: 'pull',
          updatedAt: pushed.updatedAt,
          changes,
          missingKeys: missingKeys(),
          status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
        }
      }
      return { ok: false, error: pushed.error, direction: 'push' }
    }
    setSettings(
      'user',
      {
        ericServices: {
          lastSyncedAt: pushed.updatedAt || new Date().toISOString()
        }
      },
      appState.currentWorkspace
    )
    return {
      ok: true,
      direction: 'push',
      updatedAt: pushed.updatedAt,
      changes: ['Pushed this device’s settings to EricServic.es', ...transfer, ...deferred],
      missingKeys: missingKeys(),
      status: buildEricServicesStatus(getResolvedSettings(appState.currentWorkspace), true)
    }
  }

  ipcMain.handle('ericServices:sync', async (_e, direction?: 'pull' | 'push' | 'bidirectional') => {
    return syncEricServicesProfile(direction || 'bidirectional')
  })

  ipcMain.handle('ericServices:openAccount', async () => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const base = settings.ericServices.apiBase.replace(/\/+$/, '')
    const url = settings.ericServices.linked ? `${base}/account/eris.php` : `${base}/loginform.php`
    await shell.openExternal(url)
    return { ok: true, url }
  })

  ipcMain.handle('ericServices:openUpgrade', async () => {
    const settings = getResolvedSettings(appState.currentWorkspace)
    const base = settings.ericServices.apiBase.replace(/\/+$/, '')
    const url = settings.ericServices.linked
      ? `${base}/account/eris.php?upgrade=pro`
      : `${base}/loginform.php?next=${encodeURIComponent('/account/eris.php?upgrade=pro')}`
    await shell.openExternal(url)
    return { ok: true, url }
  })
}
