import { createHash, randomUUID } from 'crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import { join } from 'path'
import { z } from 'zod'
import type { AppSettings, ChatThread } from '../../../src/shared/settings-schema'
import type { ErisProfileBundle } from './ericservices'
import { userDataRoot } from './paths'

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const marker = z.object({
  version: z.literal(1),
  project: id.nullable(),
  chat: id,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  deletedAt: z.number().int().positive(),
  acknowledged: z.array(z.string().uuid()).max(128)
})
export type DeletedVersion = z.infer<typeof marker>
const records = z.object({
  device: z.string().uuid(),
  here: z.array(marker),
  everywhere: z.array(marker)
})
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
export const chatVersion = (chat: ChatThread) =>
  hash([
    chat.id,
    chat.title,
    chat.model,
    chat.messages.map((m) => [
      m.id,
      m.role,
      m.content,
      m.thinking,
      m.createdAt,
      m.agentId,
      m.agentName,
      m.model
    ])
  ])
const key = (m: DeletedVersion) => JSON.stringify([m.project, m.chat, m.digest])
export function deletionLedger(account: AppSettings['ericServices']) {
  if (!account.linked || !account.username) throw new Error('A linked profile is required')
  const path = join(
    userDataRoot(),
    'deletions-' + hash([account.apiBase, account.username]) + '.json'
  )
  const state = existsSync(path)
    ? records.parse(JSON.parse(readFileSync(path, 'utf8')))
    : records.parse({ device: randomUUID(), here: [], everywhere: [] })
  function save() {
    mkdirSync(userDataRoot(), { recursive: true })
    const temp = path + '.tmp'
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flush: true })
    renameSync(temp, path)
  }
  function merge(incoming: unknown) {
    const versions = new Map(state.everywhere.map((m) => [key(m), m]))
    for (const m of z
      .array(marker)
      .max(10000)
      .parse(incoming ?? [])) {
      const old = versions.get(key(m))
      versions.set(key(m), {
        ...m,
        acknowledged: [...new Set([...(old?.acknowledged ?? []), ...m.acknowledged])].slice(0, 128)
      })
    }
    state.everywhere = [...versions.values()]
    save()
  }
  function record(project: string | null, chat: ChatThread, all: boolean) {
    if (
      (chat.messageOffset ?? 0) !== 0 ||
      (chat.messageCount ?? chat.messages.length) !== chat.messages.length
    )
      throw new Error('Cannot record a partial chat deletion')
    const m = marker.parse({
      version: 1,
      project,
      chat: chat.id,
      digest: chatVersion(chat),
      deletedAt: Date.now(),
      acknowledged: [state.device]
    })
    if (all) merge([m])
    else {
      state.here.push(m)
      save()
    }
  }
  function filter(bundle: ErisProfileBundle, previous?: ErisProfileBundle | null) {
    const outgoing = previous !== undefined
    function chats(project: string | null, local: ChatThread[], remote: ChatThread[] = []) {
      const matches = (m: DeletedVersion, c: ChatThread) =>
        m.project === project && m.chat === c.id && m.digest === chatVersion(c)
      const keep = local.filter(
        (c) =>
          !state.everywhere.some((m) => matches(m, c)) &&
          (outgoing || !state.here.some((m) => matches(m, c)))
      )
      if (outgoing)
        for (const c of remote)
          if (
            !keep.some((t) => t.id === c.id) &&
            state.here.some((m) => matches(m, c)) &&
            !state.everywhere.some((m) => matches(m, c))
          )
            keep.push(c)
      return keep
    }
    return {
      ...bundle,
      deletedChats: state.everywhere,
      chats: chats(null, bundle.chats || [], previous?.chats),
      projects: bundle.projects?.map((p) => ({
        ...p,
        chats: chats(p.id, p.chats, previous?.projects?.find((q) => q.id === p.id)?.chats)
      }))
    }
  }
  return { state, save, record, merge, filter }
}
