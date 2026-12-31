import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createRequire } from 'module'
import { execFileSync } from 'child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { CredentialStore, type CredentialVault } from '../electron/main/services/credential-store'
import { ForegroundTasks } from '../electron/main/services/foreground-tasks'
import {
  parseChatSubmission,
  submissionDigest,
  validateSubmissionPaths
} from '../electron/main/services/chat-submission'
const roots: string[] = []
const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'eris-runtime-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const vault: CredentialVault = {
  available: () => true,
  encrypt: (value) => Buffer.from(value).reverse(),
  decrypt: (value) => Buffer.from(value).reverse().toString()
}

describe('explicit credential policy', () => {
  it('preserves legacy values and only encrypts after user selection', () => {
    const root = fixture()
    writeFileSync(join(root, 'secrets.json'), JSON.stringify({ synthetic: 'test-value' }))
    let calls = 0
    const store = new CredentialStore(() => root, {
      ...vault,
      available: () => {
        calls++
        return true
      }
    })
    expect(store.get('synthetic')).toBe('test-value')
    expect(calls).toBe(0)
    store.set('second', 'second-value')
    expect(calls).toBe(0)
    expect(existsSync(join(root, 'secrets.json'))).toBe(false)
    store.select('vault')
    expect(store.get('second')).toBe('second-value')
    expect(readFileSync(join(root, 'credentials.json'), 'utf8')).not.toContain('second-value')
    store.set('synthetic', '')
    expect(store.get('synthetic')).toBeNull()
    store.select('local')
    expect(store.get('second')).toBe('second-value')
  })
  it('fails without replacing unreadable legacy data or an unavailable vault', () => {
    const root = fixture()
    writeFileSync(join(root, 'secrets.bin'), 'unreadable-legacy')
    const store = new CredentialStore(() => root, { ...vault, available: () => false })
    expect(() => store.set('key', 'value')).toThrow('preserved')
    expect(readFileSync(join(root, 'secrets.bin'), 'utf8')).toBe('unreadable-legacy')
    rmSync(join(root, 'secrets.bin'))
    store.set('key', 'value')
    const original = readFileSync(join(root, 'credentials.json'), 'utf8')
    expect(() => store.select('vault')).toThrow('unavailable')
    expect(readFileSync(join(root, 'credentials.json'), 'utf8')).toBe(original)
  })
  it('decrypts legacy ciphertext only on explicit vault selection', () => {
    const root = fixture()
    writeFileSync(join(root, 'secrets.bin'), vault.encrypt(JSON.stringify({ test: 'synthetic' })))
    const store = new CredentialStore(() => root, vault)
    expect(() => store.get('test')).toThrow('preserved')
    store.select('vault')
    expect(store.get('test')).toBe('synthetic')
  })
})

describe('migration keeps every legacy store', () => {
  it('does not discard a second encrypted legacy file when plaintext credentials are readable', () => {
    const root = fixture()
    writeFileSync(join(root, 'secrets.json'), JSON.stringify({ plain: 'synthetic-plain' }))
    writeFileSync(
      join(root, 'secrets.bin'),
      vault.encrypt(JSON.stringify({ encrypted: 'synthetic-encrypted' }))
    )
    const store = new CredentialStore(() => root, vault)
    expect(store.get('plain')).toBe('synthetic-plain')
    expect(() => store.set('new', 'value')).toThrow('preserved')
    expect(existsSync(join(root, 'secrets.bin'))).toBe(true)
    store.select('vault')
    expect(store.get('plain')).toBe('synthetic-plain')
    expect(store.get('encrypted')).toBe('synthetic-encrypted')
    expect(existsSync(join(root, 'secrets.bin'))).toBe(false)
  })
})

