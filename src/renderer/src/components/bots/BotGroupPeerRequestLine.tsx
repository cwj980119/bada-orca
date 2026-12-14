import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import { botGroupPeerLine } from '../../../../shared/bots/bot-group-peer-line'
import { groupBotBroadcasts } from '../../../../shared/bots/bot-broadcasts'
import { orchestrationMailDisplayText } from '../../../../shared/agent-session/view/messages/orchestration-mail-display-text'
import type { BotGroupSession } from './BotGroupSessionReader'

type PeerMessage = NonNullable<BotGroupMessage['peerMessages']>[number] & { recipients: string[] }

export function groupPeerMessages(messages: readonly BotGroupMessage[]) {
  const rows = new Map<string, PeerMessage[]>()
  const deliveries = messages.flatMap((message) => {
    if (message.author.kind !== 'bot' || !message.peerMessages?.length) {
      return []
    }
    const to = message.author
    rows.set(message.id, [])
    return message.peerMessages.map((mail) => ({ message, mail, to }))
  })
  for (const row of groupBotBroadcasts(
    deliveries,
    ({ message, mail }) =>
      mail.broadcastKey &&
      JSON.stringify([
        message.groupId,
        message.threadId,
        message.rootRequestId,
        mail.from,
        mail.broadcastKey
      ]),
    (item) => item.to.id
  )) {
    const { message, mail } = row[0]
    rows.get(message.id)?.push({ ...mail, recipients: row.map((item) => item.to.name) })
  }
  return rows
}

function earlierMail(
  message: BotGroupMessage,
  session?: BotGroupSession
): PeerMessage[] | undefined {
  const peer = message.requester ?? message.answeredBy
  const turn = message.turns[0]
  if (!peer || !turn || message.author.kind !== 'bot') {
    return
  }
  const items =
    turn.frozenItems ?? session?.groupTurnItems(turn.operationId, turn.workerDispatchIds)
  for (const { body } of items ?? []) {
    if (
      body.kind !== 'message' ||
      body.role !== 'user' ||
      body.blocks.length !== 1 ||
      body.blocks[0].type !== 'text'
    ) {
      continue
    }
    const notice = body.from?.orchestration
    if (notice?.message !== 'mail-notice' || notice.messages.length !== 1) {
      continue
    }
    const mail = notice.messages[0]
    if (!mail.content) {
      continue
    }
    const text = orchestrationMailDisplayText(
      body.blocks[0].text,
      { ...mail, content: { subject: mail.content.subject, body: mail.content.body } },
      false
    )
    if (text) {
      return [
        {
          id: mail.messageId,
          from: peer.name,
          recipients: [message.author.name],
          subject: '',
          body: text
        }
      ]
    }
  }
  return undefined
}

/** A bot-to-bot hand-off: who asked whom, or whose reply the asker read, between the owner's messages. */
export function BotGroupPeerRequestLine({
  message,
  rows,
  sessions
}: {
  message: BotGroupMessage
  rows: ReadonlyMap<string, PeerMessage[]>
  sessions: ReadonlyMap<string, BotGroupSession>
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const deliveries =
    rows.get(message.id) ?? earlierMail(message, sessions.get(message.turns[0]?.sessionId))
  if (deliveries) {
    return deliveries.length ? (
      <div className="space-y-4">
        {deliveries.map((mail) => (
          <article
            data-group-peer-request
            key={mail.id}
            className="min-w-0 space-y-1 text-sm text-chat-foreground [overflow-wrap:anywhere]"
          >
            <p className="font-medium">
              {mail.from} → {mail.recipients.join(', ')}
            </p>
            {mail.subject && <p className="font-medium whitespace-pre-wrap">{mail.subject}</p>}
            {mail.body && mail.body !== mail.subject && (
              <p className="whitespace-pre-wrap">{mail.body}</p>
            )}
          </article>
        ))}
      </div>
    ) : null
  }
  const line = botGroupPeerLine(message)
  return (
    <p data-group-peer-request className="text-center text-xs text-chat-foreground-faint">
      {line.kind === 'asked'
        ? t('bots.groups.peerAsked', '{{from}} asked {{to}}', line)
        : line.kind === 'told'
          ? t('bots.groups.peerTold', '{{from}} told {{to}}', line)
          : line.kind === 'read'
            ? t('bots.groups.peerReplyRead', "{{reader}} read {{peer}}'s reply", line)
            : t('bots.groups.peerFollowedUp', '{{bot}} followed up', line)}
    </p>
  )
}
