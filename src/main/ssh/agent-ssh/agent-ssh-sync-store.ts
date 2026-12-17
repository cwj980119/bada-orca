import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  DEFAULT_SFTP_CONCURRENCY,
  DEFAULT_SFTP_POLL_INTERVAL_MS,
  DEFAULT_SFTP_SYNC_IGNORES,
  agentSshSyncProfileInput,
  syncModeFlags,
  syncModeFromFlags,
  type AgentSshSyncProfile,
  type AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import {
  createSerialQueue,
  createSyncPathFilter,
  toPosixRelativePath
} from './agent-ssh-sync-compare'

export function createSyncRuntimeBase(input: unknown) {
  const profile = normalizeSyncProfileInput(input)
  const state: AgentSshSyncState = {
    profile,
    watching: false,
    paused: false,
    syncing: false,
    recentEvents: []
  }
  return {
    state,
    ignored: createSyncPathFilter(profile.ignorePatterns, profile.includePatterns),
    timers: new Map<string, ReturnType<typeof setTimeout>>(),
    pulled: new Map<string, number>(),
    locallyDeleted: new Map<string, number>(),
    baseline: new Map<
      string,
      { localSize: number; localMtimeMs: number; remoteSize: number; remoteMtimeMs: number }
    >(),
    transferQueue: createSerialQueue()
  }
}

export type LocalWatchHandler = (path: string, deleted: boolean) => void

type WatchOptions = {
  isActive: () => boolean
  isIgnored: (path: string) => boolean
  isRecentlyPulled: (path: string) => boolean
  deleteRemoteOnLocalDelete: boolean
  timers: Map<string, ReturnType<typeof setTimeout>>
  onError: (message: string) => void
  onChange: LocalWatchHandler
}

export async function subscribeSyncLocalRoot(localRoot: string, options: WatchOptions) {
  await mkdir(localRoot, { recursive: true })
  let closed = false
  function report(error: unknown) {
    if (!closed) {
      options.onError(error instanceof Error ? error.message : String(error))
    }
  }
  function enqueue(fullPath: string, deleted?: boolean) {
    if (closed || !options.isActive()) {
      return
    }
    let path: string
    try {
      path = toPosixRelativePath(localRoot, fullPath)
    } catch {
      return
    }
    if (!path || options.isIgnored(path)) {
      return
    }
    if (deleted === false && options.isRecentlyPulled(path)) {
      return
    }
    clearTimeout(options.timers.get(path))
    const timer = setTimeout(() => {
      void dispatch().catch(report)
    }, 250)
    options.timers.set(path, timer)
    async function dispatch() {
      try {
        let missing = deleted
        // Node reports both creation and removal as rename events.
        if (missing === undefined) {
          const info = await lstat(fullPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') {
              throw error
            }
            return undefined
          })
          if (info && !info.isFile()) {
            return
          }
          missing = !info
        }
        if (closed || !options.isActive() || options.timers.get(path) !== timer) {
          return
        }
        if (missing || !options.isRecentlyPulled(path)) {
          options.onChange(path, missing)
        }
      } finally {
        if (options.timers.get(path) === timer) {
          options.timers.delete(path)
        }
      }
    }
  }
  try {
    // The native binding can fail during module initialization in Electron.
    const { subscribe } = await import('@parcel/watcher')
    const subscription = await subscribe(localRoot, (error, events) => {
      if (error) {
        report(error)
        return
      }
      for (const event of events) {
        enqueue(event.path, event.type === 'delete')
      }
    })
    return {
      unsubscribe: async () => {
        closed = true
        await subscription.unsubscribe()
      }
    }
  } catch {
    const watcher = watch(localRoot, { recursive: true }, (_event, filename) => {
      if (filename) {
        enqueue(join(localRoot, filename))
      }
    })
    watcher.on('error', report)
    return {
      unsubscribe: async () => {
        closed = true
        watcher.close()
      }
    }
  }
}

