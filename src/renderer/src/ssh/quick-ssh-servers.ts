import { useEffect, useState } from 'react'
import type {
  AgentSshAuthType,
  AgentSshServerSummary
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { PlainSshTabSource } from '../../../shared/workspace-layout/terminal-tab-types'
import { useAppStore } from '@/store/index'
import { showAgentSshPanel, showPlainSshPanel } from './plain-ssh-terminal-panels'

export type QuickSshServerEntry =
  | {
      id: string
      kind: 'agent-ssh'
      name: string
      label: string
      endpoint: string
      host: string
      username: string
      port: number
      authType: AgentSshAuthType
    }
  | {
      id: string
      kind: 'ssh-target'
      targetId: string
      label: string
      endpoint: string
      host: string
      username: string
      port: number
    }

let cachedEntries: readonly QuickSshServerEntry[] = []
let revision = 0
let latestFetchId = 0
const invalidationListeners = new Set<() => void>()
const cacheListeners = new Set<(entries: readonly QuickSshServerEntry[]) => void>()

function emitInvalidation(): void {
  for (const listener of invalidationListeners) {
    listener()
  }
}

function publishCache(entries: readonly QuickSshServerEntry[]): void {
  cachedEntries = entries
  for (const listener of cacheListeners) {
    listener(entries)
  }
}

export function notifyQuickSshServersChanged(): void {
  revision += 1
  emitInvalidation()
}

function formatEndpoint(host: string, username: string, port: number): string {
  const userHost = username ? `${username}@${host}` : host
  return port !== 22 ? `${userHost}:${port}` : userHost
}

function toAgentEntry(server: AgentSshServerSummary): QuickSshServerEntry {
  return {
    id: `agent-ssh:${server.name}`,
    kind: 'agent-ssh',
    name: server.name,
    label: server.name,
    endpoint: formatEndpoint(server.host, server.username, server.port),
    host: server.host,
    username: server.username,
    port: server.port,
    authType: server.authType
  }
}

function toTargetEntry(target: SshTarget): QuickSshServerEntry {
  return {
    id: `ssh-target:${target.id}`,
    kind: 'ssh-target',
    targetId: target.id,
    label: target.label || target.host,
    endpoint: formatEndpoint(target.host, target.username, target.port),
    host: target.host,
    username: target.username,
    port: target.port
  }
}

async function fetchQuickSshServers(): Promise<readonly QuickSshServerEntry[]> {
  if (typeof window === 'undefined' || !window.api?.plainSsh || !window.api?.ssh) {
    return []
  }
  const [agentResult, targetResult] = await Promise.allSettled([
    window.api.ssh.agentServers?.list() ?? Promise.resolve([]),
    window.api.ssh.listTargets()
  ])
  const agentServers =
    agentResult.status === 'fulfilled' && Array.isArray(agentResult.value)
      ? agentResult.value.map(toAgentEntry)
      : []
  const targets =
    targetResult.status === 'fulfilled' && Array.isArray(targetResult.value)
      ? targetResult.value.filter((target) => !target.owner).map(toTargetEntry)
      : []
  return [...agentServers, ...targets]
}

let unloadInstalled = false

function ensureEphemeralSshTabCleanup(): void {
  if (unloadInstalled || typeof window === 'undefined') {
    return
  }
  unloadInstalled = true
  // Use unload (not beforeunload) so canceled quits never close live SSH tabs.
  window.addEventListener('unload', () => {
    const state = useAppStore.getState()
    for (const tabs of Object.values(state.tabsByWorktree)) {
      for (const tab of tabs ?? []) {
        if (tab.plainSshSource) {
          state.closeTab(tab.id, { reason: 'cleanup' })
        }
      }
    }
  })
}

export function openQuickSshTabOrPanel(
  source: PlainSshTabSource,
  options?: { worktreeId?: string; groupId?: string }
): void {
  const state = useAppStore.getState()
  const worktreeId = options?.worktreeId ?? state.activeWorktreeId
  if (worktreeId && typeof state.createTab === 'function') {
    ensureEphemeralSshTabCleanup()
    const targetGroupId = options?.groupId ?? state.activeGroupIdByWorktree[worktreeId] ?? undefined
    const tab = state.createTab(worktreeId, targetGroupId, undefined, {
      title: source.label,
      plainSshSource: source
    })
    state.setActiveTab(tab.id)
    state.setActiveTabType('terminal', worktreeId)
    if (state.activeView !== 'terminal') {
      state.setActiveView('terminal')
    }
    return
  }
  if (source.kind === 'agent-ssh') {
    showAgentSshPanel(source.serverName, source.label)
    return
  }
  showPlainSshPanel(source.targetId, source.label, { quickOpen: source.quickOpen ?? true })
}

export function openQuickSshServer(
  entry: QuickSshServerEntry,
  options?: { worktreeId?: string; groupId?: string }
): void {
  const source: PlainSshTabSource =
    entry.kind === 'agent-ssh'
      ? { kind: 'agent-ssh', serverName: entry.name, label: entry.label }
      : { kind: 'ssh-target', targetId: entry.targetId, label: entry.label, quickOpen: true }
  openQuickSshTabOrPanel(source, options)
}

export function useQuickSshServers(enabled: boolean): readonly QuickSshServerEntry[] {
  const [entries, setEntries] = useState<readonly QuickSshServerEntry[]>(cachedEntries)
  const [version, setVersion] = useState(revision)

  useEffect(() => {
    const onInvalidation = (): void => setVersion(revision)
    const onCache = (next: readonly QuickSshServerEntry[]): void => setEntries(next)
    invalidationListeners.add(onInvalidation)
    cacheListeners.add(onCache)
    return () => {
      invalidationListeners.delete(onInvalidation)
      cacheListeners.delete(onCache)
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const fetchId = ++latestFetchId
    void fetchQuickSshServers().then((next) => {
      if (fetchId === latestFetchId) {
        publishCache(next)
      }
    })
  }, [enabled, version])

  return entries
}
