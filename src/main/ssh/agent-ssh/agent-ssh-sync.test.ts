import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import type { AgentSshSyncState } from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import { evictAgentSshSftpPool, withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  bindAgentSshSyncProfile,
  createSyncIgnoreMatcher,
  disposeAllAgentSshSyncWatchers,
  listAgentSshSyncStates,
  pullAgentSshSync,
  pushAgentSshSync,
  removeAgentSshSyncProfile,
  saveAgentSshSyncProfile,
  setAgentSshSyncPaused,
  startAgentSshSyncWatch,
  stopAgentSshSyncWatch,
  subscribeAgentSshSyncState,
  toPosixRelativePath
} from './agent-ssh-sync-service'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))
vi.mock('./agent-ssh-registry', () => ({ lookupAgentSsh: () => entry }))
vi.mock('@parcel/watcher', () => ({
  subscribe: async (_root: string, callback: WatchCallback) => {
    notify = callback
    return { unsubscribe }
  }
}))

type WatchCallback = (
  error: Error | null,
  events: { path: string; type: 'create' | 'update' | 'delete' }[]
) => void
type Done = (error: Error | null) => void
type Reply<T> = (error: Error | null, value: T) => void
const hostKey = Buffer.from('sync-test-key')
const entry: AgentSshRegistration = {
  name: 'build',
  host: 'build.example.test',
  port: 22,
  username: 'alice',
  fingerprint: `SHA256:${createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`,
  auth: { type: 'agent' }
}
const connect = vi.fn()
const close = vi.fn()
const unsubscribe = vi.fn(async () => undefined)
let notify: WatchCallback
let directory: string
let root: string
let sftp: ReturnType<typeof makeSftp>
function attrs(kind: 'file' | 'directory' | 'link', size = 10) {
  return {
    size,
    isDirectory: () => kind === 'directory',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'link'
  }
}
const remote = [
  { filename: 'src', attrs: attrs('directory') },
  { filename: '.git', attrs: attrs('directory') },
  { filename: 'link', attrs: attrs('link') },
  { filename: '../outside', attrs: attrs('file') }
]
function makeSftp() {
  return Object.assign(new EventEmitter(), {
    end: vi.fn(),
    stat: vi.fn((_path: string, cb: Reply<ReturnType<typeof attrs>>) =>
      cb(null, attrs('directory'))
    ),
    mkdir: vi.fn((_path: string, cb: Done) => cb(null)),
    unlink: vi.fn((_path: string, cb: Done) => cb(null)),
    fastPut: vi.fn((_local: string, _remote: string, cb: Done) => cb(null)),
    fastGet: vi.fn((_remote: string, local: string, cb: Done) => {
      void writeFile(local, 'downloaded').then(() => cb(null), cb)
    }),
    readdir: vi.fn((path: string, cb: Reply<typeof remote>) => {
      cb(null, path === '/work' ? remote : [{ filename: 'index.ts', attrs: attrs('file') }])
    })
  })
}
class FakeClient extends EventEmitter {
  end = close
  destroy = close
  connect(config: { hostVerifier: (key: Buffer) => boolean }) {
    connect(config)
    if (config.hostVerifier(hostKey)) {
      this.emit('ready')
    }
  }
  sftp(callback: Reply<typeof sftp>) {
    callback(null, sftp)
  }
}
async function profile(autoUpload = false, deleteRemoteOnLocalDelete = false) {
  const states = await saveAgentSshSyncProfile({
    serverName: entry.name,
    localRoot: root,
    remoteRoot: '/work',
    autoUpload,
    deleteRemoteOnLocalDelete
  })
  const state = states.at(0)
  if (!state) {
    throw new Error('Missing sync profile')
  }
  return state.profile.id
}
async function flush() {
  await vi.advanceTimersByTimeAsync(250)
  await vi.waitFor(async () => {
    expect((await listAgentSshSyncStates()).at(0)?.syncing).toBe(false)
  })
}
beforeEach(async () => {
  vi.clearAllMocks()
  sftp = makeSftp()
  directory = await mkdtemp(join(tmpdir(), 'agent-sync-'))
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

describe('SSH sync paths', () => {
  it('normalizes Windows paths and rejects traversal, siblings and other drives', () => {
    expect(toPosixRelativePath('C:\\work', 'C:\\work\\src\\file.ts')).toBe('src/file.ts')
    expect(toPosixRelativePath('/work', '/work/src/file.ts')).toBe('src/file.ts')
    expect(() => toPosixRelativePath('C:\\work', 'D:\\work\\file')).toThrow()
    expect(() => toPosixRelativePath('/work', '/work/../secret')).toThrow()
    expect(() => toPosixRelativePath('/work', '/work2/file')).toThrow()
  })
  it('matches nested directories, globs and negated patterns', () => {
    const ignored = createSyncIgnoreMatcher(['.git', 'node_modules/', '*.tmp', '!keep.tmp'])
    expect(ignored('project/.git/config')).toBe(true)
    expect(ignored('src\\node_modules\\index.js')).toBe(true)
    expect(ignored('src/cache.tmp')).toBe(true)
    expect(ignored('keep.tmp')).toBe(false)
    expect(ignored('src/index.ts')).toBe(false)
  })
})

describe('SSH SFTP pool', () => {
  it('shares concurrent connections and reconnects after explicit eviction', async () => {
    const use = () => withPooledAgentSshSftp(entry, async (session) => session)
    const [first, second] = await Promise.all([use(), use()])
    expect(first).toBe(second)
    await use()
    expect(connect).toHaveBeenCalledOnce()
    evictAgentSshSftpPool(entry.name)
    expect(close).toHaveBeenCalled()
    sftp = makeSftp()
    expect(await use()).not.toBe(first)
    expect(connect).toHaveBeenCalledTimes(2)
  })
  it('keeps busy sessions alive and expires them after an idle minute', async () => {
    vi.useFakeTimers()
    let release = () => {}
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const busy = withPooledAgentSshSftp(entry, async () => blocked)
    await withPooledAgentSshSftp(entry, async () => undefined)
    await vi.advanceTimersByTimeAsync(61000)
    expect(close).not.toHaveBeenCalled()
    release()
    await busy
    await vi.advanceTimersByTimeAsync(60000)
    expect(close).toHaveBeenCalled()
  })
  it('evicts closed channels and retries a failed cached session once', async () => {
    await withPooledAgentSshSftp(entry, async () => undefined)
    sftp.emit('close')
    sftp = makeSftp()
    await withPooledAgentSshSftp(entry, async () => undefined)
    expect(connect).toHaveBeenCalledTimes(2)
    const action = vi.fn(async () => 'ok').mockRejectedValueOnce(new Error('Session closed'))
    await expect(withPooledAgentSshSftp(entry, action)).resolves.toBe('ok')
    expect(action).toHaveBeenCalledTimes(2)
    expect(connect).toHaveBeenCalledTimes(3)
  })
  it('accepts a concurrent mkdir when a subsequent stat confirms a directory', async () => {
    const missing = Object.assign(new Error('No such file'), { code: 2 })
    const exists = Object.assign(new Error('Already exists'), { code: 'EEXIST' })
    sftp.stat.mockImplementationOnce((_path, cb) => cb(missing, attrs('directory')))
    sftp.mkdir.mockImplementationOnce((_path, cb) => cb(exists))
    await withPooledAgentSshSftp(entry, (session) => ensureAgentSshRemoteDir(session, '/work'))
    expect(sftp.mkdir).toHaveBeenCalledWith('/work', expect.any(Function))
    expect(sftp.stat).toHaveBeenCalled()
  })
})

describe('SSH sync transfers', () => {
  it('lists live progress immediately while fastGet is blocked', async () => {
    const id = await profile()
    const entered = new Promise<Done>((resolve) => {
      sftp.fastGet.mockImplementationOnce((_remote, _local, done) => resolve(done))
    })
    const pull = pullAgentSshSync(id)
    const release = await entered
    try {
      const states = await Promise.race([
        listAgentSshSyncStates(),
        new Promise<null>((resolve) => setImmediate(() => resolve(null)))
      ])
      expect(states?.at(0)).toMatchObject({
        syncing: true,
        progress: {
          direction: 'down',
          phase: 'transferring',
          currentFile: 'src/index.ts',
          totalFiles: 1,
          completedFiles: 0,
          totalBytes: 10,
          completedBytes: 0
        }
      })
    } finally {
      release(null)
      await pull
    }
  })
  it.each([
    [10, 30, 600],
    [0, 0, 200]
  ])('reports phases and ETA for %i and %i bytes', async (a, b, eta) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1000)
    const id = await profile()
    sftp.readdir.mockImplementationOnce((_path, cb) =>
      cb(null, [
        { filename: 'a', attrs: attrs('file', a) },
        { filename: 'b', attrs: attrs('file', b) }
      ])
    )
    sftp.fastGet.mockImplementationOnce((_remote, _local, done) => {
      vi.setSystemTime(1200)
      done(null)
    })
    const history: AgentSshSyncState[] = []
    const off = subscribeAgentSshSyncState((states) => history.push(...states))
    try {
      expect(await pullAgentSshSync(id)).toMatchObject({ downloaded: 2, errors: [] })
    } finally {
      off()
    }
    expect(history.at(0)?.progress).toMatchObject({ phase: 'scanning', totalFiles: 0 })
    expect(history.at(1)?.progress).toMatchObject({
      phase: 'transferring',
      totalFiles: 2,
      totalBytes: a + b
    })
    expect(history.find((state) => state.progress?.currentFile === 'b')?.progress).toMatchObject({
      completedFiles: 1,
      completedBytes: a,
      estimatedRemainingMs: eta
    })
    expect(history.at(-2)?.progress).toMatchObject({ completedFiles: 2, estimatedRemainingMs: 0 })
    expect(history.at(-1)?.syncing).toBe(false)
    expect(history.at(-1)?.progress).toBeUndefined()
  })
  it('persists profiles and pushes nested files while skipping ignored paths', async () => {
    const id = await profile()
    await mkdir(join(root, 'src'))
    await mkdir(join(root, '.git'))
    await writeFile(join(root, '.git', 'config'), 'ignored')
    await writeFile(join(root, 'cache.tmp'), 'ignored')
    const local = join(root, 'src', 'index.ts')
    await writeFile(local, 'source')
    expect(await pushAgentSshSync(id)).toMatchObject({ uploaded: 1, skipped: 2, errors: [] })
    expect(sftp.fastPut).toHaveBeenCalledWith(local, '/work/src/index.ts', expect.any(Function))
    const file = join(directory, 'agent-ssh-sync.json')
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject([{ id, localRoot: root }])
    await removeAgentSshSyncProfile(id)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
  })
  it('pulls safely and suppresses watcher feedback for two seconds', async () => {
    vi.useFakeTimers()
    const id = await profile(true)
    const path = join(root, 'src', 'index.ts')
    expect(await pullAgentSshSync(id)).toMatchObject({ downloaded: 1, skipped: 3, errors: [] })
    expect(await readFile(path, 'utf8')).toBe('downloaded')
    expect(sftp.fastGet).toHaveBeenCalledOnce()
    notify(null, [{ path, type: 'create' }])
    await flush()
    expect(sftp.fastPut).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    notify(null, [
      { path, type: 'update' },
      { path, type: 'update' }
    ])
    await flush()
    expect(sftp.fastPut).toHaveBeenCalledOnce()
  })
  it('respects pause, stop and the default remote deletion guard', async () => {
    vi.useFakeTimers()
    const id = await profile()
    await startAgentSshSyncWatch(id)
    const path = join(root, 'notes')
    await writeFile(path, 'notes')
    notify(null, [{ path, type: 'delete' }])
    await flush()
    expect(sftp.unlink).not.toHaveBeenCalled()
    await setAgentSshSyncPaused(id, true)
    notify(null, [{ path, type: 'update' }])
    await flush()
    await setAgentSshSyncPaused(id, false)
    notify(null, [{ path, type: 'update' }])
    await stopAgentSshSyncWatch(id)
    await flush()
    expect(sftp.fastPut).not.toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
  it('only unlinks remote files when explicitly enabled', async () => {
    vi.useFakeTimers()
    await profile(true, true)
    notify(null, [{ path: join(root, 'old.txt'), type: 'delete' }])
    await flush()
    expect(sftp.unlink).toHaveBeenCalledWith('/work/old.txt', expect.any(Function))
  })
})
