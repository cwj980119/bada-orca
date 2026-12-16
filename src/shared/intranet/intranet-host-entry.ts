const publicSuffixes = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'co.kr',
  'or.kr',
  'go.kr',
  'ac.kr',
  'ne.kr',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.au',
  'net.au',
  'org.au',
  'com.cn',
  'com.br',
  'com.tw'
])

type HostPattern =
  | { kind: 'hostname'; host: string }
  | { kind: 'ipv4'; address: number }
  | { kind: 'wildcard'; suffix: string }

export type IntranetHostEntry =
  | HostPattern
  | { kind: 'ipv6'; host: string }
  | { kind: 'cidr'; start: number; end: number }
  | { kind: 'range'; start: number; end: number }
  | {
      kind: 'url'
      host: HostPattern
      scheme: 'http:' | 'https:' | null
      path: string | null
    }

export function intranetIpv4Address(value: string): number | null {
  const parts = value.split('.')
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)
  ) {
    return null
  }
  return parts.reduce((address, part) => address * 256 + Number(part), 0)
}

export function intranetIpv6Host(value: string): string | null {
  const host = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  if (!host.includes(':') || !/^[\da-f:.]+$/i.test(host)) {
    return null
  }
  try {
    return new URL(`http://[${host}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
}

function parseHostPattern(value: string): HostPattern | null {
  const wildcard = value.startsWith('*.')
  const host = (wildcard ? value.slice(2) : value).toLowerCase().replace(/\.$/, '')
  if (!host || host.length > 253) {
    return null
  }
  if (/^[\d.]+$/.test(host)) {
    const address = intranetIpv4Address(host)
    return wildcard || address === null ? null : { kind: 'ipv4', address }
  }
  const labels = host.split('.')
  if (labels.some((label) => !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))) {
    return null
  }
  if (wildcard) {
    return labels.length < 2 || publicSuffixes.has(host) ? null : { kind: 'wildcard', suffix: host }
  }
  return { kind: 'hostname', host }
}

export function normalizeIntranetPath(path: string): string | null {
  try {
    const decoded = decodeURIComponent(path)
    if (/[\\\p{Cc}]|%[\da-f]{2}/iu.test(decoded)) {
      return null
    }
    const segments = decoded.split('/')
    if (segments.includes('..')) {
      return null
    }
    return `/${segments.filter((segment) => segment && segment !== '.').join('/')}`
  } catch {
    return null
  }
}

function parseUrlPattern(value: string): IntranetHostEntry | null {
  const schemeMatch = /^(https?):\/\//i.exec(value)
  const scheme = schemeMatch
    ? schemeMatch[1].toLowerCase() === 'https'
      ? 'https:'
      : 'http:'
    : null
  const remainder = value.slice(schemeMatch?.[0].length ?? 0)
  const slash = remainder.indexOf('/')
  const host = parseHostPattern(slash === -1 ? remainder : remainder.slice(0, slash))
  if (!host) {
    return null
  }
  const rawPath = slash === -1 ? '/' : remainder.slice(slash)
  if (rawPath === '/' || rawPath === '/*') {
    return { kind: 'url', host, scheme, path: null }
  }
  const prefix = rawPath.endsWith('/*') ? rawPath.slice(0, -2) : rawPath
  const path = normalizeIntranetPath(prefix)
  if (!path || path === '/' || /[*?#]/.test(path)) {
    return null
  }
  return { kind: 'url', host, scheme, path }
}

export function parseIntranetHostEntry(raw: string): IntranetHostEntry | null {
  const value = raw.trim()
  if (!value || value.length > 512 || /[?#\\\p{Cc}]/u.test(value)) {
    return null
  }
  const range = /^([\d.]+) *[~-] *([\d.]+)$/.exec(value)
  if (range) {
    const start = intranetIpv4Address(range[1])
    const end = intranetIpv4Address(range[2])
    if (start === null || end === null || start > end || end - start + 1 > 2 ** 24) {
      return null
    }
    return { kind: 'range', start, end }
  }
  if (/\s/.test(value)) {
    return null
  }
  const cidr = /^([\d.]+)\/(\d+)$/.exec(value)
  if (cidr) {
    const address = intranetIpv4Address(cidr[1])
    const prefix = Number(cidr[2])
    if (address === null || cidr[2].length > 2 || prefix < 8 || prefix > 32) {
      return null
    }
    const size = 2 ** (32 - prefix)
    const start = Math.floor(address / size) * size
    return { kind: 'cidr', start, end: start + size - 1 }
  }
  if (value.includes('/')) {
    return parseUrlPattern(value)
  }
  if (value.includes(':')) {
    const host = intranetIpv6Host(value)
    return host === null ? null : { kind: 'ipv6', host }
  }
  return parseHostPattern(value)
}

export function isIntranetHostEntry(value: string): boolean {
  return parseIntranetHostEntry(value) !== null
}
