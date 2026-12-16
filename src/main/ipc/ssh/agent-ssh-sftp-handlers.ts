import { posix } from 'node:path'
import { dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  agentSshSftpPath,
  agentSshSftpRemoveKind
} from '../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { lookupAgentSsh } from '../../ssh/agent-ssh/agent-ssh-registry'
import {
  downloadAgentSshSftpFile,
  listAgentSshSftp,
  mkdirAgentSshSftp,
  readAgentSshSftpFile,
  removeAgentSshSftp,
  uploadAgentSshSftpFile,
  writeAgentSshSftpFile
} from '../../ssh/agent-ssh/agent-ssh-sftp'

type SshIpcHandle = (
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
) => void

export function registerAgentSshSftpHandlers(
  handle: SshIpcHandle,
  getCurrentMainWindow: () => BrowserWindow | null
): void {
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
}
