const { execFileSync, spawnSync } = require('node:child_process')
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')

function checkWindows(signature, expected, now = Date.now()) {
  const { notBefore, notAfter } = signature
  if (!Number.isSafeInteger(notBefore) || !Number.isSafeInteger(notAfter) ||
      notBefore > now || notAfter <= now || signature.codeSigning !== true)
    throw new Error('Production requires a current Windows code-signing certificate')
  if (!/^[a-f0-9]{40}$/i.test(expected || '') ||
      signature.status !== 'Valid' || signature.timestamp !== true ||
      signature.thumbprint !== expected.toUpperCase())
    throw new Error('Expected a valid timestamped installer from the pinned Windows signer')
}

function checkMac(detail, team, entitlements, required) {
  if (!/^[A-Z0-9]{10}$/.test(team || '') ||
      !detail.split(/\r?\n/).includes('TeamIdentifier=' + team) ||
      !/^Authority=Developer ID Application:/m.test(detail) ||
      !/flags=.*\bruntime\b/.test(detail) || !/^Timestamp=(?!none|invalid|unknown)\S.+/im.test(detail))
    throw new Error('Missing Developer ID, team match, timestamp or hardened runtime')
  checkEntitlements(entitlements, required)
}

function checkAdHocMac(detail, entitlements, required) {
  if (!/^Signature=adhoc\r?$/m.test(detail) || /^Authority=/m.test(detail) ||
      !/flags=.*\bruntime\b/.test(detail))
    throw new Error('Expected an ad hoc signature with hardened runtime')
  checkEntitlements(entitlements, required)
}

function checkEntitlements(entitlements, required) {
  for (const [key, value] of Object.entries(required)) {
    if (entitlements[key] !== value) throw new Error('Incorrect entitlement ' + key)
  }
  if (entitlements['com.apple.security.get-task-allow']) throw new Error('Debug entitlement enabled')
}

function verifyUnsignedWindows(file) {
  if (process.platform !== 'win32' || !file.endsWith('.exe'))
    throw new Error('Expected a Windows installer on a Windows runner')
  const status = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; (Get-AuthenticodeSignature -LiteralPath $env:ERIS_SIGNING_FILE).Status.ToString()"
  ], { encoding: 'utf8', env: { ...process.env, ERIS_SIGNING_FILE: file } }).trim()
  if (status !== 'NotSigned') throw new Error('Expected an explicitly unsigned installer')
  return { verifier: 'Get-AuthenticodeSignature', status, checkedAt: new Date().toISOString() }
}

function verifyMacApp(app, signing) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', app])
  const result = spawnSync('codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error('Cannot read app signature')
  const detail = result.stdout + result.stderr
  const plist = (name, input) => JSON.parse(execFileSync('plutil',
    ['-convert', 'json', '-o', '-', name], { input, encoding: 'utf8' }))
  const signed = execFileSync('codesign', ['--display', '--entitlements', '-', '--xml', app])
  const entitlements = plist('-', signed)
  const required = plist('resources/entitlements.mac.plist')
  if (signing === 'ad-hoc') {
    checkAdHocMac(detail, entitlements, required)
    return { verifier: 'codesign --verify --deep --strict', status: signing,
      notarized: false, verifierSha: process.env.GITHUB_SHA, checkedAt: new Date().toISOString() }
  }
  checkMac(detail, process.env.APPLE_TEAM_ID, entitlements, required)
  execFileSync('xcrun', ['stapler', 'validate', app])
  execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose', app])
}

function verifyDistributable(file, signing = 'signed') {
  if (file.endsWith('.exe')) {
    const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:ERIS_SIGNING_FILE; " +
      '$c=$s.SignerCertificate; $eku=$c.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.37" }; ' +
      '@{notBefore=([DateTimeOffset]$c.NotBefore).ToUnixTimeMilliseconds(); notAfter=([DateTimeOffset]$c.NotAfter).ToUnixTimeMilliseconds(); ' +
      'codeSigning=($eku.EnhancedKeyUsages.Value -contains "1.3.6.1.5.5.7.3.3"); status=$s.Status.ToString(); timestamp=$null -ne $s.TimeStamperCertificate; thumbprint=$s.SignerCertificate.Thumbprint} | ConvertTo-Json -Compress'
    ], { encoding: 'utf8', env: { ...process.env, ERIS_SIGNING_FILE: file } })
    return checkWindows(JSON.parse(result), process.env.WINDOWS_SIGNER_THUMBPRINT)
  }
  if (!/\.(dmg|zip)$/.test(file)) throw new Error('Unsupported release artifact')
  const dmg = file.endsWith('.dmg')
  const dir = mkdtempSync(join(tmpdir(), 'eris-signature-'))
  const app = join(dir, basename(file).startsWith('Eris-Dev-') ? 'Eris-Dev.app' : 'Eris.app')
  let mounted = false
  try {
    if (dmg) {
      execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', dir, file])
      mounted = true
    } else execFileSync('ditto', ['-x', '-k', file, dir])
    return verifyMacApp(app, signing)
  } finally {
    if (mounted) execFileSync('hdiutil', ['detach', dir])
    if (dmg && require('node:fs').existsSync(dir)) rmdirSync(dir)
    else rmSync(dir, { recursive: true, force: true })
  }
}

module.exports = { checkWindows, checkMac, checkAdHocMac, verifyMacApp, verifyDistributable, verifyUnsignedWindows }
