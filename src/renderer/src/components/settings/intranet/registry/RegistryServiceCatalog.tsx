import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Badge } from '../../../ui/badge'
import type {
  RegistryCatalogEntry,
  RegistryCatalogDetails,
  RegistryCatalogPage,
  RegistryCatalogRegisterInput,
  RegistryCatalogRegistration
} from '../../../../../../shared/intranet/intranet-registry-catalog'
import { RegistryServiceRegistration } from './RegistryServiceRegistration'
import { RegistryMcpConnection } from './RegistryMcpConnection'
import type { IntranetMcpServer } from '../../../../../../shared/intranet/intranet-resources'

export function RegistryServiceCatalog({
  kind,
  connected,
  refresh,
  disabled,
  onBusyChange,
  onMcpConnected
}: {
  kind: 'mcp' | 'agent'
  connected: boolean
  refresh: number
  disabled: boolean
  onBusyChange: (busy: boolean) => void
  onMcpConnected?: (server: IntranetMcpServer) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [searchedQuery, setSearchedQuery] = useState('')
  const [page, setPage] = useState<RegistryCatalogPage | null>(null)
  const [details, setDetails] = useState<RegistryCatalogDetails | null>(null)
  const [connection, setConnection] = useState<RegistryCatalogEntry | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const operation = useRef({ generation: 0, pending: false })
  useEffect(() => {
    const state = operation.current
    state.generation++
    return () => {
      state.generation++
      onBusyChange(false)
    }
  }, [onBusyChange])
  const execute = useCallback(
    function execute<T>(
      method: string,
      params: unknown,
      accept: (value: T) => void
    ): Promise<boolean> {
      const state = operation.current
      if (state.pending) {
        return Promise.resolve(false)
      }
      state.pending = true
      const revision = state.generation
      const active = () => state.generation === revision
      setBusy(true)
      onBusyChange(true)
      setError('')
      return callRuntimeRpc<T>({ kind: 'local' }, method, params)
        .then((value) => {
          if (!active()) {
            return false
          }
          accept(value)
          return true
        })
        .catch((failure: unknown) => {
          if (active()) {
            setError(failure instanceof Error ? failure.message : String(failure))
          }
          return false
        })
        .finally(() => {
          state.pending = false
          if (active()) {
            setBusy(false)
            onBusyChange(false)
          }
        })
    },
    [onBusyChange]
  )
  const browse = useCallback(
    (value = '', offset = 0) =>
      execute<RegistryCatalogPage>(
        'intranet.registryList',
        { kind, query: value, offset },
        (next) => {
          setPage(next)
          setSearchedQuery(value)
        }
      ),
    [kind, execute]
  )
  useEffect(() => {
    if (connected) {
      void browse()
    }
  }, [connected, refresh, browse])
  const register = (input: RegistryCatalogRegisterInput) => {
    void execute<RegistryCatalogRegistration>('intranet.registryRegister', input, (result) => {
      setMessage(
        t(
          'intranet.registry.entryRegistered',
          'Registered {{name}} at {{path}}. Activation follows the Registry’s policy.',
          { name: result.name, path: result.path }
        )
      )
    }).then((ok) => {
      if (ok) {
        void browse(searchedQuery)
      }
    })
  }
  const blocked = disabled || busy
  return (
    <>
      <div data-settings-row="" className="space-y-3 py-3">
        <div className="flex gap-2">
          <Input
            value={query}
            disabled={blocked}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t('intranet.registry.searchEntries', 'Search Registry entries')}
            placeholder={t('intranet.registry.searchEntries', 'Search Registry entries')}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                if (!blocked) {
                  void browse(query)
                }
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={blocked}
            onClick={() => void browse(query)}
          >
            {t('intranet.registry.searchButton', 'Search')}
          </Button>
        </div>
        <p className="text-settings-detail text-muted-foreground" role="status">
          {busy
            ? t('intranet.registry.loading', 'Loading…')
            : page
              ? t('intranet.registry.entriesFound', '{{count}} entries available', {
                  count: page.total
                })
              : t('intranet.registry.browsePrompt', 'Connect or search to load this catalog.')}
        </p>
        {page?.entries.length === 0 ? (
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'intranet.registry.noEntries',
              'No matching entries. Try another search or register one below.'
            )}
          </p>
        ) : null}
        <div className="divide-y divide-border">
          {page?.entries.map((item) => (
            <div key={item.path} className="space-y-2 py-3" data-registry-service="">
              <div className="flex items-start gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{item.name}</span>
                  <span className="mt-1 block text-settings-detail text-muted-foreground">
                    {item.description}
                  </span>
                </span>
                {!item.enabled ? (
                  <Badge variant="outline">{t('intranet.registry.inactive', 'Inactive')}</Badge>
                ) : null}
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={blocked}
                  onClick={() => {
                    void execute<RegistryCatalogDetails>(
                      'intranet.registryGet',
                      { kind, path: item.path },
                      setDetails
                    )
                  }}
                >
                  {t('intranet.registry.details', 'Details')}
                </Button>
                {kind === 'mcp' ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-registry-connect=""
                    disabled={blocked || !item.enabled}
                    onClick={() => {
                      setError('')
                      setConnection(item)
                    }}
                  >
                    {t('intranet.registry.connectMcp', 'Add MCP connection')}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
        {page ? (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={blocked || page.offset === 0}
              onClick={() => void browse(searchedQuery, Math.max(0, page.offset - 20))}
            >
              {t('intranet.registry.previous', 'Previous')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={blocked || !page.hasMore}
              onClick={() => void browse(searchedQuery, page.offset + 20)}
            >
              {t('intranet.registry.next', 'Next')}
            </Button>
          </div>
        ) : null}
        {details ? (
          <div className="space-y-2 rounded-md border p-3" data-registry-service-details="">
            <p className="text-sm font-medium">{details.name}</p>
            <p className="text-settings-detail">{details.description}</p>
            <p className="break-all font-mono text-settings-detail text-muted-foreground">
              {details.path}
            </p>
            <p className="break-all font-mono text-settings-detail text-muted-foreground">
              {details.url}
            </p>
            {details.capabilities.length ? (
              <p className="text-settings-detail">
                {t('intranet.registry.capabilities', 'Capabilities: {{names}}', {
                  names: details.capabilities.join(', ')
                })}
              </p>
            ) : null}
            {kind === 'agent' ? (
              <p className="text-settings-detail text-muted-foreground">
                {t(
                  'intranet.registry.agentCatalogHelp',
                  'This entry describes a remote A2A agent. Registry registration does not create or run a local Orca agent.'
                )}
              </p>
            ) : null}
            <Button type="button" variant="ghost" size="sm" onClick={() => setDetails(null)}>
              {t('intranet.registry.close', 'Close')}
            </Button>
          </div>
        ) : null}
        {message ? (
          <p role="status" className="text-settings-detail">
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-settings-detail text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <RegistryServiceRegistration kind={kind} disabled={blocked} onSubmit={register} />
      <RegistryMcpConnection
        item={connection}
        busy={busy}
        failure={error}
        onClose={() => setConnection(null)}
        onConnect={(params) => {
          void execute<{
            needsAuthentication: boolean
            alreadyExists: boolean
            server: IntranetMcpServer
          }>('intranet.registryConnectMcp', params, (result) => {
            onMcpConnected?.(result.server)
            setConnection(null)
            setMessage(
              result.alreadyExists
                ? t(
                    'intranet.registry.connectionExists',
                    'This MCP connection is already in your settings.'
                  )
                : result.needsAuthentication
                  ? t(
                      'intranet.registry.connectionNeedsAuth',
                      'Added to MCP settings in a disabled state. Configure authentication there before enabling it.'
                    )
                  : t(
                      'intranet.registry.connectionAdded',
                      'Added to MCP settings. It will be available in new agent chats.'
                    )
            )
          })
        }}
      />
    </>
  )
}
