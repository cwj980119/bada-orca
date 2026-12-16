import { createHash } from 'node:crypto'
import type { Client, ConnectConfig } from 'ssh2'
import {
  agentSshKeyPath,
  type AgentSshAuth,
  type AgentSshEndpoint,
  type AgentSshRegistration,
  type AgentSshResult
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import { isKeyboardInteractivePasswordPrompt } from '../authentication/ssh-keyboard-interactive'
import { loadSsh2 } from '../authentication/ssh2-module-load'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'

const OUTPUT_LIMIT = 256 * 1024
export const READY_TIMEOUT = 15000
export type { AgentSshShellHandle, AgentSshShellOptions } from './agent-ssh-shell'
export { openAgentSshShell, verifyAgentSshExec } from './agent-ssh-shell'

async function authentication(auth: AgentSshAuth): Promise<ConnectConfig> {
  switch (auth.type) {
    case 'password':
      return {
        password: auth.password,
        tryKeyboard: true,
        authHandler: ['password', 'keyboard-interactive']
      }
    case 'privateKey': {
      const parsed = agentSshKeyPath.safeParse(auth.keyPath)
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message ?? 'Invalid SSH private key path.')
      }
      const file = await readSshIdentityFile(resolveSshConfigHomePath(parsed.data))
      if (file.contents === null) {
        throw new Error(
          file.problem === null
            ? 'SSH private key file was not found.'
            : 'SSH private key file could not be read. Check its permissions, type and size.'
        )
      }
      if (!file.contents.length) {
        throw new Error('SSH private key file is empty.')
      }
      return {
        privateKey: file.contents,
        passphrase: auth.passphrase || undefined,
        authHandler: ['publickey']
      }
    }
    case 'agent': {
      const socket =
        process.env.SSH_AUTH_SOCK ||
        (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined)
      if (!socket) {
        throw new Error('SSH agent unavailable. Start an SSH agent and set SSH_AUTH_SOCK.')
      }
      return { agent: socket, authHandler: ['agent'] }
    }
  }
}
function fingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}
function loginError(auth: AgentSshAuth): string {
  switch (auth.type) {
    case 'password':
      return 'SSH login failed. Check the server, username and password.'
    case 'privateKey':
      return 'SSH login failed. Check the server, username, private key and passphrase.'
    case 'agent':
      return 'SSH login failed. Check the server, username and keys loaded in the SSH agent.'
  }
}

// Host-key discovery always refuses the handshake before authentication.
export function readAgentHostKey(endpoint: AgentSshEndpoint): Promise<string> {
  const client = new (loadSsh2().Client)()
  return new Promise<string>((resolve, reject) => {
    const fail = (): void => {
      clearTimeout(timer)
      reject(new Error('SSH host key unavailable'))
    }
    const timer = setTimeout(fail, READY_TIMEOUT)
    client.on('error', fail)
    client.once('close', fail)
    try {
      client.connect({
        host: endpoint.host,
        port: endpoint.port,
        username: endpoint.username,
        readyTimeout: READY_TIMEOUT,
        hostVerifier: (key: Buffer) => {
          clearTimeout(timer)
          resolve(fingerprint(key))
          return false
        }
      })
    } catch {
      fail()
    }
  }).finally(() => client.destroy())
}

