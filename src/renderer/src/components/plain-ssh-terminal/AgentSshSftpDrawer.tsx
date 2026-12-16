import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, FolderPlus, RefreshCw, Upload, X } from 'lucide-react'
import type {
  AgentSshSftpApi,
  AgentSshSftpEntry,
  AgentSshSftpListResult,
  AgentSshSftpReadResult
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { formatSshErrorOrFallback } from '../settings/ssh/targets/ssh-user-facing-error'
import { AgentSshSftpEntryList } from './AgentSshSftpEntryList'
import { AgentSshSftpFileEditor } from './AgentSshSftpFileEditor'

type DrawerProps = { serverName: string; onClose: () => void }
type Operation = 'list' | 'read' | 'save' | 'upload' | 'download' | 'mkdir' | 'remove'
type Notice = { kind: 'error' | 'status'; text: string }

function parentPath(path: string): string {
  const normalized = path.replace(/\/+$/u, '')
  return normalized.slice(0, Math.max(0, normalized.lastIndexOf('/'))) || '/'
}

async function runAsync<T>(
  action: () => Promise<T>,
  onSuccess: (result: T) => void,
  onError: (error: unknown) => void,
  onDone: () => void
): Promise<void> {
  try {
    onSuccess(await action())
  } catch (error) {
    onError(error)
  } finally {
    onDone()
  }
}

export function AgentSshSftpDrawer({ serverName, onClose }: DrawerProps): React.JSX.Element {
  return <ServerFiles key={serverName} serverName={serverName} onClose={onClose} />
}

function ServerFiles({ serverName, onClose }: DrawerProps): React.JSX.Element {
  const t = useTranslate()
  const api: AgentSshSftpApi | undefined = window.api?.ssh?.agentSftp
  const generation = useRef(0)
  const [directory, setDirectory] = useState<AgentSshSftpListResult | null>(null)
  const [path, setPath] = useState('')
  const [folder, setFolder] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [file, setFile] = useState<AgentSshSftpReadResult | null>(null)
  const [draft, setDraft] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const busy = operation !== null
  const cwd = directory?.cwd ?? ''
  const unavailable = t('agentSsh.sftp.unavailable', 'SFTP is unavailable for this server.')
  const failed = t('agentSsh.sftp.failed', 'The remote file operation failed.')

  const run = useCallback(
    <T,>(
      kind: Operation,
      action: (client: AgentSshSftpApi) => Promise<T>,
      done: (result: T) => void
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
            done(result)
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

  const navigate = useCallback(
    (remotePath?: string, message?: string): void => {
      run(
        'list',
        (client) => (remotePath ? client.list(serverName, remotePath) : client.list(serverName)),
        (result) => {
          const entries = [...result.entries].sort(
            (a, b) =>
              Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
              a.name.localeCompare(b.name)
          )
          setDirectory({ cwd: result.cwd, entries })
          setPath(result.cwd)
          setFolder(null)
          setRemoving(null)
          if (message) {
            setNotice({ kind: 'status', text: message })
          }
        }
      )
    },
    [run, serverName]
  )

  useEffect(() => {
    navigate()
    return () => {
      generation.current += 1
    }
  }, [navigate])

  const download = (remotePath: string): void => {
    if (busy) {
      return
    }
    run(
      'download',
      (client) => client.downloadFile(serverName, remotePath),
      (result) => {
        if (result) {
          setNotice({
            kind: 'status',
            text: t('agentSsh.sftp.downloaded', 'Downloaded to {{path}}', {
              path: result.savedPath
            })
          })
        }
      }
    )
  }

  const upload = (): void => {
    run(
      'upload',
      (client) => client.uploadFile(serverName, cwd),
      (result) => {
        if (result) {
          navigate(
            cwd,
            t('agentSsh.sftp.uploaded', 'Uploaded to {{path}}', { path: result.uploadedPath })
          )
        }
      }
    )
  }

  const openEntry = (entry: AgentSshSftpEntry): void => {
    setRemoving(null)
    if (entry.kind === 'directory') {
      navigate(entry.path)
      return
    }
    run(
      'read',
      (client) => client.readFile(serverName, entry.path),
      (result) => {
        setFile(result)
        setDraft(result.content)
        setFolder(null)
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
        setNotice({ kind: 'status', text: t('agentSsh.sftp.saved', 'File saved.') })
      }
    )
  }

  const createFolder = (): void => {
    const name = folder?.trim()
    if (!name || busy) {
      return
    }
    if (name === '.' || name === '..' || name.includes('/')) {
      setNotice({
        kind: 'error',
        text: t('agentSsh.sftp.invalidFolder', 'Enter a single folder name.')
      })
      return
    }
    const remotePath = `${cwd.replace(/\/+$/u, '')}/${name}`
    run(
      'mkdir',
      (client) => client.mkdir(serverName, remotePath),
      () => navigate(cwd)
    )
  }

  const remove = (entry: AgentSshSftpEntry): void => {
    const kind = entry.kind === 'directory' ? 'directory' : 'file'
    setRemoving(null)
    run(
      'remove',
      (client) => client.remove(serverName, entry.path, kind),
      () => navigate(cwd)
    )
  }

  const refreshLabel = t('agentSsh.sftp.refresh', 'Refresh')
  const upLabel = t('agentSsh.sftp.up', 'Go to parent folder')
  const folderLabel = t('agentSsh.sftp.newFolder', 'New folder')
  const uploadLabel = t('agentSsh.sftp.upload', 'Upload file')
  const closeLabel = t('agentSsh.sftp.close', 'Close files')
  const pathLabel = t('agentSsh.sftp.path', 'Remote path')
  const nameLabel = t('agentSsh.sftp.folderName', 'Folder name')
  const cancelLabel = t('agentSsh.sftp.cancel', 'Cancel')

  return (
    <aside className="flex h-full min-h-0 w-80 max-w-full shrink-0 flex-col overflow-hidden border-l border-border bg-background">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium">
          {t('agentSsh.sftp.title', 'Files')}
        </h3>
        {!file && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={refreshLabel}
              aria-label={refreshLabel}
              disabled={busy}
              onClick={() => navigate(cwd)}
            >
              <RefreshCw className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={upLabel}
              aria-label={upLabel}
              disabled={busy || !cwd || cwd === '/'}
              onClick={() => navigate(parentPath(cwd))}
            >
              <ArrowUp className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={folderLabel}
              aria-label={folderLabel}
              aria-expanded={folder !== null}
              disabled={busy || !cwd}
              onClick={() => setFolder(folder === null ? '' : null)}
            >
              <FolderPlus className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={uploadLabel}
              aria-label={uploadLabel}
              disabled={busy || !cwd}
              onClick={upload}
            >
              <Upload className="size-3.5" />
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title={closeLabel}
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {notice && (
        <div className="shrink-0 border-b border-border bg-muted/40 px-3 py-2 text-xs [overflow-wrap:anywhere]">
          {notice.kind === 'error' ? (
            <p role="alert" className="text-destructive">
              {notice.text}
            </p>
          ) : (
            <p role="status">{notice.text}</p>
          )}
        </div>
      )}
      {busy && (
        <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {t('agentSsh.sftp.working', 'Working…')}
        </p>
      )}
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
            navigate(cwd)
          }}
        />
      ) : (
        <>
          <form
            className="shrink-0 p-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (!busy && path.trim()) {
                navigate(path.trim())
              }
            }}
          >
            <Input
              aria-label={pathLabel}
              placeholder={pathLabel}
              value={path}
              disabled={busy}
              onChange={(event) => setPath(event.target.value)}
            />
          </form>
          {folder !== null && (
            <form
              className="flex shrink-0 items-center gap-1 px-2 pb-2"
              onSubmit={(event) => {
                event.preventDefault()
                createFolder()
              }}
            >
              <Input
                aria-label={nameLabel}
                placeholder={nameLabel}
                value={folder}
                disabled={busy}
                onChange={(event) => setFolder(event.target.value)}
              />
              <Button type="submit" size="xs" disabled={busy || !folder.trim()}>
                {t('agentSsh.sftp.create', 'Create')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => setFolder(null)}
              >
                {cancelLabel}
              </Button>
            </form>
          )}
          <AgentSshSftpEntryList
            cwd={cwd}
            entries={directory?.entries}
            busy={busy}
            removing={removing}
            onOpenEntry={openEntry}
            onDownload={download}
            onStartRemove={setRemoving}
            onConfirmRemove={remove}
            onCancelRemove={() => setRemoving(null)}
          />
        </>
      )}
    </aside>
  )
}
