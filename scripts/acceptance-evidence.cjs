// Join platform QA reports to a specific installer and release manifest.
const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { basename, dirname, join } = require('node:path')
const required = ['standardUserInstall', 'upgrade', 'signerRotation', 'staleFeed', 'rollback']
function validate(manifest, report, load) {
  if (
    !['mac', 'win'].includes(report.platform) ||
    !manifest ||
    manifest.signing !== 'signed' ||
    manifest.sourceSha !== manifest.tagSha ||
    report.sourceSha !== manifest.sourceSha ||
    !/^[a-f0-9]{40}$/.test(report.sourceSha) ||
    manifest.platform !== report.platform ||
    manifest.tag !== report.tag
  )
    throw Error('Platform, tag, signing or source mismatch')
  const artifact = manifest.assets.find((item) => item.name === report.installer)
  if (
    !artifact ||
    artifact.sha256 !== report.sha256 ||
    !/^[a-f0-9]{64}$/.test(report.sha256) ||
    !(report.platform === 'mac' ? /\.dmg$/ : /\.exe$/).test(report.installer)
  )
    throw Error('Installer mismatch')
  if (
    artifact.signatureVerification?.passed !== true ||
    !/^[a-f0-9]{64}$/.test(artifact.signatureVerification.identitySha256)
  )
    throw Error('Missing installer signature verification')
  const names = new Set()
  for (const name of required) {
    const check = report.checks?.[name]
    if (
      check?.passed !== true ||
      !/^[A-Za-z0-9_-]+\.(txt|log|json)$/.test(check.log) ||
      basename(check.log) !== check.log
    )
      throw Error('Missing acceptance evidence for ' + name)
    if (names.has(check.log)) throw Error('Expected independent logs for ' + name)
    names.add(check.log)
    const bytes = load(check.log)
    if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== check.sha256)
      throw Error('Invalid log for ' + name)
  }
  return { manifest, report }
}
module.exports = { validate, required }
if (require.main === module) {
  const [manifest, report] = process.argv.slice(2)
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  console.log(
    JSON.stringify(
      validate(read(manifest), read(report), (name) => readFileSync(join(dirname(report), name))),
      null,
      2
    )
  )
}
