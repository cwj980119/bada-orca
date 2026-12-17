import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentSshSftpApi,
  AgentSshSftpEntry,
  AgentSshSftpListResult,
  AgentSshSftpReadResult
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { useTranslate } from '@/i18n/use-translate'
import { formatSshErrorOrFallback } from '../settings/ssh/targets/ssh-user-facing-error'
import { AgentSshSftpEntryList } from './AgentSshSftpEntryList'
import { AgentSshSftpFileEditor } from './AgentSshSftpFileEditor'
import {
  AgentSshSftpHeader,
  AgentSshSftpPathControls,
  AgentSshSftpStatusBanners,
  parentSftpPath as parentPath,
  runSftpAsync as runAsync,
  sortSftpEntries as sorted,
  withoutSftpPath as without,
  type AgentSshSftpChildren as Children,
  type AgentSshSftpCreation as Creation,
  type AgentSshSftpNotice as Notice,
  type AgentSshSftpOperation as Operation
} from './AgentSshSftpToolbar'
import { AgentSshSyncPanel } from './AgentSshSyncPanel'

type DrawerProps = { serverName: string; onClose: () => void }

export function AgentSshSftpDrawer({ serverName, onClose }: DrawerProps): React.JSX.Element {
  return <ServerFiles key={serverName} serverName={serverName} onClose={onClose} />
}

