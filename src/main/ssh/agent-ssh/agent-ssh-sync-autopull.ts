import { lstat, mkdir, utimes } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentSshSyncProgress } from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { lookupAgentSsh } from './agent-ssh-registry'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  MTIME_TOLERANCE_MS,
  scanLocalFiles,
  scanRemoteFiles,
  type createSerialQueue,
  type SyncFileMeta
} from './agent-ssh-sync-compare'
import type { SyncTransferRuntime as BaseRuntime } from './agent-ssh-sync-transfer'

export const AUTO_PULL_INTERVAL_MS = 5000
const CONFLICT = 'Conflict: both local and remote changed; resolve via Pull/Push preview.'

export type SyncTransferRuntime = BaseRuntime & {
  locallyDeleted?: Map<string, number>
}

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
    immediate ? 150 : AUTO_PULL_INTERVAL_MS
  )
  r.pollTimer.unref?.()
}

export async function localInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
}

async function safeLocalTarget(root: string, path: string): Promise<boolean> {
  let current = root
  if ((await localInfo(root))?.isSymbolicLink()) {
    return false
  }
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) {
      return false
    }
    current = join(current, part)
    if ((await localInfo(current))?.isSymbolicLink()) {
      return false
    }
  }
  return true
}

export function updateSyncBaseline(
  r: SyncTransferRuntime,
  path: string,
  local: Pick<SyncFileMeta, 'size' | 'mtimeMs'>,
  remote: Pick<SyncFileMeta, 'size' | 'mtimeMs'>
): void {
  r.baseline ??= new Map()
  r.baseline.set(path, {
    localSize: local.size,
    localMtimeMs: local.mtimeMs,
    remoteSize: remote.size,
    remoteMtimeMs: remote.mtimeMs
  })
}

export async function downloadSyncFile(
  r: SyncTransferRuntime,
  sftp: SFTPWrapper,
  file: SyncFileMeta,
  touch: () => void,
  signal?: AbortSignal,
  expected?: { local: SyncFileMeta | undefined }
): Promise<boolean> {
  const { localRoot, remoteRoot } = r.state.profile
  const { path, mtimeMs } = file
  const local = join(localRoot, path)
  const remote = posix.join(remoteRoot, path)
  if (r.ignored(path) || !(await safeLocalTarget(localRoot, path))) {
    return false
  }
  await mkdir(dirname(local), { recursive: true })
  const current = await localInfo(local)
  if (current && !current.isFile()) {
    return false
  }
  if (
    expected &&
    (current?.size !== expected.local?.size || current?.mtimeMs !== expected.local?.mtimeMs)
  ) {
    throw new Error(CONFLICT)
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
    await new Promise<void>((resolve, reject) => {
      sftp.fastGet(remote, local, { step: touch }, (error) => {
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      })
    })
    touch()
    const time = new Date(mtimeMs)
    await utimes(local, time, time).catch(() => undefined)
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
  const baseline = (r.baseline ??= new Map())
  let changed = false
  let progress: AgentSshSyncProgress | undefined
  function record(relativePath: string, detail?: string) {
    if (detail !== undefined) {
      state.lastError = detail
    }
    state.recentEvents.unshift({
      timestamp: Date.now(),
      direction: 'down',
      relativePath,
      status: detail === undefined ? 'ok' : 'error',
      detail
    })
    state.recentEvents.splice(100)
    changed = true
  }
  function failure(path: string, error: unknown) {
    if (!signal?.aborted) {
      record(path, error instanceof Error ? error.message : String(error))
    }
  }
  try {
    signal?.throwIfAborted()
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp, touch) => {
      function heartbeat() {
        signal?.throwIfAborted()
        touch()
      }
      heartbeat()
      const localFiles = (
        await scanLocalFiles(localRoot, r.ignored, heartbeat).catch(
          async (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT' || (await localInfo(localRoot))) {
              throw error
            }
            return { files: new Map<string, SyncFileMeta>() }
          }
        )
      ).files
      const remoteFiles = (await scanRemoteFiles(sftp, remoteRoot, r.ignored, heartbeat)).files
      heartbeat()
      const downloads: SyncFileMeta[] = []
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
          record(path, CONFLICT)
        } else if (remoteChanged && (await safeLocalTarget(localRoot, path))) {
          downloads.push(remote)
        }
      }
      heartbeat()
      if (downloads.length === 0) {
        return
      }
      progress = {
        direction: 'down',
        phase: 'transferring',
        startedAt: Date.now(),
        totalFiles: downloads.length,
        completedFiles: 0,
        completedBytes: 0,
        totalBytes: downloads.reduce((sum, file) => sum + file.size, 0)
      }
      state.syncing = true
      state.progress = progress
      for (const file of downloads) {
        heartbeat()
        progress.currentFile = file.path
        publish()
        try {
          const expected = { local: localFiles.get(file.path) }
          if (await downloadSyncFile(r, sftp, file, touch, signal, expected)) {
            record(file.path)
            progress.completedBytes += file.size
          }
        } catch (error) {
          failure(file.path, error)
        }
        progress.completedFiles++
      }
    })
  } catch (error) {
    failure('.', error)
  } finally {
    if (progress && state.progress === progress) {
      state.syncing = false
      delete state.progress
      changed = true
    }
    for (const [path, time] of r.pulled) {
      if (Date.now() - time >= 2000) {
        r.pulled.delete(path)
      }
    }
    if (changed) {
      publish()
    }
  }
}
