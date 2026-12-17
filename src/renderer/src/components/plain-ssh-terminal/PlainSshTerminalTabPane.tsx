import { useCallback, useState } from 'react'
import { FileCode2, FolderOpen, Loader2, RefreshCw, Server, Terminal, X } from 'lucide-react'
import type { AgentSshSftpReadResult } from '../../../../shared/remote-runtime/ssh/agent-ssh-sftp'
import type { PlainSshTabSource } from '../../../../shared/workspace-layout/terminal-tab-types'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatSshErrorOrFallback } from '../settings/ssh/targets/ssh-user-facing-error'
import { AgentSshSftpDrawer } from './AgentSshSftpDrawer'
import { AgentSshSftpFileEditor } from './AgentSshSftpFileEditor'
import { PlainSshTerminalView, type PlainSshTerminalPhase } from './PlainSshTerminalView'

type OpenRemoteFile = {
  path: string
  file: AgentSshSftpReadResult | null
  draft: string
  loading: boolean
  saving: boolean
  error: string | null
}

function statusText(phase: PlainSshTerminalPhase, t: Translate = translate): string | null {
  switch (phase.kind) {
    case 'opening':
    case 'open':
      return null
    case 'failed':
      return phase.message
    case 'ended':
      return phase.signal
        ? t(
            'auto.components.plainSshTerminal.endedBySignal',
            'ssh was stopped (signal {{signal}}). Close this window when you’re done reading.',
            { signal: phase.signal }
          )
        : t(
            'auto.components.plainSshTerminal.ended',
            'ssh exited with code {{code}}. Close this window when you’re done reading.',
            { code: phase.exitCode }
          )
  }
}

