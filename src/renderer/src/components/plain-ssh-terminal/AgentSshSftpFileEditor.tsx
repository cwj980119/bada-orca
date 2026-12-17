import { ArrowLeft, Download, Loader2, RefreshCw, Save, X } from 'lucide-react'
import type { AgentSshSftpReadResult } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type AgentSshSftpFileEditorProps = {
  file: AgentSshSftpReadResult
  draft: string
  saving: boolean
  reloading?: boolean
  mainPane?: boolean
  onDraftChange: (value: string) => void
  onSave: () => void
  onReload?: () => void
  onDownload: () => void
  onBack: () => void
}

export function AgentSshSftpFileEditor({
  file,
  draft,
  saving,
  reloading = false,
  mainPane = false,
  onDraftChange,
  onSave,
  onReload,
  onDownload,
  onBack
}: AgentSshSftpFileEditorProps): React.JSX.Element {
  const t = useTranslate()
  const basename = file.path.split('/').at(-1) || file.path
  const dirty = draft !== file.content
  const busy = saving || reloading
  const canSave = dirty && !busy && !file.binary && !file.truncated
  const backLabel = mainPane
    ? t('agentSsh.sftp.closeTab', 'Close file')
    : t('agentSsh.sftp.back', 'Back to files')
  const downloadLabel = t('agentSsh.sftp.download', 'Download')
  const reloadLabel = t('agentSsh.sftp.reloadFile', 'Reload from server')

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-muted/20 px-3 py-1.5">
        {!mainPane && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={backLabel}
            title={backLabel}
            disabled={busy}
            onClick={onBack}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        )}
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
          title={file.path}
        >
          {mainPane ? file.path : basename}
        </span>
        {dirty && (
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {t('agentSsh.sftp.unsaved', 'Unsaved')}
          </span>
        )}
        <Button type="button" variant="default" size="xs" disabled={!canSave} onClick={onSave}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
          {saving ? t('agentSsh.sftp.saving', 'Saving…') : t('agentSsh.sftp.save', 'Save')}
        </Button>
        {onReload && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={reloadLabel}
            title={reloadLabel}
            disabled={busy}
            onClick={onReload}
          >
            <RefreshCw className={`size-3.5 ${reloading ? 'animate-spin' : ''}`} />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={downloadLabel}
          title={downloadLabel}
          disabled={busy}
          onClick={onDownload}
        >
          <Download className="size-3.5" />
        </Button>
        {mainPane && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={backLabel}
            title={backLabel}
            disabled={busy}
            onClick={onBack}
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      {file.binary ? (
        <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4 text-center">
          <p className="text-xs text-muted-foreground">
            {t('agentSsh.sftp.binary', 'Binary files cannot be edited inline.')}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onDownload}>
            <Download className="size-3.5" />
            {downloadLabel}
          </Button>
        </div>
      ) : file.truncated ? (
        <>
          <p role="alert" className="shrink-0 border-b border-border bg-muted/50 px-3 py-2 text-xs">
            {t(
              'agentSsh.sftp.truncated',
              'This file exceeds the 512 KiB preview limit. Editing is disabled. Download the file to see its full contents.'
            )}
          </p>
          <pre className="scrollbar-sleek min-h-0 flex-1 overflow-auto bg-background p-3 font-mono text-xs leading-relaxed">
            {file.content}
          </pre>
        </>
      ) : (
        <textarea
          aria-label={t('agentSsh.sftp.editor', 'Edit {{name}}', { name: basename })}
          className="scrollbar-sleek min-h-0 w-full flex-1 resize-none overflow-auto bg-background p-3 font-mono text-xs leading-relaxed outline-none"
          value={draft}
          readOnly={busy}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
              event.preventDefault()
              event.stopPropagation()
              if (canSave && !event.repeat) {
                onSave()
              }
            }
          }}
        />
      )}
    </div>
  )
}
