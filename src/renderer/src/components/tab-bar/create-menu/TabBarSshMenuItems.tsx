import React from 'react'
import { Server, Settings } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { openQuickSshServer, type QuickSshServerEntry } from '@/ssh/quick-ssh-servers'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'

export function TabBarSshMenuItems({
  servers,
  worktreeId,
  groupId
}: {
  servers: readonly QuickSshServerEntry[]
  worktreeId?: string
  groupId?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (servers.length === 0) {
    return null
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger variant="default">
          <span className="flex text-muted-foreground">
            <Server className="size-4" />
          </span>
          <span className="flex-1 truncate">
            {t('auto.components.tab.bar.TabBar.openSshServer', 'SSH servers')}
          </span>
          <span className="text-2xs text-muted-foreground">{servers.length}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent scrollable collisionPadding={8} className="w-64">
          {servers.map((server) => (
            <DropdownMenuItem
              key={server.id}
              variant="create"
              onSelect={() => openQuickSshServer(server, { worktreeId, groupId })}
            >
              <span className="flex text-muted-foreground">
                <Server className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{server.label}</span>
                <span className="block truncate font-mono text-2xs text-muted-foreground">
                  {server.endpoint}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="create"
            onSelect={() => {
              const store = useAppStore.getState()
              store.openSettingsTarget({ pane: 'ssh', repoId: null })
              store.openSettingsPage()
            }}
          >
            <span className="flex text-muted-foreground">
              <Settings className="size-3.5" />
            </span>
            <span className="flex-1 truncate">
              {t('auto.components.tab.bar.TabBar.manageSshServers', 'Manage SSH servers…')}
            </span>
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}
