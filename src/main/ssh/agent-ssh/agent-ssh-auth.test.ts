import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectConfig } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import {
  agentSshSettings,
  bindAgentSshProfile,
  executeAgentSsh,
  listAgentSsh,
  listAgentSshForMcp,
  lookupAgentSsh
} from './agent-ssh-registry'
import {
  connectAgentSshSession,
  openAgentSshShell,
  readAgentHostKey,
  READY_TIMEOUT,
  runAgentSsh
} from './agent-ssh-session'
import {
  clearLegacySshAlgorithmCache,
  formatSshConnectError,
  isHandshakeAlgorithmMismatch,
  LEGACY_COMPAT_ALGORITHMS
} from './agent-ssh-connect-errors'

vi.mock('../authentication/ssh2-module-load', () => ({ loadSsh2: () => ({ Client: FakeClient }) }))
vi.mock('../authentication/ssh-identity-file-read', () => ({
  readSshIdentityFile: vi.fn(async () => ({ contents: Buffer.from('private-key'), problem: null }))
}))
vi.mock('../../../shared/secure-storage/secret-store', () => ({ getSecretStore: () => store }))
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
  shell = vi.fn((_options: unknown, callback: (error: null, channel: FakeChannel) => void) =>
    callback(null, this.channel)
  )
  exec = vi.fn((_cmd: string, callback: ExecCallback) => {
    callback(null, this.channel)
    this.channel.emit('exit', 0)
    this.channel.emit('close')
  })
  connect(config: ConnectConfig): void {
    recordClient(this)
    attempts.push(this)
    this.config = config
    if (beforeVerification(this)) {
      return
    }
    const verify = config.hostVerifier
    if (!verify || config.hostHash) {
      throw new Error('Expected a raw host key verifier')
    }
    if (Reflect.apply(verify, undefined, [hostKey])) {
      onVerified(this)
    } else {
      this.emit('error', new Error('Handshake failed after host verification'))
      this.emit('close')
    }
  }
}
let client: FakeClient
function recordClient(instance: FakeClient): void {
  client = instance
}
const attempts: FakeClient[] = []
let beforeVerification: (connection: FakeClient) => boolean
let onVerified: (connection: FakeClient) => void
let tempDir: string
let registry: string
beforeEach(() => {
  clearLegacySshAlgorithmCache()
  vi.clearAllMocks()
  attempts.length = 0
  beforeVerification = () => false
  tempDir = mkdtempSync(join(tmpdir(), 'agent-ssh-'))
  registry = join(tempDir, 'agent-ssh.enc')
  bindAgentSshProfile(() => tempDir)
  vi.stubEnv('SSH_AUTH_SOCK', '/tmp/test-agent.sock')
  onVerified = (connection) => connection.emit('ready')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(tempDir, { recursive: true, force: true })
})

