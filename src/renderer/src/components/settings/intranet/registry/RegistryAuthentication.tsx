import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  IntranetSkillRegistrySettingsSchema,
  registryTokenSource,
  type IntranetSkillRegistrySettings,
  type RegistryAuthStatus
} from '../../../../../../shared/intranet/intranet-skill-registry'
import { McpSelectField } from '../mcp/McpFormField'

async function updateRegistryToken(
  method: 'intranet.skillsSaveSecret' | 'intranet.skillsClearSecret',
  configuration: IntranetSkillRegistrySettings,
  secret: string,
  callbacks: {
    saved: (status: RegistryAuthStatus) => void
    failed: (failure: unknown) => void
    finished: () => void
  }
) {
  try {
    const next = await callRuntimeRpc<RegistryAuthStatus>(
      { kind: 'local' },
      method,
      { configuration, ...(method === 'intranet.skillsSaveSecret' ? { secret } : {}) },
      { suppressFeatureInteraction: true }
    )
    callbacks.saved(next)
  } catch (failure) {
    callbacks.failed(failure)
  } finally {
    callbacks.finished()
  }
}

export function RegistryAuthentication({
  configuration,
  onChange,
  disabled,
  onBusyChange
}: {
  configuration: IntranetSkillRegistrySettings
  onChange: (patch: Partial<IntranetSkillRegistrySettings>) => void
  disabled: boolean
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [secret, setSecret] = useState('')
  const [status, setStatus] = useState<RegistryAuthStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = JSON.stringify(configuration)
  const live = useRef(false)
  const generation = useRef(0)
  const source = registryTokenSource(configuration)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    let active = true
    const requestedGeneration = ++generation.current
    setSecret('')
    setStatus(null)
    setError('')
    const parsed = IntranetSkillRegistrySettingsSchema.safeParse(JSON.parse(revision))
    if (parsed.success && parsed.data.baseUrl && registryTokenSource(parsed.data) === 'stored') {
      void callRuntimeRpc<RegistryAuthStatus>(
        { kind: 'local' },
        'intranet.skillsAuthStatus',
        { configuration: parsed.data },
        { suppressFeatureInteraction: true }
      )
        .then((next) => {
          if (active && generation.current === requestedGeneration) {
            setStatus(next)
          }
        })
        .catch(() => {
          if (active && generation.current === requestedGeneration) {
            setError(
              t(
                'intranet.registry.tokenStatusError',
                'Could not read the saved token. Check this PC’s secure storage.'
              )
            )
          }
        })
    }
    return () => {
      active = false
    }
  }, [revision, t])

  const run = (method: 'intranet.skillsSaveSecret' | 'intranet.skillsClearSecret') => {
    const parsed = IntranetSkillRegistrySettingsSchema.safeParse(configuration)
    if (!parsed.success || !parsed.data.baseUrl) {
      setError(
        t(
          'intranet.registry.tokenConfiguration',
          'Enter the Registry URL and confirm HTTP authentication if required before saving a token.'
        )
      )
      return
    }
    const requestedGeneration = ++generation.current
    const active = () => live.current && generation.current === requestedGeneration
    setBusy(true)
    onBusyChange(true)
    setError('')
    void updateRegistryToken(method, parsed.data, secret, {
      saved: (next) => {
        if (active()) {
          setStatus(next)
          setSecret('')
        }
      },
      failed: (failure) => {
        if (active()) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      },
      finished: () => {
        if (live.current) {
          setBusy(false)
          onBusyChange(false)
        }
      }
    })
  }

  return (
    <div className="space-y-3">
      <McpSelectField
        label={t('intranet.registry.authentication', 'Registry authentication')}
        value={source}
        disabled={disabled || busy}
        onChange={(value) => {
          if (!disabled && !busy && (value === 'stored' || value === 'env' || value === 'none')) {
            onChange({ tokenSource: value })
          }
        }}
        options={[
          { value: 'stored', label: t('intranet.registry.tokenStored', 'Enter JWT in Orca') },
          { value: 'env', label: t('intranet.registry.tokenEnvironment', 'Environment variable') },
          { value: 'none', label: t('intranet.registry.tokenNone', 'No authentication') }
        ]}
      />
      {source === 'stored' ? (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="skill-registry-token">{t('intranet.registry.jwt', 'JWT')}</Label>
            <Input
              id="skill-registry-token"
              type="password"
              value={secret}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled || busy}
              onChange={(event) => setSecret(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!disabled && !busy && secret.trim()) {
                    void run('intranet.skillsSaveSecret')
                  }
                }
              }}
              placeholder={
                status?.hasToken
                  ? t(
                      'intranet.registry.tokenReplace',
                      'Token saved. Paste a new token to replace it.'
                    )
                  : t('intranet.registry.tokenPlaceholder', 'Paste a JWT or Copy JSON here')
              }
              aria-invalid={Boolean(error)}
            />
          </div>
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'intranet.registry.tokenStoredHelp',
              'Paste a JWT or the JSON from Get JWT Token → Copy JSON. Orca encrypts it on this PC and applies it immediately after saving. Tokens are stored separately for each Registry URL.'
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || busy || !secret.trim()}
              onClick={() => void run('intranet.skillsSaveSecret')}
            >
              {busy
                ? t('intranet.registry.tokenUpdating', 'Updating token…')
                : t('intranet.registry.tokenSave', 'Save token')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || busy || !status?.hasToken}
              onClick={() => void run('intranet.skillsClearSecret')}
            >
              {t('intranet.registry.tokenClear', 'Remove saved token')}
            </Button>
          </div>
          <p role="status" className="text-settings-detail text-muted-foreground">
            {status?.hasToken
              ? t(
                  'intranet.registry.tokenSaved',
                  'A token is saved. Connect to verify Registry access.'
                )
              : t(
                  'intranet.registry.tokenRequired',
                  'Enter a token and save it before connecting.'
                )}
          </p>
        </>
      ) : source === 'env' ? (
        <div className="space-y-1.5">
          <Label htmlFor="skill-registry-token-env">
            {t('intranet.registry.tokenEnv', 'Token environment variable')}
          </Label>
          <Input
            id="skill-registry-token-env"
            value={configuration.tokenEnv}
            disabled={disabled || busy}
            onChange={(event) => onChange({ tokenEnv: event.target.value })}
            placeholder={t('intranet.registry.tokenEnvExample', 'MCP_REGISTRY_TOKEN')}
            className="font-mono"
          />
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'intranet.registry.tokenHelp',
              'Enter only the variable name. Set it before starting Orca; restart Orca after changing its value.'
            )}
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-settings-detail text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
