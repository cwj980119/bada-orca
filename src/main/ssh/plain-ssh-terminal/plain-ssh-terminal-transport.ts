import type * as pty from 'node-pty'
import type { AgentSshRegistration } from '../../../shared/remote-runtime/ssh/agent-ssh'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { PlainSshTerminalOpenResult } from '../../../shared/terminal/runtime/plain-ssh-terminal'
import { normalizeTypedName } from '../../../shared/text/typed-name-normalization'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { spawnPtyExecutable } from '../../providers/local-pty/local-pty-executable-spawn'
import type { AgentSshShellHandle, openAgentSshShell } from '../agent-ssh/agent-ssh-session'
import { buildPlainSshTerminalArgs } from './plain-ssh-terminal-args'

export type PlainSshTerminalDeps = {
  getTarget: (targetId: string) => SshTarget | undefined
  isMoveBlocked: (targetId: string) => boolean
  lookupAgentServer?: (name: string) => AgentSshRegistration
  openAgentShell?: typeof openAgentSshShell
  findSsh: () => string | null
  mayConfigClaimAlias: (alias: string) => boolean
  loadPtySpawn: () => Promise<typeof pty.spawn>
  homeDir: () => string
  platform: NodeJS.Platform
}

export type PlainSshTransport = Pick<
  pty.IPty,
  'cols' | 'rows' | 'write' | 'resize' | 'pause' | 'resume' | 'kill'
>

export type PlainSshDestination =
  | { kind: 'agent'; entry: AgentSshRegistration; key: string; label: string }
  | { kind: 'target'; target: SshTarget; key: string; label: string }

const MIN_SIZE = 2
const MAX_SIZE = 1_000
const MAX_INSTANCE_ID_LENGTH = 128

export function clampPlainSshSize(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.floor(value)))
    : fallback
}

export function plainSshMissingMessage(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? 'Orca couldn’t find OpenSSH (ssh.exe) on this computer. Install “OpenSSH Client” in Windows Settings > System > Optional features, then try again.'
    : 'Orca couldn’t find ssh on this computer. Install the OpenSSH client, then try again.'
}

export function wrapAgentSshTransport(
  shell: AgentSshShellHandle,
  cols: number,
  rows: number
): PlainSshTransport {
  return {
    get cols() {
      return cols
    },
    get rows() {
      return rows
    },
    write(data) {
      shell.write(typeof data === 'string' ? data : data.toString())
    },
    resize(nextCols, nextRows) {
      shell.resize(nextCols, nextRows)
      cols = nextCols
      rows = nextRows
    },
    pause: () => shell.pause(),
    resume: () => shell.resume(),
    kill: () => shell.close()
  }
}

export function resolvePlainSshDestination(
  deps: PlainSshTerminalDeps,
  request: {
    targetId?: unknown
    agentServerName?: unknown
    quickOpen?: unknown
    instanceId?: unknown
  }
):
  | { ok: true; destination: PlainSshDestination }
  | { ok: false; result: Extract<PlainSshTerminalOpenResult, { ok: false }> } {
  const instanceId =
    typeof request.instanceId === 'string'
      ? request.instanceId.trim().slice(0, MAX_INSTANCE_ID_LENGTH)
      : ''
  if (typeof request.agentServerName === 'string' && request.agentServerName.trim()) {
    if (!deps.lookupAgentServer) {
      return { ok: false, result: { ok: false, reason: 'unknown-agent-server' } }
    }
    let entry: AgentSshRegistration
    try {
      entry = deps.lookupAgentServer(request.agentServerName.trim())
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.startsWith('Unknown agent SSH server')) {
        return { ok: false, result: { ok: false, reason: 'unknown-agent-server' } }
      }
      return { ok: false, result: { ok: false, reason: 'spawn-failed', message } }
    }
    const hostKey = `agent:${normalizeTypedName(entry.name)}`
    return {
      ok: true,
      destination: {
        kind: 'agent',
        entry,
        key: instanceId ? `${hostKey}:${instanceId}` : hostKey,
        label: entry.name
      }
    }
  }
  const targetId = typeof request.targetId === 'string' ? request.targetId : ''
  const target = targetId ? deps.getTarget(targetId) : undefined
  // Internal server-owned SSH hops are not user hosts.
  if (!target || target.owner) {
    return { ok: false, result: { ok: false, reason: 'unknown-target' } }
  }
  if (request.quickOpen !== true && !deps.isMoveBlocked(target.id)) {
    return { ok: false, result: { ok: false, reason: 'not-blocked' } }
  }
  // Blocked-host fallback always shares the original per-host slot.
  const key = request.quickOpen === true && instanceId ? `${target.id}:${instanceId}` : target.id
  return {
    ok: true,
    destination: { kind: 'target', target, key, label: target.label }
  }
}

export async function spawnPlainSshTargetPty(
  deps: PlainSshTerminalDeps,
  target: SshTarget,
  size: { cols: number; rows: number },
  stillClaimed: () => boolean
): Promise<
  | { ok: true; proc: pty.IPty }
  | { ok: false; result: Extract<PlainSshTerminalOpenResult, { ok: false }> }
> {
  const sshPath = deps.findSsh()
  if (!sshPath) {
    return {
      ok: false,
      result: { ok: false, reason: 'ssh-missing', message: plainSshMissingMessage(deps.platform) }
    }
  }
  const args = buildPlainSshTerminalArgs(
    target,
    target.configHost && !deps.mayConfigClaimAlias(target.configHost)
      ? { aliasClaimedByConfig: false }
      : undefined
  )
  try {
    const ptySpawn = await deps.loadPtySpawn()
    // Reload, replacement or quit revoked this claim during await; never spawn.
    if (!stillClaimed()) {
      return { ok: false, result: { ok: false, reason: 'cancelled' } }
    }
    const proc = spawnPtyExecutable({
      file: sshPath,
      args,
      cols: size.cols,
      rows: size.rows,
      cwd: deps.homeDir(),
      env: buildInheritedLocalPtyEnvironment(undefined),
      ptySpawn
    })
    return { ok: true, proc }
  } catch (error) {
    return {
      ok: false,
      result: {
        ok: false,
        reason: 'spawn-failed',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }
}
