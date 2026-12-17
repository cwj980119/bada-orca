import { mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentSshSyncConflictDiff,
  AgentSshSyncConflictResolution
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { lookupAgentSsh } from './agent-ssh-registry'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  SYNC_CONFLICT_MESSAGE,
  downloadSyncFile,
  fastXferOptions,
  localInfo,
  preserveLocalMtime,
  safeLocalTarget,
  trashLocalSyncFile,
  updateSyncBaseline,
  uploadSyncFile,
  type LocalDirCache,
  type SyncTransferRuntime
} from './agent-ssh-sync-file-ops'
import { MTIME_TOLERANCE_MS, type SyncFileMeta } from './agent-ssh-sync-compare'

export async function pruneLocallyDeletedRemoteFiles(
  r: SyncTransferRuntime,
  localFiles: ReadonlyMap<string, SyncFileMeta>,
  remoteFiles: ReadonlyMap<string, SyncFileMeta>,
  localCache: LocalDirCache,
  heartbeat: () => void,
  onDeleted: (path: string) => void,
  onError: (path: string, error: unknown) => void
): Promise<void> {
  const { state, baseline } = r
  if (!state.profile.deleteLocalOnRemoteDelete || !baseline) {
    return
  }
  const { localRoot } = state.profile
  for (const [path, base] of baseline) {
    const local = localFiles.get(path)
    if (
      remoteFiles.has(path) ||
      !local ||
      local.size !== base.localSize ||
      Math.abs(local.mtimeMs - base.localMtimeMs) > MTIME_TOLERANCE_MS
    ) {
      continue
    }
    heartbeat()
    try {
      if (!(await safeLocalTarget(localRoot, path, localCache))) {
        continue
      }
      const current = await localInfo(join(localRoot, path))
      if (!current || current.size !== local.size || current.mtimeMs !== local.mtimeMs) {
        continue
      }
      heartbeat()
      r.pulled.set(path, Date.now())
      await trashLocalSyncFile(join(localRoot, path))
      baseline.delete(path)
      clearSyncConflict(r, path)
      state.lastSyncedAt = Date.now()
      onDeleted(path)
    } catch (error) {
      r.pulled.delete(path)
      onError(path, error)
    }
  }
}

const MAX_DIFF_BYTES = 512 * 1024

export function clearSyncConflict(r: SyncTransferRuntime, relativePath: string): void {
  const remaining = r.state.conflicts?.filter((path) => path !== relativePath)
  if (remaining?.length) {
    r.state.conflicts = remaining
    return
  }
  delete r.state.conflicts
  if (r.state.lastError === SYNC_CONFLICT_MESSAGE) {
    delete r.state.lastError
  }
}

export function recordSyncConflict(r: SyncTransferRuntime, relativePath: string): void {
  const conflicts = (r.state.conflicts ??= [])
  if (conflicts.length < 200 && !conflicts.includes(relativePath)) {
    conflicts.push(relativePath)
  }
}

async function conflictPath(r: SyncTransferRuntime, path: string): Promise<string> {
  const relativePath = path.replace(/\\/g, '/')
  if (
    !(await safeLocalTarget(r.state.profile.localRoot, relativePath)) ||
    r.ignored(relativePath)
  ) {
    throw new Error('Invalid conflict path.')
  }
  return relativePath
}

function hasCode(error: unknown, code: string | number): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function missingFile(error: unknown) {
  if (!hasCode(error, 'ENOENT') && !hasCode(error, 2)) {
    throw error
  }
  return { size: 0, mtimeMs: 0, buf: Buffer.alloc(0) }
}

async function readPrefix(
  size: number,
  read: (buf: Buffer, offset: number, length: number) => Promise<number>
): Promise<Buffer> {
  const buf = Buffer.alloc(Math.min(size, MAX_DIFF_BYTES))
  let offset = 0
  while (offset < buf.length) {
    const count = await read(buf, offset, Math.min(32768, buf.length - offset))
    if (!count) {
      break
    }
    offset += count
  }
  return buf.subarray(0, offset)
}

async function readLocal(path: string) {
  const handle = await open(path, 'r')
  try {
    const { size, mtimeMs } = await handle.stat()
    const buf = await readPrefix(size, async (buffer, offset, length) => {
      const { bytesRead } = await handle.read(buffer, offset, length, offset)
      return bytesRead
    })
    return { size, mtimeMs, buf }
  } finally {
    await handle.close()
  }
}

function remoteInfo(sftp: SFTPWrapper, remote: string) {
  return new Promise<{ size: number; mtimeMs: number }>((resolve, reject) => {
    sftp.stat(remote, (error, attrs) => {
      if (error) {
        reject(error)
        return
      }
      resolve({ size: attrs.size, mtimeMs: attrs.mtime * 1000 })
    })
  })
}

