import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentSshServers } from './AgentSshServers'
import type { AgentSshSettings } from '../../../../../shared/remote-runtime/ssh/agent-ssh'

const api: AgentSshSettings = {
  list: async () => [
    {
      name: 'Staging',
      host: '192.0.2.12',
      username: 'deploy',
      port: 22,
      authType: 'privateKey',
      keyPath: '~/.ssh/id_ed25519',
      hasPassphrase: false,
      fingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      allowAgentExec: true
    }
  ],
  test: async () => {},
  register: async () => [],
  update: async () => [],
  fingerprint: async () => 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  remove: async () => [],
  listDefaultKeys: async () => ['~/.ssh/id_ed25519']
}

export const registration = defineFixture({
  width: 620,
  render: () => (
    <div className="settings-view-shell bg-background p-4">
      <AgentSshServers api={api} />
    </div>
  ),
  interact: (frame) => frame.querySelector('button')?.click()
})
