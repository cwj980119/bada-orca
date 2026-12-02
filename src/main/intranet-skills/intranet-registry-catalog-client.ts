import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  RegistryCatalogDetails,
  RegistryCatalogEntry,
  RegistryCatalogPage,
  RegistryCatalogRegisterInput,
  RegistryCatalogRegistration,
  RegistryKind
} from '../../shared/intranet/intranet-registry-catalog'
import { assertIntranetRequest } from '../network/intranet-network'
import type { IntranetSkillRegistryClient } from './intranet-skill-registry-client'
import { registryResourcePaths } from './intranet-skill-registry-client'

const text = z.string().max(4096).nullish()
const rawEntry = z.object({
  path: z.string().min(1).max(1024),
  name: text,
  display_name: text,
  server_name: text,
  description: text,
  url: text,
  proxy_pass_url: text,
  mcp_endpoint: text,
  sse_endpoint: text,
  is_enabled: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
  visibility: text,
  transport: text,
  auth_scheme: text,
  version: text,
  skills: z
    .array(z.union([z.string().max(512), z.object({ name: z.string().max(512) })]))
    .max(512)
    .optional()
})

function cleanUrl(value: string | null | undefined): string {
  try {
    const url = new URL(value ?? '')
    return ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
      ? url.href
      : ''
  } catch {
    return ''
  }
}

function entry(value: unknown, kind: 'mcp' | 'agent'): RegistryCatalogEntry {
  const raw = rawEntry.parse(value)
  const transport =
    raw.transport === 'sse' || (!raw.mcp_endpoint && Boolean(raw.sse_endpoint)) ? 'sse' : 'http'
  return {
    kind,
    path: raw.path,
    name: raw.display_name || raw.name || raw.server_name || raw.path,
    description: raw.description ?? '',
    url: cleanUrl(
      kind === 'agent'
        ? raw.url
        : transport === 'sse'
          ? raw.sse_endpoint || raw.proxy_pass_url
          : raw.mcp_endpoint || raw.proxy_pass_url || raw.url
    ),
    enabled: raw.is_enabled ?? raw.isEnabled ?? false,
    visibility:
      raw.visibility === 'group-restricted' || raw.visibility === 'group'
        ? 'group'
        : raw.visibility === 'private' || raw.visibility === 'internal'
          ? 'private'
          : 'public',
    transport,
    authentication: raw.auth_scheme ?? 'unknown',
    version: raw.version ?? '',
    capabilities: raw.skills?.map((skill) => (typeof skill === 'string' ? skill : skill.name)) ?? []
  }
}

export function registryCatalogPath(path: string): string {
  const parts = path.replace(/^\/+/, '').split('/')
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.includes('\\') ||
        [...part].some((character) => character.charCodeAt(0) < 32)
    )
  ) {
    throw new Error('Registry 경로가 올바르지 않습니다.')
  }
  return parts.map(encodeURIComponent).join('/')
}

export class IntranetRegistryCatalogClient {
  constructor(private readonly client: IntranetSkillRegistryClient) {}

  async list(
    kind: RegistryKind,
    query: string,
    offset: number,
    signal?: AbortSignal
  ): Promise<RegistryCatalogPage> {
    if (kind === 'skill') {
      const page = await this.client.list(query, offset, signal)
      return {
        total: page.total,
        offset: page.offset,
        hasMore: page.hasMore,
        entries: page.skills.map((skill) => ({
          kind,
          path: skill.path,
          name: skill.name,
          description: skill.description,
          url: cleanUrl(skill.skill_md_url),
          enabled: skill.is_enabled,
          visibility: skill.visibility,
          transport: 'http',
          authentication: 'unknown',
          version: '',
          capabilities: []
        }))
      }
    }
    const key = kind === 'mcp' ? 'servers' : 'agents'
    const params = new URLSearchParams({ limit: '20', offset: String(offset) })
    if (query) {
      params.set('query', query)
    }
    if (kind === 'mcp') {
      params.set('include_tools', 'false')
    }
    const result = z
      .object({
        servers: z.array(z.unknown()).max(2000).optional(),
        agents: z.array(z.unknown()).max(2000).optional(),
        total_count: z.number().int().nonnegative().optional(),
        has_next: z.boolean().optional()
      })
      .parse(await this.client.request(`/api/${key}?${params}`, signal))
    const rows = result[key]
    if (!rows) {
      throw new Error('Registry 목록 응답에 필요한 필드가 없습니다. 서버 API 버전을 확인해 주세요.')
    }
    const entries = rows.map((row) => entry(row, kind))
    const total = result.total_count ?? offset + entries.length
    return { entries, total, offset, hasMore: result.has_next ?? offset + entries.length < total }
  }

  async get(
    kind: RegistryKind,
    path: string,
    signal?: AbortSignal
  ): Promise<RegistryCatalogDetails> {
    if (kind === 'skill') {
      const card = await this.client.card(path, signal)
      const body = await this.client.content(path, undefined, signal)
      return {
        kind,
        path: card.path,
        name: card.name,
        description: card.description,
        url: cleanUrl(card.skill_md_url),
        enabled: card.is_enabled,
        visibility: card.visibility,
        transport: 'http',
        authentication: 'unknown',
        version: '',
        capabilities: [],
        content: body.content ?? '',
        files: ['SKILL.md', ...registryResourcePaths(card, body)]
      }
    }
    return entry(
      await this.client.request(
        `/api/${kind === 'mcp' ? 'servers' : 'agents'}/${registryCatalogPath(path)}`,
        signal
      ),
      kind
    )
  }

  async register(
    input: RegistryCatalogRegisterInput,
    signal?: AbortSignal
  ): Promise<RegistryCatalogRegistration> {
    assertIntranetRequest(input.url)
    if (input.kind === 'skill') {
      const skill = await this.client.register(
        {
          name: input.name,
          description: input.description,
          skillUrl: input.url,
          visibility: input.visibility,
          groups: input.groups,
          sourceAuth: input.sourceAuth
        },
        signal
      )
      return { kind: 'skill', name: skill.name, path: skill.path }
    }
    const slug = input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    const path = `/${registryCatalogPath(input.path || slug || `entry-${createHash('sha256').update(input.url).digest('hex').slice(0, 12)}`)}`
    const visibility = input.visibility === 'group' ? 'group-restricted' : input.visibility
    if (input.kind === 'mcp') {
      const body = new URLSearchParams({
        name: input.name,
        description: input.description,
        path,
        proxy_pass_url: input.url,
        overwrite: 'false',
        visibility,
        allowed_groups: input.groups.join(','),
        transport: input.transport === 'sse' ? 'sse' : 'streamable-http',
        supported_transports: input.transport === 'sse' ? 'sse' : 'streamable-http',
        [input.transport === 'sse' ? 'sse_endpoint' : 'mcp_endpoint']: input.url
      })
      await this.client.request('/api/servers/register', signal, body)
    } else {
      await this.client.request('/api/agents/register', signal, {
        name: input.name,
        description: input.description,
        path,
        url: input.url,
        version: input.version,
        visibility,
        allowed_groups: input.groups
      })
    }
    return { kind: input.kind, name: input.name, path }
  }
}
