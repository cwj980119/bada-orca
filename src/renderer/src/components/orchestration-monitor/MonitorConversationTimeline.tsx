import { useEffect, useRef, useState } from 'react'
import { groupBotBroadcasts } from '../../../../shared/bots/bot-broadcasts'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { MessageBody, MonitorMessageBadges } from './MonitorDetails'
import { MonitorParticipantAvatar } from './MonitorParticipantAvatar'
import { progressReason } from './monitor-operation-labels'
import type { MonitorConversation } from './monitor-conversations'
import type { MonitorData, MonitorSelection } from './monitor-host-snapshot'

function ConversationBody({ message }: { message: MonitorData['messages'][number] }) {
  const preview = useRef<HTMLParagraphElement>(null)
  const [visible, setVisible] = useState(false)
  const truncated = message.truncated ?? message.preview.length === 300
  useEffect(() => {
    if (!truncated || !preview.current || visible) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
        }
      },
      { rootMargin: '600px' }
    )
    observer.observe(preview.current)
    return () => observer.disconnect()
  }, [truncated, visible])
  return truncated && visible ? (
    <MessageBody message={message} inline />
  ) : (
    <p ref={preview} className="whitespace-pre-wrap text-sm leading-relaxed">
      {message.preview}
    </p>
  )
}

function deliveryState(message: MonitorData['messages'][number]) {
  return JSON.stringify([
    message.delivery,
    message.question,
    message.outcome,
    message.task?.status,
    message.progress?.reason,
    message.progress?.stage
  ])
}

export function MonitorConversationTimeline({
  data,
  room,
  onSelect
}: {
  data: MonitorData
  room: MonitorConversation
  onSelect: (selection: MonitorSelection) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const rows = groupBotBroadcasts(
    room.messages,
    (m) =>
      m.broadcastKey &&
      JSON.stringify([m.host.id, m.from, m.broadcastKey, m.threadId, m.priority, m.type]),
    (m) => m.to
  )
  const scroll = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    if (!list.current) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (nearBottom.current && scroll.current) {
        scroll.current.scrollTop = scroll.current.scrollHeight
      }
    })
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [])
  const participant = (id: string) => data.participants.find((item) => item.id === id)
  const name = (id: string) => participant(id)?.name ?? id
  const lastId = room.messages.at(-1)?.id
  useEffect(() => {
    if (nearBottom.current && scroll.current) {
      scroll.current.scrollTo({
        top: scroll.current.scrollHeight,
        behavior: motionSafeScrollBehavior()
      })
    }
  }, [room.id, lastId])
  return (
    <div
      ref={scroll}
      className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto p-4"
      onScroll={() => {
        const element = scroll.current
        if (element) {
          nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }
      }}
    >
      <ol ref={list} className="space-y-4">
        {rows.map((deliveries, index) => {
          const message = deliveries[0]
          const state = deliveryState(message)
          const sameState = deliveries.every((item) => deliveryState(item) === state)
          const previous = rows[index - 1]?.[0]
          const date = new Date(message.createdAt)
          const day = date.toLocaleDateString(locale)
          const dayChanged =
            !previous || new Date(previous.createdAt).toLocaleDateString(locale) !== day
          return (
            <li key={message.id}>
              {dayChanged ? (
                <div className="mb-4 flex items-center gap-3 text-2xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  <time dateTime={message.createdAt}>{day}</time>
                  <span className="h-px flex-1 bg-border" />
                </div>
              ) : null}
              <article className="flex min-w-0 gap-3">
                <MonitorParticipantAvatar participant={participant(message.from)} />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <button
                      type="button"
                      className="break-words text-sm font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onSelect({ kind: 'participant', id: message.from })}
                    >
                      {name(message.from)}
                    </button>
                    <span className="break-words text-xs text-muted-foreground">
                      →{' '}
                      {deliveries.map((item, i) => (
                        <span key={item.id}>
                          {i ? ', ' : ''}
                          <button
                            type="button"
                            className="hover:underline"
                            onClick={() => onSelect({ kind: 'message', id: item.id })}
                          >
                            {name(item.to)}
                          </button>
                        </span>
                      ))}
                    </span>
                    <time
                      dateTime={message.createdAt}
                      title={date.toLocaleString(locale)}
                      className="text-2xs text-muted-foreground"
                    >
                      {date.toLocaleTimeString(locale, {
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </time>
                  </div>
                  <div className="space-y-2 rounded-xl border bg-background p-3 [overflow-wrap:anywhere]">
                    <p className="text-sm font-medium">{message.subject}</p>
                    <ConversationBody message={message} />
                    {message.threadId ? (
                      <p className="text-xs text-muted-foreground">
                        {t('orchestrationMonitor.thread', 'Reply to')}:{' '}
                        {data.messages.find(
                          (item) =>
                            item.host.id === message.host.id && item.rawId === message.threadId
                        )?.subject ?? message.threadId}
                      </p>
                    ) : null}
                    {(sameState ? [message] : deliveries).map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                      >
                        {!sameState && <span>{name(item.to)}</span>}
                        <MonitorMessageBadges message={item} />
                        {item.progress ? (
                          <span>{progressReason(t, item.progress.reason)}</span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </article>
            </li>
          )
        })}
      </ol>
      {!room.messages.length ? (
        <p className="p-4 text-center text-sm text-muted-foreground">
          {t('orchestrationMonitor.noMessages', 'No messages in this scope.')}
        </p>
      ) : null}
    </div>
  )
}