export type AgentSshConnectedSession<T> = {
  client: Client
  complete: (value: T, onDisconnect?: () => void) => void
  fail: (message: string) => void
  active: () => boolean
  resetTimeout: (ms: number, message: string) => void
}
export async function connectAgentSshSession<T>(
  input: AgentSshRegistration,
  timeout: number,
  ready: (session: AgentSshConnectedSession<T>) => void,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  const config = await authentication(input.auth)
  signal?.throwIfAborted()
  const client = new (loadSsh2().Client)()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let disconnect: (() => void) | undefined
    let authenticated = false
    let verified = false
    let timer = setTimeout(() => fail('SSH timeout. Remote completion is unknown.'), timeout)
    const resetTimeout = (ms: number, message: string): void => {
      clearTimeout(timer)
      timer = setTimeout(() => fail(message), ms)
    }
    const abort = (): void => fail('SSH cancelled')
    const cleanup = (): void => {
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const fail = (message: string): void => {
      if (settled) {
        disconnect?.()
        return
      }
      cleanup()
      reject(new Error(message))
      client.destroy()
    }
    const complete = (value: T, onDisconnect?: () => void): void => {
      if (settled) {
        return
      }
      cleanup()
      disconnect = onDisconnect
      resolve(value)
      if (!onDisconnect) {
        client.destroy()
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    client.once('close', () => fail('SSH disconnected before completion'))
    client.on('error', () =>
      fail(authenticated ? 'SSH connection failed.' : loginError(input.auth))
    )
    const auth = input.auth
    if (auth.type === 'password') {
      let answered = false
      client.on('keyboard-interactive', (_name, _instructions, _language, prompts, finish) => {
        if (
          !settled &&
          verified &&
          !answered &&
          prompts.length === 1 &&
          isKeyboardInteractivePasswordPrompt(prompts[0])
        ) {
          answered = true
          finish([auth.password])
          return
        }
        try {
          finish([])
        } finally {
          fail(
            'SSH keyboard-interactive challenge unsupported. MFA/OTP and repeated prompts are not supported.'
          )
        }
      })
    }
    client.once('ready', () => {
      if (settled) {
        return
      }
      if (!verified) {
        fail('SSH host key was not verified.')
        return
      }
      authenticated = true
      try {
        ready({ client, complete, fail, active: () => !settled, resetTimeout })
      } catch {
        fail('Could not start the SSH session.')
      }
    })
    try {
      client.connect({
        ...config,
        host: input.host,
        port: input.port,
        username: input.username,
        readyTimeout: READY_TIMEOUT,
        hostVerifier: (key: Buffer) => {
          verified = input.fingerprint === fingerprint(key)
          if (!verified) {
            fail('SSH host key changed. Verify the server before registering it again.')
          }
          return verified
        }
      })
    } catch {
      fail(loginError(input.auth))
    }
  })
}

export async function runAgentSsh(
  input: AgentSshRegistration,
  command?: string,
  signal?: AbortSignal
): Promise<AgentSshResult> {
  return connectAgentSshSession<AgentSshResult>(
    input,
    command ? 45000 : READY_TIMEOUT,
    ({ client, complete, fail, active }) => {
      const result: AgentSshResult = {
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        truncated: false
      }
      if (!command) {
        complete(result)
        return
      }
      client.exec(command, (error, channel) => {
        if (error) {
          fail('Could not start the SSH command.')
          return
        }
        if (!active()) {
          channel.destroy()
          return
        }
        let remaining = OUTPUT_LIMIT
        const chunks: { stdout: Buffer[]; stderr: Buffer[] } = { stdout: [], stderr: [] }
        const collect =
          (key: 'stdout' | 'stderr') =>
          (data: Buffer): void => {
            if (data.length > remaining) {
              result.truncated = true
            }
            const part = data.subarray(0, remaining)
            remaining -= part.length
            if (part.length) {
              chunks[key].push(part)
            }
          }
        const channelError = (): void => fail('SSH command channel failed.')
        channel.on('error', channelError)
        channel.stderr.on('error', channelError)
        channel.on('data', collect('stdout'))
        channel.stderr.on('data', collect('stderr'))
        channel.on('exit', (code: number | null, reason?: string) => {
          result.exitCode = code
          result.signal = reason ?? null
        })
        channel.once('close', () => {
          result.stdout = Buffer.concat(chunks.stdout).toString()
          result.stderr = Buffer.concat(chunks.stderr).toString()
          complete(result)
        })
        channel.end()
      })
    },
    signal
  )
}
