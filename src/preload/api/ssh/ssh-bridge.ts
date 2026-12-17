import { ipcRenderer } from 'electron'
import type {
  SshConnectionState,
  SshConfigHostListArgs,
  SshConfigHostListResult,
  SshConfigHostResolution,
  SshConfigImportResult,
  SshTargetAddResult,
  SshTargetCreateInput,
  SshTarget,
  SshTargetUpdateInput,
  PortForwardEntry,
  UnrestoredPortForward,
  EnrichedDetectedPort
} from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  admitSshConnectionStateForAuthorityReconciliation,
  admitSshDetectedPorts
} from '../../../shared/remote-runtime/ssh/ssh-retained-payload-admission'
import type { FilesystemPathFlavor } from '../../../shared/file-access/filesystem-path-flavor'
import type { PreloadApi } from '../../api-types'

import type { AgentSshSettings } from '../../../shared/remote-runtime/ssh/agent-ssh'
import type { AgentSshSftpApi } from '../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import type {
  AgentSshSyncApi,
  AgentSshSyncState
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'

export const sshApi = {
  agentServers: {
    list: () => ipcRenderer.invoke('ssh:agentList'),
    fingerprint: (input) => ipcRenderer.invoke('ssh:agentFingerprint', input),
    register: (input) => ipcRenderer.invoke('ssh:agentRegister', input),
    update: (input) => ipcRenderer.invoke('ssh:agentUpdate', input),
    remove: (name) => ipcRenderer.invoke('ssh:agentRemove', name),
    test: (name) => ipcRenderer.invoke('ssh:agentTest', name),
    pickKeyFile: () => ipcRenderer.invoke('ssh:agentPickKeyFile'),
    listDefaultKeys: () => ipcRenderer.invoke('ssh:agentListDefaultKeys'),
    checkIntranetHost: (host) => ipcRenderer.invoke('ssh:agentCheckIntranetHost', host),
    allowIntranetHost: (host) => ipcRenderer.invoke('ssh:agentAllowIntranetHost', host)
  } satisfies AgentSshSettings,
  agentSftp: {
    list: (name, remotePath) => ipcRenderer.invoke('ssh:agentSftpList', name, remotePath),
    readFile: (name, remotePath) => ipcRenderer.invoke('ssh:agentSftpRead', name, remotePath),
    writeFile: (name, remotePath, content) =>
      ipcRenderer.invoke('ssh:agentSftpWrite', name, remotePath, content),
    mkdir: (name, remotePath) => ipcRenderer.invoke('ssh:agentSftpMkdir', name, remotePath),
    remove: (name, remotePath, kind) =>
      ipcRenderer.invoke('ssh:agentSftpRemove', name, remotePath, kind),
    rename: (name, oldPath, newPath) =>
      ipcRenderer.invoke('ssh:agentSftpRename', name, oldPath, newPath),
    uploadFile: (name, remoteDir) => ipcRenderer.invoke('ssh:agentSftpUpload', name, remoteDir),
    downloadFile: (name, remotePath) =>
      ipcRenderer.invoke('ssh:agentSftpDownload', name, remotePath)
  } satisfies AgentSshSftpApi,
  agentSync: {
    list: () => ipcRenderer.invoke('ssh:agentSyncList'),
    save: (input) => ipcRenderer.invoke('ssh:agentSyncSave', input),
    remove: (id) => ipcRenderer.invoke('ssh:agentSyncRemove', id),
    startWatch: (id) => ipcRenderer.invoke('ssh:agentSyncStartWatch', id),
    stopWatch: (id) => ipcRenderer.invoke('ssh:agentSyncStopWatch', id),
    setPaused: (id, paused) => ipcRenderer.invoke('ssh:agentSyncSetPaused', id, paused),
    setAutoPull: (id, autoPull) => ipcRenderer.invoke('ssh:agentSyncSetAutoPull', id, autoPull),
    setSyncMode: (id, mode) => ipcRenderer.invoke('ssh:agentSyncSetMode', id, mode),
    preview: (id, direction) => ipcRenderer.invoke('ssh:agentSyncPreview', id, direction),
    push: (id, options) => ipcRenderer.invoke('ssh:agentSyncPush', id, options),
    pull: (id, options) => ipcRenderer.invoke('ssh:agentSyncPull', id, options),
    syncNow: (id) => ipcRenderer.invoke('ssh:agentSyncNow', id),
    readConflictDiff: (id, relativePath) =>
      ipcRenderer.invoke('ssh:agentSyncReadConflictDiff', id, relativePath),
    resolveConflict: (id, relativePath, resolution) =>
      ipcRenderer.invoke('ssh:agentSyncResolveConflict', id, relativePath, resolution),
    cancel: (id) => ipcRenderer.invoke('ssh:agentSyncCancel', id),
    pickLocalFolder: () => ipcRenderer.invoke('ssh:agentSyncPickLocalFolder'),
    openLocalFolder: (localRoot) => ipcRenderer.invoke('ssh:agentSyncOpenLocalFolder', localRoot),
    onStateChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, states: AgentSshSyncState[]): void => {
        callback(states)
      }
      ipcRenderer.on('ssh:agentSyncStateChanged', listener)
      return () => {
        ipcRenderer.removeListener('ssh:agentSyncStateChanged', listener)
      }
    }
  } satisfies AgentSshSyncApi,
  listTargets: (): Promise<SshTarget[]> => ipcRenderer.invoke('ssh:listTargets'),

  listRemovedTargetLabels: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke('ssh:listRemovedTargetLabels'),

  addTarget: (args: { target: SshTargetCreateInput }): Promise<SshTargetAddResult> =>
    ipcRenderer.invoke('ssh:addTarget', args),

  updateTarget: (args: { id: string; updates: SshTargetUpdateInput }): Promise<SshTarget> =>
    ipcRenderer.invoke('ssh:updateTarget', args),

  removeTarget: (args: { id: string }): Promise<void> =>
    ipcRenderer.invoke('ssh:removeTarget', args),

  importConfig: (args?: { reAdopt?: boolean }): Promise<SshConfigImportResult> =>
    ipcRenderer.invoke('ssh:importConfig', args),

  listConfigHosts: (args?: SshConfigHostListArgs): Promise<SshConfigHostListResult> =>
    ipcRenderer.invoke('ssh:listConfigHosts', args),

  resolveConfigHost: (args: { alias: string }): Promise<SshConfigHostResolution | null> =>
    ipcRenderer.invoke('ssh:resolveConfigHost', args),

  connect: async (args: {
    targetId: string
    automatic?: boolean
  }): Promise<SshConnectionState | null> => {
    const state: unknown = await ipcRenderer.invoke('ssh:connect', args)
    return state ? admitSshConnectionStateForAuthorityReconciliation(state, args.targetId) : null
  },

  disconnect: (args: { targetId: string }): Promise<void> =>
    ipcRenderer.invoke('ssh:disconnect', args),

  getState: async (args: { targetId: string }): Promise<SshConnectionState | null> => {
    const state: unknown = await ipcRenderer.invoke('ssh:getState', args)
    return state ? admitSshConnectionStateForAuthorityReconciliation(state, args.targetId) : null
  },

  needsPassphrasePrompt: (args: { targetId: string }): Promise<boolean> =>
    ipcRenderer.invoke('ssh:needsPassphrasePrompt', args),

  testConnection: async (args: {
    targetId: string
  }): Promise<{ success: boolean; error?: string; state?: SshConnectionState }> => {
    const result: { success: boolean; error?: string; state?: unknown } = await ipcRenderer.invoke(
      'ssh:testConnection',
      args
    )
    const state = result.state
      ? admitSshConnectionStateForAuthorityReconciliation(result.state, args.targetId)
      : null
    return { ...result, ...(state ? { state } : { state: undefined }) }
  },

  onStateChanged: (
    callback: (data: { targetId: string; state: SshConnectionState }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { targetId: string; state: unknown }
    ): void => {
      const state = admitSshConnectionStateForAuthorityReconciliation(data.state, data.targetId)
      if (state) {
        callback({ targetId: data.targetId, state })
      }
    }
    ipcRenderer.on('ssh:state-changed', listener)
    return () => ipcRenderer.removeListener('ssh:state-changed', listener)
  },

  onTargetRemoved: (callback: (data: { targetId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { targetId: string }): void =>
      callback(data)
    ipcRenderer.on('ssh:target-removed', listener)
    return () => ipcRenderer.removeListener('ssh:target-removed', listener)
  },

  addPortForward: (args: {
    targetId: string
    localPort: number
    remoteHost: string
    remotePort: number
    label?: string
  }): Promise<PortForwardEntry> => ipcRenderer.invoke('ssh:addPortForward', args),

  updatePortForward: (args: {
    id: string
    targetId: string
    localPort: number
    remoteHost: string
    remotePort: number
    label?: string
  }): Promise<PortForwardEntry> => ipcRenderer.invoke('ssh:updatePortForward', args),

  removePortForward: (args: { id: string }): Promise<PortForwardEntry | null> =>
    ipcRenderer.invoke('ssh:removePortForward', args),

  listPortForwards: (args?: { targetId?: string }): Promise<PortForwardEntry[]> =>
    ipcRenderer.invoke('ssh:listPortForwards', args),

  listUnrestoredPortForwards: (args: { targetId: string }): Promise<UnrestoredPortForward[]> =>
    ipcRenderer.invoke('ssh:listUnrestoredPortForwards', args),

  removeSavedPortForward: (args: {
    targetId: string
    localPort: number
    remoteHost: string
    remotePort: number
  }): Promise<void> => ipcRenderer.invoke('ssh:removeSavedPortForward', args),

  listDetectedPorts: async (args: { targetId: string }): Promise<EnrichedDetectedPort[]> =>
    admitSshDetectedPorts(await ipcRenderer.invoke('ssh:listDetectedPorts', args)),

  onPortForwardsChanged: (
    callback: (data: {
      targetId: string
      forwards: PortForwardEntry[]
      unrestored?: UnrestoredPortForward[]
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { targetId: string; forwards: PortForwardEntry[]; unrestored?: UnrestoredPortForward[] }
    ) => callback(data)
    ipcRenderer.on('ssh:port-forwards-changed', handler)
    return () => ipcRenderer.removeListener('ssh:port-forwards-changed', handler)
  },

  onDetectedPortsChanged: (
    callback: (data: { targetId: string; ports: EnrichedDetectedPort[] }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: { targetId: string; ports: unknown }
    ) => callback({ targetId: data.targetId, ports: admitSshDetectedPorts(data.ports) })
    ipcRenderer.on('ssh:detected-ports-changed', handler)
    return () => ipcRenderer.removeListener('ssh:detected-ports-changed', handler)
  },

  browseDir: (args: {
    targetId: string
    dirPath: string
  }): Promise<{
    entries: { name: string; isDirectory: boolean }[]
    resolvedPath: string
    pathFlavor: FilesystemPathFlavor
  }> => ipcRenderer.invoke('ssh:browseDir', args),

  onCredentialRequest: (
    callback: (data: {
      requestId: string
      targetId: string
      kind: 'passphrase' | 'password' | 'keyboard-interactive'
      detail: string
      echo?: boolean
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        requestId: string
        targetId: string
        kind: 'passphrase' | 'password' | 'keyboard-interactive'
        detail: string
        echo?: boolean
      }
    ) => callback(data)
    ipcRenderer.on('ssh:credential-request', listener)
    return () => ipcRenderer.removeListener('ssh:credential-request', listener)
  },

  onCredentialResolved: (callback: (data: { requestId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { requestId: string }) =>
      callback(data)
    ipcRenderer.on('ssh:credential-resolved', listener)
    return () => ipcRenderer.removeListener('ssh:credential-resolved', listener)
  },

  submitCredential: (args: { requestId: string; value: string | null }): Promise<void> =>
    ipcRenderer.invoke('ssh:submitCredential', args)
} satisfies PreloadApi['ssh']
