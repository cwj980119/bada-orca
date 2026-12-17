import { AlertTriangle, CheckCircle2, GitCompareArrows } from 'lucide-react'
import type {
  AgentSshSyncPreview,
  AgentSshSyncRunOptions
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { compactPathTail } from './AgentSshSyncProgressView'

export function AgentSshSyncPreviewCard({
  preview,
  busy,
  onRun,
  onCancel,
  onInspectConflict
}: {
  preview: AgentSshSyncPreview
  busy: boolean
  onRun: (options: AgentSshSyncRunOptions) => void
  onCancel: () => void
  onInspectConflict: (relativePath: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isUp = preview.direction === 'up'
  const conflictCount = preview.conflicts.length
  const safeTransferCount = Math.max(0, preview.toTransfer - conflictCount)
  const heading = isUp
    ? t('agentSsh.sync.previewPushTitle', 'Push preview: Local → Remote')
    : t('agentSsh.sync.previewPullTitle', 'Pull preview: Remote → Local')

  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/40 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">{heading}</span>
        <span className="text-muted-foreground">
          {t('agentSsh.sync.previewSummary', '{{transfer}} to sync · {{unchanged}} unchanged', {
            transfer: preview.toTransfer,
            unchanged: preview.unchangedCount
          })}
        </span>
      </div>
      {preview.toTransfer === 0 ? (
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <CheckCircle2 className="size-3.5 shrink-0 text-muted-foreground" />
            {t('agentSsh.sync.alreadyInSync', 'All files are already up to date.')}
          </span>
          <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
            {t('agentSsh.sync.close', 'Close')}
          </Button>
        </div>
      ) : (
        <>
          <p className="text-muted-foreground">
            {t('agentSsh.sync.previewBreakdown', 'New: {{newCount}} · Updated: {{updateCount}}', {
              newCount: preview.newCount,
              updateCount: preview.updateCount
            })}
          </p>
          {conflictCount > 0 && (
            <div className="space-y-1.5 rounded border border-destructive/40 bg-destructive/10 p-2">
              <p className="flex items-center gap-1.5 font-medium text-foreground">
                <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
                {isUp
                  ? t(
                      'agentSsh.sync.conflictPushWarning',
                      '{{count}} remote file(s) are newer than local. Overwriting may lose remote changes.',
                      { count: conflictCount }
                    )
                  : t(
                      'agentSsh.sync.conflictPullWarning',
                      '{{count}} local file(s) are newer than remote. Overwriting may lose local changes.',
                      { count: conflictCount }
                    )}
              </p>
              <ul className="scrollbar-sleek max-h-28 space-y-1 overflow-y-auto font-mono text-[11px] text-muted-foreground">
                {preview.conflicts.map((item) => (
                  <li
                    key={item.relativePath}
                    className="flex items-center justify-between gap-1.5"
                    title={item.relativePath}
                  >
                    <span className="min-w-0 truncate">
                      {compactPathTail(item.relativePath, 3)}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onInspectConflict(item.relativePath)}
                    >
                      <GitCompareArrows className="size-3" />
                      {t('agentSsh.sync.compareResolve', 'Diff')}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancel}>
              {t('agentSsh.sync.cancel', 'Cancel')}
            </Button>
            {conflictCount > 0 ? (
              <>
                {safeTransferCount > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={busy}
                    onClick={() => onRun({ conflictStrategy: 'skip' })}
                  >
                    {t('agentSsh.sync.syncSafe', 'Sync safe ({{count}})', {
                      count: safeTransferCount
                    })}
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => onRun({ conflictStrategy: 'overwrite' })}
                >
                  {t('agentSsh.sync.overwriteAll', 'Overwrite all ({{count}})', {
                    count: preview.toTransfer
                  })}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={busy}
                onClick={() => onRun({ conflictStrategy: 'overwrite' })}
              >
                {t('agentSsh.sync.startTransfer', 'Start sync ({{count}})', {
                  count: preview.toTransfer
                })}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
