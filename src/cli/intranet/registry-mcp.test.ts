import { afterEach, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { RegistryCatalogRegisterParams } from '../../shared/intranet/intranet-registry-catalog'
import { createRegistryMcp } from './registry-mcp'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) {
    await close()
  }
})

it('accepts a chat registration through MCP and delivers the private registration contract to Orca', async () => {
  const server = createRegistryMcp(async (method, params) => {
    if (method !== 'intranet.registryRegister') {
      throw new Error('Unexpected RPC')
    }
    const input = RegistryCatalogRegisterParams.parse(params)
    return { kind: input.kind, name: input.name, visibility: input.visibility, url: input.url }
  })
  const client = new Client({ name: 'registry-chat-test', version: '1.0.0' })
  cleanup.push(async () => {
    await client.close()
    await server.close()
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const result = await client.callTool({
    name: 'company_registry_register',
    arguments: {
      kind: 'agent',
      name: 'Reviewer',
      description: 'Review code',
      url: 'https://agent.company.internal'
    }
  })
  expect(result.isError).not.toBe(true)
  expect(result.content).toEqual([
    {
      type: 'text',
      text: '{"kind":"agent","name":"Reviewer","visibility":"private","url":"https://agent.company.internal"}'
    }
  ])
})
