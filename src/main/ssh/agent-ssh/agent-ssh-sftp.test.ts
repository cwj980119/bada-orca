import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import {
  agentSshSettings,
  bindAgentSshProfile,
  listAgentSsh,
  lookupAgentSsh
} from './agent-ssh-registry'
import { openAgentSshShell } from './agent-ssh-session'
import {
  MAX_SFTP_PREVIEW_BYTES,
  MAX_SFTP_WRITE_BYTES,
  downloadAgentSshSftpFile,
  listAgentSshSftp,
  mkdirAgentSshSftp,
  readAgentSshSftpFile,
  removeAgentSshSftp,
  uploadAgentSshSftpFile,
  writeAgentSshSftpFile
} from './agent-ssh-sftp'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))

const hostKey = Buffer.from('server-key')
const endpoint = {
  name: 'build',
  host: 'build.example.test',
  port: 22,
  username: 'alice',
  fingerprint: `SHA256:${createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`
}
const entry: AgentSshRegistration = {
  ...endpoint,
  auth: { type: 'password', password: 'test-password' },
  allowAgentExec: false
}
const store = {
  isEncryptionAvailable: () => true,
  describeSealing: () => ({ kind: 'os-keychain' }),
  encryptString: (value: string) => Buffer.from(`sealed:${value}`),
  decryptString: (value: Buffer) => value.toString().slice(7)
}
type Done = (error: Error | null) => void
type Reply<T> = (error: Error | null, value: T) => void
function attrs(mode: number, size = 12) {
  return {
    mode,
    size,
    mtime: 1700000000,
    isDirectory: () => mode === 0o40755,
    isFile: () => mode === 0o100644,
    isSymbolicLink: () => mode === 0o120777
  }
}
const files = [
  { filename: 'Zebra', attrs: attrs(0o100644) },
  { filename: 'work', attrs: attrs(0o40755) },
  { filename: 'alpha', attrs: attrs(0o100644) },
  { filename: 'Link', attrs: attrs(0o120777) },
  { filename: 'Docs', attrs: attrs(0o40755) }
]
let bytes: Buffer
function finish(_path: string, callback: Done): void {
  callback(null)
}
function transfer(_source: string, _destination: string, callback: Done): void {
  callback(null)
}
function makeSftp() {
  return Object.assign(new EventEmitter(), {
    end: vi.fn(),
    realpath: vi.fn((path: string, cb: Reply<string>) =>
      cb(null, path === '.' ? '/home/alice' : path)
    ),
    readdir: vi.fn((_path: string, cb: Reply<typeof files>) => cb(null, files)),
    stat: vi.fn((_path: string, cb: Reply<ReturnType<typeof attrs>>) => {
      cb(null, attrs(0o100644, bytes.length))
    }),
    open: vi.fn((_path: string, _flags: string, cb: Reply<Buffer>) => cb(null, Buffer.from('fd'))),
    read: vi.fn(
      (
        _handle: Buffer,
        buffer: Buffer,
        offset: number,
        length: number,
        position: number,
        cb: (error: null, count: number, data: Buffer, position: number) => void
      ) => {
        const count = bytes.copy(buffer, offset, position, position + length)
        cb(null, count, buffer.subarray(offset, offset + count), position)
      }
    ),
    close: vi.fn((_handle: Buffer, cb: Done) => cb(null)),
    createReadStream: vi.fn((_path: string, options: { start?: number; end?: number } = {}) => {
      const end = options.end === undefined ? bytes.length : options.end + 1
      return Readable.from([bytes.subarray(options.start ?? 0, end)])
    }),
    writeFile: vi.fn((_path: string, _data: Buffer | string, cb: Done) => cb(null)),
    mkdir: vi.fn(finish),
    unlink: vi.fn(finish),
    rmdir: vi.fn(finish),
    fastPut: vi.fn(transfer),
    fastGet: vi.fn(transfer)
  })
}
class FakeChannel extends EventEmitter {
  stderr = Object.assign(new EventEmitter(), { resume: vi.fn() })
  write = vi.fn()
  close = vi.fn()
  end = vi.fn()
  destroy = vi.fn()
}
let sftp: ReturnType<typeof makeSftp>
let channel: FakeChannel
const destroy = vi.fn()
class FakeClient extends EventEmitter {
  destroy = destroy
  end = destroy
  connect(config: { hostVerifier: (key: Buffer) => boolean }): void {
    if (config.hostVerifier(hostKey)) {
      this.emit('ready')
    }
  }
  sftp(callback: Reply<typeof sftp>): void {
    callback(null, sftp)
  }
  shell(_options: unknown, callback: Reply<FakeChannel>): void {
    callback(null, channel)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  bytes = Buffer.from('hello 한글\n')
  sftp = makeSftp()
  channel = new FakeChannel()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Agent SSH SFTP', () => {
  it('resolves the home directory and sorts directories first, ignoring case', async () => {
    const result = await listAgentSshSftp(entry)
    expect(sftp.realpath).toHaveBeenCalledWith('.', expect.any(Function))
    expect(result.cwd).toBe('/home/alice')
    expect(result.entries.map(({ name, kind, path }) => [name, kind, path])).toEqual([
      ['Docs', 'directory', '/home/alice/Docs'],
      ['work', 'directory', '/home/alice/work'],
      ['alpha', 'file', '/home/alice/alpha'],
      ['Link', 'symlink', '/home/alice/Link'],
      ['Zebra', 'file', '/home/alice/Zebra']
    ])
    expect(destroy).toHaveBeenCalledOnce()
  })
  it('reads UTF-8 text and reports its byte size', async () => {
    await expect(readAgentSshSftpFile(entry, '/notes')).resolves.toEqual({
      path: '/notes',
      content: 'hello 한글\n',
      size: bytes.length,
      truncated: false,
      binary: false
    })
    expect(destroy).toHaveBeenCalledOnce()
  })
  it('detects an embedded NUL byte', async () => {
    bytes = Buffer.from([65, 0, 66])
    expect(await readAgentSshSftpFile(entry, '/data')).toMatchObject({
      binary: true,
      size: 3,
      truncated: false
    })
  })
  it('limits the preview while retaining the full file size', async () => {
    expect(MAX_SFTP_PREVIEW_BYTES).toBe(512 * 1024)
    bytes = Buffer.alloc(MAX_SFTP_PREVIEW_BYTES + 1, 97)
    bytes[MAX_SFTP_PREVIEW_BYTES] = 0
    const result = await readAgentSshSftpFile(entry, '/large')
    expect(result).toMatchObject({ truncated: true, binary: false, size: bytes.length })
    expect(result.content).toBe('a'.repeat(MAX_SFTP_PREVIEW_BYTES))
  })
  it('accepts the write limit and rejects excess UTF-8 bytes before writing', async () => {
    expect(MAX_SFTP_WRITE_BYTES).toBe(2 * 1024 * 1024)
    const content = 'é'.repeat(MAX_SFTP_WRITE_BYTES / 2)
    await writeAgentSshSftpFile(entry, '/notes', content)
    expect(sftp.writeFile.mock.calls.at(0)?.[0]).toBe('/notes')
    expect(sftp.writeFile.mock.calls.at(0)?.[1].toString()).toBe(content)
    await expect(writeAgentSshSftpFile(entry, '/notes', `${content}x`)).rejects.toThrow()
    expect(sftp.writeFile).toHaveBeenCalledOnce()
  })
  it('creates directories and selects the correct removal operation', async () => {
    await mkdirAgentSshSftp(entry, '/work')
    await removeAgentSshSftp(entry, '/work/file', 'file')
    await removeAgentSshSftp(entry, '/work', 'directory')
    expect(sftp.mkdir).toHaveBeenCalledWith('/work', expect.any(Function))
    expect(sftp.unlink).toHaveBeenCalledWith('/work/file', expect.any(Function))
    expect(sftp.rmdir).toHaveBeenCalledWith('/work', expect.any(Function))
    expect(destroy).toHaveBeenCalledTimes(3)
  })
  it('uploads by basename and downloads to the selected local path', async () => {
    const local = join(tmpdir(), 'notes.txt')
    const remote = '/home/alice/notes.txt'
    await expect(uploadAgentSshSftpFile(entry, local, '/home/alice')).resolves.toEqual({
      uploadedPath: remote
    })
    expect(sftp.fastPut).toHaveBeenCalledWith(local, remote, expect.any(Function))
    await expect(downloadAgentSshSftpFile(entry, remote, local)).resolves.toEqual({
      savedPath: local
    })
    expect(sftp.fastGet).toHaveBeenCalledWith(remote, local, expect.any(Function))
    expect(destroy).toHaveBeenCalledTimes(2)
  })
  it('closes the client when an operation fails', async () => {
    sftp.unlink.mockImplementationOnce((_path, cb) => cb(new Error('Permission denied')))
    await expect(removeAgentSshSftp(entry, '/file', 'file')).rejects.toThrow()
    expect(destroy).toHaveBeenCalledOnce()
  })
})

