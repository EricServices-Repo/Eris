// Read local lockfiles and an optional private GitHub Dependabot export. No network.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

function inventory(root, alerts = [], ownership = {}) {
  const semver = require('semver')
  const packages = []
  for (const file of ['package-lock.json', 'cloud-agent/package-lock.json', 'website/package-lock.json']) {
    const raw = fs.readFileSync(path.join(root, file), 'utf8')
    const lock = JSON.parse(raw)
    const digest = createHash('sha256').update(raw.replace(/\r\n/g, '\n')).digest('hex')
    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!location.startsWith('node_modules/') || !entry.version || entry.link) continue
      const name = entry.name || location.split('node_modules/').pop()
      const scope =
        file === 'website/package-lock.json'
          ? 'website'
          : file === 'cloud-agent/package-lock.json'
            ? 'retired-worker'
            : name === 'electron'
              ? 'desktop-runtime'
              : entry.dev
                ? 'tooling'
                : 'desktop-candidate'
      packages.push({
        file,
        digest,
        location,
        name,
        version: entry.version,
        scope,
        optional: Boolean(entry.optional)
      })
    }
  }
  const rows = new Map()
  const unresolved = []
  for (const issue of alerts) {
    if (issue.state !== 'open') continue
    const advisory = issue.security_advisory?.ghsa_id
    const name = issue.dependency?.package?.name
    const file = issue.dependency?.manifest_path?.replace(/^\//, '')
    const range = issue.security_vulnerability?.vulnerable_version_range?.replace(/,\s*/g, ' ')
    const matches = packages.filter(
      (p) =>
        p.name === name &&
        p.file === file &&
        range &&
        semver.satisfies(p.version, range, { includePrerelease: true })
    )
    if (!advisory || !matches.length) {
      unresolved.push(issue.number)
      continue
    }
    for (const item of matches) {
      const key = [advisory, file, item.location, item.version].join('|')
      const owner = ownership[key] || {}
      const row = rows.get(key) || {
        ...item,
        advisory,
        key,
        alerts: [],
        owner: owner.owner || null,
        remediation:
          owner.remediation ||
          issue.security_vulnerability?.first_patched_version?.identifier ||
          null,
        exceptionUntil: owner.exceptionUntil || null,
        exceptionValid: Boolean(
          owner.owner && owner.reason && Date.parse(owner.exceptionUntil) > Date.now()
        )
      }
      if (!row.alerts.includes(issue.number)) row.alerts.push(issue.number)
      rows.set(key, row)
    }
  }
  return { packages, review: [...rows.values()], unresolved }
}
module.exports = { inventory }
if (require.main === module) {
  const read = (file) => (file ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined)
  const [alerts, owners] = process.argv.slice(2)
  const report = inventory(process.cwd(), read(alerts), read(owners))
  console.log(JSON.stringify({ alertsSupplied: !!alerts, ...report }, null, 2))
}
