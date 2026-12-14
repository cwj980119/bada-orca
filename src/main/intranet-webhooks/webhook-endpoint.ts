import { isIPv4 } from 'node:net'
import { isIntranetHost } from '../../shared/intranet/intranet-network-policy'
export type WebhookEndpoint = { ip: string; port: number; cert: string; key: string }
export function receiverConfig(env: NodeJS.ProcessEnv): WebhookEndpoint | null {
  const { ORCA_WEBHOOK_IP: ip, ORCA_WEBHOOK_CERT: cert, ORCA_WEBHOOK_KEY: key } = env
  const port = Number(env.ORCA_WEBHOOK_PORT ?? 9443)
  if (
    !ip ||
    !isIPv4(ip) ||
    !isIntranetHost(ip) ||
    !cert ||
    !key ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  ) {
    return null
  }
  return { ip, port, cert, key }
}
