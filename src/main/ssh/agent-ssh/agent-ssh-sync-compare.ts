import { lstat, readdir } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, win32 } from 'node:path'
import ignore from 'ignore'
import type { SFTPWrapper, Stats } from 'ssh2'
import type {
  AgentSshSyncDirection,
  AgentSshSyncPreview
} from '../../../shared/remote-runtime/ssh/agent-ssh-sync'

export function toPosixRelativePath(localRoot: string, fullPath: string): string {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(localRoot) || localRoot.includes('\\')
  const path = windows ? win32.relative(localRoot, fullPath) : relative(localRoot, fullPath)
  const result = path.replaceAll('\\', '/')
  if (
    fullPath.split(/[\\/]/).includes('..') ||
    result.split('/').includes('..') ||
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    result.includes('\0')
  ) {
    throw new Error('Path outside sync root')
  }
  return result
}

export function createSerialQueue() {
  let tail = Promise.resolve()
  return function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action)
    tail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
}

export function createSyncIgnoreMatcher(patterns: readonly string[]) {
  const matcher = ignore().add([...patterns])
  return (path: string): boolean => !!path && matcher.ignores(path.replaceAll('\\', '/'))
}

type SyncPathFilter = (path: string, isDirectory?: boolean) => boolean

export function createSyncPathFilter(
  ignorePatterns: readonly string[],
  includePatterns?: readonly string[]
): SyncPathFilter {
  const ignored = createSyncIgnoreMatcher(ignorePatterns)
  if (!includePatterns?.length) {
    return ignored
  }
  const included = createSyncIgnoreMatcher(includePatterns)
  return (path, isDirectory) => ignored(path) || (!isDirectory && !included(path))
}

export const MTIME_TOLERANCE_MS = 2000
const MAX_PREVIEW_CONFLICTS = 200
const LOCAL_SCAN_CONCURRENCY = 16
const REMOTE_SCAN_CONCURRENCY = 8

export type SyncFileMeta = { path: string; size: number; mtimeMs: number }

export type SyncBaselineEntry = {
  localSize: number
  localMtimeMs: number
  remoteSize: number
  remoteMtimeMs: number
}

export type SyncDiffEntry = SyncFileMeta & {
  reason: 'new' | 'newer' | 'conflict'
  targetSize?: number
  targetMtimeMs?: number
}

export type SyncComparisonPlan = {
  entries: SyncDiffEntry[]
  preview: AgentSshSyncPreview
  skippedCount: number
}

export type ScanResult = {
  files: Map<string, SyncFileMeta>
  skipped: number
  directories?: Set<string>
}

type RemoteEntry = { filename: string; attrs: Stats }

const safeName = (name: string): boolean =>
  name.length > 0 &&
  name !== '.' &&
  name !== '..' &&
  !/[\\/\0]/.test(name) &&
  !(process.platform === 'win32' && name.includes(':'))

function runScanQueue<T>(
  root: T,
  concurrency: number,
  visit: (item: T, enqueue: (item: T) => void) => Promise<void>
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const pending = [root]
    let active = 0
    let failed = false
    let firstError: unknown
    const enqueue = (item: T): void => {
      if (!failed) {
        pending.push(item)
        pump()
      }
    }
    const settle = (error?: unknown) => {
      if (error !== undefined && !failed) {
        failed = true
        firstError = error
      }
      active -= 1
      pump()
    }
    function pump(): void {
      while (!failed && active < concurrency && pending.length > 0) {
        const item = pending.pop()
        if (item === undefined) {
          break
        }
        active += 1
        visit(item, enqueue).then(() => settle(), settle)
      }
      if (active === 0) {
        if (failed) {
          reject(firstError)
        } else {
          resolve()
        }
      }
    }
    pump()
  })
}

export async function scanLocalFiles(
  localRoot: string,
  ignored: SyncPathFilter,
  onFound?: (count: number) => void
): Promise<ScanResult> {
  const files = new Map<string, SyncFileMeta>()
  let skipped = 0
  await runScanQueue<{ path: string; directory: boolean }>(
    { path: '', directory: true },
    LOCAL_SCAN_CONCURRENCY,
    async (item, enqueue) => {
      const fullPath = join(localRoot, item.path)
      if (!item.directory) {
        const attrs = await lstat(fullPath)
        if (!attrs.isFile()) {
          skipped += 1
          return
        }
        files.set(item.path, { path: item.path, size: attrs.size, mtimeMs: attrs.mtimeMs })
        onFound?.(files.size)
        return
      }
      const children = await readdir(fullPath, { withFileTypes: true })
      for (const child of children) {
        const path = posix.join(item.path, child.name)
        const directory = child.isDirectory()
        if (
          !safeName(child.name) ||
          ignored(path, directory) ||
          child.isSymbolicLink() ||
          (!directory && !child.isFile())
        ) {
          skipped += 1
          continue
        }
        enqueue({ path, directory })
      }
    }
  )
  return { files, skipped }
}

