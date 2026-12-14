import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { WebhookEndpoint } from './webhook-endpoint'
import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod'
import {
  WebhookDestination,
  parseWebhookInput,
  type WebhookAction,
  type WebhookInput,
  type WebhookPanel,
  type WebhookChoice
} from '../../shared/intranet/command-webhooks'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'

const HookBase = z.object({
  id: z.string().uuid(),
  threadScope: z.string().uuid().optional(),
  target: WebhookDestination,
  label: z.string()
})
// Existing records without a mode always require their original key.
const StoredHook = z.union([
  HookBase.extend({
    mode: z.literal('commands').default('commands'),
    digest: z.string().regex(/^[a-f0-9]{64}$/)
  }).strict(),
  HookBase.extend({ mode: z.literal('inbox') }).strict()
])
type Hook = z.infer<typeof StoredHook>
type Deliver = (
  target: WebhookDestination,
  input: WebhookInput,
  check: () => void,
  threadScope: string
) => Promise<string>
const digest = (key: string) => createHash('sha256').update(key).digest()
export class CommandReceiver {
  private hooks: Hook[] = []
  private readonly writer: AtomicSnapshotWriter
  private server?: Server
  private status: WebhookPanel['status'] = 'off'
  private readonly recent = new Map<string, number>()
  private readonly inboxRates = new WeakMap<Hook, { reset: number; count: number }>()
  private active = 0
  private corrupt = false
  private closing = false
  private readonly queues = new Map<string, Promise<void>>()
  private readonly ready: Promise<void>

  constructor(
    file: string,
    private readonly config: WebhookEndpoint | null,
    private readonly targets: () => Promise<WebhookChoice[]>,
    private readonly deliver: Deliver
  ) {
    this.writer = new AtomicSnapshotWriter(() => file, { fileMode: 0o600 })
    this.ready = this.load(file)
  }

