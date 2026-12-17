import { useMemo } from 'react'
import { AlertTriangle, Copy, Download, Loader2, Upload } from 'lucide-react'
import type {
  AgentSshSyncConflictDiff,
  AgentSshSyncConflictResolution
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { compactPathTail } from './AgentSshSyncProgressView'

type DiffLine = {
  id: string
  kind: 'same' | 'local' | 'remote'
  text: string
  localLine?: number
  remoteLine?: number
}

const MAX_LCS_LINES = 800

function computeLineDiff(localText: string, remoteText: string): DiffLine[] {
  const a = localText ? localText.split(/\r?\n/) : []
  const b = remoteText ? remoteText.split(/\r?\n/) : []
  const push = (
    out: DiffLine[],
    kind: DiffLine['kind'],
    text: string,
    localLine?: number,
    remoteLine?: number
  ) => {
    out.push({
      id: `${kind}:${localLine ?? 0}:${remoteLine ?? 0}`,
      kind,
      text,
      localLine,
      remoteLine
    })
  }
  if (a.length > MAX_LCS_LINES || b.length > MAX_LCS_LINES) {
    const out: DiffLine[] = []
    const len = Math.max(a.length, b.length)
    for (let i = 0; i < len; i++) {
      if (a[i] === b[i]) {
        push(out, 'same', a[i] ?? '', i + 1, i + 1)
      } else {
        if (i < a.length) {
          push(out, 'local', a[i] ?? '', i + 1)
        }
        if (i < b.length) {
          push(out, 'remote', b[i] ?? '', undefined, i + 1)
        }
      }
    }
    return out
  }
  const m = a.length
  const n = b.length
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]
    const nextRow = dp[i + 1]
    if (!row || !nextRow) {
      continue
    }
    for (let j = n - 1; j >= 0; j--) {
      row[j] =
        a[i] === b[j] ? (nextRow[j + 1] ?? 0) + 1 : Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push(out, 'same', a[i] ?? '', i + 1, j + 1)
      i++
      j++
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      push(out, 'local', a[i] ?? '', i + 1)
      i++
    } else {
      push(out, 'remote', b[j] ?? '', undefined, j + 1)
      j++
    }
  }
  while (i < m) {
    push(out, 'local', a[i] ?? '', i + 1)
    i++
  }
  while (j < n) {
    push(out, 'remote', b[j] ?? '', undefined, j + 1)
    j++
  }
  return out
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatMtime(ms: number): string {
  return ms > 0 ? new Date(ms).toLocaleString(getIntlLocale()) : '—'
}

export function AgentSshSyncConflictDialog({
  open,
  relativePath,
  diff,
  loading,
  resolving,
  error,
  onClose,
  onResolve
}: {
  open: boolean
  relativePath: string
  diff: AgentSshSyncConflictDiff | null
  loading: boolean
  resolving: boolean
  error: string | null
  onClose: () => void
  onResolve: (resolution: AgentSshSyncConflictResolution) => void
}): React.JSX.Element {
  const t = useTranslate()
  const lines = useMemo(
    () => (diff && !diff.binary ? computeLineDiff(diff.localContent, diff.remoteContent) : []),
    [diff]
  )
  const busy = loading || resolving

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !resolving && onClose()}>
      <DialogContent className="flex max-h-[82vh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <AlertTriangle className="size-4 shrink-0 text-destructive" />
              <span className="truncate" title={relativePath}>
                {t('agentSsh.sync.conflictDialogTitle', 'Resolve conflict: {{file}}', {
                  file: compactPathTail(relativePath, 3)
                })}
              </span>
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'agentSsh.sync.conflictDialogDesc',
              'Both local and remote versions changed. Review the differences and choose which version to keep.'
            )}
          </DialogDescription>
        </DialogHeader>

        {diff && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <Badge variant="outline">
              {t('agentSsh.sync.conflictLocalMeta', 'Local (-): {{size}} · {{time}}', {
                size: formatBytes(diff.localSize),
                time: formatMtime(diff.localMtimeMs)
              })}
            </Badge>
            <Badge variant="outline">
              {t('agentSsh.sync.conflictRemoteMeta', 'Remote (+): {{size}} · {{time}}', {
                size: formatBytes(diff.remoteSize),
                time: formatMtime(diff.remoteMtimeMs)
              })}
            </Badge>
            {diff.truncated && (
              <Badge variant="secondary">
                {t('agentSsh.sync.conflictTruncated', 'Preview truncated to 512 KB')}
              </Badge>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="break-words text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="scrollbar-sleek min-h-40 flex-1 overflow-auto rounded-md border bg-muted/30 font-mono text-[11px]">
          {loading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>{t('agentSsh.sync.conflictLoading', 'Loading file comparison…')}</span>
            </div>
          ) : diff?.binary ? (
            <div className="flex h-40 items-center justify-center px-4 text-center text-muted-foreground">
              {t(
                'agentSsh.sync.conflictBinary',
                'Binary file cannot be diffed as text. Choose Local, Remote, or Keep both.'
              )}
            </div>
          ) : lines.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-muted-foreground">
              {t('agentSsh.sync.conflictIdentical', 'File contents are identical.')}
            </div>
          ) : (
            <table className="w-full border-collapse">
              <tbody>
                {lines.map((line) => (
                  <tr
                    key={line.id}
                    className={
                      line.kind === 'local'
                        ? 'bg-destructive/15 text-foreground'
                        : line.kind === 'remote'
                          ? 'bg-workspace-status-review/15 text-foreground'
                          : 'text-muted-foreground'
                    }
                  >
                    <td className="w-10 select-none px-1.5 text-right opacity-60">
                      {line.localLine ?? ''}
                    </td>
                    <td className="w-10 select-none px-1.5 text-right opacity-60">
                      {line.remoteLine ?? ''}
                    </td>
                    <td className="w-5 select-none text-center font-semibold">
                      {line.kind === 'local' ? '-' : line.kind === 'remote' ? '+' : ' '}
                    </td>
                    <td className="whitespace-pre-wrap break-all pr-2">{line.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <DialogFooter className="flex-wrap">
          <Button type="button" size="sm" variant="ghost" disabled={resolving} onClick={onClose}>
            {t('agentSsh.sync.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onResolve('keep-both')}
          >
            <Copy className="size-3.5" />
            {t('agentSsh.sync.resolveKeepBoth', 'Keep both (save copy)')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onResolve('remote')}
          >
            <Download className="size-3.5" />
            {t('agentSsh.sync.resolveRemote', 'Use Remote')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={busy}
            onClick={() => onResolve('local')}
          >
            <Upload className="size-3.5" />
            {t('agentSsh.sync.resolveLocal', 'Use Local')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