describe('submission and queue boundaries', () => {
  const request = {
    requestId: 'one',
    model: 'test',
    messages: [{ role: 'user', content: 'hello' }]
  }
  it('rejects unknown fields, nonfinite timing, excessive payloads and stale workspaces', () => {
    expect(() => parseChatSubmission({ ...request, unknown: true })).toThrow()
    expect(() => parseChatSubmission({ ...request, planningDurationMs: Infinity })).toThrow()
    expect(() => parseChatSubmission({ ...request, turnPlan: 'x'.repeat(2_000_000) })).toThrow(
      '2 MB'
    )
    expect(() =>
      validateSubmissionPaths(
        parseChatSubmission({ ...request, workspacePath: '/previous' }),
        '/current'
      )
    ).toThrow('changed')
  })
  it('canonicalizes admission digest without letting legacy plans alter authority', () => {
    const first = parseChatSubmission(request)
    const second = parseChatSubmission({
      messages: request.messages,
      model: 'test',
      requestId: 'one',
      turnPlan: { edit: true }
    })
    expect(submissionDigest(first, null)).toBe(submissionDigest(second, null))
    expect(submissionDigest(first, null)).not.toBe(
      submissionDigest(parseChatSubmission({ ...request, model: 'other' }), null)
    )
  })
  it('queues without aborting the active task and enforces stop ownership', async () => {
    const queue = new ForegroundTasks(),
      owner = {},
      other = {}
    let release!: () => void
    let signal!: AbortSignal
    let secondRan = false
    const active = queue.run('first', owner, async (controller) => {
      signal = controller.signal
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return 'done'
    })
    await Promise.resolve()
    const pending = queue.run('second', other, async () => {
      secondRan = true
    })
    expect(queue.stop('second', owner)).toBe(false)
    expect(queue.stop('second', other)).toBe(true)
    expect(signal.aborted).toBe(false)
    const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    release()
    await expect(active).resolves.toBe('done')
    await rejection
    expect(secondRan).toBe(false)
    expect(queue.size).toBe(0)
  })
})

describe('application shutdown admission', () => {
  it('aborts owned controllers and prevents queued or newly submitted work from starting', async () => {
    const queue = new ForegroundTasks(),
      owner = {}
    let release!: () => void
    let signal!: AbortSignal
    let ran = false
    const active = queue.run('active', owner, async (controller) => {
      signal = controller.signal
      await new Promise<void>((resolve) => {
        release = resolve
      })
    })
    await Promise.resolve()
    const queued = queue.run('queued', owner, async () => {
      ran = true
    })
    const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    queue.close()
    expect(signal.aborted).toBe(true)
    await expect(queue.run('new', owner, async () => undefined)).rejects.toThrow('closing')
    release()
    await active
    await rejected
    expect(ran).toBe(false)
  })
})

describe('immutable release source', () => {
  const { resolveSource } = createRequire(import.meta.url)('../scripts/release-source.cjs') as {
    resolveSource: (tag: string, git: (...args: string[]) => string) => Record<string, string>
  }
  const sha = 'a'.repeat(40)
  const git = (...args: string[]) =>
    args[0] === 'rev-parse'
      ? sha
      : args[0] === 'merge-base'
        ? ''
        : args[1]!.endsWith(':package.json')
          ? JSON.stringify({ version: '1.2.3' })
          : JSON.stringify({ version: '1.2.3', packages: { '': { version: '1.2.3' } } })
  it.each(['0.7.18', '0.7.19'])('passes the approved signing modes to both CI builders for %s', (version) => {
    const source = resolveSource(version, (...args) => git(...args).replaceAll('1.2.3', version))
    expect(source).toMatchObject({ tag: 'v' + version, win_signing: 'unsigned', mac_signing: 'ad-hoc' })
  })
  it('pins all jobs to the tag SHA and validates committed versions', () => {
    expect(resolveSource('1.2.3', git)).toMatchObject({
      tag: 'v1.2.3',
      build_ref: sha,
      source_sha: sha,
      tag_sha: sha,
      win_signing: 'signed',
      mac_signing: 'signed'
    })
    expect(() => resolveSource('1.2.4', git)).toThrow('versions must match')
    expect(() => resolveSource('main;echo unsafe', git)).toThrow('Invalid release tag')
    expect(() =>
      resolveSource('1.2.3', (...args) => {
        if (args[0] === 'merge-base') throw new Error('not integrated')
        return git(...args)
      })
    ).toThrow('not integrated')
  })
})

