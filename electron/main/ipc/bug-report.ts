import { randomUUID } from 'crypto'
import { ipcMain } from 'electron'
import {
  buildBugReportPreview,
  listFeedbackHistory,
  submitBugReport,
  type BugReportInput
} from '../services/bug-report'

export function registerBugReportIpc(): void {
  let reviewed:
    | {
        id: string
        sender: number
        input: string
        preview: ReturnType<typeof buildBugReportPreview>
      }
    | undefined
  ipcMain.handle('bugReport:preview', (event, input: BugReportInput) => {
    const preview = buildBugReportPreview(input)
    reviewed = { id: randomUUID(), sender: event.sender.id, input: JSON.stringify(input), preview }
    return { ...preview, previewId: reviewed.id }
  })
  ipcMain.handle(
    'bugReport:submit',
    (event, { previewId, ...input }: BugReportInput & { previewId: string }) => {
      if (
        !reviewed ||
        event.sender.id !== reviewed.sender ||
        previewId !== reviewed.id ||
        reviewed.input !== JSON.stringify(input)
      )
        return { ok: false, error: 'Report changed. Review the updated preview before sending.' }
      const { preview } = reviewed
      reviewed = undefined
      return submitBugReport(input, preview)
    }
  )
  ipcMain.handle('bugReport:history', () => listFeedbackHistory())
}
