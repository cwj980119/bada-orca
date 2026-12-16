import { describe, expect, it } from 'vitest'
import { isIntranetHostEntry, parseIntranetHostEntry } from './intranet-host-entry'
import { isIntranetHost, isIntranetUrl } from './intranet-network-policy'

function settingsFor(...allowedHosts: string[]) {
  return {
    allowedHosts,
    opencode: {
      baseUrl: 'https://llm.company.internal/v1',
      model: 'qwen-internal',
      apiKeyEnv: '',
      models: [],
      configVersion: 'v1' as const
    },
    claude: { baseUrl: '', model: '' }
  }
}

describe('internal deployment network admission', () => {
  it('refuses public destinations before a connection is attempted', () => {
    expect(isIntranetHost('github.com')).toBe(false)
    expect(isIntranetHost('8.8.8.8')).toBe(false)
    expect(isIntranetHost('172.32.0.1')).toBe(false)
    expect(isIntranetHost('10.0.0.1.attacker.example')).toBe(false)
    expect(isIntranetHost('internal.example.attacker.example', ['internal.example'])).toBe(false)
  })

  it.each([
    'localhost',
    '127.0.0.1',
    '[::1]',
    '10.20.3.4',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '[fc00::1]',
    '[fd00::1]'
  ])('admits local destination %s without an allowlist', (host) => {
    expect(isIntranetHost(host)).toBe(true)
    expect(isIntranetUrl(`https://${host}/private`, settingsFor())).toBe(true)
  })

  it('admits configured company services and exact IP addresses', () => {
    expect(isIntranetHost('GIT.COMPANY.INTERNAL.', ['git.company.internal'])).toBe(true)
    expect(isIntranetHost('17.3.1.5', ['17.3.1.5'])).toBe(true)
    expect(isIntranetHost('17.3.1.6', ['17.3.1.5'])).toBe(false)
    expect(isIntranetHost('[2001:db8::1]', ['2001:db8::1'])).toBe(true)
    expect(isIntranetHost('2001:db8::2', ['[2001:db8::1]'])).toBe(false)
    expect(isIntranetHost('100.65.2.3', ['100.65.0.0/16'])).toBe(true)
    expect(isIntranetHost('100.66.2.3', ['100.65.0.0/16'])).toBe(false)
  })

  it('admits explicit model servers while rejecting external redirects', () => {
    const settings = settingsFor('git.company.internal')
    expect(isIntranetUrl('https://llm.company.internal/v1/models', settings)).toBe(true)
    expect(isIntranetUrl('https://login.onorca.dev', settings)).toBe(false)
    expect(isIntranetUrl('https://github.com', settings)).toBe(false)
    expect(isIntranetUrl('file:///C:/workspace/readme.md', settings)).toBe(true)
    expect(isIntranetUrl('javascript:alert(1)', settings)).toBe(false)
    expect(isIntranetUrl('invalid URL', settings)).toBe(false)
  })

  it.each(['http', 'https', 'ws', 'wss', 'ftp'])('checks %s destinations', (scheme) => {
    const settings = settingsFor('git.company.internal')
    expect(isIntranetUrl(`${scheme}://git.company.internal/`, settings)).toBe(true)
    expect(isIntranetUrl(`${scheme}://github.com/`, settings)).toBe(false)
  })
})

