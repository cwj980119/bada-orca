import { useMemo } from 'react'
import {
  openQuickSshServer,
  useQuickSshServers,
  type QuickSshServerEntry
} from '@/ssh/quick-ssh-servers'
import { withQuickSshMenuOptions, type TabCreateMenuOption } from './tab-create-menu-options'

/** Adds registered SSH servers to the + menu's searchable actions and handles opening them. */
export function useSshQuickOpenMenuOptions(
  menuOptions: TabCreateMenuOption[],
  onSelectMenuOption: (option: TabCreateMenuOption) => void,
  menuOpen: boolean,
  target?: { worktreeId?: string; groupId?: string }
): {
  menuOptions: TabCreateMenuOption[]
  onSelectMenuOption: (option: TabCreateMenuOption) => void
  quickSshServers: readonly QuickSshServerEntry[]
} {
  const quickSshServers = useQuickSshServers(menuOpen)
  const options = useMemo(
    () =>
      quickSshServers.length === 0
        ? menuOptions
        : withQuickSshMenuOptions(menuOptions, quickSshServers),
    [menuOptions, quickSshServers]
  )
  if (quickSshServers.length === 0) {
    return { menuOptions, onSelectMenuOption, quickSshServers }
  }
  return {
    menuOptions: options,
    quickSshServers,
    onSelectMenuOption: (option) => {
      if (option.kind !== 'open-ssh-server') {
        onSelectMenuOption(option)
        return
      }
      if (option.sshServer) {
        openQuickSshServer(option.sshServer, target)
      }
    }
  }
}
