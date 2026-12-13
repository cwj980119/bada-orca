import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { getSecretStore } from '../../../shared/secure-storage/secret-store'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { normalizeTypedName } from '../../../shared/text/typed-name-normalization'
import {
  agentSshEndpoint,
  agentSshRegistration,
  agentSshName,
  type AgentSshRegistration,
  type AgentSshEndpoint,
  type AgentSshResult
} from '../../../shared/remote-runtime/ssh/agent-ssh'
import { readAgentHostKey, runAgentSsh } from './agent-ssh-session'

let profileDirectory: (() => string) | undefined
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
  return z.array(agentSshRegistration).parse(JSON.parse(decrypted))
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
function named(entries: AgentSshRegistration[], name: string): AgentSshRegistration | undefined {
  return entries.find((entry) => normalizeTypedName(entry.name) === normalizeTypedName(name))
}
function lookup(name: string): AgentSshRegistration {
  const entry = named(read(registryPath()), agentSshName.parse(name))
  if (!entry) {
    throw new Error('Unknown agent SSH server. Check ssh_list.')
  }
  return entry
}
function publicEntries(entries: AgentSshRegistration[]): AgentSshEndpoint[] {
  return entries.map((entry) => agentSshEndpoint.parse(entry))
}
export function listAgentSsh(): AgentSshEndpoint[] {
  return publicEntries(read(registryPath()))
}
export async function executeAgentSsh(
  name: string,
  command: string,
  signal?: AbortSignal
): Promise<AgentSshResult> {
  return runAgentSsh(lookup(name), command, signal)
}

export const agentSshSettings = {
  fingerprint(input: unknown) {
    const parsed = agentSshEndpoint.safeParse(input)
    if (!parsed.success) {
      throw new Error('Check the SSH name, host, username and port (1–65535).')
    }
    const endpoint = parsed.data
    if (named(read(registryPath()), endpoint.name)) {
      throw new Error('SSH name already registered.')
    }
    return readAgentHostKey(endpoint)
  },
  async register(input: unknown) {
    const parsed = agentSshRegistration.safeParse(input)
    if (!parsed.success) {
      throw new Error('Invalid SSH registration')
    }
    const path = registryPath()
    const entry = parsed.data
    await runAgentSsh(entry)
    if (path !== registryPath()) {
      throw new Error('Profile changed')
    }
    const entries = read(path)
    if (named(entries, entry.name)) {
      throw new Error('SSH name already registered.')
    }
    entries.push(entry)
    write(path, entries)
    return publicEntries(entries)
  },
  async test(name: string) {
    await runAgentSsh(lookup(name))
  },
  remove(name: string) {
    const path = registryPath()
    const entries = read(path)
    const entry = named(entries, agentSshName.parse(name))
    const next = entries.filter((row) => row !== entry)
    write(path, next)
    return publicEntries(next)
  }
}
