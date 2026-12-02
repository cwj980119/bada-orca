import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '../../../ui/dialog'
import {
  RegistryCatalogConnectParams,
  type RegistryCatalogEntry
} from '../../../../../../shared/intranet/intranet-registry-catalog'

export function RegistryMcpConnection({
  item,
  busy,
  failure,
  onClose,
  onConnect
}: {
  item: RegistryCatalogEntry | null
  busy: boolean
  failure: string
  onClose: () => void
  onConnect: (params: { path: string; url: string; transport: 'http' | 'sse' }) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const displayedError = error || failure
  useEffect(() => {
    setUrl(item?.url ?? '')
    setError('')
  }, [item])
  return (
    <Dialog
      open={Boolean(item)}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>{t('intranet.registry.connectMcp', 'Add MCP connection')}</DialogTitle>
          <DialogDescription>
            {t(
              'intranet.registry.connectMcpHelp',
              'Confirm the endpoint before adding it to Orca’s MCP settings. Connections on this Registry’s gateway reuse its saved authentication. Configure other servers’ authentication separately in MCP settings.'
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium">{item?.name}</p>
        <div className="space-y-1.5">
          <Label htmlFor="registry-mcp-connect-url">
            {t('intranet.registry.mcpUrl', 'MCP endpoint URL')}
          </Label>
          <Input
            id="registry-mcp-connect-url"
            value={url}
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(displayedError)}
          />
        </div>
        {displayedError ? (
          <p role="alert" className="text-settings-detail text-destructive">
            {displayedError}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t('intranet.registry.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={busy || !item || !url.trim()}
            onClick={() => {
              const parsed = RegistryCatalogConnectParams.safeParse({
                path: item?.path,
                url,
                transport: item?.transport
              })
              if (!parsed.success) {
                setError(parsed.error.issues.map((issue) => issue.message).join('\n'))
                return
              }
              setError('')
              onConnect(parsed.data)
            }}
          >
            {t('intranet.registry.connectMcp', 'Add MCP connection')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