describe('Agent SSH startup command', () => {
  it('persists, preserves, replaces and clears the command', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'agent-ssh-startup-'))
    try {
      bindAgentSshProfile(() => directory)
      Reflect.apply(setSecretStore, undefined, [store])
      const update = { ...endpoint, previousName: endpoint.name, allowAgentExec: false }
      await agentSshSettings.register({ ...entry, startupCommand: '  pwd  ' })
      expect(lookupAgentSsh(entry.name).startupCommand).toBe('pwd')
      await agentSshSettings.update(update)
      expect(listAgentSsh().at(0)?.startupCommand).toBe('pwd')
      await agentSshSettings.update({ ...update, startupCommand: '  cd /work  ' })
      expect(lookupAgentSsh(entry.name).startupCommand).toBe('cd /work')
      await agentSshSettings.update({ ...update, startupCommand: '' })
      expect(lookupAgentSsh(entry.name).startupCommand).toBeUndefined()
      expect(listAgentSsh().at(0)?.startupCommand).toBeUndefined()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  function openShell() {
    vi.useFakeTimers()
    return openAgentSshShell(
      { ...entry, startupCommand: '  pwd  ' },
      {
        cols: 80,
        rows: 24,
        onData: vi.fn(),
        onExit: vi.fn()
      }
    )
  }
  it('sends once on first data and ignores later data and the timer', async () => {
    const shell = await openShell()
    expect(channel.write).not.toHaveBeenCalled()
    channel.emit('data', Buffer.from('$ '))
    expect(channel.write).toHaveBeenCalledWith('pwd\n')
    channel.emit('data', Buffer.from('more'))
    await vi.advanceTimersByTimeAsync(400)
    expect(channel.write).toHaveBeenCalledOnce()
    shell.close()
  })
  it('sends once after 400 ms when the shell is silent', async () => {
    const shell = await openShell()
    await vi.advanceTimersByTimeAsync(399)
    expect(channel.write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(channel.write).toHaveBeenCalledWith('pwd\n')
    channel.emit('data', Buffer.from('$ '))
    expect(channel.write).toHaveBeenCalledOnce()
    shell.close()
  })
  it('does not send after the shell closes', async () => {
    const shell = await openShell()
    shell.close()
    channel.emit('data', Buffer.from('$ '))
    await vi.advanceTimersByTimeAsync(400)
    expect(channel.write).not.toHaveBeenCalled()
  })
})
