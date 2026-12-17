import { describe, expect, it } from 'vitest'
import { createSyncIgnoreMatcher, toPosixRelativePath } from './agent-ssh-sync-compare'
import { tryFastRemoteScan } from './agent-ssh-sync-fast-scan'

describe('SSH sync paths and fast scan', () => {
  it('normalizes Windows paths and rejects traversal, siblings and other drives', () => {
    expect(toPosixRelativePath('C:\\work', 'C:\\work\\src\\file.ts')).toBe('src/file.ts')
    expect(toPosixRelativePath('/work', '/work/src/file.ts')).toBe('src/file.ts')
    expect(() => toPosixRelativePath('C:\\work', 'D:\\work\\file')).toThrow()
    expect(() => toPosixRelativePath('/work', '/work/../secret')).toThrow()
    expect(() => toPosixRelativePath('/work', '/work2/file')).toThrow()
  })

  it('matches nested directories, globs and negated patterns', () => {
    const ignored = createSyncIgnoreMatcher(['.git', 'node_modules/', '*.tmp', '!keep.tmp'])
    expect(
      ['project/.git/config', 'src\\node_modules\\index.js', 'src/cache.tmp'].map(ignored)
    ).toEqual([true, true, true])
    expect(['src/keep.tmp', 'src/index.ts'].map(ignored)).toEqual([false, false])
  })

  it('parses 1-RTT GNU find output with NUL delimiters and rejects malformed or unsafe paths', async () => {
    const ignored = createSyncIgnoreMatcher(['.git', '*.tmp'])
    const payload = Buffer.from(
      [
        'D\t0\t0\tsrc',
        'F\t12\t1700000001.5\tsrc/hello world.ts',
        'F\t5\t1700000002\tsrc/cache.tmp',
        'F\t5\t1700000002\t../escape.ts',
        ''
      ].join('\0'),
      'utf8'
    )
    const fast = await tryFastRemoteScan(
      async () => ({ stdout: payload, exitCode: 0 }),
      '/work',
      ignored,
      () => undefined
    )
    expect(fast?.files.get('src/hello world.ts')).toEqual({
      path: 'src/hello world.ts',
      size: 12,
      mtimeMs: 1_700_000_001_500
    })
    expect(fast?.files.size).toBe(1)
    expect(fast?.skipped).toBe(2)
    expect(fast?.directories?.has('/work/src')).toBe(true)
    expect(
      await tryFastRemoteScan(
        async () => ({ stdout: Buffer.from('bad'), exitCode: 1 }),
        '/work',
        ignored,
        () => undefined
      )
    ).toBeNull()
  })
})
