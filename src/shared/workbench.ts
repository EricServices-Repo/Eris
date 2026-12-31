export type ChatQuery = {
  text: string
  role?: 'user' | 'assistant'
  since?: number
  thread?: string
  project?: string
}
export type ChatHit = {
  project: string
  name: string
  title: string
  thread: string
  message: string
  ordinal: number
  createdAt: number
  role: string
  excerpt: string
}
export type GithubRow = {
  category: string
  label: string
  state: string
  url?: string
  path?: string
}
export type TestGroup = { file: string; tests: { name: string; line: number }[] }
export type TestCase = {
  line?: number
  file: string
  name: string
  status: string
  detail?: string
}
export type SuiteReport = {
  check?: import('./task-contract').ProjectCheckEvidence
  revision: string
  cases: TestCase[]
  detail: string
  ok: boolean
  stale: boolean
}
