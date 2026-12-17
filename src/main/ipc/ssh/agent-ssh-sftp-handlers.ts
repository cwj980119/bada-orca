import { posix } from 'node:path'
import { dialog, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { isIntranetHostEntry } from '../../../shared/intranet/intranet-host-entry'
import { isIntranetHost } from '../../../shared/intranet/intranet-network-policy'
import {
  intranetAllowedHosts,
  readIntranetSettings
} from '../../../shared/intranet/intranet-settings'
import {
  agentSshSftpPath,
  agentSshSftpRemoveKind
} from '../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import {
  agentSshSyncConflictResolution,
  agentSshSyncMode
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'
import type { Store } from '../../persistence/loading-store/store'
import { lookupAgentSsh } from '../../ssh/agent-ssh/agent-ssh-registry'
import {
  downloadAgentSshSftpFile,
  listAgentSshSftp,
  mkdirAgentSshSftp,
  readAgentSshSftpFile,
  removeAgentSshSftp,
  renameAgentSshSftp,
  uploadAgentSshSftpFile,
  writeAgentSshSftpFile
} from '../../ssh/agent-ssh/agent-ssh-sftp'
import {
  cancelAgentSshSync,
  listAgentSshSyncStates,
  previewAgentSshSync,
  pullAgentSshSync,
  pushAgentSshSync,
  readAgentSshSyncConflict,
  removeAgentSshSyncProfile,
  resolveAgentSshSyncConflictById,
  saveAgentSshSyncProfile,
  setAgentSshSyncAutoPull,
  setAgentSshSyncMode,
  setAgentSshSyncPaused,
  startAgentSshSyncWatch,
  stopAgentSshSyncWatch,
  subscribeAgentSshSyncState,
  syncNowAgentSshSync
} from '../../ssh/agent-ssh/agent-ssh-sync-service'

type SshIpcHandle = (
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
) => void

export function registerAgentSshSftpHandlers(
  handle: SshIpcHandle,
  getCurrentMainWindow: () => BrowserWindow | null,
  store: Store
): void {
  const normalizeHostInput = (raw: unknown): string =>
    String(raw ?? '')
      .trim()
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')

  handle('ssh:agentCheckIntranetHost', (_, host) => {
    const normalizedHost = normalizeHostInput(host)
    if (!normalizedHost) {
      return { allowed: false, normalizedHost }
    }
    const intranet = readIntranetSettings(store.getSettings().intranet)
    return {
      allowed: isIntranetHost(normalizedHost, intranetAllowedHosts(intranet)),
      normalizedHost
    }
  })

  handle('ssh:agentAllowIntranetHost', (_, host) => {
    const normalizedHost = normalizeHostInput(host)
    if (!normalizedHost || !isIntranetHostEntry(normalizedHost)) {
      throw new Error('Enter a valid hostname or IP address to add to the intranet allowlist.')
    }
    const intranet = readIntranetSettings(store.getSettings().intranet)
    const nextIntranet = isIntranetHost(normalizedHost, intranetAllowedHosts(intranet))
      ? intranet
      : {
          ...intranet,
          allowedHosts: [...new Set([...intranet.allowedHosts, normalizedHost])]
        }
    if (nextIntranet !== intranet) {
      store.updateSettings({ intranet: nextIntranet })
    }
    const updated = readIntranetSettings(store.getSettings().intranet)
    return {
      allowed: isIntranetHost(normalizedHost, intranetAllowedHosts(updated)),
      normalizedHost
    }
  })
  handle('ssh:agentSftpList', (_, name, remotePath) =>
    listAgentSshSftp(
      lookupAgentSsh(String(name ?? '')),
      typeof remotePath === 'string' && remotePath.trim() ? remotePath : undefined
    )
  )

  handle('ssh:agentSftpRead', (_, name, remotePath) =>
    readAgentSshSftpFile(lookupAgentSsh(String(name ?? '')), agentSshSftpPath.parse(remotePath))
  )

  handle('ssh:agentSftpWrite', (_, name, remotePath, content) => {
    if (typeof content !== 'string') {
      throw new Error('File content must be text.')
    }
    return writeAgentSshSftpFile(
      lookupAgentSsh(String(name ?? '')),
      agentSshSftpPath.parse(remotePath),
      content
    )
  })

  handle('ssh:agentSftpMkdir', (_, name, remotePath) =>
    mkdirAgentSshSftp(lookupAgentSsh(String(name ?? '')), agentSshSftpPath.parse(remotePath))
  )

  handle('ssh:agentSftpRemove', (_, name, remotePath, kind) =>
    removeAgentSshSftp(
      lookupAgentSsh(String(name ?? '')),
      agentSshSftpPath.parse(remotePath),
      agentSshSftpRemoveKind.parse(kind)
    )
  )

  handle('ssh:agentSftpRename', (_, name, oldPath, newPath) =>
    renameAgentSshSftp(
      lookupAgentSsh(String(name ?? '')),
      agentSshSftpPath.parse(oldPath),
      agentSshSftpPath.parse(newPath)
    )
  )

  handle('ssh:agentSftpUpload', async (_, name, remoteDir) => {
    const entry = lookupAgentSsh(String(name ?? ''))
    const targetDir = agentSshSftpPath.parse(remoteDir)
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile']
    }
    const parentWindow = getCurrentMainWindow()
    const picked = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) {
      return null
    }
    return uploadAgentSshSftpFile(entry, picked.filePaths[0], targetDir)
  })

  handle('ssh:agentSftpDownload', async (_, name, remotePath) => {
    const entry = lookupAgentSsh(String(name ?? ''))
    const targetPath = agentSshSftpPath.parse(remotePath)
    const defaultName = posix.basename(targetPath) || 'download'
    const options: Electron.SaveDialogOptions = {
      defaultPath: defaultName
    }
    const parentWindow = getCurrentMainWindow()
    const picked = parentWindow
      ? await dialog.showSaveDialog(parentWindow, options)
      : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) {
      return null
    }
    return downloadAgentSshSftpFile(entry, targetPath, picked.filePath)
  })

  handle('ssh:agentSyncList', () => listAgentSshSyncStates())
  handle('ssh:agentSyncSave', (_, input) => saveAgentSshSyncProfile(input))
  handle('ssh:agentSyncRemove', (_, id) => removeAgentSshSyncProfile(String(id ?? '')))
  handle('ssh:agentSyncStartWatch', (_, id) => startAgentSshSyncWatch(String(id ?? '')))
  handle('ssh:agentSyncStopWatch', (_, id) => stopAgentSshSyncWatch(String(id ?? '')))
  handle('ssh:agentSyncSetPaused', (_, id, paused) =>
    setAgentSshSyncPaused(String(id ?? ''), Boolean(paused))
  )
  handle('ssh:agentSyncSetAutoPull', (_, id, autoPull) =>
    setAgentSshSyncAutoPull(String(id ?? ''), Boolean(autoPull))
  )
  handle('ssh:agentSyncSetMode', (_, id, mode) =>
    setAgentSshSyncMode(String(id ?? ''), agentSshSyncMode.parse(mode))
  )
  handle('ssh:agentSyncPreview', (_, id, direction) =>
    previewAgentSshSync(String(id ?? ''), direction === 'up' ? 'up' : 'down')
  )
  handle('ssh:agentSyncPush', (_, id, options) =>
    pushAgentSshSync(String(id ?? ''), options && typeof options === 'object' ? options : undefined)
  )
  handle('ssh:agentSyncPull', (_, id, options) =>
    pullAgentSshSync(String(id ?? ''), options && typeof options === 'object' ? options : undefined)
  )
  handle('ssh:agentSyncNow', (_, id) => syncNowAgentSshSync(String(id ?? '')))
  handle('ssh:agentSyncOpenLocalFolder', async (_, localRoot) => {
    const target = String(localRoot ?? '').trim()
    if (!target || target.includes('\0')) {
      throw new Error('Invalid local folder path.')
    }
    const err = await shell.openPath(target)
    if (err) {
      throw new Error(err)
    }
  })
  handle('ssh:agentSyncReadConflictDiff', (_, id, relativePath) =>
    readAgentSshSyncConflict(String(id ?? ''), String(relativePath ?? ''))
  )
  handle('ssh:agentSyncResolveConflict', (_, id, relativePath, resolution) =>
    resolveAgentSshSyncConflictById(
      String(id ?? ''),
      String(relativePath ?? ''),
      agentSshSyncConflictResolution.parse(resolution)
    )
  )
  handle('ssh:agentSyncCancel', (_, id) => cancelAgentSshSync(String(id ?? '')))
  handle('ssh:agentSyncPickLocalFolder', async () => {
    const options: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const parentWindow = getCurrentMainWindow()
    const picked = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options)
    return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0]
  })
  subscribeAgentSshSyncState((states) => {
    const win = getCurrentMainWindow()
    if (win && !win.isDestroyed()) {
      win.webContents.send('ssh:agentSyncStateChanged', states)
    }
  })
}
