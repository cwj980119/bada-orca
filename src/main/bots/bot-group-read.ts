import type { z } from 'zod'
import type { BotGroupRead } from '../../shared/bots/bot-group'
import type { BotGroupStore } from './bot-group-store'
import type { BotGroupMessageChanges } from './bot-group-message-changes'

/** One room's latest page; its `group` carries that room's member sessions. */
export function readBotGroup(
  groups: { store: BotGroupStore; changes: BotGroupMessageChanges },
  groupId: string,
  beforeSequence?: number,
  threadId?: string,
  changes?: Pick<z.infer<typeof BotGroupRead>, 'afterChange' | 'revision'>
) {
  const group = groups.store.room(groupId, threadId)
  const cursor = groups.changes.cursor(groupId, threadId)
  if (
    changes?.afterChange !== undefined &&
    changes.revision === group.revision &&
    changes.afterChange <= cursor
  ) {
    const page = groups.changes.read(groupId, threadId, changes.afterChange)
    return {
      group,
      ...page,
      delta: true,
      hasEarlier: false
    }
  }
  const messages = groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  return {
    group,
    cursor,
    delta: false,
    hasMoreChanges: false,
    messages,
    hasEarlier:
      messages.length > 0 &&
      groups.store.roomMessages(groupId, threadId, 1, messages[0].sequence).length > 0
  }
}
