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
import { RegistryCatalogTabs } from './RegistryCatalogTabs'
import { RegistryHttpAuthentication } from './RegistryHttpAuthentication'
import { RegistryAuthentication } from './RegistryAuthentication'
import type { IntranetMcpServer } from '../../../../../../shared/intranet/intranet-resources'

export function IntranetSkillRegistrySettings({
  configuration,
  save,
  onMcpConnected
}: {
  configuration?: IntranetSkillRegistrySettings
  save: (settings: IntranetSkillRegistrySettings) => Promise<unknown>
  onMcpConnected?: (server: IntranetMcpServer) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(configuration ?? emptySkillRegistrySettings)
  const [connected, setConnected] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [authenticating, setAuthenticating] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const current = configuration ?? emptySkillRegistrySettings()
  const changed =
    draft.baseUrl !== current.baseUrl ||
    draft.tokenEnv !== current.tokenEnv ||
    draft.tokenSource !== current.tokenSource ||
    (draft.aiToolsUrl ?? '') !== (current.aiToolsUrl ?? '') ||
    draft.httpTokenOrigin !== current.httpTokenOrigin
  const disabled = changed || !current.baseUrl || saving || authenticating || catalogBusy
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
    setConnected(true)
    setRefresh((value) => value + 1)
  }
  const saveOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!saving && !authenticating && !catalogBusy) {
        void saveConfiguration()
      }
    }
  }
  return (
    <SettingsGroup
      title={t('intranet.registry.title', 'Company registry')}
      description={t(
        'intranet.registry.help',
        'Browse and register company MCP servers, agents and skills. Add MCP connections or install skills from one Registry.'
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
            disabled={saving || authenticating || catalogBusy}
            aria-invalid={Boolean(saveError)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="registry-ai-tools-url">
            {t('intranet.registry.aiToolsUrl', 'AI Registry Tools MCP URL (optional)')}
          </Label>
          <Input
            id="registry-ai-tools-url"
            value={draft.aiToolsUrl ?? ''}
            onChange={(event) => update({ aiToolsUrl: event.target.value })}
            onKeyDown={saveOnEnter}
            disabled={saving || authenticating || catalogBusy}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'intranet.registry.aiToolsHelp',
              'Copy the MCP URL from the AI Registry Tools card’s settings. Use an endpoint on this Registry’s own gateway. New chats use its built-in search tools with the token saved in Orca; no shell setup is needed.'
            )}
          </p>
        </div>
        <RegistryHttpAuthentication
          settings={draft}
          disabled={saving || authenticating || catalogBusy}
          onChange={(httpTokenOrigin) => update({ httpTokenOrigin })}
          onError={setSaveError}
        />
        <RegistryAuthentication
          configuration={draft}
          onChange={update}
          disabled={saving || catalogBusy}
          onBusyChange={setAuthenticating}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={saving || authenticating || catalogBusy}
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
            {catalogBusy ? (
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
      <RegistryCatalogTabs
        key={JSON.stringify(current)}
        connected={connected}
        refresh={refresh}
        disabled={changed || !current.baseUrl || saving || authenticating}
        busy={catalogBusy}
        onBusyChange={setCatalogBusy}
        onMcpConnected={onMcpConnected}
      />
    </SettingsGroup>
  )
}
