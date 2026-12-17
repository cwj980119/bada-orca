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
import { recordSyncActivity } from './agent-ssh-sync-store'

export const AUTO_PULL_INTERVAL_MS = 5000
export const MAX_CONSECUTIVE_POLL_ERRORS = 3
export type { SyncTransferRuntime }

type PollRuntime = SyncTransferRuntime & {
  transferQueue: ReturnType<typeof createSerialQueue>
  pollTimer?: ReturnType<typeof setTimeout>
  pollController?: AbortController
  consecutiveErrors?: number
}
type PollState = Omit<PollRuntime, 'transferQueue'>

export function stopAutoPull(r: PollState): void {
  clearTimeout(r.pollTimer)
  delete r.pollTimer
  r.pollController?.abort()
  delete r.pollController
}

const enabled = ({ state }: PollRuntime): boolean =>
  state.watching && !state.paused && state.profile.autoPull

export function scheduleAutoPull(r: PollRuntime, publish: () => void, immediate = false): void {
  if (immediate) {
    r.consecutiveErrors = 0
  }
  if (!enabled(r) || r.pollTimer !== undefined || r.pollController) {
    return
  }
  const base = r.state.profile.pollIntervalMs || AUTO_PULL_INTERVAL_MS
  const errors = r.consecutiveErrors ?? 0
  const delay = errors > 0 ? Math.min(60_000, base * 2 ** Math.min(errors, 4)) : base
  r.pollTimer = setTimeout(
    () => {
      delete r.pollTimer
      if (enabled(r)) {
        void queuePoll(r, publish, false)
      }
    },
    immediate ? 150 : delay
  )
  r.pollTimer.unref?.()
}

export async function triggerAgentSshAutoPullNow(r: PollRuntime, publish: () => void) {
  r.consecutiveErrors = 0
  r.state.paused = false
  clearTimeout(r.pollTimer)
  delete r.pollTimer
  await queuePoll(r, publish, true)
}

const matches = (file: SyncFileMeta, size: number, mtimeMs: number): boolean =>
  file.size === size && Math.abs(file.mtimeMs - mtimeMs) <= MTIME_TOLERANCE_MS

async function queuePoll(r: PollRuntime, publish: () => void, manual: boolean): Promise<void> {
  const controller = new AbortController()
  r.pollController = controller
  try {
    await r.transferQueue(async () => {
      if (!controller.signal.aborted && (manual || enabled(r))) {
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

export async function runAgentSshAutoPullPoll(
  r: PollState,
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
  let pollFailed = false
  const record = (relativePath: string, detail?: string, direction: 'up' | 'down' = 'down') =>
    recordSyncActivity(state, relativePath, detail, direction)
  const failure = (path: string, error: unknown, direction: 'up' | 'down' = 'down') => {
    if (!signal?.aborted) {
      pollFailed = true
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
      const [{ files: localFiles }, { files: remoteFiles }] = await Promise.all([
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
    if (!pollFailed && !signal?.aborted) {
      r.consecutiveErrors = 0
      if (!state.conflicts?.length) {
        delete state.lastError
      }
    }
  } catch (error) {
    pollFailed = true
    failure('.', error)
  } finally {
    state.checking = false
    if (!signal?.aborted) {
      state.lastCheckedAt = Date.now()
      if (pollFailed) {
        r.consecutiveErrors = (r.consecutiveErrors ?? 0) + 1
        if (r.consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
          state.paused = true
          stopAutoPull(r)
        }
      }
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