describe('IPv4 ranges and CIDR boundaries', () => {
  it.each([
    ['17.3.0.0~17.3.255.255', '17.2.255.255', false],
    ['17.3.0.0~17.3.255.255', '17.3.0.0', true],
    ['17.3.0.0~17.3.255.255', '17.3.128.42', true],
    ['17.3.0.0~17.3.255.255', '17.3.255.255', true],
    ['17.3.0.0~17.3.255.255', '17.4.0.0', false],
    ['17.3.0.0 - 17.3.0.10', '17.2.255.255', false],
    ['17.3.0.0 - 17.3.0.10', '17.3.0.0', true],
    ['17.3.0.0 - 17.3.0.10', '17.3.0.10', true],
    ['17.3.0.0 - 17.3.0.10', '17.3.0.11', false],
    ['17.3.0.5 ~ 17.3.0.5', '17.3.0.5', true],
    ['17.3.0.5-17.3.0.5', '17.3.0.6', false],
    ['200.0.0.0~200.255.255.255', '200.255.255.255', true],
    ['255.255.255.254-255.255.255.255', '255.255.255.255', true],
    ['17.0.0.0/8', '17.255.255.255', true],
    ['17.0.0.0/8', '18.0.0.0', false],
    ['17.3.1.5/32', '17.3.1.5', true],
    ['17.3.1.5/32', '17.3.1.6', false]
  ])('checks %s against %s for sockets and URLs', (entry, host, expected) => {
    expect(isIntranetHostEntry(entry)).toBe(true)
    expect(isIntranetHost(host, [entry])).toBe(expected)
    expect(isIntranetUrl(`https://${host}/`, settingsFor(entry))).toBe(expected)
  })

  it.each([
    '17.3.0.10~17.3.0.0',
    '17.3.255.255 - 17.3.0.0',
    '17.0.0.0~18.0.0.0',
    '0.0.0.0~255.255.255.255',
    '17.3.0.0~17.3.0.256',
    '17.3.0~17.3.0.10',
    '17.3.0.0~',
    '17.3.0.0~example.com',
    '17.3.0.0~17.3.0.1~17.3.0.2',
    '17.0.0.0/7',
    '17.0.0.0/33',
    '17.0.0.0/0'
  ])('rejects invalid or overly broad entry %s', (entry) => {
    expect(parseIntranetHostEntry(entry)).toBeNull()
    expect(isIntranetHostEntry(entry)).toBe(false)
    expect(isIntranetHost('17.3.0.1', [entry])).toBe(false)
    expect(isIntranetUrl('https://17.3.0.1/', settingsFor(entry))).toBe(false)
  })
})

describe('subdomain wildcards', () => {
  it.each(['*.example.com', '*.example.com/*', '*.example.com/'])(
    'matches only complete subdomain labels for %s',
    (entry) => {
      expect(isIntranetHostEntry(entry)).toBe(true)
      for (const host of ['sub.example.com', 'a.b.example.com', 'SUB.EXAMPLE.COM.']) {
        expect(isIntranetHost(host, [entry])).toBe(true)
        expect(isIntranetUrl(`https://${host}/docs`, settingsFor(entry))).toBe(true)
      }
      for (const host of ['example.com', 'badexample.com', 'sub.example.com.attacker.test']) {
        expect(isIntranetHost(host, [entry])).toBe(false)
        expect(isIntranetUrl(`https://${host}/docs`, settingsFor(entry))).toBe(false)
      }
    }
  )

  it.each([
    'com',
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
  ])('rejects public suffix wildcard for %s in every entry form', (suffix) => {
    const host = `sub.${suffix}`
    for (const entry of [`*.${suffix}`, `*.${suffix}/*`, `https://*.${suffix}/api/*`]) {
      expect(parseIntranetHostEntry(entry)).toBeNull()
      expect(isIntranetHostEntry(entry)).toBe(false)
      expect(isIntranetHost(host, [entry])).toBe(false)
      expect(isIntranetUrl(`https://${host}/api/v1`, settingsFor(entry))).toBe(false)
    }
  })
})

