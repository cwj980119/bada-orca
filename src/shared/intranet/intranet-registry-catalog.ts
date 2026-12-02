import { z } from 'zod'
import { RegistryEndpointSchema, RegistryListParams } from './intranet-skill-registry'

export const RegistryKindSchema = z.enum(['mcp', 'agent', 'skill'])
export type RegistryKind = z.infer<typeof RegistryKindSchema>
export const RegistryToolsConnectionParams = z
  .object({
    id: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,64}$/)
      .optional()
  })
  .strict()
export const RegistryCatalogListParams = RegistryListParams.extend({
  kind: RegistryKindSchema
}).strict()
export const RegistryCatalogGetParams = z
  .object({
    kind: RegistryKindSchema,
    path: z.string().min(1).max(1024)
  })
  .strict()
export const RegistryCatalogRegisterParams = z
  .object({
    kind: RegistryKindSchema,
    name: z.string().trim().min(1).max(64),
    description: z.string().trim().min(1).max(1024),
    url: RegistryEndpointSchema,
    path: z.string().trim().max(1024).default(''),
    visibility: z.enum(['private', 'group', 'public']).default('private'),
    groups: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(128)
          .refine((value) => !value.includes(','))
      )
      .max(50)
      .default([]),
    transport: z.enum(['http', 'sse']).default('http'),
    version: z.string().trim().min(1).max(128).default('1.0.0'),
    sourceAuth: z.enum(['none', 'global_credentials']).default('none')
  })
  .strict()
  .superRefine((value, context) => {
    if (value.visibility === 'group' && !value.groups.length) {
      context.addIssue({
        code: 'custom',
        path: ['groups'],
        message: '공유할 그룹을 입력해 주세요.'
      })
    }
    if (value.kind === 'skill' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name)) {
      context.addIssue({
        code: 'custom',
        path: ['name'],
        message: '스킬 이름은 영문 소문자·숫자·하이픈을 사용해 주세요.'
      })
    }
  })
export type RegistryCatalogRegisterInput = z.infer<typeof RegistryCatalogRegisterParams>
export const RegistryCatalogConnectParams = z
  .object({
    path: z.string().min(1).max(1024),
    url: RegistryEndpointSchema,
    transport: z.enum(['http', 'sse']).default('http')
  })
  .strict()

export type RegistryCatalogEntry = {
  kind: RegistryKind
  path: string
  name: string
  description: string
  url: string
  enabled: boolean
  visibility: 'private' | 'group' | 'public'
  transport: 'http' | 'sse'
  authentication: string
  version: string
  capabilities: string[]
}
export type RegistryCatalogPage = {
  entries: RegistryCatalogEntry[]
  total: number
  offset: number
  hasMore: boolean
}
export type RegistryCatalogDetails = RegistryCatalogEntry & { content?: string; files?: string[] }
export type RegistryCatalogRegistration = { kind: RegistryKind; name: string; path: string }
