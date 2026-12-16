import {
  type IntranetHostEntry,
  intranetIpv4Address,
  intranetIpv6Host,
  normalizeIntranetPath,
  parseIntranetHostEntry
} from './intranet-host-entry'
import type { IntranetSettings } from './intranet-settings'
import { intranetAllowedHosts } from './intranet-settings'

type Destination = { host: string; address: number | null }

function destination(value: string): Destination | null {
  if (value.includes(':')) {
    const host = intranetIpv6Host(value)
    return host === null ? null : { host, address: null }
  }
  const host = value.toLowerCase().replace(/\.$/, '')
  if (!host || host.length > 253 || !/^[a-z0-9_.-]+$/.test(host)) {
    return null
  }
  const address = intranetIpv4Address(host)
  if (address === null && /^[\d.]+$/.test(host)) {
    return null
  }
  return { host, address }
}

function isLocal({ host, address }: Destination): boolean {
  if (host === 'localhost' || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host)) {
    return true
  }
  if (address === null) {
    return false
  }
  const first = Math.floor(address / 2 ** 24)
  const second = Math.floor(address / 2 ** 16) % 256
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  )
}

function matchesHost(
  { host, address }: Destination,
  entry: Exclude<IntranetHostEntry, { kind: 'url' }>
): boolean {
  switch (entry.kind) {
    case 'hostname':
    case 'ipv6':
      return host === entry.host
    case 'ipv4':
      return address === entry.address
    case 'cidr':
    case 'range':
      return address !== null && address >= entry.start && address <= entry.end
    case 'wildcard':
      return (
        host.endsWith(`.${entry.suffix}`) &&
        host.split('.').every((label) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))
      )
  }
}

function matchesEntry(target: Destination, raw: string, url?: URL): boolean {
  const entry = parseIntranetHostEntry(raw)
  if (!entry) {
    return false
  }
  if (entry.kind !== 'url') {
    return matchesHost(target, entry)
  }
  if (entry.scheme !== null && entry.scheme !== url?.protocol) {
    return false
  }
  if (!matchesHost(target, entry.host)) {
    return false
  }
  if (entry.path === null) {
    return true
  }
  if (!url) {
    return false
  }
  const path = normalizeIntranetPath(url.pathname)
  return path !== null && (path === entry.path || path.startsWith(`${entry.path}/`))
}

export function isIntranetHost(host: string, allowedHosts: readonly string[] = []): boolean {
  const target = destination(host)
  return (
    target !== null && (isLocal(target) || allowedHosts.some((raw) => matchesEntry(target, raw)))
  )
}

export function isIntranetUrl(value: string, settings: IntranetSettings): boolean {
  try {
    const url = new URL(value)
    if (
      ['file:', 'data:', 'blob:', 'about:', 'devtools:', 'chrome-extension:'].includes(url.protocol)
    ) {
      return true
    }
    if (!['http:', 'https:', 'ws:', 'wss:', 'ftp:'].includes(url.protocol)) {
      return url.protocol.startsWith('orca-')
    }
    const target = destination(url.hostname)
    return (
      target !== null &&
      (isLocal(target) ||
        intranetAllowedHosts(settings).some((raw) => matchesEntry(target, raw, url)))
    )
  } catch {
    return false
  }
}
