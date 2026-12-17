import { lstat, mkdir, readdir } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentSshSyncProgress,
  AgentSshSyncState,
  AgentSshSyncTransferResult
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { lookupAgentSsh } from './agent-ssh-registry'
import { ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import { withPooledAgentSshSftp } from './agent-ssh-sftp-pool'

export type SyncTransferRuntime = {
  state: AgentSshSyncState
  ignored: (path: string) => boolean
  timers: Map<string, ReturnType<typeof setTimeout>>
  pulled: Map<string, number>
}

type Attributes = {
  size?: number
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}
type TransferFile = { path: string; size: number }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function operation(run: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => run((error) => (error ? reject(error) : resolve())))
}

function remoteEntries(
  sftp: SFTPWrapper,
  path: string
): Promise<{ filename: string; attrs: Attributes }[]> {
  return new Promise<{ filename: string; attrs: Attributes }[]>((resolve, reject) => {
    sftp.readdir(path, (error, files) => (error ? reject(error) : resolve(files)))
  })
}

async function localInfo(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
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

export async function runAgentSshSyncTransfer(
  r: SyncTransferRuntime,
  direction: 'up' | 'down',
  publish: () => void,
  single?: string,
  deleted = false
): Promise<AgentSshSyncTransferResult> {
  const { state } = r
  const { localRoot, remoteRoot, serverName, deleteRemoteOnLocalDelete } = state.profile
  const result: AgentSshSyncTransferResult = { uploaded: 0, downloaded: 0, skipped: 0, errors: [] }
  const up = direction === 'up'
  const full = single === undefined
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
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp) => {
      const files: TransferFile[] = []
      async function visit(path: string, attrs?: Attributes): Promise<void> {
        const local = join(localRoot, path)
        try {
          if (deleted && deleteRemoteOnLocalDelete) {
            files.push({ path, size: 0 })
            return
          }
          const info = attrs ?? (await lstat(local))
          if (info.isSymbolicLink() || r.ignored(info.isDirectory() ? `${path}/` : path)) {
            result.skipped++
            return
          }
          if (!up && (await localInfo(local))?.isSymbolicLink()) {
            result.skipped++
            return
          }
          if (info.isDirectory()) {
            if (full) {
              await walk(path)
            }
            return
          }
          if (!info.isFile()) {
            result.skipped++
            return
          }
          const source = up && attrs ? await lstat(local) : info
          if (!source.isFile() || source.isSymbolicLink()) {
            result.skipped++
            return
          }
          const size = Math.max(0, source.size ?? 0)
          files.push({ path, size })
          progress.totalFiles = files.length
          progress.totalBytes += size
          report()
        } catch (error) {
          record(path, errorText(error))
        }
      }
      async function walk(parent: string): Promise<void> {
        const entries = up
          ? (await readdir(join(localRoot, parent), { withFileTypes: true })).map((attrs) => ({
              filename: attrs.name,
              attrs
            }))
          : await remoteEntries(sftp, posix.join(remoteRoot, parent))
        for (const { filename, attrs } of entries) {
          if (!filename || filename === '.' || filename === '..' || /[\\/:\0]/.test(filename)) {
            result.skipped++
            continue
          }
          await visit(posix.join(parent, filename), attrs)
        }
      }
      async function transfer(path: string) {
        const local = join(localRoot, path)
        const remote = posix.join(remoteRoot, path)
        try {
          if (deleted && deleteRemoteOnLocalDelete) {
            await operation((done) => sftp.unlink(remote, done))
          } else if (up) {
            await ensureAgentSshRemoteDir(sftp, posix.dirname(remote))
            if (!(await lstat(local)).isFile()) {
              result.skipped++
              return
            }
            await operation((done) => sftp.fastPut(local, remote, done))
            result.uploaded++
          } else {
            if ((await localInfo(local))?.isSymbolicLink()) {
              result.skipped++
              return
            }
            await mkdir(dirname(local), { recursive: true })
            clearTimeout(r.timers.get(path))
            r.timers.delete(path)
            r.pulled.set(path, Infinity)
            try {
              await operation((done) => sftp.fastGet(remote, local, done))
            } finally {
              r.pulled.set(path, Date.now())
            }
            result.downloaded++
          }
          record(path)
        } catch (error) {
          record(path, errorText(error))
        }
      }
      if (single === undefined) {
        progress.phase = 'scanning'
        progress.totalFiles = 0
        progress.totalBytes = 0
        progress.completedFiles = 0
        progress.completedBytes = 0
        delete progress.currentFile
        delete progress.estimatedRemainingMs
        await walk('')
        progress.phase = 'transferring'
        report(true)
      } else {
        await visit(single)
      }
      for (const file of files) {
        const last = file === files.at(-1)
        progress.currentFile = file.path
        report(progress.completedFiles === 0 || last)
        await transfer(file.path)
        completeFile(progress, file.size)
        report(last)
      }
    })
  } catch (error) {
    record(single ?? '.', errorText(error))
  } finally {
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
