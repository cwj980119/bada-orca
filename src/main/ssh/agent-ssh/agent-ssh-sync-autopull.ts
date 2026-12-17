import type { AgentSshSyncProgress } from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { lookupAgentSsh } from './agent-ssh-registry'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  MTIME_TOLERANCE_MS,
  scanLocalFiles,
  type createSerialQueue,
  type SyncFileMeta
} from './agent-ssh-sync-compare'
import {
  clearSyncConflict,
  pruneLocallyDeletedRemoteFiles,
  recordSyncConflict,
  resolveAgentSshSyncConflict
} from './agent-ssh-sync-conflicts'
import { scanRemoteWithFastPath } from './agent-ssh-sync-fast-scan'
import {
  createLocalDirCache,
  downloadSyncFile,
  localInfo,
  safeLocalTarget,
  SYNC_CONFLICT_MESSAGE,
  TRANSFER_CONCURRENCY,
  updateSyncBaseline,
  uploadSyncFile,
  type SyncTransferRuntime
} from './agent-ssh-sync-file-ops'

export const AUTO_PULL_INTERVAL_MS = 5000
export type { SyncTransferRuntime }

type PollRuntime = SyncTransferRuntime & {
  transferQueue: ReturnType<typeof createSerialQueue>
  pollTimer?: ReturnType<typeof setTimeout>
  pollController?: AbortController
}

export function stopAutoPull(r: PollRuntime): void {
  clearTimeout(r.pollTimer)
  delete r.pollTimer
  r.pollController?.abort()
  delete r.pollController
}

export function scheduleAutoPull(r: PollRuntime, publish: () => void, immediate = false): void {
  const enabled = () => r.state.watching && !r.state.paused && r.state.profile.autoPull
  if (!enabled() || r.pollTimer !== undefined || r.pollController) {
    return
  }
  r.pollTimer = setTimeout(
    () => {
      delete r.pollTimer
      if (!enabled()) {
        return
      }
      const controller = new AbortController()
      r.pollController = controller
      void r
        .transferQueue(async () => {
          if (enabled() && !controller.signal.aborted) {
            await runAgentSshAutoPullPoll(r, publish, controller.signal)
          }
        })
        .finally(() => {
          if (r.pollController === controller) {
            delete r.pollController
            scheduleAutoPull(r, publish)
          }
        })
    },
    immediate ? 150 : r.state.profile.pollIntervalMs || AUTO_PULL_INTERVAL_MS
  )
  r.pollTimer.unref?.()
}

export async function triggerAgentSshAutoPullNow(
  r: PollRuntime,
  publish: () => void
): Promise<void> {
  clearTimeout(r.pollTimer)
  delete r.pollTimer
  const controller = new AbortController()
  r.pollController = controller
  try {
    await r.transferQueue(async () => {
      if (!controller.signal.aborted) {
        await runAgentSshAutoPullPoll(r, publish, controller.signal)
      }
    })
  } finally {
    if (r.pollController === controller) {
      delete r.pollController
      scheduleAutoPull(r, publish)
    }
  }
}

function matches(file: SyncFileMeta, size: number, mtimeMs: number): boolean {
  return file.size === size && Math.abs(file.mtimeMs - mtimeMs) <= MTIME_TOLERANCE_MS
}

