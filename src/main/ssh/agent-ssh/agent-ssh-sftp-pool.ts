import type { Client, SFTPWrapper } from 'ssh2'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { normalizeTypedName } from '../../../shared/text/typed-name-normalization'
import { connectAgentSshSession, READY_TIMEOUT } from './agent-ssh-session'

const IDLE_TIMEOUT = 60_000
const DEFAULT_OPERATION_TIMEOUT = 120_000
const EXEC_SCAN_MAX_BYTES = 8 * 1024 * 1024
const pool = new Map<string, PooledSession>()
const keepAlivePins = new Map<string, number>()

export type PooledRemoteDirCache = {
  knownDirs: Set<string>
  inFlight: Map<string, Promise<void>>
}

export type PooledSftpExec = (
  command: string
) => Promise<{ stdout: Buffer; exitCode: number | null }>

export type PooledSftpContext = {
  dirCache: PooledRemoteDirCache
  exec?: PooledSftpExec
  getExecScanSupported: () => boolean | undefined
  setExecScanSupported: (supported: boolean) => void
}

const serverKey = (e: AgentSshRegistration): string =>
  JSON.stringify([normalizeTypedName(e.name), e.host, e.port, e.username, e.fingerprint])

class PooledSession {
  readonly name: string
  readonly ready: Promise<SFTPWrapper>
  readonly dirCache: PooledRemoteDirCache = { knownDirs: new Set(), inFlight: new Map() }
  private readonly controller = new AbortController()
  private readonly pending = new Set<(error: Error) => void>()
  private client?: Client
  private sftp?: SFTPWrapper
  private idleTimer?: ReturnType<typeof setTimeout>
  private refCount = 0
  private closed = false
  private explicitlyEvicted = false
  private execScanSupported?: boolean

  constructor(
    private readonly key: string,
    entry: AgentSshRegistration
  ) {
    this.name = normalizeTypedName(entry.name)
    this.ready = connectAgentSshSession<SFTPWrapper>(
      entry,
      READY_TIMEOUT,
      ({ client, complete, fail, active }) => {
        client.sftp((error, sftp) => {
          if (!active()) {
            return
          }
          if (error) {
            fail('Could not open the SFTP session.')
            return
          }
          this.client = client
          this.sftp = sftp
          const disconnect = (): void => this.close()
          sftp.on('error', disconnect)
          sftp.once('close', disconnect)
          complete(sftp, disconnect)
        })
      },
      this.controller.signal
    ).catch((error: unknown) => {
      this.close()
      throw error
    })
  }

  get connected(): boolean {
    return !!this.sftp && !this.closed
  }

  get evicted(): boolean {
    return this.explicitlyEvicted
  }

