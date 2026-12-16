import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Download,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  Upload
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  type AgentSshSyncApi,
  type AgentSshSyncProfile,
  type AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { AgentSshSyncProfileForm, type AgentSshSyncDraft as Draft } from './AgentSshSyncProfileForm'

type Props = {
  serverName: string
  currentRemoteDir: string
}

function createDraft(remoteDir: string, profile?: AgentSshSyncProfile): Draft {
  return {
    id: profile?.id,
    localRoot: profile?.localRoot ?? '',
    remoteRoot: profile?.remoteRoot ?? remoteDir,
    ignores: (profile?.ignorePatterns ?? DEFAULT_SFTP_SYNC_IGNORES).join(', '),
    autoUpload: profile?.autoUpload ?? true,
    deleteRemoteOnLocalDelete: profile?.deleteRemoteOnLocalDelete ?? false
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function runAsync(
  action: () => Promise<void>,
  onError: (message: string) => void,
  onDone: () => void
): Promise<void> {
  try {
    await action()
  } catch (error) {
    onError(errorMessage(error))
  } finally {
    onDone()
  }
}

function SyncLog({ events }: { events: AgentSshSyncState['recentEvents'] }) {
  const t = useTranslate()
  if (events.length === 0) {
    return null
  }
  return (
    <div className="space-y-1 border-t pt-2">
      <h4 className="text-xs font-medium text-muted-foreground">
        {t('agentSsh.sync.recentEvents', 'Recent activity')}
      </h4>
      <ul className="scrollbar-sleek max-h-32 space-y-1 overflow-y-auto text-xs">
        {events.map((event) => {
          const up = event.direction === 'up'
          const failed = event.status === 'error'
          const Icon = up ? ArrowUp : ArrowDown
          return (
            <li key={`${event.timestamp}-${event.direction}-${event.relativePath}-${event.status}`}>
              <div className="flex min-w-0 items-center gap-1.5">
                <Icon className="size-3 shrink-0" aria-hidden="true" />
                <span className="sr-only">
                  {up
                    ? t('agentSsh.sync.upload', 'Upload')
                    : t('agentSsh.sync.download', 'Download')}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono" title={event.relativePath}>
                  {event.relativePath}
                </span>
                <span className={failed ? 'text-destructive' : 'text-muted-foreground'}>
                  {failed ? t('agentSsh.sync.error', 'Error') : t('agentSsh.sync.ok', 'OK')}
                </span>
              </div>
              {failed && event.detail && (
                <p className="break-words pl-4 text-destructive">{event.detail}</p>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function ProfileCard({
  state,
  busy,
  confirming,
  onConfirmChange,
  onEdit,
  onAction
}: {
  state: AgentSshSyncState
  busy: boolean
  confirming: boolean
  onConfirmChange: (value: boolean) => void
  onEdit: () => void
  onAction: (action: 'push' | 'pull' | 'watch' | 'remove') => void
}) {
  const t = useTranslate()
  const { profile, syncing, watching, paused, lastError, recentEvents } = state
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
        <div className="min-w-0 flex-1 space-y-1">
          <div className="break-all font-mono" title={profile.localRoot}>
            <span className="sr-only">{t('agentSsh.sync.localFolder', 'Local folder')}</span>
            {profile.localRoot}
          </div>
          <div className="flex items-start gap-1 text-muted-foreground">
            <ArrowDown className="size-3 shrink-0" aria-hidden="true" />
            <span className="sr-only">{t('agentSsh.sync.remoteFolder', 'Remote folder')}</span>
            <span className="break-all font-mono" title={profile.remoteRoot}>
              {profile.remoteRoot}
            </span>
          </div>
        </div>
        <Badge variant={syncing || active ? 'secondary' : 'outline'}>{status}</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAction('push')}>
          <Upload />
          {t('agentSsh.sync.push', 'Push')}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAction('pull')}>
          <Download />
          {t('agentSsh.sync.pull', 'Pull')}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAction('watch')}>
          {active ? <Pause /> : <Play />}
          {active
            ? t('agentSsh.sync.pause', 'Pause')
            : paused
              ? t('agentSsh.sync.resume', 'Resume')
              : t('agentSsh.sync.startWatch', 'Start watch')}
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onEdit}>
          <Pencil />
          {t('agentSsh.sync.edit', 'Edit')}
        </Button>
        {!confirming && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onConfirmChange(true)}
          >
            <Trash2 />
            {t('agentSsh.sync.remove', 'Remove')}
          </Button>
        )}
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
      {lastError && (
        <p role="alert" className="break-words text-destructive">
          {lastError}
        </p>
      )}
      <SyncLog events={recentEvents} />
    </article>
  )
}

function SyncPanelContent({ api, serverName, currentRemoteDir }: Props & { api: AgentSshSyncApi }) {
  const t = useTranslate()
  const [states, setStates] = useState<AgentSshSyncState[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    let updated = false
    const unsubscribe = api.onStateChanged((next) => {
      updated = true
      if (live) {
        setStates(next)
      }
    })
    void api
      .list()
      .then((next) => {
        if (live && !updated) {
          setStates(next)
        }
      })
      .catch((reason: unknown) => {
        if (live && !updated) {
          setError(errorMessage(reason))
          setStates([])
        }
      })
    return () => {
      live = false
      unsubscribe()
    }
  }, [api])

  function run(action: () => Promise<void>) {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    void runAsync(action, setError, () => setBusy(false))
  }

  const profiles = states?.filter(({ profile }) => profile.serverName === serverName)
  return (
    <section className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{t('agentSsh.sync.title', 'SFTP Sync Plus')}</h2>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || Boolean(draft) || !states}
          onClick={() => {
            setRemoving(null)
            setDraft(createDraft(currentRemoteDir))
          }}
        >
          <Plus />
          {t('agentSsh.sync.addProfile', 'Add profile')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      {draft && (
        <AgentSshSyncProfileForm
          draft={draft}
          currentRemoteDir={currentRemoteDir}
          busy={busy}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onBrowse={() =>
            run(async () => {
              const folder = await api.pickLocalFolder()
              if (folder) {
                setDraft({ ...draft, localRoot: folder })
              }
            })
          }
          onSave={() =>
            run(async () => {
              const next = await api.save({
                id: draft.id,
                serverName,
                localRoot: draft.localRoot.trim(),
                remoteRoot: draft.remoteRoot.trim(),
                ignorePatterns: draft.ignores
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean),
                autoUpload: draft.autoUpload,
                deleteRemoteOnLocalDelete: draft.deleteRemoteOnLocalDelete
              })
              setStates(next)
              setDraft(null)
            })
          }
        />
      )}
      {!profiles && (
        <p className="text-xs text-muted-foreground">
          {t('agentSsh.sync.loading', 'Loading profiles…')}
        </p>
      )}
      {profiles?.length === 0 && !draft && !error && (
        <p className="text-xs text-muted-foreground">
          {t('agentSsh.sync.empty', 'Add a profile to sync a local folder with this server.')}
        </p>
      )}
      {profiles?.map((state) => {
        const { id } = state.profile
        return (
          <ProfileCard
            key={id}
            state={state}
            busy={busy || Boolean(draft)}
            confirming={removing === id}
            onConfirmChange={(value) => setRemoving(value ? id : null)}
            onEdit={() => {
              setRemoving(null)
              setDraft(createDraft(currentRemoteDir, state.profile))
            }}
            onAction={(action) =>
              run(async () => {
                if (action === 'remove') {
                  setStates(await api.remove(id))
                  setRemoving(null)
                } else if (action === 'watch') {
                  setStates(
                    state.watching || state.paused
                      ? await api.setPaused(id, !state.paused)
                      : await api.startWatch(id)
                  )
                } else {
                  const result = await api[action](id)
                  if (result.errors.length > 0) {
                    setError(result.errors.join('\n'))
                  }
                }
              })
            }
          />
        )
      })}
    </section>
  )
}

export function AgentSshSyncPanel(props: Props) {
  const t = useTranslate()
  const api: AgentSshSyncApi | undefined = window.api?.ssh?.agentSync
  if (!api) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        {t('agentSsh.sync.unavailable', 'SFTP sync is unavailable.')}
      </p>
    )
  }
  return <SyncPanelContent key={props.serverName} {...props} api={api} />
}
