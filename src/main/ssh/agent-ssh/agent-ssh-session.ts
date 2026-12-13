import { createHash } from 'node:crypto'
import type {
  AgentSshEndpoint,
  AgentSshRegistration,
  AgentSshResult
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import { loadSsh2 } from '../authentication/ssh2-module-load'

const OUTPUT_LIMIT = 256 * 1024

export function readAgentHostKey(endpoint: AgentSshEndpoint): Promise<string> {
  return session(endpoint, undefined, undefined).then((result) => {
    if (typeof result !== 'string') {
      throw new Error('SSH host key unavailable')
    }
    return result
  })
}

export async function runAgentSsh(
  input: AgentSshRegistration,
  command?: string,
  signal?: AbortSignal
): Promise<AgentSshResult> {
  const result = await session(input, input, command, signal)
  if (typeof result === 'string') {
    throw new Error('SSH login failed')
  }
  return result
}

function session(
  endpoint: AgentSshEndpoint,
  login?: AgentSshRegistration,
  command?: string,
  signal?: AbortSignal
): Promise<string | AgentSshResult> {
  signal?.throwIfAborted()
  const client = new (loadSsh2().Client)()
  return new Promise<string | AgentSshResult>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('SSH timeout. Remote completion is unknown.')),
      command ? 45000 : 15000
    )
    const abort = (): void => reject(new Error('SSH cancelled'))
    signal?.addEventListener('abort', abort, { once: true })
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    client.once('close', () => {
      cleanup()
      reject(new Error('SSH disconnected before completion'))
    })
    client.on('error', reject)
    client.once('ready', () => {
      const result: AgentSshResult = {
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        truncated: false
      }
      if (!command) {
        resolve(result)
        return
      }
      client.exec(command, (error, channel) => {
        if (error) {
          reject(error)
          return
        }
        let remaining = OUTPUT_LIMIT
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
        const chunks: { stdout: Buffer[]; stderr: Buffer[] } = { stdout: [], stderr: [] }
        channel.on('error', reject)
        channel.stderr.on('error', reject)
        channel.on('data', collect('stdout'))
        channel.stderr.on('data', collect('stderr'))
        channel.on('exit', (code: number | null, reason?: string) => {
          result.exitCode = code
          result.signal = reason ?? null
        })
        channel.once('close', () => {
          result.stdout = Buffer.concat(chunks.stdout).toString()
          result.stderr = Buffer.concat(chunks.stderr).toString()
          resolve(result)
        })
        channel.end()
      })
    })
    try {
      client.connect({
        host: endpoint.host,
        port: endpoint.port,
        username: endpoint.username,
        password: login?.password,
        authHandler: ['password'],
        readyTimeout: 15000,
        hostVerifier: (key: Buffer) => {
          const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
          if (!login) {
            resolve(fingerprint)
            return false
          }
          if (login.fingerprint !== fingerprint) {
            reject(
              new Error('SSH host key changed. Verify the server before registering it again.')
            )
            return false
          }
          return true
        }
      })
    } catch (error) {
      cleanup()
      reject(error)
    }
  }).finally(() => client.destroy())
}
