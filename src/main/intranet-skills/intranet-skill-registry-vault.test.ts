import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setSecretStore, _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { IntranetSkillRegistryClient } from './intranet-skill-registry-client'
import { IntranetSkillRegistryVault } from './intranet-skill-registry-vault'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-registry-auth-'))
  const key = randomBytes(32)
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (value) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data])
    },
    decryptString: (value) => {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
      decipher.setAuthTag(value.subarray(12, 28))
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
    }
  })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  _resetSecretStoreForTests()
})

const configuration = {
  baseUrl: 'http://127.0.0.1:19191/registry',
  tokenSource: 'stored' as const,
  tokenEnv: 'REGISTRY_LEGACY_TOKEN'
}
const fetcher: typeof fetch = async (_url, init) =>
  Response.json({ authorization: new Headers(init?.headers).get('authorization') })

it('uses an app-saved JSON token without an environment variable or app restart, and removes it immediately', async () => {
  const vault = new IntranetSkillRegistryVault(root)
  const client = new IntranetSkillRegistryClient(configuration, fetcher, {}, vault)
  await expect(client.request('/api/skills')).rejects.toThrow()
  expect(vault.save(configuration, '{"tokens":{"access_token":"first.jwt.token"}}')).toEqual({
    hasToken: true
  })
  await expect(client.request('/api/skills')).resolves.toEqual({
    authorization: 'Bearer first.jwt.token'
  })
  const reopened = new IntranetSkillRegistryVault(root)
  const restarted = new IntranetSkillRegistryClient(configuration, fetcher, {}, reopened)
  await expect(restarted.request('/api/skills')).resolves.toEqual({
    authorization: 'Bearer first.jwt.token'
  })
  reopened.save(configuration, 'Bearer replacement.jwt.token')
  await expect(client.request('/api/skills')).resolves.toEqual({
    authorization: 'Bearer replacement.jwt.token'
  })
  reopened.clear(configuration)
  await expect(client.request('/api/skills')).rejects.toThrow()
})

it('isolates saved tokens by Registry server and base path and preserves the prior token after invalid input', async () => {
  const vault = new IntranetSkillRegistryVault(root)
  vault.save(configuration, '{"token_data":{"access_token":"private.jwt.token"}}')
  for (const baseUrl of ['http://127.0.0.1:19192/registry', 'http://127.0.0.1:19191/other']) {
    const client = new IntranetSkillRegistryClient(
      { ...configuration, baseUrl },
      fetcher,
      { REGISTRY_LEGACY_TOKEN: 'legacy-secret' },
      vault
    )
    await expect(client.request('/api/skills')).rejects.toThrow()
  }
  expect(() => vault.save(configuration, '{"refresh_token":"not-an-access-token"}')).toThrow()
  expect(() => vault.save(configuration, 'token\r\nInjected: header')).toThrow()
  const client = new IntranetSkillRegistryClient(configuration, fetcher, {}, vault)
  await expect(client.request('/api/skills')).resolves.toEqual({
    authorization: 'Bearer private.jwt.token'
  })
  vault.save(configuration, '{"access_token":"root.jwt.token"}')
  await expect(client.request('/api/skills')).resolves.toEqual({
    authorization: 'Bearer root.jwt.token'
  })
})
