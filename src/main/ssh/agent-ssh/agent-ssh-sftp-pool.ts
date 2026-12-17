import type { Client, SFTPWrapper } from 'ssh2'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { normalizeTypedName } from '../../../shared/text/typed-name-normalization'
import { connectAgentSshSession, READY_TIMEOUT } from './agent-ssh-session'

const IDLE_TIMEOUT = 60_000
const DEFAULT_OPERATION_TIMEOUT = 120_000
const pool = new Map<string, PooledSession>()

function serverKey(entry: AgentSshRegistration): string {
  return JSON.stringify([
    normalizeTypedName(entry.name),
    entry.host,
    entry.port,
    entry.username,
    entry.fingerprint
  ])
}

class PooledSession {
  readonly name: string
  readonly ready: Promise<SFTPWrapper>
  private readonly controller = new AbortController()
  private readonly pending = new Set<(error: Error) => void>()
  private client?: Client
  private sftp?: SFTPWrapper
  private idleTimer?: ReturnType<typeof setTimeout>
  private refCount = 0
  private closed = false
  private explicitlyEvicted = false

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

  async run<T>(
    action: (sftp: SFTPWrapper, touch: () => void) => Promise<T>,
    timeout: number
  ): Promise<T> {
    clearTimeout(this.idleTimer)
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
          return action(sftp, touch)
        })
      ])
    } finally {
      clearTimeout(timer)
      timer = undefined
      if (onDisconnect) {
        this.pending.delete(onDisconnect)
      }
      this.refCount -= 1
      if (!this.closed && this.refCount === 0) {
        this.idleTimer = setTimeout(() => {
          if (this.refCount === 0) {
            this.close()
          }
        }, IDLE_TIMEOUT)
        this.idleTimer.unref?.()
      }
    }
  }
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
  action: (sftp: SFTPWrapper, touch: () => void) => Promise<T>,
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
