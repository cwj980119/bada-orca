import { useId, useState } from 'react'
import { ArrowDown, ArrowLeftRight, ArrowUp, ChevronDown, FolderOpen, Hand } from 'lucide-react'
import {
  DEFAULT_SFTP_CONCURRENCY,
  DEFAULT_SFTP_POLL_INTERVAL_MS,
  DEFAULT_SFTP_SYNC_IGNORES,
  syncModeFromFlags,
  type AgentSshSyncConflictPolicy,
  type AgentSshSyncMode,
  type AgentSshSyncProfile
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { compactPathTail } from './AgentSshSyncProgressView'

export type AgentSshSyncDraft = {
  id?: string
  localRoot: string
  remoteRoot: string
  includes: string
  ignores: string
  syncMode: AgentSshSyncMode
  deleteLocalOnRemoteDelete: boolean
  deleteRemoteOnLocalDelete: boolean
  pollIntervalMs: number
  conflictPolicy: AgentSshSyncConflictPolicy
  preserveTimestamps: boolean
  concurrency: number
}

export function createSyncDraft(
  remoteDir: string,
  profile?: AgentSshSyncProfile
): AgentSshSyncDraft {
  return {
    id: profile?.id,
    localRoot: profile?.localRoot ?? '',
    remoteRoot: profile?.remoteRoot ?? remoteDir,
    includes: (profile?.includePatterns ?? []).join(', '),
    ignores: (profile?.ignorePatterns ?? DEFAULT_SFTP_SYNC_IGNORES).join(', '),
    syncMode: profile
      ? (profile.syncMode ?? syncModeFromFlags(profile.autoUpload, profile.autoPull))
      : 'upload-only',
    deleteLocalOnRemoteDelete: profile?.deleteLocalOnRemoteDelete ?? false,
    deleteRemoteOnLocalDelete: profile?.deleteRemoteOnLocalDelete ?? false,
    pollIntervalMs: profile?.pollIntervalMs ?? DEFAULT_SFTP_POLL_INTERVAL_MS,
    conflictPolicy: profile?.conflictPolicy ?? 'ask',
    preserveTimestamps: profile?.preserveTimestamps ?? true,
    concurrency: profile?.concurrency ?? DEFAULT_SFTP_CONCURRENCY
  }
}

export function AgentSshSyncModePicker({
  value,
  disabled,
  compact = false,
  onChange
}: {
  value: AgentSshSyncMode
  disabled: boolean
  compact?: boolean
  onChange: (mode: AgentSshSyncMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const options: {
    id: AgentSshSyncMode
    label: string
    help: string
    icon: React.ReactNode
  }[] = [
    {
      id: 'manual',
      label: t('agentSsh.sync.mode.manual', 'Manual'),
      help: t('agentSsh.sync.mode.manualHelp', 'Only sync when you click Push or Pull.'),
      icon: <Hand className="size-3.5" />
    },
    {
      id: 'upload-only',
      label: t('agentSsh.sync.mode.uploadOnly', 'Local → Remote'),
      help: t(
        'agentSsh.sync.mode.uploadOnlyHelp',
        'One-way: automatically uploads local edits to the server.'
      ),
      icon: <ArrowUp className="size-3.5" />
    },
    {
      id: 'pull-only',
      label: t('agentSsh.sync.mode.pullOnly', 'Remote → Local'),
      help: t(
        'agentSsh.sync.mode.pullOnlyHelp',
        'One-way: automatically downloads server changes to local.'
      ),
      icon: <ArrowDown className="size-3.5" />
    },
    {
      id: 'bidirectional',
      label: t('agentSsh.sync.mode.bidirectional', 'Bidirectional'),
      help: t(
        'agentSsh.sync.mode.bidirectionalHelp',
        'Two-way: syncs both sides automatically and protects conflicts without overwriting.'
      ),
      icon: <ArrowLeftRight className="size-3.5" />
    }
  ]
  const activeOption = options.find((item) => item.id === value) ?? options[0]
  return (
    <div className="min-w-0 space-y-1">
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const match = options.find((item) => item.id === next)
          if (match) {
            onChange(match.id)
          }
        }}
      >
        <SelectTrigger
          size="sm"
          density="compact"
          className="w-full"
          aria-label={t('agentSsh.sync.modeLabel', 'Sync mode')}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              <span className="flex items-center gap-1.5">
                {option.icon}
                <span>{option.label}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!compact && (
        <p className="text-[11px] leading-snug text-muted-foreground">{activeOption.help}</p>
      )}
    </div>
  )
}

