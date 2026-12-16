import { ArrowLeft, Download, Save } from 'lucide-react'
import type { AgentSshSftpReadResult } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type AgentSshSftpFileEditorProps = {
  file: AgentSshSftpReadResult
  draft: string
  saving: boolean
  onDraftChange: (value: string) => void
  onSave: () => void
  onDownload: () => void
  onBack: () => void
}

export function AgentSshSftpFileEditor({
  file,
  draft,
  saving,
  onDraftChange,
  onSave,
  onDownload,
  onBack
}: AgentSshSftpFileEditorProps): React.JSX.Element {
  const t = useTranslate()
  const basename = file.path.split('/').at(-1) || file.path
  const dirty = draft !== file.content
  const canSave = dirty && !saving && !file.binary && !file.truncated
  const backLabel = t('agentSsh.sftp.back', 'Back to files')
  const downloadLabel = t('agentSsh.sftp.download', 'Download')

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={backLabel}
          title={backLabel}
          disabled={saving}
          onClick={onBack}
        >
          <ArrowLeft className="size-3.5" />
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={file.path}>
          {basename}
        </span>
        <Button type="button" variant="default" size="xs" disabled={!canSave} onClick={onSave}>
          <Save className="size-3.5" />
          {saving ? t('agentSsh.sftp.saving', 'Saving…') : t('agentSsh.sftp.save', 'Save')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={downloadLabel}
          title={downloadLabel}
          disabled={saving}
          onClick={onDownload}
        >
          <Download className="size-3.5" />
        </Button>
      </div>
      {file.binary ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4 text-center scrollbar-sleek">
          <p className="text-xs text-muted-foreground">
            {t('agentSsh.sftp.binary', 'Binary files cannot be edited inline.')}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onDownload}>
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
          <pre className="min-h-0 flex-1 overflow-auto bg-background p-2.5 font-mono text-xs leading-relaxed scrollbar-sleek">
            {file.content}
          </pre>
        </>
      ) : (
        <textarea
          aria-label={t('agentSsh.sftp.editor', 'Edit {{name}}', { name: basename })}
          className="min-h-0 w-full flex-1 resize-none overflow-auto bg-background p-2.5 font-mono text-xs leading-relaxed outline-none scrollbar-sleek"
          value={draft}
          readOnly={saving}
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
