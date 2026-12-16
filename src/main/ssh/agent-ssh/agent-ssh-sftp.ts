import { basename, posix } from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import {
  agentSshSftpPath,
  agentSshSftpRemoveKind,
  type AgentSshSftpDownloadResult,
  type AgentSshSftpEntry,
  type AgentSshSftpEntryKind,
  type AgentSshSftpListResult,
  type AgentSshSftpReadResult,
  type AgentSshSftpRemoveKind,
  type AgentSshSftpUploadResult
} from '../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'

export const MAX_SFTP_PREVIEW_BYTES = 512 * 1024
export const MAX_SFTP_WRITE_BYTES = 2 * 1024 * 1024
const SFTP_NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' })
const SFTP_TIMEOUT = 120_000
const SFTP_TRANSFER_TIMEOUT = 30 * 60_000

function withSftp<T>(
  entry: AgentSshRegistration,
  operation: (sftp: SFTPWrapper) => Promise<T>,
  timeout = SFTP_TIMEOUT
): Promise<T> {
  return withPooledAgentSshSftp(entry, operation, timeout)
}

function request<T>(
  start: (done: (error: Error | null | undefined, value: T) => void) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    start((error, value) => {
      if (error) {
        reject(error)
      } else {
        resolve(value)
      }
    })
  })
}

