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

export const IntranetSkillRegistrySettingsSchema = z
  .object({
    baseUrl: serverUrl,
    tokenEnv: z
      .string()
      .trim()
      .max(128)
      .regex(/^$|^[A-Za-z_][A-Za-z0-9_]*$/)
  })
  .strict()
  .superRefine(({ baseUrl, tokenEnv }, context) => {
    if (!baseUrl || !tokenEnv) {
      return
    }
    const url = new URL(baseUrl)
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      context.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: '토큰 인증에는 HTTPS 주소를 사용해 주세요. localhost는 HTTP도 지원합니다.'
      })
    }
  })
export type IntranetSkillRegistrySettings = z.infer<typeof IntranetSkillRegistrySettingsSchema>
export const emptySkillRegistrySettings = (): IntranetSkillRegistrySettings => ({
  baseUrl: '',
  tokenEnv: 'MCP_REGISTRY_TOKEN'
})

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
