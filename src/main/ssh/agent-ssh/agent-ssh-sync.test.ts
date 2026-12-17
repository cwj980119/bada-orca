import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import type {
  AgentSshSyncConflictPolicy,
  AgentSshSyncMode,
  AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { ensureAgentSshRemoteDir } from './agent-ssh-sftp'
import { evictAgentSshSftpPool, withPooledAgentSshSftp } from './agent-ssh-sftp-pool'
import {
  bindAgentSshSyncProfile,
  cancelAgentSshSync,
  disposeAllAgentSshSyncWatchers,
  listAgentSshSyncStates,
  previewAgentSshSync,
  pullAgentSshSync,
  pushAgentSshSync,
  readAgentSshSyncConflict,
  removeAgentSshSyncProfile,
  resolveAgentSshSyncConflictById,
  saveAgentSshSyncProfile,
  setAgentSshSyncAutoPull,
  setAgentSshSyncMode,
  setAgentSshSyncPaused,
  stopAgentSshSyncWatch,
  subscribeAgentSshSyncState
} from './agent-ssh-sync-service'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))
vi.mock('./agent-ssh-registry', () => ({ lookupAgentSsh: () => entry }))
vi.mock('@parcel/watcher', () => ({
  subscribe: (...args: [string, WatchCallback]) => subscribe(...args)
}))
type WatchCallback = (
  error: Error | null,
  events: { path: string; type: 'create' | 'update' | 'delete' }[]
) => void
type Done = (error: Error | null) => void
type Reply<T> = (error: Error | null, value: T) => void
type Options = Done | Record<string, unknown>
const hostKey = Buffer.from('sync-test-key')
const entry: AgentSshRegistration = {
  name: 'build',
  host: 'build.example.test',
  port: 22,
  username: 'alice',
  auth: { type: 'agent' },
  fingerprint: `SHA256:${createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`
}
const connect = vi.fn(),
  close = vi.fn(),
  unsubscribe = vi.fn(async () => undefined)
