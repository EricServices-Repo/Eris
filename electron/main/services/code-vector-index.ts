import { createHash } from 'node:crypto'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { normalize } from './hash-embeddings'

const dimensions = 384
const capacity = 8192
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** Content-addressed code cache. No filenames, source, requests or conversation records. */
export class CodeVectorIndex {
  private db: DatabaseSync
  private read: StatementSync
  private touch: StatementSync
  private write: StatementSync
  private prune: StatementSync
  constructor(
    file: string,
    space: string,
    private workspace: string
  ) {
    this.db = new DatabaseSync(file)
    try {
      this.db.exec(`
        PRAGMA trusted_schema=OFF;
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS space (id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS chunks (
          key TEXT PRIMARY KEY, vector BLOB NOT NULL, accessed INTEGER NOT NULL
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS recent ON chunks(accessed);
        BEGIN IMMEDIATE;
      `)
      if (this.db.prepare('SELECT id FROM space').get()?.id !== space) {
        this.db.exec('DELETE FROM chunks; DELETE FROM space')
        this.db.prepare('INSERT INTO space VALUES (?)').run(space)
      }
      this.db.exec('COMMIT')
      this.read = this.db.prepare('SELECT vector FROM chunks WHERE key = ?')
      this.touch = this.db.prepare('UPDATE chunks SET accessed = ? WHERE key = ?')
      this.write = this.db.prepare('INSERT OR REPLACE INTO chunks VALUES (?, ?, ?)')
      this.prune = this.db.prepare(
        'DELETE FROM chunks WHERE key IN (SELECT key FROM chunks ORDER BY accessed DESC LIMIT -1 OFFSET ?)'
      )
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  async embed(text: string, compute: (text: string) => Promise<number[]>): Promise<number[]> {
    return (await this.embedBatch([text], compute))[0]!
  }

  async embedBatch(documents: string[], compute: (text: string) => Promise<number[]>) {
    if (documents.length > 96) throw Error('Embedding batch exceeds 96 documents')
    const touched = new Set<string>()
    const writes = new Map<string, Int8Array>()
    const result: number[][] = []
    // Finish all asynchronous inference before taking the SQLite write lock.
    for (const text of documents) {
      const key = digest(this.workspace + '\0' + text)
      const blob = writes.get(key) ?? this.read.get(key)?.vector
      if (
        (blob instanceof Uint8Array || blob instanceof Int8Array) &&
        blob.length === dimensions &&
        blob.some((x) => x !== 0)
      ) {
        if (!writes.has(key)) touched.add(key)
        result.push(normalize(Array.from(new Int8Array(blob.buffer, blob.byteOffset, dimensions))))
        continue
      }
      const vector = await compute(text)
      if (vector.length !== dimensions || !vector.every(Number.isFinite)) throw Error('Bad vector')
      const scale = Math.max(...vector.map(Math.abs))
      if (!scale) throw Error('Empty vector')
      const packed = Int8Array.from(vector, (v) => Math.round((v / scale) * 127))
      writes.set(key, packed)
      result.push(normalize(Array.from(packed)))
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      for (const key of touched) this.touch.run(now, key)
      for (const [key, value] of writes) this.write.run(key, value, now)
      if (writes.size) this.prune.run(capacity)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() {
    this.db.close()
  }
}
