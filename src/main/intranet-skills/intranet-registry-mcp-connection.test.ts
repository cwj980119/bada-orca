import { expect, it } from 'vitest'
import type { RegistryCatalogEntry } from '../../shared/intranet/intranet-registry-catalog'
import { defaultIntranetSettings } from '../../shared/intranet/intranet-settings'
import { addRegistryMcpConnection } from './intranet-registry-mcp-connection'
import { intranetMcpServers } from '../../shared/intranet/intranet-mcp-config'

const item: RegistryCatalogEntry = {
  kind: 'mcp',
  path: '/search',
  name: 'Company search',
  description: 'Search documents',
  url: 'https://search.company.internal/mcp',
  enabled: true,
  visibility: 'private',
  transport: 'http',
  authentication: 'none',
  version: '1.0.0',
  capabilities: []
}
const configuration = {
  baseUrl: 'https://registry.company.internal',
  tokenSource: 'stored' as const,
  tokenEnv: ''
}

it('adds a Registry MCP connection once and preserves local changes on a repeated add', async () => {
  let saved = { ...defaultIntranetSettings(), skillRegistry: configuration }
  const first = await addRegistryMcpConnection(
    saved,
    item,
    { url: item.url, transport: 'http' },
    async (next) => {
      saved = { ...next, skillRegistry: configuration }
    }
  )
  expect(first).toMatchObject({
    alreadyExists: false,
    needsAuthentication: false,
    server: { name: 'Company search', enabled: true, url: 'https://search.company.internal/mcp' }
  })
  const server = saved.resources?.mcpServers[0]
  if (!server) {
    throw new Error('Connection was not persisted')
  }
  server.name = 'Locally edited'
  const repeated = await addRegistryMcpConnection(
    saved,
    item,
    { url: 'https://changed.company.internal/mcp', transport: 'sse' },
    async (next) => {
      saved = { ...next, skillRegistry: configuration }
    }
  )
  expect(repeated.alreadyExists).toBe(true)
  expect(
    saved.resources?.mcpServers.map((entry) => ({
      name: entry.name,
      url: entry.url,
      transport: entry.transport
    }))
  ).toEqual([
    { name: 'Locally edited', url: 'https://search.company.internal/mcp', transport: 'http' }
  ])
})

it('keeps an authenticated MCP disabled until its own credentials are configured', async () => {
  const result = await addRegistryMcpConnection(
    { ...defaultIntranetSettings(), skillRegistry: configuration },
    { ...item, authentication: 'bearer' },
    { url: item.url, transport: 'http' },
    async () => undefined
  )
  expect(result).toMatchObject({
    needsAuthentication: true,
    server: { enabled: false, tokenEnv: '', auth: { type: 'none' } }
  })
})

it('connects gateway-hosted MCPs through Orca without embedding Registry credentials in agent configuration', async () => {
  let saved = { ...defaultIntranetSettings(), skillRegistry: configuration }
  const result = await addRegistryMcpConnection(
    saved,
    { ...item, authentication: 'bearer' },
    { url: 'https://registry.company.internal/search/mcp', transport: 'http' },
    async (next) => {
      saved = { ...next, skillRegistry: configuration }
    }
  )
  expect(result).toMatchObject({
    id: 'registry-aa920e3751cc05ed99d69bb2',
    needsAuthentication: false,
    server: { registryAuth: true, enabled: true }
  })
  expect(intranetMcpServers(saved, 'claude')['registry-aa920e3751cc05ed99d69bb2']).toEqual({
    type: 'stdio',
    command: 'orca',
    args: ['registry-tools-mcp', 'registry-aa920e3751cc05ed99d69bb2']
  })
  expect(intranetMcpServers(saved, 'opencode')['registry-aa920e3751cc05ed99d69bb2']).toEqual({
    type: 'local',
    command: ['orca', 'registry-tools-mcp', 'registry-aa920e3751cc05ed99d69bb2']
  })
})
