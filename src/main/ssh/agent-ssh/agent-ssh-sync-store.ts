import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { subscribe } from '@parcel/watcher'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  agentSshSyncProfileInput,
  type AgentSshSyncProfile
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { toPosixRelativePath } from './agent-ssh-sync-compare'

export type LocalWatchHandler = (path: string, deleted: boolean) => void

export function subscribeSyncLocalRoot(
  localRoot: string,
  options: {
    isActive: () => boolean
    isIgnored: (path: string) => boolean
    isRecentlyPulled: (path: string) => boolean
    deleteRemoteOnLocalDelete: boolean
    timers: Map<string, ReturnType<typeof setTimeout>>
    onError: (message: string) => void
    onChange: LocalWatchHandler
  }
) {
  return subscribe(localRoot, (error, events) => {
    if (error) {
      options.onError(error.message)
      return
    }
    if (!options.isActive()) {
      return
    }
    for (const event of events) {
      let path: string
      try {
        path = toPosixRelativePath(localRoot, event.path)
      } catch {
        continue
      }
      if (!path || options.isIgnored(path) || options.isRecentlyPulled(path)) {
        continue
      }
      clearTimeout(options.timers.get(path))
      options.timers.delete(path)
      const deleted = event.type === 'delete'
      if (deleted && !options.deleteRemoteOnLocalDelete) {
        continue
      }
      options.timers.set(
        path,
        setTimeout(() => {
          options.timers.delete(path)
          options.onChange(path, deleted)
        }, 250)
      )
    }
  })
}

export function normalizeSyncProfileInput(input: unknown): AgentSshSyncProfile {
  const data = agentSshSyncProfileInput.parse(input)
  return {
    ...data,
    id: data.id ?? randomUUID(),
    ignorePatterns: data.ignorePatterns ?? [...DEFAULT_SFTP_SYNC_IGNORES],
    autoUpload: data.autoUpload ?? false,
    autoPull: data.autoPull ?? false,
    deleteRemoteOnLocalDelete: data.deleteRemoteOnLocalDelete ?? false
  }
}

export async function readSyncProfilesFile(path: string): Promise<AgentSshSyncProfile[]> {
  const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return '[]'
  })
  return agentSshSyncProfileInput.array().parse(JSON.parse(raw)).map(normalizeSyncProfileInput)
}

export async function writeSyncProfilesFile(
  path: string,
  profiles: readonly AgentSshSyncProfile[]
): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  await mkdir(dirname(path), { recursive: true })
  try {
    await writeFile(temp, JSON.stringify(profiles), { mode: 0o600 })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}
