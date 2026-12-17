import { z } from 'zod'
import { agentSshName } from './agent-ssh'
import { agentSshSftpPath } from './agent-ssh-sftp'

export const DEFAULT_SFTP_POLL_INTERVAL_MS = 5000
export const DEFAULT_SFTP_CONCURRENCY = 12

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

export const agentSshSyncDirection = z.enum(['up', 'down'])
export const agentSshSyncMode = z.enum(['manual', 'upload-only', 'pull-only', 'bidirectional'])
export type AgentSshSyncMode = z.infer<typeof agentSshSyncMode>

export const agentSshSyncConflictPolicy = z.enum([
  'ask',
  'prefer-local',
  'prefer-remote',
  'keep-both'
])
export type AgentSshSyncConflictPolicy = z.infer<typeof agentSshSyncConflictPolicy>

export function syncModeFromFlags(autoUpload: boolean, autoPull: boolean): AgentSshSyncMode {
  return autoUpload
    ? autoPull
      ? 'bidirectional'
      : 'upload-only'
    : autoPull
      ? 'pull-only'
      : 'manual'
}

export function syncModeFlags(syncMode: AgentSshSyncMode) {
  return {
    syncMode,
    autoUpload: syncMode === 'upload-only' || syncMode === 'bidirectional',
    autoPull: syncMode === 'pull-only' || syncMode === 'bidirectional'
  }
}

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
  includePatterns: z.array(z.string()),
  syncMode: agentSshSyncMode,
  autoUpload: z.boolean(),
  autoPull: z.boolean(),
  deleteRemoteOnLocalDelete: z.boolean(),
  deleteLocalOnRemoteDelete: z.boolean(),
  pollIntervalMs: z.number().int().min(1000).max(300_000),
  conflictPolicy: agentSshSyncConflictPolicy,
  preserveTimestamps: z.boolean(),
  concurrency: z.number().int().min(1).max(32)
})

export const agentSshSyncProfileInput = agentSshSyncProfile.partial({
  id: true,
  ignorePatterns: true,
  includePatterns: true,
  syncMode: true,
  autoUpload: true,
  autoPull: true,
  deleteRemoteOnLocalDelete: true,
  deleteLocalOnRemoteDelete: true,
  pollIntervalMs: true,
  conflictPolicy: true,
  preserveTimestamps: true,
  concurrency: true
})

export const agentSshSyncEvent = z.object({
  timestamp: z.number(),
  direction: agentSshSyncDirection,
  relativePath: z.string(),
  status: z.enum(['ok', 'error']),
  detail: z.string().optional()
})

export const agentSshSyncProgress = z.object({
  direction: agentSshSyncDirection,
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
  checking: z.boolean().optional(),
  lastCheckedAt: z.number().optional(),
  lastSyncedAt: z.number().optional(),
  progress: agentSshSyncProgress.optional(),
  lastError: z.string().optional(),
  conflicts: z.array(z.string()).optional(),
  recentEvents: z.array(agentSshSyncEvent)
})

export const agentSshSyncTransferResult = z.object({
  uploaded: z.number().int().nonnegative(),
  downloaded: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  errors: z.array(z.string())
})

export const agentSshSyncPreviewItem = z.object({
  relativePath: z.string(),
  reason: z.enum(['new', 'newer', 'conflict']),
  sourceSize: z.number().nonnegative(),
  targetSize: z.number().nonnegative().optional(),
  sourceMtimeMs: z.number(),
  targetMtimeMs: z.number().optional()
})

export const agentSshSyncPreview = z.object({
  direction: agentSshSyncDirection,
  toTransfer: z.number().int().nonnegative(),
  newCount: z.number().int().nonnegative(),
  updateCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  conflicts: z.array(agentSshSyncPreviewItem).max(200),
  totalBytes: z.number().nonnegative()
})

export const agentSshSyncRunOptions = z.object({
  conflictStrategy: z.enum(['skip', 'overwrite']).optional()
})

export const agentSshSyncConflictResolution = z.enum(['local', 'remote', 'keep-both'])

export const agentSshSyncConflictDiff = z.object({
  relativePath: z.string(),
  localContent: z.string(),
  remoteContent: z.string(),
  localSize: z.number().nonnegative(),
  remoteSize: z.number().nonnegative(),
  localMtimeMs: z.number(),
  remoteMtimeMs: z.number(),
  binary: z.boolean(),
  truncated: z.boolean()
})

export type AgentSshSyncDirection = z.infer<typeof agentSshSyncDirection>
export type AgentSshSyncProfileInput = z.infer<typeof agentSshSyncProfileInput>
export type AgentSshSyncProfile = z.infer<typeof agentSshSyncProfile>
export type AgentSshSyncEvent = z.infer<typeof agentSshSyncEvent>
export type AgentSshSyncProgress = z.infer<typeof agentSshSyncProgress>
export type AgentSshSyncState = z.infer<typeof agentSshSyncState>
export type AgentSshSyncTransferResult = z.infer<typeof agentSshSyncTransferResult>
export type AgentSshSyncPreviewItem = z.infer<typeof agentSshSyncPreviewItem>
export type AgentSshSyncPreview = z.infer<typeof agentSshSyncPreview>
export type AgentSshSyncRunOptions = z.infer<typeof agentSshSyncRunOptions>
export type AgentSshSyncConflictResolution = z.infer<typeof agentSshSyncConflictResolution>
export type AgentSshSyncConflictDiff = z.infer<typeof agentSshSyncConflictDiff>

export type AgentSshSyncApi = {
  list: () => Promise<AgentSshSyncState[]>
  save: (input: AgentSshSyncProfileInput) => Promise<AgentSshSyncState[]>
  remove: (id: string) => Promise<AgentSshSyncState[]>
  startWatch: (id: string) => Promise<AgentSshSyncState[]>
  stopWatch: (id: string) => Promise<AgentSshSyncState[]>
  setPaused: (id: string, paused: boolean) => Promise<AgentSshSyncState[]>
  setSyncMode: (id: string, mode: AgentSshSyncMode) => Promise<AgentSshSyncState[]>
  setAutoPull: (id: string, autoPull: boolean) => Promise<AgentSshSyncState[]>
  preview: (id: string, direction: AgentSshSyncDirection) => Promise<AgentSshSyncPreview>
  push: (id: string, options?: AgentSshSyncRunOptions) => Promise<AgentSshSyncTransferResult>
  pull: (id: string, options?: AgentSshSyncRunOptions) => Promise<AgentSshSyncTransferResult>
  syncNow: (id: string) => Promise<AgentSshSyncState[]>
  readConflictDiff: (id: string, relativePath: string) => Promise<AgentSshSyncConflictDiff>
  resolveConflict: (
    id: string,
    relativePath: string,
    resolution: AgentSshSyncConflictResolution
  ) => Promise<AgentSshSyncState[]>
  cancel: (id: string) => Promise<void>
  pickLocalFolder: () => Promise<string | null>
  openLocalFolder: (localRoot: string) => Promise<void>
  onStateChanged: (cb: (states: AgentSshSyncState[]) => void) => () => void
}
