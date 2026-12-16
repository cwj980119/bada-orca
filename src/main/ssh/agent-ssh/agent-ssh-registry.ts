import { existsSync, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { getSecretStore } from '../../../shared/secure-storage/secret-store'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { normalizeTypedName } from '../../../shared/text/typed-name-normalization'
import {
  agentSshEndpoint,
  agentSshFingerprintRequest,
  agentSshName,
  agentSshRegistration,
  agentSshStoredEntry,
  agentSshUpdate,
  type AgentSshRegistration,
  type AgentSshResult,
  type AgentSshServerSummary
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import { readAgentHostKey, runAgentSsh, verifyAgentSshExec } from './agent-ssh-session'
import { evictAgentSshSftpPool } from './agent-ssh-sftp-pool'

let profileDirectory: (() => string) | undefined
let pendingWrite = Promise.resolve()
export function bindAgentSshProfile(directory: () => string): void {
  profileDirectory = directory
}
function registryPath(): string {
  if (!profileDirectory) {
    throw new Error('Open Orca desktop to use agent SSH.')
  }
  return join(profileDirectory(), 'agent-ssh.enc')
}
function read(path: string): AgentSshRegistration[] {
  if (!existsSync(path)) {
    return []
  }
  const decrypted = getSecretStore().decryptString(
    Buffer.from(readFileSync(path, 'utf8'), 'base64')
  )
  const entries = z.array(agentSshStoredEntry).parse(JSON.parse(decrypted))
  // Migrate legacy records in memory and persist the new shape on the next write.
  return entries.map((entry): AgentSshRegistration => {
    if ('auth' in entry) {
      return entry
    }
    const { password, ...endpoint } = entry
    return { ...endpoint, auth: { type: 'password', password } }
  })
}
function write(path: string, entries: AgentSshRegistration[]): void {
  const store = getSecretStore()
  if (store.describeSealing?.().kind !== 'os-keychain') {
    throw new Error('SSH requires the OS keychain.')
  }
  if (
    !writeSecureFile(path, store.encryptString(JSON.stringify(entries)).toString('base64'), {
      durable: true,
      ownerOnly: true
    })
  ) {
    throw new Error('Could not store SSH accounts securely.')
  }
}
function mutate(
  path: string,
  change: (entries: AgentSshRegistration[]) => void
): Promise<AgentSshServerSummary[]> {
  const result = pendingWrite.then(() => {
    if (path !== registryPath()) {
      throw new Error('Profile changed')
    }
    const entries = read(path)
    change(entries)
    write(path, entries)
    return publicEntries(entries)
  })
  pendingWrite = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
function named(entries: AgentSshRegistration[], name: string): AgentSshRegistration | undefined {
  return entries.find((entry) => normalizeTypedName(entry.name) === normalizeTypedName(name))
}
function requireEntry(entries: AgentSshRegistration[], name: string): AgentSshRegistration {
  const entry = named(entries, name)
  if (!entry) {
    throw new Error('Unknown agent SSH server. Check ssh_list.')
  }
  return entry
}
function checkName(entries: AgentSshRegistration[], name: string, excludeName?: string): void {
  const collision = named(entries, name)
  if (
    collision &&
    (!excludeName || normalizeTypedName(collision.name) !== normalizeTypedName(excludeName))
  ) {
    throw new Error('SSH name already registered.')
  }
}

// Main process only. Renderer-facing handlers must return summaries instead.
export function lookupAgentSsh(name: string): AgentSshRegistration {
  return requireEntry(read(registryPath()), agentSshName.parse(name))
}
function publicEntries(entries: AgentSshRegistration[]): AgentSshServerSummary[] {
  return entries.map((entry) => ({
    ...agentSshEndpoint.parse(entry),
    authType: entry.auth.type,
    fingerprint: entry.fingerprint,
    allowAgentExec: entry.allowAgentExec !== false,
    ...(entry.startupCommand ? { startupCommand: entry.startupCommand } : {}),
    ...(entry.auth.type === 'privateKey'
      ? { keyPath: entry.auth.keyPath, hasPassphrase: !!entry.auth.passphrase }
      : {})
  }))
}
export function listAgentSsh(): AgentSshServerSummary[] {
  return publicEntries(read(registryPath()))
}
export function listAgentSshForMcp(): AgentSshServerSummary[] {
  return publicEntries(read(registryPath()).filter((entry) => entry.allowAgentExec !== false))
}
export async function listDefaultAgentSshKeys(): Promise<string[]> {
  const directory = join(homedir(), '.ssh')
  const names = ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_dsa', 'id_xmss']
  const keys = await Promise.all(
    names.map(async (name) => {
      try {
        return (await stat(join(directory, name))).isFile() ? `~/.ssh/${name}` : null
      } catch {
        return null
      }
    })
  )
  return keys.filter((key): key is string => key !== null)
}
export async function executeAgentSsh(
  name: string,
  command: string,
  signal?: AbortSignal
): Promise<AgentSshResult> {
  const entry = lookupAgentSsh(name)
  if (entry.allowAgentExec === false) {
    throw new Error('Agent command execution is disabled for this SSH server.')
  }
  return runAgentSsh(entry, command, signal)
}

async function verifyRegistration(entry: AgentSshRegistration): Promise<void> {
  await (entry.allowAgentExec === false ? runAgentSsh(entry) : verifyAgentSshExec(entry))
}

export const agentSshSettings = {
  async fingerprint(input: unknown) {
    const parsed = agentSshFingerprintRequest.safeParse(input)
    if (!parsed.success) {
      throw new Error('Check the SSH name, host, username and port (1–65535).')
    }
    const { excludeName, ...endpoint } = parsed.data
    checkName(read(registryPath()), endpoint.name, excludeName)
    return readAgentHostKey(endpoint)
  },
  async register(input: unknown) {
    const parsed = agentSshRegistration.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues.find((item) => item.path.at(1) === 'keyPath')
      throw new Error(issue?.message ?? 'Invalid SSH registration')
    }
    const path = registryPath()
    const entry = parsed.data
    if (!entry.startupCommand) {
      delete entry.startupCommand
    }
    await verifyRegistration(entry)
    return mutate(path, (entries) => {
      checkName(entries, entry.name)
      entries.push(entry)
    })
  },
  async update(input: unknown) {
    const parsed = agentSshUpdate.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues.find((item) => item.path.at(1) === 'keyPath')
      throw new Error(issue?.message ?? 'Invalid SSH update')
    }
    const path = registryPath()
    const entries = read(path)
    const {
      previousName,
      keepSavedPassphrase,
      auth: requestedAuth,
      startupCommand,
      ...endpoint
    } = parsed.data
    const existing = requireEntry(entries, previousName)
    const endpointChanged = endpoint.host !== existing.host || endpoint.port !== existing.port
    if (endpointChanged && !requestedAuth && existing.auth.type === 'password') {
      throw new Error('Re-enter the password when changing host or port.')
    }
    let auth = requestedAuth ?? existing.auth
    if (
      auth.type === 'privateKey' &&
      keepSavedPassphrase &&
      existing.auth.type === 'privateKey' &&
      existing.auth.passphrase &&
      !auth.passphrase
    ) {
      auth = { ...auth, passphrase: existing.auth.passphrase }
    }
    const command = startupCommand ?? existing.startupCommand
    const entry: AgentSshRegistration = {
      ...endpoint,
      auth,
      allowAgentExec: parsed.data.allowAgentExec ?? existing.allowAgentExec,
      ...(command ? { startupCommand: command } : {})
    }
    checkName(entries, entry.name, previousName)
    await verifyRegistration(entry)
    return mutate(path, (current) => {
      const original = requireEntry(current, previousName)
      if (!isDeepStrictEqual(original, existing)) {
        throw new Error('SSH registration changed. Reload it and try again.')
      }
      checkName(current, entry.name, previousName)
      current[current.indexOf(original)] = entry
      evictAgentSshSftpPool(previousName)
      evictAgentSshSftpPool(entry.name)
    })
  },
  async test(name: string) {
    await verifyRegistration(lookupAgentSsh(name))
  },
  remove(name: string) {
    const parsedName = agentSshName.parse(name)
    return mutate(registryPath(), (entries) => {
      const entry = named(entries, parsedName)
      if (entry) {
        entries.splice(entries.indexOf(entry), 1)
        evictAgentSshSftpPool(parsedName)
      }
    })
  }
}
