import {
  AlertTriangle,
  ChevronDown,
  Download,
  GitCompareArrows,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Trash2,
  Upload
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentSshSyncMode,
  AgentSshSyncPreview,
  AgentSshSyncRunOptions,
  AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { AgentSshSyncPreviewCard } from './AgentSshSyncPreviewCard'
import { AgentSshSyncModePicker } from './AgentSshSyncProfileForm'
import {
  AgentSshSyncLog as SyncLog,
  AgentSshSyncProgressCard,
  CompactSyncPath,
  compactPathTail
} from './AgentSshSyncProgressView'

export function AgentSshSyncProfileCard({
  state,
  busy,
  confirming,
  preview,
  onConfirmChange,
  onEdit,
  onAction,
  onSyncModeChange,
  onRunPreview,
  onCancelPreview,
  onCancelSync,
  onInspectConflict
}: {
  state: AgentSshSyncState
  busy: boolean
  confirming: boolean
  preview: AgentSshSyncPreview | null
  onConfirmChange: (value: boolean) => void
  onEdit: () => void
  onAction: (action: 'push' | 'pull' | 'watch' | 'remove') => void
  onSyncModeChange: (mode: AgentSshSyncMode) => void
  onRunPreview: (options: AgentSshSyncRunOptions) => void
  onCancelPreview: () => void
  onCancelSync: () => void
  onInspectConflict: (relativePath: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { profile, syncing, watching, paused, lastError, conflicts, recentEvents } = state
  const active = watching && !paused
  const status = syncing
    ? t('agentSsh.sync.syncing', 'Syncing')
    : paused
      ? t('agentSsh.sync.paused', 'Paused')
      : watching
        ? t('agentSsh.sync.watching', 'Watching')
        : t('agentSsh.sync.idle', 'Idle')
  const disabled = busy || syncing
  return (
    <article className="min-w-0 space-y-2 rounded-md border bg-card p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          <CompactSyncPath
            label={t('agentSsh.sync.localFolder', 'Local folder')}
            path={profile.localRoot}
          />
          <CompactSyncPath
            label={t('agentSsh.sync.remoteFolder', 'Remote folder')}
            path={profile.remoteRoot}
            muted
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Badge variant={syncing || active ? 'secondary' : 'outline'}>{status}</Badge>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={disabled}
                aria-label={t('agentSsh.sync.profileMenu', 'Profile options')}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil className="size-3.5" />
                {t('agentSsh.sync.edit', 'Edit')}
              </DropdownMenuItem>
              {profile.syncMode !== 'manual' && (
                <DropdownMenuItem onSelect={() => onAction('watch')}>
                  {active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  {active
                    ? t('agentSsh.sync.pause', 'Pause')
                    : paused
                      ? t('agentSsh.sync.resume', 'Resume')
                      : t('agentSsh.sync.startWatch', 'Start watch')}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => onConfirmChange(true)}>
                <Trash2 className="size-3.5" />
                {t('agentSsh.sync.remove', 'Remove')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {state.progress && (
        <AgentSshSyncProgressCard progress={state.progress} onCancel={onCancelSync} />
      )}

      {preview && !syncing && (
        <AgentSshSyncPreviewCard
          preview={preview}
          busy={busy}
          onRun={onRunPreview}
          onCancel={onCancelPreview}
          onInspectConflict={onInspectConflict}
        />
      )}

      {conflicts && conflicts.length > 0 && (
        <div className="space-y-1.5 rounded border border-destructive/40 bg-destructive/10 p-2">
          <p className="flex items-center gap-1.5 font-medium text-foreground">
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
            {t('agentSsh.sync.activeConflicts', '{{count}} file conflict(s) need resolution', {
              count: conflicts.length
            })}
          </p>
          <ul className="scrollbar-sleek max-h-28 space-y-1 overflow-y-auto font-mono text-[11px] text-muted-foreground">
            {conflicts.map((path) => (
              <li key={path} className="flex items-center justify-between gap-1.5" title={path}>
                <span className="min-w-0 truncate">{compactPathTail(path, 3)}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onInspectConflict(path)}
                >
                  <GitCompareArrows className="size-3" />
                  {t('agentSsh.sync.compareResolve', 'Diff')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <AgentSshSyncModePicker
            value={profile.syncMode}
            disabled={disabled}
            compact
            onChange={onSyncModeChange}
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="outline" disabled={disabled}>
              <RefreshCw className="size-3.5" />
              {t('agentSsh.sync.syncActions', 'Sync')}
              <ChevronDown className="size-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={() => onAction('push')}>
              <Upload className="size-3.5" />
              {t('agentSsh.sync.pushLabel', 'Push (Local → Remote)')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction('pull')}>
              <Download className="size-3.5" />
              {t('agentSsh.sync.pullLabel', 'Pull (Remote → Local)')}
            </DropdownMenuItem>
            {profile.syncMode !== 'manual' && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onAction('watch')}>
                  {active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  {active
                    ? t('agentSsh.sync.pause', 'Pause')
                    : paused
                      ? t('agentSsh.sync.resume', 'Resume')
                      : t('agentSsh.sync.startWatch', 'Start watch')}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {confirming && (
        <div className="flex flex-wrap items-center gap-1">
          <span>{t('agentSsh.sync.confirmRemove', 'Remove this sync profile?')}</span>
          <Button
            size="sm"
            variant="destructive"
            disabled={disabled}
            onClick={() => onAction('remove')}
          >
            {t('agentSsh.sync.confirm', 'Confirm')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onConfirmChange(false)}>
            {t('agentSsh.sync.cancel', 'Cancel')}
          </Button>
        </div>
      )}

      {lastError && !(conflicts && conflicts.length > 0) && (
        <p role="alert" className="break-words text-destructive">
          {lastError}
        </p>
      )}
      <SyncLog events={recentEvents} />
    </article>
  )
}
