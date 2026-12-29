import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { normalize } from './hash-embeddings'

const dimensions = 384
const capacity = 8192
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** Content-addressed code cache. No filenames, source, requests or conversation records. */
export class CodeVectorIndex {
  private db: DatabaseSync
  constructor(file: string, space: string, private workspace: string) {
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
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  async embed(text: string, compute: (text: string) => Promise<number[]>): Promise<number[]> {
    const key = digest(this.workspace + '\0' + text)
    const blob = this.db.prepare('SELECT vector FROM chunks WHERE key = ?').get(key)?.vector
    if (blob instanceof Uint8Array && blob.length === dimensions && blob.some(x => x !== 0)) {
      this.db.prepare('UPDATE chunks SET accessed = ? WHERE key = ?').run(Date.now(), key)
      return normalize(Array.from(new Int8Array(blob.buffer, blob.byteOffset, dimensions)))
    }
    const vector = await compute(text)
    if (vector.length !== dimensions || !vector.every(Number.isFinite)) throw new Error('Bad vector')
    const scale = Math.max(...vector.map(Math.abs))
    if (!scale) throw new Error('Empty vector')
    const packed = Int8Array.from(vector, v => Math.round(v / scale * 127))
    this.db.prepare('INSERT OR REPLACE INTO chunks VALUES (?, ?, ?)').run(key, packed, Date.now())
    this.db.prepare('DELETE FROM chunks WHERE key IN (SELECT key FROM chunks ORDER BY accessed DESC LIMIT -1 OFFSET ?)').run(capacity)
    return normalize(Array.from(packed))
  }

  close() { this.db.close() }
}
