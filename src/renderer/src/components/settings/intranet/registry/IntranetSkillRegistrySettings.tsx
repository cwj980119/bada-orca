import { useState } from 'react'
import { Search, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  emptySkillRegistrySettings,
  IntranetSkillRegistrySettingsSchema,
  type IntranetSkillRegistrySettings
} from '../../../../../../shared/intranet/intranet-skill-registry'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Badge } from '../../../ui/badge'
import { useIntranetSkillRegistry } from './use-intranet-skill-registry'
import { RegistrySkillDetails } from './RegistrySkillDetails'
import { RegistrySkillRegistration } from './RegistrySkillRegistration'
import { RegistryHttpAuthentication } from './RegistryHttpAuthentication'
import { RegistryAuthentication } from './RegistryAuthentication'

export function IntranetSkillRegistrySettings({
  configuration,
  save
}: {
  configuration?: IntranetSkillRegistrySettings
  save: (settings: IntranetSkillRegistrySettings) => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(configuration ?? emptySkillRegistrySettings)
  const [query, setQuery] = useState('')
  const [searchedQuery, setSearchedQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [authenticating, setAuthenticating] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const current = configuration ?? emptySkillRegistrySettings()
  const changed =
    draft.baseUrl !== current.baseUrl ||
    draft.tokenEnv !== current.tokenEnv ||
    draft.tokenSource !== current.tokenSource ||
    draft.httpTokenOrigin !== current.httpTokenOrigin
  const registry = useIntranetSkillRegistry(JSON.stringify(current))
  const disabled = changed || !current.baseUrl || saving || authenticating || Boolean(registry.busy)
  const update = (patch: Partial<IntranetSkillRegistrySettings>) => {
    setDraft((value) => ({
      ...value,
      ...patch,
      ...(patch.baseUrl !== undefined && patch.baseUrl !== value.baseUrl
        ? { httpTokenOrigin: undefined }
        : {})
    }))
    setSaved(false)
    setSaveError('')
  }
  const saveConfiguration = async () => {
    const parsed = IntranetSkillRegistrySettingsSchema.safeParse(draft)
    if (!parsed.success) {
      setSaveError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    setSaving(true)
    setSaveError('')
    setSaved(false)
    try {
      await save(parsed.data)
      setDraft(parsed.data)
      setSaved(true)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  const browse = () => {
    setSearchedQuery(query)
    void registry.browse(query)
  }
  const saveOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!saving && !authenticating && !registry.busy) {
        void saveConfiguration()
      }
    }
  }
  return (
    <SettingsGroup
      title={t('intranet.registry.title', 'Company skill registry')}
      description={t(
        'intranet.registry.help',
        'Find and install skills from your company MCP Gateway Registry, or register a skill hosted in company Git.'
      )}
    >
      <div data-settings-row="" className="space-y-3 py-4">
        <div className="space-y-1.5">
          <Label htmlFor="skill-registry-url">
            {t('intranet.registry.url', 'Registry server URL')}
          </Label>
          <Input
            id="skill-registry-url"
            onKeyDown={saveOnEnter}
            value={draft.baseUrl}
            onChange={(event) => update({ baseUrl: event.target.value })}
            placeholder={t('intranet.registry.serverExample', 'https://registry.company.internal')}
            disabled={saving || authenticating || Boolean(registry.busy)}
            aria-invalid={Boolean(saveError)}
          />
        </div>
        <RegistryHttpAuthentication
          settings={draft}
          disabled={saving || authenticating || Boolean(registry.busy)}
          onChange={(httpTokenOrigin) => update({ httpTokenOrigin })}
          onError={setSaveError}
        />
        <RegistryAuthentication
          configuration={draft}
          onChange={update}
          disabled={saving || Boolean(registry.busy)}
          onBusyChange={setAuthenticating}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={saving || authenticating || Boolean(registry.busy)}
            onClick={() => void saveConfiguration()}
          >
            {saving
              ? t('intranet.registry.saving', 'Saving…')
              : t('intranet.registry.save', 'Save Registry connection')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={browse}
            data-registry-browse=""
          >
            {registry.busy === 'list' ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Search className="size-4" />
            )}
            {t('intranet.registry.browse', 'Connect and browse')}
          </Button>
        </div>
        {changed ? (
          <p className="text-settings-detail text-muted-foreground">
            {t('intranet.registry.unsaved', 'Save the connection before browsing.')}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-settings-detail">
            {t('intranet.registry.saved', 'Registry connection saved.')}
          </p>
        ) : null}
        {saveError ? (
          <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">
            {saveError}
          </p>
        ) : null}
      </div>
      {registry.list ? (
        <div data-settings-row="" className="space-y-3 py-4">
          <div className="flex items-center gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('intranet.registry.search', 'Search skills')}
              aria-label={t('intranet.registry.search', 'Search skills')}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (!disabled) {
                    browse()
                  }
                }
              }}
            />
            <Button type="button" variant="outline" disabled={disabled} onClick={browse}>
              {t('intranet.registry.searchButton', 'Search')}
            </Button>
          </div>
          <p role="status" className="text-settings-detail text-muted-foreground">
            {t('intranet.registry.found', '{{count}} skills available', {
              count: registry.list.total
            })}
          </p>
          <div className="divide-y divide-border">
            {registry.list.skills.map((skill) => (
              <button
                type="button"
                key={skill.path}
                data-registry-skill=""
                disabled={disabled}
                onClick={() => void registry.inspect(skill.path)}
                className="flex w-full items-start gap-3 rounded-md py-3 text-left hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{skill.name}</span>
                  <span className="mt-1 block text-settings-detail text-muted-foreground">
                    {skill.description}
                  </span>
                </span>
                <Badge variant="outline">
                  {t(`intranet.registry.access.${skill.visibility}`, skill.visibility)}
                </Badge>
              </button>
            ))}
          </div>
          {!registry.list.skills.length ? (
            <p className="text-sm text-muted-foreground">
              {t(
                'intranet.registry.empty',
                'No matching skills. Try another search or register a skill URL below.'
              )}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || registry.list.offset === 0}
              onClick={() =>
                void registry.browse(searchedQuery, Math.max(0, (registry.list?.offset ?? 0) - 20))
              }
            >
              {t('intranet.registry.previous', 'Previous')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || !registry.list.hasMore}
              onClick={() => void registry.browse(searchedQuery, (registry.list?.offset ?? 0) + 20)}
            >
              {t('intranet.registry.next', 'Next')}
            </Button>
          </div>
        </div>
      ) : null}
      {registry.error && !registry.details ? (
        <p data-settings-row="" role="alert" className="py-3 text-sm text-destructive">
          {registry.error}
        </p>
      ) : null}
      <RegistrySkillRegistration key={JSON.stringify(current)} disabled={disabled} />
      <RegistrySkillDetails registry={registry} />
    </SettingsGroup>
  )
}