  private async load(file: string) {
    try {
      this.hooks = StoredHook.array().parse(JSON.parse(await readFile(file, 'utf8')))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        this.corrupt = true
      }
    }
  }

  start() {
    return runKeyedSerializedOperation(this.queues, 'hooks', () => this.listen())
  }

  private async listen() {
    await this.ready
    const c = this.config
    if (this.corrupt) {
      this.status = 'failed'
      return
    }
    if (!c) {
      this.status = 'unconfigured'
      return
    }
    if (this.server || !this.hooks.length) {
      return
    }
    try {
      const [cert, key] = await Promise.all([readFile(c.cert), readFile(c.key)])
      if (this.closing) {
        return
      }
      const server = createServer(
        {
          cert,
          key,
          minVersion: 'TLSv1.2',
          requestTimeout: 15000,
          headersTimeout: 10000,
          maxHeaderSize: 4096
        },
        (req, res) => {
          res.setHeader('Connection', 'close')
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('Content-Type', 'application/json')
          void this.receive(req, res).catch(() =>
            res.writeHead(409).end('{"status":"unavailable"}')
          )
        }
      )
      server.maxConnections = 48
      server.setTimeout(30000)
      this.server = server
      await new Promise<void>((resolve) => {
        server.on('error', () => {
          if (this.server === server) {
            this.stopListener()
            this.status = 'failed'
          }
          resolve()
        })
        server.listen(c.port, c.ip, () => {
          this.status = 'ready'
          resolve()
        })
      })
    } catch {
      this.stopListener()
      this.status = 'failed'
    }
  }

  stop() {
    this.closing = true
    this.stopListener()
  }

  private stopListener() {
    this.status = 'off'
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
  }

  private async commit(hooks: Hook[]) {
    await this.writer.write(() => JSON.stringify(hooks))
    this.hooks = hooks
    if (!hooks.length) {
      this.stopListener()
    }
  }

  manage(action: WebhookAction): Promise<WebhookPanel> {
    return runKeyedSerializedOperation(this.queues, 'hooks', () => this.apply(action))
  }

  private async apply(action: WebhookAction): Promise<WebhookPanel> {
    await this.ready
    let issued: WebhookPanel['issued']
    let choices: WebhookChoice[] | undefined
    if (action.action === 'targets') {
      choices = await this.targets()
    }
    if (action.action === 'disable') {
      await this.commit(this.hooks.filter((h) => h.id !== action.id))
    }
    if (action.action === 'issue' || action.action === 'rotate' || action.action === 'readdress') {
      if (!this.config || this.corrupt) {
        throw new Error('webhook_configuration')
      }
      const previous =
        action.action === 'issue' ? undefined : this.hooks.find((h) => h.id === action.id)
      const choice =
        action.action === 'issue'
          ? (await this.targets()).find((c) => isDeepStrictEqual(c.target, action.target))
          : previous
      if (!choice || (action.action === 'rotate' && previous?.mode !== 'commands')) {
        throw new Error('webhook_target_unavailable')
      }
      const id = action.action === 'rotate' ? action.id : randomUUID()
      const base = {
        id,
        label: choice.label,
        target: choice.target,
        threadScope: previous?.threadScope ?? previous?.id ?? randomUUID()
      }
      const mode = action.action === 'issue' ? (action.mode ?? 'inbox') : previous?.mode
      let hook: Hook
      if (mode === 'inbox') {
        hook = { ...base, mode }
      } else if (action.action === 'readdress' && previous?.mode === 'commands') {
        hook = { ...previous, ...base }
      } else {
        const key = randomBytes(32).toString('base64url')
        hook = { ...base, mode: 'commands', digest: digest(key).toString('hex') }
        issued = { id, key }
      }
      await this.commit([...this.hooks.filter((h) => h !== previous), hook])
      await this.listen()
    }
    const base = this.config ? `https://${this.config.ip}:${this.config.port}` : ''
    return {
      status: this.status,
      hooks: this.hooks.map(({ id, mode, label, target }) => ({
        id,
        mode,
        target,
        label: `${target.kind} · ${label}`,
        url: base ? `${base}/${mode}/${id}` : ''
      })),
      issued,
      choices
    }
  }

  private async receive(req: IncomingMessage, res: ServerResponse) {
    const route = /^\/(commands|inbox)\/([a-f0-9-]{36})$/.exec(req.url ?? '')
    const hook = route && this.hooks.find((h) => h.mode === route[1] && h.id === route[2])
    const key = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
    if (
      req.method !== 'POST' ||
      !hook ||
      (hook.mode === 'commands' &&
        (!key || !timingSafeEqual(digest(key), Buffer.from(hook.digest, 'hex'))))
    ) {
      res.writeHead(403).end()
      return
    }
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      res.writeHead(415).end()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 16384) {
        res.writeHead(413).end()
        return
      }
      chunks.push(chunk)
    }
    const input = parseWebhookInput(hook.mode, parseBody(Buffer.concat(chunks)))
    if (!input || (input.threadId && hook.target.kind !== 'bot')) {
      res.writeHead(400).end()
      return
    }
    const check = () => {
      if (this.status !== 'ready' || !this.hooks.includes(hook)) {
        throw new Error('webhook_revoked')
      }
    }
    check()
    const now = Date.now()
    for (const [k, expiry] of this.recent) {
      if (expiry <= now) {
        this.recent.delete(k)
      }
    }
    const { requestId } = input
    const token = JSON.stringify([hook.id, input.threadId, requestId])
    if (requestId && this.recent.has(token)) {
      res.writeHead(409).end('{"status":"duplicate"}')
      return
    }
    if (this.active >= 8 || (requestId && this.recent.size >= 4096)) {
      res.writeHead(429).end()
      return
    }
    if (hook.mode === 'inbox') {
      const prior = this.inboxRates.get(hook)
      const rate = prior && prior.reset > now ? prior : { reset: now + 60000, count: 0 }
      if (rate.count >= 10) {
        res.writeHead(429, { 'Retry-After': Math.ceil((rate.reset - now) / 1000) }).end()
        return
      }
      rate.count++
      this.inboxRates.set(hook, rate)
    }
    if (requestId) {
      this.recent.set(token, now + 600000)
    }
    this.active++
    try {
      const status = await this.deliver(hook.target, input, check, hook.threadScope ?? hook.id)
      res
        .writeHead(['accepted', 'pending', 'queued'].includes(status) ? 202 : 409)
        .end(JSON.stringify({ status }))
    } finally {
      this.active--
    }
  }
}

function parseBody(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString('utf8'))
  } catch {
    return null
  }
}
