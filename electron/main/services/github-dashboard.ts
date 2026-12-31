import type { GithubRow } from '../../../src/shared/workbench'
import { apiBase, webBase, type GithubRepoRef } from './github'

type Row = Record<string, unknown>
const obj = (x: unknown): Row => (typeof x === 'object' && x !== null ? (x as Row) : {})
const label = (value: unknown) => (typeof value === 'string' ? value.slice(0, 300) : '')

export async function githubDashboard(
  ref: GithubRepoRef,
  token: string,
  branch: string,
  sha: string
) {
  const { host, owner, repo } = ref
  if (
    !/^[\w.-]+(?::\d+)?$/.test(host) ||
    ![owner, repo].every((v) => /^[\w.-]+$/.test(v) && v !== '.' && v !== '..')
  )
    throw Error('Invalid GitHub repository')
  const base = apiBase(host) + '/repos/' + owner + '/' + repo + '/'
  const web = webBase(host) + '/' + owner + '/' + repo + '/'
  const rows: GithubRow[] = []
  const failures: { job: string; row: GithubRow }[] = []
  const request = (url: URL) =>
    fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Eris-IDE'
      }
    })
  async function collect(
    category: string,
    path: string,
    convert: (r: Row) => GithubRow | undefined
  ) {
    const url = new URL(base + path)
    url.searchParams.set('per_page', '100')
    let found = 0
    try {
      for (let page = 1; page <= 10; page++) {
        const response = await request(url)
        if (response.status === 202) {
          rows.push({ category, state: 'pending', label: 'Still scanning' })
          return
        }
        const body: unknown = await response.json()
        if (!response.ok) {
          const state = /scanning is disabled/i.test(label(obj(body).message))
            ? 'disabled'
            : [401, 403].includes(response.status)
              ? 'access denied'
              : 'unavailable'
          rows.push({ category, label: 'HTTP ' + response.status, state })
          return
        }
        const items = Array.isArray(body) ? body : obj(body).check_runs
        if (!Array.isArray(items)) throw Error()
        for (const item of items) {
          const row = convert(obj(item))
          if (row) {
            rows.push(row)
            found++
          }
        }
        const link = response.headers.get('link') ?? ''
        if (!link.includes('rel="next"')) {
          if (!found) rows.push({ category, state: 'none', label: 'No results' })
          return
        }
        const cursor = new URL(link.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? '')
        const key = cursor.searchParams.has('after') ? 'after' : 'page'
        const next = cursor.searchParams.get(key)
        if (!next || url.searchParams.get(key) === next) throw Error()
        url.searchParams.set(key, next)
      }
      rows.push({ category, label: 'First 1,000 records only', state: 'partial' })
    } catch {
      rows.push({ category, state: 'unavailable', label: 'Could not finish reading GitHub' })
    }
  }
  await Promise.all([
    collect('Issues', 'issues?state=open', (r) =>
      r.pull_request
        ? undefined
        : {
            category: 'Issues',
            state: 'open',
            label: '#' + Number(r.number) + ' ' + label(r.title),
            url: web + 'issues/' + Number(r.number)
          }
    ),
    collect(
      'Pull requests',
      'pulls?state=open&head=' + encodeURIComponent(owner + ':' + branch),
      (r) => ({
        category: 'Pull requests',
        label: '#' + Number(r.number) + ' ' + label(r.title),
        state: obj(r.head).sha === sha ? 'current' : 'different commit',
        url: web + 'pull/' + Number(r.number)
      })
    ),
    collect('Checks', 'commits/' + sha + '/check-runs', (r) => {
      const row: GithubRow = {
        category: 'Checks',
        label: label(r.name),
        state: label(r.conclusion ?? r.status),
        url: web + 'runs/' + Number(r.id)
      }
      const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(label(r.details_url))?.[1]
      if (job && ['failure', 'timed_out'].includes(row.state) && failures.length < 10)
        failures.push({ job, row })
      return row
    }),
    ...['dependabot', 'code-scanning', 'secret-scanning'].map((kind) =>
      collect(kind, kind + '/alerts?state=open', (r) => {
        const dep = obj(r.dependency),
          loc = obj(obj(r.most_recent_instance).location)
        return {
          category: kind,
          state:
            label(obj(r.security_advisory).severity ?? obj(r.rule).security_severity_level) ||
            'open',
          label:
            '#' +
            Number(r.number) +
            ' ' +
            label(obj(dep.package).name ?? obj(r.rule).id ?? r.secret_type),
          path: label(dep.manifest_path ?? loc.path).replace(/^\//, ''),
          url: web + 'security/' + kind + '/' + Number(r.number)
        }
      })
    )
  ])
  // Use the numeric job ID only. Never forward credentials to a check's details URL.
  await Promise.all(
    failures.map(async ({ job, row }) => {
      try {
        const response = await request(new URL(base + 'actions/jobs/' + job))
        if (!response.ok) return
        const jobInfo = obj(await response.json())
        if (jobInfo.head_sha !== sha || !Array.isArray(jobInfo.steps)) return
        const failed = jobInfo.steps
          .map(obj)
          .filter((s) => s.conclusion === 'failure')
          .map((s) => label(s.name))
        if (failed.length) row.label += ' · ' + failed.join(', ').slice(0, 600)
      } catch {
        /* Check remains useful without Actions access. */
      }
    })
  )
  return { sha, rows }
}
