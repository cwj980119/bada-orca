import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Textarea } from '../../../ui/textarea'
import { McpSelectField } from '../mcp/McpFormField'
import {
  RegistryCatalogRegisterParams,
  type RegistryCatalogRegisterInput
} from '../../../../../../shared/intranet/intranet-registry-catalog'

export function RegistryServiceRegistration({
  kind,
  disabled,
  onSubmit
}: {
  kind: 'mcp' | 'agent'
  disabled: boolean
  onSubmit: (input: RegistryCatalogRegisterInput) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [url, setUrl] = useState('')
  const [path, setPath] = useState('')
  const [transport, setTransport] = useState<'http' | 'sse'>('http')
  const [visibility, setVisibility] = useState<'private' | 'group' | 'public'>('private')
  const [groups, setGroups] = useState('')
  const [error, setError] = useState('')
  const submit = () => {
    const parsed = RegistryCatalogRegisterParams.safeParse({
      kind,
      name,
      description,
      url,
      path,
      transport,
      visibility,
      groups: groups
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    })
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    setError('')
    onSubmit(parsed.data)
  }
  return (
    <details data-settings-row="" className="py-3">
      <summary className="cursor-pointer text-sm font-medium">
        {kind === 'mcp'
          ? t('intranet.registry.addMcp', 'Register an MCP server')
          : t('intranet.registry.addAgent', 'Register an agent')}
      </summary>
      <fieldset
        disabled={disabled}
        className="mt-4 space-y-3"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault()
            if (!disabled) {
              submit()
            }
          }
        }}
      >
        <p className="text-settings-detail text-muted-foreground">
          {t(
            'intranet.registry.registerServiceHelp',
            'Enter a name, endpoint URL and description. Registration follows the Registry’s permissions and activation policy.'
          )}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor={`registry-${kind}-name`}>
            {t('intranet.registry.entryName', 'Name')}
          </Label>
          <Input
            id={`registry-${kind}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`registry-${kind}-url`}>
            {kind === 'mcp'
              ? t('intranet.registry.mcpUrl', 'MCP endpoint URL')
              : t('intranet.registry.agentUrl', 'Agent endpoint URL')}
          </Label>
          <Input
            id={`registry-${kind}-url`}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`registry-${kind}-description`}>
            {t('intranet.registry.description', 'Description')}
          </Label>
          <Textarea
            id={`registry-${kind}-description`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        <McpSelectField
          label={t('intranet.registry.visibility', 'Who can access')}
          value={visibility}
          disabled={disabled}
          onChange={(value) => {
            if (value === 'private' || value === 'group' || value === 'public') {
              setVisibility(value)
            }
          }}
          options={[
            { value: 'private', label: t('intranet.registry.private', 'Only me') },
            { value: 'group', label: t('intranet.registry.group', 'Selected groups') },
            {
              value: 'public',
              label: t('intranet.registry.public', 'All authenticated Registry users')
            }
          ]}
        />
        {visibility === 'group' ? (
          <div className="space-y-1.5">
            <Label htmlFor={`registry-${kind}-groups`}>
              {t('intranet.registry.groups', 'Group names (comma separated)')}
            </Label>
            <Input
              id={`registry-${kind}-groups`}
              value={groups}
              onChange={(event) => setGroups(event.target.value)}
            />
          </div>
        ) : null}
        <details>
          <summary className="cursor-pointer text-settings-detail text-muted-foreground">
            {t('intranet.registry.advanced', 'Advanced options')}
          </summary>
          <div className="mt-3 space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`registry-${kind}-path`}>
                {t('intranet.registry.optionalPath', 'Registry path (optional)')}
              </Label>
              <Input
                id={`registry-${kind}-path`}
                value={path}
                onChange={(event) => setPath(event.target.value)}
              />
            </div>
            {kind === 'mcp' ? (
              <McpSelectField
                label={t('intranet.registry.transport', 'Transport')}
                value={transport}
                disabled={disabled}
                onChange={(value) => {
                  if (value === 'http' || value === 'sse') {
                    setTransport(value)
                  }
                }}
                options={[
                  { value: 'http', label: t('intranet.registry.httpTransport', 'Streamable HTTP') },
                  { value: 'sse', label: t('intranet.registry.sseTransport', 'SSE') }
                ]}
              />
            ) : null}
          </div>
        </details>
        {error ? (
          <p role="alert" className="whitespace-pre-wrap text-settings-detail text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !name.trim() || !url.trim() || !description.trim()}
          onClick={submit}
        >
          {t('intranet.registry.registerEntry', 'Register')}
        </Button>
      </fieldset>
    </details>
  )
}
