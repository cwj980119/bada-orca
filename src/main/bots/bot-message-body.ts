import type { StructuredAgentSessionFirstMessage } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { AutomationTriggeredBy } from '../../shared/bots/bot-acts-for'

/** Admission options and message provenance for a host-initiated turn. */
export type BotRunFields = {
  budgetMs?: number
  beforeSend?: (sessionId: string) => Promise<void>
  beforeRun?: () => void
  memorySource?: string
  triggeredBy?: AutomationTriggeredBy
  automationRun?: AutomationRunMessage
}

/** A message to a bot's session, as native chat sends it. */
export function botMessageBody(
  text: string,
  run: BotRunFields = {}
): StructuredAgentSessionFirstMessage['body'] {
  const { memorySource, triggeredBy, automationRun } = run
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...(memorySource ? { memorySource } : {}),
    ...(memorySource && triggeredBy ? { triggeredBy } : {}),
    ...(automationRun ? { origin: 'automation-run' as const, automationRun } : {})
  }
}
