import { z } from 'zod'
import {
  IntranetSkillRegistrySettingsSchema,
  allowsRegistryHttpToken,
  registryTokenSource,
  RegistrySkillSchema,
  type IntranetSkillRegistrySettings,
  type RegistryRegisterInput,
  type RegistrySkillList
} from '../../shared/intranet/intranet-skill-registry'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import { validateSkillPackagePath } from '../../shared/skills/packages/skill-package-manifest'
import { getMainHttpClient } from '../network/http-client'
import { assertIntranetRequest } from '../network/intranet-network'
import { assertMcpCredentialEndpoint } from '../intranet-mcp/intranet-mcp-fetch'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { IntranetSkillRegistryVault } from './intranet-skill-registry-vault'

const resource = z.object({
  path: z.string().max(1024),
  type: z.enum(['script', 'reference', 'agent', 'asset']),
  size_bytes: z
    .number()
    .int()
    .min(0)
    .max(4 * 1024 * 1024)
    .default(0)
})
const resources = z.object({
  scripts: z.array(resource).max(511).default([]),
  references: z.array(resource).max(511).default([]),
  agents: z.array(resource).max(511).default([]),
  assets: z.array(resource).max(511).default([])
})
export const RegistryCardSchema = RegistrySkillSchema.extend({
  resource_manifest: resources.nullish(),
  content_integrity: z
    .object({
      composite_hash: z.string().regex(/^[a-f0-9]{64}$/),
      drift_detected: z.boolean().default(false),
      file_hashes: z
        .array(z.object({ path: z.string().max(1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
        .max(512)
    })
    .nullish()
})
export type RegistryCard = z.infer<typeof RegistryCardSchema>
export const RegistryContentSchema = z.object({
  content: z.string().optional(),
  content_base64: z.string().optional(),
  encoding: z.literal('base64').optional(),
  size_bytes: z.number().int().nonnegative().optional(),
  resource_manifest: resources.nullish(),
  drift_detected: z.boolean().optional()
})

export function registryResourcePaths(
  card: RegistryCard,
  body: z.infer<typeof RegistryContentSchema>
): string[] {
  const manifest = body.resource_manifest ?? card.resource_manifest
  const paths = manifest
    ? Object.values(manifest)
        .flat()
        .map((entry) => entry.path)
    : []
  if (paths.length > 511) {
    throw new Error('스킬의 보조 파일은 511개까지 지원합니다.')
  }
  const folded = new Set(['skill.md'])
  for (const path of paths) {
    validateSkillPackagePath(path)
    const key = path.toLowerCase()
    if (folded.has(key)) {
      throw new Error('스킬 파일 경로가 중복됩니다.')
    }
    folded.add(key)
  }
  return paths.sort()
}

export function registrySkillRoute(path: string): string {
  const clean = path.replace(/^\/?skills\//, '')
  const segments = clean.split('/')
  if (
    segments.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.includes('\\') ||
        [...part].some((character) => character.charCodeAt(0) < 32)
    )
  ) {
    throw new Error('Registry 스킬 경로가 올바르지 않습니다.')
  }
  return `/api/skills/${segments.map(encodeURIComponent).join('/')}`
}

export class IntranetSkillRegistryClient {
  readonly configuration: IntranetSkillRegistrySettings
  constructor(
    configuration: IntranetSkillRegistrySettings,
    private readonly fetcher = getMainHttpClient().fetch,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly vault = new IntranetSkillRegistryVault()
  ) {
    this.configuration = IntranetSkillRegistrySettingsSchema.parse(configuration)
    if (!this.configuration.baseUrl) {
      throw new Error('Registry 서버 주소를 저장해 주세요.')
    }
  }
  authorizationHeaders(url: string): Record<string, string> {
    const target = new URL(url)
    if (
      target.origin !== new URL(this.configuration.baseUrl).origin ||
      target.username ||
      target.password
    ) {
      throw new Error('Registry와 다른 서버에 인증값을 전달할 수 없습니다.')
    }
    assertIntranetRequest(url)
    const source = registryTokenSource(this.configuration)
    const token =
      source === 'stored'
        ? this.vault.read(this.configuration)
        : source === 'env' && this.configuration.tokenEnv
          ? this.env[this.configuration.tokenEnv]?.trim()
          : undefined
    if (source === 'stored' && !token) {
      throw new Error('Registry 토큰을 입력하고 저장해 주세요.')
    }
    if (source === 'env' && this.configuration.tokenEnv && !token) {
      throw new Error(
        '설정한 Registry 토큰 환경 변수를 찾을 수 없습니다. 환경 변수를 설정한 뒤 Orca를 다시 시작해 주세요.'
      )
    }
    if (token && !allowsRegistryHttpToken(this.configuration, url)) {
      assertMcpCredentialEndpoint(url)
    }
    return token ? { Authorization: `Bearer ${token}` } : {}
  }
  async request(path: string, signal?: AbortSignal, body?: unknown): Promise<unknown> {
    const base = `${this.configuration.baseUrl.replace(/\/+$/, '')}/`
    const baseUrl = new URL(base)
    const requestUrl = new URL(path.replace(/^\//, ''), baseUrl)
    if (
      requestUrl.origin !== baseUrl.origin ||
      !requestUrl.pathname.startsWith(baseUrl.pathname) ||
      requestUrl.username ||
      requestUrl.password
    ) {
      throw new Error('Registry 요청은 설정한 서버 주소와 경로에서만 허용합니다.')
    }
    const url = requestUrl.href
    const authorization = this.authorizationHeaders(url)
    let response: Response
    try {
      response = await this.fetcher(url, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          ...authorization,
          ...(body === undefined
            ? {}
            : {
                'Content-Type':
                  body instanceof URLSearchParams
                    ? 'application/x-www-form-urlencoded'
                    : 'application/json'
              })
        },
        ...(body === undefined
          ? {}
          : { body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body) }),
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])])
      })
    } catch {
      signal?.throwIfAborted()
      throw new Error(
        'Registry에 연결하지 못했습니다. 서버 주소·네트워크·인증서 설정을 확인해 주세요.'
      )
    }
    try {
      if (!response.ok) {
        const message =
          response.status === 401
            ? 'Registry 인증이 만료되었거나 토큰이 올바르지 않습니다. 새 토큰을 저장한 뒤 다시 연결해 주세요.'
            : response.status === 403
              ? '이 Registry 작업에 대한 권한이 없습니다.'
              : response.status === 409
                ? 'Registry 등록 정보가 충돌합니다. 같은 경로의 등록이나 원본 변경 여부를 확인해 주세요.'
                : `Registry 요청이 실패했습니다 (HTTP ${response.status}).`
        throw new Error(message)
      }
      try {
        return await readFetchResponseJsonWithinLimit(response, 8 * 1024 * 1024)
      } catch {
        signal?.throwIfAborted()
        throw new Error(
          'Registry 응답을 읽지 못했습니다. 서버 버전·응답 형식·크기 제한을 확인해 주세요.'
        )
      }
    } finally {
      await cancelUnreadResponseBody(response)
    }
  }
  async list(query: string, offset: number, signal?: AbortSignal): Promise<RegistrySkillList> {
    const suffix = query ? `/search?q=${encodeURIComponent(query)}` : `?limit=20&offset=${offset}`
    const result = z
      .object({
        skills: z.array(RegistrySkillSchema).max(2000),
        total_count: z.number().int().nonnegative().optional()
      })
      .parse(await this.request(`/api/skills${suffix}`, signal))
    const visible = result.skills.filter((skill) => skill.is_enabled)
    const skills = query ? visible.slice(offset, offset + 20) : visible
    const total = query ? visible.length : (result.total_count ?? offset + result.skills.length)
    return {
      skills,
      total,
      offset,
      hasMore: offset + (query ? skills.length : result.skills.length) < total
    }
  }
  async card(path: string, signal?: AbortSignal): Promise<RegistryCard> {
    return RegistryCardSchema.parse(await this.request(registrySkillRoute(path), signal))
  }
  async content(path: string, resourcePath?: string, signal?: AbortSignal) {
    return RegistryContentSchema.parse(
      await this.request(
        `${registrySkillRoute(path)}/content${resourcePath ? `?resource=${encodeURIComponent(resourcePath)}` : ''}`,
        signal
      )
    )
  }
  async register(input: RegistryRegisterInput, signal?: AbortSignal) {
    assertIntranetRequest(input.skillUrl)
    return RegistrySkillSchema.parse(
      await this.request('/api/skills', signal, {
        name: input.name,
        description: input.description,
        skill_md_url: input.skillUrl,
        visibility: input.visibility,
        status: 'active',
        auth_scheme: input.sourceAuth,
        allowed_groups: input.visibility === 'group' ? input.groups : []
      })
    )
  }
}