function readRemoteDirectory(sftp: SFTPWrapper, path: string): Promise<RemoteEntry[]> {
  return new Promise<RemoteEntry[]>((resolve, reject) =>
    sftp.readdir(path, (error, entries) => (error ? reject(error) : resolve(entries)))
  )
}

function isMissingRemoteRoot(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 2)
  )
}

export async function scanRemoteFiles(
  sftp: SFTPWrapper,
  remoteRoot: string,
  ignored: SyncPathFilter,
  touch: () => void,
  onFound?: (count: number) => void
): Promise<ScanResult> {
  const files = new Map<string, SyncFileMeta>()
  const directories = new Set<string>()
  let skipped = 0
  await runScanQueue<string>('', REMOTE_SCAN_CONCURRENCY, async (directory, enqueue) => {
    const absolutePath = directory ? posix.join(remoteRoot, directory) : remoteRoot
    touch()
    let children: RemoteEntry[]
    try {
      children = await readRemoteDirectory(sftp, absolutePath)
    } catch (error) {
      if (!directory && isMissingRemoteRoot(error)) {
        return
      }
      throw error
    }
    touch()
    directories.add(posix.normalize(absolutePath))
    for (const { filename, attrs } of children) {
      if (filename === '.' || filename === '..') {
        continue
      }
      const path = posix.join(directory, filename)
      const isDirectory = attrs.isDirectory()
      if (!safeName(filename) || ignored(path, isDirectory) || attrs.isSymbolicLink()) {
        skipped += 1
      } else if (isDirectory) {
        enqueue(path)
      } else if (attrs.isFile()) {
        files.set(path, { path, size: attrs.size, mtimeMs: attrs.mtime * 1000 })
        touch()
        onFound?.(files.size)
      } else {
        skipped += 1
      }
    }
  })
  return directories.size > 0 ? { files, skipped, directories } : { files, skipped }
}

function matchesBaseline(
  local: SyncFileMeta,
  remote: SyncFileMeta,
  base: SyncBaselineEntry
): boolean {
  return (
    local.size === base.localSize &&
    Math.abs(local.mtimeMs - base.localMtimeMs) <= MTIME_TOLERANCE_MS &&
    remote.size === base.remoteSize &&
    Math.abs(remote.mtimeMs - base.remoteMtimeMs) <= MTIME_TOLERANCE_MS
  )
}

export function buildSyncComparisonPlan(
  direction: AgentSshSyncDirection,
  localFiles: ReadonlyMap<string, SyncFileMeta>,
  remoteFiles: ReadonlyMap<string, SyncFileMeta>,
  baseline?: ReadonlyMap<string, SyncBaselineEntry>
): SyncComparisonPlan {
  const source = direction === 'up' ? localFiles : remoteFiles
  const target = direction === 'up' ? remoteFiles : localFiles
  const entries: SyncDiffEntry[] = []
  const preview: AgentSshSyncPreview = {
    direction,
    toTransfer: 0,
    newCount: 0,
    updateCount: 0,
    unchangedCount: 0,
    conflicts: [],
    totalBytes: 0
  }
  for (const [path, file] of source) {
    const existing = target.get(path)
    const base = existing && baseline?.get(path)
    if (
      existing &&
      ((file.size === existing.size &&
        Math.abs(file.mtimeMs - existing.mtimeMs) <= MTIME_TOLERANCE_MS) ||
        (base &&
          (direction === 'up'
            ? matchesBaseline(file, existing, base)
            : matchesBaseline(existing, file, base))))
    ) {
      preview.unchangedCount += 1
      continue
    }
    if (!existing) {
      entries.push({ ...file, reason: 'new' })
      preview.newCount += 1
    } else {
      const conflict = existing.mtimeMs > file.mtimeMs + MTIME_TOLERANCE_MS
      entries.push({
        ...file,
        reason: conflict ? 'conflict' : 'newer',
        targetSize: existing.size,
        targetMtimeMs: existing.mtimeMs
      })
      if (!conflict) {
        preview.updateCount += 1
      } else if (preview.conflicts.length < MAX_PREVIEW_CONFLICTS) {
        preview.conflicts.push({
          relativePath: path,
          reason: 'conflict',
          sourceSize: file.size,
          targetSize: existing.size,
          sourceMtimeMs: file.mtimeMs,
          targetMtimeMs: existing.mtimeMs
        })
      }
    }
    preview.totalBytes += file.size
  }
  preview.toTransfer = entries.length
  return { entries, preview, skippedCount: preview.unchangedCount }
}
