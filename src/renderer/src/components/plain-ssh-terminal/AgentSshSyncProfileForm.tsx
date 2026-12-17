import { useId, useState } from 'react'
import { ArrowDown, ArrowLeftRight, ArrowUp, ChevronDown, FolderOpen, Hand } from 'lucide-react'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  syncModeFromFlags,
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
  ignores: string
  syncMode: AgentSshSyncMode
  deleteRemoteOnLocalDelete: boolean
}

export function createSyncDraft(
  remoteDir: string,
  profile?: AgentSshSyncProfile
): AgentSshSyncDraft {
  return {
    id: profile?.id,
    localRoot: profile?.localRoot ?? '',
    remoteRoot: profile?.remoteRoot ?? remoteDir,
    ignores: (profile?.ignorePatterns ?? DEFAULT_SFTP_SYNC_IGNORES).join(', '),
    syncMode: profile
      ? (profile.syncMode ?? syncModeFromFlags(profile.autoUpload, profile.autoPull))
      : 'upload-only',
    deleteRemoteOnLocalDelete: profile?.deleteRemoteOnLocalDelete ?? false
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
        {draft.localRoot.trim() && (
          <p
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={draft.localRoot}
          >
            {compactPathTail(draft.localRoot, 3)}
          </p>
        )}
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
        {draft.remoteRoot.trim() && (
          <p
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={draft.remoteRoot}
          >
            {compactPathTail(draft.remoteRoot, 3)}
          </p>
        )}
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
              <label
                htmlFor={`${id}-delete`}
                className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
              >
                <span>
                  {t(
                    'agentSsh.sync.deleteRemoteOnLocalDelete',
                    'Delete remote files on local delete'
                  )}
                </span>
                <Switch
                  id={`${id}-delete`}
                  size="compact"
                  disabled={busy}
                  checked={draft.deleteRemoteOnLocalDelete}
                  onCheckedChange={(checked) =>
                    onChange({ ...draft, deleteRemoteOnLocalDelete: checked })
                  }
                />
              </label>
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
