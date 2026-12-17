import { lstat, mkdir, rm, utimes } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentSshSyncProgress } from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import type { PooledRemoteDirCache } from './agent-ssh-sftp-pool'
import { MTIME_TOLERANCE_MS, type SyncFileMeta } from './agent-ssh-sync-compare'
import { seedRemoteDirCache } from './agent-ssh-sync-fast-scan'
import type { SyncTransferRuntime as BaseRuntime } from './agent-ssh-sync-transfer'

export function completeSyncFileProgress(progress: AgentSshSyncProgress, size: number) {
  progress.completedFiles++
  progress.completedBytes += size
  const { startedAt, completedBytes, totalBytes, completedFiles, totalFiles } = progress
  const elapsed = Math.max(0, Date.now() - startedAt)
  if (completedFiles >= totalFiles) {
    progress.estimatedRemainingMs = 0
  } else if (completedBytes > 0 && totalBytes > completedBytes && elapsed > 0) {
    progress.estimatedRemainingMs = Math.round(
      (elapsed * (totalBytes - completedBytes)) / completedBytes
    )
  } else if (completedFiles > 0 && elapsed > 0) {
    progress.estimatedRemainingMs = Math.round(
      (elapsed * (totalFiles - completedFiles)) / completedFiles
    )
  } else {
    delete progress.estimatedRemainingMs
  }
}

export const TRANSFER_CONCURRENCY = 12
const SMALL_FILE_BYTES = 256 * 1024
const UTIMES_RETRY_DELAYS_MS = [25, 75, 150]
export const SYNC_CONFLICT_MESSAGE =
  'Conflict: both local and remote changed; resolve via Pull/Push preview.'

export type SyncWatchChange = { path: string; deleted: boolean }
export type TransferItem = SyncFileMeta & { remove?: boolean }
type FileInfo = Pick<SyncFileMeta, 'size' | 'mtimeMs'>

export async function resolveWatchBatchItems(
  r: SyncTransferRuntime,
  up: boolean,
  batch: SyncWatchChange[]
): Promise<{ items: TransferItem[]; skipped: number; errors: { path: string; detail: string }[] }> {
  const { localRoot, deleteRemoteOnLocalDelete } = r.state.profile
  const items: TransferItem[] = []
  const errors: { path: string; detail: string }[] = []
  let skipped = 0
  for (const item of batch) {
    if (up && item.deleted) {
      if (deleteRemoteOnLocalDelete) {
        items.push({ path: item.path, size: 0, mtimeMs: 0, remove: true })
      }
      continue
    }
    try {
      const info = await localInfo(join(localRoot, item.path))
      if (!info?.isFile() || r.ignored(item.path)) {
        skipped++
        continue
      }
      const base = r.baseline?.get(item.path)
      if (base && info.size === base.localSize && info.mtimeMs === base.localMtimeMs) {
        skipped++
        continue
      }
      items.push({ path: item.path, size: info.size, mtimeMs: info.mtimeMs })
    } catch (error) {
      errors.push({
        path: item.path,
        detail: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return { items, skipped, errors }
}

export type SyncTransferRuntime = BaseRuntime & { locallyDeleted?: Map<string, number> }
export type LocalDirCache = { safeDirs: Set<string>; createdDirs: Set<string> }

export const createLocalDirCache = (): LocalDirCache => ({
  safeDirs: new Set(),
  createdDirs: new Set()
})

export const fastXferOptions = (size: number, step: () => void) => ({
  step,
  concurrency: size <= SMALL_FILE_BYTES ? 4 : 32,
  ...(size > 0 ? { fileSize: size } : {})
})

export async function trashLocalSyncFile(localPath: string): Promise<void> {
  try {
    const mod = await import('electron')
    if (typeof mod.shell?.trashItem === 'function') {
      await mod.shell.trashItem(localPath)
      return
    }
  } catch {
    // Fall back to removal when the system trash is unavailable.
  }
  await rm(localPath, { force: true })
}

export async function preserveLocalMtime(localPath: string, mtimeMs: number): Promise<void> {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) {
    return
  }
  const time = new Date(mtimeMs)
  for (let attempt = 0; ; attempt++) {
    try {
      await utimes(localPath, time, time)
      return
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : ''
      const delay = UTIMES_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

export async function localInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
}

export async function safeLocalTarget(
  root: string,
  path: string,
  cache?: LocalDirCache
): Promise<boolean> {
  if (!cache?.safeDirs.has('')) {
    const rootInfo = await localInfo(root)
    if (rootInfo?.isSymbolicLink()) {
      return false
    }
    if (rootInfo?.isDirectory()) {
      cache?.safeDirs.add('')
    }
  }
  const parts = path.split('/')
  let current = root
  let rel = ''
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ''
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) {
      return false
    }
    current = join(current, part)
    rel = rel ? `${rel}/${part}` : part
    const isParent = i < parts.length - 1
    if (isParent && cache?.safeDirs.has(rel)) {
      continue
    }
    const info = await localInfo(current)
    if (info?.isSymbolicLink()) {
      return false
    }
    if (isParent && info?.isDirectory()) {
      cache?.safeDirs.add(rel)
    }
  }
  return true
}

export function updateSyncBaseline(
  r: SyncTransferRuntime,
  path: string,
  local: FileInfo,
  remote: FileInfo
): void {
  r.baseline ??= new Map()
  r.baseline.set(path, {
    localSize: local.size,
    localMtimeMs: local.mtimeMs,
    remoteSize: remote.size,
    remoteMtimeMs: remote.mtimeMs
  })
}

function isSftpNoSuchFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 2 || error.code === 'ENOENT')
  )
}