  close(explicit = false): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.explicitlyEvicted = explicit
    if (pool.get(this.key) === this) {
      pool.delete(this.key)
    }
    clearTimeout(this.idleTimer)
    this.controller.abort()
    const error = new Error('SFTP disconnected before completion.')
    for (const reject of this.pending) {
      reject(error)
    }
    this.pending.clear()
    try {
      this.sftp?.end()
    } finally {
      this.client?.destroy()
    }
  }

  scheduleIdleIfUnused(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    if (this.closed || this.refCount > 0 || (keepAlivePins.get(this.name) ?? 0) > 0) {
      return
    }
    this.idleTimer = setTimeout(() => {
      if (this.refCount === 0 && (keepAlivePins.get(this.name) ?? 0) === 0) {
        this.close()
      }
    }, IDLE_TIMEOUT)
    this.idleTimer.unref?.()
  }

  private execOnClient(command: string): Promise<{ stdout: Buffer; exitCode: number | null }> {
    const client = this.client
    if (!client || typeof client.exec !== 'function' || this.closed) {
      return Promise.reject(new Error('SSH exec unavailable on pooled session.'))
    }
    return new Promise((resolve, reject) => {
      client.exec(command, (error, channel) => {
        if (error) {
          reject(error)
          return
        }
        const chunks: Buffer[] = []
        let totalBytes = 0
        let overflowed = false
        let exitCode: number | null = null
        channel.stderr.resume()
        channel.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > EXEC_SCAN_MAX_BYTES) {
            overflowed = true
            channel.destroy()
            return
          }
          chunks.push(chunk)
        })
        channel.on('error', reject)
        channel.on('exit', (code: number | null) => {
          exitCode = code
        })
        channel.once('close', () => {
          if (overflowed) {
            reject(new Error('SSH exec scan output exceeded limit.'))
            return
          }
          resolve({ stdout: Buffer.concat(chunks), exitCode })
        })
        channel.end()
      })
    })
  }

  async run<T>(
    action: (sftp: SFTPWrapper, touch: () => void, context: PooledSftpContext) => Promise<T>,
    timeout: number
  ): Promise<T> {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    this.refCount += 1
    let timer: ReturnType<typeof setTimeout> | undefined
    let onDisconnect: ((error: Error) => void) | undefined
    const touch = (): void => {
      if (!this.closed && timer !== undefined) {
        timer.refresh()
      }
    }
    try {
      const sftp = await this.ready
      if (this.closed) {
        throw new Error('SFTP session closed.')
      }
      const context: PooledSftpContext = {
        dirCache: this.dirCache,
        exec:
          this.client && typeof this.client.exec === 'function'
            ? (cmd) => this.execOnClient(cmd)
            : undefined,
        getExecScanSupported: () => this.execScanSupported,
        setExecScanSupported: (supported) => {
          this.execScanSupported = supported
        }
      }
      const interrupted = new Promise<never>((_resolve, reject) => {
        onDisconnect = reject
        this.pending.add(reject)
        timer = setTimeout(() => {
          reject(new Error('SFTP operation timed out. Remote completion is unknown.'))
          this.close(true)
        }, timeout)
      })
      return await Promise.race([
        interrupted,
        Promise.resolve().then(() => {
          if (this.closed) {
            throw new Error('SFTP session closed.')
          }
          return action(sftp, touch, context)
        })
      ])
    } finally {
      clearTimeout(timer)
      timer = undefined
      if (onDisconnect) {
        this.pending.delete(onDisconnect)
      }
      this.refCount -= 1
      this.scheduleIdleIfUnused()
    }
  }
}

function refreshIdle(name: string): void {
  for (const session of pool.values()) {
    if (session.name === name) {
      session.scheduleIdleIfUnused()
    }
  }
}

export function pinAgentSshSftpPool(serverName: string): () => void {
  const name = normalizeTypedName(serverName)
  keepAlivePins.set(name, (keepAlivePins.get(name) ?? 0) + 1)
  refreshIdle(name)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = (keepAlivePins.get(name) ?? 1) - 1
    if (next <= 0) {
      keepAlivePins.delete(name)
    } else {
      keepAlivePins.set(name, next)
    }
    refreshIdle(name)
  }
}

export function prewarmAgentSshSftpPool(entry: AgentSshRegistration): void {
  const key = serverKey(entry)
  if (pool.has(key)) {
    return
  }
  const session = new PooledSession(key, entry)
  pool.set(key, session)
  void session.ready.then(
    () => session.scheduleIdleIfUnused(),
    () => undefined
  )
}

export function evictAgentSshSftpPool(serverName?: string): void {
  const name = serverName === undefined ? undefined : normalizeTypedName(serverName)
  for (const session of pool.values()) {
    if (name === undefined || session.name === name) {
      session.close(true)
    }
  }
}

function isOperationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if ('code' in error) {
    const code = error.code
    if (typeof code === 'number') {
      return code !== 6 && code !== 7
    }
    if (
      typeof code === 'string' &&
      ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOTDIR', 'EISDIR', 'ENOSPC'].includes(code)
    ) {
      return true
    }
  }
  return /permission denied|no such file|already exists|only regular files/i.test(error.message)
}

export async function withPooledAgentSshSftp<T>(
  entry: AgentSshRegistration,
  action: (sftp: SFTPWrapper, touch: () => void, context: PooledSftpContext) => Promise<T>,
  timeout = DEFAULT_OPERATION_TIMEOUT
): Promise<T> {
  const key = serverKey(entry)
  for (let attempt = 0; ; attempt += 1) {
    const existing = pool.get(key)
    const cached = existing?.connected === true
    const session = existing ?? new PooledSession(key, entry)
    pool.set(key, session)
    try {
      return await session.run(action, timeout)
    } catch (error) {
      if (session.evicted || isOperationError(error)) {
        throw error
      }
      session.close()
      if (!cached || attempt !== 0) {
        throw error
      }
    }
  }
}