export async function runAgentSshAutoPullPoll(
  r: SyncTransferRuntime,
  publish: () => void,
  signal?: AbortSignal
): Promise<void> {
  const { state } = r
  const { serverName, localRoot, remoteRoot } = state.profile
  const concurrency = Math.max(1, Math.min(32, state.profile.concurrency || TRANSFER_CONCURRENCY))
  const conflictPolicy = state.profile.conflictPolicy ?? 'ask'
  const keepBothPaths: string[] = []
  const baseline = (r.baseline ??= new Map())
  let progress: AgentSshSyncProgress | undefined
  function record(relativePath: string, detail?: string, direction: 'up' | 'down' = 'down') {
    if (detail !== undefined) {
      state.lastError = detail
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
  function failure(path: string, error: unknown, direction: 'up' | 'down' = 'down') {
    if (!signal?.aborted) {
      record(path, error instanceof Error ? error.message : String(error), direction)
    }
  }
  try {
    signal?.throwIfAborted()
    state.checking = true
    publish()
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp, touch, context) => {
      function heartbeat() {
        signal?.throwIfAborted()
        touch()
      }
      heartbeat()
      const [localScan, remoteScan] = await Promise.all([
        scanLocalFiles(localRoot, r.ignored, heartbeat).catch(
          async (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT' || (await localInfo(localRoot))) {
              throw error
            }
            return { files: new Map<string, SyncFileMeta>() }
          }
        ),
        scanRemoteWithFastPath(sftp, remoteRoot, r.ignored, heartbeat, context)
      ])
      const localFiles = localScan.files
      const remoteFiles = remoteScan.files
      const localCache = createLocalDirCache()
      heartbeat()
      const downloads: SyncFileMeta[] = []
      const overwrite = new Set<string>()
      for (const [path, remote] of remoteFiles) {
        const local = localFiles.get(path)
        const base = baseline.get(path)
        if (local && matches(local, remote.size, remote.mtimeMs)) {
          updateSyncBaseline(r, path, local, remote)
          continue
        }
        const remoteChanged = !base || !matches(remote, base.remoteSize, base.remoteMtimeMs)
        if (!local) {
          const deletedMtime = r.locallyDeleted?.get(path)
          const isNew = !base && deletedMtime === undefined
          if (
            !isNew &&
            (!remoteChanged ||
              (deletedMtime !== undefined && remote.mtimeMs <= deletedMtime + MTIME_TOLERANCE_MS))
          ) {
            continue
          }
        }
        const localChanged = Boolean(
          local &&
          (base
            ? !matches(local, base.localSize, base.localMtimeMs)
            : local.size !== remote.size || local.mtimeMs > remote.mtimeMs + MTIME_TOLERANCE_MS)
        )
        if (remoteChanged && localChanged) {
          if (conflictPolicy === 'ask') {
            recordSyncConflict(r, path)
            record(path, SYNC_CONFLICT_MESSAGE)
            continue
          }
          if (conflictPolicy === 'keep-both') {
            keepBothPaths.push(path)
            continue
          }
          if (conflictPolicy === 'prefer-local') {
            heartbeat()
            try {
              if (await uploadSyncFile(r, sftp, path, true, context.dirCache, heartbeat, signal)) {
                clearSyncConflict(r, path)
                state.lastSyncedAt = Date.now()
                record(path, undefined, 'up')
              }
            } catch (error) {
              failure(path, error, 'up')
            }
            continue
          }
          overwrite.add(path)
        }
        if (remoteChanged && (await safeLocalTarget(localRoot, path, localCache))) {
          downloads.push(remote)
        }
      }
      await pruneLocallyDeletedRemoteFiles(
        r,
        localFiles,
        remoteFiles,
        localCache,
        heartbeat,
        (path) => record(path),
        (path, error) => failure(path, error)
      )
      heartbeat()
      if (downloads.length === 0) {
        return
      }
      const startedAt = Date.now()
      let lastPublished = startedAt
      const report = (force = false) => {
        const now = Date.now()
        if (force || now - lastPublished >= 100) {
          lastPublished = now
          publish()
        }
      }
      const activeProgress: AgentSshSyncProgress = {
        direction: 'down',
        phase: 'transferring',
        startedAt,
        totalFiles: downloads.length,
        completedFiles: 0,
        completedBytes: 0,
        totalBytes: downloads.reduce((sum, file) => sum + file.size, 0)
      }
      progress = activeProgress
      state.syncing = true
      state.progress = activeProgress
      report(true)
      const pending = downloads.values()
      async function worker() {
        while (!signal?.aborted) {
          const next = pending.next()
          if (next.done) {
            return
          }
          const file = next.value
          heartbeat()
          activeProgress.currentFile = file.path
          report()
          try {
            const expected = overwrite.has(file.path)
              ? undefined
              : { local: localFiles.get(file.path) }
            if (await downloadSyncFile(r, sftp, file, touch, signal, expected, localCache)) {
              clearSyncConflict(r, file.path)
              state.lastSyncedAt = Date.now()
              record(file.path)
              activeProgress.completedBytes += file.size
            }
          } catch (error) {
            failure(file.path, error)
          } finally {
            activeProgress.completedFiles++
            report()
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, downloads.length) }, worker))
    })
    for (const path of keepBothPaths) {
      signal?.throwIfAborted()
      try {
        await resolveAgentSshSyncConflict(r, path, 'keep-both', publish)
        state.lastSyncedAt = Date.now()
      } catch (error) {
        failure(path, error)
      }
    }
  } catch (error) {
    failure('.', error)
  } finally {
    state.checking = false
    if (!signal?.aborted) {
      state.lastCheckedAt = Date.now()
    }
    if (progress && state.progress === progress) {
      state.syncing = false
      delete state.progress
    }
    for (const [path, time] of r.pulled) {
      if (Date.now() - time >= 2000) {
        r.pulled.delete(path)
      }
    }
    publish()
  }
}
