import { useState } from 'react'
import { FolderOpen, RefreshCw, Server } from 'lucide-react'
import type { PlainSshTabSource } from '../../../../shared/workspace-layout/terminal-tab-types'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentSshSftpDrawer } from './AgentSshSftpDrawer'
import { PlainSshTerminalView, type PlainSshTerminalPhase } from './PlainSshTerminalView'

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
                onClick={() => setFilesOpen((prev) => !prev)}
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
        <div className={cn('min-h-0 min-w-0 flex-1', phase.kind === 'failed' && 'hidden')}>
          <PlainSshTerminalView
            key={`${tabId}:${reconnectNonce}`}
            panelId={tabId}
            source={source}
            instanceId={tabId}
            hidden={!isVisible}
            onPhase={(next) => setPhaseState({ nonce: reconnectNonce, phase: next })}
            onCleanExit={() => onCloseTab('pty-exit')}
          />
        </div>
        {sftpServerName && filesOpen ? (
          <AgentSshSftpDrawer serverName={sftpServerName} onClose={() => setFilesOpen(false)} />
        ) : null}
      </div>
    </div>
  )
}
