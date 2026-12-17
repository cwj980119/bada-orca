import { useId } from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { compactPathTail } from './AgentSshSyncProgressView'

export type AgentSshSyncDraft = {
  id?: string
  localRoot: string
  remoteRoot: string
  ignores: string
  autoUpload: boolean
  autoPull: boolean
  deleteRemoteOnLocalDelete: boolean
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
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-auto`}
          disabled={busy}
          checked={draft.autoUpload}
          onCheckedChange={(checked) => onChange({ ...draft, autoUpload: checked === true })}
        />
        <label htmlFor={`${id}-auto`}>{t('agentSsh.sync.autoUpload', 'Auto-upload on save')}</label>
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Checkbox
            id={`${id}-auto-pull`}
            disabled={busy}
            checked={draft.autoPull}
            onCheckedChange={(checked) => onChange({ ...draft, autoPull: checked === true })}
          />
          <label htmlFor={`${id}-auto-pull`}>
            {t('agentSsh.sync.autoPull', 'Auto-pull server changes (every 5s)')}
          </label>
        </div>
        <p className="pl-6 text-[11px] leading-snug text-muted-foreground">
          {t(
            'agentSsh.sync.autoPullHelp',
            'Downloads server-only edits automatically. Files modified on both sides are flagged as conflicts without overwriting.'
          )}
        </p>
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