const sftpAction = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
  new Promise<void>((resolve, reject) => run((error) => (error ? reject(error) : resolve())))

export async function uploadSyncFile(
  r: SyncTransferRuntime,
  sftp: SFTPWrapper,
  path: string,
  optimistic: boolean,
  dirCache: PooledRemoteDirCache,
  touch: () => void,
  signal?: AbortSignal
): Promise<boolean> {
  const { localRoot, remoteRoot } = r.state.profile
  const local = join(localRoot, path)
  const remote = posix.join(remoteRoot, path)
  const remoteDir = posix.dirname(remote)
  const skipStat = optimistic || dirCache.knownDirs.has(remoteDir)
  if (!skipStat) {
    await ensureAgentSshRemoteDir(sftp, remoteDir, dirCache)
  }
  const info = await lstat(local)
  if (!info.isFile()) {
    return false
  }
  signal?.throwIfAborted()
  const putOpts = fastXferOptions(info.size, touch)
  try {
    await sftpAction((done) => sftp.fastPut(local, remote, putOpts, done))
    seedRemoteDirCache(dirCache, [remoteDir])
  } catch (error) {
    if (!skipStat || !isSftpNoSuchFile(error)) {
      throw error
    }
    dirCache.knownDirs.delete(posix.normalize(remoteDir))
    await ensureAgentSshRemoteDir(sftp, remoteDir, dirCache)
    await sftpAction((done) => sftp.fastPut(local, remote, putOpts, done))
  }
  touch()
  const time = Math.floor(info.mtimeMs / 1000)
  const preserved =
    r.state.profile.preserveTimestamps !== false &&
    (await sftpAction((done) => sftp.utimes(remote, time, time, done)).then(
      () => true,
      () => false
    ))
  const remoteInfo = preserved
    ? { size: info.size, mtimeMs: time * 1000 }
    : await new Promise<FileInfo | undefined>((resolve) => {
        sftp.lstat(remote, (error, attrs) =>
          resolve(error ? undefined : { size: attrs.size, mtimeMs: attrs.mtime * 1000 })
        )
      })
  if (remoteInfo) {
    updateSyncBaseline(r, path, info, remoteInfo)
  } else {
    r.baseline?.delete(path)
  }
  return true
}

export async function downloadSyncFile(
  r: SyncTransferRuntime,
  sftp: SFTPWrapper,
  file: SyncFileMeta,
  touch: () => void,
  signal?: AbortSignal,
  expected?: { local: SyncFileMeta | undefined },
  localCache?: LocalDirCache
): Promise<boolean> {
  const { localRoot, remoteRoot } = r.state.profile
  const { path, mtimeMs } = file
  const local = join(localRoot, path)
  const remote = posix.join(remoteRoot, path)
  if (r.ignored(path) || !(await safeLocalTarget(localRoot, path, localCache))) {
    return false
  }
  const parent = dirname(local)
  if (!localCache?.createdDirs.has(parent)) {
    await mkdir(parent, { recursive: true })
    localCache?.createdDirs.add(parent)
  }
  const current = await localInfo(local)
  if (current && !current.isFile()) {
    return false
  }
  if (
    expected &&
    (current?.size !== expected.local?.size || current?.mtimeMs !== expected.local?.mtimeMs)
  ) {
    throw new Error(SYNC_CONFLICT_MESSAGE)
  }
  signal?.throwIfAborted()
  if (expected && !current) {
    const deletedMtime = r.locallyDeleted?.get(path)
    if (
      r.timers.has(path) ||
      (deletedMtime !== undefined && mtimeMs <= deletedMtime + MTIME_TOLERANCE_MS)
    ) {
      return false
    }
  }
  clearTimeout(r.timers.get(path))
  r.timers.delete(path)
  r.pulled.set(path, Infinity)
  try {
    await sftpAction((done) => sftp.fastGet(remote, local, fastXferOptions(file.size, touch), done))
    touch()
    if (r.state.profile.preserveTimestamps !== false) {
      await preserveLocalMtime(local, mtimeMs)
    }
    const info = await lstat(local)
    if (info.isFile()) {
      updateSyncBaseline(r, path, info, file)
      r.locallyDeleted?.delete(path)
    }
    return true
  } finally {
    r.pulled.set(path, Date.now())
  }
}