describe('Agent SSH connection diagnostics', () => {
  const refused =
    'Connection refused at build.example.test:2222. Check that SSH is running and the port is correct.'
  const timedOut =
    'Connection timed out reaching build.example.test:2222. Check network, VPN, or firewall rules.'
  const unresolved =
    'Could not resolve host "build.example.test". Check the IP/hostname or import from ~/.ssh/config.'
  const blocked =
    'Host "build.example.test" is blocked by the intranet allowlist. Add it to Internal servers in Intranet settings.'
  function emitFailure(connection: FakeClient, error: Error): boolean {
    connection.emit('error', error)
    connection.emit('close')
    return true
  }
  const mismatch = () =>
    Object.assign(
      new Error(`Handshake failed: no matching key exchange algorithm ${password.password}`),
      { level: 'client-handshake' }
    )
  const requireLegacy = (connection: FakeClient) =>
    connection.config.algorithms ? false : emitFailure(connection, mismatch())
  const connect = () =>
    connectAgentSshSession<string>(registration, READY_TIMEOUT, ({ complete }) =>
      complete('connected')
    )
  function checkRetry(): void {
    expect(attempts).toHaveLength(2)
    expect(attempts.at(0)?.config.algorithms).toBeUndefined()
    expect(attempts.at(0)?.destroy).toHaveBeenCalledOnce()
    expect(attempts.at(1)?.config.algorithms).toEqual(LEGACY_COMPAT_ALGORITHMS)
    expect(LEGACY_COMPAT_ALGORITHMS.kex).toContain('diffie-hellman-group1-sha1')
    expect(LEGACY_COMPAT_ALGORITHMS.serverHostKey).toContain('ssh-rsa')
    expect(LEGACY_COMPAT_ALGORITHMS.cipher).toContain('aes128-cbc')
  }
  it('caches legacy algorithm requirement so subsequent connections succeed on attempt 1', async () => {
    beforeVerification = requireLegacy
    await expect(connect()).resolves.toBe('connected')
    expect(attempts).toHaveLength(2)
    attempts.length = 0
    await expect(connect()).resolves.toBe('connected')
    expect(attempts).toHaveLength(1)
    expect(attempts.at(0)?.config.algorithms).toEqual(LEGACY_COMPAT_ALGORITHMS)
  })
  it.each([
    new Error('External socket connections are disabled by the intranet policy.'),
    new Error('Denied by the INTRANET ALLOWLIST.'),
    Object.assign(new Error('Socket blocked'), { code: 'ORCA_INTRANET_BLOCKED' })
  ])('reports intranet allowlist guidance during host key discovery for %s', async (error) => {
    beforeVerification = (connection) => emitFailure(connection, error)
    await expect(readAgentHostKey(endpoint)).rejects.toThrow(new Error(blocked))
    expect(attempts).toHaveLength(1)
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it.each([
    ['ENOTFOUND', unresolved],
    ['EAI_AGAIN', unresolved],
    ['ECONNREFUSED', refused],
    ['ETIMEDOUT', timedOut]
  ])('reports %s during host key discovery', async (code, message) => {
    beforeVerification = (connection) =>
      emitFailure(connection, Object.assign(new Error(password.password), { code }))
    await expect(readAgentHostKey(endpoint)).rejects.toThrow(new Error(message))
    expect(attempts).toHaveLength(1)
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it('reports a timeout when host key discovery receives no events', async () => {
    vi.useFakeTimers()
    beforeVerification = () => true
    const check = expect(readAgentHostKey(endpoint)).rejects.toThrow(new Error(timedOut))
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT)
    await check
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it('preserves the fingerprint when ssh2 rejects the discovery handshake', async () => {
    await expect(readAgentHostKey(endpoint)).resolves.toBe(endpoint.fingerprint)
    expect(attempts).toHaveLength(1)
    expect(client.destroy).toHaveBeenCalledOnce()
  })
  it.each(['discovery', 'session'])(
    'retries %s once with legacy algorithms and verifies the host key',
    async (kind) => {
      beforeVerification = requireLegacy
      const discovery = kind === 'discovery'
      await expect(discovery ? readAgentHostKey(endpoint) : connect()).resolves.toBe(
        discovery ? endpoint.fingerprint : 'connected'
      )
      checkRetry()
      expect(client.config.password).toBe(discovery ? undefined : password.password)
    }
  )
  it('reports connection refusal before authentication', async () => {
    beforeVerification = (connection) =>
      emitFailure(connection, Object.assign(new Error(password.password), { code: 'ECONNREFUSED' }))
    await expect(connect()).rejects.toThrow(new Error(refused))
    expect(attempts).toHaveLength(1)
  })
  it.each(['discovery', 'session'])(
    'limits %s to one retry and redacts handshake errors',
    async (kind) => {
      beforeVerification = (connection) => emitFailure(connection, mismatch())
      const request = kind === 'discovery' ? readAgentHostKey(endpoint) : connect()
      await expect(request).rejects.toThrow(
        new Error(
          'SSH handshake failed with build.example.test:2222 (no matching key exchange algorithm).'
        )
      )
      checkRetry()
    }
  )
  it.each(['client-handshake', 'client-authentication'])(
    'does not retry %s errors after verification',
    async (level) => {
      onVerified = (connection) => connection.emit('error', Object.assign(mismatch(), { level }))
      const expected =
        level === 'client-authentication'
          ? new Error('SSH login failed. Check the server, username and password.')
          : /SSH handshake failed with build.example.test:2222/
      await expect(connect()).rejects.toThrow(expected)
      expect(attempts).toHaveLength(1)
    }
  )
  it('classifies timeout levels, unreachable hosts, resets and unknown errors safely', () => {
    const format = (error: unknown) => formatSshConnectError(error, endpoint, 'fallback')
    expect(format({ level: 'client-timeout' })).toBe(timedOut)
    expect(format(new Error('Timed out while waiting'))).toBe(timedOut)
    for (const code of ['ENETUNREACH', 'EHOSTUNREACH']) {
      expect(format({ code })).toBe(
        'Host build.example.test:2222 is unreachable. Check your network or VPN connection.'
      )
    }
    for (const code of ['ECONNRESET', 'EPIPE']) {
      expect(format({ code })).toBe(
        'Connection reset by build.example.test:2222 during SSH handshake.'
      )
    }
    expect(format(new Error(password.password))).toBe('fallback')
    expect(format(null)).toBe('fallback')
    expect(isHandshakeAlgorithmMismatch(new Error('No matching cipher'))).toBe(true)
    expect(isHandshakeAlgorithmMismatch(new Error('Authentication failed'))).toBe(false)
  })
})

describe('Agent SSH registry', () => {
  const checkExec = () => expect(client.exec).toHaveBeenCalledWith('true', expect.any(Function))
  function configureExec(implementation: (_cmd: string, callback: ExecCallback) => void): void {
    onVerified = (connection) => {
      connection.exec.mockImplementation(implementation)
      connection.emit('ready')
    }
  }
  it('directs users selecting a .pub file to the matching private key', async () => {
    const auth = { ...privateKey, keyPath: '~/.ssh/id_ed25519.PUB' }
    const message = /public key \(\.pub\).*matching private key/i
    await expect(agentSshSettings.register({ ...endpoint, auth })).rejects.toThrow(message)
    await expect(agentSshSettings.update({ ...update, auth })).rejects.toThrow(message)
    expect(readSshIdentityFile).not.toHaveBeenCalled()
  })
  it('defaults legacy passwords to exec enabled and migrates auth on update', async () => {
    const encoded = store
      .encryptString(JSON.stringify([{ ...endpoint, password: password.password }]))
      .toString('base64')
    writeFileSync(registry, encoded)
    expect(listAgentSsh()).toEqual([summary])
    expect(listAgentSshForMcp()).toEqual([summary])
    expect(lookupAgentSsh(endpoint.name)).toEqual(registration)
    expect(readFileSync(registry, 'utf8')).toBe(encoded)
    expect(await agentSshSettings.update({ ...update, name: 'build-v2' })).toEqual([
      { ...summary, name: 'build-v2' }
    ])
    checkExec()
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
    checkExec()
    expect(listAgentSsh()).toEqual([summary])
  })
  it('checks exec on register and test and explains how to handle refusal', async () => {
    await agentSshSettings.register(registration)
    checkExec()
    configureExec((_cmd, cb) => cb(new Error('refused'), client.channel))
    const message =
      'SSH login succeeded, but non-interactive command execution (exec) was refused. You can still save this server as terminal-only.'
    await expect(agentSshSettings.test(endpoint.name)).rejects.toThrow(message)
    checkExec()
    await expect(agentSshSettings.register({ ...registration, name: 'other' })).rejects.toThrow(
      message
    )
    expect(listAgentSsh()).toEqual([summary])
  })
  it('times out an unanswered exec request five seconds after login', async () => {
    vi.useFakeTimers()
    configureExec(() => {})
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
    configureExec((_cmd, cb) => {
      cb(null, client.channel)
      client.channel.emit('exit', code, signal)
      client.channel.emit('close')
    })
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
    expect(await agentSshSettings.update({ ...update, auth: { type: 'agent' } })).toEqual([
      { ...summary, authType: 'agent' }
    ])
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
  ): void {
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
    expect(attempts).toHaveLength(1)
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
    const onData = vi.fn(),
      onExit = vi.fn()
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
