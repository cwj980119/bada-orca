import { createHash } from 'node:crypto'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { requireStructuredHost, startBotSession } from '../bots/bot-chat-session'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

const threads = new Map<string, Promise<void>>()

export async function webhookThread(
  runtime: OrcaRuntimeService,
  botId: string,
  scope: string,
  threadId: string,
  check: () => void
) {
  // The persisted hook scope gives retries and restarts the same session without exposing the URL.
  const id = `webhook_${createHash('sha256')
    .update(JSON.stringify([scope, botId, threadId]))
    .digest('hex')}`
  return runKeyedSerializedOperation(threads, id, async () => {
    const host = await requireStructuredHost(runtime)
    const bot = runtime.bots.list().find((item) => item.id === botId)
    if (!bot || bot.paused) {
      throw new Error('bot_unavailable')
    }
    check()
    if (!host.deps.store.getConversation(id)) {
      await startBotSession(runtime, bot, {
        sessionId: id,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] }
      })
      await host.setUserConversationName(id, `#${threadId}`, 'rename')
    }
    const record = host.deps.store.requireWritableRecord(id)
    if (
      record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
      record.location.executionHostId !== bot.hostId
    ) {
      throw new Error('webhook_thread_unavailable')
    }
    check()
    return id
  })
}
