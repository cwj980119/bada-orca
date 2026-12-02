import { z } from 'zod'
import { SkillInstallDestinationSchema } from '../skills/installation/skill-install-contract'
import type { SkillInstallPreview } from '../skills/installation/skill-install-contract'

const serverUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!value) {
      return true
    }
    try {
      const url = new URL(value)
      return (
        ['https:', 'http:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
    } catch {
      return false
    }
  }, '인증값·쿼리·프래그먼트가 없는 HTTP(S) 주소를 입력해 주세요.')

export const RegistryEndpointSchema = serverUrl.refine(Boolean, '서버 주소를 입력해 주세요.')

export function allowsRegistryHttpToken(
  settings: { baseUrl: string; httpTokenOrigin?: string },
  target = settings.baseUrl
): boolean {
  try {
    const configured = new URL(settings.baseUrl)
    const requested = new URL(target)
    return (
      configured.protocol === 'http:' &&
      settings.httpTokenOrigin === configured.origin &&
      requested.origin === configured.origin &&
      !requested.username &&
      !requested.password
    )
  } catch {
    return false
  }
}

export const IntranetSkillRegistrySettingsSchema = z
  .object({
    baseUrl: serverUrl,
    aiToolsUrl: serverUrl.optional(),
    httpTokenOrigin: z.string().max(2048).optional(),
    tokenSource: z.enum(['stored', 'env', 'none']).optional(),
    tokenEnv: z
      .string()
      .trim()
      .max(128)
      .regex(/^$|^[A-Za-z_][A-Za-z0-9_]*$/)
  })
  .strict()
  .superRefine((settings, context) => {
    const { baseUrl, tokenEnv, httpTokenOrigin } = settings
    if (settings.tokenSource === 'env' && !tokenEnv) {
      context.addIssue({
        code: 'custom',
        path: ['tokenEnv'],
        message: '토큰 환경변수 이름을 입력해 주세요.'
      })
    }
    if (!baseUrl) {
      if (settings.aiToolsUrl) {
        context.addIssue({
          code: 'custom',
          path: ['aiToolsUrl'],
          message: '먼저 Registry 기본 주소를 입력해 주세요.'
        })
      }
      return
    }
    let url: URL
    try {
      url = new URL(baseUrl)
    } catch {
      return
    }
    if (settings.aiToolsUrl) {
      try {
        if (new URL(settings.aiToolsUrl).origin !== url.origin) {
          context.addIssue({
            code: 'custom',
            path: ['aiToolsUrl'],
            message:
              'AI Registry Tools는 Registry와 같은 프로토콜·호스트·포트의 주소를 사용해 주세요.'
          })
        }
      } catch {}
    }
    if (httpTokenOrigin && !allowsRegistryHttpToken(settings)) {
      context.addIssue({
        code: 'custom',
        path: ['httpTokenOrigin'],
        message: 'Registry 주소가 바뀌었습니다. 이 서버의 HTTP 인증 허용 여부를 다시 선택해 주세요.'
      })
    }
    if (
      (settings.tokenSource === 'stored' ||
        ((settings.tokenSource === 'env' || !settings.tokenSource) && tokenEnv)) &&
      url.protocol !== 'https:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !allowsRegistryHttpToken(settings)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: 'HTTPS 주소를 사용하거나 이 Registry 서버의 HTTP 인증을 명시적으로 허용해 주세요.'
      })
    }
  })
export type IntranetSkillRegistrySettings = z.infer<typeof IntranetSkillRegistrySettingsSchema>
export function registryTokenSource(settings: IntranetSkillRegistrySettings) {
  return settings.tokenSource ?? (settings.tokenEnv ? 'env' : 'none')
}
export const emptySkillRegistrySettings = (): IntranetSkillRegistrySettings => ({
  baseUrl: '',
  tokenSource: 'stored',
  tokenEnv: ''
})

export type RegistryAuthStatus = { hasToken: boolean }
export const RegistryAuthParams = z
  .object({
    configuration: IntranetSkillRegistrySettingsSchema.refine(
      (value) => Boolean(value.baseUrl),
      'Registry 서버 주소를 입력해 주세요.'
    )
  })
  .strict()
export const RegistrySecretParams = RegistryAuthParams.extend({
  secret: z.string().trim().min(1).max(65_536)
}).strict()

export const RegistrySkillSchema = z.object({
  path: z.string().min(1).max(1024),
  name: z.string().min(1).max(64),
  description: z.string().max(4096),
  skill_md_url: z.string().max(2048),
  tags: z.array(z.string().max(128)).max(128).default([]),
  is_enabled: z.boolean().default(true),
  visibility: z.enum(['public', 'private', 'group']).default('private'),
  health_status: z.enum(['healthy', 'unhealthy', 'unknown']).default('unknown')
})
export type RegistrySkill = z.infer<typeof RegistrySkillSchema>
export type RegistrySkillList = {
  skills: RegistrySkill[]
  total: number
  offset: number
  hasMore: boolean
}
export type RegistrySkillDetails = {
  skill: RegistrySkill
  content: string
  files: string[]
  integrityAvailable: boolean
}
export type RegistrySkillPreparation = {
  preparationId: string
  name: string
  description: string
  fileCount: number
  totalBytes: number
  digest: string
  scripts: string[]
  expiresAt: string
  currentState: SkillInstallPreview['currentState']
  providers: string[]
}
export const RegistryListParams = z
  .object({
    query: z.string().trim().max(256).default(''),
    offset: z.number().int().min(0).max(100_000).default(0)
  })
  .strict()
export const RegistryPathParams = z.object({ path: z.string().min(1).max(1024) }).strict()
export const RegistryOperationParams = z.object({ preparationId: z.string().uuid() }).strict()
export const RegistryPrepareParams = RegistryPathParams.extend({
  preparationId: z.string().uuid(),
  destination: SkillInstallDestinationSchema
}).strict()
export const RegistryInstallParams = RegistryOperationParams.extend({
  destination: SkillInstallDestinationSchema,
  conflictResolution: z
    .enum(['replace-unmodified', 'replace-and-discard-local', 'cancel'])
    .optional()
}).strict()
export const RegistryRegisterParams = z
  .object({
    name: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(64),
    description: z.string().trim().min(1).max(1024),
    skillUrl: serverUrl.refine(Boolean, 'SKILL.md 주소를 입력해 주세요.'),
    visibility: z.enum(['private', 'group', 'public']).default('private'),
    sourceAuth: z.enum(['none', 'global_credentials']).default('none'),
    groups: z.array(z.string().trim().min(1).max(128)).max(64).default([])
  })
  .strict()
  .refine(
    (value) => value.visibility !== 'group' || value.groups.length > 0,
    '공유할 그룹을 입력해 주세요.'
  )
export type RegistryRegisterInput = z.infer<typeof RegistryRegisterParams>
