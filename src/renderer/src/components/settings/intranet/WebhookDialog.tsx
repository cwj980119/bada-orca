import { create } from 'zustand'
import { useTranslate } from '@/i18n/use-translate'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog'
import type { WebhookScope } from '../../../../../shared/intranet/command-webhooks'
import { CommandWebhookSettings } from './CommandWebhookSettings'

const useWebhookDialog = create<{ scope: WebhookScope | null }>(() => ({ scope: null }))

export function openWebhookDialog(scope: WebhookScope) {
  useWebhookDialog.setState({ scope })
}

export function WebhookDialog(): React.JSX.Element | null {
  const scope = useWebhookDialog((state) => state.scope)
  const t = useTranslate()
  if (!scope) {
    return null
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          useWebhookDialog.setState({ scope: null })
        }
      }}
    >
      <DialogContent
        surface="security"
        scrollable
        className="max-w-2xl"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t('intranet.hooks.manage', 'Manage webhooks')}</DialogTitle>
        </DialogHeader>
        <CommandWebhookSettings key={scope.id} scope={scope} />
      </DialogContent>
    </Dialog>
  )
}
