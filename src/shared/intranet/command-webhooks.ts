import * as z from 'zod'

export const WebhookDestination = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bot'), id: z.string().min(1) }),
  z.object({ kind: z.literal('chat'), id: z.string().min(1) }),
  z.object({
    kind: z.literal('agent'),
    provider: z.string().min(1),
    id: z.string().min(1),
    ptyId: z.string(),
    processIncarnation: z.string()
  })
])
export type WebhookDestination = z.infer<typeof WebhookDestination>
export type WebhookChoice = { target: WebhookDestination; label: string }
export type WebhookScope = { kind: 'bot' | 'chat'; id: string }
export type WebhookMode = 'inbox' | 'commands'
const Payload = z
  .object({
    threadId: z
      .string()
      .min(1)
      .max(96)
      .regex(/^[\p{L}\p{N}_.:-]+$/u)
      .optional(),
    message: z
      .string()
      .trim()
      .min(1)
      .refine((text) => !/[\p{Cc}]/u.test(text.replaceAll('\n', ''))),
    requestId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,100}$/)
      .optional()
  })
  .strict()
const InboxPayload = Payload.extend({
  from: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
    .optional()
}).strict()

export function parseWebhookInput(mode: WebhookMode, value: unknown) {
  if (mode === 'inbox') {
    const parsed = InboxPayload.safeParse(value)
    return parsed.success ? { mode, ...parsed.data } : null
  }
  const parsed = Payload.safeParse(value)
  return parsed.success ? { mode, ...parsed.data } : null
}
export type WebhookInput = NonNullable<ReturnType<typeof parseWebhookInput>>
export const WebhookAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('targets') }),
  z.object({
    action: z.literal('issue'),
    target: WebhookDestination,
    mode: z.enum(['inbox', 'commands']).optional()
  }),
  z.object({ action: z.literal('rotate'), id: z.string().uuid() }),
  z.object({ action: z.literal('readdress'), id: z.string().uuid() }),
  z.object({ action: z.literal('disable'), id: z.string().uuid() })
])
export type WebhookAction = z.infer<typeof WebhookAction>
export type WebhookPanel = {
  status: 'off' | 'ready' | 'unconfigured' | 'failed'
  hooks: { id: string; mode: WebhookMode; label: string; url: string; target: WebhookDestination }[]
  choices?: WebhookChoice[]
  issued?: { id: string; key: string }
}
