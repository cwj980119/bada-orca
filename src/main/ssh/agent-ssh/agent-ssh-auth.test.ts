import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectConfig } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import {
  agentSshSettings,
  bindAgentSshProfile,
  executeAgentSsh,
  listAgentSsh,
  listAgentSshForMcp,
  lookupAgentSsh
} from './agent-ssh-registry'
import { openAgentSshShell, runAgentSsh } from './agent-ssh-session'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))
vi.mock('../authentication/ssh-identity-file-read', () => ({
  readSshIdentityFile: vi.fn(async () => ({ contents: Buffer.from('private-key'), problem: null }))
}))
const hostKey = Buffer.from('server-key')
const endpoint = {
  name: 'build',
  host: 'build.example.test',
  port: 2222,
  username: 'alice',
  fingerprint: `SHA256:${createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`
}
const password = { type: 'password', password: 'secret-password' } as const
const privateKey = {
  type: 'privateKey',
  keyPath: '~/.ssh/id_ed25519',
  passphrase: 'secret-passphrase'
} as const
const registration = { ...endpoint, auth: password }
const update = { ...endpoint, previousName: endpoint.name }
const summary = { ...endpoint, authType: 'password', allowAgentExec: true }
const store = {
  isEncryptionAvailable: () => true,
  describeSealing: () => ({ kind: 'os-keychain' as const }),
  encryptString: (value: string) => Buffer.from(`sealed:${value}`),
  decryptString: (value: Buffer) => {
    if (!value.toString().startsWith('sealed:')) {
      throw new Error('Invalid ciphertext')
    }
    return value.toString().slice(7)
  }
}
class FakeChannel extends EventEmitter {
  stderr = Object.assign(new EventEmitter(), { resume: vi.fn() })
  write = vi.fn()
  setWindow = vi.fn()
  pause = vi.fn()
  resume = vi.fn()
  close = vi.fn()
  end = vi.fn()
  destroy = vi.fn()
}
type ExecCallback = (error: Error | null, channel: FakeChannel) => void
class FakeClient extends EventEmitter {
  config!: ConnectConfig
  channel = new FakeChannel()
  destroy = vi.fn(() => this.emit('close'))
  shell = vi.fn((_options: unknown, callback: (error: null, channel: FakeChannel) => void) => {
    callback(null, this.channel)
  })
  exec = vi.fn((_cmd: string, callback: ExecCallback) => {
    callback(null, this.channel)
    this.channel.emit('exit', 0)
    this.channel.emit('close')
  })
  connect(config: ConnectConfig): void {
    recordClient(this)
    this.config = config
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh2 passes raw host key Buffer to hostVerifier when hostHash is unset.
    const verify = config.hostVerifier as (key: Buffer) => boolean
    if (verify(hostKey)) {
      onVerified(this)
    }
  }
}
let client: FakeClient
function recordClient(instance: FakeClient): void {
  client = instance
}
let onVerified: (connection: FakeClient) => void
let tempDir: string
let registry: string
beforeEach(() => {
  vi.clearAllMocks()
  tempDir = mkdtempSync(join(tmpdir(), 'agent-ssh-'))
  registry = join(tempDir, 'agent-ssh.enc')
  bindAgentSshProfile(() => tempDir)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test secret store implements the exact subset of SecretStore used by agent-ssh-registry.
  setSecretStore(store as Parameters<typeof setSecretStore>[0])
  vi.stubEnv('SSH_AUTH_SOCK', '/tmp/test-agent.sock')
  onVerified = (connection) => connection.emit('ready')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('Agent SSH registry', () => {
  it('directs users selecting a .pub file to the matching private key', async () => {
    const auth = { ...privateKey, keyPath: '~/.ssh/id_ed25519.PUB' }
    const message = /public key \(\.pub\).*matching private key/i
    await expect(agentSshSettings.register({ ...endpoint, auth })).rejects.toThrow(message)
    await expect(agentSshSettings.update({ ...update, auth })).rejects.toThrow(message)
    expect(readSshIdentityFile).not.toHaveBeenCalled()
  })
  it('defaults legacy passwords to exec enabled and migrates auth on update', async () => {
    const legacy = [{ ...endpoint, password: password.password }]
    const encoded = store.encryptString(JSON.stringify(legacy)).toString('base64')
    writeFileSync(registry, encoded)
    expect(listAgentSsh()).toEqual([summary])
    expect(listAgentSshForMcp()).toEqual([summary])
    expect(lookupAgentSsh(endpoint.name)).toEqual(registration)
    expect(readFileSync(registry, 'utf8')).toBe(encoded)
    const summaries = await agentSshSettings.update({ ...update, name: 'build-v2' })
    expect(summaries).toEqual([{ ...summary, name: 'build-v2' }])
    expect(client.exec).toHaveBeenCalledWith('true', expect.any(Function))
    const encrypted = Buffer.from(readFileSync(registry, 'utf8'), 'base64')
    expect(JSON.parse(store.decryptString(encrypted))).toEqual([
      { ...registration, name: 'build-v2' }
    ])
    await expect(
      agentSshSettings.update({
        ...update,
        previousName: 'build-v2',
        name: 'build-v2',
        host: 'other.example.test'
      })
    ).rejects.toThrow(/re-enter the password/i)
  })
  it('keeps terminal-only servers private and skips exec until explicitly enabled', async () => {
    await agentSshSettings.register({ ...registration, allowAgentExec: false })
    expect(client.exec).not.toHaveBeenCalled()
    await agentSshSettings.test(endpoint.name)
    expect(client.exec).not.toHaveBeenCalled()
    await agentSshSettings.update(update)
    expect(client.exec).not.toHaveBeenCalled()
    expect(listAgentSsh()).toEqual([{ ...summary, allowAgentExec: false }])
    expect(listAgentSshForMcp()).toEqual([])
    await expect(executeAgentSsh(endpoint.name, 'pwd')).rejects.toThrow(
      'Agent command execution is disabled for this SSH server.'
    )
    await agentSshSettings.update({ ...update, allowAgentExec: true })
    expect(client.exec).toHaveBeenCalledWith('true', expect.any(Function))
    expect(listAgentSshForMcp()).toEqual([summary])
  })
  it('checks exec on register and test and explains how to handle refusal', async () => {
    await agentSshSettings.register(registration)
    expect(client.exec).toHaveBeenCalledWith('true', expect.any(Function))
    onVerified = (connection) => {
      connection.exec.mockImplementation((_cmd, cb) => cb(new Error('refused'), connection.channel))
      connection.emit('ready')
    }
    const message =
      'SSH login succeeded, but non-interactive command execution (exec) was refused. You can still save this server as terminal-only.'
    await expect(agentSshSettings.test(endpoint.name)).rejects.toThrow(message)
    expect(client.exec).toHaveBeenCalledWith('true', expect.any(Function))
    await expect(agentSshSettings.register({ ...registration, name: 'other' })).rejects.toThrow(
      message
    )
    expect(listAgentSsh()).toEqual([summary])
  })
  it('times out an unanswered exec request five seconds after login', async () => {
    vi.useFakeTimers()
    onVerified = (connection) => {
      connection.exec.mockImplementation(() => {})
      connection.emit('ready')
    }
    const check = expect(agentSshSettings.register(registration)).rejects.toThrow(
      /timed out.*terminal-only/
    )
    await vi.advanceTimersByTimeAsync(5000)
    await check
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it.each([
    [1, null],
    [0, 'TERM'],
    [null, null]
  ])('rejects exit %s with signal %s', async (code, signal) => {
    onVerified = (connection) => {
      connection.exec.mockImplementation((_cmd, cb) => {
        cb(null, connection.channel)
        connection.channel.emit('exit', code, signal)
        connection.channel.emit('close')
      })
      connection.emit('ready')
    }
    await expect(agentSshSettings.register(registration)).rejects.toThrow(
      /check failed.*terminal-only/
    )
  })
  it('retains the saved passphrase on request and redacts it from summaries', async () => {
    await agentSshSettings.register({ ...endpoint, auth: privateKey })
    const auth = { type: 'privateKey', keyPath: '~/.ssh/replacement' } as const
    const summaries = await agentSshSettings.update({ ...update, auth, keepSavedPassphrase: true })
    expect(client.config.passphrase).toBe(privateKey.passphrase)
    expect(lookupAgentSsh(endpoint.name).auth).toEqual({
      ...auth,
      passphrase: privateKey.passphrase
    })
    expect(summaries).toEqual([
      { ...summary, authType: 'privateKey', keyPath: auth.keyPath, hasPassphrase: true }
    ])
    expect(listAgentSsh()).toEqual(summaries)
    const replaced = await agentSshSettings.update({ ...update, auth: { type: 'agent' } })
    expect(replaced).toEqual([{ ...summary, authType: 'agent' }])
    expect(lookupAgentSsh(endpoint.name).auth).toEqual({ type: 'agent' })
  })
  it('rejects a rename that would overwrite another registration', async () => {
    await agentSshSettings.register(registration)
    await agentSshSettings.register({ ...registration, name: 'other' })
    await expect(agentSshSettings.update({ ...update, name: 'other' })).rejects.toThrow(
      /already registered/i
    )
    expect(listAgentSsh().map((entry) => entry.name)).toEqual(['build', 'other'])
  })
})

describe('Agent SSH authentication', () => {
  it('reads the expanded identity path and offers only public-key authentication', async () => {
    await runAgentSsh({ ...endpoint, auth: privateKey })
    expect(readSshIdentityFile).toHaveBeenCalledWith(join(homedir(), '.ssh', 'id_ed25519'))
    expect(client.config).toMatchObject({
      privateKey: Buffer.from('private-key'),
      passphrase: privateKey.passphrase,
      authHandler: ['publickey']
    })
  })
  it('uses the configured agent socket without reading a key file', async () => {
    await runAgentSsh({ ...endpoint, auth: { type: 'agent' } })
    expect(client.config).toMatchObject({ agent: '/tmp/test-agent.sock', authHandler: ['agent'] })
    expect(readSshIdentityFile).not.toHaveBeenCalled()
  })
  function challenge(
    connection: FakeClient,
    prompts: string[],
    finish: (answers: string[]) => void
  ) {
    connection.emit(
      'keyboard-interactive',
      'PAM',
      '',
      '',
      prompts.map((prompt) => ({ prompt, echo: false })),
      finish
    )
  }
  it('allows one PAM password prompt after host verification', async () => {
    const finish = vi.fn()
    onVerified = (connection) => {
      challenge(connection, ['Password: '], finish)
      connection.emit('ready')
    }
    await runAgentSsh(registration)
    expect(client.config).toMatchObject({
      password: password.password,
      tryKeyboard: true,
      authHandler: ['password', 'keyboard-interactive']
    })
    expect(finish.mock.calls).toEqual([[[password.password]]])
  })
  it.each([
    { kind: 'OTP', prompts: ['Verification code: '], repeat: false },
    { kind: 'multiple prompts', prompts: ['Password: ', 'OTP: '], repeat: false },
    { kind: 'repeated password', prompts: ['Password: '], repeat: true }
  ])(
    'rejects $kind without supplying a password to that challenge',
    async ({ prompts, repeat }) => {
      const finish = vi.fn()
      onVerified = (connection) => {
        if (repeat) {
          challenge(connection, ['Password: '], finish)
        }
        challenge(connection, prompts, finish)
      }
      await expect(runAgentSsh(registration)).rejects.toThrow(
        /keyboard-interactive challenge unsupported/i
      )
      expect(finish.mock.calls).toEqual(repeat ? [[[password.password]], [[]]] : [[[]]])
      expect(client.destroy).toHaveBeenCalledOnce()
    }
  )
  it('rejects a changed host key before authentication', async () => {
    onVerified = vi.fn()
    await expect(
      runAgentSsh({ ...registration, fingerprint: `SHA256:${'A'.repeat(43)}` })
    ).rejects.toThrow(/host key changed/i)
    expect(onVerified).not.toHaveBeenCalled()
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it('reports login errors without exposing the underlying error', async () => {
    onVerified = (connection) => connection.emit('error', new Error(password.password))
    await expect(runAgentSsh(registration)).rejects.toThrow(
      'SSH login failed. Check the server, username and password.'
    )
  })
})

describe('openAgentSshShell', () => {
  it('streams UTF-8, forwards terminal controls and finishes once on remote close', async () => {
    const onData = vi.fn()
    const onExit = vi.fn()
    const shell = await openAgentSshShell(registration, { cols: 80, rows: 24, onData, onExit })
    const { channel } = client
    expect(client.shell).toHaveBeenCalledWith(
      { term: 'xterm-256color', cols: 80, rows: 24 },
      expect.any(Function)
    )
    const bytes = Buffer.from('한')
    channel.emit('data', bytes.subarray(0, 1))
    channel.emit('data', bytes.subarray(1))
    expect(onData.mock.calls).toEqual([['한']])
    shell.write('pwd\r')
    shell.resize(120, 40)
    shell.pause()
    shell.resume()
    expect(channel.write).toHaveBeenCalledWith('pwd\r')
    expect(channel.setWindow).toHaveBeenCalledWith(40, 120, 0, 0)
    expect(channel.pause).toHaveBeenCalledOnce()
    expect(channel.resume).toHaveBeenCalledOnce()
    channel.emit('exit', 7)
    expect(onExit).not.toHaveBeenCalled()
    channel.emit('close')
    await shell.exited
    shell.close()
    shell.write('ignored')
    expect(channel.write).toHaveBeenCalledOnce()
    expect(onExit.mock.calls).toEqual([[{ exitCode: 7 }]])
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it('closes locally even without a channel close event', async () => {
    const onExit = vi.fn()
    const shell = await openAgentSshShell(registration, {
      cols: 80,
      rows: 24,
      onData: vi.fn(),
      onExit
    })
    shell.close()
    shell.close()
    await shell.exited
    expect(client.channel.close).toHaveBeenCalledOnce()
    expect(onExit.mock.calls).toEqual([[{ exitCode: 0 }]])
    expect(client.destroy).toHaveBeenCalledOnce()
  })
})
