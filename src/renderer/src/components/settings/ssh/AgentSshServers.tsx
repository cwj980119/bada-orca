import { useEffect, useState } from 'react'
import type {
  AgentSshEndpoint,
  AgentSshSettings
} from '../../../../../shared/remote-runtime/ssh/agent-ssh'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { formatSshErrorOrFallback } from './targets/ssh-user-facing-error'

const empty = { name: '', host: '', port: '22', username: '' }

export function AgentSshServers({ api }: { api: AgentSshSettings }): React.JSX.Element {
  const t = useTranslate()
  const [servers, setServers] = useState<AgentSshEndpoint[]>([])
  const [draft, setDraft] = useState(empty)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState('')
  const [password, setPassword] = useState('')
  const [removing, setRemoving] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const report = (err: unknown): void => setError(formatSshErrorOrFallback(err, String(err)))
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
    return () => {
      current = false
    }
  }, [api])
  const reset = (): void => {
    setOpen(false)
    setDraft(empty)
    setKey('')
    setPassword('')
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
    try {
      await action()
    } catch (err) {
      report(err)
    } finally {
      setBusy(false)
    }
  }
  const submit = async (): Promise<void> => {
    const endpoint = { ...draft, port: Number(draft.port) }
    if (!key) {
      setKey(await api.fingerprint(endpoint))
      return
    }
    setServers(await api.register({ ...endpoint, password, fingerprint: key }))
    reset()
    setMessage(t('agentSsh.saved', 'Login succeeded. Server saved.'))
  }
  const labels = {
    name: t('agentSsh.name', 'Server name'),
    host: t('agentSsh.host', 'IP address or hostname'),
    port: t('agentSsh.port', 'Port'),
    username: t('agentSsh.username', 'Username')
  }
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{t('agentSsh.title', 'SSH for agents')}</h3>
        {!open && (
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
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'agentSsh.description',
          'Local agents and bots can run commands by server name with this account’s permissions. No orcad installation is needed. Passwords are encrypted with the OS keychain.'
        )}
      </p>
      {servers.map((server) => (
        <div key={server.name} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{server.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {server.username}@{server.host}:{server.port}
            </p>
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
                    reset()
                  })
                }
              >
                {t('agentSsh.confirm', 'Delete saved login')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || open}
                onClick={() =>
                  void run(async () => {
                    setRemoving('')
                    await api.test(server.name)
                    setMessage(`${server.name} · ${t('agentSsh.success', 'Connected')}`)
                  })
                }
              >
                {t('agentSsh.test', 'Test connection')}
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
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void run(submit)
          }}
        >
          <fieldset disabled={busy || !!key} className="grid grid-cols-2 gap-3">
            {(['name', 'host', 'username', 'port'] as const).map((field) => (
              <div className="space-y-1.5" key={field}>
                <Label htmlFor={`agent-ssh-${field}`}>{labels[field]}</Label>
                <Input
                  id={`agent-ssh-${field}`}
                  required
                  autoComplete="off"
                  type={field === 'port' ? 'number' : 'text'}
                  min={1}
                  max={65535}
                  maxLength={field === 'name' ? 100 : 255}
                  value={draft[field]}
                  onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
                />
              </div>
            ))}
          </fieldset>
          {key && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                {t(
                  'agentSsh.key',
                  'Verify the host key fingerprint with your administrator before entering the password.'
                )}
              </p>
              <code className="block break-all text-xs">{key}</code>
              <Label htmlFor="agent-ssh-password">{t('agentSsh.password', 'Password')}</Label>
              <Input
                id="agent-ssh-password"
                type="password"
                required
                maxLength={4096}
                disabled={busy}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}>
              {t('agentSsh.cancel', 'Cancel')}
            </Button>
            {key && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setKey('')
                  setPassword('')
                  setError('')
                }}
              >
                {t('agentSsh.back', 'Back')}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={busy}>
              {key
                ? t('agentSsh.save', 'Trust, test and save')
                : t('agentSsh.check', 'Check host key')}
            </Button>
          </div>
        </form>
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
    </section>
  )
}
