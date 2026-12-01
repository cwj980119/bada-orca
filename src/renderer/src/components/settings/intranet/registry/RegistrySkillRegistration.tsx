import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  RegistryRegisterParams,
  type RegistrySkill
} from '../../../../../../shared/intranet/intranet-skill-registry'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Textarea } from '../../../ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'

export function RegistrySkillRegistration({ disabled }: { disabled: boolean }): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [skillUrl, setSkillUrl] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'group' | 'public'>('private')
  const [groups, setGroups] = useState('')
  const [sourceAuth, setSourceAuth] = useState<'none' | 'global_credentials'>('none')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [registered, setRegistered] = useState('')
  const submit = async () => {
    setError('')
    setRegistered('')
    const parsed = RegistryRegisterParams.safeParse({
      name,
      description,
      skillUrl,
      visibility,
      sourceAuth,
      groups: groups
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    })
    if (!parsed.success) {
      setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
      return
    }
    setBusy(true)
    try {
      const value = await callRuntimeRpc<RegistrySkill>(
        { kind: 'local' },
        'intranet.skillsRegister',
        parsed.data,
        { suppressFeatureInteraction: true }
      )
      setRegistered(value.name)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const registerOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!disabled && !busy) {
        void submit()
      }
    }
  }
  return (
    <details data-settings-row="" className="py-4">
      <summary className="cursor-pointer text-sm font-medium">
        {t('intranet.registry.registerTitle', 'Register a skill URL')}
      </summary>
      <div className="mt-4 space-y-3">
        <p className="text-settings-detail text-muted-foreground">
          {t(
            'intranet.registry.registerHelp',
            'Publish the files to company Git first, then register the SKILL.md URL. A commit URL keeps a fixed revision. The Registry needs access to the repository.'
          )}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="registry-skill-url">
            {t('intranet.registry.skillUrl', 'SKILL.md URL')}
          </Label>
          <Input
            id="registry-skill-url"
            onKeyDown={registerOnEnter}
            value={skillUrl}
            onChange={(event) => setSkillUrl(event.target.value)}
            placeholder={t(
              'intranet.registry.skillUrlExample',
              'https://git.company.internal/team/skills/…/SKILL.md'
            )}
            disabled={busy}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="registry-skill-name">{t('intranet.registry.name', 'Skill name')}</Label>
          <Input
            id="registry-skill-name"
            onKeyDown={registerOnEnter}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('intranet.registry.skillNameExample', 'code-review')}
            disabled={busy}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="registry-skill-description">
            {t('intranet.registry.description', 'Description')}
          </Label>
          <Textarea
            id="registry-skill-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={2}
            disabled={busy}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="registry-skill-visibility">
            {t('intranet.registry.visibility', 'Who can access')}
          </Label>
          <Select
            value={visibility}
            onValueChange={(value) => {
              if (value === 'private' || value === 'group' || value === 'public') {
                setVisibility(value)
              }
            }}
            disabled={busy}
          >
            <SelectTrigger id="registry-skill-visibility">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="private">{t('intranet.registry.private', 'Only me')}</SelectItem>
              <SelectItem value="group">
                {t('intranet.registry.group', 'Selected groups')}
              </SelectItem>
              <SelectItem value="public">
                {t('intranet.registry.public', 'All authenticated Registry users')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="registry-source-auth">
            {t('intranet.registry.sourceAuth', 'Repository authentication')}
          </Label>
          <Select
            value={sourceAuth}
            onValueChange={(value) => {
              if (value === 'none' || value === 'global_credentials') {
                setSourceAuth(value)
              }
            }}
            disabled={busy}
          >
            <SelectTrigger id="registry-source-auth">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">
                {t('intranet.registry.sourceNone', 'No repository authentication')}
              </SelectItem>
              <SelectItem value="global_credentials">
                {t(
                  'intranet.registry.sourceGlobal',
                  'Registry shared GitHub credentials (admin only)'
                )}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {visibility === 'group' ? (
          <div className="space-y-1.5">
            <Label htmlFor="registry-skill-groups">
              {t('intranet.registry.groups', 'Groups (comma-separated)')}
            </Label>
            <Input
              id="registry-skill-groups"
              onKeyDown={registerOnEnter}
              value={groups}
              onChange={(event) => setGroups(event.target.value)}
              disabled={busy}
            />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="whitespace-pre-wrap text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {registered ? (
          <p role="status" className="text-sm">
            {t('intranet.registry.registered', 'Registered {{name}}.', { name: registered })}
          </p>
        ) : null}
        <Button type="button" disabled={disabled || busy} onClick={() => void submit()}>
          {busy
            ? t('intranet.registry.registering', 'Registering…')
            : t('intranet.registry.register', 'Register URL')}
        </Button>
      </div>
    </details>
  )
}