async function readRemote(sftp: SFTPWrapper, remote: string, touch: () => void) {
  const info = await remoteInfo(sftp, remote)
  if (info.size === 0) {
    return { ...info, buf: Buffer.alloc(0) }
  }
  const handle = await new Promise<Buffer>((resolve, reject) => {
    sftp.open(remote, 'r', (error, value) => (error ? reject(error) : resolve(value)))
  })
  try {
    const buf = await readPrefix(
      info.size,
      (buffer, offset, length) =>
        new Promise<number>((resolve, reject) => {
          sftp.read(handle, buffer, offset, length, offset, (error, bytesRead) => {
            touch()
            if (error && !hasCode(error, 1)) {
              reject(error)
              return
            }
            resolve(bytesRead ?? 0)
          })
        })
    )
    return { ...info, buf }
  } finally {
    await new Promise<void>((resolve, reject) => {
      sftp.close(handle, (error) => (error ? reject(error) : resolve()))
    })
  }
}

export async function readAgentSshSyncConflictDiff(
  r: SyncTransferRuntime,
  relativePath: string
): Promise<AgentSshSyncConflictDiff> {
  relativePath = await conflictPath(r, relativePath)
  const { localRoot, remoteRoot, serverName } = r.state.profile
  const local = await readLocal(join(localRoot, relativePath)).catch(missingFile)
  const remote = await withPooledAgentSshSftp(lookupAgentSsh(serverName), (sftp, touch) =>
    readRemote(sftp, posix.join(remoteRoot, relativePath), touch).catch(missingFile)
  )
  const binary = local.buf.includes(0) || remote.buf.includes(0)
  return {
    relativePath,
    localContent: binary ? '' : local.buf.toString('utf8'),
    remoteContent: binary ? '' : remote.buf.toString('utf8'),
    localSize: local.size,
    remoteSize: remote.size,
    localMtimeMs: local.mtimeMs,
    remoteMtimeMs: remote.mtimeMs,
    binary,
    truncated: local.size > MAX_DIFF_BYTES || remote.size > MAX_DIFF_BYTES
  }
}

async function reserveCopy(r: SyncTransferRuntime, relativePath: string): Promise<string> {
  const { localRoot } = r.state.profile
  const { dir, name, ext } = posix.parse(relativePath)
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  await mkdir(dirname(join(localRoot, relativePath)), { recursive: true })
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '' : `-${index}`
    const copyRel = posix.join(dir, `${name}.conflict-${stamp}${suffix}${ext}`)
    if (!(await safeLocalTarget(localRoot, copyRel))) {
      throw new Error('Invalid conflict path.')
    }
    const copyPath = join(localRoot, copyRel)
    if (await localInfo(copyPath)) {
      continue
    }
    r.pulled.set(copyRel, Infinity)
    try {
      const handle = await open(copyPath, 'wx')
      await handle.close()
      return copyRel
    } catch (error) {
      r.pulled.delete(copyRel)
      if (!hasCode(error, 'EEXIST')) {
        throw error
      }
    }
  }
}

export async function resolveAgentSshSyncConflict(
  r: SyncTransferRuntime,
  relativePath: string,
  resolution: AgentSshSyncConflictResolution,
  publish: () => void
): Promise<void> {
  relativePath = await conflictPath(r, relativePath)
  const { localRoot, remoteRoot, serverName } = r.state.profile
  await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp, touch, context) => {
    let eventPath = relativePath
    if (resolution === 'local') {
      if (!(await uploadSyncFile(r, sftp, relativePath, true, context.dirCache, touch))) {
        throw new Error('Could not upload conflict file.')
      }
    } else {
      const remote = posix.join(remoteRoot, relativePath)
      const info = await remoteInfo(sftp, remote)
      if (resolution === 'remote') {
        if (!(await downloadSyncFile(r, sftp, { path: relativePath, ...info }, touch))) {
          throw new Error('Could not download conflict file.')
        }
      } else {
        const copyRel = await reserveCopy(r, relativePath)
        const copyPath = join(localRoot, copyRel)
        try {
          await new Promise<void>((resolve, reject) => {
            sftp.fastGet(remote, copyPath, fastXferOptions(info.size, touch), (error) =>
              error ? reject(error) : resolve()
            )
          })
          touch()
          await preserveLocalMtime(copyPath, info.mtimeMs)
        } catch (error) {
          await unlink(copyPath).catch(() => undefined)
          throw error
        } finally {
          r.pulled.set(copyRel, Date.now())
        }
        const local = await localInfo(join(localRoot, relativePath))
        updateSyncBaseline(r, relativePath, local ?? { size: 0, mtimeMs: 0 }, info)
        eventPath = copyRel
      }
    }
    r.state.recentEvents.unshift({
      timestamp: Date.now(),
      direction: resolution === 'local' ? 'up' : 'down',
      relativePath: eventPath,
      status: 'ok'
    })
    r.state.recentEvents.splice(100)
  })
  clearSyncConflict(r, relativePath)
  publish()
}
