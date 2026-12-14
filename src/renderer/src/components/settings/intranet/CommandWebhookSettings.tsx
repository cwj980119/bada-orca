import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WebhookAction,
  WebhookMode,
  WebhookScope,
  WebhookPanel
} from '../../../../../shared/intranet/command-webhooks'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function CommandWebhookSettings({
  scope
}: { scope?: WebhookScope } = {}): React.JSX.Element {
  const t = useTranslate()
  const [panel, setPanel] = useState<WebhookPanel>()
  const [selected, setSelected] = useState('')
  const [mode, setMode] = useState<WebhookMode>('inbox')
  const inbox = t('intranet.hooks.inbox', 'Messages · address only')
  const commands = t('intranet.hooks.commands', 'Commands · key required')
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let mounted = true
    void window.api.settings
      .commandWebhooks({ action: scope ? 'targets' : 'list' })
      .then((value) => {
        if (mounted) {
          setPanel(value)
        }
      })
      .catch(() => {
        if (mounted) {
          setFailed(true)
        }
      })
      .finally(() => {
        if (mounted) {
          setBusy(false)
        }
      })
    return () => {
      mounted = false
    }
  }, [scope])
  const execute = async (action: WebhookAction) => {
    setBusy(true)
    setFailed(false)
    try {
      const next = await window.api.settings.commandWebhooks(action)
      setPanel({ ...next, choices: next.choices ?? panel?.choices })
      setSelected('')
      setMode('inbox')
    } catch {
      setFailed(true)
    }
    setBusy(false)
  }
  const choice = scope
    ? panel?.choices?.find(({ target }) => target.kind === scope.kind && target.id === scope.id)
    : selected
      ? panel?.choices?.[Number(selected)]
      : undefined
  const hooks = panel?.hooks.filter(
    ({ target }) => !scope || (target.kind === scope.kind && target.id === scope.id)
  )
  const configured = panel && panel.status !== 'unconfigured'
  return (
    <SettingsGroup
      title={scope ? (choice?.label ?? scope.id) : t('intranet.hooks.title', 'Intranet webhooks')}
      description={t(
        'intranet.hooks.help',
        'Anyone with an inbox URL can send unverified messages. Commands require a separate address and key. Share addresses only with trusted services.'
      )}
    >
      <div data-settings-row="" className="space-y-3 py-4">
        {panel?.status === 'unconfigured' && (
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'intranet.hooks.setup',
              'Set ORCA_WEBHOOK_IP, ORCA_WEBHOOK_CERT and ORCA_WEBHOOK_KEY on this PC, then restart Orca. HTTPS uses port 9443 by default.'
            )}
          </p>
        )}
        {panel?.status === 'failed' && (
          <p role="alert" className="text-settings-detail text-destructive">
            {t(
              'intranet.hooks.listener',
              'Receiver stopped. Check the certificate, address, port and saved webhook file, then restart Orca.'
            )}
          </p>
        )}
        {configured && (
          <div className="flex flex-wrap items-center gap-2">
            {!scope && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void execute({ action: 'targets' })}
              >
                {t('intranet.hooks.load', 'Load local targets')}
              </Button>
            )}
            {panel.choices && (
              <div className="flex w-full flex-wrap items-center gap-2">
                <Select
                  value={mode}
                  onValueChange={(value) => setMode(value === 'commands' ? 'commands' : 'inbox')}
                  disabled={busy}
                >
                  <SelectTrigger aria-label={t('intranet.hooks.mode', 'Access')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inbox">{inbox}</SelectItem>
                    <SelectItem value="commands">{commands}</SelectItem>
                  </SelectContent>
                </Select>
                {!scope && (
                  <Select value={selected} onValueChange={setSelected} disabled={busy}>
                    <SelectTrigger className="min-w-0 flex-1">
                      <SelectValue
                        placeholder={t('intranet.hooks.target', 'Select a bot, chat or agent')}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {panel.choices.map(({ target, label }, i) => (
                        <SelectItem key={target.kind + target.id} value={String(i)}>
                          {target.kind} · {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !choice}
                  onClick={() =>
                    choice && void execute({ action: 'issue', target: choice.target, mode })
                  }
                >
                  {mode === 'inbox'
                    ? t('intranet.hooks.create', 'Create address')
                    : t('intranet.hooks.issue', 'Issue key')}
                </Button>
                {choice?.target.kind === 'bot' && (
                  <p className="w-full text-settings-detail text-muted-foreground">
                    {t(
                      'intranet.hooks.threadHelp',
                      'Include threadId to start or continue a separate chat. Without it, messages go to Home.'
                    )}
                  </p>
                )}
                {scope && !choice && (
                  <p className="text-settings-detail text-destructive">
                    {t('intranet.hooks.missing', 'This target is unavailable.')}
                  </p>
                )}
                {mode === 'commands' && (
                  <p className="w-full text-settings-detail text-muted-foreground">
                    {t(
                      'intranet.hooks.warning',
                      'The key holder can run commands with this target’s permissions.'
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {failed && (
          <p role="alert" className="text-settings-detail text-destructive">
            {t(
              'intranet.hooks.error',
              'Could not update webhooks. Reopen settings and check the target.'
            )}
          </p>
        )}
      </div>
      {hooks?.map((hook) => (
        <div data-settings-row="" key={hook.id} className="space-y-2 py-3">
          <p className="text-settings-detail text-muted-foreground">
            {hook.mode === 'inbox' ? inbox : commands}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm" title={hook.label}>
              {hook.label}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !configured}
              onClick={() => void execute({ action: 'readdress', id: hook.id })}
            >
              {t('intranet.hooks.readdress', 'Replace address')}
            </Button>
            {hook.mode === 'commands' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || !configured}
                onClick={() => void execute({ action: 'rotate', id: hook.id })}
              >
                {t('intranet.hooks.rotate', 'Replace key')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void execute({ action: 'disable', id: hook.id })}
            >
              {t('intranet.hooks.disable', 'Disable')}
            </Button>
          </div>
          {hook.url && (
            <div className="flex items-center gap-2">
              <Input
                readOnly
                aria-label={t('intranet.hooks.url', 'Webhook URL')}
                className="font-mono"
                value={hook.url}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(hook.url)
                    toast.success(t('intranet.hooks.copied', 'Address copied'))
                  } catch {
                    toast.error(
                      t('intranet.hooks.copyError', 'Select the address and copy it manually.')
                    )
                  }
                }}
              >
                {t('intranet.hooks.copy', 'Copy address')}
              </Button>
            </div>
          )}
          {panel?.issued?.id === hook.id && (
            <>
              <p className="text-settings-detail text-muted-foreground">
                {t(
                  'intranet.hooks.once',
                  'Copy this Authorization header now. The key is shown only once. Send POST requests with a JSON message.'
                )}
              </p>
              <Input
                readOnly
                aria-label={t('intranet.hooks.authorization', 'Authorization header')}
                className="font-mono"
                value={`Authorization: Bearer ${panel.issued.key}`}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setPanel({ ...panel, issued: undefined })}
              >
                {t('intranet.hooks.hide', 'Hide key')}
              </Button>
            </>
          )}
        </div>
      ))}
    </SettingsGroup>
  )
}