describe('release asset contract', () => {
  const { verifyReleaseAssets } = createRequire(import.meta.url)(
    '../scripts/release-source.cjs'
  ) as {
    verifyReleaseAssets: (
      names: string[],
      platform: string,
      version: string,
      readFeed?: (name: string) => string
    ) => void
  }
  const feed = (version: string) => () => `version: ${version}\nfiles: []\n`
  const mac = [
    'Eris-1.2.3-mac-arm64.dmg',
    'Eris-1.2.3-mac-arm64.dmg.blockmap',
    'Eris-1.2.3-mac-arm64.zip',
    'Eris-Dev-1.2.3-mac-arm64.zip',
    'latest-mac.yml',
    'context-qualification-mac.json',
    'release-provenance-mac.json'
  ]
  const win = [
    'Eris-1.2.3-win-x64-setup.exe',
    'Eris-1.2.3-win-x64-setup.exe.blockmap',
    'Eris-Dev-1.2.3-win-x64-setup.exe',
    'latest.yml',
    'context-qualification-win.json'
  ]

  it('rejects empty, non-file and foreign provenance entries before signing', () => {
    const { releaseFiles } = createRequire(import.meta.url)('../scripts/release-source.cjs')
    const dir = mkdtempSync(join(tmpdir(), 'eris-release-'))
    try {
      for (const name of win) writeFileSync(join(dir, name), name === 'latest.yml' ? feed('1.2.3')() : 'fixture')
      const check = () => releaseFiles(dir, 'win', '1.2.3')
      expect(check()).toEqual([...win].sort())
      expect(() => verifyReleaseAssets([...win, 'release-provenance-mac.json'], 'win', '1.2.3', feed('1.2.3'))).toThrow(/unexpected/)
      const installer = join(dir, win[0]!)
      writeFileSync(installer, '')
      expect(check).toThrow(/nonempty/)
      rmSync(installer)
      mkdirSync(installer)
      expect(check).toThrow(/release file/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('accepts the exact platform assets, with optional blockmaps', () => {
    expect(() => verifyReleaseAssets(mac, 'mac', '1.2.3', feed('1.2.3'))).not.toThrow()
    expect(() => verifyReleaseAssets(win, 'win', '1.2.3', feed('1.2.3'))).not.toThrow()
  })

  it('rejects a set that only has a nonzero count', () => {
    expect(() =>
      verifyReleaseAssets(['context-qualification-win.json'], 'win', '1.2.3', feed('1.2.3'))
    ).toThrow(
      /missing Eris-1\.2\.3-win-x64-setup\.exe, Eris-Dev-1\.2\.3-win-x64-setup\.exe, latest\.yml/
    )
  })

  it('requires the separate macOS dev archive for release', () => {
    expect(() => verifyReleaseAssets(mac.filter((name) => !name.startsWith('Eris-Dev-')), 'mac', '1.2.3', feed('1.2.3')))
      .toThrow('missing Eris-Dev-1.2.3-mac-arm64.zip')
  })

  it('rejects stale, foreign-platform and orphan blockmap assets', () => {
    expect(() =>
      verifyReleaseAssets(
        [...mac, 'Eris-1.2.2-mac-arm64.dmg', 'latest.yml', 'Eris-1.2.3-mac-x64.zip.blockmap'],
        'mac',
        '1.2.3',
        feed('1.2.3')
      )
    ).toThrow('unexpected Eris-1.2.2-mac-arm64.dmg, Eris-1.2.3-mac-x64.zip.blockmap, latest.yml')
  })

  it('rejects an updater feed for another version', () => {
    expect(() => verifyReleaseAssets(win, 'win', '1.2.3', feed('1.2.2'))).toThrow(
      'latest.yml declares version 1.2.2, expected 1.2.3'
    )
    expect(() => verifyReleaseAssets(win, 'win', '1.2.3', () => '')).toThrow(
      'declares version (none)'
    )
  })

  it('rejects an unknown platform or version', () => {
    expect(() => verifyReleaseAssets(win, 'linux', '1.2.3')).toThrow('Invalid release platform')
    expect(() => verifyReleaseAssets(win, 'win', '')).toThrow('Invalid release version')
  })
})

describe('production signing policy', () => {
  if (process.platform === 'darwin') it('reads the actual signed macOS entitlements as XML', () => {
    const { verifyMacApp } = createRequire(import.meta.url)('../scripts/verify-distributable.cjs')
    const binary = join(fixture(), 'probe')
    execFileSync('clang', ['-x', 'c', '-', '-o', binary], { input: 'int main(void) { return 0; }' })
    execFileSync('codesign', [
      '--force', '--sign', '-', '--options', 'runtime', '--entitlements',
      'resources/entitlements.mac.plist', binary
    ])
    expect(verifyMacApp(binary, 'ad-hoc')).toMatchObject({ status: 'ad-hoc', notarized: false })
    execFileSync('codesign', ['--force', '--sign', '-', '--options', 'runtime', binary])
    expect(() => verifyMacApp(binary, 'ad-hoc')).toThrow()
  }, 30000)
  it('scopes both signing exceptions to the approved release tags', () => {
    const { releaseSigning } = createRequire(import.meta.url)('../scripts/release-source.cjs')
    expect(releaseSigning('win', 'v0.7.18')).toBe('unsigned')
    expect(releaseSigning('mac', 'v0.7.18')).toBe('ad-hoc')
    for (const tag of ['', '0.7.18', 'v0.7.180', 'v0.7.18-rc', '0.7.19', 'v0.7.19-rc', 'v0.7.190', 'v0.7.20', 'v1.0.0']) {
      expect(releaseSigning('win', tag)).toBe('signed')
      expect(releaseSigning('mac', tag)).toBe('signed')
    }
  })
  it('requires an ad hoc signature, hardened runtime and release entitlements', () => {
    const { checkAdHocMac } = createRequire(import.meta.url)('../scripts/verify-distributable.cjs')
    const required = { 'com.apple.security.cs.allow-jit': true }
    const detail = 'Signature=adhoc\nCodeDirectory v=20500 flags=0x10002(adhoc,runtime)'
    const check = (info: string, rights: object = required) => checkAdHocMac(info, rights, required)
    expect(() => check(detail)).not.toThrow()
    expect(() => check(detail.replace('adhoc', 'invalid'))).toThrow()
    expect(() => check(detail.replace(',runtime', ''))).toThrow()
    expect(() => check(detail + '\nAuthority=Developer ID Application: Example')).toThrow()
    expect(() => check(detail, {})).toThrow()
    expect(() => check(detail, { ...required, 'com.apple.security.get-task-allow': true })).toThrow()
  })
  const { checkWindows, checkMac } = createRequire(import.meta.url)('../scripts/verify-distributable.cjs')
  it('requires a trusted timestamped signature from the pinned Windows signer', () => {
    const thumbprint = 'A'.repeat(40)
    const valid = { status: 'Valid', timestamp: true, thumbprint,
      notBefore: Date.now() - 1000, notAfter: Date.now() + 60000, codeSigning: true }
    for (const change of [{ notBefore: valid.notAfter }, { notAfter: valid.notBefore },
      { notAfter: undefined }, { codeSigning: false }, { timestamp: 'false' }])
      expect(() => checkWindows({ ...valid, ...change }, thumbprint)).toThrow()
    expect(() => checkWindows(valid, thumbprint)).not.toThrow()
    for (const change of [{ timestamp: false }, { status: 'NotSigned' }, { thumbprint: 'B'.repeat(40) }])
      expect(() => checkWindows({ ...valid, ...change }, thumbprint)).toThrow()
    expect(() => checkWindows(valid, '')).toThrow()
  })
  it('requires the configured Apple team, Developer ID, timestamp and hardened entitlements', () => {
    const team = 'AB12345678'
    const detail = [
      'Authority=Developer ID Application: Example',
      'TeamIdentifier=' + team,
      'Timestamp=Nov 1, 2026',
      'CodeDirectory flags=0x10000(runtime)'
    ]
    const required = { 'com.apple.security.cs.allow-jit': true }
    const check = (lines: string[], rights: object) =>
      checkMac(lines.join('\n'), team, rights, required)
    expect(() => check(detail, required)).not.toThrow()
    for (const line of detail) expect(() => check(detail.filter(l => l !== line), required)).toThrow()
    expect(() => check([...detail.slice(0, 2), 'Timestamp=none', detail[3]!], required)).toThrow()
    expect(() => check(detail, {})).toThrow()
    expect(() => check(detail, { ...required, 'com.apple.security.get-task-allow': true })).toThrow()
  })
})
