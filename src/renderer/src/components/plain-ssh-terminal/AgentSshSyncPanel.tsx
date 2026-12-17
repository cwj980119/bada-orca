import { useEffect, useState, type KeyboardEvent } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentSshSyncApi,
  AgentSshSyncConflictDiff,
  AgentSshSyncConflictResolution,
  AgentSshSyncDirection,
  AgentSshSyncPreview,
  AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { AgentSshSyncConflictDialog } from './AgentSshSyncConflictDialog'
import { AgentSshSyncProfileCard } from './AgentSshSyncProfileCard'
import {
  AgentSshSyncProfileForm,
  createSyncDraft as createDraft,
  type AgentSshSyncDraft as Draft
} from './AgentSshSyncProfileForm'

type Props = {
  serverName: string
  currentRemoteDir: string
}

type PendingAction = {
  id: string
  kind: 'preview-up' | 'preview-down' | 'push' | 'pull' | 'syncNow' | 'mode' | 'watch' | 'remove'
}

type ConflictDialogState = {
  profileId: string
  relativePath: string
  diff: AgentSshSyncConflictDiff | null
  loading: boolean
  resolving: boolean
  error: string | null
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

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
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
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
    void api.list().then(
      (next) => live && !updated && setStates(next),
      (reason: unknown) => {
        if (live && !updated) {
          setError(errorMessage(reason))
          setStates([])
        }
      }
    )
    return () => {
      live = false
      unsubscribe()
    }
  }, [api])

  const profiles = states?.filter(({ profile }) => profile.serverName === serverName)
  const firstProfile = profiles?.[0]
  const activeCount = profiles?.filter((state) => state.watching && !state.paused).length ?? 0
  const refreshing = Boolean(
    pendingAction || profiles?.some((state) => state.checking || state.syncing)
  )
  const blocked = busy || Boolean(draft) || Boolean(conflictDialog)
  const canCheck = firstProfile && !blocked && !firstProfile.checking && !firstProfile.syncing
  const checkLabel = t('agentSsh.sync.checkNow', 'Check now')

  function run(action: () => Promise<void>, pending: PendingAction | null = null) {
    if (busy) {
      return
    }
    setBusy(true)
    setPendingAction(pending)
    setError(null)
    void action()
      .catch((reason: unknown) => setError(errorMessage(reason)))
      .finally(() => {
        setPendingAction(null)
        setBusy(false)
      })
  }

  function syncNow(id: string) {
    run(
      async () => {
        setPreviewState(null)
        setStates(await api.syncNow(id))
      },
      { id, kind: 'syncNow' }
    )
  }

  function preparePreview(id: string, direction: AgentSshSyncDirection) {
    run(
      async () => {
        setRemoving(null)
        setPreviewState(null)
        const preview = await api.preview(id, direction)
        setPreviewState({ id, preview })
      },
      { id, kind: direction === 'up' ? 'preview-up' : 'preview-down' }
    )
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target
    if (
      !firstProfile ||
      !canCheck ||
      removing ||
      event.defaultPrevented ||
      event.repeat ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target) ||
      target.isContentEditable ||
      target.closest('input, textarea, select, [role="combobox"], [role="menu"], [role="dialog"]')
    ) {
      return
    }
    const key = event.key.toLowerCase()
    if (key !== 'r' && key !== 'p' && key !== 'l') {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const { id } = firstProfile.profile
    if (key === 'r') {
      syncNow(id)
    } else {
      preparePreview(id, key === 'p' ? 'up' : 'down')
    }
  }

  function openConflict(profileId: string, relativePath: string) {
    const dialog: ConflictDialogState = {
      profileId,
      relativePath,
      diff: null,
      loading: true,
      resolving: false,
      error: null
    }
    setConflictDialog(dialog)
    void api
      .readConflictDiff(profileId, relativePath)
      .then((diff) => {
        setConflictDialog((prev) => (prev === dialog ? { ...prev, diff, loading: false } : prev))
      })
      .catch((reason: unknown) => {
        setConflictDialog((prev) =>
          prev === dialog ? { ...prev, loading: false, error: errorMessage(reason) } : prev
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
          const remaining = prev.preview.conflicts.filter(
            (item) => item.relativePath !== relativePath
          )
          return { ...prev, preview: { ...prev.preview, conflicts: remaining } }
        })
      })
      .catch((reason: unknown) => {
        setConflictDialog((prev) =>
          prev ? { ...prev, resolving: false, error: errorMessage(reason) } : null
        )
      })
  }

  return (
    <section
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      aria-label={t('agentSsh.sync.panelTitle', 'Sync')}
      className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto text-foreground"
    >
      <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-sm font-medium">{t('agentSsh.sync.panelTitle', 'Sync')}</h2>
          {profiles && (
            <span role="status" className="text-[11px] tabular-nums text-muted-foreground">
              {pendingAction?.kind === 'preview-up' || pendingAction?.kind === 'preview-down'
                ? t('agentSsh.sync.preparing', 'Preparing…')
                : t('agentSsh.sync.activeCount', '{{count}} active', { count: activeCount })}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={checkLabel}
            aria-keyshortcuts="R"
            title={`${checkLabel} (R)`}
            disabled={!canCheck}
            onClick={() => {
              if (firstProfile) {
                syncNow(firstProfile.profile.id)
              }
            }}
          >
            <RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={blocked || !states}
            onClick={() => {
              setRemoving(null)
              setPreviewState(null)
              setDraft(createDraft(currentRemoteDir))
            }}
          >
            <Plus className="size-3.5" />
            {t('agentSsh.sync.addProfile', 'Add profile')}
          </Button>
        </div>
      </header>
      <div className="space-y-2 p-2">
        {error && (
          <p role="alert" className="whitespace-pre-wrap break-words text-xs text-destructive">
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
          const { id, localRoot } = state.profile
          const preview = previewState?.id === id ? previewState.preview : null
          return (
            <AgentSshSyncProfileCard
              key={id}
              state={state}
              busy={blocked}
              pendingAction={pendingAction?.id === id ? pendingAction.kind : null}
              confirming={removing === id}
              preview={preview}
              onConfirmChange={(value) => setRemoving(value ? id : null)}
              onEdit={() => {
                setRemoving(null)
                setPreviewState(null)
                setDraft(createDraft(currentRemoteDir, state.profile))
              }}
              onSyncNow={() => syncNow(id)}
              onOpenLocalFolder={() => run(() => api.openLocalFolder(localRoot))}
              onCancelPreview={() => setPreviewState(null)}
              onCancelSync={() =>
                void api.cancel(id).catch((reason: unknown) => setError(errorMessage(reason)))
              }
              onInspectConflict={(relativePath) => openConflict(id, relativePath)}
              onRunPreview={(options) => {
                if (!preview) {
                  return
                }
                const kind = preview.direction === 'up' ? 'push' : 'pull'
                run(
                  async () => {
                    setPreviewState(null)
                    const result = await api[kind](id, options)
                    if (result.errors.length > 0) {
                      setError(result.errors.join('\n'))
                    }
                  },
                  { id, kind }
                )
              }}
              onSyncModeChange={(mode) =>
                run(
                  async () => {
                    setStates(await api.setSyncMode(id, mode))
                  },
                  { id, kind: 'mode' }
                )
              }
              onAction={(action) => {
                if (action === 'push' || action === 'pull') {
                  preparePreview(id, action === 'push' ? 'up' : 'down')
                  return
                }
                run(
                  async () => {
                    if (action === 'remove') {
                      setStates(await api.remove(id))
                      setRemoving(null)
                      setPreviewState(null)
                    } else {
                      setStates(
                        state.watching || state.paused
                          ? await api.setPaused(id, !state.paused)
                          : await api.startWatch(id)
                      )
                    }
                  },
                  { id, kind: action }
                )
              }}
            />
          )
        })}
      </div>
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
