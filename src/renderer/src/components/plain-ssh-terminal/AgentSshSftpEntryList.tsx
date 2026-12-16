import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Pencil,
  Save,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react'
import type { AgentSshSftpEntry } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type EntryListProps = {
  cwd: string
  entries: readonly AgentSshSftpEntry[] | undefined
  expandedPaths: ReadonlySet<string>
  childrenByPath: Readonly<Record<string, readonly AgentSshSftpEntry[]>>
  loadingPaths: ReadonlySet<string>
  busy: boolean
  removing: string | null
  renamingPath: string | null
  renameDraft: string
  onToggleFolder: (entry: AgentSshSftpEntry) => void
  onOpenFile: (entry: AgentSshSftpEntry) => void
  onDownload: (remotePath: string) => void
  onCopyPath: (remotePath: string) => void
  onStartRename: (entry: AgentSshSftpEntry) => void
  onRenameDraftChange: (value: string) => void
  onCommitRename: (entry: AgentSshSftpEntry) => void
  onCancelRename: () => void
  onStartRemove: (remotePath: string) => void
  onConfirmRemove: (entry: AgentSshSftpEntry) => void
  onCancelRemove: () => void
}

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

function RowAction({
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

function EntryRows({
  tree,
  entries,
  depth
}: {
  tree: EntryListProps
  entries: readonly AgentSshSftpEntry[]
  depth: number
}): React.JSX.Element {
  const t = useTranslate()
  const cancel = t('agentSsh.sftp.cancel', 'Cancel')
  const { busy } = tree
  if (entries.length === 0 && !busy) {
    return (
      <li
        className="py-2 text-xs text-muted-foreground"
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        {t('agentSsh.sftp.empty', 'This folder is empty.')}
      </li>
    )
  }
  return (
    <>
      {entries.map((entry) => {
        const { name, path, kind } = entry
        const folder = kind === 'directory'
        const expanded = folder && tree.expandedPaths.has(path)
        const loading = tree.loadingPaths.has(path)
        const children = tree.childrenByPath[path]
        const renaming = tree.renamingPath === path
        const removing = tree.removing === path
        const Icon = folder ? (expanded ? FolderOpen : Folder) : FileText
        const Chevron = expanded ? ChevronDown : ChevronRight
        const rename = t('agentSsh.sftp.renameEntry', 'Rename {{name}}', { name })
        return (
          <li key={path}>
            <div
              className="group flex min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-muted/50 focus-within:bg-muted/50"
              style={{ paddingLeft: `${depth * 14 + 4}px` }}
            >
              {renaming ? (
                <form
                  className="flex min-w-0 flex-1 items-center gap-1 py-0.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (!busy && tree.renameDraft.trim()) {
                      tree.onCommitRename(entry)
                    }
                  }}
                >
                  <Input
                    autoFocus
                    aria-label={rename}
                    placeholder={t('agentSsh.sftp.newName', 'New name')}
                    value={tree.renameDraft}
                    disabled={busy}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => tree.onRenameDraftChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        tree.onCancelRename()
                      }
                    }}
                  />
                  <Button
                    type="submit"
                    size="icon-xs"
                    aria-label={t('agentSsh.sftp.save', 'Save')}
                    title={t('agentSsh.sftp.save', 'Save')}
                    disabled={busy || !tree.renameDraft.trim()}
                  >
                    <Save className="size-3.5" />
                  </Button>
                  <RowAction
                    icon={X}
                    label={cancel}
                    disabled={busy}
                    onClick={tree.onCancelRename}
                  />
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs"
                    title={path}
                    aria-expanded={folder ? expanded : undefined}
                    aria-busy={loading}
                    disabled={busy || kind === 'other' || removing}
                    onClick={() => (folder ? tree.onToggleFolder(entry) : tree.onOpenFile(entry))}
                  >
                    {folder ? (
                      loading ? (
                        <Loader2 className="size-3 shrink-0 animate-spin" />
                      ) : (
                        <Chevron className="size-3 shrink-0" />
                      )
                    ) : (
                      <span className="size-3 shrink-0" />
                    )}
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {!folder && !removing && (
                      <span className="shrink-0 text-muted-foreground group-focus-within:hidden group-hover:hidden">
                        {formatSize(entry.size, t)}
                      </span>
                    )}
                  </button>
                  {removing ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => tree.onConfirmRemove(entry)}
                      >
                        {t('agentSsh.sftp.confirm', 'Confirm')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={tree.onCancelRemove}
                      >
                        {cancel}
                      </Button>
                    </>
                  ) : (
                    <div className="flex w-0 shrink-0 items-center overflow-hidden opacity-0 group-focus-within:w-auto group-focus-within:opacity-100 group-hover:w-auto group-hover:opacity-100">
                      <RowAction
                        icon={Copy}
                        label={t('agentSsh.sftp.copyPathEntry', 'Copy path for {{name}}', { name })}
                        disabled={busy}
                        onClick={() => tree.onCopyPath(path)}
                      />
                      <RowAction
                        icon={Pencil}
                        label={rename}
                        disabled={busy}
                        onClick={() => tree.onStartRename(entry)}
                      />
                      {kind === 'file' && (
                        <RowAction
                          icon={Download}
                          label={t('agentSsh.sftp.downloadEntry', 'Download {{name}}', { name })}
                          disabled={busy}
                          onClick={() => tree.onDownload(path)}
                        />
                      )}
                      {kind !== 'other' && (
                        <RowAction
                          icon={Trash2}
                          label={t('agentSsh.sftp.deleteEntry', 'Delete {{name}}', { name })}
                          disabled={busy}
                          onClick={() => tree.onStartRemove(path)}
                        />
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            {expanded && children && (
              <ul>
                <EntryRows tree={tree} entries={children} depth={depth + 1} />
              </ul>
            )}
          </li>
        )
      })}
    </>
  )
}

export function AgentSshSftpEntryList(props: EntryListProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <ul
      key={props.cwd}
      className="min-h-0 flex-1 overflow-y-auto border-t border-border p-1 scrollbar-sleek"
      aria-label={t('agentSsh.sftp.tree', 'Remote files and folders')}
      aria-busy={props.busy || props.loadingPaths.size > 0}
    >
      {props.entries && <EntryRows tree={props} entries={props.entries} depth={0} />}
    </ul>
  )
}
