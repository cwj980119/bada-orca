import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { subscribe } from '@parcel/watcher'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  agentSshSyncProfileInput,
  type AgentSshSyncDirection,
  type AgentSshSyncProfile,
  type AgentSshSyncRunOptions,
  type AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import {
  createSerialQueue as createQueue,
  createSyncIgnoreMatcher,
  toPosixRelativePath
} from './agent-ssh-sync-compare'
import {
  previewAgentSshSyncTransfer,
  runAgentSshSyncTransfer,
  type SyncTransferRuntime
} from './agent-ssh-sync-transfer'

export { createSyncIgnoreMatcher, toPosixRelativePath }
type Runtime = SyncTransferRuntime & {
  subscription?: Awaited<ReturnType<typeof subscribe>>
  transferQueue: ReturnType<typeof createQueue>
  active?: AbortController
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
  const data = agentSshSyncProfileInput.parse(input)
  const profile: AgentSshSyncProfile = {
    ...data,
    id: data.id ?? randomUUID(),
    ignorePatterns: data.ignorePatterns ?? [...DEFAULT_SFTP_SYNC_IGNORES],
    autoUpload: data.autoUpload ?? false,
    deleteRemoteOnLocalDelete: data.deleteRemoteOnLocalDelete ?? false
  }
  return {
    state: { profile, watching: false, paused: false, syncing: false, recentEvents: [] },
    ignored: createSyncIgnoreMatcher(profile.ignorePatterns),
    timers: new Map(),
    pulled: new Map(),
    transferQueue: createQueue()
  }
}
async function stop(r: Runtime) {
  r.state.watching = false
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
  const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return '[]'
  })
  const profiles = agentSshSyncProfileInput.array().parse(JSON.parse(raw)).map(runtime)
  for (const r of profiles) {
    runtimes.set(r.state.profile.id, r)
  }
  await Promise.all(profiles.filter((r) => r.state.profile.autoUpload).map(watch))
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
  if (loadedPath !== profilePath()) {
    await load()
  }
  return snapshots()
}
async function replace(id: string, next?: Runtime) {
  const entries = new Map(runtimes)
  if (next) {
    entries.set(id, next)
  } else {
    entries.delete(id)
  }
  const temp = `${loadedPath}.${randomUUID()}.tmp`
  await mkdir(dirname(loadedPath), { recursive: true })
  try {
    const json = JSON.stringify(Array.from(entries.values(), (r) => r.state.profile))
    await writeFile(temp, json, { mode: 0o600 })
    await rename(temp, loadedPath)
  } finally {
    await rm(temp, { force: true })
  }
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
    if (next.state.profile.autoUpload) {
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
  })
}
export function disposeAllAgentSshSyncWatchers() {
  return mutationQueue(async () => {
    await Promise.all(Array.from(runtimes.values(), stop))
    publish()
  })
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
async function watch(r: Runtime) {
  if (r.subscription) {
    return
  }
  const { state } = r
  const { localRoot, deleteRemoteOnLocalDelete } = state.profile
  const pulled = (path: string) => Date.now() - (r.pulled.get(path) ?? -Infinity) < 2000
  try {
    const subscription = await subscribe(localRoot, (error, events) => {
      if (error) {
        state.lastError = message(error)
        publish()
        return
      }
      if (!state.watching || state.paused) {
        return
      }
      for (const event of events) {
        let path: string
        try {
          path = toPosixRelativePath(localRoot, event.path)
        } catch {
          continue
        }
        if (!path || r.ignored(path) || pulled(path)) {
          continue
        }
        clearTimeout(r.timers.get(path))
        r.timers.delete(path)
        const deleted = event.type === 'delete'
        if (deleted && !deleteRemoteOnLocalDelete) {
          continue
        }
        const timer = setTimeout(() => {
          r.timers.delete(path)
          void r.transferQueue(async () => {
            if (r.subscription === subscription && !state.paused && !pulled(path)) {
              await runAgentSshSyncTransfer(r, 'up', publish, path, deleted)
            }
          })
        }, 250)
        r.timers.set(path, timer)
      }
    })
    r.subscription = subscription
    state.watching = true
    delete state.lastError
  } catch (error) {
    state.lastError = message(error)
  }
}
export function previewAgentSshSync(id: string, direction: AgentSshSyncDirection) {
  return load().then(() => previewAgentSshSyncTransfer(required(id), direction))
}
export function cancelAgentSshSync(id: string): Promise<void> {
  return load().then(() => {
    required(id).active?.abort()
  })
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
