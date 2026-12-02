import {
  RegistryCatalogListParams,
  RegistryCatalogGetParams,
  RegistryCatalogRegisterParams,
  RegistryCatalogConnectParams,
  RegistryToolsConnectionParams
} from '../../../../shared/intranet/intranet-registry-catalog'
import { readIntranetSettings } from '../../../../shared/intranet/intranet-settings'
import { emptySkillRegistrySettings } from '../../../../shared/intranet/intranet-skill-registry'
import { addRegistryMcpConnection } from '../../../intranet-skills/intranet-registry-mcp-connection'
import { IntranetRegistryCatalogClient } from '../../../intranet-skills/intranet-registry-catalog-client'
import { IntranetSkillRegistryClient } from '../../../intranet-skills/intranet-skill-registry-client'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'

function registry(context: RpcContext) {
  if (context.caller?.kind !== 'desktop' && context.caller?.kind !== 'local-cli') {
    throw new InvalidArgumentError('Registry는 이 PC의 앱 또는 에이전트 채팅에서 사용해 주세요.')
  }
  const settings = readIntranetSettings(context.runtime.getClientSettings().intranet)
  const configuration = settings.skillRegistry ?? emptySkillRegistrySettings()
  return { configuration, client: new IntranetSkillRegistryClient(configuration) }
}

function catalog(context: RpcContext) {
  return new IntranetRegistryCatalogClient(registry(context).client)
}

export const INTRANET_REGISTRY_METHODS = [
  defineMethod({
    name: 'intranet.registryToolsConnection',
    permission: 'workspace',
    params: RegistryToolsConnectionParams,
    handler: ({ id }, context) => {
      const { configuration, client } = registry(context)
      const server = id
        ? readIntranetSettings(
            context.runtime.getClientSettings().intranet
          ).resources?.mcpServers.find(
            (entry) =>
              entry.id === id && entry.enabled && entry.registryAuth && entry.transport !== 'stdio'
          )
        : undefined
      if (id && !server) {
        throw new InvalidArgumentError('활성화된 Registry MCP 연결을 찾을 수 없습니다.')
      }
      const url = server?.url || configuration.aiToolsUrl
      if (!url) {
        throw new InvalidArgumentError(
          'Orca의 Registry 설정에 AI Registry Tools MCP 주소를 입력해 주세요.'
        )
      }
      return {
        transport: server?.transport === 'sse' ? ('sse' as const) : ('http' as const),
        url,
        headers: client.authorizationHeaders(url)
      }
    }
  }),
  defineMethod({
    name: 'intranet.registryList',
    permission: 'workspace',
    params: RegistryCatalogListParams,
    handler: ({ kind, query, offset }, context) =>
      catalog(context).list(kind, query, offset, context.signal)
  }),
  defineMethod({
    name: 'intranet.registryGet',
    permission: 'workspace',
    params: RegistryCatalogGetParams,
    handler: ({ kind, path }, context) => catalog(context).get(kind, path, context.signal)
  }),
  defineMethod({
    name: 'intranet.registryRegister',
    permission: 'workspace',
    params: RegistryCatalogRegisterParams,
    handler: (input, context) => catalog(context).register(input, context.signal)
  }),
  defineMethod({
    name: 'intranet.registryConnectMcp',
    permission: 'settings-write',
    params: RegistryCatalogConnectParams,
    handler: async ({ path, url, transport }, context) => {
      const item = await catalog(context).get('mcp', path, context.signal)
      const settings = readIntranetSettings(context.runtime.getClientSettings().intranet)
      return addRegistryMcpConnection(settings, item, { url, transport }, async (intranet) =>
        context.runtime.updateClientSettings({ intranet })
      )
    }
  })
] as const
