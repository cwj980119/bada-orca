import { expect, it } from 'vitest'
import { RegistryCatalogRegisterParams } from '../../shared/intranet/intranet-registry-catalog'
import { IntranetSkillRegistryClient } from './intranet-skill-registry-client'
import { IntranetRegistryCatalogClient } from './intranet-registry-catalog-client'

const configuration = { baseUrl: 'http://127.0.0.1:19191', tokenEnv: 'REGISTRY_TOKEN' }
const environment = { REGISTRY_TOKEN: 'registry-test-token' }

it('reads MCP and Agent catalogs without returning server credentials', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    if (new Headers(init?.headers).get('authorization') !== 'Bearer registry-test-token') {
      return Response.json({}, { status: 401 })
    }
    const url = new URL(String(input))
    if (url.pathname === '/api/servers') {
      return Response.json({
        servers: [
          {
            path: '/company-search',
            display_name: 'Company search',
            description: 'Search documents',
            mcp_endpoint: 'http://127.0.0.1:9020/mcp',
            is_enabled: true,
            auth_scheme: 'none',
            auth_credential: 'server-secret',
            headers: { Authorization: 'server-secret' }
          }
        ],
        total_count: 1,
        has_next: false
      })
    }
    if (url.pathname === '/api/agents') {
      return Response.json({
        agents: [
          {
            path: '/reviewer',
            name: 'Reviewer',
            description: 'Review code',
            url: 'http://127.0.0.1:9021',
            is_enabled: true,
            visibility: 'group-restricted',
            skills: ['Review']
          }
        ],
        total_count: 1
      })
    }
    return Response.json({
      path: '/reviewer',
      name: 'Reviewer',
      url: 'http://127.0.0.1:9021',
      skills: [{ name: 'Review' }],
      securitySchemes: { token: 'server-secret' }
    })
  }
  const catalog = new IntranetRegistryCatalogClient(
    new IntranetSkillRegistryClient(configuration, fetcher, environment)
  )
  const servers = await catalog.list('mcp', '', 0)
  expect(servers.entries[0]).toMatchObject({
    kind: 'mcp',
    name: 'Company search',
    path: '/company-search',
    url: 'http://127.0.0.1:9020/mcp',
    enabled: true
  })
  expect(JSON.stringify(servers)).not.toContain('server-secret')
  const agents = await catalog.list('agent', 'review', 0)
  expect(agents.entries[0]).toMatchObject({
    kind: 'agent',
    visibility: 'group',
    capabilities: ['Review']
  })
  const details = await catalog.get('agent', '/reviewer')
  expect(details.capabilities).toEqual(['Review'])
  expect(JSON.stringify(details)).not.toContain('server-secret')
})

it('registers an MCP server as form data without overwriting existing entries', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    expect(String(input)).toBe('http://127.0.0.1:19191/api/servers/register')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded')
    if (typeof init?.body !== 'string') {
      throw new Error('Expected a form body')
    }
    expect(Object.fromEntries(new URLSearchParams(init.body))).toEqual({
      name: 'Company search',
      description: 'Search documents',
      path: '/company-search',
      proxy_pass_url: 'http://127.0.0.1:9020/mcp',
      overwrite: 'false',
      visibility: 'private',
      allowed_groups: '',
      transport: 'streamable-http',
      supported_transports: 'streamable-http',
      mcp_endpoint: 'http://127.0.0.1:9020/mcp'
    })
    return Response.json({ message: 'registered' }, { status: 201 })
  }
  const catalog = new IntranetRegistryCatalogClient(
    new IntranetSkillRegistryClient(configuration, fetcher, environment)
  )
  await expect(
    catalog.register(
      RegistryCatalogRegisterParams.parse({
        kind: 'mcp',
        name: 'Company search',
        description: 'Search documents',
        url: 'http://127.0.0.1:9020/mcp'
      })
    )
  ).resolves.toEqual({ kind: 'mcp', name: 'Company search', path: '/company-search' })
})

it('uses the Agent JSON contract and preserves group access', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    expect(String(input)).toBe('http://127.0.0.1:19191/api/agents/register')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
    if (typeof init?.body !== 'string') {
      throw new Error('Expected a JSON body')
    }
    expect(JSON.parse(init.body)).toEqual({
      name: 'Reviewer',
      description: 'Review code',
      path: '/reviewer',
      url: 'http://127.0.0.1:9021',
      version: '1.0.0',
      visibility: 'group-restricted',
      allowed_groups: ['engineering']
    })
    return Response.json({ agent: { path: '/reviewer' } }, { status: 201 })
  }
  const catalog = new IntranetRegistryCatalogClient(
    new IntranetSkillRegistryClient(configuration, fetcher, environment)
  )
  await expect(
    catalog.register(
      RegistryCatalogRegisterParams.parse({
        kind: 'agent',
        name: 'Reviewer',
        description: 'Review code',
        url: 'http://127.0.0.1:9021',
        visibility: 'group',
        groups: ['engineering']
      })
    )
  ).resolves.toEqual({ kind: 'agent', name: 'Reviewer', path: '/reviewer' })
})

it('keeps the existing Skill JSON registration contract', async () => {
  const fetcher: typeof fetch = async (_input, init) => {
    if (typeof init?.body !== 'string') {
      throw new Error('Expected a JSON body')
    }
    expect(JSON.parse(init.body)).toEqual({
      name: 'code-review',
      description: 'Review code',
      skill_md_url: 'http://127.0.0.1:9020/SKILL.md',
      visibility: 'private',
      status: 'active',
      auth_scheme: 'none',
      allowed_groups: []
    })
    return Response.json(
      {
        name: 'code-review',
        path: '/skills/code-review',
        description: 'Review code',
        skill_md_url: 'http://127.0.0.1:9020/SKILL.md'
      },
      { status: 201 }
    )
  }
  const catalog = new IntranetRegistryCatalogClient(
    new IntranetSkillRegistryClient(configuration, fetcher, environment)
  )
  await expect(
    catalog.register(
      RegistryCatalogRegisterParams.parse({
        kind: 'skill',
        name: 'code-review',
        description: 'Review code',
        url: 'http://127.0.0.1:9020/SKILL.md'
      })
    )
  ).resolves.toEqual({ kind: 'skill', name: 'code-review', path: '/skills/code-review' })
})

it('binds AI Registry Tools authentication to the configured Registry origin', () => {
  const client = new IntranetSkillRegistryClient(
    { ...configuration, aiToolsUrl: 'http://127.0.0.1:19191/airegistry-tools/mcp' },
    fetch,
    environment
  )
  expect(client.authorizationHeaders('http://127.0.0.1:19191/airegistry-tools/mcp')).toEqual({
    Authorization: 'Bearer registry-test-token'
  })
  expect(() => client.authorizationHeaders('http://127.0.0.1:19192/airegistry-tools/mcp')).toThrow()
  expect(() =>
    client.authorizationHeaders('https://127.0.0.1:19191/airegistry-tools/mcp')
  ).toThrow()
  expect(
    () =>
      new IntranetSkillRegistryClient(
        { ...configuration, aiToolsUrl: 'https://external.example/mcp' },
        fetch,
        environment
      )
  ).toThrow()
})
