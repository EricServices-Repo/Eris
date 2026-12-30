import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, link, mkdir, unlink } from 'node:fs/promises'
import { lstatSync } from 'node:fs'
import { join, dirname } from 'node:path'

export const legacyModelNames = [
  'Qwen2.5-Coder-1.5B-Instruct-Q4_K_M.gguf',
  'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf'
] as const

export function legacyModelFilename(ref: string) {
  if (ref === 'builtin:composer-lite') return legacyModelNames[0]
  if (ref === 'builtin:composer') return legacyModelNames[1]
  return null
}

function inspect(dir: string, name: string) {
  if (!legacyModelNames.some((allowed) => allowed === name)) return
  for (const folder of [dirname(dir), dir]) {
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return
  }
  const file = lstatSync(join(dir, name), { throwIfNoEntry: false })
  return file?.isFile() ? file : undefined
}

export function legacyFiles(dir: string) {
  return legacyModelNames.flatMap((name) => {
    const file = inspect(dir, name)
    return file ? [{ name, bytes: file.size }] : []
  })
}

export async function trashLegacyFile(
  dir: string,
  name: string,
  confirm: () => Promise<boolean>,
  trash: (file: string) => Promise<void>
) {
  const before = inspect(dir, name)
  if (!before || !(await confirm())) return
  const after = inspect(dir, name)
  if (!after || before.dev !== after.dev || before.ino !== after.ino ||
      before.size !== after.size || before.mtimeMs !== after.mtimeMs)
    throw new Error('Retired download changed during confirmation')
  await trash(join(dir, name))
}

const digests = [
  'f530705d447660a4336c329981af164b471b60b974b1d808d57e8ec9fe23b239',
  '1664fccab734674a50763490a8c6931b70e3f2f8ec10031b54806d30e5f956b6'
]

/** Verify the copy before making it discoverable. The original and any existing local model stay intact. */
export async function importLegacyFile(dir: string, local: string, name: string) {
  const original = inspect(dir, name)
  if (!original) throw new Error('Retired download unavailable')
  await mkdir(local, { recursive: true })
  if (!lstatSync(local).isDirectory() || dirname(local) !== dirname(dir))
    throw new Error('Unexpected local model directory')
  const target = join(local, name)
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error('Local model already exists')
  const staging = join(local, randomUUID() + '.import')
  await copyFile(join(dir, name), staging, constants.COPYFILE_EXCL)
  try {
    const hash = createHash('sha256')
    for await (const data of createReadStream(staging)) hash.update(data)
    const index = legacyModelNames.findIndex((allowed) => allowed === name)
    if (hash.digest('hex') !== digests[index]) throw new Error('Retired download failed integrity check')
    await link(staging, target)
  } finally {
    await unlink(staging)
  }
}