function ServerFiles({ serverName, onClose }: DrawerProps): React.JSX.Element {
  const t = useTranslate()
  const api: AgentSshSftpApi | undefined = window.api?.ssh?.agentSftp
  const generation = useRef(0)
  const treeVersion = useRef(0)
  const pending = useRef(new Set<string>())
  const [mode, setMode] = useState<'files' | 'sync'>('files')
  const [directory, setDirectory] = useState<AgentSshSftpListResult | null>(null)
  const [selectedDir, setSelectedDir] = useState('')
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())
  const [childrenByPath, setChildrenByPath] = useState<Children>({})
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set())
  const [path, setPath] = useState('')
  const [creation, setCreation] = useState<Creation | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [file, setFile] = useState<AgentSshSftpReadResult | null>(null)
  const [draft, setDraft] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const busy = operation !== null
  const cwd = directory?.cwd ?? ''
  const unavailable = t('agentSsh.sftp.unavailable', 'SFTP is unavailable for this server.')
  const failed = t('agentSsh.sftp.failed', 'The remote file operation failed.')
  const status = (text: string): void => setNotice({ kind: 'status', text })
  const clearActions = useCallback(() => {
    setCreation(null)
    setRemoving(null)
    setRenamingPath(null)
  }, [])

  const run = useCallback(
    <T,>(
      kind: Operation,
      action: (client: AgentSshSftpApi) => Promise<T>,
      success: (result: T) => void
    ): void => {
      const request = ++generation.current
      if (!api) {
        setNotice({ kind: 'error', text: unavailable })
        setOperation(null)
        return
      }
      setOperation(kind)
      setNotice(null)
      void runAsync(
        () => action(api),
        (result) => {
          if (generation.current === request) {
            success(result)
          }
        },
        (error) => {
          if (generation.current === request) {
            setNotice({ kind: 'error', text: formatSshErrorOrFallback(error, failed) })
          }
        },
        () => {
          if (generation.current === request) {
            setOperation(null)
          }
        }
      )
    },
    [api, failed, unavailable]
  )

  const loadFolder = useCallback(
    (remotePath: string): void => {
      if (!api || pending.current.has(remotePath)) {
        return
      }
      const version = treeVersion.current
      pending.current.add(remotePath)
      setLoadingPaths((previous) => new Set(previous).add(remotePath))
      void runAsync(
        () => api.list(serverName, remotePath),
        (result) => {
          if (version === treeVersion.current) {
            setChildrenByPath((previous) => ({ ...previous, [remotePath]: sorted(result.entries) }))
          }
        },
        (error) => {
          if (version === treeVersion.current) {
            setExpandedPaths((previous) => without(previous, remotePath))
            setNotice({ kind: 'error', text: formatSshErrorOrFallback(error, failed) })
          }
        },
        () => {
          if (version === treeVersion.current) {
            pending.current.delete(remotePath)
            setLoadingPaths((previous) => without(previous, remotePath))
          }
        }
      )
    },
    [api, failed, serverName]
  )

  const navigate = useCallback(
    (remotePath?: string, expanded = new Set<string>(), message?: string): void => {
      run(
        'list',
        (client) => (remotePath ? client.list(serverName, remotePath) : client.list(serverName)),
        (result) => {
          treeVersion.current += 1
          pending.current.clear()
          setLoadingPaths(new Set())
          setChildrenByPath({})
          setDirectory({ cwd: result.cwd, entries: sorted(result.entries) })
          setSelectedDir(result.cwd)
          setPath(result.cwd)
          clearActions()
          const roots = result.entries.filter((entry) => entry.kind === 'directory')
          const retained = new Set(
            [...expanded].filter((item) =>
              roots.some((root) => item === root.path || item.startsWith(`${root.path}/`))
            )
          )
          setExpandedPaths(retained)
          for (const item of retained) {
            loadFolder(item)
          }
          if (message) {
            setNotice({ kind: 'status', text: message })
          }
        }
      )
    },
    [clearActions, loadFolder, run, serverName]
  )

  useEffect(() => {
    navigate()
    return () => {
      generation.current += 1
      treeVersion.current += 1
    }
  }, [navigate])

  const refresh = (message?: string): void => navigate(cwd, expandedPaths, message)
  const toggleFolder = (entry: AgentSshSftpEntry): void => {
    clearActions()
    setNotice(null)
    setSelectedDir(entry.path)
    setPath(entry.path)
    if (expandedPaths.has(entry.path)) {
      setExpandedPaths((previous) => without(previous, entry.path))
      return
    }
    setExpandedPaths((previous) => new Set(previous).add(entry.path))
    if (!childrenByPath[entry.path]) {
      loadFolder(entry.path)
    }
  }
  const download = (remotePath: string): void => {
    if (!busy) {
      run(
        'download',
        (client) => client.downloadFile(serverName, remotePath),
        (result) => {
          if (result) {
            status(
              t('agentSsh.sftp.downloaded', 'Downloaded to {{path}}', { path: result.savedPath })
            )
          }
        }
      )
    }
  }
  const upload = (): void => {
    run(
      'upload',
      (client) => client.uploadFile(serverName, cwd),
      (result) => {
        if (result) {
          refresh(
            t('agentSsh.sftp.uploaded', 'Uploaded to {{path}}', { path: result.uploadedPath })
          )
        }
      }
    )
  }
  const openFile = (entry: AgentSshSftpEntry): void => {
    clearActions()
    run(
      'read',
      (client) => client.readFile(serverName, entry.path),
      (result) => {
        setFile(result)
        setDraft(result.content)
      }
    )
  }
  const save = (): void => {
    if (!file || busy || file.binary || file.truncated || draft === file.content) {
      return
    }
    run(
      'save',
      (client) => client.writeFile(serverName, file.path, draft),
      () => {
        setFile({ ...file, content: draft })
        status(t('agentSsh.sftp.saved', 'File saved.'))
      }
    )
  }
  const submitName = (entry?: AgentSshSftpEntry): void => {
    const name = (entry ? renameDraft : creation?.name)?.trim()
    if (!name || busy || !cwd) {
      return
    }
    if (name === '.' || name === '..' || /[/\p{Cc}]/u.test(name)) {
      setNotice({
        kind: 'error',
        text: t('agentSsh.sftp.invalidName', 'Enter a single file or folder name.')
      })
      return
    }
    const parent = entry ? parentPath(entry.path) : cwd
    const target = `${parent.replace(/\/+$/u, '')}/${name}`
    if (entry?.path === target) {
      setRenamingPath(null)
      return
    }
    const exists = t('agentSsh.sftp.exists', 'A file or folder with that name already exists.')
    run(
      entry ? 'rename' : 'create',
      async (client) => {
        const listing = await client.list(serverName, parent)
        if (listing.entries.some((item) => item.name === name)) {
          return false
        }
        if (entry) {
          await client.rename(serverName, entry.path, target)
        } else if (creation?.kind === 'directory') {
          await client.mkdir(serverName, target)
        } else {
          await client.writeFile(serverName, target, '')
        }
        return true
      },
      (created) => {
        if (!created) {
          setNotice({ kind: 'error', text: exists })
          return
        }
        clearActions()
        if (!entry && creation?.kind === 'file') {
          setFile({ path: target, content: '', size: 0, binary: false, truncated: false })
          setDraft('')
          return
        }
        const next = new Set(
          [...expandedPaths].map((item) =>
            entry && (item === entry.path || item.startsWith(`${entry.path}/`))
              ? `${target}${item.slice(entry.path.length)}`
              : item
          )
        )
        navigate(cwd, next)
      }
    )
  }
  const remove = (entry: AgentSshSftpEntry): void => {
    run(
      'remove',
      (client) =>
        client.remove(serverName, entry.path, entry.kind === 'directory' ? 'directory' : 'file'),
      () => {
        setRemoving(null)
        const next = new Set(
          [...expandedPaths].filter(
            (item) => item !== entry.path && !item.startsWith(`${entry.path}/`)
          )
        )
        navigate(cwd, next)
      }
    )
  }
  const startCreate = (kind: Creation['kind']): void => {
    clearActions()
    setCreation(creation?.kind === kind ? null : { kind, name: '' })
  }
  return (
    <aside className="flex h-full min-h-0 w-96 max-w-full shrink-0 flex-col overflow-hidden border-l border-border bg-background">
      <AgentSshSftpHeader
        mode={mode}
        hasOpenFile={Boolean(file)}
        cwd={cwd}
        busy={busy}
        onModeChange={setMode}
        onRefresh={() => refresh()}
        onGoUp={() => navigate(parentPath(cwd))}
        onNewFolder={() => startCreate('directory')}
        onNewFile={() => startCreate('file')}
        onUpload={upload}
        onClose={onClose}
      />
      {mode === 'sync' ? (
        <AgentSshSyncPanel serverName={serverName} currentRemoteDir={selectedDir || cwd} />
      ) : (
        <>
          <AgentSshSftpStatusBanners notice={notice} busy={busy} />
          {file ? (
            <AgentSshSftpFileEditor
              file={file}
              draft={draft}
              saving={operation === 'save'}
              onDraftChange={setDraft}
              onSave={save}
              onDownload={() => download(file.path)}
              onBack={() => {
                setFile(null)
                setDraft('')
                refresh()
              }}
            />
          ) : (
            <>
              <AgentSshSftpPathControls
                path={path}
                creation={creation}
                busy={busy}
                onPathChange={setPath}
                onNavigatePath={navigate}
                onCreationNameChange={(value) =>
                  setCreation((prev) => (prev ? { ...prev, name: value } : null))
                }
                onSubmitCreation={submitName}
                onCancelCreation={() => setCreation(null)}
              />
              <AgentSshSftpEntryList
                cwd={cwd}
                entries={directory?.entries}
                expandedPaths={expandedPaths}
                childrenByPath={childrenByPath}
                loadingPaths={loadingPaths}
                busy={busy}
                removing={removing}
                renamingPath={renamingPath}
                renameDraft={renameDraft}
                onToggleFolder={toggleFolder}
                onOpenFile={openFile}
                onDownload={download}
                onCopyPath={(remotePath) =>
                  run(
                    'copy',
                    () => navigator.clipboard.writeText(remotePath),
                    () => status(t('agentSsh.sftp.pathCopied', 'Path copied.'))
                  )
                }
                onStartRename={(entry) => {
                  clearActions()
                  setRenamingPath(entry.path)
                  setRenameDraft(entry.name)
                }}
                onRenameDraftChange={setRenameDraft}
                onCommitRename={submitName}
                onCancelRename={() => setRenamingPath(null)}
                onStartRemove={(remotePath) => {
                  clearActions()
                  setRemoving(remotePath)
                }}
                onConfirmRemove={remove}
                onCancelRemove={() => setRemoving(null)}
              />
            </>
          )}
        </>
      )}
    </aside>
  )
}
