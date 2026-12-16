import { useState } from 'react'
import { Minus, RefreshCw, SquareTerminal, X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  minimizePlainSshPanel,
  reconnectPlainSshPanel,
  removePlainSshPanel,
  showAgentSshPanel,
  showPlainSshPanel,
  usePlainSshPanels,
  type PlainSshPanel
} from '@/ssh/plain-ssh-terminal-panels'
import { PlainSshTerminalView, type PlainSshTerminalPhase } from './PlainSshTerminalView'

export function plainSshUnmanagedNotice(t: Translate = translate): string {
  return t(
    'auto.components.plainSshTerminal.unmanaged',
    'Plain SSH — unmanaged. Not an Orca workspace: agents and tabs here aren’t tracked, and this terminal isn’t restored. Closing it ends the SSH session.'
  )
}

function phaseText(phase: PlainSshTerminalPhase, t: Translate = translate): string | null {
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

function HeaderIconButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A non-modal window over Orca; minimized windows wait in a strip at the bottom right. */
function PlainSshTerminalCard({ panel }: { panel: PlainSshPanel }): React.JSX.Element {
  const t = useTranslate()
  const [phaseState, setPhaseState] = useState<{
    nonce: number
    phase: PlainSshTerminalPhase
  }>({ nonce: panel.reconnectNonce, phase: { kind: 'opening' } })
  const phase: PlainSshTerminalPhase =
    phaseState.nonce === panel.reconnectNonce ? phaseState.phase : { kind: 'opening' }
  const setPhase = (next: PlainSshTerminalPhase): void =>
    setPhaseState({ nonce: panel.reconnectNonce, phase: next })
  const message = phaseText(phase, t)
  const canReconnect = phase.kind === 'failed' || phase.kind === 'ended'
  const notice =
    panel.source.kind === 'agent-ssh'
      ? t(
          'auto.components.plainSshTerminal.agentNotice',
          'Quick SSH session — closing this window ends the connection.'
        )
      : plainSshUnmanagedNotice(t)
  return (
    <section
      aria-label={t('auto.components.plainSshTerminal.title', 'Plain SSH · {{host}}', {
        host: panel.label
      })}
      data-plain-ssh-terminal={panel.id}
      // Keep minimized panels mounted to preserve their SSH session and scrollback.
      className={cn(
        'pointer-events-auto flex h-[26rem] w-[min(44rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-floating',
        // A failed open has only its error to show.
        phase.kind === 'failed' && 'h-auto',
        panel.minimized && 'hidden'
      )}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <SquareTerminal className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">
          {t('auto.components.plainSshTerminal.title', 'Plain SSH · {{host}}', {
            host: panel.label
          })}
        </div>
        <HeaderIconButton
          label={t('auto.components.plainSshTerminal.minimize', 'Minimize')}
          onClick={() => minimizePlainSshPanel(panel.id)}
        >
          <Minus />
        </HeaderIconButton>
        <HeaderIconButton
          label={t('auto.components.plainSshTerminal.close', 'Close and end session')}
          onClick={() => removePlainSshPanel(panel.id)}
        >
          <X />
        </HeaderIconButton>
      </header>
      <p className="border-b border-border bg-muted px-3 py-1.5 text-xs text-status-warning">
        {notice}
      </p>
      {message ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
          <p className="min-w-0 flex-1 text-xs text-destructive [overflow-wrap:anywhere]">
            {message}
          </p>
          {canReconnect ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => reconnectPlainSshPanel(panel.id)}
            >
              <RefreshCw className="size-3" />
              {t('auto.components.plainSshTerminal.reconnect', 'Reconnect')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {/* An empty terminal under a failed open's error would read as a live session. */}
      <div
        data-plain-ssh-screen
        className={cn('min-h-0 flex-1', phase.kind === 'failed' && 'hidden')}
      >
        <PlainSshTerminalView
          key={`${panel.id}:${panel.reconnectNonce}`}
          panelId={panel.id}
          source={panel.source}
          hidden={panel.minimized}
          onPhase={setPhase}
        />
      </div>
    </section>
  )
}

export function PlainSshTerminalPanels(): React.JSX.Element | null {
  const t = useTranslate()
  const panels = usePlainSshPanels()
  if (panels.length === 0) {
    return null
  }
  const minimized = panels.filter((panel) => panel.minimized)
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col items-end gap-2">
      {panels.map((panel) => (
        <PlainSshTerminalCard key={panel.id} panel={panel} />
      ))}
      {minimized.length > 0 ? (
        <div className="pointer-events-auto flex flex-wrap justify-end gap-2">
          {minimized.map((panel) => (
            <Button
              key={panel.id}
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                if (panel.source.kind === 'agent-ssh') {
                  showAgentSshPanel(panel.source.serverName, panel.label)
                } else {
                  showPlainSshPanel(panel.source.targetId, panel.label, {
                    quickOpen: panel.source.quickOpen
                  })
                }
              }}
            >
              <SquareTerminal />
              {t('auto.components.plainSshTerminal.title', 'Plain SSH · {{host}}', {
                host: panel.label
              })}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
