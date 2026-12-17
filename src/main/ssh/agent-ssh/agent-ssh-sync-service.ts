import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, win32 } from 'node:path'
import { subscribe } from '@parcel/watcher'
import ignore from 'ignore'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  agentSshSyncProfileInput,
  type AgentSshSyncProfile,
  type AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { runAgentSshSyncTransfer, type SyncTransferRuntime } from './agent-ssh-sync-transfer'

export function toPosixRelativePath(localRoot: string, fullPath: string): string {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(localRoot) || localRoot.includes('\\')
  const path = windows ? win32.relative(localRoot, fullPath) : relative(localRoot, fullPath)
  const result = path.replaceAll('\\', '/')
  if (
    fullPath.split(/[\\/]/).includes('..') ||
    result.split('/').includes('..') ||
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    result.includes('\0')
  ) {
    throw new Error('Path outside sync root')
  }
  return result
}
export function createSyncIgnoreMatcher(patterns: readonly string[]) {
  const matcher = ignore().add([...patterns])
  return (path: string): boolean => !!path && matcher.ignores(path.replaceAll('\\', '/'))
}

function createQueue() {
  let tail = Promise.resolve()
  return function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action)
    tail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}
type Runtime = SyncTransferRuntime & {
  subscription?: Awaited<ReturnType<typeof subscribe>>
  transferQueue: ReturnType<typeof createQueue>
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
  await Promise.all(Array.from(runtimes.values(), stop))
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
  for (const r of runtimes.values()) {
    if (r.state.profile.autoUpload) {
      await watch(r)
    }
  }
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
    await writeFile(temp, JSON.stringify(Array.from(entries.values(), (r) => r.state.profile)), {
      mode: 0o600
    })
    await rename(temp, loadedPath)
  } finally {
    await rm(temp, { force: true })
  }
  const old = runtimes.get(id)
  if (old) {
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
        if (!path || r.ignored(path) || Date.now() - (r.pulled.get(path) ?? -Infinity) < 2000) {
          continue
        }
        clearTimeout(r.timers.get(path))
        r.timers.delete(path)
        const deleted = event.type === 'delete'
        if (deleted && !deleteRemoteOnLocalDelete) {
          continue
        }
        r.timers.set(
          path,
          setTimeout(() => {
            r.timers.delete(path)
            void r.transferQueue(async () => {
              if (
                r.subscription === subscription &&
                !state.paused &&
                Date.now() - (r.pulled.get(path) ?? -Infinity) >= 2000
              ) {
                await runAgentSshSyncTransfer(r, 'up', publish, path, deleted)
              }
            })
          }, 250)
        )
      }
    })
    r.subscription = subscription
    state.watching = true
    delete state.lastError
  } catch (error) {
    state.lastError = message(error)
  }
}
async function transfer(id: string, direction: 'up' | 'down') {
  await load()
  const r = required(id)
  return r.transferQueue(async () => {
    if (runtimes.get(id) !== r) {
      throw new Error('SSH sync profile changed before transfer')
    }
    return runAgentSshSyncTransfer(r, direction, publish)
  })
}
export function pushAgentSshSync(id: string) {
  return transfer(id, 'up')
}
export function pullAgentSshSync(id: string) {
  return transfer(id, 'down')
}
