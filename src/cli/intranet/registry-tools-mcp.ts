import type { IntranetMcpConnection } from '../../shared/intranet/intranet-mcp-rpc'
import { RuntimeClient } from '../runtime/client'
import { bridgeIntranetMcp } from './intranet-mcp'

export async function startRegistryToolsMcp(args: string[] = []): Promise<void> {
  if (args.length > 1 || (args[0] && !/^[a-zA-Z0-9_-]{1,64}$/.test(args[0]))) {
    throw new Error('Registry MCP 연결 ID가 올바르지 않습니다.')
  }
  const client = new RuntimeClient(undefined, undefined, null, null)
  await bridgeIntranetMcp(
    async () =>
      (
        await client.call<IntranetMcpConnection>(
          'intranet.registryToolsConnection',
          args[0] ? { id: args[0] } : {}
        )
      ).result
  )
}
