import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { evictAgentSshSftpPool } from './agent-ssh-sftp-pool'
import {
  bindAgentSshSyncProfile,
  disposeAllAgentSshSyncWatchers,
  listAgentSshSyncStates,
  saveAgentSshSyncProfile,
  syncNowAgentSshSync
} from './agent-ssh-sync-service'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))
vi.mock('./agent-ssh-registry', () => ({ lookupAgentSsh: () => entry }))
vi.mock('@parcel/watcher', () => ({
  subscribe: vi.fn(async () => ({ unsubscribe: vi.fn(async () => undefined) }))
}))

const hostKey = Buffer.from('backoff-test-key')
const entry: AgentSshRegistration = {
  name: 'build',
  host: 'build.example.test',
  port: 22,
  username: 'alice',
  auth: { type: 'agent' },
  fingerprint: `SHA256:${createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`
}

let readdirMock: ReturnType<typeof vi.fn>
class FakeClient extends EventEmitter {
  end = vi.fn()
  destroy = vi.fn()
  connect(config: { hostVerifier: (key: Buffer) => boolean }) {
    if (config.hostVerifier(hostKey)) {
      this.emit('ready')
    }
  }
  sftp(
    cb: (err: null, sftp: EventEmitter & { end: () => void; readdir: typeof readdirMock }) => void
  ) {
    cb(null, Object.assign(new EventEmitter(), { end: vi.fn(), readdir: readdirMock }))
  }
}

const realSetTimeout = globalThis.setTimeout
let directory: string
let root: string

beforeEach(async () => {
  vi.clearAllMocks()
  readdirMock = vi.fn((_dir: string, cb: (err: Error | null, list?: unknown[]) => void) =>
    cb(new Error('Permission denied'))
  )
  directory = await mkdtemp(join(tmpdir(), 'agent-sync-backoff-'))
  root = join(directory, 'local')
  await mkdir(root)
  bindAgentSshSyncProfile(() => directory)
})

afterEach(async () => {
  await disposeAllAgentSshSyncWatchers()
  evictAgentSshSftpPool()
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

describe('SSH sync poll error backoff and auto-pause', () => {
  it('deduplicates repeated poll errors, backs off, auto-pauses after 3 failures, and recovers on syncNow', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
    const states = await saveAgentSshSyncProfile({
      serverName: entry.name,
      localRoot: root,
      remoteRoot: '/work',
      syncMode: 'pull-only',
      pollIntervalMs: 2000
    })
    const id = states[0]?.profile.id
    if (!id) {
      throw new Error('Missing profile id')
    }
    const settle = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await new Promise((r) => realSetTimeout(r, 25))
    }

    // Attempt 1 (immediate 150ms)
    await settle(200)
    expect(readdirMock).toHaveBeenCalledTimes(1)
    expect((await listAgentSshSyncStates())[0]?.paused).toBe(false)

    // Backoff after 1 error: 2000 * 2 = 4000ms (should NOT fire at 2500ms)
    await settle(2500)
    expect(readdirMock).toHaveBeenCalledTimes(1)
    await settle(2000)
    expect(readdirMock).toHaveBeenCalledTimes(2)

    // Backoff after 2 errors: 2000 * 4 = 8000ms -> 3rd failure auto-pauses
    await settle(8500)
    expect(readdirMock).toHaveBeenCalledTimes(3)
    const pausedState = (await listAgentSshSyncStates())[0]
    expect(pausedState?.paused).toBe(true)
    expect(pausedState?.recentEvents.filter((e) => e.status === 'error')).toHaveLength(1)

    // Stays paused — no more polling even after 60s
    await settle(60_000)
    expect(readdirMock).toHaveBeenCalledTimes(3)

    // Recovery via manual syncNow unpauses and clears lastError
    readdirMock.mockImplementation((_dir: string, cb: (err: null, list: unknown[]) => void) =>
      cb(null, [])
    )
    const recovered = await syncNowAgentSshSync(id)
    expect(recovered[0]?.paused).toBe(false)
    expect(recovered[0]?.lastError).toBeUndefined()
  })
})
