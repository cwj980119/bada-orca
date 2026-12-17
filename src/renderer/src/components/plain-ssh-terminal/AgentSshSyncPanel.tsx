import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_SFTP_SYNC_IGNORES,
  type AgentSshSyncApi,
  type AgentSshSyncConflictDiff,
  type AgentSshSyncConflictResolution,
  type AgentSshSyncMode,
  type AgentSshSyncPreview,
  type AgentSshSyncProfile,
  type AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { AgentSshSyncConflictDialog } from './AgentSshSyncConflictDialog'
import { AgentSshSyncProfileCard } from './AgentSshSyncProfileCard'
import { AgentSshSyncProfileForm, type AgentSshSyncDraft as Draft } from './AgentSshSyncProfileForm'

type Props = {
  serverName: string
  currentRemoteDir: string
}

type ConflictDialogState = {
  profileId: string
  relativePath: string
  diff: AgentSshSyncConflictDiff | null
  loading: boolean
  resolving: boolean
  error: string | null
}

function createDraft(remoteDir: string, profile?: AgentSshSyncProfile): Draft {
  const syncMode: AgentSshSyncMode =
    profile?.syncMode ??
    (profile
      ? profile.autoUpload && profile.autoPull
        ? 'bidirectional'
        : profile.autoUpload
          ? 'upload-only'
          : profile.autoPull
            ? 'pull-only'
            : 'manual'
      : 'upload-only')
  return {
    id: profile?.id,
    localRoot: profile?.localRoot ?? '',
    remoteRoot: profile?.remoteRoot ?? remoteDir,
    ignores: (profile?.ignorePatterns ?? DEFAULT_SFTP_SYNC_IGNORES).join(', '),
    syncMode,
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

function SyncPanelContent({ api, serverName, currentRemoteDir }: Props & { api: AgentSshSyncApi }) {
  const t = useTranslate()
  const [states, setStates] = useState<AgentSshSyncState[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<{
    id: string
    preview: AgentSshSyncPreview
  } | null>(null)
  const [conflictDialog, setConflictDialog] = useState<ConflictDialogState | null>(null)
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

  function openConflict(profileId: string, relativePath: string) {
    setConflictDialog({
      profileId,
      relativePath,
      diff: null,
      loading: true,
      resolving: false,
      error: null
    })
    void api
      .readConflictDiff(profileId, relativePath)
      .then((diff) => {
        setConflictDialog((prev) =>
          prev?.profileId === profileId && prev.relativePath === relativePath
            ? { ...prev, diff, loading: false }
            : prev
        )
      })
      .catch((reason: unknown) => {
        setConflictDialog((prev) =>
          prev?.profileId === profileId && prev.relativePath === relativePath
            ? { ...prev, loading: false, error: errorMessage(reason) }
            : prev
        )
      })
  }

  function handleResolveConflict(resolution: AgentSshSyncConflictResolution) {
    if (!conflictDialog || conflictDialog.resolving) {
      return
    }
    const { profileId, relativePath } = conflictDialog
    setConflictDialog((prev) => (prev ? { ...prev, resolving: true, error: null } : null))
    void api
      .resolveConflict(profileId, relativePath, resolution)
      .then((next) => {
        setStates(next)
        setConflictDialog(null)
        setPreviewState((prev) => {
          if (!prev || prev.id !== profileId) {
            return prev
          }
          const remaining = prev.preview.conflicts.filter((c) => c.relativePath !== relativePath)
          return { ...prev, preview: { ...prev.preview, conflicts: remaining } }
        })
      })
      .catch((reason: unknown) => {
        setConflictDialog((prev) =>
          prev ? { ...prev, resolving: false, error: errorMessage(reason) } : null
        )
      })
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
            setPreviewState(null)
            setDraft(createDraft(currentRemoteDir))
          }}
        >
          <Plus />
          {t('agentSsh.sync.addProfile', 'Add profile')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'agentSsh.sync.guide',
          'Push copies Local → Remote; Pull copies Remote → Local. Unchanged files are skipped automatically, and newer files on the target side trigger a conflict warning before overwriting.'
        )}
      </p>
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
                syncMode: draft.syncMode,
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
          <AgentSshSyncProfileCard
            key={id}
            state={state}
            busy={busy || Boolean(draft)}
            confirming={removing === id}
            preview={previewState?.id === id ? previewState.preview : null}
            onConfirmChange={(value) => setRemoving(value ? id : null)}
            onEdit={() => {
              setRemoving(null)
              setPreviewState(null)
              setDraft(createDraft(currentRemoteDir, state.profile))
            }}
            onCancelPreview={() => setPreviewState(null)}
            onCancelSync={() => void api.cancel(id)}
            onInspectConflict={(relativePath) => openConflict(id, relativePath)}
            onRunPreview={(options) => {
              const direction = previewState?.preview.direction
              if (!direction) {
                return
              }
              setPreviewState(null)
              run(async () => {
                const result =
                  direction === 'up' ? await api.push(id, options) : await api.pull(id, options)
                if (result.errors.length > 0) {
                  setError(result.errors.join('\n'))
                }
              })
            }}
            onSyncModeChange={(mode) =>
              run(async () => {
                setStates(await api.setSyncMode(id, mode))
              })
            }
            onAction={(action) =>
              run(async () => {
                if (action === 'remove') {
                  setStates(await api.remove(id))
                  setRemoving(null)
                  setPreviewState(null)
                } else if (action === 'watch') {
                  setStates(
                    state.watching || state.paused
                      ? await api.setPaused(id, !state.paused)
                      : await api.startWatch(id)
                  )
                } else {
                  const direction = action === 'push' ? 'up' : 'down'
                  const preview = await api.preview(id, direction)
                  setPreviewState({ id, preview })
                }
              })
            }
          />
        )
      })}
      {conflictDialog && (
        <AgentSshSyncConflictDialog
          open
          relativePath={conflictDialog.relativePath}
          diff={conflictDialog.diff}
          loading={conflictDialog.loading}
          resolving={conflictDialog.resolving}
          error={conflictDialog.error}
          onClose={() => setConflictDialog(null)}
          onResolve={handleResolveConflict}
        />
      )}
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
