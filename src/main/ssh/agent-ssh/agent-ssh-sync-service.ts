import { join } from 'node:path'
import type {
  AgentSshSyncDirection,
  AgentSshSyncProfile,
  AgentSshSyncRunOptions,
  AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { scheduleAutoPull, stopAutoPull } from './agent-ssh-sync-autopull'
import {
  createSerialQueue as createQueue,
  createSyncIgnoreMatcher,
  toPosixRelativePath
} from './agent-ssh-sync-compare'
import {
  normalizeSyncProfileInput,
  readSyncProfilesFile,
  subscribeSyncLocalRoot,
  writeSyncProfilesFile
} from './agent-ssh-sync-store'
import {
  previewAgentSshSyncTransfer,
  runAgentSshSyncTransfer,
  type SyncTransferRuntime
} from './agent-ssh-sync-transfer'

export { createSyncIgnoreMatcher, toPosixRelativePath }
type Runtime = SyncTransferRuntime & {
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
function runtime(input: unknown): Runtime {
  const profile: AgentSshSyncProfile = normalizeSyncProfileInput(input)
  return {
    state: { profile, watching: false, paused: false, syncing: false, recentEvents: [] },
    ignored: createSyncIgnoreMatcher(profile.ignorePatterns),
    timers: new Map(),
    pulled: new Map(),
    baseline: new Map(),
    transferQueue: createQueue()
  }
}
async function stop(r: Runtime) {
  r.state.watching = false
  stopAutoPull(r)
  for (const timer of r.timers.values()) {
    clearTimeout(timer)
  }
  r.timers.clear()
  const subscription = r.subscription
  delete r.subscription
  await subscription?.unsubscribe()
}
function profilePath() {
  if (!directory) {
    throw new Error('SSH sync profile is not bound')
  }
  return join(directory(), 'agent-ssh-sync.json')
}
function automatic(r: Runtime) {
  return r.state.profile.autoUpload || r.state.profile.autoPull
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
  const profiles = (await readSyncProfilesFile(path)).map(runtime)
  for (const r of profiles) {
    runtimes.set(r.state.profile.id, r)
  }
  await Promise.all(Array.from(runtimes.values()).filter(automatic).map(watch))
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
    }
  }
  runtimes.delete(id)
  if (next) {
    runtimes.set(id, next)
    if (automatic(next)) {
      await watch(next)
    }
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
export function startAgentSshSyncWatch(id: string) {
  return change(id, watch)
}
export function stopAgentSshSyncWatch(id: string) {
  return change(id, stop)
}
export function setAgentSshSyncPaused(id: string, paused: boolean) {
  return change(id, (r) => {
    r.state.paused = paused
    return paused ? stopAutoPull(r) : scheduleAutoPull(r, publish)
  })
}
export function setAgentSshSyncAutoPull(
  id: string,
  autoPull: boolean
): Promise<AgentSshSyncState[]> {
  return change(id, async (r) => {
    const profile = { ...r.state.profile, autoPull }
    const entries = new Map(runtimes)
    entries.set(id, { ...r, state: { ...r.state, profile } })
    await persist(entries)
    r.state.profile = profile
    if (autoPull) {
      await watch(r)
    } else if (!profile.autoUpload) {
      await stop(r)
    } else {
      stopAutoPull(r)
    }
  })
}
export function disposeAllAgentSshSyncWatchers() {
  return mutationQueue(async () => {
    await Promise.all(Array.from(runtimes.values(), stop))
    publish()
  })
}
async function watch(r: Runtime) {
  const { state } = r
  const { localRoot, deleteRemoteOnLocalDelete, autoUpload, autoPull } = state.profile
  if (!autoUpload || r.subscription) {
    state.watching = autoPull || Boolean(r.subscription)
    scheduleAutoPull(r, publish)
    return
  }
  const pulled = (path: string) => Date.now() - (r.pulled.get(path) ?? -Infinity) < 2000
  try {
    const subscription = await subscribeSyncLocalRoot(localRoot, {
      isActive: () => state.watching && !state.paused,
      isIgnored: r.ignored,
      isRecentlyPulled: pulled,
      deleteRemoteOnLocalDelete,
      timers: r.timers,
      onError: (msg) => {
        state.lastError = msg
        publish()
      },
      onChange: (path, deleted) => {
        void r.transferQueue(async () => {
          if (r.subscription === subscription && !state.paused && !pulled(path)) {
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
  scheduleAutoPull(r, publish)
}
export function previewAgentSshSync(id: string, direction: AgentSshSyncDirection) {
  return load().then(() => previewAgentSshSyncTransfer(required(id), direction))
}
export async function cancelAgentSshSync(id: string): Promise<void> {
  await load()
  const r = required(id)
  ;(r.active ?? r.pollController)?.abort()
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