export function normalizeSyncProfileInput(input: unknown): AgentSshSyncProfile {
  const data = agentSshSyncProfileInput.parse(input)
  const mode = data.syncMode ?? syncModeFromFlags(data.autoUpload ?? false, data.autoPull ?? false)
  return {
    ...data,
    id: data.id ?? randomUUID(),
    ignorePatterns: data.ignorePatterns ?? [...DEFAULT_SFTP_SYNC_IGNORES],
    includePatterns: data.includePatterns ?? [],
    ...syncModeFlags(mode),
    deleteRemoteOnLocalDelete: data.deleteRemoteOnLocalDelete ?? false,
    deleteLocalOnRemoteDelete: data.deleteLocalOnRemoteDelete ?? false,
    pollIntervalMs: data.pollIntervalMs ?? DEFAULT_SFTP_POLL_INTERVAL_MS,
    conflictPolicy: data.conflictPolicy ?? 'ask',
    preserveTimestamps: data.preserveTimestamps ?? true,
    concurrency: data.concurrency ?? DEFAULT_SFTP_CONCURRENCY
  }
}

export function carryOverSyncRuntimeState(
  oldRuntime: {
    state: { profile: AgentSshSyncProfile }
    transferQueue: ReturnType<typeof createSerialQueue>
    baseline?: Map<
      string,
      { localSize: number; localMtimeMs: number; remoteSize: number; remoteMtimeMs: number }
    >
    locallyDeleted: Map<string, number>
    pulled: Map<string, number>
  },
  nextRuntime: {
    state: { profile: AgentSshSyncProfile }
    transferQueue: ReturnType<typeof createSerialQueue>
    baseline?: Map<
      string,
      { localSize: number; localMtimeMs: number; remoteSize: number; remoteMtimeMs: number }
    >
    locallyDeleted: Map<string, number>
    pulled: Map<string, number>
  }
): void {
  nextRuntime.transferQueue = oldRuntime.transferQueue
  const before = oldRuntime.state.profile
  const after = nextRuntime.state.profile
  if (
    before.serverName === after.serverName &&
    before.localRoot === after.localRoot &&
    before.remoteRoot === after.remoteRoot
  ) {
    nextRuntime.baseline = oldRuntime.baseline ?? new Map()
    nextRuntime.locallyDeleted = oldRuntime.locallyDeleted
    nextRuntime.pulled = oldRuntime.pulled
  }
}

export function createWatchBatchQueue(
  pulled: (path: string) => boolean,
  enqueue: (action: () => Promise<void>) => Promise<void>,
  runBatch: (batch: { path: string; deleted: boolean }[]) => Promise<void>
): (path: string, deleted: boolean) => void {
  const pending = new Map<string, boolean>()
  let scheduled = false
  return (path: string, deleted: boolean) => {
    pending.set(path, deleted)
    if (scheduled) {
      return
    }
    scheduled = true
    queueMicrotask(
      () =>
        void enqueue(async () => {
          scheduled = false
          const batch = Array.from(pending, ([p, d]) => ({ path: p, deleted: d })).filter(
            ({ path: p, deleted: d }) => d || !pulled(p)
          )
          pending.clear()
          if (batch.length > 0) {
            await runBatch(batch)
          }
        })
    )
  }
}

export function recordSyncActivity(
  state: AgentSshSyncState,
  relativePath: string,
  detail?: string,
  direction: 'up' | 'down' = 'down'
): void {
  if (detail !== undefined) {
    state.lastError = detail
    const latest = state.recentEvents[0]
    if (
      latest?.status === 'error' &&
      latest.relativePath === relativePath &&
      latest.direction === direction &&
      latest.detail === detail
    ) {
      latest.timestamp = Date.now()
      return
    }
  }
  const status = detail === undefined ? 'ok' : 'error'
  state.recentEvents.unshift({ timestamp: Date.now(), direction, relativePath, status, detail })
  state.recentEvents.splice(100)
}

export async function stopLocalSyncWatch(r: {
  timers: Map<string, ReturnType<typeof setTimeout>>
  subscription?: { unsubscribe(): Promise<void> }
}): Promise<void> {
  for (const timer of r.timers.values()) {
    clearTimeout(timer)
  }
  r.timers.clear()
  const subscription = r.subscription
  delete r.subscription
  await subscription?.unsubscribe()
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