function SyncOptionSelect<T extends string | number>({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  disabled: boolean
  onChange: (value: T) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id}>{label}</label>
      <Select
        value={String(value)}
        disabled={disabled}
        onValueChange={(next) => {
          const match = options.find((option) => String(option.value) === next)
          if (match) {
            onChange(match.value)
          }
        }}
      >
        <SelectTrigger id={id} size="sm" density="compact" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {options.map((option) => (
            <SelectItem key={option.value} value={String(option.value)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function SyncPathHint({ value }: { value: string }) {
  return value.trim() ? (
    <p className="truncate font-mono text-[11px] text-muted-foreground" title={value}>
      {compactPathTail(value, 3)}
    </p>
  ) : null
}

export function AgentSshSyncProfileForm({
  draft,
  currentRemoteDir,
  busy,
  onChange,
  onBrowse,
  onSave,
  onCancel
}: {
  draft: AgentSshSyncDraft
  currentRemoteDir: string
  busy: boolean
  onChange: (draft: AgentSshSyncDraft) => void
  onBrowse: () => void
  onSave: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const valid = Boolean(draft.localRoot.trim() && draft.remoteRoot.trim())
  const switches = [
    [
      'deleteLocalOnRemoteDelete',
      t('agentSsh.sync.deleteLocalOnRemoteDelete', 'Delete local on remote delete (Move to Trash)')
    ],
    [
      'deleteRemoteOnLocalDelete',
      t('agentSsh.sync.deleteRemoteOnLocalDelete', 'Delete remote files on local delete')
    ],
    ['preserveTimestamps', t('agentSsh.sync.preserveTimestamps', 'Preserve modified timestamps')]
  ] as const
  return (
    <form
      className="space-y-3 rounded-md border bg-card p-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid && !busy) {
          onSave()
        }
      }}
    >
      <h3 className="font-medium">
        {draft.id
          ? t('agentSsh.sync.editProfile', 'Edit profile')
          : t('agentSsh.sync.addProfile', 'Add profile')}
      </h3>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${id}-local`}>{t('agentSsh.sync.localFolder', 'Local folder')}</label>
          <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onBrowse}>
            <FolderOpen className="size-3" />
            {t('agentSsh.sync.browse', 'Browse')}
          </Button>
        </div>
        <Input
          id={`${id}-local`}
          required
          disabled={busy}
          title={draft.localRoot}
          value={draft.localRoot}
          onChange={(event) => onChange({ ...draft, localRoot: event.target.value })}
        />
        <SyncPathHint value={draft.localRoot} />
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`${id}-remote`}>{t('agentSsh.sync.remoteFolder', 'Remote folder')}</label>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy || !currentRemoteDir.trim()}
            onClick={() => onChange({ ...draft, remoteRoot: currentRemoteDir })}
          >
            {t('agentSsh.sync.useCurrent', 'Use current')}
          </Button>
        </div>
        <Input
          id={`${id}-remote`}
          required
          disabled={busy}
          title={draft.remoteRoot}
          value={draft.remoteRoot}
          onChange={(event) => onChange({ ...draft, remoteRoot: event.target.value })}
        />
        <SyncPathHint value={draft.remoteRoot} />
      </div>
      <div className="space-y-1">
        <span className="block font-medium">{t('agentSsh.sync.modeLabel', 'Sync mode')}</span>
        <AgentSshSyncModePicker
          value={draft.syncMode}
          disabled={busy}
          onChange={(syncMode) => onChange({ ...draft, syncMode })}
        />
      </div>
      <div className="rounded-lg border border-border/60">
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger type="button" variant="summary">
            <span className="text-xs">
              {t('agentSsh.sync.advancedOptions', 'Advanced options')}
            </span>
            <ChevronDown
              className={`size-3.5 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="space-y-2.5 px-2.5 pb-2.5 pt-1">
              <SyncOptionSelect
                label={t('agentSsh.sync.pollInterval', 'Auto-pull interval')}
                value={draft.pollIntervalMs}
                disabled={busy}
                options={[2000, 5000, 10000, 30000, 60000].map((v) => ({
                  value: v,
                  label: `${v / 1000} s`
                }))}
                onChange={(pollIntervalMs) => onChange({ ...draft, pollIntervalMs })}
              />
              <SyncOptionSelect<AgentSshSyncConflictPolicy>
                label={t('agentSsh.sync.conflictPolicyLabel', 'Conflict policy')}
                value={draft.conflictPolicy}
                disabled={busy}
                options={[
                  { value: 'ask', label: t('agentSsh.sync.conflictPolicy.ask', 'Ask') },
                  {
                    value: 'prefer-local',
                    label: t('agentSsh.sync.conflictPolicy.preferLocal', 'Prefer local')
                  },
                  {
                    value: 'prefer-remote',
                    label: t('agentSsh.sync.conflictPolicy.preferRemote', 'Prefer remote')
                  },
                  {
                    value: 'keep-both',
                    label: t('agentSsh.sync.conflictPolicy.keepBoth', 'Keep both')
                  }
                ]}
                onChange={(conflictPolicy) => onChange({ ...draft, conflictPolicy })}
              />
              <SyncOptionSelect
                label={t('agentSsh.sync.concurrency', 'Transfer concurrency')}
                value={draft.concurrency}
                disabled={busy}
                options={[4, 8, 12, 16].map((value) => ({ value, label: String(value) }))}
                onChange={(concurrency) => onChange({ ...draft, concurrency })}
              />
              <div className="space-y-1">
                <label htmlFor={`${id}-include`}>
                  {t(
                    'agentSsh.sync.includePatterns',
                    'Include patterns (comma-separated, optional)'
                  )}
                </label>
                <Input
                  id={`${id}-include`}
                  disabled={busy}
                  placeholder="src/**, *.ts"
                  value={draft.includes}
                  onChange={(event) => onChange({ ...draft, includes: event.target.value })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${id}-ignore`}>
                  {t('agentSsh.sync.ignorePatterns', 'Ignore patterns (comma-separated)')}
                </label>
                <Input
                  id={`${id}-ignore`}
                  disabled={busy}
                  value={draft.ignores}
                  onChange={(event) => onChange({ ...draft, ignores: event.target.value })}
                />
              </div>
              {switches.map(([field, label]) => (
                <div key={field} className="flex items-center justify-between gap-2">
                  <label htmlFor={`${id}-${field}`}>{label}</label>
                  <Switch
                    id={`${id}-${field}`}
                    size="compact"
                    disabled={busy}
                    checked={draft[field]}
                    onCheckedChange={(checked) => onChange({ ...draft, [field]: checked })}
                  />
                </div>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <div className="flex justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {t('agentSsh.sync.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!valid || busy}>
          {t('agentSsh.sync.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}
