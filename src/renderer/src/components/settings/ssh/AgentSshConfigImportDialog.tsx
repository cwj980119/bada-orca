import { useEffect, useRef, useState } from 'react'
import { Loader2, Server } from 'lucide-react'
import type { AgentSshAuthType } from '../../../../../shared/remote-runtime/ssh/agent-ssh'
import type { SshConfigHostSummary } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { useTranslate } from '@/i18n/use-translate'

export type AgentSshDraftSeed = {
  name: string
  host: string
  port: string
  username: string
  authType: AgentSshAuthType
  keyPath: string
}

export function AgentSshConfigImportDialog({
  open,
  onOpenChange,
  onSelectSeed
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectSeed: (seed: AgentSshDraftSeed) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [hosts, setHosts] = useState<SshConfigHostSummary[]>([])
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(false)
  const [resolvingAlias, setResolvingAlias] = useState<string | null>(null)
  const [error, setError] = useState('')
  const pickGenerationRef = useRef(0)

  useEffect(() => {
    pickGenerationRef.current += 1
    if (!open) {
      setResolvingAlias(null)
      return
    }
    let active = true
    setHosts([])
    setLoading(true)
    setError('')
    setFilter('')
    void window.api?.ssh
      ?.listConfigHosts({ refresh: true })
      .then((result) => {
        if (active) {
          setHosts(result?.hosts ?? [])
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [open])

  const normalizedFilter = filter.trim().toLowerCase()
  const filtered = normalizedFilter
    ? hosts.filter(
        (host) =>
          host.alias.toLowerCase().includes(normalizedFilter) ||
          (host.hostname ?? '').toLowerCase().includes(normalizedFilter) ||
          (host.username ?? '').toLowerCase().includes(normalizedFilter)
      )
    : hosts

  const handlePick = async (entry: SshConfigHostSummary): Promise<void> => {
    if (resolvingAlias) {
      return
    }
    const generation = ++pickGenerationRef.current
    setResolvingAlias(entry.alias)
    setError('')
    try {
      const resolved = await window.api?.ssh?.resolveConfigHost({ alias: entry.alias })
      if (pickGenerationRef.current !== generation) {
        return
      }
      const host = resolved?.hostname || entry.hostname || entry.alias
      const port = String(resolved?.port ?? entry.port ?? 22)
      const username = resolved?.username || entry.username || ''
      const keyPath = resolved?.identityFiles?.[0] ?? entry.identityFile ?? ''
      const authType: AgentSshAuthType = keyPath ? 'privateKey' : 'agent'
      onSelectSeed({
        name: entry.alias,
        host,
        port,
        username,
        authType,
        keyPath
      })
      onOpenChange(false)
    } catch (err) {
      if (pickGenerationRef.current === generation) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (pickGenerationRef.current === generation) {
        setResolvingAlias(null)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-4rem)] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle>{t('agentSsh.importConfigTitle', 'Import from ~/.ssh/config')}</DialogTitle>
          <DialogDescription>
            {t(
              'agentSsh.importConfigDescription',
              'Select a host alias to prefill server details. You will verify the host key fingerprint before saving.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 overflow-y-auto scrollbar-sleek">
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t('agentSsh.importConfigSearch', 'Filter hosts…')}
            autoComplete="off"
          />
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t('agentSsh.busy', 'Working…')}
            </div>
          ) : filtered.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t('agentSsh.importConfigEmpty', 'No SSH config hosts found.')}
            </p>
          ) : (
            <div className="space-y-1">
              {filtered.map((entry) => {
                const detailHost = entry.hostname || entry.alias
                const detail = entry.username ? `${entry.username}@${detailHost}` : detailHost
                return (
                  <button
                    key={entry.alias}
                    type="button"
                    disabled={resolvingAlias !== null}
                    onClick={() => void handlePick(entry)}
                    className="flex w-full items-center gap-2.5 rounded-md border border-transparent px-2.5 py-2 text-left transition-colors hover:bg-accent disabled:opacity-50"
                  >
                    <Server className="size-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">{entry.alias}</p>
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {detail}
                        {entry.port && entry.port !== 22 ? `:${entry.port}` : ''}
                      </p>
                    </div>
                    {resolvingAlias === entry.alias ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('agentSsh.cancel', 'Cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
