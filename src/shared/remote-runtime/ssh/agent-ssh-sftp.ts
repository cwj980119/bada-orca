import { z } from 'zod'

export const agentSshSftpPath = z
  .string()
  .regex(/^[^\p{Cc}]+$/u, 'Remote paths cannot contain control characters.')
  .trim()
  .min(1)
  .max(4096)

export const agentSshSftpRemoveKind = z.enum(['file', 'directory'])
export type AgentSshSftpRemoveKind = z.infer<typeof agentSshSftpRemoveKind>

export type AgentSshSftpEntryKind = 'file' | 'directory' | 'symlink' | 'other'

export type AgentSshSftpEntry = {
  name: string
  path: string
  kind: AgentSshSftpEntryKind
  size: number
  modifiedAt: number
}

export type AgentSshSftpListResult = {
  cwd: string
  entries: AgentSshSftpEntry[]
}

export type AgentSshSftpReadResult = {
  path: string
  content: string
  size: number
  truncated: boolean
  binary: boolean
}

export type AgentSshSftpUploadResult = {
  uploadedPath: string
}

export type AgentSshSftpDownloadResult = {
  savedPath: string
}

export type AgentSshSftpApi = {
  list: (name: string, remotePath?: string) => Promise<AgentSshSftpListResult>
  readFile: (name: string, remotePath: string) => Promise<AgentSshSftpReadResult>
  writeFile: (name: string, remotePath: string, content: string) => Promise<void>
  mkdir: (name: string, remotePath: string) => Promise<void>
  rename: (name: string, oldPath: string, newPath: string) => Promise<void>
  remove: (name: string, remotePath: string, kind: AgentSshSftpRemoveKind) => Promise<void>
  uploadFile: (name: string, remoteDir: string) => Promise<AgentSshSftpUploadResult | null>
  downloadFile: (name: string, remotePath: string) => Promise<AgentSshSftpDownloadResult | null>
}
