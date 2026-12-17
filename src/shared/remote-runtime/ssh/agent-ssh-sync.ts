import { z } from 'zod'
import { agentSshName } from './agent-ssh'
import { agentSshSftpPath } from './agent-ssh-sftp'

export const DEFAULT_SFTP_SYNC_IGNORES = [
  '.git',
  'node_modules',
  '.DS_Store',
  'Thumbs.db',
  '*.swp',
  '*.tmp',
  'dist',
  'out',
  '__pycache__'
]

export const agentSshSyncProfile = z.object({
  id: z.string().min(1),
  serverName: agentSshName,
  localRoot: z
    .string()
    .min(1)
    .max(2048)
    .refine((value) => !value.includes('\0'), 'Local paths cannot contain NUL bytes.'),
  remoteRoot: agentSshSftpPath,
  ignorePatterns: z.array(z.string()),
  autoUpload: z.boolean(),
  deleteRemoteOnLocalDelete: z.boolean()
})

export const agentSshSyncProfileInput = agentSshSyncProfile.partial({
  id: true,
  ignorePatterns: true,
  autoUpload: true,
  deleteRemoteOnLocalDelete: true
})

export const agentSshSyncEvent = z.object({
  timestamp: z.number(),
  direction: z.enum(['up', 'down']),
  relativePath: z.string(),
  status: z.enum(['ok', 'error']),
  detail: z.string().optional()
})

export const agentSshSyncProgress = z.object({
  direction: z.enum(['up', 'down']),
  phase: z.enum(['scanning', 'transferring']),
  totalFiles: z.number().int().nonnegative(),
  completedFiles: z.number().int().nonnegative(),
  totalBytes: z.number().nonnegative(),
  completedBytes: z.number().nonnegative(),
  currentFile: z.string().optional(),
  startedAt: z.number(),
  estimatedRemainingMs: z.number().nonnegative().optional()
})

export const agentSshSyncState = z.object({
  profile: agentSshSyncProfile,
  watching: z.boolean(),
  paused: z.boolean(),
  syncing: z.boolean(),
  progress: agentSshSyncProgress.optional(),
  lastError: z.string().optional(),
  recentEvents: z.array(agentSshSyncEvent)
})

export const agentSshSyncTransferResult = z.object({
  uploaded: z.number().int().nonnegative(),
  downloaded: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z.array(z.string())
})

export type AgentSshSyncProfileInput = z.infer<typeof agentSshSyncProfileInput>
export type AgentSshSyncProfile = z.infer<typeof agentSshSyncProfile>
export type AgentSshSyncEvent = z.infer<typeof agentSshSyncEvent>
export type AgentSshSyncProgress = z.infer<typeof agentSshSyncProgress>
export type AgentSshSyncState = z.infer<typeof agentSshSyncState>
export type AgentSshSyncTransferResult = z.infer<typeof agentSshSyncTransferResult>

export type AgentSshSyncApi = {
  list: () => Promise<AgentSshSyncState[]>
  save: (input: AgentSshSyncProfileInput) => Promise<AgentSshSyncState[]>
  remove: (id: string) => Promise<AgentSshSyncState[]>
  startWatch: (id: string) => Promise<AgentSshSyncState[]>
  stopWatch: (id: string) => Promise<AgentSshSyncState[]>
  setPaused: (id: string, paused: boolean) => Promise<AgentSshSyncState[]>
  push: (id: string) => Promise<AgentSshSyncTransferResult>
  pull: (id: string) => Promise<AgentSshSyncTransferResult>
  pickLocalFolder: () => Promise<string | null>
  onStateChanged: (cb: (states: AgentSshSyncState[]) => void) => () => void
}
