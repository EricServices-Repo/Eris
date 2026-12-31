import { test } from 'node:test'
import assert from 'node:assert/strict'
import { qualifyResults } from './qualification-evidence.mjs'
import { hasChangelogVersion } from './release-source.cjs'

test('a release requires the exact version in a level-two changelog heading', () => {
  const changelog = '# Changelog\r\n## 1.2.30 — today\r\n### 1.2.3\r\n## 1.2.3-rc.1\r\n'
  assert.equal(hasChangelogVersion(changelog, '1.2.30'), true)
  assert.equal(hasChangelogVersion(changelog, '1.2.3-rc.1'), true)
  assert.equal(hasChangelogVersion(changelog, '1.2.3'), false)
  assert.equal(hasChangelogVersion(changelog, '1.2.*'), false)
})

const report = status => ({ success: true, testResults: [{ name: '/repo/tests/a.test.ts', assertionResults: [{ status }] }] })
test('qualification requires every selected file and a nonempty passing assertion set', () => {
  assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], report('passed'), 0).pass, true)
  assert.equal(qualifyResults('/repo', ['tests/a.test.ts', 'tests/b.test.ts'], report('passed'), 0).pass, false)
  assert.equal(qualifyResults('/repo', [], null, 0).pass, false)
})
test('exit failure, failed assertions, skips and todos cannot certify a profile', () => {
  for (const status of ['failed', 'pending', 'todo', 'skipped'])
    assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], report(status), 0).pass, false)
  assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], report('passed'), 1).pass, false)
  assert.equal(qualifyResults('/repo', ['tests/other.test.ts'], report('passed'), 0).pass, false)
})
test('only explicitly named platform exclusions permit skips and remain visible in counts', () => {
  const results = report('passed')
  results.testResults[0].assertionResults.push({ status: 'pending', fullName: 'requires symlinks' })
  const exemption = { file: 'tests/a.test.ts', fullName: 'requires symlinks', reason: 'Platform needs elevated symlink privileges' }
  assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], results, 0).pass, false)
  const qualified = qualifyResults('/repo', ['tests/a.test.ts'], results, 0, [exemption])
  assert.equal(qualified.pass, true)
  assert.equal(qualified.counts.skipped, 1)
  assert.equal(qualified.counts.platformExcluded, 1)
  assert.deepEqual(qualified.exclusions, [exemption])
  for (const changed of [{ ...exemption, reason: '' }, { ...exemption, fullName: 'other' }, { ...exemption, file: 'tests/b.test.ts' }])
    assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], results, 0, [changed]).pass, false)
  results.testResults[0].assertionResults[1].status = 'todo'
  assert.equal(qualifyResults('/repo', ['tests/a.test.ts'], results, 0, [exemption]).pass, false)
})

import evidence from './acceptance-evidence.cjs'
import dependencies from './dependency-inventory.cjs'
import defaults from './operating-defaults.cjs'
import { createHash } from 'node:crypto'

test('operating guide matches the shipped profile defaults', () => defaults.check())
test('installer acceptance requires the signed source and all independent checks', () => {
  const digest = (value) => createHash('sha256').update(value).digest('hex')
  const sourceSha = 'a'.repeat(40)
  const fields = { sourceSha, platform: 'win', tag: 'v1.0.0' }
  const installer = 'Eris.exe'
  const sha256 = digest('installer')
  const manifest = {
    ...fields,
    tagSha: sourceSha,
    signing: 'signed',
    assets: [
      {
        name: installer,
        sha256,
        signatureVerification: { passed: true, identitySha256: digest('identity') }
      }
    ]
  }
  const report = {
    ...fields,
    installer,
    sha256,
    checks: Object.fromEntries(
      evidence.required.map((name) => {
        const log = name + '.log'
        return [name, { passed: true, log, sha256: digest(log) }]
      })
    )
  }
  const load = (name) => Buffer.from(name)
  assert.equal(evidence.validate(manifest, report, load).report, report)
  assert.throws(() => evidence.validate({ ...manifest, tagSha: 'f'.repeat(40) }, report, load))
  assert.throws(() => evidence.validate(manifest, { ...report, sha256: digest('other') }, load))
  assert.throws(() => evidence.validate(manifest, report, () => Buffer.from('tampered')))
  assert.throws(() =>
    evidence.validate(
      manifest,
      { ...report, checks: { ...report.checks, rollback: report.checks.upgrade } },
      load
    )
  )
  report.checks.staleFeed.passed = false
  assert.throws(() => evidence.validate(manifest, report, load))
})
test('offline alert inventory matches only affected versions of a specific lockfile', () => {
  const lock = dependencies.inventory(process.cwd())
  const target = lock.packages.find((p) => p.scope === 'desktop-runtime')
  assert.ok(target && lock.packages.some((p) => p.scope === 'retired-worker'))
  assert.ok(lock.packages.some((p) => p.scope === 'website' && p.name === 'html-minifier'))
  assert.ok(!lock.packages.some((p) => p.name === 'html-minifier-terser'))
  const alert = {
    number: 1,
    state: 'open',
    dependency: { package: { name: target.name }, manifest_path: '/' + target.file },
    security_advisory: { ghsa_id: 'test-advisory' },
    security_vulnerability: { vulnerable_version_range: '>= 0, <= ' + target.version }
  }
  const result = dependencies.inventory(process.cwd(), [
    alert,
    { ...alert, number: 2 },
    { ...alert, number: 3, security_vulnerability: { vulnerable_version_range: '<0.0.0' } },
    { ...alert, number: 4, state: 'fixed' }
  ])
  assert.deepEqual(result.review.find((row) => row.location === target.location).alerts, [1, 2])
  assert.deepEqual(result.unresolved, [3])
})
