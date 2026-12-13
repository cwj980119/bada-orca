import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentSshServers } from './AgentSshServers'
import type { AgentSshSettings } from '../../../../../shared/remote-runtime/ssh/agent-ssh'

const api: AgentSshSettings = {
  list: async () => [{ name: 'Staging', host: '192.0.2.12', username: 'deploy', port: 22 }],
  test: async () => {},
  register: async () => [],
  fingerprint: async () => 'SHA256:example',
  remove: async () => []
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