export function PlainSshTerminalTabPane({
  tabId,
  source,
  isVisible,
  onCloseTab
}: {
  tabId: string
  source: PlainSshTabSource
  isVisible: boolean
  onCloseTab: (reason: 'pty-exit' | 'user') => void
}): React.JSX.Element {
  const t = useTranslate()
  const [reconnectNonce, setReconnectNonce] = useState(0)
  const [filesOpen, setFilesOpen] = useState(false)
  const [drawerMounted, setDrawerMounted] = useState(false)
  const [openFiles, setOpenFiles] = useState<OpenRemoteFile[]>([])
  const [activeView, setActiveView] = useState<string>('terminal')
  const [phaseState, setPhaseState] = useState<{ nonce: number; phase: PlainSshTerminalPhase }>({
    nonce: 0,
    phase: { kind: 'opening' }
  })
  const phase: PlainSshTerminalPhase =
    phaseState.nonce === reconnectNonce ? phaseState.phase : { kind: 'opening' }
  const message =
    statusText(phase, t) ||
    (phase.kind === 'failed'
      ? t(
          'auto.components.plainSshTerminal.terminalUnavailable',
          'Orca couldn’t open a terminal here.'
        )
      : null)
  const canReconnect = phase.kind === 'failed' || phase.kind === 'ended'
  const sftpServerName = source.kind === 'agent-ssh' ? source.serverName : null
  const showToolbar = Boolean(message || canReconnect || sftpServerName)
  const sftpApi = window.api?.ssh?.agentSftp
  const fallbackError = t('agentSsh.sftp.failed', 'The remote file operation failed.')

  const loadRemoteFile = useCallback(
    (remotePath: string) => {
      if (!sftpServerName || !sftpApi) {
        return
      }
      setActiveView(remotePath)
      setOpenFiles((prev) => {
        const exists = prev.some((item) => item.path === remotePath)
        if (exists) {
          return prev.map((item) =>
            item.path === remotePath ? { ...item, loading: true, error: null } : item
          )
        }
        return [
          ...prev,
          { path: remotePath, file: null, draft: '', loading: true, saving: false, error: null }
        ]
      })
      void sftpApi
        .readFile(sftpServerName, remotePath)
        .then((result) => {
          setOpenFiles((prev) =>
            prev.map((item) =>
              item.path === remotePath
                ? { ...item, file: result, draft: result.content, loading: false, error: null }
                : item
            )
          )
        })
        .catch((error: unknown) => {
          setOpenFiles((prev) =>
            prev.map((item) =>
              item.path === remotePath
                ? {
                    ...item,
                    loading: false,
                    error: formatSshErrorOrFallback(error, fallbackError)
                  }
                : item
            )
          )
        })
    },
    [fallbackError, sftpApi, sftpServerName]
  )

  const handleOpenRemoteFile = useCallback(
    (remotePath: string) => {
      const existing = openFiles.find((item) => item.path === remotePath)
      if (existing && !existing.error) {
        setActiveView(remotePath)
        return
      }
      loadRemoteFile(remotePath)
    },
    [loadRemoteFile, openFiles]
  )

  const closeRemoteFile = useCallback(
    (remotePath: string) => {
      const next = openFiles.filter((item) => item.path !== remotePath)
      setOpenFiles(next)
      if (activeView === remotePath) {
        setActiveView(next.at(-1)?.path ?? 'terminal')
      }
    },
    [activeView, openFiles]
  )

  const saveRemoteFile = useCallback(
    (remotePath: string) => {
      const target = openFiles.find((item) => item.path === remotePath)
      if (!sftpServerName || !sftpApi || !target?.file || target.saving) {
        return
      }
      const nextContent = target.draft
      setOpenFiles((prev) =>
        prev.map((item) =>
          item.path === remotePath ? { ...item, saving: true, error: null } : item
        )
      )
      void sftpApi
        .writeFile(sftpServerName, remotePath, nextContent)
        .then(() => {
          setOpenFiles((prev) =>
            prev.map((item) =>
              item.path === remotePath && item.file
                ? { ...item, file: { ...item.file, content: nextContent }, saving: false }
                : item
            )
          )
        })
        .catch((error: unknown) => {
          setOpenFiles((prev) =>
            prev.map((item) =>
              item.path === remotePath
                ? {
                    ...item,
                    saving: false,
                    error: formatSshErrorOrFallback(error, fallbackError)
                  }
                : item
            )
          )
        })
    },
    [fallbackError, openFiles, sftpApi, sftpServerName]
  )

  const activeFile =
    activeView === 'terminal' ? null : (openFiles.find((item) => item.path === activeView) ?? null)

  return (
    <div
      className="flex size-full min-h-0 flex-col overflow-hidden bg-background"
      data-plain-ssh-tab={tabId}
    >
      {showToolbar ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
            {message ? (
              <p className="min-w-0 flex-1 text-xs text-destructive [overflow-wrap:anywhere]">
                {message}
              </p>
            ) : (
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {source.label}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {sftpServerName ? (
              <Button
                type="button"
                size="xs"
                variant={filesOpen ? 'secondary' : 'outline'}
                aria-pressed={filesOpen}
                onClick={() => {
                  setDrawerMounted(true)
                  setFilesOpen((prev) => !prev)
                }}
              >
                <FolderOpen className="size-3" />
                {t('agentSsh.sftp.toggleFiles', 'Files')}
              </Button>
            ) : null}
            {canReconnect ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setReconnectNonce((prev) => prev + 1)}
              >
                <RefreshCw className="size-3" />
                {t('auto.components.plainSshTerminal.reconnect', 'Reconnect')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {openFiles.length > 0 && (
            <div
              role="tablist"
              aria-label={t('agentSsh.sftp.openTabs', 'SSH session tabs')}
              className="scrollbar-sleek flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-muted/25 px-2 py-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'terminal'}
                onClick={() => setActiveView('terminal')}
                className={cn(
                  'flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors',
                  activeView === 'terminal'
                    ? 'bg-background font-medium text-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                <Terminal className="size-3" />
                <span>{t('agentSsh.sftp.terminalTab', 'Terminal')}</span>
              </button>
              {openFiles.map((item) => {
                const name = item.path.split('/').at(-1) || item.path
                const dirty = Boolean(item.file && item.draft !== item.file.content)
                const selected = activeView === item.path
                return (
                  <div
                    key={item.path}
                    className={cn(
                      'flex max-w-48 shrink-0 items-center gap-1 rounded px-2 py-1 text-xs transition-colors',
                      selected
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      title={item.path}
                      onClick={() => setActiveView(item.path)}
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      {item.loading || item.saving ? (
                        <Loader2 className="size-3 shrink-0 animate-spin" />
                      ) : (
                        <FileCode2 className="size-3 shrink-0" />
                      )}
                      <span className="truncate">{name}</span>
                      {dirty && (
                        <span
                          aria-label={t('agentSsh.sftp.unsaved', 'Unsaved')}
                          className="size-1.5 shrink-0 rounded-full bg-primary"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={t('agentSsh.sftp.closeTab', 'Close file')}
                      onClick={() => closeRemoteFile(item.path)}
                      className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div
            className={cn(
              'min-h-0 min-w-0 flex-1',
              (phase.kind === 'failed' || activeView !== 'terminal') && 'hidden'
            )}
          >
            <PlainSshTerminalView
              key={`${tabId}:${reconnectNonce}`}
              panelId={tabId}
              source={source}
              instanceId={tabId}
              hidden={!isVisible || activeView !== 'terminal'}
              onPhase={(next) => setPhaseState({ nonce: reconnectNonce, phase: next })}
              onCleanExit={() => onCloseTab('pty-exit')}
            />
          </div>
          {activeFile && (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {activeFile.error && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
                  <span className="truncate">{activeFile.error}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => loadRemoteFile(activeFile.path)}
                  >
                    <RefreshCw className="size-3" />
                    {t('agentSsh.sftp.retry', 'Retry')}
                  </Button>
                </div>
              )}
              {activeFile.loading && !activeFile.file ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                  <span>{t('agentSsh.sftp.loadingFile', 'Opening remote file…')}</span>
                </div>
              ) : activeFile.file ? (
                <AgentSshSftpFileEditor
                  file={activeFile.file}
                  draft={activeFile.draft}
                  saving={activeFile.saving}
                  reloading={activeFile.loading}
                  mainPane
                  onDraftChange={(value) =>
                    setOpenFiles((prev) =>
                      prev.map((item) =>
                        item.path === activeFile.path ? { ...item, draft: value } : item
                      )
                    )
                  }
                  onSave={() => saveRemoteFile(activeFile.path)}
                  onReload={() => loadRemoteFile(activeFile.path)}
                  onDownload={() => {
                    if (sftpServerName && sftpApi) {
                      void sftpApi.downloadFile(sftpServerName, activeFile.path)
                    }
                  }}
                  onBack={() => closeRemoteFile(activeFile.path)}
                />
              ) : null}
            </div>
          )}
        </div>
        {sftpServerName && drawerMounted ? (
          <div className={filesOpen ? 'flex h-full min-h-0' : 'hidden'}>
            <AgentSshSftpDrawer
              serverName={sftpServerName}
              onClose={() => setFilesOpen(false)}
              onOpenRemoteFile={handleOpenRemoteFile}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
