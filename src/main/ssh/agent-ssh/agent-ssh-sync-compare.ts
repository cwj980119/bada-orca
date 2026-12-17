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

export const MTIME_TOLERANCE_MS = 2000
const MAX_PREVIEW_CONFLICTS = 200

export type SyncFileMeta = {
  path: string
  size: number
  mtimeMs: number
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

type ScanResult = {
  files: Map<string, SyncFileMeta>
  skipped: number
}

type RemoteEntry = {
  filename: string
  attrs: Stats
}

function safeName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    !(process.platform === 'win32' && name.includes(':'))
  )
}

export async function scanLocalFiles(
  localRoot: string,
  ignored: (path: string) => boolean,
  onFound?: (count: number) => void
): Promise<ScanResult> {
  const files = new Map<string, SyncFileMeta>()
  let skipped = 0
  const directories = ['']
  while (directories.length > 0) {
    const directory = directories.pop() ?? ''
    const children = await readdir(join(localRoot, directory), { withFileTypes: true })
    for (const child of children) {
      if (!safeName(child.name)) {
        skipped += 1
        continue
      }
      const path = posix.join(directory, child.name)
      if (ignored(path) || child.isSymbolicLink()) {
        skipped += 1
        continue
      }
      if (child.isDirectory()) {
        directories.push(path)
        continue
      }
      if (!child.isFile()) {
        skipped += 1
        continue
      }
      const attrs = await lstat(join(localRoot, path))
      if (!attrs.isFile()) {
        skipped += 1
        continue
      }
      files.set(path, { path, size: attrs.size, mtimeMs: attrs.mtimeMs })
      onFound?.(files.size)
    }
  }
  return { files, skipped }
}

function readRemoteDirectory(sftp: SFTPWrapper, path: string): Promise<RemoteEntry[]> {
  return new Promise<RemoteEntry[]>((resolve, reject) => {
    sftp.readdir(path, (error, entries) => {
      if (error) {
        reject(error)
        return
      }
      resolve(entries)
    })
  })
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
  ignored: (path: string) => boolean,
  touch: () => void,
  onFound?: (count: number) => void
): Promise<ScanResult> {
  const files = new Map<string, SyncFileMeta>()
  let skipped = 0
  const directories = ['']
  while (directories.length > 0) {
    const directory = directories.pop() ?? ''
    const absolutePath = directory ? posix.join(remoteRoot, directory) : remoteRoot
    touch()
    let children: RemoteEntry[]
    try {
      children = await readRemoteDirectory(sftp, absolutePath)
    } catch (error) {
      if (!directory && isMissingRemoteRoot(error)) {
        return { files, skipped }
      }
      throw error
    }
    touch()
    for (const { filename, attrs } of children) {
      if (filename === '.' || filename === '..') {
        continue
      }
      if (!safeName(filename)) {
        skipped += 1
        continue
      }
      const path = posix.join(directory, filename)
      if (ignored(path) || attrs.isSymbolicLink()) {
        skipped += 1
        continue
      }
      if (attrs.isDirectory()) {
        directories.push(path)
        continue
      }
      if (!attrs.isFile()) {
        skipped += 1
        continue
      }
      files.set(path, { path, size: attrs.size, mtimeMs: attrs.mtime * 1000 })
      touch()
      onFound?.(files.size)
    }
  }
  return { files, skipped }
}

export function buildSyncComparisonPlan(
  direction: AgentSshSyncDirection,
  localFiles: ReadonlyMap<string, SyncFileMeta>,
  remoteFiles: ReadonlyMap<string, SyncFileMeta>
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
    if (
      existing &&
      file.size === existing.size &&
      Math.abs(file.mtimeMs - existing.mtimeMs) <= MTIME_TOLERANCE_MS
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
