import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { resolveWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import { hasNativeExecutableHeader } from '../../../shared/shell/launch/cli-runtime-pairing-inputs'
import {
  openLocalRegularFile,
  readLocalFilePrefix
} from '../../filesystem/local-file-io/local-regular-file-read'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { assertStructuredAgentResolutionCurrent } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  readAgentCliVersion,
  type AgentCliVersionInput,
  type AgentCliVersionReader
} from '../../agent-launch/preflight/agent-cli-version-probe'

// A wrapper can choose a different release per workspace. Only share a direct binary.
function chatBinary({ program, prefixArgs, env }: AgentCliVersionInput): string | null {
  if (prefixArgs?.length || !isAbsolute(program)) {
    return null
  }
  if (process.platform === 'win32' && /\.cmd$/i.test(program)) {
    const shim = resolveWindowsCmdShim(program, env ?? process.env)
    if (!shim || shim.prefixArgs.length) {
      return null
    }
    program = shim.program
  }
  return /^opencode2?(?:\.exe)?$/i.test(basename(program)) ? program : null
}

type Probe = ReturnType<AgentCliVersionReader>
const versions = new Map<string, { signature: string; result: Probe }>()

async function isChatBinary(program: string): Promise<boolean> {
  const { handle } = await openLocalRegularFile(program)
  try {
    return hasNativeExecutableHeader(await readLocalFilePrefix(handle, 4))
  } finally {
    await handle.close()
  }
}

async function binaryVersion(input: AgentCliVersionInput): Promise<Awaited<Probe> | null> {
  assertStructuredAgentResolutionCurrent(input.operation)
  const program = chatBinary(input)
  if (!program) {
    return null
  }
  const info = await stat(program, { bigint: true }).catch(() => null)
  assertStructuredAgentResolutionCurrent(input.operation)
  if (!info?.isFile()) {
    return null
  }
  const signature = fileStatSignature(info)
  const key = basename(program).toLowerCase()
  if (
    versions.get(key)?.signature !== signature &&
    !(await isChatBinary(program).catch(() => false))
  ) {
    return null
  }
  // Another chat can start its probe while the binary header is being read.
  const cached = versions.get(key)
  if (cached?.signature === signature) {
    const result = await waitForPromiseWithSignal(cached.result, input.operation?.signal)
    assertStructuredAgentResolutionCurrent(input.operation)
    return result
  }
  // A cancellable or unbounded catalog lookup cannot own another chat's pending check.
  if (input.operation || input.timeoutMs === null) {
    const value = await readAgentCliVersion(input)
    if (value.version && versions.get(key) === cached) {
      versions.set(key, { signature, result: Promise.resolve(value) })
    }
    return value
  }
  const result = readAgentCliVersion(input)
  versions.set(key, { signature, result })
  let success = false
  try {
    const value = await result
    success = value.version !== null
    return value
  } finally {
    if (!success && versions.get(key)?.result === result) {
      versions.delete(key)
    }
  }
}

export async function prewarmOpenCodeChatVersion(input: AgentCliVersionInput): Promise<void> {
  await binaryVersion(input)
}

export const readOpenCodeChatVersion: AgentCliVersionReader = async (input) =>
  (await binaryVersion(input)) ?? readAgentCliVersion(input)
