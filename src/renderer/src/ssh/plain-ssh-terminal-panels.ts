// Keep one plain SSH window per host/server outside store/session; never persist, restore or sync it.
import { useSyncExternalStore } from 'react'

export type PlainSshPanelSource =
  | { kind: 'ssh-target'; targetId: string; quickOpen?: boolean }
  | { kind: 'agent-ssh'; serverName: string }

export type PlainSshPanel = {
  id: string
  targetId: string
  label: string
  source: PlainSshPanelSource
  minimized: boolean
  reconnectNonce: number
}

let panels: readonly PlainSshPanel[] = []
const listeners = new Set<() => void>()

function publish(next: readonly PlainSshPanel[]): void {
  panels = next
  for (const listener of listeners) {
    listener()
  }
}

function sourcesEqual(left: PlainSshPanelSource, right: PlainSshPanelSource): boolean {
  if (left.kind !== right.kind) {
    return false
  }
  if (left.kind === 'agent-ssh' && right.kind === 'agent-ssh') {
    return left.serverName === right.serverName
  }
  return (
    left.kind === 'ssh-target' &&
    right.kind === 'ssh-target' &&
    left.targetId === right.targetId &&
    Boolean(left.quickOpen) === Boolean(right.quickOpen)
  )
}

function showPanel(id: string, label: string, source: PlainSshPanelSource): void {
  const rest = panels
    .filter((panel) => panel.id !== id)
    .map((panel) => (panel.minimized ? panel : { ...panel, minimized: true }))
  const current = panels.find((panel) => panel.id === id)
  // Keep the existing source reference on restore so PlainSshTerminalView does not reconnect.
  const nextSource = current && sourcesEqual(current.source, source) ? current.source : source
  publish([
    ...rest,
    {
      id,
      targetId: id,
      label: current?.label ?? label,
      source: nextSource,
      minimized: false,
      reconnectNonce: current?.reconnectNonce ?? 0
    }
  ])
}

/** Shows the host's window, opening it if needed; only one is expanded at a time. */
export function showPlainSshPanel(
  targetId: string,
  label: string,
  options?: { quickOpen?: boolean }
): void {
  showPanel(targetId, label, {
    kind: 'ssh-target',
    targetId,
    ...(options?.quickOpen ? { quickOpen: true } : {})
  })
}

export function showAgentSshPanel(serverName: string, label = serverName): void {
  const normalized = serverName.trim()
  if (!normalized) {
    return
  }
  showPanel(`agent:${normalized.toLowerCase()}`, label, {
    kind: 'agent-ssh',
    serverName: normalized
  })
}

export function reconnectPlainSshPanel(panelId: string): void {
  publish(
    panels.map((panel) =>
      panel.id === panelId
        ? { ...panel, minimized: false, reconnectNonce: panel.reconnectNonce + 1 }
        : panel
    )
  )
}

export function minimizePlainSshPanel(panelId: string): void {
  publish(panels.map((panel) => (panel.id === panelId ? { ...panel, minimized: true } : panel)))
}

export function removePlainSshPanel(panelId: string): void {
  publish(panels.filter((panel) => panel.id !== panelId))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePlainSshPanels(): readonly PlainSshPanel[] {
  return useSyncExternalStore(subscribe, () => panels)
}
