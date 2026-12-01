import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { IntranetSkillRegistryClient } from './intranet-skill-registry-client'
import { IntranetSkillRegistryService } from './intranet-skill-registry-service'
import { SkillUploadSessionService } from '../skills/runtime-upload/skill-upload-session-service'
import { executeSkillInstallRequest } from '../skills/install/skill-install-request'
import { previewSharedSkillInstall } from '../skills/install/skill-install-preview'

const markdown =
  '---\nname: test-skill\ndescription: Registry integration\n---\n\nReview carefully.\n'
const configuration = { baseUrl: 'http://127.0.0.1:19191', tokenEnv: 'REGISTRY_TEST_TOKEN' }
const destination = { scope: 'global' } as const
const id = '5dbe1231-bf79-4a43-8fc7-024f369b6d31'
const resources = {
  scripts: [],
  agents: [],
  references: [{ path: 'references/checklist.md', type: 'reference', size_bytes: 25 }],
  assets: [{ path: 'assets/logo.bin', type: 'asset', size_bytes: 4 }]
}
const baseline = [
  { path: 'SKILL.md', sha256: '1a563c05ec8be9dea2423429a2ac1b7b941c58553c006b76779c39766565a676' },
  {
    path: 'assets/logo.bin',
    sha256: '3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56'
  },
  {
    path: 'references/checklist.md',
    sha256: 'b99c97b3478898ac76e099b968b5fbd7d04f3afa888a8bde8d21b38c90b59a21'
  }
]
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'orca-registry-test-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  await mkdir(home)
  const stateDirectory = join(root, 'state')
  const uploads = new SkillUploadSessionService(join(root, 'uploads'))
  cleanups.push(() => uploads.dispose())
  const card = {
    path: '/skills/test-skill',
    name: 'test-skill',
    description: 'Registry integration',
    skill_md_url: 'https://git.company.internal/skills/test-skill/SKILL.md',
    is_enabled: true,
    resource_manifest: structuredClone(resources),
    content_integrity: {
      composite_hash: '0'.repeat(64),
      file_hashes: structuredClone(baseline),
      drift_detected: false
    }
  }
  let revoked = false
  let corrupted = false
  const fetcher: typeof fetch = async (input, init) => {
    if (new Headers(init?.headers).get('authorization') !== 'Bearer test-registry-secret') {
      return Response.json({ detail: 'unauthorized' }, { status: 401 })
    }
    const url = new URL(String(input))
    if (revoked) {
      return Response.json({ detail: 'denied' }, { status: 403 })
    }
    if (url.pathname.endsWith('/content')) {
      const resource = url.searchParams.get('resource')
      if (resource === 'assets/logo.bin') {
        return Response.json({
          encoding: 'base64',
          content_base64: corrupted ? 'AAAAAA==' : 'AAEC/w==',
          size_bytes: 4
        })
      }
      if (resource === 'references/checklist.md') {
        return Response.json({ content: '# Checklist\nCheck errors.\n', size_bytes: 26 })
      }
      return Response.json({ content: markdown, resource_manifest: card.resource_manifest })
    }
    return Response.json(card)
  }
  const dependencies = {
    stateDirectory,
    authority: {
      environmentId: 'registry-test',
      homeDirectory: home,
      resolveWorktree: async () => null,
      resolveFolderWorkspace: async () => null
    },
    detectProviders: async () => ['codex']
  }
  const service = new IntranetSkillRegistryService(
    join(root, 'registry'),
    {
      beginSkillUpload: (request) => uploads.begin(request),
      appendSkillUploadChunk: (request) => uploads.append(request),
      commitSkillUpload: (uploadId) => uploads.commit(uploadId),
      cancelSkillUpload: (uploadId) => uploads.cancel(uploadId),
      previewSharedSkillInstallRequest: (request) =>
        previewSharedSkillInstall(request, dependencies),
      installSharedSkillRequest: (request, signal) =>
        executeSkillInstallRequest(request, {
          ...dependencies,
          allowedDownloadOrigins: [],
          requireHttps: true,
          signal,
          resolveStagedUpload: (uploadId, identity) => uploads.take(uploadId, identity)
        })
    },
    (settings) =>
      new IntranetSkillRegistryClient(settings, fetcher, {
        REGISTRY_TEST_TOKEN: 'test-registry-secret'
      })
  )
  cleanups.push(() => service.dispose())
  return {
    root,
    home,
    service,
    card,
    revoke: () => {
      revoked = true
    },
    corrupt: () => {
      corrupted = true
    }
  }
}

it('installs Registry text and binary resources through the real staged installer and keeps later local edits', async () => {
  const { home, service } = await fixture()
  await service.prepare(configuration, 'test-skill', id, destination)
  const installed = await service.install(configuration, id, destination, 'replace-unmodified')
  expect(installed.status).toBe('installed')
  expect(
    await readFile(join(home, '.agents', 'skills', 'test-skill', 'assets', 'logo.bin'))
  ).toEqual(Buffer.from([0, 1, 2, 255]))
  expect(
    await readFile(
      join(home, '.agents', 'skills', 'test-skill', 'references', 'checklist.md'),
      'utf8'
    )
  ).toBe('# Checklist\nCheck errors.\n')
  await writeFile(join(home, '.agents', 'skills', 'test-skill', 'SKILL.md'), 'local edits\n')
  const conflict = await service.install(configuration, id, destination, 'replace-unmodified')
  expect(conflict.status).toBe('conflict')
  expect(await readFile(join(home, '.agents', 'skills', 'test-skill', 'SKILL.md'), 'utf8')).toBe(
    'local edits\n'
  )
})

it('refuses content that differs from the registered SHA-256 before touching the installation', async () => {
  const { service, home, corrupt } = await fixture()
  corrupt()
  await expect(service.prepare(configuration, 'test-skill', id, destination)).rejects.toThrow(
    '해시'
  )
  await expect(
    readFile(join(home, '.agents', 'skills', 'test-skill', 'SKILL.md'))
  ).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses a companion path escaping the skill root', async () => {
  const { service, card, home } = await fixture()
  card.resource_manifest.references[0].path = '../outside.md'
  await expect(service.prepare(configuration, 'test-skill', id, destination)).rejects.toThrow(
    'path-invalid'
  )
  await expect(
    readFile(join(home, '.agents', 'skills', 'test-skill', 'SKILL.md'))
  ).rejects.toMatchObject({ code: 'ENOENT' })
})

it('checks Registry authorization again when installing an already prepared snapshot', async () => {
  const { service, home, revoke } = await fixture()
  await service.prepare(configuration, 'test-skill', id, destination)
  revoke()
  await expect(service.install(configuration, id, destination)).rejects.toThrow('권한')
  await expect(
    readFile(join(home, '.agents', 'skills', 'test-skill', 'SKILL.md'))
  ).rejects.toMatchObject({ code: 'ENOENT' })
})
