import { posix } from 'node:path'
import type { Client, SFTPWrapper } from 'ssh2'
import type { PooledRemoteDirCache, PooledSftpContext } from './agent-ssh-sftp-pool'
import { scanRemoteFiles, type ScanResult, type SyncFileMeta } from './agent-ssh-sync-compare'

const EXEC_SCAN_TIMEOUT_MS = 15_000
const EXEC_SCAN_MAX_BYTES = 8 * 1024 * 1024

export function execPooledSshCommand(
  client: Client,
  command: string
): Promise<{ stdout: Buffer; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    let settled = false
    let activeChannel: { destroy: () => void } | undefined
    const finish = (cb: () => void) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        cb()
      }
    }
    const timer = setTimeout(() => {
      activeChannel?.destroy()
      finish(() => reject(new Error('SSH exec scan timed out.')))
    }, EXEC_SCAN_TIMEOUT_MS)
    client.exec(command, (error, channel) => {
      if (error || settled) {
        channel?.destroy()
        finish(() => reject(error ?? new Error('SSH exec scan timed out.')))
        return
      }
      activeChannel = channel
      const chunks: Buffer[] = []
      let totalBytes = 0
      let overflowed = false
      let exitCode: number | null = null
      channel.stderr.resume()
      channel.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length
        if (totalBytes > EXEC_SCAN_MAX_BYTES) {
          overflowed = true
          channel.destroy()
        } else {
          chunks.push(chunk)
        }
      })
      channel.on('error', (err: Error) => finish(() => reject(err)))
      channel.on('exit', (code: number | null) => {
        exitCode = code
      })
      channel.once('close', () =>
        finish(() =>
          overflowed
            ? reject(new Error('SSH exec scan output exceeded limit.'))
            : resolve({ stdout: Buffer.concat(chunks), exitCode })
        )
      )
      channel.end()
    })
  })
}

export type FastScanExec = (command: string) => Promise<{
  stdout: Buffer
  exitCode: number | null
}>

export function seedRemoteDirCache(cache: PooledRemoteDirCache, dirs?: Iterable<string>): void {
  if (!dirs) {
    return
  }
  for (const dir of dirs) {
    let current = posix.normalize(dir)
    while (current && current !== '.' && current !== '/' && !cache.knownDirs.has(current)) {
      cache.knownDirs.add(current)
      const parent = posix.dirname(current)
      if (parent === current) {
        break
      }
      current = parent
    }
  }
}

export async function scanRemoteWithFastPath(
  sftp: SFTPWrapper,
  remoteRoot: string,
  ignored: (path: string, isDirectory?: boolean) => boolean,
  touch: () => void,
  context: PooledSftpContext,
  onFound?: (count: number) => void
): Promise<ScanResult> {
  if (context.exec && context.getExecScanSupported() !== false) {
    const fast = await tryFastRemoteScan(context.exec, remoteRoot, ignored, touch, onFound)
    if (fast) {
      context.setExecScanSupported(true)
      seedRemoteDirCache(context.dirCache, fast.directories)
      return fast
    }
    context.setExecScanSupported(false)
  }
  const fallback = await scanRemoteFiles(sftp, remoteRoot, ignored, touch, onFound)
  seedRemoteDirCache(context.dirCache, fallback.directories)
  return fallback
}

export function shellQuotePosix(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function buildScanCommand(
  remoteRoot: string,
  ignored: (path: string, isDirectory?: boolean) => boolean
): string {
  const root = /^[-!(]/.test(remoteRoot) ? `./${remoteRoot}` : remoteRoot
  const pruneNames = ['.git', 'node_modules']
    .filter((name) => ignored(name, true))
    .map((name) => `-name ${shellQuotePosix(name)}`)
  const prune = pruneNames.length ? `-type d \\( ${pruneNames.join(' -o ')} \\) -prune -o ` : ''
  return (
    `LC_ALL=C find ${shellQuotePosix(root)} -mindepth 1 ${prune}` +
    "\\( -type f -printf 'F\\t%s\\t%T@\\t%P\\0' -o -type d -printf 'D\\t0\\t0\\t%P\\0' \\)"
  )
}

function safeSegment(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !/[\\\0]/.test(name) &&
    !(process.platform === 'win32' && name.includes(':'))
  )
}

export async function tryFastRemoteScan(
  exec: FastScanExec,
  remoteRoot: string,
  ignored: (path: string, isDirectory?: boolean) => boolean,
  touch: () => void,
  onFound?: (count: number) => void
): Promise<ScanResult | null> {
  if (!remoteRoot || remoteRoot.includes('\0')) {
    return null
  }
  const command = buildScanCommand(remoteRoot, ignored)
  let result: Awaited<ReturnType<FastScanExec>>
  touch()
  try {
    result = await exec(command)
  } catch {
    return null
  } finally {
    touch()
  }
  if (result.exitCode !== 0) {
    return null
  }

  const { stdout } = result
  const files = new Map<string, SyncFileMeta>()
  const directories = new Set<string>([posix.normalize(remoteRoot)])
  let skipped = 0
  let offset = 0
  while (offset < stdout.length) {
    const end = stdout.indexOf(0, offset)
    if (end === -1) {
      return null
    }
    const record = stdout.toString('utf8', offset, end)
    offset = end + 1
    // Only the first three tabs are separators. Filenames can contain tabs and newlines.
    const match = /^([FD])\t(\d+)\t(-?\d+(?:\.\d+)?)\t([\s\S]+)$/.exec(record)
    if (!match) {
      return null
    }
    const [, kind, sizeText, mtimeText, relativePath] = match
    const size = Number(sizeText)
    const mtimeSec = Number(mtimeText)
    const mtimeMs = Math.floor(mtimeSec * 1000)
    if (
      !Number.isSafeInteger(size) ||
      !Number.isSafeInteger(mtimeMs) ||
      (kind === 'D' && (size !== 0 || mtimeSec !== 0))
    ) {
      return null
    }

    // Validate before normalization so traversal segments cannot disappear.
    if (!relativePath.split('/').every(safeSegment)) {
      skipped += 1
      continue
    }
    const path = posix.normalize(relativePath)
    if (ignored(path, kind === 'D')) {
      skipped += 1
      continue
    }
    if (kind === 'D') {
      directories.add(posix.normalize(posix.join(remoteRoot, path)))
      continue
    }
    files.set(path, { path, size, mtimeMs })
    onFound?.(files.size)
  }
  return { files, skipped, directories }
}
