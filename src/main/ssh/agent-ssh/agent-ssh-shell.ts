import { constants } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import { connectAgentSshSession, READY_TIMEOUT } from './agent-ssh-session'
import { pinAgentSshSftpPool, prewarmAgentSshSftpPool } from './agent-ssh-sftp-pool'

export function verifyAgentSshExec(input: AgentSshRegistration): Promise<void> {
  return connectAgentSshSession<void>(
    input,
    READY_TIMEOUT,
    ({ client, complete, fail, active, resetTimeout }) => {
      const failed = (): void =>
        fail(
          'SSH login succeeded, but the command execution check failed. You can still save this server as terminal-only.'
        )
      resetTimeout(
        5000,
        'SSH login succeeded, but the command execution check timed out. You can still save this server as terminal-only.'
      )
      client.exec('true', (error, channel) => {
        if (error) {
          fail(
            'SSH login succeeded, but non-interactive command execution (exec) was refused. You can still save this server as terminal-only.'
          )
          return
        }
        if (!active()) {
          channel.destroy()
          return
        }
        let succeeded = false
        channel.on('error', failed)
        channel.stderr.on('error', failed)
        channel.on('exit', (code: number | null, signal?: string) => {
          succeeded = code === 0 && signal == null
        })
        channel.once('close', () => {
          if (succeeded) {
            complete(undefined)
          } else {
            failed()
          }
        })
        channel.resume()
        channel.stderr.resume()
        channel.end()
      })
    }
  )
}

export type AgentSshShellHandle = {
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  close(): void
  exited: Promise<void>
}

export type AgentSshShellOptions = {
  cols: number
  rows: number
  onData: (data: string) => void
  onExit: (info: { exitCode: number; signal?: number }) => void
}

export async function openAgentSshShell(
  input: AgentSshRegistration,
  options: AgentSshShellOptions
): Promise<AgentSshShellHandle> {
  return connectAgentSshSession<AgentSshShellHandle>(
    input,
    READY_TIMEOUT,
    ({ client, complete, fail, active }) => {
      client.shell(
        { term: 'xterm-256color', cols: options.cols, rows: options.rows },
        (error, channel) => {
          if (error) {
            fail('Could not open the SSH shell.')
            return
          }
          if (!active()) {
            channel.destroy()
            return
          }
          let closed = false
          const releasePoolPin = pinAgentSshSftpPool(input.name)
          if (typeof client.sftp === 'function') {
            prewarmAgentSshSftpPool(input)
          }
          let startupCommand = input.startupCommand?.trim()
          let startupTimer: ReturnType<typeof setTimeout> | undefined
          let exitCode: number | undefined
          let exitSignal: number | undefined
          let resolveExited!: () => void
          const exited = new Promise<void>((resolve) => {
            resolveExited = resolve
          })
          const decoder = new StringDecoder('utf8')
          const finish = (fallbackCode: number): void => {
            if (closed) {
              return
            }
            closed = true
            releasePoolPin()
            clearTimeout(startupTimer)
            startupCommand = undefined
            try {
              const tail = decoder.end()
              if (tail) {
                options.onData(tail)
              }
              options.onExit({
                exitCode: exitCode ?? fallbackCode,
                ...(exitSignal === undefined ? {} : { signal: exitSignal })
              })
            } finally {
              try {
                client.destroy()
              } finally {
                resolveExited()
              }
            }
          }
          const disconnected = (): void => finish(1)
          const sendStartupCommand = (): void => {
            if (!closed && startupCommand) {
              const command = startupCommand
              startupCommand = undefined
              clearTimeout(startupTimer)
              try {
                channel.write(`${command}\n`)
              } catch {
                disconnected()
              }
            }
          }
          channel.on('error', disconnected)
          channel.stderr.on('error', disconnected)
          if (startupCommand) {
            startupTimer = setTimeout(sendStartupCommand, 400)
          }
          channel.on('data', (data: Buffer) => {
            if (!closed) {
              const text = decoder.write(data)
              if (text) {
                options.onData(text)
              }
              sendStartupCommand()
            }
          })
          channel.on('exit', (code: number | null, reason?: string) => {
            clearTimeout(startupTimer)
            startupCommand = undefined
            if (reason) {
              const name = reason.startsWith('SIG') ? reason : `SIG${reason}`
              const signals: Readonly<Record<string, number>> = constants.signals
              exitSignal = signals[name]
            }
            exitCode = code ?? (exitSignal === undefined ? 1 : 128 + exitSignal)
          })
          channel.once('close', () => finish(0))
          complete(
            {
              write(data) {
                if (!closed) {
                  channel.write(data)
                }
              },
              resize(cols, rows) {
                if (!closed) {
                  channel.setWindow(rows, cols, 0, 0)
                }
              },
              pause() {
                if (!closed) {
                  channel.pause()
                }
              },
              resume() {
                if (!closed) {
                  channel.resume()
                }
              },
              close() {
                if (!closed) {
                  try {
                    channel.close()
                  } finally {
                    finish(0)
                  }
                }
              },
              exited
            },
            disconnected
          )
        }
      )
    }
  )
}
