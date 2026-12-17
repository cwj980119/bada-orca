import { useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Square } from 'lucide-react'
import type {
  AgentSshSyncProgress,
  AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { Button } from '@/components/ui/button'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function compactPathTail(fullPath: string, maxSegments = 3): string {
  const trimmed = fullPath.trim()
  if (!trimmed) {
    return ''
  }
  const sep = trimmed.includes('\\') && !trimmed.startsWith('/') ? '\\' : '/'
  const parts = trimmed.split(/[\\/]+/).filter(Boolean)
  if (parts.length <= maxSegments) {
    return trimmed
  }
  const tail = parts.slice(-maxSegments).join(sep)
  return `…${sep}${tail}`
}

function formatBytes(bytes: number, t: Translate): string {
  if (bytes < 1024) {
    return t('agentSsh.sftp.bytes', '{{size}} B', { size: bytes })
  }
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  const size = (bytes / 1024 ** unit).toLocaleString(getIntlLocale(), { maximumFractionDigits: 1 })
  switch (unit) {
    case 1:
      return t('agentSsh.sftp.kilobytes', '{{size}} KB', { size })
    case 2:
      return t('agentSsh.sftp.megabytes', '{{size}} MB', { size })
    case 3:
      return t('agentSsh.sftp.gigabytes', '{{size}} GB', { size })
    default:
      return t('agentSsh.sftp.terabytes', '{{size}} TB', { size })
  }
}

function formatEta(ms: number | undefined, t: Translate): string | null {
  if (ms === undefined || !Number.isFinite(ms)) {
    return null
  }
  if (ms < 1000) {
    return t('agentSsh.sync.etaAlmostDone', '< 1s left')
  }
  const totalSeconds = Math.ceil(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    const remMinutes = minutes % 60
    return t('agentSsh.sync.etaHours', '~{{hours}}h {{minutes}}m left', {
      hours,
      minutes: remMinutes
    })
  }
  if (minutes > 0) {
    return t('agentSsh.sync.etaMinutes', '~{{minutes}}m {{seconds}}s left', { minutes, seconds })
  }
  return t('agentSsh.sync.etaSeconds', '~{{seconds}}s left', { seconds })
}

export function CompactSyncPath({
  label,
  path,
  muted = false
}: {
  label: string
  path: string
  muted?: boolean
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const compact = compactPathTail(path, 3)
  const isTruncated = compact !== path.trim()

  return (
    <div className="min-w-0 space-y-0.5">
      <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {isTruncated ? (
        <button
          type="button"
          title={path}
          onClick={() => setExpanded((prev) => !prev)}
          className={`block max-w-full text-left font-mono text-xs transition-colors hover:text-foreground ${
            expanded ? 'break-all' : 'truncate'
          } ${muted ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {expanded ? path : compact}
        </button>
      ) : (
        <p
          title={path}
          className={`truncate font-mono text-xs ${muted ? 'text-muted-foreground' : 'text-foreground'}`}
        >
          {path}
        </p>
      )}
    </div>
  )
}

export function AgentSshSyncProgressCard({
  progress,
  onCancel
}: {
  progress: AgentSshSyncProgress
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isScanning = progress.phase === 'scanning'
  const percent =
    progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.completedBytes / progress.totalBytes) * 100))
      : progress.totalFiles > 0
        ? Math.min(100, Math.round((progress.completedFiles / progress.totalFiles) * 100))
        : 0
  const eta = isScanning ? null : formatEta(progress.estimatedRemainingMs, t)
  const directionLabel =
    progress.direction === 'up'
      ? t('agentSsh.sync.uploadingProgress', 'Uploading {{completed}} / {{total}} ({{percent}}%)', {
          completed: progress.completedFiles,
          total: progress.totalFiles,
          percent
        })
      : t(
          'agentSsh.sync.downloadingProgress',
          'Downloading {{completed}} / {{total}} ({{percent}}%)',
          {
            completed: progress.completedFiles,
            total: progress.totalFiles,
            percent
          }
        )

  return (
    <div role="status" className="space-y-1.5 rounded-md border border-border bg-muted/40 p-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
          <span className="truncate">
            {isScanning
              ? t('agentSsh.sync.scanning', 'Scanning files… ({{count}} found)', {
                  count: progress.totalFiles
                })
              : directionLabel}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {eta && <span className="text-muted-foreground">{eta}</span>}
          {onCancel && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={onCancel}
              title={t('agentSsh.sync.stopSync', 'Stop sync')}
            >
              <Square className="size-3" />
              {t('agentSsh.sync.stop', 'Stop')}
            </Button>
          )}
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full bg-primary transition-all duration-200 ${
            isScanning ? 'w-1/3 animate-pulse' : ''
          }`}
          style={isScanning ? undefined : { width: `${percent}%` }}
        />
      </div>
      {!isScanning && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate font-mono" title={progress.currentFile ?? ''}>
            {progress.currentFile ? compactPathTail(progress.currentFile, 3) : ''}
          </span>
          {progress.totalBytes > 0 && (
            <span className="shrink-0">
              {formatBytes(progress.completedBytes, t)} / {formatBytes(progress.totalBytes, t)}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export function AgentSshSyncLog({
  events
}: {
  events: AgentSshSyncState['recentEvents']
}): React.JSX.Element | null {
  const t = useTranslate()
  if (events.length === 0) {
    return null
  }
  return (
    <div className="space-y-1 border-t pt-2">
      <h4 className="text-xs font-medium text-muted-foreground">
        {t('agentSsh.sync.recentEvents', 'Recent activity')}
      </h4>
      <ul className="scrollbar-sleek max-h-36 space-y-1 overflow-y-auto pr-2 text-xs">
        {events.map((event) => {
          const up = event.direction === 'up'
          const failed = event.status === 'error'
          const Icon = up ? ArrowUp : ArrowDown
          return (
            <li
              key={`${event.timestamp}-${event.direction}-${event.relativePath}-${event.status}`}
              className="py-0.5"
            >
              <div className="flex min-w-0 items-center gap-1.5 leading-snug">
                <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">
                  {up
                    ? t('agentSsh.sync.upload', 'Upload')
                    : t('agentSsh.sync.download', 'Download')}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono" title={event.relativePath}>
                  {compactPathTail(event.relativePath, 3)}
                </span>
                <span
                  className={`shrink-0 whitespace-nowrap ${
                    failed ? 'text-destructive' : 'text-muted-foreground'
                  }`}
                >
                  {failed ? t('agentSsh.sync.error', 'Error') : t('agentSsh.sync.ok', 'OK')}
                </span>
              </div>
              {failed && event.detail && (
                <p className="mt-0.5 pl-4 leading-snug text-destructive [overflow-wrap:anywhere]">
                  {event.detail}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
