import { createHash } from 'node:crypto'
import type { ErisProfileBundle } from './ericservices'

type RecordValue = object
type Patch = { key: string; previous: string | null; value: RecordValue | null }
export type ProfileDelta = { version: 1; baseRevision: string; changes: Patch[] }

function fingerprint(value: RecordValue) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// Record identities include the project. Renaming or moving a folder does not rename its chats.
function records(bundle: ErisProfileBundle) {
  const rows = new Map<string, RecordValue>()
  const add = (key: string[], value: RecordValue) => {
    const id = JSON.stringify(key)
    if (rows.has(id)) throw Error('Duplicate profile record. Resolve before syncing.')
    rows.set(id, value)
  }
  add(['settings'], bundle.settings)
  add(['deletions'], bundle.deletedChats ?? [])
  for (const skill of bundle.userSkills) add(['skill', '', skill.id], skill)
  for (const chat of bundle.chats ?? []) add(['chat', '', chat.id], chat)
  for (const project of bundle.projects ?? []) {
    const { chats, skills, ...meta } = project
    add(['project', project.id], meta)
    for (const chat of chats) add(['chat', project.id, chat.id], chat)
    for (const skill of skills ?? []) add(['skill', project.id, skill.id], skill)
  }
  return rows
}

export function profileDelta(
  previous: ErisProfileBundle,
  next: ErisProfileBundle,
  baseRevision: string
): ProfileDelta {
  if (!baseRevision || previous.version !== 2 || next.version !== 2)
    throw Error('Missing profile revision')
  const before = records(previous),
    after = records(next)
  const changes: Patch[] = []
  for (const [key, value] of after) {
    const prior = before.get(key)
    if (prior === value) {
      before.delete(key)
      continue
    }
    const revision = prior ? fingerprint(prior) : null
    if (revision !== fingerprint(value)) changes.push({ key, previous: revision, value })
    before.delete(key)
  }
  for (const [key, value] of before)
    changes.push({ key, previous: fingerprint(value), value: null })
  return { version: 1, baseRevision, changes }
}

export function deltaPayload(patch: ProfileDelta) {
  const encoded = JSON.stringify({ profileDelta: patch })
  return { encoded, idempotencyKey: createHash('sha256').update(encoded).digest('hex') }
}

// The service stages numbered parts against one base and commits only the complete transfer.
// Splitting bytes instead of strings keeps multibyte text intact at part boundaries.
export function* deltaParts(
  delta: ReturnType<typeof deltaPayload>,
  baseRevision: string,
  limit = 1024 * 1024
) {
  const bytes = Buffer.from(delta.encoded)
  if (bytes.length <= limit) {
    yield delta
    return
  }
  const total = Math.ceil(bytes.length / limit)
  for (let index = 0; index < total; index++) {
    const part = bytes.subarray(index * limit, (index + 1) * limit)
    const encoded = JSON.stringify({
      profileDeltaPart: {
        version: 1,
        baseRevision,
        transfer: delta.idempotencyKey,
        index,
        total,
        data: part.toString('base64')
      }
    })
    yield { encoded, idempotencyKey: createHash('sha256').update(encoded).digest('hex') }
  }
}

const sizesByRevision = new Map<string, number>()
export function projectTransferSizes(delta: ProfileDelta) {
  const sizes = new Map<string, number>()
  for (const patch of delta.changes) {
    const [kind, project] = JSON.parse(patch.key)
    if (!project || !['project', 'chat', 'skill'].includes(kind)) continue
    const encoded = JSON.stringify(patch)
    const revision = createHash('sha256').update(encoded).digest('hex')
    const bytes = sizesByRevision.get(revision) ?? Buffer.byteLength(encoded)
    if (sizesByRevision.size >= 10000) sizesByRevision.clear()
    sizesByRevision.set(revision, bytes)
    sizes.set(project, (sizes.get(project) ?? 0) + bytes)
  }
  return sizes
}
