import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, Loader2, Square } from 'lucide-react'
import type {
  AgentSshSyncEvent,
  AgentSshSyncProgress,
  AgentSshSyncState
} from '../../../../shared/remote-runtime/ssh/agent-ssh-sync'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function AgentSshSyncLastChecked({ timestamp }: { timestamp: number }): React.JSX.Element {
  const t = useTranslate()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  const elapsed =
    seconds < 60
      ? t('agentSsh.sync.elapsedSeconds', '{{count}}s', { count: seconds })
      : seconds < 3600
        ? t('agentSsh.sync.elapsedMinutes', '{{count}}m', { count: Math.floor(seconds / 60) })
        : seconds < 86400
          ? t('agentSsh.sync.elapsedHours', '{{count}}h', { count: Math.floor(seconds / 3600) })
          : t('agentSsh.sync.elapsedDays', '{{count}}d', { count: Math.floor(seconds / 86400) })

  return (
    <time
      className="text-[11px] tabular-nums text-muted-foreground"
      dateTime={new Date(timestamp).toISOString()}
      title={new Date(timestamp).toLocaleString(getIntlLocale())}
    >
      {t('agentSsh.sync.checkedAgo', 'Checked {{elapsed}} ago', { elapsed })}
    </time>
  )
}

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
      <div className={`font-mono text-xs ${muted ? 'text-muted-foreground' : 'text-foreground'}`}>
        {isTruncated ? (
          <button
            type="button"
            title={path}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="block max-w-full text-left [overflow-wrap:anywhere] hover:underline"
          >
            {expanded ? path : compact}
          </button>
        ) : (
          <p title={path} className="[overflow-wrap:anywhere]">
            {path}
          </p>
        )}
      </div>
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
  const counts = { completed: progress.completedFiles, total: progress.totalFiles, percent }
  const label = isScanning
    ? t('agentSsh.sync.scanning', 'Scanning files… ({{count}} found)', {
        count: progress.totalFiles
      })
    : progress.direction === 'up'
      ? t(
          'agentSsh.sync.uploadingProgress',
          'Uploading {{completed}} / {{total}} ({{percent}}%)',
          counts
        )
      : t(
          'agentSsh.sync.downloadingProgress',
          'Downloading {{completed}} / {{total}} ({{percent}}%)',
          counts
        )
  const Icon = isScanning ? Loader2 : progress.direction === 'up' ? ArrowUp : ArrowDown

  return (
    <div className="min-w-0 space-y-1.5 py-1 text-xs tabular-nums">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div role="status" className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
          <Icon
            aria-hidden="true"
            className={`size-3.5 shrink-0 text-muted-foreground ${isScanning ? 'animate-spin' : ''}`}
          />
          <span className="text-foreground [overflow-wrap:anywhere]">{label}</span>
        </div>
        {eta && <span className="whitespace-nowrap text-[11px] text-muted-foreground">{eta}</span>}
        {onCancel && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onCancel}
            title={t('agentSsh.sync.stopSync', 'Stop sync')}
          >
            <Square className="size-3" aria-hidden="true" />
            {t('agentSsh.sync.stop', 'Stop')}
          </Button>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={isScanning ? undefined : percent}
        className="h-1 w-full overflow-hidden rounded-sm bg-muted"
      >
        <div
          className={`h-full bg-primary ${
            isScanning ? 'w-1/3 animate-pulse' : 'transition-[width] duration-200 ease-out'
          }`}
          style={isScanning ? undefined : { width: `${percent}%` }}
        />
      </div>
      {!isScanning && (progress.currentFile || progress.totalBytes > 0) && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
          {progress.currentFile && (
            <span
              className="min-w-0 flex-1 basis-24 font-mono [overflow-wrap:anywhere]"
              title={progress.currentFile}
            >
              {compactPathTail(progress.currentFile, 3)}
            </span>
          )}
          {progress.totalBytes > 0 && (
            <span className="ml-auto whitespace-nowrap">
              {formatBytes(progress.completedBytes, t)} / {formatBytes(progress.totalBytes, t)}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function SyncActivityRow({
  event,
  timeFormat
}: {
  event: AgentSshSyncEvent
  timeFormat: Intl.DateTimeFormat
}): React.JSX.Element {
  const t = useTranslate()
  const up = event.direction === 'up'
  const failed = event.status === 'error'
  const Icon = up ? ArrowUp : ArrowDown
  const direction = up
    ? t('agentSsh.sync.upload', 'Upload')
    : t('agentSsh.sync.download', 'Download')
  const row = (
    <span className="flex min-h-6 min-w-max items-center gap-1.5 whitespace-nowrap px-1 py-0.5">
      <time className="shrink-0 font-mono tabular-nums text-muted-foreground">
        {timeFormat.format(event.timestamp)}
      </time>
      <span title={direction} className="shrink-0 text-muted-foreground">
        <Icon className="size-3" aria-hidden="true" />
        <span className="sr-only">{direction}</span>
      </span>
      <span className="flex-1 font-mono text-foreground" title={event.relativePath}>
        {compactPathTail(event.relativePath, 2)}
      </span>
      <span
        className={`flex shrink-0 items-center gap-0.5 font-medium ${
          failed ? 'text-destructive' : 'text-muted-foreground'
        }`}
      >
        {failed ? t('agentSsh.sync.error', 'Error') : t('agentSsh.sync.ok', 'OK')}
        {failed && event.detail ? (
          <ChevronRight
            aria-hidden="true"
            className="size-3 transition-transform group-open:rotate-90"
          />
        ) : (
          <span aria-hidden="true" className="size-3" />
        )}
      </span>
    </span>
  )

  return (
    <li className="min-w-0">
      {failed && event.detail ? (
        <details className="group">
          <summary className="cursor-pointer list-none rounded-sm hover:bg-muted [&::-webkit-details-marker]:hidden">
            {row}
          </summary>
          <div className="mx-1 mb-1 border-l-2 border-destructive/40 py-1 pl-2">
            <p className="select-text whitespace-pre-wrap font-mono leading-relaxed text-destructive [overflow-wrap:anywhere]">
              {event.detail}
            </p>
          </div>
        </details>
      ) : (
        <div className="rounded-sm hover:bg-muted">{row}</div>
      )}
    </li>
  )
}

export function AgentSshSyncLog({
  events
}: {
  events: AgentSshSyncState['recentEvents']
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const locale = getIntlLocale()
  const timeFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }),
    [locale]
  )
  if (events.length === 0) {
    return null
  }

  const errors = events.filter((event) => event.status === 'error')
  const filtering = errorsOnly && errors.length > 0
  const visibleEvents = filtering ? errors : events
  const filters = [
    { errors: false, label: t('agentSsh.sync.activityAll', 'All') },
    { errors: true, label: t('agentSsh.sync.activityErrors', 'Errors') }
  ]

  return (
    <div className="min-w-0 border-t border-border pt-1">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <CollapsibleTrigger type="button">
            <span className="flex min-h-6 items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">
              <ChevronRight
                aria-hidden="true"
                className={`size-3 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
              />
              <span className="tabular-nums">
                {t('agentSsh.sync.activityCount', 'Activity ({{count}})', { count: events.length })}
              </span>
            </span>
          </CollapsibleTrigger>
          {errors.length > 0 && (
            <div
              role="group"
              aria-label={t('agentSsh.sync.activityFilter', 'Filter activity')}
              className="flex items-center gap-0.5 rounded-sm bg-muted p-0.5 text-[11px]"
            >
              {filters.map((filter) => (
                <button
                  key={filter.errors ? 'errors' : 'all'}
                  type="button"
                  aria-pressed={filtering === filter.errors}
                  onClick={() => {
                    setErrorsOnly(filter.errors)
                    setOpen(true)
                  }}
                  className={`rounded-sm px-1.5 py-0.5 leading-4 transition-colors ${
                    filtering === filter.errors
                      ? 'bg-card font-medium text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {filter.label}
                  {filter.errors && (
                    <span className="ml-1 tabular-nums text-destructive">{errors.length}</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
        <CollapsibleContent>
          <ul className="scrollbar-sleek mt-1 max-h-44 min-w-0 overflow-auto text-[11px] leading-4">
            {visibleEvents.map((event) => (
              <SyncActivityRow
                key={`${event.timestamp}-${event.direction}-${event.relativePath}-${event.status}`}
                event={event}
                timeFormat={timeFormat}
              />
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
