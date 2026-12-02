import { useTranslate } from '@/i18n/use-translate'
import {
  allowsRegistryHttpToken,
  type IntranetSkillRegistrySettings
} from '../../../../../../shared/intranet/intranet-skill-registry'
import { Checkbox } from '../../../ui/checkbox'
import { Label } from '../../../ui/label'

export function RegistryHttpAuthentication({
  settings,
  disabled,
  onChange,
  onError
}: {
  settings: IntranetSkillRegistrySettings
  disabled: boolean
  onChange: (origin: string | undefined) => void
  onError: (message: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!settings.baseUrl.trim().toLowerCase().startsWith('http://')) {
    return null
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Checkbox
          id="registry-http-token"
          checked={allowsRegistryHttpToken(settings)}
          disabled={disabled}
          onCheckedChange={(checked) => {
            if (checked !== true) {
              onChange(undefined)
              return
            }
            try {
              onChange(new URL(settings.baseUrl).origin)
            } catch {
              onError(
                t('intranet.registry.httpInvalid', 'Enter a valid Registry server URL first.')
              )
            }
          }}
        />
        <Label htmlFor="registry-http-token">
          {t('intranet.registry.httpAllow', 'Allow HTTP authentication for this Registry')}
        </Label>
      </div>
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'intranet.registry.httpHelp',
          'The token and skill content travel without encryption. This option applies only to the configured server and port; changing the server requires selecting it again.'
        )}
      </p>
    </div>
  )
}
