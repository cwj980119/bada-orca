import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Badge } from '../../../ui/badge'
import { useIntranetSkillRegistry } from './use-intranet-skill-registry'
import { RegistrySkillDetails } from './RegistrySkillDetails'
import { RegistrySkillRegistration } from './RegistrySkillRegistration'

export function RegistrySkillCatalog({
  connected,
  refresh,
  disabled: blocked,
  onBusyChange
}: {
  connected: boolean
  refresh: number
  disabled: boolean
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [searchedQuery, setSearchedQuery] = useState('')
  const registry = useIntranetSkillRegistry('catalog')
  const { browse: browseSkills } = registry
  const disabled = blocked || Boolean(registry.busy)
  const browse = () => {
    setSearchedQuery(query)
    void registry.browse(query)
  }
  useEffect(() => {
    onBusyChange(Boolean(registry.busy))
    return () => onBusyChange(false)
  }, [registry.busy, onBusyChange])
  useEffect(() => {
    if (connected) {
      void browseSkills('')
    }
  }, [connected, refresh, browseSkills])
  return (
    <>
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
      <RegistrySkillRegistration disabled={disabled} />
      <RegistrySkillDetails registry={registry} />
    </>
  )
}
