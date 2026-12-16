import { lstat, mkdir, readdir } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function operation(run: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => run((error) => (error ? reject(error) : resolve())))
}

type Attributes = { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }

function remoteEntries(
  sftp: SFTPWrapper,
  path: string
): Promise<{ filename: string; attrs: Attributes }[]> {
  return new Promise<{ filename: string; attrs: Attributes }[]>((resolve, reject) => {
    sftp.readdir(path, (error, files) => (error ? reject(error) : resolve(files)))
  })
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
  state.syncing = true
  delete state.lastError
  publish()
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
    await withPooledAgentSshSftp(lookupAgentSsh(serverName), async (sftp) => {
      async function visit(path: string, attrs?: Attributes): Promise<void> {
        const local = join(localRoot, path)
        const remote = posix.join(remoteRoot, path)
        try {
          if (deleted && deleteRemoteOnLocalDelete) {
            await operation((done) => sftp.unlink(remote, done))
          } else {
            const info = attrs ?? (await lstat(local))
            if (info.isSymbolicLink() || r.ignored(info.isDirectory() ? `${path}/` : path)) {
              result.skipped++
              return
            }
            if (!up) {
              const existing = await lstat(local).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') {
                  throw error
                }
                return undefined
              })
              if (existing?.isSymbolicLink()) {
                result.skipped++
                return
              }
            }
            if (info.isDirectory()) {
              if (!single) {
                await walk(path)
              }
              return
            }
            if (!info.isFile()) {
              result.skipped++
              return
            }
            if (up) {
              await ensureAgentSshRemoteDir(sftp, posix.dirname(remote))
              await operation((done) => sftp.fastPut(local, remote, done))
              result.uploaded++
            } else {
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
          }
          record(path)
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
      await (single ? visit(single) : walk(''))
    })
  } catch (error) {
    record(single ?? '.', errorText(error))
  } finally {
    state.syncing = false
    for (const [path, time] of r.pulled) {
      if (Date.now() - time >= 2000) {
        r.pulled.delete(path)
      }
    }
    publish()
  }
  return result
}
