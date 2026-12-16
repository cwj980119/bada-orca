import { z } from 'zod'

export const agentSshName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}"']+$/u)
export const agentSshEndpoint = z.object({
  name: agentSshName,
  host: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^\s/@\p{Cc}]+$/u),
  port: z.number().int().min(1).max(65535),
  username: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^\p{Cc}]+$/u)
})
export const agentSshAuthType = z.enum(['password', 'privateKey', 'agent'])
export type AgentSshAuthType = z.infer<typeof agentSshAuthType>

export const agentSshKeyPath = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}]+$/u)
  .refine((v) => !/\.pub$/i.test(v), {
    message:
      'Selected file looks like a public key (.pub). Choose the matching private key file instead.'
  })
export const agentSshAuth = z.discriminatedUnion('type', [
  z.object({ type: z.literal('password'), password: z.string().min(1).max(4096) }),
  z.object({
    type: z.literal('privateKey'),
    keyPath: agentSshKeyPath,
    passphrase: z.string().max(4096).optional()
  }),
  z.object({ type: z.literal('agent') })
])
export type AgentSshAuth = z.infer<typeof agentSshAuth>

export const agentSshStartupCommand = z
  .string()
  .max(4096)
  .refine((value) => !value.includes('\0'), 'Startup command cannot contain NUL bytes.')
  .transform((value) => value.trim())

export const agentSshFingerprint = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/)
export const agentSshFingerprintRequest = agentSshEndpoint.extend({
  excludeName: agentSshName.optional()
})
export const agentSshRegistration = agentSshEndpoint.extend({
  auth: agentSshAuth,
  fingerprint: agentSshFingerprint,
  allowAgentExec: z.boolean().optional(),
  startupCommand: agentSshStartupCommand.optional()
})
export const agentSshStoredEntry = z.union([
  agentSshRegistration,
  agentSshEndpoint.extend({
    password: z.string().min(1).max(4096),
    fingerprint: agentSshFingerprint
  })
])
export const agentSshUpdate = agentSshEndpoint.extend({
  previousName: agentSshName,
  fingerprint: agentSshFingerprint,
  auth: agentSshAuth.optional(),
  keepSavedPassphrase: z.boolean().optional(),
  allowAgentExec: z.boolean().optional(),
  startupCommand: agentSshStartupCommand.optional()
})
export const agentSshCommand = z.object({
  name: agentSshName,
  command: z
    .string()
    .min(1)
    .max(32768)
    .refine((value) => !!value.trim() && !value.includes('\0'))
})
export type AgentSshEndpoint = z.infer<typeof agentSshEndpoint>
export type AgentSshRegistration = z.infer<typeof agentSshRegistration>
export type AgentSshUpdate = z.infer<typeof agentSshUpdate>
export type AgentSshServerSummary = AgentSshEndpoint & {
  authType: AgentSshAuthType
  keyPath?: string
  hasPassphrase?: boolean
  fingerprint: string
  allowAgentExec: boolean
  startupCommand?: string
}
export type AgentSshResult = {
  stdout: string
  stderr: string
  exitCode: number | null
  signal: string | null
  truncated: boolean
}

export type AgentSshSettings = {
  list: () => Promise<AgentSshServerSummary[]>
  fingerprint: (endpoint: z.infer<typeof agentSshFingerprintRequest>) => Promise<string>
  register: (input: AgentSshRegistration) => Promise<AgentSshServerSummary[]>
  update: (input: AgentSshUpdate) => Promise<AgentSshServerSummary[]>
  remove: (name: string) => Promise<AgentSshServerSummary[]>
  test: (name: string) => Promise<void>
  pickKeyFile?: () => Promise<string | null>
  listDefaultKeys?: () => Promise<string[]>
  checkIntranetHost?: (host: string) => Promise<{ allowed: boolean; normalizedHost: string }>
  allowIntranetHost?: (host: string) => Promise<{ allowed: boolean; normalizedHost: string }>
}
