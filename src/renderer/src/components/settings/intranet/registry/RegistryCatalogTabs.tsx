import { useTranslate } from '@/i18n/use-translate'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../../ui/tabs'
import { RegistrySkillCatalog } from './RegistrySkillCatalog'
import { RegistryServiceCatalog } from './RegistryServiceCatalog'
import type { IntranetMcpServer } from '../../../../../../shared/intranet/intranet-resources'

export function RegistryCatalogTabs(props: {
  connected: boolean
  refresh: number
  disabled: boolean
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onMcpConnected?: (server: IntranetMcpServer) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tabs defaultValue="skill" className="my-3">
      <TabsList className="mx-5" size="sm">
        <TabsTrigger value="mcp" data-registry-tab="mcp" disabled={props.disabled || props.busy}>
          {t('intranet.registry.mcpTab', 'MCP')}
        </TabsTrigger>
        <TabsTrigger
          value="agent"
          data-registry-tab="agent"
          disabled={props.disabled || props.busy}
        >
          {t('intranet.registry.agentTab', 'Agents')}
        </TabsTrigger>
        <TabsTrigger
          value="skill"
          data-registry-tab="skill"
          disabled={props.disabled || props.busy}
        >
          {t('intranet.registry.skillTab', 'Skills')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="mcp">
        <RegistryServiceCatalog {...props} kind="mcp" />
      </TabsContent>
      <TabsContent value="agent">
        <RegistryServiceCatalog {...props} kind="agent" />
      </TabsContent>
      <TabsContent value="skill">
        <RegistrySkillCatalog {...props} />
      </TabsContent>
    </Tabs>
  )
}
