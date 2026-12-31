import { registerTestExplorer } from './test-explorer'
import { registerStorageIpc } from './storage'
import { withPrivilegedRegistration } from './privileged'
import { registerImageIpc } from './images'
import { registerWorkspaceIpc } from './workspace'
import { registerAppIpc } from './app'
import { registerSettingsIpc } from './settings'
import { registerModelsIpc } from './models'
import { registerOllamaIpc } from './ollama'
import { registerChatsIpc } from './chats'
import { registerAgentsIpc } from './agents'
import { registerChatStreamIpc } from './chat-stream'
import { registerCheckpointReviewIpc } from './checkpoint-review'
import { registerCheckpointsIpc } from './checkpoints'
import { registerTerminalIpc } from './terminal'
import { registerLspIpc } from './lsp'
import { registerGitIpc } from './git'
import { registerGithubIpc } from './github'
import { registerEricServicesIpc } from './ericservices'
import { registerMcpIpc } from './mcp'
import { registerSearchIpc } from './search'
import { registerAiIpc } from './ai'
import { registerDebugIpc } from './debug'
import { registerContextIpc } from './context'
import { registerEvalsIpc } from './evals'
import { registerDebugRunsIpc } from './debug-runs'
import { registerBackgroundAgentsIpc } from './background-agents'
import { registerDevServersIpc } from './dev-servers'
import { registerCloudAgentsIpc } from './cloud-agents'
import { registerUpdatesIpc } from './updates'
import { registerBugReportIpc } from './bug-report'

export function registerIpc(): void {
  withPrivilegedRegistration(registerHandlers)
}

function registerHandlers(): void {
  registerImageIpc()
  registerWorkspaceIpc()
  registerAppIpc()
  registerStorageIpc()
  registerSettingsIpc()
  registerModelsIpc()
  registerOllamaIpc()
  registerChatsIpc()
  registerAgentsIpc()
  registerChatStreamIpc()
  registerCheckpointsIpc()
  registerCheckpointReviewIpc()
  registerTerminalIpc()
  registerLspIpc()
  registerGitIpc()
  registerGithubIpc()
  registerEricServicesIpc()
  registerMcpIpc()
  registerSearchIpc()
  registerTestExplorer()
  registerAiIpc()
  registerDebugIpc()
  registerContextIpc()
  registerEvalsIpc()
  registerDebugRunsIpc()
  registerBackgroundAgentsIpc()
  registerDevServersIpc()
  registerCloudAgentsIpc()
  registerUpdatesIpc()
  registerBugReportIpc()
}
