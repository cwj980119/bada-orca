import { ArrowUp, FilePlus, FolderPlus, RefreshCw, Upload, X, type LucideIcon } from 'lucide-react'
import type { AgentSshSftpEntry } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

export type AgentSshSftpOperation =
  | 'list'
  | 'read'
  | 'save'
  | 'upload'
  | 'download'
  | 'create'
  | 'remove'
  | 'rename'
  | 'copy'
export type AgentSshSftpNotice = { kind: 'error' | 'status'; text: string }
export type AgentSshSftpCreation = { kind: 'file' | 'directory'; name: string }
export type AgentSshSftpChildren = Record<string, readonly AgentSshSftpEntry[]>

export function parentSftpPath(path: string): string {
  const normalized = path.replace(/\/+$/u, '')
  return normalized.slice(0, Math.max(0, normalized.lastIndexOf('/'))) || '/'
}

export function sortSftpEntries(entries: readonly AgentSshSftpEntry[]): AgentSshSftpEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
      a.name.localeCompare(b.name)
  )
}

export function withoutSftpPath(paths: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(paths)
  next.delete(path)
  return next
}

export async function runSftpAsync<T>(
  action: () => Promise<T>,
  success: (value: T) => void,
  failure: (error: unknown) => void,
  done: () => void
): Promise<void> {
  try {
    success(await action())
  } catch (error) {
    failure(error)
  } finally {
    done()
  }
}

export function AgentSshSftpStatusBanners({
  notice,
  busy
}: {
  notice: { kind: 'error' | 'status'; text: string } | null
  busy: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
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
    </>
  )
}

function ToolButton({
  icon: Icon,
  label,
  disabled,
  onClick
}: {
  icon: LucideIcon
  label: string
  disabled: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </Button>
  )
}

export function AgentSshSftpHeader({
  mode,
  hasOpenFile,
  cwd,
  busy,
  onModeChange,
  onRefresh,
  onGoUp,
  onNewFolder,
  onNewFile,
  onUpload,
  onClose
}: {
  mode: 'files' | 'sync'
  hasOpenFile: boolean
  cwd: string
  busy: boolean
  onModeChange: (mode: 'files' | 'sync') => void
  onRefresh: () => void
  onGoUp: () => void
  onNewFolder: () => void
  onNewFile: () => void
  onUpload: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
      <Button
        type="button"
        size="xs"
        variant={mode === 'files' ? 'secondary' : 'ghost'}
        aria-pressed={mode === 'files'}
        onClick={() => onModeChange('files')}
      >
        {t('agentSsh.sftp.title', 'Files')}
      </Button>
      <Button
        type="button"
        size="xs"
        variant={mode === 'sync' ? 'secondary' : 'ghost'}
        aria-pressed={mode === 'sync'}
        onClick={() => onModeChange('sync')}
      >
        {t('agentSsh.sync.title', 'Sync')}
      </Button>
      <div className="flex-1" />
      {mode === 'files' && !hasOpenFile && (
        <>
          <ToolButton
            icon={RefreshCw}
            label={t('agentSsh.sftp.refresh', 'Refresh')}
            disabled={busy}
            onClick={onRefresh}
          />
          <ToolButton
            icon={ArrowUp}
            label={t('agentSsh.sftp.up', 'Go to parent folder')}
            disabled={busy || !cwd || cwd === '/'}
            onClick={onGoUp}
          />
          <ToolButton
            icon={FolderPlus}
            label={t('agentSsh.sftp.newFolder', 'New folder')}
            disabled={busy || !cwd}
            onClick={onNewFolder}
          />
          <ToolButton
            icon={FilePlus}
            label={t('agentSsh.sftp.newFile', 'New file')}
            disabled={busy || !cwd}
            onClick={onNewFile}
          />
          <ToolButton
            icon={Upload}
            label={t('agentSsh.sftp.upload', 'Upload file')}
            disabled={busy || !cwd}
            onClick={onUpload}
          />
        </>
      )}
      <ToolButton
        icon={X}
        label={t('agentSsh.sftp.closeDrawer', 'Close drawer')}
        disabled={false}
        onClick={onClose}
      />
    </div>
  )
}

export function AgentSshSftpPathControls({
  path,
  creation,
  busy,
  onPathChange,
  onNavigatePath,
  onCreationNameChange,
  onSubmitCreation,
  onCancelCreation
}: {
  path: string
  creation: { kind: 'file' | 'directory'; name: string } | null
  busy: boolean
  onPathChange: (value: string) => void
  onNavigatePath: (value: string) => void
  onCreationNameChange: (value: string) => void
  onSubmitCreation: () => void
  onCancelCreation: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pathLabel = t('agentSsh.sftp.path', 'Remote path')
  const nameLabel =
    creation?.kind === 'file'
      ? t('agentSsh.sftp.fileName', 'File name')
      : t('agentSsh.sftp.folderName', 'Folder name')
  return (
    <>
      <form
        className="shrink-0 p-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && path.trim()) {
            onNavigatePath(path.trim())
          }
        }}
      >
        <Input
          aria-label={pathLabel}
          placeholder={pathLabel}
          value={path}
          disabled={busy}
          onChange={(event) => onPathChange(event.target.value)}
        />
      </form>
      {creation && (
        <form
          className="flex shrink-0 items-center gap-1 px-2 pb-2"
          onSubmit={(event) => {
            event.preventDefault()
            onSubmitCreation()
          }}
        >
          <Input
            autoFocus
            aria-label={nameLabel}
            placeholder={nameLabel}
            value={creation.name}
            disabled={busy}
            onChange={(event) => onCreationNameChange(event.target.value)}
          />
          <Button type="submit" size="xs" disabled={busy || !creation.name.trim()}>
            {t('agentSsh.sftp.create', 'Create')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={onCancelCreation}
          >
            {t('agentSsh.sftp.cancel', 'Cancel')}
          </Button>
        </form>
      )}
    </>
  )
}
