import { useState } from 'react'
import type {
  AgentSshAuth,
  AgentSshAuthType,
  AgentSshServerSummary,
  AgentSshSettings
} from '../../../../../shared/remote-runtime/ssh/agent-ssh'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { AgentSshAuthFields } from './AgentSshAuthFields'
import type { AgentSshDraftSeed } from './AgentSshConfigImportDialog'

const EMPTY_DRAFT = { name: '', host: '', port: '22', username: '' }
const PUB_KEY_PATTERN = /\.pub$/i

type VerifiedHostKey = {
  host: string
  port: number
  fingerprint: string
}

type AgentSshServerFormProps = {
  api: AgentSshSettings
  editing: AgentSshServerSummary | null
  seed?: AgentSshDraftSeed | null
  defaultKeys: readonly string[]
  busy: boolean
  run: (action: () => Promise<void>) => Promise<void>
  onSaved: (servers: AgentSshServerSummary[], message: string) => void
  onMessage: (message: string) => void
  onError: (error: unknown) => void
  onCancel: () => void
}

export function AgentSshServerForm({
  api,
  editing,
  seed = null,
  defaultKeys,
  busy,
  run,
  onSaved,
  onMessage,
  onError,
  onCancel
}: AgentSshServerFormProps): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(
    editing
      ? {
          name: editing.name,
          host: editing.host,
          port: String(editing.port),
          username: editing.username
        }
      : seed
        ? {
            name: seed.name,
            host: seed.host,
            port: seed.port,
            username: seed.username
          }
        : EMPTY_DRAFT
  )
  const [verifiedHostKey, setVerifiedHostKey] = useState<VerifiedHostKey | null>(
    editing ? { host: editing.host, port: editing.port, fingerprint: editing.fingerprint } : null
  )
  const [authType, setAuthType] = useState<AgentSshAuthType>(
    editing?.authType ?? seed?.authType ?? 'password'
  )
  const [allowAgentExec, setAllowAgentExec] = useState<boolean>(editing?.allowAgentExec ?? false)
  const [startupCommand, setStartupCommand] = useState<string>(editing?.startupCommand ?? '')
  const [password, setPassword] = useState('')
  const [keyPath, setKeyPath] = useState(editing?.keyPath ?? seed?.keyPath ?? '')
  const [passphrase, setPassphrase] = useState('')
  const [clearSavedPassphrase, setClearSavedPassphrase] = useState(false)
  const [pendingAllowlistHost, setPendingAllowlistHost] = useState<string | null>(null)

  const currentHost = draft.host.trim()
  const currentPort = Number(draft.port)
  const endpointChanged =
    editing !== null && (currentHost !== editing.host || currentPort !== editing.port)
  // Bind each verified fingerprint to the exact host/port that produced it.
  const effectiveFingerprint =
    verifiedHostKey && verifiedHostKey.host === currentHost && verifiedHostKey.port === currentPort
      ? verifiedHostKey.fingerprint
      : ''

  const isPubKeySelected = authType === 'privateKey' && PUB_KEY_PATTERN.test(keyPath.trim())

  const buildAuthForSubmit = (): { auth?: AgentSshAuth; keepSavedPassphrase?: boolean } => {
    if (authType === 'agent') {
      return { auth: { type: 'agent' } }
    }
    if (authType === 'password') {
      if (editing && editing.authType === 'password' && !endpointChanged && !password) {
        return { auth: undefined }
      }
      return { auth: { type: 'password', password } }
    }
    const keepSavedPassphrase =
      Boolean(editing && editing.authType === 'privateKey' && editing.hasPassphrase) &&
      !passphrase &&
      !clearSavedPassphrase
    return {
      auth: {
        type: 'privateKey',
        keyPath,
        ...(passphrase ? { passphrase } : {})
      },
      ...(keepSavedPassphrase ? { keepSavedPassphrase: true } : {})
    }
  }

  const verifyCurrentHostKey = async (): Promise<string> => {
    const endpoint = { ...draft, host: currentHost, port: currentPort }
    const nextFingerprint = await api.fingerprint({
      ...endpoint,
      ...(editing ? { excludeName: editing.name } : {})
    })
    setVerifiedHostKey({ host: currentHost, port: currentPort, fingerprint: nextFingerprint })
    return nextFingerprint
  }

  const submit = async (skipAllowlistCheck = false): Promise<void> => {
    const endpoint = { ...draft, host: currentHost, port: currentPort }
    if (!skipAllowlistCheck && api.checkIntranetHost && currentHost) {
      const check = await api.checkIntranetHost(currentHost)
      if (!check.allowed) {
        setPendingAllowlistHost(check.normalizedHost || currentHost)
        return
      }
    }
    setPendingAllowlistHost(null)
    if (!effectiveFingerprint) {
      await verifyCurrentHostKey()
      onMessage(
        t(
          'agentSsh.keyVerified',
          'Host key verified. Review the fingerprint below and click Trust, test and save.'
        )
      )
      return
    }
    if (isPubKeySelected) {
      onError(
        t(
          'agentSsh.pubKeyError',
          'Selected file looks like a public key (.pub). Choose the matching private key file instead.'
        )
      )
      return
    }
    const { auth, keepSavedPassphrase } = buildAuthForSubmit()
    if (editing) {
      const next = await api.update({
        ...endpoint,
        previousName: editing.name,
        fingerprint: effectiveFingerprint,
        allowAgentExec,
        startupCommand,
        ...(auth ? { auth } : {}),
        ...(keepSavedPassphrase ? { keepSavedPassphrase: true } : {})
      })
      onSaved(next, t('agentSsh.updated', 'Login succeeded. Server updated.'))
      return
    }
    if (!auth) {
      return
    }
    const trimmedStartup = startupCommand.trim()
    const next = await api.register({
      ...endpoint,
      auth,
      fingerprint: effectiveFingerprint,
      allowAgentExec,
      ...(trimmedStartup ? { startupCommand: trimmedStartup } : {})
    })
    onSaved(next, t('agentSsh.saved', 'Login succeeded. Server saved.'))
  }

  const approveAllowlistAndContinue = async (): Promise<void> => {
    if (!pendingAllowlistHost || !api.allowIntranetHost) {
      return
    }
    const result = await api.allowIntranetHost(pendingAllowlistHost)
    if (!result.allowed) {
      onError(
        t('agentSsh.allowlistFailed', 'Could not add {{host}} to the Intranet allowlist.', {
          host: pendingAllowlistHost
        })
      )
      return
    }
    setPendingAllowlistHost(null)
    await submit(true)
  }

  const pickKeyFile = async (): Promise<void> => {
    if (!api.pickKeyFile || busy) {
      return
    }
    try {
      const chosen = await api.pickKeyFile()
      if (chosen) {
        setKeyPath(chosen)
        onError('')
      }
    } catch (err) {
      onError(err)
    }
  }

  const labels = {
    name: t('agentSsh.name', 'Server name'),
    host: t('agentSsh.host', 'IP address or hostname'),
    port: t('agentSsh.port', 'Port'),
    username: t('agentSsh.username', 'Username')
  }

  return (
    <form
      className="space-y-3 rounded-md border border-border/60 bg-muted/20 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => submit())
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">
          {editing
            ? t('agentSsh.editTitle', 'Edit SSH server · {{name}}', { name: editing.name })
            : t('agentSsh.add', 'Add SSH server')}
        </p>
        {effectiveFingerprint && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await verifyCurrentHostKey()
                onMessage(t('agentSsh.keyRefreshed', 'Host key fingerprint refreshed.'))
              })
            }
          >
            {t('agentSsh.recheckKey', 'Re-check host key')}
          </Button>
        )}
      </div>
      <fieldset disabled={busy} className="grid grid-cols-2 gap-3">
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
              onChange={(event) => {
                setDraft({ ...draft, [field]: event.target.value })
                if (field === 'host') {
                  setPendingAllowlistHost(null)
                }
              }}
            />
          </div>
        ))}
      </fieldset>
      <AgentSshAuthFields
        editing={editing}
        endpointChanged={endpointChanged}
        fingerprint={effectiveFingerprint}
        authType={authType}
        allowAgentExec={allowAgentExec}
        password={password}
        keyPath={keyPath}
        passphrase={passphrase}
        clearSavedPassphrase={clearSavedPassphrase}
        isPubKeySelected={isPubKeySelected}
        defaultKeys={defaultKeys}
        canPickKeyFile={Boolean(api.pickKeyFile)}
        busy={busy}
        onAuthTypeChange={(next) => {
          setAuthType(next)
          onError('')
        }}
        onAllowAgentExecChange={setAllowAgentExec}
        onPasswordChange={setPassword}
        onKeyPathChange={(next) => {
          setKeyPath(next)
          onError('')
        }}
        onPassphraseChange={(next) => {
          setPassphrase(next)
          if (next) {
            setClearSavedPassphrase(false)
          }
        }}
        onToggleClearSavedPassphrase={() => setClearSavedPassphrase((prev) => !prev)}
        onPickKeyFile={() => void pickKeyFile()}
      />
      <div className="space-y-1.5">
        <Label htmlFor="agent-ssh-startup-command">
          {t('agentSsh.startupCommand', 'Startup command (optional)')}
        </Label>
        <Input
          id="agent-ssh-startup-command"
          autoComplete="off"
          disabled={busy}
          maxLength={4096}
          placeholder={t('agentSsh.startupCommandPlaceholder', 'e.g. tmux attach || tmux')}
          value={startupCommand}
          onChange={(event) => setStartupCommand(event.target.value)}
        />
        <p className="text-2xs text-muted-foreground">
          {t(
            'agentSsh.startupCommandHelp',
            'Sent automatically once after opening an interactive SSH terminal tab.'
          )}
        </p>
      </div>
      {pendingAllowlistHost && (
        <div
          role="alert"
          className="space-y-2 rounded-md border border-border bg-muted/50 p-3 text-xs"
        >
          <p className="text-foreground">
            {t(
              'agentSsh.allowlistPrompt',
              '{{host}} is not in the Intranet allowlist. Add this host to the allowlist and continue?',
              { host: pendingAllowlistHost }
            )}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => setPendingAllowlistHost(null)}
            >
              {t('agentSsh.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={busy}
              onClick={() => void run(approveAllowlistAndContinue)}
            >
              {t('agentSsh.allowlistApprove', 'Add to allowlist and continue')}
            </Button>
          </div>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          {t('agentSsh.cancel', 'Cancel')}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={busy || (Boolean(effectiveFingerprint) && isPubKeySelected)}
        >
          {effectiveFingerprint
            ? editing
              ? t('agentSsh.saveChanges', 'Test and save changes')
              : t('agentSsh.save', 'Trust, test and save')
            : t('agentSsh.check', 'Check host key')}
        </Button>
      </div>
    </form>
  )
}
