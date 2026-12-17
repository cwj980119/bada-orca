import { lstat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentSshSyncDirection,
  AgentSshSyncPreview,
  AgentSshSyncProgress,
  AgentSshSyncRunOptions,
  AgentSshSyncState,
  AgentSshSyncTransferResult
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { lookupAgentSsh } from './agent-ssh-registry'
import { createRemoteDirCache, ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  completeSyncFileProgress as completeFile,
  createLocalDirCache,
  downloadSyncFile,
  fastXferOptions,
  localInfo,
  resolveWatchBatchItems,
  TRANSFER_CONCURRENCY,
  updateSyncBaseline,
  type SyncWatchChange,
  type TransferItem
} from './agent-ssh-sync-file-ops'
import {
  buildSyncComparisonPlan,
  scanLocalFiles,
  scanRemoteFiles,
  type SyncBaselineEntry,
  type SyncFileMeta
} from './agent-ssh-sync-compare'

export { runAgentSshAutoPullPoll } from './agent-ssh-sync-autopull'
export type { SyncWatchChange }

export type SyncTransferRuntime = {
  state: AgentSshSyncState
  ignored: (path: string) => boolean
  timers: Map<string, ReturnType<typeof setTimeout>>
  pulled: Map<string, number>
  baseline?: Map<string, SyncBaselineEntry>
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const operation = (run: (done: (error?: Error | null) => void) => void): Promise<void> =>
  new Promise<void>((resolve, reject) => run((error) => (error ? reject(error) : resolve())))

async function compare(
  r: SyncTransferRuntime,
  direction: AgentSshSyncDirection,
  sftp: SFTPWrapper,
  touch: () => void,
  onFound?: (count: number) => void,
  signal?: AbortSignal
) {
  const { localRoot, remoteRoot } = r.state.profile
  const up = direction === 'up'
  function heartbeat() {
    signal?.throwIfAborted()
    touch()
  }
  function found(count: number) {
    heartbeat()
    onFound?.(count)
  }
  heartbeat()
  const [local, remote] = await Promise.all([
    scanLocalFiles(localRoot, r.ignored, up ? found : heartbeat).catch(
      async (error: NodeJS.ErrnoException) => {
        if (up || error.code !== 'ENOENT' || (await localInfo(localRoot))) {
          throw error
        }
        return { files: new Map<string, SyncFileMeta>(), skipped: 0 }
      }
    ),
    scanRemoteFiles(sftp, remoteRoot, r.ignored, heartbeat, up ? undefined : found)
  ])
  heartbeat()
  const plan = buildSyncComparisonPlan(direction, local.files, remote.files, r.baseline)
  return {
    ...plan,
    sourceSkipped: up ? local.skipped : remote.skipped,
    remoteDirs: remote.directories
  }
}

export async function previewAgentSshSyncTransfer(
  r: SyncTransferRuntime,
  direction: AgentSshSyncDirection
): Promise<AgentSshSyncPreview> {
  return withPooledAgentSshSftp(lookupAgentSsh(r.state.profile.serverName), async (sftp, touch) => {
    return (await compare(r, direction, sftp, touch)).preview
  })
}

export async function runAgentSshSyncTransfer(
  r: SyncTransferRuntime,
  direction: AgentSshSyncDirection,
  publish: () => void,
  batch?: SyncWatchChange[],
  options?: AgentSshSyncRunOptions,
  signal?: AbortSignal
): Promise<AgentSshSyncTransferResult> {
  const { state } = r
  const { localRoot, remoteRoot, serverName } = state.profile
  const result: AgentSshSyncTransferResult = { uploaded: 0, downloaded: 0, skipped: 0, errors: [] }
  const up = direction === 'up'
  const full = batch === undefined
  let prebuilt: TransferItem[] = []
  let batchErrors: { path: string; detail: string }[] = []
  if (batch !== undefined) {
    const resolved = await resolveWatchBatchItems(r, up, batch)
    result.skipped += resolved.skipped
    prebuilt = resolved.items
    batchErrors = resolved.errors
    if (prebuilt.length === 0 && batchErrors.length === 0) {
      return result
    }
  }
  const progress: AgentSshSyncProgress = {
    direction,
    phase: full ? 'scanning' : 'transferring',
    totalFiles: full ? 0 : prebuilt.length,
    completedFiles: 0,
    totalBytes: 0,
    completedBytes: 0,
    startedAt: Date.now(),
    ...(prebuilt.length === 1 && prebuilt[0] ? { currentFile: prebuilt[0].path } : {})
  }
  state.syncing = true
  state.progress = progress
  delete state.lastError
  let lastPublished = progress.startedAt
  function report(force = false) {
    const now = Date.now()
    if (force || now - lastPublished >= 100) {
      lastPublished = now
      publish()
    }
  }
  function record(relativePath: string, detail?: string): void {
    if (detail !== undefined) {
      state.lastError = detail
      result.errors.push(`${relativePath}: ${detail}`)
    }
    state.recentEvents.unshift({
      timestamp: Date.now(),
      direction,
      relativePath,
      status: detail === undefined ? 'ok' : 'error',
      detail
    })
    state.recentEvents.splice(100)
  }
  for (const err of batchErrors) {
    record(err.path, err.detail)
  }
  if (!full && prebuilt.length === 0) {
    state.syncing = false
    delete state.progress
    publish()
    return result
  }
  try {
    publish()
    signal?.throwIfAborted()
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp, touch) => {
      const files: TransferItem[] = [...prebuilt]
      let remoteDirs: Iterable<string> | undefined
      if (batch === undefined) {
        const plan = await compare(
          r,
          direction,
          sftp,
          touch,
          (count) => {
            progress.totalFiles = count
            report()
          },
          signal
        )
        remoteDirs = plan.remoteDirs
        result.skipped += plan.sourceSkipped + plan.preview.unchangedCount
        for (const file of plan.entries) {
          if (options?.conflictStrategy === 'skip' && file.reason === 'conflict') {
            result.skipped++
          } else {
            files.push(file)
          }
        }
      }
      const remoteDirCache = createRemoteDirCache(remoteDirs)
      const localDirCache = createLocalDirCache()
      progress.phase = 'transferring'
      progress.totalFiles = files.length
      progress.totalBytes = files.reduce((sum, file) => sum + file.size, 0)
      report(true)
      async function transfer(file: TransferItem) {
        const { path } = file
        const local = join(localRoot, path)
        const remote = posix.join(remoteRoot, path)
        if (file.remove) {
          await operation((done) => sftp.unlink(remote, done))
          r.baseline?.delete(path)
        } else if (up) {
          await ensureAgentSshRemoteDir(sftp, posix.dirname(remote), remoteDirCache)
          const info = await lstat(local)
          if (!info.isFile()) {
            result.skipped++
            return
          }
          signal?.throwIfAborted()
          await operation((done) =>
            sftp.fastPut(local, remote, fastXferOptions(info.size, touch), done)
          )
          touch()
          const time = Math.floor(info.mtimeMs / 1000)
          const preserved = await operation((done) => sftp.utimes(remote, time, time, done)).then(
            () => true,
            () => false
          )
          const remoteInfo = preserved
            ? { size: info.size, mtimeMs: time * 1000 }
            : await new Promise<Pick<SyncFileMeta, 'size' | 'mtimeMs'> | undefined>((resolve) => {
                sftp.lstat(remote, (error, attrs) => {
                  resolve(error ? undefined : { size: attrs.size, mtimeMs: attrs.mtime * 1000 })
                })
              })
          if (remoteInfo) {
            updateSyncBaseline(r, path, info, remoteInfo)
          } else {
            r.baseline?.delete(path)
          }
          result.uploaded++
        } else if (await downloadSyncFile(r, sftp, file, touch, signal, undefined, localDirCache)) {
          result.downloaded++
        } else {
          result.skipped++
          return
        }
        record(path)
      }
      const pending = files.values()
      async function worker() {
        while (!signal?.aborted) {
          const next = pending.next()
          if (next.done) {
            return
          }
          const file = next.value
          touch()
          progress.currentFile = file.path
          report(progress.completedFiles === 0)
          try {
            signal?.throwIfAborted()
            await transfer(file)
          } catch (error) {
            if (!signal?.aborted) {
              record(file.path, errorText(error))
            }
          } finally {
            touch()
            completeFile(progress, file.size)
            report(progress.completedFiles === progress.totalFiles)
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(TRANSFER_CONCURRENCY, files.length) }, worker)
      )
    })
  } catch (error) {
    if (!signal?.aborted) {
      record(batch?.length === 1 && batch[0] ? batch[0].path : '.', errorText(error))
    }
  } finally {
    if (signal?.aborted) {
      state.lastError = 'Sync cancelled.'
    }
    state.syncing = false
    delete state.progress
    for (const [path, time] of r.pulled) {
      if (Date.now() - time >= 2000) {
        r.pulled.delete(path)
      }
    }
    publish()
  }
  return result
}
