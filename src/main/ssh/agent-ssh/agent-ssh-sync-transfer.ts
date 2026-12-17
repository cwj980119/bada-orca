import { lstat, mkdir, utimes } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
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
import { ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  buildSyncComparisonPlan,
  scanLocalFiles,
  scanRemoteFiles,
  type SyncFileMeta
} from './agent-ssh-sync-compare'

export type SyncTransferRuntime = {
  state: AgentSshSyncState
  ignored: (path: string) => boolean
  timers: Map<string, ReturnType<typeof setTimeout>>
  pulled: Map<string, number>
}

const TRANSFER_CONCURRENCY = 4

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function operation(run: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => run((error) => (error ? reject(error) : resolve())))
}

async function localInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
}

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
  const local = await scanLocalFiles(localRoot, r.ignored, up ? found : heartbeat).catch(
    async (error: NodeJS.ErrnoException) => {
      if (up || error.code !== 'ENOENT' || (await localInfo(localRoot))) {
        throw error
      }
      return { files: new Map<string, SyncFileMeta>(), skipped: 0 }
    }
  )
  heartbeat()
  const remote = await scanRemoteFiles(
    sftp,
    remoteRoot,
    r.ignored,
    heartbeat,
    up ? undefined : found
  )
  heartbeat()
  const plan = buildSyncComparisonPlan(direction, local.files, remote.files)
  return { ...plan, sourceSkipped: up ? local.skipped : remote.skipped }
}

export async function previewAgentSshSyncTransfer(
  r: SyncTransferRuntime,
  direction: AgentSshSyncDirection
): Promise<AgentSshSyncPreview> {
  const entry = lookupAgentSsh(r.state.profile.serverName)
  return withPooledAgentSshSftp(entry, async (sftp, touch) => {
    const plan = await compare(r, direction, sftp, touch)
    return plan.preview
  })
}

function completeFile(progress: AgentSshSyncProgress, size: number) {
  progress.completedFiles++
  progress.completedBytes += size
  const { startedAt, completedBytes, totalBytes, completedFiles, totalFiles } = progress
  const elapsed = Math.max(0, Date.now() - startedAt)
  if (completedBytes > 0 && totalBytes > completedBytes && elapsed > 0) {
    progress.estimatedRemainingMs = Math.round(
      (elapsed * (totalBytes - completedBytes)) / completedBytes
    )
  } else if (completedFiles > 0 && totalFiles > completedFiles && elapsed > 0) {
    progress.estimatedRemainingMs = Math.round(
      (elapsed * (totalFiles - completedFiles)) / completedFiles
    )
  } else if (completedFiles >= totalFiles) {
    progress.estimatedRemainingMs = 0
  } else {
    delete progress.estimatedRemainingMs
  }
}

async function safeLocalTarget(root: string, path: string): Promise<boolean> {
  let current = root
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

export async function runAgentSshSyncTransfer(
  r: SyncTransferRuntime,
  direction: AgentSshSyncDirection,
  publish: () => void,
  single?: string,
  deleted = false,
  options?: AgentSshSyncRunOptions,
  signal?: AbortSignal
): Promise<AgentSshSyncTransferResult> {
  const { state } = r
  const { localRoot, remoteRoot, serverName, deleteRemoteOnLocalDelete } = state.profile
  const result: AgentSshSyncTransferResult = { uploaded: 0, downloaded: 0, skipped: 0, errors: [] }
  const up = direction === 'up'
  const full = single === undefined
  const remove = !full && up && deleted && deleteRemoteOnLocalDelete
  const progress: AgentSshSyncProgress = {
    direction,
    phase: full ? 'scanning' : 'transferring',
    totalFiles: full ? 0 : 1,
    completedFiles: 0,
    totalBytes: 0,
    completedBytes: 0,
    startedAt: Date.now(),
    ...(single === undefined ? {} : { currentFile: single })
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
  try {
    publish()
    signal?.throwIfAborted()
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp, touch) => {
      const files: SyncFileMeta[] = []
      if (single === undefined) {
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
        result.skipped += plan.sourceSkipped + plan.preview.unchangedCount
        for (const file of plan.entries) {
          if (options?.conflictStrategy === 'skip' && file.reason === 'conflict') {
            result.skipped++
          } else {
            files.push(file)
          }
        }
      } else if (remove) {
        files.push({ path: single, size: 0, mtimeMs: 0 })
      } else {
        const info = await lstat(join(localRoot, single))
        if (info.isFile() && !r.ignored(single)) {
          files.push({ path: single, size: info.size, mtimeMs: info.mtimeMs })
        } else {
          result.skipped++
        }
      }
      progress.phase = 'transferring'
      progress.totalFiles = files.length
      progress.totalBytes = files.reduce((sum, file) => sum + file.size, 0)
      report(true)
      async function transfer({ path, mtimeMs }: SyncFileMeta) {
        const local = join(localRoot, path)
        const remote = posix.join(remoteRoot, path)
        if (remove) {
          await operation((done) => sftp.unlink(remote, done))
        } else if (up) {
          await ensureAgentSshRemoteDir(sftp, posix.dirname(remote))
          const info = await lstat(local)
          if (!info.isFile()) {
            result.skipped++
            return
          }
          signal?.throwIfAborted()
          await operation((done) => sftp.fastPut(local, remote, { step: touch }, done))
          touch()
          const time = Math.floor(info.mtimeMs / 1000)
          await operation((done) => sftp.utimes(remote, time, time, done)).catch(() => undefined)
          result.uploaded++
        } else {
          if (!(await safeLocalTarget(localRoot, path))) {
            result.skipped++
            return
          }
          await mkdir(dirname(local), { recursive: true })
          signal?.throwIfAborted()
          clearTimeout(r.timers.get(path))
          r.timers.delete(path)
          r.pulled.set(path, Infinity)
          try {
            await operation((done) => sftp.fastGet(remote, local, { step: touch }, done))
            touch()
            const time = new Date(mtimeMs)
            await utimes(local, time, time).catch(() => undefined)
          } finally {
            r.pulled.set(path, Date.now())
          }
          result.downloaded++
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
      record(single ?? '.', errorText(error))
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
