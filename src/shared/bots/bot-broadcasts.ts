/** Preserve the first delivery's position and keep repeated sends to one recipient distinct. */
export function groupBotBroadcasts<T>(
  messages: T[],
  keyOf: (message: T) => string | undefined,
  recipientOf: (message: T) => string
): T[][] {
  const rows: T[][] = []
  const broadcasts = new Map<string, T[]>()
  for (const message of messages) {
    const key = keyOf(message)
    const row = key ? broadcasts.get(key) : undefined
    if (row && !row.some((item) => recipientOf(item) === recipientOf(message))) {
      row.push(message)
    } else {
      const next = [message]
      rows.push(next)
      if (key) {
        broadcasts.set(key, next)
      }
    }
  }
  return rows
}