describe('URL and path allowlist entries', () => {
  it.each(['google.com/*', 'google.com/'])('admits host-wide entry %s', (entry) => {
    expect(isIntranetHostEntry(entry)).toBe(true)
    expect(isIntranetHost('google.com', [entry])).toBe(true)
    expect(isIntranetHost('sub.google.com', [entry])).toBe(false)
    expect(isIntranetUrl('https://google.com/', settingsFor(entry))).toBe(true)
    expect(isIntranetUrl('http://google.com/api/v1', settingsFor(entry))).toBe(true)
    expect(isIntranetUrl('https://google.com.attacker.test/', settingsFor(entry))).toBe(false)
  })

  it.each(['google.com/api/*', 'google.com/api/', 'google.com/api'])(
    'restricts %s to the normalized path and its descendants',
    (entry) => {
      const settings = settingsFor(entry)
      expect(isIntranetHostEntry(entry)).toBe(true)
      expect(isIntranetHost('google.com', [entry])).toBe(false)
      for (const path of ['/api', '/api/', '/api/v1', '/api?x=1', '/%61pi/v1', '//api//v1']) {
        expect(isIntranetUrl(`https://google.com${path}`, settings)).toBe(true)
      }
      for (const path of [
        '/',
        '/apix',
        '/api-v1',
        '/API',
        '/other/api',
        '/secret?next=/api',
        '/api/../secret',
        '/api/%2e%2e/secret',
        '/api/%2E%2E%2Fsecret'
      ]) {
        expect(isIntranetUrl(`https://google.com${path}`, settings)).toBe(false)
      }
      expect(isIntranetUrl('https://sub.google.com/api', settings)).toBe(false)
      expect(isIntranetUrl('https://google.com/%ZZ', settings)).toBe(false)
    }
  )

  it.each(['https://google.com/*', 'https://google.com/'])(
    'enforces the exact scheme for %s without opening sockets',
    (entry) => {
      const settings = settingsFor(entry)
      expect(isIntranetHostEntry(entry)).toBe(true)
      expect(isIntranetHost('google.com', [entry])).toBe(false)
      expect(isIntranetUrl('https://google.com/docs', settings)).toBe(true)
      for (const scheme of ['http', 'ws', 'wss', 'ftp']) {
        expect(isIntranetUrl(`${scheme}://google.com/docs`, settings)).toBe(false)
      }
    }
  )

  it('combines scheme, subdomain and path restrictions', () => {
    const entry = 'https://*.example.com/api/*'
    const settings = settingsFor(entry)
    expect(isIntranetHostEntry(entry)).toBe(true)
    expect(isIntranetHost('a.example.com', [entry])).toBe(false)
    expect(isIntranetUrl('https://a.b.example.com/api/v1', settings)).toBe(true)
    expect(isIntranetUrl('http://a.example.com/api/v1', settings)).toBe(false)
    expect(isIntranetUrl('https://example.com/api/v1', settings)).toBe(false)
    expect(isIntranetUrl('https://a.example.com/apix', settings)).toBe(false)
  })

  it('keeps scheme-less subdomain paths and IPv4 paths URL-only', () => {
    const entries = ['*.example.com/api/*', 'http://17.3.1.5/docs/*']
    const settings = settingsFor(...entries)
    expect(isIntranetHost('a.example.com', entries)).toBe(false)
    expect(isIntranetHost('17.3.1.5', entries)).toBe(false)
    expect(isIntranetUrl('http://a.example.com/api', settings)).toBe(true)
    expect(isIntranetUrl('https://a.example.com/other', settings)).toBe(false)
    expect(isIntranetUrl('http://17.3.1.5/docs', settings)).toBe(true)
    expect(isIntranetUrl('https://17.3.1.5/docs', settings)).toBe(false)
    expect(isIntranetUrl('http://17.3.1.5/other', settings)).toBe(false)
  })

  it.each([
    '*',
    '*/*',
    '*.com',
    '*.co.kr',
    '*.co.uk',
    'foo.*.example.com',
    'ftp://google.com/*',
    'ws://google.com/*',
    'javascript://google.com/*',
    'https://user:pass@google.com/*',
    'user@google.com/*',
    'google.com:443/*',
    'https://google.com:443/*',
    'http://google.com:80/*',
    'google.com/api/*?x=1',
    'google.com/api/#fragment',
    'google.com/api/../secret/*',
    'https://google.com/api/../secret/*'
  ])('rejects unsafe pattern %s during validation and enforcement', (entry) => {
    expect(parseIntranetHostEntry(entry)).toBeNull()
    expect(isIntranetHostEntry(entry)).toBe(false)
    expect(isIntranetHost('google.com', [entry])).toBe(false)
    expect(isIntranetUrl('https://google.com/secret/', settingsFor(entry))).toBe(false)
  })
})
