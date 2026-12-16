/** Ephemeral SSH sessions share a host slot by default or use a workspace instance slot. */
import { randomUUID } from 'node:crypto'
import type {
  PlainSshTerminalEvent,
  PlainSshTerminalOpenResult
} from '../../../shared/terminal/runtime/plain-ssh-terminal'
import { destroyPtyProcess } from '../../providers/local-pty/local-pty-termination'
import type { AgentSshShellHandle } from '../agent-ssh/agent-ssh-session'
import {
  clampPlainSshSize,
  resolvePlainSshDestination,
  spawnPlainSshTargetPty,
  wrapAgentSshTransport,
  type PlainSshTerminalDeps,
  type PlainSshTransport
} from './plain-ssh-terminal-transport'

export type { PlainSshTerminalDeps } from './plain-ssh-terminal-transport'

type PlainSshTerminalSink = (event: PlainSshTerminalEvent) => boolean

type Session = {
  id: string
  owner: number
  proc: PlainSshTransport
  exited: Promise<void>
  hungUp: boolean
  /** Output sent but not yet rendered by the window, in UTF-16 units. */
  unacked: number
  paused: boolean
}

/** Claim before awaiting so concurrent opens cannot spawn twice for the same slot. */
type Slot = { owner: number; session: Session | null }

const FORCE_KILL_AFTER_MS = 5_000
const QUIT_FORCE_KILL_AFTER_MS = 1_000
// Backpressure large output until rendered instead of accumulating unbounded IPC.
const PAUSE_ABOVE_UNACKED = 512 * 1024
const RESUME_BELOW_UNACKED = 128 * 1024

const slots = new Map<string, Slot>()
/** Track hung-up processes until exit so quit can still enforce its deadline. */
const sessions = new Map<string, Session>()
let quitting = false

function releaseSlot(key: string, slot: Slot): void {
  if (slots.get(key) === slot) {
    slots.delete(key)
  }
  if (slot.session) {
    hangUp(slot.session, FORCE_KILL_AFTER_MS)
  }
}

/** Windows node-pty can record exit before emitting it. Guard native calls in that gap. */
function onLiveTransport(session: Session, call: (proc: PlainSshTransport) => void): void {
  try {
    call(session.proc)
  } catch {}
}

function hangUp(session: Session, forceAfterMs: number): void {
  if (!session.hungUp) {
    session.hungUp = true
    if (session.paused) {
      // Resume paused Windows PTYs so socket EOF can produce the exit event.
      session.paused = false
      onLiveTransport(session, (proc) => proc.resume())
    }
    onLiveTransport(session, (proc) => proc.kill())
  }
  // Re-arm for already-hung-up sessions so quit's shorter deadline still applies.
  const forceKill = setTimeout(() => {
    if (sessions.has(session.id)) {
      // Windows rejects signal names. The earlier kill already terminated its console.
      onLiveTransport(session, (proc) => proc.kill('SIGKILL'))
    }
  }, forceAfterMs)
  forceKill.unref?.()
  void session.exited.then(() => clearTimeout(forceKill))
}

