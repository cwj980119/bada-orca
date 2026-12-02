import { createHash } from 'node:crypto'
import type { RegistryCatalogEntry } from '../../shared/intranet/intranet-registry-catalog'
import {
  emptyIntranetResources,
  IntranetResourcesSchema,
  IntranetMcpServerSchema
} from '../../shared/intranet/intranet-resources'
import { emptySkillRegistrySettings } from '../../shared/intranet/intranet-skill-registry'
import type { IntranetSettings } from '../../shared/intranet/intranet-settings'

export async function addRegistryMcpConnection(
  settings: IntranetSettings,
  item: RegistryCatalogEntry,
  input: { url: string; transport: 'http' | 'sse' },
  save: (settings: IntranetSettings) => Promise<unknown>
) {
  if (item.kind !== 'mcp' || !item.enabled) {
    throw new Error('Registry에서 활성화된 MCP 서버를 선택해 주세요.')
  }
  const registry = settings.skillRegistry ?? emptySkillRegistrySettings()
  const registryUrl = new URL(registry.baseUrl).href.replace(/\/+$/, '')
  const id = `registry-${createHash('sha256').update(`${registryUrl}\0${item.path}`).digest('hex').slice(0, 24)}`
  const resources = settings.resources ?? emptyIntranetResources()
  const existing = resources.mcpServers.find((server) => server.id === id)
  const registryAuth = new URL(input.url).origin === new URL(registry.baseUrl).origin
  const needsAuthentication = !registryAuth && item.authentication !== 'none'
  if (existing) {
    return { id, alreadyExists: true, needsAuthentication, server: existing }
  }
  const server = IntranetMcpServerSchema.parse({
    id,
    name: item.name.slice(0, 128),
    purpose: 'tools',
    enabled: !needsAuthentication,
    transport: input.transport,
    url: input.url,
    command: '',
    args: [],
    tokenEnv: '',
    registryAuth,
    auth: { type: 'none' }
  })
  const next = IntranetResourcesSchema.parse({
    ...resources,
    mcpServers: [...resources.mcpServers, server]
  })
  await save({ ...settings, resources: next })
  return { id, alreadyExists: false, needsAuthentication, server }
}
