import { join } from 'node:path'
import {
  syncModeFlags,
  syncModeFromFlags,
  type AgentSshSyncDirection,
  type AgentSshSyncMode,
  type AgentSshSyncRunOptions,
  type AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { pinAgentSshSftpPool } from './agent-ssh-sftp-pool'
import { scheduleAutoPull, stopAutoPull, type SyncTransferRuntime } from './agent-ssh-sync-autopull'
import {
  createSerialQueue as createQueue,
  createSyncIgnoreMatcher,
  toPosixRelativePath
} from './agent-ssh-sync-compare'
import {
  createSyncRuntimeBase as runtime,
  normalizeSyncProfileInput,
  readSyncProfilesFile,
  stopLocalSyncWatch as stopLocal,
  subscribeSyncLocalRoot,
  writeSyncProfilesFile
} from './agent-ssh-sync-store'
import { previewAgentSshSyncTransfer, runAgentSshSyncTransfer } from './agent-ssh-sync-transfer'

export { createSyncIgnoreMatcher, toPosixRelativePath }
type Runtime = SyncTransferRuntime & {
  locallyDeleted: Map<string, number>
  subscription?: Awaited<ReturnType<typeof subscribeSyncLocalRoot>>
  poolPin?: () => void
  transferQueue: ReturnType<typeof createQueue>
  active?: AbortController
  pollTimer?: ReturnType<typeof setTimeout>
  pollController?: AbortController
}
const runtimes = new Map<string, Runtime>()
const listeners = new Set<(states: AgentSshSyncState[]) => void>()
const mutationQueue = createQueue()
let directory: (() => string) | undefined
let loadedPath = ''
let loadPromise: Promise<void> | undefined
const snapshots = (): AgentSshSyncState[] =>
  structuredClone(Array.from(runtimes.values(), ({ state }) => state))
function publish() {
  const states = snapshots()
  listeners.forEach((listener) => listener(states))
  return states
}
export function subscribeAgentSshSyncState(listener: (states: AgentSshSyncState[]) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const bindAgentSshSyncProfile = (dir: () => string): void => {
  directory = dir
}
async function stop(r: Runtime) {
  r.state.watching = false
  r.poolPin?.()
  delete r.poolPin
  stopAutoPull(r)
  await stopLocal(r)
}
function profilePath() {
  if (!directory) {
    throw new Error('SSH sync profile is not bound')
  }
  return join(directory(), 'agent-ssh-sync.json')
}
async function readProfiles() {
  const path = profilePath()
  if (loadedPath === path) {
    return
  }
  loadedPath = ''
  await Promise.all(
    Array.from(runtimes.values(), (r) => {
      r.active?.abort()
      return stop(r)
    })
  )
  runtimes.clear()
  for (const profile of await readSyncProfilesFile(path)) {
    runtimes.set(profile.id, runtime(profile))
  }
  await Promise.all(Array.from(runtimes.values(), watch))
  loadedPath = path
}
async function load() {
  while (loadedPath !== profilePath()) {
    loadPromise ??= mutationQueue(readProfiles).finally(() => (loadPromise = undefined))
    await loadPromise
  }
}
const required = (id: string) => {
  const r = runtimes.get(id)
  if (!r) {
    throw new Error('Unknown SSH sync profile')
  }
  return r
}
export const listAgentSshSyncStates = () => load().then(snapshots)
const persist = (entries: Map<string, Runtime>) =>
  writeSyncProfilesFile(
    loadedPath,
    Array.from(entries.values(), (r) => r.state.profile)
  )
async function replace(id: string, next?: Runtime) {
  const entries = new Map(runtimes)
  if (next) {
    entries.set(id, next)
  } else {
    entries.delete(id)
  }
  await persist(entries)
  const old = runtimes.get(id)
  if (old) {
    old.active?.abort()
    await stop(old)
    if (next) {
      next.transferQueue = old.transferQueue
      const before = old.state.profile
      const after = next.state.profile
      if (
        before.serverName === after.serverName &&
        before.localRoot === after.localRoot &&
        before.remoteRoot === after.remoteRoot
      ) {
        next.baseline = old.baseline ?? new Map()
        next.locallyDeleted = old.locallyDeleted
        next.pulled = old.pulled
      }
    }
  }
  runtimes.delete(id)
  if (next) {
    runtimes.set(id, next)
    await watch(next)
  }
  return publish()
}
export const saveAgentSshSyncProfile = (input: unknown) =>
  mutationQueue(async () => {
    await readProfiles()
    const next = runtime(input)
    return replace(next.state.profile.id, next)
  })
export const removeAgentSshSyncProfile = (id: string) =>
  mutationQueue(async () => {
    await readProfiles()
    return replace(id)
  })
const change = (id: string, action: (r: Runtime) => void | Promise<void>) =>
  mutationQueue(async () => {
    await readProfiles()
    await action(required(id))
    return publish()
  })
export const setAgentSshSyncPaused = (id: string, paused: boolean) =>
  change(id, (r) => {
    r.state.paused = paused
    return paused ? stopAutoPull(r) : scheduleAutoPull(r, publish, true)
  })
const changeMode = (id: string, resolve: (r: Runtime) => AgentSshSyncMode) =>
  change(id, async (r) => {
    const profile = normalizeSyncProfileInput({ ...r.state.profile, syncMode: resolve(r) })
    const entries = new Map(runtimes)
    entries.set(id, { ...r, state: { ...r.state, profile } })
    await persist(entries)
    stopAutoPull(r)
    r.state.profile = profile
    await watch(r)
  })
export const setAgentSshSyncMode = (id: string, mode: AgentSshSyncMode) =>
  changeMode(id, () => mode)
export const setAgentSshSyncAutoPull = (id: string, autoPull: boolean) =>
  changeMode(id, (r) => syncModeFromFlags(r.state.profile.autoUpload, autoPull))
export const startAgentSshSyncWatch = (id: string) => change(id, watch)
export const stopAgentSshSyncWatch = (id: string) => change(id, stop)
export const disposeAllAgentSshSyncWatchers = () =>
  mutationQueue(async () => {
    await Promise.all(Array.from(runtimes.values(), stop))
    publish()
  })
async function watch(r: Runtime) {
  const { state } = r
  const { localRoot, deleteRemoteOnLocalDelete, syncMode } = state.profile
  const { autoUpload, autoPull } = syncModeFlags(syncMode)
  if (syncMode === 'manual') {
    return stop(r)
  }
  r.poolPin ??= pinAgentSshSftpPool(state.profile.serverName)
  if (!autoPull) {
    stopAutoPull(r)
  }
  if (!autoUpload) {
    await stopLocal(r)
  }
  state.watching = autoPull || Boolean(r.subscription)
  if (autoPull) {
    scheduleAutoPull(r, publish, true)
  }
  if (!autoUpload || r.subscription) {
    return
  }
  const pulled = (path: string) => Date.now() - (r.pulled.get(path) ?? -Infinity) < 2000
  const pendingChanges = new Map<string, boolean>()
  let flushScheduled = false
  const flushBatch = () => {
    if (flushScheduled) {
      return
    }
    flushScheduled = true
    queueMicrotask(
      () =>
        void r.transferQueue(async () => {
          flushScheduled = false
          const batch = Array.from(pendingChanges, ([p, d]) => ({ path: p, deleted: d })).filter(
            ({ path: p, deleted: d }) => d || !pulled(p)
          )
          pendingChanges.clear()
          if (r.subscription === subscription && !state.paused && batch.length > 0) {
            await runAgentSshSyncTransfer(r, 'up', publish, batch)
          }
        })
    )
  }
  let subscription: Awaited<ReturnType<typeof subscribeSyncLocalRoot>> | undefined
  try {
    subscription = await subscribeSyncLocalRoot(localRoot, {
      isActive: () => state.watching && !state.paused && state.profile.autoUpload,
      isIgnored: r.ignored,
      isRecentlyPulled: pulled,
      deleteRemoteOnLocalDelete,
      timers: r.timers,
      onError: (msg) => {
        state.lastError = msg
        publish()
      },
      onChange: (path, deleted) => {
        if (r.subscription !== subscription || state.paused) {
          return
        }
        if (deleted) {
          r.pulled.delete(path)
          if (!deleteRemoteOnLocalDelete) {
            r.locallyDeleted.set(path, r.baseline?.get(path)?.remoteMtimeMs ?? Date.now())
            return
          }
        } else {
          r.locallyDeleted.delete(path)
        }
        pendingChanges.set(path, deleted)
        flushBatch()
      }
    })
    r.subscription = subscription
    state.watching = true
    delete state.lastError
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error)
    state.watching = autoPull
  }
}
export const previewAgentSshSync = (id: string, direction: AgentSshSyncDirection) =>
  load().then(() => previewAgentSshSyncTransfer(required(id), direction))
export const cancelAgentSshSync = async (id: string): Promise<void> => {
  await load()
  ;(required(id).active ?? required(id).pollController)?.abort()
}
async function transfer(
  id: string,
  direction: AgentSshSyncDirection,
  options?: AgentSshSyncRunOptions
) {
  await load()
  const r = required(id)
  return r.transferQueue(async () => {
    if (runtimes.get(id) !== r) {
      throw new Error('SSH sync profile changed before transfer')
    }
    const controller = new AbortController()
    r.active = controller
    try {
      return await runAgentSshSyncTransfer(
        r,
        direction,
        publish,
        undefined,
        options,
        controller.signal
      )
    } finally {
      delete r.active
    }
  })
}
export const pushAgentSshSync = (id: string, options?: AgentSshSyncRunOptions) =>
  transfer(id, 'up', options)
export const pullAgentSshSync = (id: string, options?: AgentSshSyncRunOptions) =>
  transfer(id, 'down', options)
