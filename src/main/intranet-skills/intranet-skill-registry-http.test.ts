import { expect, it } from 'vitest'
import { IntranetSkillRegistryClient } from './intranet-skill-registry-client'

it('sends a token to the explicitly selected HTTP Registry but rejects changing the server, port or path', async () => {
  const settings = { baseUrl: 'http://10.20.30.40:8080/registry', tokenEnv: 'REGISTRY_TEST_TOKEN' }
  const env = { REGISTRY_TEST_TOKEN: 'registry-test-secret' }
  const fetcher: typeof fetch = async (url, init) =>
    Response.json({
      accepted:
        String(url) === 'http://10.20.30.40:8080/registry/api/skills' &&
        new Headers(init?.headers).get('authorization') === 'Bearer registry-test-secret'
    })
  expect(() => new IntranetSkillRegistryClient(settings, fetcher, env)).toThrow()
  const approved = { ...settings, httpTokenOrigin: 'http://10.20.30.40:8080' }
  const client = new IntranetSkillRegistryClient(approved, fetcher, env)
  await expect(client.request('/api/skills')).resolves.toEqual({ accepted: true })
  await expect(client.request('http://10.20.30.41:8080/registry/api/skills')).rejects.toThrow()
  await expect(client.request('http://10.20.30.40:8081/registry/api/skills')).rejects.toThrow()
  await expect(client.request('../api/skills')).rejects.toThrow()
  expect(
    () =>
      new IntranetSkillRegistryClient(
        { ...approved, baseUrl: 'http://10.20.30.41:8080/registry' },
        fetcher,
        env
      )
  ).toThrow()
})
