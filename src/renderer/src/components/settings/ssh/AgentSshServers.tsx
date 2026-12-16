import { useEffect, useState } from 'react'
import { Download, Pencil, SquareTerminal } from 'lucide-react'
import type {
  AgentSshAuthType,
  AgentSshServerSummary,
  AgentSshSettings
} from '../../../../../shared/remote-runtime/ssh/agent-ssh'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { notifyQuickSshServersChanged, openQuickSshTabOrPanel } from '@/ssh/quick-ssh-servers'
import { AgentSshConfigImportDialog, type AgentSshDraftSeed } from './AgentSshConfigImportDialog'
import { AgentSshServerForm } from './AgentSshServerForm'
import { formatSshErrorOrFallback } from './targets/ssh-user-facing-error'

async function runAsyncAction(
  action: () => Promise<void>,
  onError: (err: unknown) => void,
  onDone: () => void
): Promise<void> {
  try {
    await action()
  } catch (err) {
    onError(err)
  } finally {
    onDone()
  }
}

export function AgentSshServers({ api }: { api: AgentSshSettings }): React.JSX.Element {
  const t = useTranslate()
  const [servers, setServers] = useState<AgentSshServerSummary[]>([])
  const [defaultKeys, setDefaultKeys] = useState<string[]>([])
  const [editing, setEditing] = useState<AgentSshServerSummary | null>(null)
  const [seed, setSeed] = useState<AgentSshDraftSeed | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const report = (err: unknown): void =>
    setError(err === '' ? '' : formatSshErrorOrFallback(err, String(err)))
  const canOpenTerminal = Boolean(typeof window !== 'undefined' && window.api?.plainSsh)
  const canImportConfig = Boolean(typeof window !== 'undefined' && window.api?.ssh?.listConfigHosts)

  useEffect(() => {
    let current = true
    void api.list().then(
      (rows) => {
        if (current) {
          setServers(rows)
        }
      },
      (err) => {
        if (current) {
          report(err)
        }
      }
    )
    if (api.listDefaultKeys) {
      void api.listDefaultKeys().then(
        (keys) => {
          if (current) {
            setDefaultKeys(keys)
          }
        },
        () => {}
      )
    }
    return () => {
      current = false
    }
  }, [api])

  const reset = (): void => {
    setOpen(false)
    setEditing(null)
    setSeed(null)
    setError('')
    setRemoving('')
    setMessage('')
  }

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    setMessage('')
    setError('')
    await runAsyncAction(action, report, () => setBusy(false))
  }

  const authBadgeLabel = (type: AgentSshAuthType): string => {
    if (type === 'privateKey') {
      return t('agentSsh.authBadge.privateKey', 'Key')
    }
    if (type === 'agent') {
      return t('agentSsh.authBadge.agent', 'SSH Agent')
    }
    return t('agentSsh.authBadge.password', 'Password')
  }

  const formKey = editing
    ? `edit:${editing.name}`
    : seed
      ? `seed:${seed.name}:${seed.host}:${seed.port}`
      : 'new'

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {t('agentSsh.title', 'SSH servers (no server setup)')}
        </h3>
        {!open && (
          <div className="flex items-center gap-2">
            {canImportConfig && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setImportOpen(true)}
              >
                <Download className="size-3.5" />
                {t('agentSsh.importConfig', 'Import from ~/.ssh/config')}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                reset()
                setOpen(true)
              }}
            >
              {t('agentSsh.add', 'Add SSH server')}
            </Button>
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'agentSsh.description',
          'Open interactive SSH tabs from the + menu or Ctrl/Cmd+J without installing orcad on the server. Enable agent command execution per server when you want local agents and bots to run ssh_exec. Credentials are encrypted with the OS keychain.'
        )}
      </p>
      {servers.map((server) => (
        <div key={server.name} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="truncate text-sm font-medium">{server.name}</p>
              <Badge variant="secondary" className="shrink-0">
                {authBadgeLabel(server.authType)}
              </Badge>
              <Badge variant="outline" className="shrink-0">
                {server.allowAgentExec
                  ? t('agentSsh.execBadge.allowed', 'Agents allowed')
                  : t('agentSsh.execBadge.terminalOnly', 'Terminal only')}
              </Badge>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {server.username}@{server.host}:{server.port}
              {server.authType === 'privateKey' && server.keyPath ? ` · ${server.keyPath}` : ''}
            </p>
            {server.startupCommand && (
              <p className="truncate font-mono text-2xs text-muted-foreground">
                $ {server.startupCommand}
              </p>
            )}
          </div>
          {removing === server.name ? (
            <>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRemoving('')}>
                {t('agentSsh.cancel', 'Cancel')}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setServers(await api.remove(server.name))
                    notifyQuickSshServersChanged()
                    reset()
                  })
                }
              >
                {t('agentSsh.confirm', 'Delete saved login')}
              </Button>
            </>
          ) : (
            <>
              {canOpenTerminal && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || open}
                  onClick={() =>
                    openQuickSshTabOrPanel({
                      kind: 'agent-ssh',
                      serverName: server.name,
                      label: server.name
                    })
                  }
                >
                  <SquareTerminal className="size-3.5" />
                  {t('agentSsh.openTerminal', 'Terminal')}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={busy || open}
                onClick={() =>
                  void run(async () => {
                    setRemoving('')
                    await api.test(server.name)
                    setMessage(
                      `${server.name} · ${
                        server.allowAgentExec
                          ? t('agentSsh.successExec', 'Connected and exec verified')
                          : t('agentSsh.success', 'Connected')
                      }`
                    )
                  })
                }
              >
                {t('agentSsh.test', 'Test connection')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || open}
                onClick={() => {
                  reset()
                  setEditing(server)
                  setOpen(true)
                }}
              >
                <Pencil className="size-3.5" />
                {t('agentSsh.edit', 'Edit')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || open}
                onClick={() => setRemoving(server.name)}
              >
                {t('agentSsh.delete', 'Remove')}
              </Button>
            </>
          )}
        </div>
      ))}
      {open && (
        <AgentSshServerForm
          key={formKey}
          api={api}
          editing={editing}
          seed={seed}
          defaultKeys={defaultKeys}
          busy={busy}
          run={run}
          onSaved={(next, nextMessage) => {
            setServers(next)
            notifyQuickSshServersChanged()
            reset()
            setMessage(nextMessage)
          }}
          onMessage={setMessage}
          onError={report}
          onCancel={reset}
        />
      )}
      {busy && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('agentSsh.busy', 'Working…')}
        </p>
      )}
      {message && (
        <p role="status" className="text-xs">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      <AgentSshConfigImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onSelectSeed={(nextSeed) => {
          reset()
          setSeed(nextSeed)
          setOpen(true)
        }}
      />
    </section>
  )
}
