import { useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ChevronDown,
  Copy,
  FolderOpen,
  GitCompareArrows,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Trash2
} from 'lucide-react'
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
  AgentSshSyncLastChecked as LastChecked,
  AgentSshSyncLog,
  AgentSshSyncProgressCard,
  compactPathTail
} from './AgentSshSyncProgressView'

type PendingActionKind =
  | 'preview-up'
  | 'preview-down'
  | 'push'
  | 'pull'
  | 'syncNow'
  | 'mode'
  | 'watch'
  | 'remove'

export function AgentSshSyncProfileCard({
  state,
  busy,
  confirming,
  preview,
  pendingAction,
  onConfirmChange,
  onEdit,
  onAction,
  onSyncNow,
  onOpenLocalFolder,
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
  pendingAction: { id: string; kind: PendingActionKind } | PendingActionKind | null
  onConfirmChange: (value: boolean) => void
  onEdit: () => void
  onAction: (action: 'push' | 'pull' | 'watch' | 'remove') => void
  onSyncNow: () => void
  onOpenLocalFolder: (localRoot: string) => void
  onSyncModeChange: (mode: AgentSshSyncMode) => void
  onRunPreview: (options: AgentSshSyncRunOptions) => void
  onCancelPreview: () => void
  onCancelSync: () => void
  onInspectConflict: (relativePath: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const { profile, syncing, watching, paused, lastError, conflicts, recentEvents } = state
  const pending =
    typeof pendingAction === 'string'
      ? pendingAction
      : pendingAction?.id === profile.id
        ? pendingAction.kind
        : null
  const active = watching && !paused
  const checking = Boolean(state.checking || pending === 'syncNow')
  const refreshing = syncing || checking
  const pulling = pending === 'preview-down' || pending === 'pull'
  const pushing = pending === 'preview-up' || pending === 'push'
  const preparing = pending === 'preview-up' || pending === 'preview-down'
  const transferDisabled = busy || syncing || checking
  const status = syncing
    ? t('agentSsh.sync.syncing', 'Syncing')
    : preparing
      ? t('agentSsh.sync.preparing', 'Preparing…')
      : checking
        ? t('agentSsh.sync.checking', 'Checking')
        : paused
          ? t('agentSsh.sync.paused', 'Paused')
          : watching
            ? t('agentSsh.sync.watching', 'Watching')
            : t('agentSsh.sync.idle', 'Idle')
  const dot =
    refreshing || preparing
      ? 'bg-primary animate-pulse'
      : active
        ? 'bg-workspace-status-review'
        : 'bg-muted-foreground/40'
  const checkLabel = t('agentSsh.sync.checkNow', 'Check now')
  const openLabel = t('agentSsh.sync.openLocalFolder', 'Open local folder')
  const copyLabel = t('agentSsh.sync.copyLocalPath', 'Copy local path')
  const pullLabel = t('agentSsh.sync.pull', 'Pull')
  const pushLabel = t('agentSsh.sync.push', 'Push')
  const openLocalFolder = () => onOpenLocalFolder(profile.localRoot)

  async function copyPath(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(path)
      setCopyError(false)
    } catch {
      setCopyError(true)
    }
  }

  return (
    <article className="min-w-0 space-y-1.5 border-b border-border px-2.5 py-2 text-xs text-foreground">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span role="status" className="inline-flex items-center gap-1.5 font-medium">
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} />
            {status}
          </span>
          {state.lastCheckedAt !== undefined && <LastChecked timestamp={state.lastCheckedAt} />}
        </div>
        <div className="flex shrink-0 items-center">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={`${checkLabel} (R)`}
            aria-label={checkLabel}
            aria-busy={refreshing}
            disabled={transferDisabled}
            onClick={onSyncNow}
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t('agentSsh.sync.profileMenu', 'Profile options')}
              >
                {pending === 'watch' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <MoreHorizontal className="size-3.5" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={busy} onSelect={onEdit}>
                <Pencil className="size-3.5" />
                {t('agentSsh.sync.edit', 'Edit')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={openLocalFolder}>
                <FolderOpen className="size-3.5" />
                {openLabel}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void copyPath(profile.remoteRoot)}>
                <Copy className="size-3.5" />
                {t('agentSsh.sync.copyRemotePath', 'Copy remote path')}
              </DropdownMenuItem>
              {profile.syncMode !== 'manual' && (
                <DropdownMenuItem disabled={busy} onSelect={() => onAction('watch')}>
                  {active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                  {active
                    ? t('agentSsh.sync.pauseWatch', 'Pause watch')
                    : paused
                      ? t('agentSsh.sync.resumeWatch', 'Resume watch')
                      : t('agentSsh.sync.startWatch', 'Start watch')}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={busy}
                onSelect={() => onConfirmChange(true)}
              >
                <Trash2 className="size-3.5" />
                {t('agentSsh.sync.remove', 'Remove')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="min-w-0 font-mono text-[11px] leading-5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left hover:bg-muted focus-visible:outline-primary"
            title={profile.localRoot}
            aria-expanded={expanded}
            aria-label={`${t('agentSsh.sync.localFolder', 'Local folder')}: ${profile.localRoot}`}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown
              className={`size-3 shrink-0 text-muted-foreground ${expanded ? '' : '-rotate-90'}`}
            />
            <span className={expanded ? 'min-w-0 break-all' : 'min-w-0 truncate'}>
              {expanded ? profile.localRoot : compactPathTail(profile.localRoot, 3)}
            </span>
          </button>
          <div className="flex shrink-0 items-center text-muted-foreground">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title={copyLabel}
              aria-label={copyLabel}
              onClick={() => void copyPath(profile.localRoot)}
            >
              <Copy className="size-3" />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              title={openLabel}
              aria-label={openLabel}
              onClick={openLocalFolder}
            >
              <FolderOpen className="size-3.5" />
            </Button>
          </div>
        </div>
        <div
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
          title={profile.remoteRoot}
        >
          <ArrowLeftRight className="size-3 shrink-0" />
          <span className="sr-only">{t('agentSsh.sync.remoteFolder', 'Remote folder')}</span>
          <span className={expanded ? 'min-w-0 break-all' : 'min-w-0 truncate'}>
            {expanded ? profile.remoteRoot : compactPathTail(profile.remoteRoot, 3)}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex min-w-0 flex-1 basis-32 items-center gap-1">
          <div className="min-w-0 flex-1">
            <AgentSshSyncModePicker
              value={profile.syncMode}
              disabled={busy}
              compact
              onChange={onSyncModeChange}
            />
          </div>
          {pending === 'mode' && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            title={`${pullLabel} (L)`}
            disabled={transferDisabled}
            aria-busy={pulling}
            onClick={() => onAction('pull')}
          >
            {pulling ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ArrowDown className="size-3" />
            )}
            {pullLabel}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            title={`${pushLabel} (P)`}
            disabled={transferDisabled}
            aria-busy={pushing}
            onClick={() => onAction('push')}
          >
            {pushing ? <Loader2 className="size-3 animate-spin" /> : <ArrowUp className="size-3" />}
            {pushLabel}
          </Button>
        </div>
      </div>

      {state.progress && (
        <AgentSshSyncProgressCard progress={state.progress} onCancel={onCancelSync} />
      )}
      {preview && !syncing && (
        <AgentSshSyncPreviewCard
          preview={preview}
          busy={transferDisabled}
          onRun={onRunPreview}
          onCancel={onCancelPreview}
          onInspectConflict={onInspectConflict}
        />
      )}
      {conflicts && conflicts.length > 0 && (
        <div className="space-y-1 border-l-2 border-destructive bg-destructive/10 px-2 py-1.5">
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
            {t('agentSsh.sync.activeConflicts', '{{count}} file conflict(s) need resolution', {
              count: conflicts.length
            })}
          </p>
          <ul className="scrollbar-sleek max-h-28 space-y-1 overflow-y-auto">
            {conflicts.map((path) => (
              <li key={path} className="flex items-center justify-between gap-1.5" title={path}>
                <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                  {compactPathTail(path, 3)}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={transferDisabled}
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
      {confirming && (
        <div className="flex flex-wrap items-center gap-1 bg-muted px-2 py-1.5">
          <span className="mr-auto">
            {t('agentSsh.sync.confirmRemove', 'Remove this sync profile?')}
          </span>
          <Button
            type="button"
            size="xs"
            variant="destructive"
            disabled={busy}
            onClick={() => onAction('remove')}
          >
            {pending === 'remove' && <Loader2 className="size-3 animate-spin" />}
            {t('agentSsh.sync.confirm', 'Confirm')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => onConfirmChange(false)}
          >
            {t('agentSsh.sync.cancel', 'Cancel')}
          </Button>
        </div>
      )}
      {copyError && (
        <p role="alert" className="text-destructive">
          {t('agentSsh.sync.copyFailed', 'Could not copy the path.')}
        </p>
      )}
      {lastError && !conflicts?.length && (
        <p role="alert" className="break-words text-destructive">
          {lastError}
        </p>
      )}
      <AgentSshSyncLog events={recentEvents} />
    </article>
  )
}