export async function openPlainSshTerminal(
  deps: PlainSshTerminalDeps,
  request: {
    targetId?: unknown
    agentServerName?: unknown
    quickOpen?: unknown
    instanceId?: unknown
    cols: unknown
    rows: unknown
    owner: number
  },
  sink: PlainSshTerminalSink
): Promise<PlainSshTerminalOpenResult> {
  const resolved = resolvePlainSshDestination(deps, request)
  if (!resolved.ok) {
    return resolved.result
  }
  const { destination } = resolved
  const { key, label } = destination
  if (quitting) {
    return { ok: false, reason: 'cancelled' }
  }
  const held = slots.get(key)
  if (held && held.owner !== request.owner) {
    return { ok: false, reason: 'already-open' }
  }
  // Same-window remounts supersede only their own slot.
  if (held) {
    releaseSlot(key, held)
  }
  const slot: Slot = { owner: request.owner, session: null }
  slots.set(key, slot)
  const stillClaimed = (): boolean => !quitting && slots.get(key) === slot
  const cols = clampPlainSshSize(request.cols, 80)
  const rows = clampPlainSshSize(request.rows, 24)
  const sessionId = randomUUID()
  let session: Session | undefined
  let finished = false
  // An ssh2 channel can deliver its first output or exit before the open promise resumes.
  const earlyData: string[] = []
  let earlyExit: { exitCode: number; signal?: number } | undefined
  const onData = (data: string): void => {
    if (finished || earlyExit) {
      return
    }
    if (!session) {
      if (stillClaimed()) {
        earlyData.push(data)
      }
      return
    }
    if (session.hungUp) {
      return
    }
    if (!sink({ kind: 'data', sessionId, data })) {
      releaseSlot(key, slot)
      return
    }
    session.unacked += data.length
    if (!session.paused && session.unacked > PAUSE_ABOVE_UNACKED) {
      session.paused = true
      onLiveTransport(session, (live) => live.pause())
    }
  }
  const onExit = (info: { exitCode: number; signal?: number }): void => {
    if (finished) {
      return
    }
    if (!session) {
      earlyExit ??= info
      return
    }
    finished = true
    sessions.delete(sessionId)
    if (slots.get(key) === slot) {
      slots.delete(key)
    }
    sink({
      kind: 'exit',
      sessionId,
      exitCode: info.exitCode,
      ...(info.signal ? { signal: info.signal } : {})
    })
  }
  const attach = (proc: PlainSshTransport, exited: Promise<void>): void => {
    session = {
      id: sessionId,
      owner: request.owner,
      proc,
      exited,
      hungUp: false,
      unacked: 0,
      paused: false
    }
    sessions.set(sessionId, session)
    slot.session = session
  }
  if (destination.kind === 'agent') {
    let shell: AgentSshShellHandle
    try {
      if (!deps.openAgentShell) {
        throw new Error('Agent SSH shell unavailable.')
      }
      shell = await deps.openAgentShell(destination.entry, { cols, rows, onData, onExit })
    } catch (error) {
      finished = true
      releaseSlot(key, slot)
      return {
        ok: false,
        reason: 'spawn-failed',
        message: error instanceof Error ? error.message : String(error)
      }
    }
    if (!stillClaimed()) {
      finished = true
      try {
        shell.close()
      } catch {}
      return { ok: false, reason: 'cancelled' }
    }
    attach(wrapAgentSshTransport(shell, cols, rows), shell.exited)
    const pendingExit = earlyExit
    earlyExit = undefined
    for (const data of earlyData) {
      onData(data)
    }
    earlyData.length = 0
    if (pendingExit) {
      onExit(pendingExit)
    }
  } else {
    const spawned = await spawnPlainSshTargetPty(
      deps,
      destination.target,
      { cols, rows },
      stillClaimed
    )
    if (!spawned.ok) {
      if (spawned.result.reason !== 'cancelled') {
        releaseSlot(key, slot)
      }
      return spawned.result
    }
    const { proc } = spawned
    let markExited: () => void = () => {}
    const exited = new Promise<void>((resolve) => {
      markExited = resolve
    })
    attach(proc, exited)
    proc.onData(onData)
    proc.onExit((info) => {
      destroyPtyProcess(proc, { alreadyKilled: true })
      markExited()
      onExit(info)
    })
  }
  return { ok: true, sessionId, label }
}

function ownedSession(sessionId: unknown, owner: number): Session | null {
  const session = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined
  return session && session.owner === owner && !session.hungUp ? session : null
}

export function writePlainSshTerminal(sessionId: unknown, owner: number, data: unknown): void {
  const session = ownedSession(sessionId, owner)
  if (session && typeof data === 'string') {
    onLiveTransport(session, (proc) => proc.write(data))
  }
}

export function resizePlainSshTerminal(
  sessionId: unknown,
  owner: number,
  cols: unknown,
  rows: unknown
): void {
  const session = ownedSession(sessionId, owner)
  if (session) {
    onLiveTransport(session, (proc) =>
      proc.resize(clampPlainSshSize(cols, proc.cols), clampPlainSshSize(rows, proc.rows))
    )
  }
}

export function ackPlainSshTerminal(sessionId: unknown, owner: number, chars: unknown): void {
  const session = ownedSession(sessionId, owner)
  if (!session || typeof chars !== 'number' || !Number.isFinite(chars) || chars <= 0) {
    return
  }
  session.unacked = Math.max(0, session.unacked - chars)
  if (session.paused && session.unacked < RESUME_BELOW_UNACKED) {
    session.paused = false
    onLiveTransport(session, (proc) => proc.resume())
  }
}

export function closePlainSshTerminal(sessionId: unknown, owner: number): void {
  const session = ownedSession(sessionId, owner)
  if (!session) {
    return
  }
  for (const [key, slot] of slots) {
    if (slot.session === session) {
      releaseSlot(key, slot)
      return
    }
  }
  hangUp(session, FORCE_KILL_AFTER_MS)
}

export function closePlainSshTerminalsOwnedBy(owner: number): void {
  for (const [key, slot] of slots) {
    if (slot.owner === owner) {
      releaseSlot(key, slot)
    }
  }
}

/** Kill ephemeral sessions on quit and wait for their exits. */
export async function closeAllPlainSshTerminals(): Promise<void> {
  quitting = true
  slots.clear()
  const pending = [...sessions.values()]
  for (const session of pending) {
    hangUp(session, QUIT_FORCE_KILL_AFTER_MS)
  }
  await Promise.all(pending.map((session) => session.exited))
}

/** Test seam: quit is one-way in a real app. */
export function resetPlainSshTerminalsForTests(): void {
  quitting = false
  slots.clear()
  sessions.clear()
}
