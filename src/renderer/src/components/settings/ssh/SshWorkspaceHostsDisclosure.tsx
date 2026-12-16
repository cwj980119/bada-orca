import type React from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'

export function SshWorkspaceHostsDisclosure({
  open,
  count,
  onToggle,
  children
}: {
  open: boolean
  count: number
  onToggle: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="rounded-lg border border-border/70">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-accent/40"
      >
        <span className="flex min-w-0 items-center gap-2">
          {open ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0">
            <span className="block text-sm font-medium">
              {t(
                'auto.components.settings.SshPane.remoteWorkspaceHosts',
                'Remote workspace hosts (requires orcad)'
              )}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                'auto.components.settings.SshPane.remoteWorkspaceHostsHelp',
                'For remote Git workspaces, file explorer, and port forwarding on servers where Node.js and orcad can be installed.'
              )}
            </span>
          </span>
        </span>
        <Badge variant="secondary" className="shrink-0">
          {count}
        </Badge>
      </button>
      {open ? <div className="space-y-3 border-t border-border/60 p-4">{children}</div> : null}
    </section>
  )
}
