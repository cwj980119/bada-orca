import { join } from 'node:path'
import {
  syncModeFlags,
  syncModeFromFlags,
  type AgentSshSyncDirection,
  type AgentSshSyncMode,
  type AgentSshSyncRunOptions,
  type AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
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
function snapshots(): AgentSshSyncState[] {
  return structuredClone(Array.from(runtimes.values(), ({ state }) => state))
}
function publish() {
  const states = snapshots()
  for (const listener of listeners) {
    listener(states)
  }
  return states
}
export function subscribeAgentSshSyncState(listener: (states: AgentSshSyncState[]) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function bindAgentSshSyncProfile(dir: () => string): void {
  directory = dir
}
async function stop(r: Runtime) {
  r.state.watching = false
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
    loadPromise ??= mutationQueue(readProfiles).finally(() => {
      loadPromise = undefined
    })
    await loadPromise
  }
}
function required(id: string) {
  const r = runtimes.get(id)
  if (!r) {
    throw new Error('Unknown SSH sync profile')
  }
  return r
}
export async function listAgentSshSyncStates() {
  await load()
  return snapshots()
}
async function persist(entries: Map<string, Runtime>) {
  await writeSyncProfilesFile(
    loadedPath,
    Array.from(entries.values(), (r) => r.state.profile)
  )
}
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
export function saveAgentSshSyncProfile(input: unknown) {
  return mutationQueue(async () => {
    await readProfiles()
    const next = runtime(input)
    return replace(next.state.profile.id, next)
  })
}
export function removeAgentSshSyncProfile(id: string) {
  return mutationQueue(async () => {
    await readProfiles()
    return replace(id)
  })
}
function change(id: string, action: (r: Runtime) => void | Promise<void>) {
  return mutationQueue(async () => {
    await readProfiles()
    await action(required(id))
    return publish()
  })
}
export function setAgentSshSyncPaused(id: string, paused: boolean) {
  return change(id, (r) => {
    r.state.paused = paused
    return paused ? stopAutoPull(r) : scheduleAutoPull(r, publish, true)
  })
}
function changeMode(id: string, resolve: (r: Runtime) => AgentSshSyncMode) {
  return change(id, async (r) => {
    const profile = normalizeSyncProfileInput({ ...r.state.profile, syncMode: resolve(r) })
    const entries = new Map(runtimes)
    entries.set(id, { ...r, state: { ...r.state, profile } })
    await persist(entries)
    stopAutoPull(r)
    r.state.profile = profile
    await watch(r)
  })
}
export const setAgentSshSyncMode = (id: string, mode: AgentSshSyncMode) =>
  changeMode(id, () => mode)
export const setAgentSshSyncAutoPull = (id: string, autoPull: boolean) =>
  changeMode(id, (r) => syncModeFromFlags(r.state.profile.autoUpload, autoPull))
export const startAgentSshSyncWatch = (id: string) => change(id, watch)
export const stopAgentSshSyncWatch = (id: string) => change(id, stop)
export function disposeAllAgentSshSyncWatchers() {
  return mutationQueue(async () => {
    await Promise.all(Array.from(runtimes.values(), stop))
    publish()
  })
}
async function watch(r: Runtime) {
  const { state } = r
  const { localRoot, deleteRemoteOnLocalDelete, syncMode } = state.profile
  const { autoUpload, autoPull } = syncModeFlags(syncMode)
  if (syncMode === 'manual') {
    return stop(r)
  }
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
  try {
    const subscription = await subscribeSyncLocalRoot(localRoot, {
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
        void r.transferQueue(async () => {
          if (r.subscription === subscription && !state.paused && (deleted || !pulled(path))) {
            await runAgentSshSyncTransfer(r, 'up', publish, path, deleted)
          }
        })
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
export function previewAgentSshSync(id: string, direction: AgentSshSyncDirection) {
  return load().then(() => previewAgentSshSyncTransfer(required(id), direction))
}
export async function cancelAgentSshSync(id: string): Promise<void> {
  await load()
  const r = required(id)
  const controller = r.active ?? r.pollController
  controller?.abort()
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
        false,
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
