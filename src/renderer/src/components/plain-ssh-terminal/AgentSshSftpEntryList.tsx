import { Download, FileText, Folder, Trash2 } from 'lucide-react'
import type { AgentSshSftpEntry } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function formatSize(bytes: number, t: Translate): string {
  if (bytes < 1024) {
    return t('agentSsh.sftp.bytes', '{{size}} B', { size: bytes })
  }
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  const size = (bytes / 1024 ** unit).toLocaleString(getIntlLocale(), { maximumFractionDigits: 1 })
  switch (unit) {
    case 1:
      return t('agentSsh.sftp.kilobytes', '{{size}} KB', { size })
    case 2:
      return t('agentSsh.sftp.megabytes', '{{size}} MB', { size })
    case 3:
      return t('agentSsh.sftp.gigabytes', '{{size}} GB', { size })
    default:
      return t('agentSsh.sftp.terabytes', '{{size}} TB', { size })
  }
}

export function AgentSshSftpEntryList({
  cwd,
  entries,
  busy,
  removing,
  onOpenEntry,
  onDownload,
  onStartRemove,
  onConfirmRemove,
  onCancelRemove
}: {
  cwd: string
  entries: readonly AgentSshSftpEntry[] | undefined
  busy: boolean
  removing: string | null
  onOpenEntry: (entry: AgentSshSftpEntry) => void
  onDownload: (remotePath: string) => void
  onStartRemove: (remotePath: string) => void
  onConfirmRemove: (entry: AgentSshSftpEntry) => void
  onCancelRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cancelLabel = t('agentSsh.sftp.cancel', 'Cancel')

  return (
    <ul
      key={cwd}
      className="min-h-0 flex-1 overflow-y-auto border-t border-border p-1 scrollbar-sleek"
      aria-busy={busy}
    >
      {entries?.map((entry) => {
        const isFolder = entry.kind === 'directory'
        const Icon = isFolder ? Folder : FileText
        const downloadLabel = t('agentSsh.sftp.downloadEntry', 'Download {{name}}', {
          name: entry.name
        })
        const deleteLabel = t('agentSsh.sftp.deleteEntry', 'Delete {{name}}', {
          name: entry.name
        })
        return (
          <li
            key={entry.path}
            className="flex min-w-0 items-center gap-1 rounded-md px-1 hover:bg-muted/50"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-xs"
              title={entry.path}
              disabled={busy || entry.kind === 'other'}
              onClick={() => onOpenEntry(entry)}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {!isFolder && removing !== entry.path && (
                <span className="shrink-0 text-muted-foreground">{formatSize(entry.size, t)}</span>
              )}
            </button>
            {removing === entry.path ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => onConfirmRemove(entry)}
                >
                  {t('agentSsh.sftp.confirm', 'Confirm')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={onCancelRemove}
                >
                  {cancelLabel}
                </Button>
              </>
            ) : (
              <>
                {entry.kind === 'file' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    title={downloadLabel}
                    aria-label={downloadLabel}
                    disabled={busy}
                    onClick={() => onDownload(entry.path)}
                  >
                    <Download className="size-3.5" />
                  </Button>
                )}
                {entry.kind !== 'other' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    title={deleteLabel}
                    aria-label={deleteLabel}
                    disabled={busy}
                    onClick={() => onStartRemove(entry.path)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                )}
              </>
            )}
          </li>
        )
      })}
      {entries?.length === 0 && !busy && (
        <li className="p-3 text-center text-xs text-muted-foreground">
          {t('agentSsh.sftp.empty', 'This folder is empty.')}
        </li>
      )}
    </ul>
  )
}