function action(start: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    start((error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

async function resolvePath(sftp: SFTPWrapper, remotePath: string): Promise<string> {
  if (posix.isAbsolute(remotePath)) {
    return posix.normalize(remotePath)
  }
  const home = await request<string>((done) => sftp.realpath('.', done))
  return posix.join(home, remotePath)
}

function entryKind(attrs: Stats): AgentSshSftpEntryKind {
  if (attrs.isDirectory()) {
    return 'directory'
  }
  if (attrs.isSymbolicLink()) {
    return 'symlink'
  }
  if (attrs.isFile()) {
    return 'file'
  }
  return 'other'
}

export async function listAgentSshSftp(
  entry: AgentSshRegistration,
  remotePath = '.'
): Promise<AgentSshSftpListResult> {
  const target = agentSshSftpPath.parse(remotePath)
  return withSftp(entry, async (sftp) => {
    const cwd = await resolvePath(sftp, target)
    const files = await request<{ filename: string; attrs: Stats }[]>((done) =>
      sftp.readdir(cwd, done)
    )
    const entries: AgentSshSftpEntry[] = []
    for (const { filename, attrs } of files) {
      if (!filename || filename === '.' || filename === '..' || filename.includes('/')) {
        continue
      }
      entries.push({
        name: filename,
        path: posix.join(cwd, filename),
        kind: entryKind(attrs),
        size: attrs.size,
        modifiedAt: attrs.mtime * 1000
      })
    }
    entries.sort((left, right) => {
      const directories = Number(right.kind === 'directory') - Number(left.kind === 'directory')
      return directories || SFTP_NAME_COLLATOR.compare(left.name, right.name)
    })
    return { cwd, entries }
  })
}

async function readPreview(sftp: SFTPWrapper, path: string, size: number): Promise<Buffer> {
  const limit = Math.min(size, MAX_SFTP_PREVIEW_BYTES)
  if (limit === 0) {
    return Buffer.alloc(0)
  }
  const buffer = Buffer.alloc(limit)
  const handle = await request<Buffer>((done) => sftp.open(path, 'r', done))
  let offset = 0
  try {
    while (offset < limit) {
      const count = await request<number>((done) =>
        sftp.read(handle, buffer, offset, limit - offset, offset, done)
      )
      if (!count) {
        break
      }
      offset += count
    }
    return buffer.subarray(0, offset)
  } finally {
    await action((done) => sftp.close(handle, done))
  }
}

export async function readAgentSshSftpFile(
  entry: AgentSshRegistration,
  remotePath: string
): Promise<AgentSshSftpReadResult> {
  const target = agentSshSftpPath.parse(remotePath)
  return withSftp(entry, async (sftp) => {
    const path = await resolvePath(sftp, target)
    const attrs = await request<Stats>((done) => sftp.stat(path, done))
    if (!attrs.isFile()) {
      throw new Error('Only regular files can be previewed.')
    }
    const buffer = await readPreview(sftp, path, attrs.size)
    const binary = buffer.includes(0)
    return {
      path,
      content: binary ? '' : buffer.toString('utf8'),
      size: attrs.size,
      truncated: attrs.size > MAX_SFTP_PREVIEW_BYTES,
      binary
    }
  })
}

export async function writeAgentSshSftpFile(
  entry: AgentSshRegistration,
  remotePath: string,
  content: string
): Promise<void> {
  const target = agentSshSftpPath.parse(remotePath)
  if (Buffer.byteLength(content, 'utf8') > MAX_SFTP_WRITE_BYTES) {
    throw new Error('SFTP file content exceeds the 2 MiB write limit.')
  }
  return withSftp(entry, async (sftp) => {
    const path = await resolvePath(sftp, target)
    await action((done) => sftp.writeFile(path, Buffer.from(content, 'utf8'), done))
  })
}

export async function mkdirAgentSshSftp(
  entry: AgentSshRegistration,
  remotePath: string
): Promise<void> {
  const target = agentSshSftpPath.parse(remotePath)
  return withSftp(entry, async (sftp) => {
    const path = await resolvePath(sftp, target)
    await action((done) => sftp.mkdir(path, done))
  })
}

export async function ensureAgentSshRemoteDir(sftp: SFTPWrapper, remoteDir: string): Promise<void> {
  const target = posix.normalize(remoteDir)
  let current = posix.isAbsolute(target) ? '/' : '.'
  for (const part of target.split('/')) {
    if (!part || part === '.') {
      continue
    }
    current = posix.join(current, part)
    if (part === '..') {
      continue
    }
    const path = current
    const stat = (): Promise<Stats> => request<Stats>((done) => sftp.stat(path, done))
    const existing = await stat().catch(() => undefined)
    if (existing) {
      if (!existing.isDirectory()) {
        throw new Error(`Remote path is not a directory: ${path}`)
      }
      continue
    }
    try {
      await action((done) => sftp.mkdir(path, done))
    } catch (error) {
      // SFTP v3 servers may report a generic failure when another writer wins the race.
      const created = await stat().catch(() => undefined)
      if (!created?.isDirectory()) {
        throw error
      }
    }
  }
}

export async function renameAgentSshSftp(
  entry: AgentSshRegistration,
  oldPath: string,
  newPath: string
): Promise<void> {
  const source = agentSshSftpPath.parse(oldPath)
  const destination = agentSshSftpPath.parse(newPath)
  return withSftp(entry, async (sftp) => {
    const from = await resolvePath(sftp, source)
    const to = await resolvePath(sftp, destination)
    await action((done) => sftp.rename(from, to, done))
  })
}

export async function removeAgentSshSftp(
  entry: AgentSshRegistration,
  remotePath: string,
  kind: AgentSshSftpRemoveKind
): Promise<void> {
  const target = agentSshSftpPath.parse(remotePath)
  const removeKind = agentSshSftpRemoveKind.parse(kind)
  return withSftp(entry, async (sftp) => {
    const path = await resolvePath(sftp, target)
    await action((done) =>
      removeKind === 'directory' ? sftp.rmdir(path, done) : sftp.unlink(path, done)
    )
  })
}

export async function uploadAgentSshSftpFile(
  entry: AgentSshRegistration,
  localPath: string,
  remoteDir: string
): Promise<AgentSshSftpUploadResult> {
  const target = agentSshSftpPath.parse(remoteDir)
  const filename = basename(localPath)
  if (!filename || filename === '.' || filename === '..') {
    throw new Error('Choose a local file to upload.')
  }
  return withSftp(
    entry,
    async (sftp) => {
      const directory = await resolvePath(sftp, target)
      const uploadedPath = posix.join(directory, filename)
      await action((done) => sftp.fastPut(localPath, uploadedPath, done))
      return { uploadedPath }
    },
    SFTP_TRANSFER_TIMEOUT
  )
}

export async function downloadAgentSshSftpFile(
  entry: AgentSshRegistration,
  remotePath: string,
  localPath: string
): Promise<AgentSshSftpDownloadResult> {
  const target = agentSshSftpPath.parse(remotePath)
  return withSftp(
    entry,
    async (sftp) => {
      const path = await resolvePath(sftp, target)
      await action((done) => sftp.fastGet(path, localPath, done))
      return { savedPath: localPath }
    },
    SFTP_TRANSFER_TIMEOUT
  )
}
