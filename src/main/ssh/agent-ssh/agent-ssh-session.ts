import type { Client, ConnectConfig } from 'ssh2'
import type {
  AgentSshEndpoint,
  AgentSshRegistration,
  AgentSshResult
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import { isKeyboardInteractivePasswordPrompt } from '../authentication/ssh-keyboard-interactive'
import { loadSsh2 } from '../authentication/ssh2-module-load'
import {
  buildAgentSshAuthConfig,
  formatAgentHostFingerprint,
  formatAgentLoginError,
  formatSshConnectError,
  sshConnectFailure,
  withSshAlgorithmFallback
} from './agent-ssh-connect-errors'

const OUTPUT_LIMIT = 256 * 1024
export const READY_TIMEOUT = 15000
export type { AgentSshShellHandle, AgentSshShellOptions } from './agent-ssh-shell'
export { openAgentSshShell, verifyAgentSshExec } from './agent-ssh-shell'

function connectionConfig({ host, port, username }: AgentSshEndpoint): ConnectConfig {
  return {
    host,
    port,
    username,
    readyTimeout: READY_TIMEOUT,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3
  }
}

function enableTcpNoDelay(client: Client): void {
  const socket: unknown = '_sock' in client ? client._sock : undefined
  if (
    typeof socket === 'object' &&
    socket !== null &&
    'setNoDelay' in socket &&
    typeof socket.setNoDelay === 'function'
  ) {
    socket.setNoDelay(true)
  }
}

// Host-key discovery always refuses the handshake before authentication.
export function readAgentHostKey(endpoint: AgentSshEndpoint): Promise<string> {
  return withSshAlgorithmFallback((options) => {
    const client = new (loadSsh2().Client)()
    return new Promise<string>((resolve, reject) => {
      let settled = false
      let lastError: unknown
      const fail = (): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        reject(sshConnectFailure(lastError, endpoint, 'SSH host key unavailable.', false))
      }
      const timer = setTimeout(() => {
        lastError = { code: 'ETIMEDOUT' }
        fail()
      }, READY_TIMEOUT)
      client.on('error', (error) => {
        if (!settled) {
          lastError = error
          queueMicrotask(fail)
        }
      })
      client.once('close', fail)
      try {
        client.connect({
          ...connectionConfig(endpoint),
          ...options,
          hostVerifier: (key: Buffer) => {
            if (!settled) {
              settled = true
              clearTimeout(timer)
              resolve(formatAgentHostFingerprint(key))
            }
            return false
          }
        })
      } catch (error) {
        lastError = error
        fail()
      }
    }).finally(() => client.destroy())
  }, `${endpoint.host}:${endpoint.port}`)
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
  const config = await buildAgentSshAuthConfig(input.auth)
  return withSshAlgorithmFallback((options) => {
    signal?.throwIfAborted()
    const client = new (loadSsh2().Client)()
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let disconnect: (() => void) | undefined
      let authenticated = false
      let verified = false
      const abort = (): void => fail('SSH cancelled')
      const cleanup = (): void => {
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      const fail = (reason: string | Error): void => {
        if (settled) {
          disconnect?.()
          return
        }
        cleanup()
        reject(typeof reason === 'string' ? new Error(reason) : reason)
        client.destroy()
      }
      const connectError = (error: unknown): void => {
        fail(
          authenticated
            ? 'SSH connection failed.'
            : sshConnectFailure(error, input, formatAgentLoginError(input.auth), verified)
        )
      }
      let timer = setTimeout(() => {
        fail(
          authenticated
            ? 'SSH timeout. Remote completion is unknown.'
            : formatSshConnectError({ code: 'ETIMEDOUT' }, input, 'SSH timeout.')
        )
      }, timeout)
      const resetTimeout = (ms: number, message: string): void => {
        clearTimeout(timer)
        timer = setTimeout(() => fail(message), ms)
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
      client.on('error', connectError)
      const auth = input.auth
      if (auth.type === 'password') {
        let answered = false
        client.on('keyboard-interactive', (_name, _instructions, _language, prompts, finish) => {
          const [prompt] = prompts
          if (
            !settled &&
            verified &&
            !answered &&
            prompts.length === 1 &&
            prompt &&
            isKeyboardInteractivePasswordPrompt(prompt)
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
          enableTcpNoDelay(client)
          ready({ client, complete, fail, active: () => !settled, resetTimeout })
        } catch {
          fail('Could not start the SSH session.')
        }
      })
      try {
        client.connect({
          ...config,
          ...connectionConfig(input),
          ...options,
          hostVerifier: (key: Buffer) => {
            if (settled) {
              return false
            }
            verified = input.fingerprint === formatAgentHostFingerprint(key)
            if (!verified) {
              fail('SSH host key changed. Verify the server before registering it again.')
            }
            return verified
          }
        })
      } catch (error) {
        connectError(error)
      }
    })
  }, `${input.host}:${input.port}:${input.username}`)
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