const subscribe = vi.fn(async (_root: string, callback: WatchCallback) => {
  notify = callback
  return { unsubscribe }
})
let notify: WatchCallback, directory: string, root: string, path: string
let sftp: ReturnType<typeof makeSftp>, remoteContent: string, remoteMtime: number
const attrs = (kind: 'file' | 'directory' | 'link', size = 10, mtime = 1000) => ({
  size,
  mtime,
  isDirectory: () => kind === 'directory',
  isFile: () => kind === 'file',
  isSymbolicLink: () => kind === 'link'
})
const transferDone = (options: Options, callback?: Done): Done =>
  typeof options === 'function' ? options : callback!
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
    utimes: vi.fn((_path: string, _a: number | Date, _m: number | Date, cb: Done) => cb(null)),
    fastPut: vi.fn((_local: string, _remote: string, opts: Options, cb?: Done) =>
      transferDone(opts, cb)(null)
    ),
    fastGet: vi.fn((_remote: string, local: string, opts: Options, cb?: Done) => {
      const done = transferDone(opts, cb)
      void writeFile(local, remoteContent).then(() => done(null), done)
    }),
    readdir: vi.fn((dir: string, cb: Reply<typeof remote>) => {
      const file = {
        filename: 'index.ts',
        attrs: attrs('file', Buffer.byteLength(remoteContent), remoteMtime)
      }
      cb(null, dir === '/work' ? remote : [file])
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
async function profile(autoUpload = false, deleteRemoteOnLocalDelete = false, autoPull?: boolean) {
  const states = await saveAgentSshSyncProfile({
    serverName: entry.name,
    localRoot: root,
    remoteRoot: '/work',
    autoUpload,
    deleteRemoteOnLocalDelete,
    ...(autoPull === undefined ? {} : { autoPull })
  })
  const state = states.at(0)
  if (!state) {
    throw new Error('Missing sync profile')
  }
  return state.profile.id
}
const current = async () => (await listAgentSshSyncStates()).at(0)
const realSetTimeout = globalThis.setTimeout
const fakeTimers = () =>
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
async function flush(ms = 250) {
  await vi.advanceTimersByTimeAsync(ms)
  await new Promise((resolve) => realSetTimeout(resolve, 25))
  await vi.waitFor(async () => expect((await current())?.syncing).toBe(false))
}
function blockDownload() {
  return new Promise<Done>((resolve) => {
    sftp.fastGet.mockImplementationOnce((_remote, _local, opts, cb) =>
      resolve(transferDone(opts, cb))
    )
  })
}
beforeEach(async () => {
  vi.clearAllMocks()
  remoteContent = 'downloaded'
  remoteMtime = 1000
  sftp = makeSftp()
  directory = await mkdtemp(join(tmpdir(), 'agent-sync-'))
  root = join(directory, 'local')
  path = join(root, 'src', 'index.ts')
  await mkdir(root)
  bindAgentSshSyncProfile(() => directory)
})
afterEach(async () => {
  await disposeAllAgentSshSyncWatchers()
  evictAgentSshSftpPool()
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})
describe('SSH SFTP pool', () => {
  const use = () => withPooledAgentSshSftp(entry, async (session) => session)
  it('shares concurrent connections and reconnects after explicit eviction', async () => {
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
    fakeTimers()
    let release = () => {}
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const busy = withPooledAgentSshSftp(entry, async () => blocked)
    await use()
    await vi.advanceTimersByTimeAsync(61000)
    expect(close).not.toHaveBeenCalled()
    release()
    await busy
    await vi.advanceTimersByTimeAsync(60000)
    expect(close).toHaveBeenCalled()
  })
  it('evicts closed channels and retries a failed cached session once', async () => {
    await use()
    sftp.emit('close')
    sftp = makeSftp()
    await use()
    expect(connect).toHaveBeenCalledTimes(2)
    const action = vi.fn(async () => 'ok').mockRejectedValueOnce(new Error('Session closed'))
    await expect(withPooledAgentSshSftp(entry, action)).resolves.toBe('ok')
    expect(action).toHaveBeenCalledTimes(2)
    expect(connect).toHaveBeenCalledTimes(3)
  })
  it('accepts a concurrent mkdir when a subsequent stat confirms a directory', async () => {
    sftp.stat.mockImplementationOnce((_p, cb) =>
      cb(Object.assign(new Error('No such file'), { code: 2 }), attrs('directory'))
    )
    sftp.mkdir.mockImplementationOnce((_p, cb) =>
      cb(Object.assign(new Error('Already exists'), { code: 'EEXIST' }))
    )
    await withPooledAgentSshSftp(entry, (session) => ensureAgentSshRemoteDir(session, '/work'))
    expect(sftp.mkdir).toHaveBeenCalledWith('/work', expect.any(Function))
    expect(sftp.stat).toHaveBeenCalled()
  })
})
describe('SSH sync transfers', () => {
  it('lists live progress immediately while fastGet is blocked', async () => {
    const id = await profile(),
      entered = blockDownload(),
      pull = pullAgentSshSync(id),
      release = await entered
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
    sftp.readdir.mockImplementationOnce((_dir, cb) =>
      cb(null, [
        { filename: 'a', attrs: attrs('file', a) },
        { filename: 'b', attrs: attrs('file', b) }
      ])
    )
    let markADone!: () => void
    const aDone = new Promise<void>((resolve) => {
      markADone = resolve
    })
    const gateB = new Promise<Done>((resolve) => {
      sftp.fastGet.mockImplementation((remotePath, local, opts, cb) => {
        const done = transferDone(opts, cb)
        if (remotePath.endsWith('/a')) {
          void writeFile(local, 'a').then(() => {
            vi.setSystemTime(1200)
            done(null)
            markADone()
          }, done)
        } else {
          void writeFile(local, 'b').then(() => resolve(done), done)
        }
      })
    })
    const history: AgentSshSyncState[] = []
    const off = subscribeAgentSshSyncState((states) => history.push(...states))
    try {
      const pull = pullAgentSshSync(id),
        releaseB = await gateB
      await aDone
      await new Promise((resolve) => setTimeout(resolve, 10))
      releaseB(null)
      expect(await pull).toMatchObject({ downloaded: 2, errors: [] })
    } finally {
      off()
    }
    expect(history.at(0)?.progress).toMatchObject({ phase: 'scanning', totalFiles: 0 })
    expect(history.at(1)?.progress).toMatchObject({
      phase: 'transferring',
      totalFiles: 2,
      totalBytes: a + b
    })
    expect(history.find((state) => state.progress?.completedFiles === 1)?.progress).toMatchObject({
      completedFiles: 1,
      completedBytes: a,
      estimatedRemainingMs: eta
    })
    expect(history.at(-2)?.progress).toMatchObject({ completedFiles: 2, estimatedRemainingMs: 0 })
    expect(history.at(-1)).toMatchObject({ syncing: false })
    expect(history.at(-1)?.progress).toBeUndefined()
  })
  it('persists profiles and pushes nested files while skipping ignored paths', async () => {
    const id = await profile(),
      file = join(directory, 'agent-ssh-sync.json')
    await Promise.all(['src', '.git'].map((name) => mkdir(join(root, name))))
    await Promise.all([
      writeFile(join(root, '.git', 'config'), 'ignored'),
      writeFile(join(root, 'cache.tmp'), 'ignored'),
      writeFile(path, 'source')
    ])
    expect(await pushAgentSshSync(id)).toMatchObject({ uploaded: 1, skipped: 2, errors: [] })
    expect(sftp.fastPut).toHaveBeenCalledWith(
      path,
      '/work/src/index.ts',
      expect.any(Object),
      expect.any(Function)
    )
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject([{ id, localRoot: root }])
    await removeAgentSshSyncProfile(id)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
  })
  it('pushes only files matching includePatterns', async () => {
    const [state] = await saveAgentSshSyncProfile({
      serverName: entry.name,
      localRoot: root,
      remoteRoot: '/work',
      syncMode: 'manual',
      includePatterns: ['*.ts']
    })
    const source = join(root, 'a.ts')
    await writeFile(source, 'source')
    await writeFile(join(root, 'b.txt'), 'excluded')
    expect(await pushAgentSshSync(state.profile.id)).toMatchObject({ uploaded: 1, errors: [] })
    expect(sftp.fastPut.mock.calls.map(([local, target]) => [local, target])).toEqual([
      [source, '/work/a.ts']
    ])
  })
  it('previews new and conflicting files and honors conflictStrategy skip', async () => {
    const id = await profile()
    await writeFile(join(root, 'new.txt'), 'brand-new')
    await writeFile(join(root, 'conflict.txt'), 'local-older')
    sftp.readdir.mockImplementation((_dir, cb) =>
      cb(null, [
        { filename: 'conflict.txt', attrs: attrs('file', 20, Math.floor(Date.now() / 1000) + 120) }
      ])
    )
    const preview = await previewAgentSshSync(id, 'up')
    expect(preview).toMatchObject({
      direction: 'up',
      toTransfer: 2,
      newCount: 1,
      updateCount: 0,
      unchangedCount: 0
    })
    expect(preview.conflicts.map((c) => c.relativePath)).toEqual(['conflict.txt'])
    expect(await pushAgentSshSync(id, { conflictStrategy: 'skip' })).toMatchObject({
      uploaded: 1,
      skipped: 1,
      errors: []
    })
  })
  it('cancels an active transfer cleanly', async () => {
    const id = await profile(),
      entered = blockDownload(),
      pull = pullAgentSshSync(id),
      release = await entered
    await cancelAgentSshSync(id)
    release(null)
    await pull
    expect((await current())?.syncing).toBe(false)
  })
  it.each(['manual', 'automatic'])('suppresses watcher feedback after a %s pull', async (mode) => {
    fakeTimers()
    const id = await profile(true)
    if (mode === 'manual') {
      expect(await pullAgentSshSync(id)).toMatchObject({ downloaded: 1, skipped: 3, errors: [] })
    } else {
      await flush(10000)
      expect(sftp.readdir).not.toHaveBeenCalled()
      await setAgentSshSyncAutoPull(id, true)
      await flush()
    }
    expect(await readFile(path, 'utf8')).toBe('downloaded')
    expect((await lstat(path)).mtimeMs).toBe(remoteMtime * 1000)
    expect(sftp.fastGet).toHaveBeenCalledOnce()
    notify(null, [{ path, type: 'create' }])
    await flush()
    expect(sftp.fastPut).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    notify(null, [{ path, type: 'update' }])
    await flush()
    expect(sftp.fastPut).not.toHaveBeenCalled()
    await writeFile(path, 'edited locally')
    notify(null, [{ path, type: 'update' }])
    await flush()
    expect(sftp.fastPut).toHaveBeenCalledOnce()
  })
  it('deletes only unchanged synced files when deleteLocalOnRemoteDelete is enabled', async () => {
    fakeTimers()
    const edited = join(root, 'src', 'edited.ts'),
      localOnly = join(root, 'local-only.txt')
    const files = ['index.ts', 'edited.ts'].map((filename) => ({
      filename,
      attrs: attrs('file', Buffer.byteLength(remoteContent), remoteMtime)
    }))
    sftp.readdir.mockImplementation((dir, cb) => cb(null, dir === '/work' ? remote : files))
    await saveAgentSshSyncProfile({
      serverName: entry.name,
      localRoot: root,
      remoteRoot: '/work',
      syncMode: 'pull-only',
      deleteLocalOnRemoteDelete: true
    })
    await flush()
    expect(await readFile(path, 'utf8')).toBe(remoteContent)
    expect(await readFile(edited, 'utf8')).toBe(remoteContent)
    await writeFile(localOnly, 'local only')
    await writeFile(edited, 'locally modified')
    await utimes(edited, 1010, 1010)
    files.length = 0
    await flush(5000)
    await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(localOnly, 'utf8')).toBe('local only')
    expect(await readFile(edited, 'utf8')).toBe('locally modified')
  })
  it('polls again after the configured 2000 ms interval in pull-only mode', async () => {
    fakeTimers()
    await saveAgentSshSyncProfile({
      serverName: entry.name,
      localRoot: root,
      remoteRoot: '/work',
      syncMode: 'pull-only',
      pollIntervalMs: 2000
    })
    await flush()
    expect(await readFile(path, 'utf8')).toBe(remoteContent)
    sftp.readdir.mockClear()
    await flush(2000)
    expect(sftp.readdir.mock.calls.map(([dir]) => dir)).toEqual(['/work', '/work/src'])
  })
  it.each<AgentSshSyncConflictPolicy>(['prefer-remote', 'prefer-local'])(
    'automatically resolves concurrent edits with conflictPolicy %s',
    async (conflictPolicy) => {
      fakeTimers()
      await saveAgentSshSyncProfile({
        serverName: entry.name,
        localRoot: root,
        remoteRoot: '/work',
        syncMode: 'bidirectional',
        conflictPolicy
      })
      await flush()
      expect(await readFile(path, 'utf8')).toBe(remoteContent)
      sftp.fastGet.mockClear()
      await writeFile(path, 'local edit')
      await utimes(path, 1010, 1010)
      remoteContent = 'new remote'
      remoteMtime = 1020
      await flush(5000)
      if (conflictPolicy === 'prefer-remote') {
        expect(sftp.fastGet).toHaveBeenCalledOnce()
        expect(sftp.fastPut).not.toHaveBeenCalled()
        expect(await readFile(path, 'utf8')).toBe(remoteContent)
      } else {
        expect(sftp.fastGet).not.toHaveBeenCalled()
        expect(sftp.fastPut.mock.calls.map(([local, target]) => [local, target])).toEqual([
          [path, '/work/src/index.ts']
        ])
        expect(await readFile(path, 'utf8')).toBe('local edit')
      }
      const state = await current()
      expect(state?.lastError).toBeUndefined()
      expect(state?.conflicts ?? []).toEqual([])
    }
  )
  it('protects local edits when both sides change after an automatic pull', async () => {
    fakeTimers()
    await profile(false, false, true)
    await flush()
    expect(await readFile(path, 'utf8')).toBe('downloaded')
    await writeFile(path, 'local edit')
    await utimes(path, 1010, 1010)
    remoteContent = 'new remote'
    remoteMtime = 1020
    await flush(5000)
    const conflict = 'Conflict: both local and remote changed; resolve via Pull/Push preview.'
    await vi.waitFor(async () => expect((await current())?.lastError).toContain(conflict))
    expect(JSON.stringify((await current())?.recentEvents)).toContain(conflict)
    expect(sftp.fastGet).toHaveBeenCalledOnce()
    expect(await readFile(path, 'utf8')).toBe('local edit')
  })
  it('respects pause, stop and the default remote deletion guard', async () => {
    fakeTimers()
    const id = await profile(true),
      notes = join(root, 'notes')
    await writeFile(notes, 'notes')
    notify(null, [{ path: notes, type: 'delete' }])
    await flush()
    expect(sftp.unlink).not.toHaveBeenCalled()
    await setAgentSshSyncPaused(id, true)
    notify(null, [{ path: notes, type: 'update' }])
    await flush()
    await setAgentSshSyncPaused(id, false)
    notify(null, [{ path: notes, type: 'update' }])
    await stopAgentSshSyncWatch(id)
    await flush()
    expect(sftp.fastPut).not.toHaveBeenCalled()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
  it('only unlinks remote files when explicitly enabled', async () => {
    fakeTimers()
    await profile(true, true)
    notify(null, [{ path: join(root, 'old.txt'), type: 'delete' }])
    await flush()
    expect(sftp.unlink).toHaveBeenCalledWith('/work/old.txt', expect.any(Function))
  })
  it('keeps a locally deleted upload absent across bidirectional polls until the remote changes', async () => {
    fakeTimers()
    const id = await profile(false, false, false)
    sftp.readdir.mockImplementationOnce((_dir, cb) => cb(null, []))
    await setAgentSshSyncMode(id, 'bidirectional')
    await flush()
    expect(sftp.readdir).toHaveBeenCalledOnce()
    await mkdir(join(root, 'src'))
    await writeFile(path, remoteContent)
    await utimes(path, remoteMtime, remoteMtime)
    notify(null, [{ path, type: 'create' }])
    await flush()
    expect(sftp.fastPut).toHaveBeenCalledWith(
      path,
      '/work/src/index.ts',
      expect.any(Object),
      expect.any(Function)
    )
    await rm(path)
    notify(null, [{ path, type: 'delete' }])
    await flush()
    for (let poll = 0; poll < 2; poll++) {
      sftp.readdir.mockClear()
      await flush(5100)
      expect(sftp.readdir).toHaveBeenCalledWith('/work/src', expect.any(Function))
      expect(sftp.fastGet).not.toHaveBeenCalled()
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    }
    expect(sftp.unlink).not.toHaveBeenCalled()
    expect(sftp.fastPut).toHaveBeenCalledOnce()
    remoteContent = 'changed remotely'
    remoteMtime += 10
    await flush(5100)
    expect(await readFile(path, 'utf8')).toBe(remoteContent)
    expect(sftp.fastGet).toHaveBeenCalledOnce()
  })
  it.each<AgentSshSyncMode>(['pull-only', 'bidirectional'])(
    'pulls new files immediately when activating %s',
    async (mode) => {
      fakeTimers()
      const id = await profile(false, false, false)
      await setAgentSshSyncMode(id, mode)
      await vi.advanceTimersByTimeAsync(149)
      expect(sftp.readdir).not.toHaveBeenCalled()
      await flush(1)
      expect(sftp.fastGet).toHaveBeenCalledOnce()
      expect(await readFile(path, 'utf8')).toBe(remoteContent)
    }
  )
  it('reconfigures watchers and polling across all sync modes and persists derived flags', async () => {
    fakeTimers()
    const id = await profile(false, false, false)
    async function switchTo(syncMode: AgentSshSyncMode, autoUpload: boolean, autoPull: boolean) {
      const expected = { id, syncMode, autoUpload, autoPull }
      expect((await setAgentSshSyncMode(id, syncMode)).at(0)?.profile).toMatchObject(expected)
      expect(
        JSON.parse(await readFile(join(directory, 'agent-ssh-sync.json'), 'utf8'))
      ).toMatchObject([expected])
      expect(subscribe.mock.calls.length - unsubscribe.mock.calls.length).toBe(Number(autoUpload))
      sftp.readdir.mockClear()
      await flush(autoPull ? 250 : 5500)
      expect(sftp.readdir.mock.calls.length > 0).toBe(autoPull)
    }
    await switchTo('upload-only', true, false)
    await switchTo('pull-only', false, true)
    await switchTo('bidirectional', true, true)
    await switchTo('manual', false, false)
    await switchTo('bidirectional', true, true)
    await switchTo('upload-only', true, false)
  })
  it('caches remote directories, passes fileSize, and uploads with high concurrency', async () => {
    const id = await profile()
    const dirs = ['src/a/b', 'src/a/c', 'src/d/e', 'src/d/f']
    for (const dir of dirs) {
      await mkdir(join(root, dir), { recursive: true })
      await Promise.all(
        [0, 1, 2, 3].map((i) => writeFile(join(root, dir, `f${i}.ts`), `export const n = ${i}`))
      )
    }
    sftp.readdir.mockImplementation((_dir, cb) => cb(null, []))
    let inFlight = 0
    let peak = 0
    const seenSizes: unknown[] = []
    sftp.fastPut.mockImplementation((_local, _remote, opts, cb) => {
      const done = transferDone(opts, cb)
      if (typeof opts === 'object') {
        seenSizes.push(opts.fileSize)
      }
      inFlight++
      peak = Math.max(peak, inFlight)
      setTimeout(() => {
        inFlight--
        done(null)
      }, 15)
    })
    const result = await pushAgentSshSync(id)
    expect(result).toMatchObject({ uploaded: 16, errors: [] })
    expect(peak).toBeGreaterThan(4)
    expect(seenSizes.every((size) => typeof size === 'number' && size > 0)).toBe(true)
    // 4 nested dirs share /work, /work/src, /work/src/a, /work/src/d -> <= 8 unique segments, not 16 * 4
    expect(sftp.stat.mock.calls.length).toBeLessThanOrEqual(8)
  })
  it('scans remote dirs and auto-pulls files in parallel while preserving remote mtimes', async () => {
    const id = await profile(false, false, false)
    const dirs = ['a', 'b', 'c', 'd']
    let readdirActive = 0
    let readdirPeak = 0
    sftp.readdir.mockImplementation((dir, cb) => {
      readdirActive++
      readdirPeak = Math.max(readdirPeak, readdirActive)
      setTimeout(() => {
        readdirActive--
        if (dir === '/work') {
          cb(
            null,
            dirs.map((name) => ({ filename: name, attrs: attrs('directory') }))
          )
        } else {
          cb(
            null,
            [0, 1, 2, 3].map((i) => ({
              filename: `f${i}.ts`,
              attrs: attrs('file', Buffer.byteLength(remoteContent), 1_700_000_000 + i)
            }))
          )
        }
      }, 15)
    })
    let getActive = 0
    let getPeak = 0
    const getSizes: unknown[] = []
    sftp.fastGet.mockImplementation((_remote, local, opts, cb) => {
      const done = transferDone(opts, cb)
      if (typeof opts === 'object') {
        getSizes.push(opts.fileSize)
      }
      getActive++
      getPeak = Math.max(getPeak, getActive)
      setTimeout(() => {
        void writeFile(local, remoteContent).then(() => {
          getActive--
          done(null)
        }, done)
      }, 15)
    })
    await setAgentSshSyncMode(id, 'pull-only')
    await vi.waitFor(() => expect(sftp.fastGet).toHaveBeenCalledTimes(16), { timeout: 5000 })
    await vi.waitFor(async () => expect((await current())?.syncing).toBe(false))
    expect(readdirPeak).toBeGreaterThan(1)
    expect(getPeak).toBeGreaterThan(1)
    expect(getSizes.every((size) => size === Buffer.byteLength(remoteContent))).toBe(true)
    expect((await lstat(join(root, 'a', 'f2.ts'))).mtimeMs).toBe((1_700_000_000 + 2) * 1000)
  })
  it('batches burst local watch changes into concurrent uploads', async () => {
    fakeTimers()
    await profile(true)
    const files: string[] = []
    for (let i = 0; i < 8; i++) {
      const file = join(root, `burst-${i}.ts`)
      await writeFile(file, `content-${i}`)
      files.push(file)
    }
    let active = 0
    let peak = 0
    sftp.fastPut.mockImplementation((_local, _remote, opts, cb) => {
      const done = transferDone(opts, cb)
      active++
      peak = Math.max(peak, active)
      realSetTimeout(() => {
        active--
        done(null)
      }, 15)
    })
    notify(
      null,
      files.map((file) => ({ path: file, type: 'create' }))
    )
    await vi.advanceTimersByTimeAsync(250)
    await vi.waitFor(() => expect(sftp.fastPut).toHaveBeenCalledTimes(8))
    await vi.waitFor(async () => expect((await current())?.syncing).toBe(false))
    expect(peak).toBeGreaterThan(1)
  })
  it('treats synced files as unchanged via baseline when remote utimes fails with clock skew', async () => {
    const id = await profile()
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(path, 'hello world')
    const skewedRemoteMtime = Math.floor(Date.now() / 1000) + 120
    sftp.readdir.mockImplementation((_dir, cb) => cb(null, []))
    sftp.utimes.mockImplementationOnce((_p, _a, _m, cb) => cb(new Error('Permission denied')))
    Object.assign(sftp, {
      lstat: vi.fn((_p: string, cb: Reply<ReturnType<typeof attrs>>) =>
        cb(null, attrs('file', Buffer.byteLength('hello world'), skewedRemoteMtime))
      )
    })
    expect(await pushAgentSshSync(id)).toMatchObject({ uploaded: 1, errors: [] })
    sftp.readdir.mockImplementation((dir, cb) =>
      cb(
        null,
        dir === '/work'
          ? [{ filename: 'src', attrs: attrs('directory') }]
          : [
              {
                filename: 'index.ts',
                attrs: attrs('file', Buffer.byteLength('hello world'), skewedRemoteMtime)
              }
            ]
      )
    )
    expect(await previewAgentSshSync(id, 'up')).toMatchObject({ toTransfer: 0, unchangedCount: 1 })
    expect(await previewAgentSshSync(id, 'down')).toMatchObject({
      toTransfer: 0,
      unchangedCount: 1
    })
  })
  it('uses optimistic watch upload with ENOENT mkdir fallback and keeps session alive while watching', async () => {
    fakeTimers()
    const id = await profile(true)
    const nested = join(root, 'deep', 'nested', 'file.ts')
    await mkdir(join(root, 'deep', 'nested'), { recursive: true })
    await writeFile(nested, 'v1')
    sftp.fastPut.mockImplementationOnce((_l, _r, opts, cb) =>
      transferDone(opts, cb)(Object.assign(new Error('No such file'), { code: 2 }))
    )
    notify(null, [{ path: nested, type: 'create' }])
    await flush()
    expect(sftp.fastPut).toHaveBeenCalledTimes(2)
    expect(sftp.stat).toHaveBeenCalled()
    sftp.stat.mockClear()
    await writeFile(nested, 'v2-updated')
    await utimes(nested, 2000, 2000)
    notify(null, [{ path: nested, type: 'update' }])
    await flush()
    expect(sftp.fastPut).toHaveBeenCalledTimes(3)
    expect(sftp.stat).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(close).not.toHaveBeenCalled()
    await stopAgentSshSyncWatch(id)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(close).toHaveBeenCalled()
  })
  it('reads conflict diff and resolves conflicts via keep-both and local', async () => {
    fakeTimers()
    const id = await profile(false, false, true)
    await flush()
    await writeFile(path, 'local line')
    await utimes(path, 1010, 1010)
    remoteContent = 'remote line'
    remoteMtime = 1020
    await flush(5000)
    await vi.waitFor(async () => expect((await current())?.conflicts).toEqual(['src/index.ts']))
    const remoteBuf = Buffer.from(remoteContent, 'utf8')
    Object.assign(sftp, {
      stat: vi.fn((_p: string, cb: Reply<ReturnType<typeof attrs>>) =>
        cb(null, attrs('file', remoteBuf.length, remoteMtime))
      ),
      open: vi.fn((_p: string, _f: string, cb: Reply<Buffer>) => cb(null, Buffer.from('h'))),
      read: vi.fn(
        (_h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Reply<number>) => {
          const slice = remoteBuf.subarray(pos, pos + len)
          slice.copy(buf, off)
          cb(null, slice.length)
        }
      ),
      close: vi.fn((_h: Buffer, cb: Done) => cb(null))
    })
    expect(await readAgentSshSyncConflict(id, 'src/index.ts')).toMatchObject({
      relativePath: 'src/index.ts',
      localContent: 'local line',
      remoteContent: 'remote line',
      binary: false,
      truncated: false
    })
    expect(
      (await resolveAgentSshSyncConflictById(id, 'src/index.ts', 'keep-both')).at(0)?.conflicts
    ).toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe('local line')
    expect(
      (await resolveAgentSshSyncConflictById(id, 'src/index.ts', 'local')).at(0)?.conflicts
    ).toBeUndefined()
    expect(sftp.fastPut).toHaveBeenCalled()
  })
})
