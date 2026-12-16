import { useMemo } from 'react'
import { Server } from 'lucide-react'
import { openQuickSshServer, useQuickSshServers } from '@/ssh/quick-ssh-servers'
import {
  matchPaletteExtraFields,
  type PaletteExtraResult,
  type PaletteExtraSource
} from './palette-extra-results'

/** Contributes registered SSH servers to Cmd+J when searching by server name, host, or "ssh". */
export function useSshPaletteSource({
  query,
  visible
}: {
  query: string
  visible: boolean
}): PaletteExtraSource | null {
  const servers = useQuickSshServers(visible)

  return useMemo((): PaletteExtraSource | null => {
    if (servers.length === 0) {
      return null
    }
    const trimmed = query.trim()
    const results: PaletteExtraResult[] = []
    servers.forEach((server, index) => {
      if (!trimmed) {
        results.push({
          id: `ssh:${server.id}`,
          title: server.label,
          titleRanges: [],
          rank: null,
          qualityClass: null,
          lastActiveAt: null,
          order: index,
          leading: (
            <Server className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          ),
          line: <span className="font-mono text-xs text-muted-foreground">{server.endpoint}</span>,
          onSelect: () => openQuickSshServer(server)
        })
        return
      }
      const match = matchPaletteExtraFields(
        `ssh:${server.id}`,
        [
          { id: 'title', text: server.label, role: 'primary' },
          { id: 'endpoint', text: `ssh ${server.endpoint}`, role: 'secondary' }
        ],
        trimmed
      )
      if (!match) {
        return
      }
      results.push({
        id: `ssh:${server.id}`,
        title: server.label,
        titleRanges: match.rangesByField.get('title') ?? [],
        rank: match.rank,
        qualityClass: match.qualityClass,
        lastActiveAt: null,
        order: index,
        leading: <Server className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />,
        line: <span className="font-mono text-xs text-muted-foreground">{server.endpoint}</span>,
        onSelect: () => openQuickSshServer(server)
      })
    })
    return {
      id: 'ssh-servers',
      catalogSize: servers.length,
      sectionLabel: (t) => t('auto.components.cmd.j.sshServers', 'SSH Servers'),
      emptyQueryCap: 0,
      typedPlacement: 'after-workspaces',
      leadsOnTie: false,
      results
    }
  }, [query, servers])
}
