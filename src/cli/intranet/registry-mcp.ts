import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { RegistryCatalogRegisterParams } from '../../shared/intranet/intranet-registry-catalog'
import { RuntimeClient } from '../runtime/client'

export function createRegistryMcp(
  call: (method: string, params: unknown) => Promise<unknown>
): McpServer {
  const server = new McpServer(
    { name: 'orca-registry', version: '1.0.0' },
    {
      instructions:
        'Register company MCP servers, A2A agents and skills only when the user asks to publish them. For discovery and search use the official AI Registry Tools MCP server configured in Orca. Never request or return Registry tokens. Registering an A2A agent does not call it or launch a local agent.'
    }
  )
  const output = async (method: string, params: unknown) => {
    try {
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(await call(method, params)) }]
      }
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: error instanceof Error ? error.message : 'Registry request failed.'
          }
        ]
      }
    }
  }
  server.registerTool(
    'company_registry_register',
    {
      description:
        'Publish a new MCP server, A2A agent or skill URL to the company Registry after the user requests it. Requires a name, description and URL. Defaults to private; existing MCP entries are never overwritten. Registration may still require administrator activation.',
      inputSchema: RegistryCatalogRegisterParams.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true
      }
    },
    async (params) =>
      output('intranet.registryRegister', RegistryCatalogRegisterParams.parse(params))
  )
  return server
}

export async function startRegistryMcp(): Promise<void> {
  const client = new RuntimeClient(undefined, undefined, null, null)
  const server = createRegistryMcp(
    async (method, params) => (await client.call(method, params)).result
  )
  await server.connect(new StdioServerTransport())
}
