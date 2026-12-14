import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import { WebhookAction } from '../../shared/intranet/command-webhooks'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { receiverConfig } from '../intranet-webhooks/webhook-endpoint'
import { CommandReceiver } from '../intranet-webhooks/command-receiver'
import { mainProcessState } from './main-process-state'

export function installCommandWebhooks(runtime: OrcaRuntimeService) {
  const profile = mainProcessState.activeOrcaProfile
  if (!profile) {
    return
  }
  const receiver = new CommandReceiver(
    join(profile.profileDirectory, 'command-webhooks.json'),
    receiverConfig(process.env),
    async () => (await import('../intranet-webhooks/command-delivery')).commandTargets(runtime),
    async (...args) =>
      (await import('../intranet-webhooks/command-delivery')).deliverWebhook(runtime, ...args)
  )
  void receiver.start()
  ipcMain.handle('settings:command-webhooks', (event, input: unknown) => {
    if (
      event.sender !== mainProcessState.mainWindow?.webContents ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('desktop_only')
    }
    return receiver.manage(WebhookAction.parse(input))
  })
  app.once('will-quit', () => receiver.stop())
}
