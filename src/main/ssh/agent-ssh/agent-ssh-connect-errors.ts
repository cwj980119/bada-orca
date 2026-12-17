import { createHash } from 'node:crypto'
import type { ConnectConfig } from 'ssh2'
import { agentSshKeyPath, type AgentSshAuth } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'

export function formatAgentHostFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}

export function formatAgentLoginError(auth: AgentSshAuth): string {
  switch (auth.type) {
    case 'password':
      return 'SSH login failed. Check the server, username and password.'
    case 'privateKey':
      return 'SSH login failed. Check the server, username, private key and passphrase.'
    case 'agent':
      return 'SSH login failed. Check the server, username and keys loaded in the SSH agent.'
  }
}

export async function buildAgentSshAuthConfig(auth: AgentSshAuth): Promise<ConnectConfig> {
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
        throw new Error(parsed.error.issues.at(0)?.message ?? 'Invalid SSH private key path.')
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

export const LEGACY_COMPAT_ALGORITHMS = {
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group14-sha256',
    'diffie-hellman-group15-sha512',
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group17-sha512',
    'diffie-hellman-group18-sha512',
    'diffie-hellman-group-exchange-sha1',
    'diffie-hellman-group14-sha1',
    'diffie-hellman-group1-sha1'
  ],
  serverHostKey: [
    'ssh-ed25519',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'rsa-sha2-512',
    'rsa-sha2-256',
    'ssh-rsa',
    'ssh-dss'
  ],
  cipher: [
    'aes128-gcm@openssh.com',
    'aes256-gcm@openssh.com',
    'aes128-ctr',
    'aes192-ctr',
    'aes256-ctr',
    'aes128-cbc',
    'aes256-cbc',
    '3des-cbc'
  ],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
    'hmac-sha1'
  ]
} satisfies NonNullable<ConnectConfig['algorithms']>

type Endpoint = { host: string; port: number }

function errorDetails(error: unknown) {
  if (!error || typeof error !== 'object') {
    return { code: undefined, level: undefined, message: typeof error === 'string' ? error : '' }
  }
  return {
    code: 'code' in error ? error.code : undefined,
    level: 'level' in error ? error.level : undefined,
    message: 'message' in error && typeof error.message === 'string' ? error.message : ''
  }
}

function isIntranetBlocked(code: unknown, message: string): boolean {
  return (
    code === 'ORCA_INTRANET_BLOCKED' ||
    /disabled by the intranet policy|intranet allowlist/i.test(message)
  )
}

export function isHandshakeAlgorithmMismatch(error: unknown): boolean {
  const { code, message } = errorDetails(error)
  return !isIntranetBlocked(code, message) && /handshake failed|no matching/i.test(message)
}

export function formatSshConnectError(
  error: unknown,
  endpoint: Endpoint,
  fallback: string
): string {
  const { code, level, message } = errorDetails(error)
  const address = `${endpoint.host}:${endpoint.port}`
  if (isIntranetBlocked(code, message)) {
    return `Host "${endpoint.host}" is blocked by the intranet allowlist. Add it to Internal servers in Intranet settings.`
  }
  if (level === 'client-authentication') {
    return fallback
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `Could not resolve host "${endpoint.host}". Check the IP/hostname or import from ~/.ssh/config.`
  }
  if (code === 'ECONNREFUSED') {
    return `Connection refused at ${address}. Check that SSH is running and the port is correct.`
  }
  if (code === 'ETIMEDOUT' || level === 'client-timeout' || /timed out/i.test(message)) {
    return `Connection timed out reaching ${address}. Check network, VPN, or firewall rules.`
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `Host ${address} is unreachable. Check your network or VPN connection.`
  }
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return `Connection reset by ${address} during SSH handshake.`
  }
  if (level === 'client-handshake' || isHandshakeAlgorithmMismatch(error)) {
    // Only expose known negotiation categories, never arbitrary server-provided text.
    const reason = /no matching (?:key exchange|kex)/i.test(message)
      ? 'no matching key exchange algorithm'
      : /no matching (?:host key|hostkey)/i.test(message)
        ? 'no matching host key algorithm'
        : /no matching cipher/i.test(message)
          ? 'no matching cipher'
          : /no matching (?:hmac|mac)/i.test(message)
            ? 'no matching MAC'
            : 'algorithm negotiation failed'
    return `SSH handshake failed with ${address} (${reason}).`
  }
  return fallback
}

class AlgorithmMismatchError extends Error {}

export function sshConnectFailure(
  error: unknown,
  endpoint: Endpoint,
  fallback: string,
  verificationStarted: boolean
): Error {
  const message = formatSshConnectError(error, endpoint, fallback)
  const retryable =
    !verificationStarted &&
    errorDetails(error).level !== 'client-authentication' &&
    isHandshakeAlgorithmMismatch(error)
  return retryable ? new AlgorithmMismatchError(message) : new Error(message)
}

const MAX_LEGACY_ALGO_ENDPOINTS = 128
const legacyAlgoEndpoints = new Set<string>()

export function clearLegacySshAlgorithmCache(): void {
  legacyAlgoEndpoints.clear()
}

export async function withSshAlgorithmFallback<T>(
  attempt: (options: Pick<ConnectConfig, 'algorithms'>) => Promise<T>,
  cacheKey?: string
): Promise<T> {
  const legacyFirst = cacheKey !== undefined && legacyAlgoEndpoints.has(cacheKey)
  const legacyOptions = { algorithms: LEGACY_COMPAT_ALGORITHMS }
  try {
    return await attempt(legacyFirst ? legacyOptions : {})
  } catch (error) {
    if (!(error instanceof AlgorithmMismatchError)) {
      throw error
    }
    if (legacyFirst) {
      legacyAlgoEndpoints.delete(cacheKey)
      return attempt({})
    }
    if (cacheKey !== undefined) {
      legacyAlgoEndpoints.add(cacheKey)
      if (legacyAlgoEndpoints.size > MAX_LEGACY_ALGO_ENDPOINTS) {
        const oldest = legacyAlgoEndpoints.values().next().value
        if (oldest !== undefined) {
          legacyAlgoEndpoints.delete(oldest)
        }
      }
    }
    return attempt(legacyOptions)
  }
}
