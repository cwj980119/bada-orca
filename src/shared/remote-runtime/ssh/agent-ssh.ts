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
export const agentSshRegistration = agentSshEndpoint.extend({
  password: z.string().min(1).max(4096),
  fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/)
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
export type AgentSshResult = {
  stdout: string
  stderr: string
  exitCode: number | null
  signal: string | null
  truncated: boolean
}

export type AgentSshSettings = {
  list: () => Promise<AgentSshEndpoint[]>
  fingerprint: (endpoint: AgentSshEndpoint) => Promise<string>
  register: (input: AgentSshRegistration) => Promise<AgentSshEndpoint[]>
  remove: (name: string) => Promise<AgentSshEndpoint[]>
  test: (name: string) => Promise<void>
}
