import { FolderOpen, KeyRound, Lock, ShieldCheck } from 'lucide-react'
import type {
  AgentSshAuthType,
  AgentSshServerSummary
} from '../../../../../shared/remote-runtime/ssh/agent-ssh'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useTranslate } from '@/i18n/use-translate'

type AgentSshAuthFieldsProps = {
  editing: AgentSshServerSummary | null
  endpointChanged: boolean
  fingerprint: string
  authType: AgentSshAuthType
  allowAgentExec: boolean
  password: string
  keyPath: string
  passphrase: string
  clearSavedPassphrase: boolean
  isPubKeySelected: boolean
  defaultKeys: readonly string[]
  canPickKeyFile: boolean
  busy: boolean
  onAuthTypeChange: (next: AgentSshAuthType) => void
  onAllowAgentExecChange: (next: boolean) => void
  onPasswordChange: (next: string) => void
  onKeyPathChange: (next: string) => void
  onPassphraseChange: (next: string) => void
  onToggleClearSavedPassphrase: () => void
  onPickKeyFile: () => void
}

export function AgentSshAuthFields({
  editing,
  endpointChanged,
  fingerprint,
  authType,
  allowAgentExec,
  password,
  keyPath,
  passphrase,
  clearSavedPassphrase,
  isPubKeySelected,
  defaultKeys,
  canPickKeyFile,
  busy,
  onAuthTypeChange,
  onAllowAgentExecChange,
  onPasswordChange,
  onKeyPathChange,
  onPassphraseChange,
  onToggleClearSavedPassphrase,
  onPickKeyFile
}: AgentSshAuthFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const passwordRequired = !(editing && editing.authType === 'password' && !endpointChanged)
  const authOptions: { id: AgentSshAuthType; label: string; icon: React.ReactNode }[] = [
    {
      id: 'password',
      label: t('agentSsh.authMode.password', 'Password'),
      icon: <Lock className="size-3.5" />
    },
    {
      id: 'privateKey',
      label: t('agentSsh.authMode.privateKey', 'Private key'),
      icon: <KeyRound className="size-3.5" />
    },
    {
      id: 'agent',
      label: t('agentSsh.authMode.agent', 'SSH Agent'),
      icon: <ShieldCheck className="size-3.5" />
    }
  ]

  return (
    <div className="space-y-3">
      {fingerprint && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {t(
              'agentSsh.key',
              'Verify the host key fingerprint with your administrator before authenticating.'
            )}
          </p>
          <code className="block break-all rounded bg-muted px-2 py-1 text-xs">{fingerprint}</code>
        </div>
      )}
      <div className="space-y-1.5">
        <Label>{t('agentSsh.authMethod', 'Authentication')}</Label>
        <div
          className="flex flex-wrap gap-1.5"
          role="radiogroup"
          aria-label={t('agentSsh.authMethod', 'Authentication')}
        >
          {authOptions.map((option) => (
            <Button
              key={option.id}
              type="button"
              size="sm"
              role="radio"
              aria-checked={authType === option.id}
              variant={authType === option.id ? 'secondary' : 'outline'}
              disabled={busy}
              onClick={() => onAuthTypeChange(option.id)}
            >
              {option.icon}
              {option.label}
            </Button>
          ))}
        </div>
      </div>
      {authType === 'password' && (
        <div className="space-y-1.5">
          <Label htmlFor="agent-ssh-password">{t('agentSsh.password', 'Password')}</Label>
          <Input
            id="agent-ssh-password"
            type="password"
            required={Boolean(fingerprint) && passwordRequired}
            maxLength={4096}
            disabled={busy}
            autoComplete="new-password"
            placeholder={
              passwordRequired
                ? undefined
                : t('agentSsh.keepPassword', 'Leave blank to keep the saved password')
            }
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
          />
        </div>
      )}
      {authType === 'privateKey' && (
        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <Label htmlFor="agent-ssh-key-path">{t('agentSsh.keyPath', 'Private key file')}</Label>
            <div className="flex gap-2">
              <Input
                id="agent-ssh-key-path"
                required={Boolean(fingerprint)}
                maxLength={1024}
                disabled={busy}
                autoComplete="off"
                aria-invalid={isPubKeySelected || undefined}
                placeholder={t('agentSsh.keyPathPlaceholder', '~/.ssh/id_ed25519')}
                value={keyPath}
                onChange={(event) => onKeyPathChange(event.target.value)}
              />
              {canPickKeyFile && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={onPickKeyFile}
                >
                  <FolderOpen className="size-3.5" />
                  {t('agentSsh.browseKey', 'Browse…')}
                </Button>
              )}
            </div>
            {isPubKeySelected && (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  'agentSsh.pubKeyError',
                  'Selected file looks like a public key (.pub). Choose the matching private key file instead.'
                )}
              </p>
            )}
            {defaultKeys.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-2xs text-muted-foreground">
                  {t('agentSsh.detectedKeys', 'Detected keys:')}
                </span>
                {defaultKeys.map((candidate) => (
                  <Button
                    key={candidate}
                    type="button"
                    size="xs"
                    variant={keyPath.trim() === candidate ? 'secondary' : 'outline'}
                    disabled={busy}
                    onClick={() => onKeyPathChange(candidate)}
                  >
                    <span className="font-mono">{candidate}</span>
                  </Button>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-ssh-passphrase">
              {t('agentSsh.passphrase', 'Passphrase (optional)')}
            </Label>
            <Input
              id="agent-ssh-passphrase"
              type="password"
              maxLength={4096}
              disabled={busy}
              autoComplete="new-password"
              placeholder={
                editing?.authType === 'privateKey' && editing.hasPassphrase && !clearSavedPassphrase
                  ? t('agentSsh.keepPassphrase', 'Leave blank to keep the saved passphrase')
                  : t('agentSsh.passphraseHint', 'Only required for encrypted private keys')
              }
              value={passphrase}
              onChange={(event) => onPassphraseChange(event.target.value)}
            />
            {editing?.authType === 'privateKey' && editing.hasPassphrase && !passphrase && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={onToggleClearSavedPassphrase}
              >
                {clearSavedPassphrase
                  ? t('agentSsh.restorePassphrase', 'Keep saved passphrase')
                  : t('agentSsh.clearPassphrase', 'Remove saved passphrase')}
              </Button>
            )}
          </div>
        </div>
      )}
      {authType === 'agent' && (
        <p className="text-xs text-muted-foreground">
          {t(
            'agentSsh.agentHelp',
            'Uses keys loaded in your OS SSH agent (SSH_AUTH_SOCK on macOS/Linux, OpenSSH Authentication Agent on Windows). No private key or password is stored by Orca.'
          )}
        </p>
      )}
      <label
        htmlFor="agent-ssh-allow-exec"
        className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/60 bg-background/60 p-2.5"
      >
        <Checkbox
          id="agent-ssh-allow-exec"
          checked={allowAgentExec}
          disabled={busy}
          onCheckedChange={(checked) => onAllowAgentExecChange(checked === true)}
          className="mt-0.5"
        />
        <span className="space-y-0.5">
          <span className="block text-xs font-medium text-foreground">
            {t('agentSsh.allowAgentExec', 'Allow agents and bots to run commands (ssh_exec)')}
          </span>
          <span className="block text-2xs text-muted-foreground">
            {t(
              'agentSsh.allowAgentExecHelp',
              'When enabled, connection tests also verify non-interactive command execution. Leave off for terminal-only servers.'
            )}
          </span>
        </span>
      </label>
    </div>
  )
}
