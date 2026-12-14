// @protected-copy scope=file
import { randomUUID } from 'node:crypto'
import type { WebhookInput } from '../../shared/intranet/command-webhooks'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { translateMain as t } from '../i18n/main-i18n'
import { watchBotTurnEnds, type BotTurnEnd } from '../bots/bot-run-turn-watch'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { writeStructuredAgentSessionOrcaNote } from '../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'

const labels = {
  received: () => t('intranet.hooks.received', 'Received'),
  queued: () => t('intranet.hooks.queued', 'Queued'),
  running: () => t('intranet.hooks.running', 'Running'),
  done: () => t('intranet.hooks.done', 'Completed'),
  stopped: () => t('intranet.hooks.stopped', 'Canceled'),
  failed: () => t('intranet.hooks.failed', 'Failed'),
  unknown: () => t('intranet.hooks.unknown', 'Outcome unconfirmed')
}
type State = keyof typeof labels

function finalState(end: BotTurnEnd): State {
  if ('unavailable' in end) {
    return end.unavailable === 'removed' ? 'stopped' : 'unknown'
  }
  switch (end.outcome) {
    case 'success':
      return 'done'
    case 'failure':
      return 'failed'
    case 'cancellation':
      return 'stopped'
    case 'superseded':
      return 'unknown'
  }
}

export function webhookReceipt(host: StructuredAgentSessionHost, input: WebhookInput) {
  const id = `webhook-${randomUUID()}`
  const title =
    input.mode === 'commands'
      ? t('intranet.hooks.commandTitle', 'Webhook command · Key verified')
      : t('intranet.hooks.mailTitle', 'Webhook message · Unverified sender')
  const sender = input.mode === 'inbox' && input.from ? inlineUntrusted(input.from, 80) : null
  const preview = inlineUntrusted(input.message, 120)
  const heading = [title, sender, input.threadId && `#${input.threadId}`]
    .filter(Boolean)
    .join(' · ')
  let sessionId = ''
  let last: State | undefined
  const update = async (state: State) => {
    if (!sessionId || last === state) {
      return
    }
    last = state
    await writeStructuredAgentSessionOrcaNote(host, sessionId, id, {
      kind: 'status',
      presentation: 'webhook-receipt',
      text: `${heading} · ${labels[state]()}\n${preview}${input.message.length > 120 ? '…' : ''}`
    })
  }
  return {
    receive: async (session: string) => {
      sessionId = session
      await update('received')
    },
    failed: () => update('failed'),
    async track(outcome: StructuredSessionTurnOutcome, fingerprint: string) {
      if (
        outcome.kind === 'refused' ||
        (outcome.kind === 'sent' && outcome.submission?.dispatchState === 'rejected')
      ) {
        await update('failed')
        return
      }
      if (outcome.kind === 'queued') {
        await update('queued')
      }
      const watch = watchBotTurnEnds(host, () => update('running'))
      const end = await watch.next({
        sessionId,
        clientMessageId: outcome.clientMessageId,
        fingerprint
      })
      await update(finalState(end))
    },
    unknown: () => update('unknown')
  }
}
