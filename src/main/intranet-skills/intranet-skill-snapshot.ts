import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { RegistrySkillSchema } from '../../shared/intranet/intranet-skill-registry'
import { createSkillPackageArchive } from '../skills/package-archive/skill-package-creation'
import {
  registryResourcePaths,
  type IntranetSkillRegistryClient,
  type RegistryContentSchema
} from './intranet-skill-registry-client'
import type { z } from 'zod'

export function registryFileBytes(body: z.infer<typeof RegistryContentSchema>): Buffer {
  if (body.drift_detected) {
    throw new Error('스킬 원본 변경이 감지되었습니다. Registry 등록 상태를 확인해 주세요.')
  }
  let bytes: Buffer
  if (body.encoding === 'base64') {
    if (!body.content_base64 || body.content !== undefined) {
      throw new Error('Registry의 바이너리 응답 형식이 올바르지 않습니다.')
    }
    bytes = Buffer.from(body.content_base64, 'base64')
    if (bytes.toString('base64') !== body.content_base64) {
      throw new Error('Registry의 바이너리 응답이 손상되었습니다.')
    }
  } else {
    if (body.content === undefined || body.content_base64 !== undefined) {
      throw new Error('Registry의 텍스트 응답 형식이 올바르지 않습니다.')
    }
    bytes = Buffer.from(body.content, 'utf8')
  }
  if (
    bytes.length > 4 * 1024 * 1024 ||
    (body.size_bytes !== undefined && body.size_bytes !== bytes.length)
  ) {
    throw new Error('Registry 파일 크기가 일치하지 않거나 4 MiB를 초과합니다.')
  }
  return bytes
}

export async function createRegistrySkillSnapshot(
  client: IntranetSkillRegistryClient,
  path: string,
  root: string,
  signal: AbortSignal
) {
  const card = await client.card(path, signal)
  if (!card.is_enabled || card.content_integrity?.drift_detected) {
    throw new Error('사용할 수 없거나 원본 변경이 감지된 스킬입니다.')
  }
  const body = await client.content(path, undefined, signal)
  const paths = ['SKILL.md', ...registryResourcePaths(card, body)]
  const baseline = card.content_integrity
  const expected = new Map(baseline?.file_hashes.map((file) => [file.path, file.sha256]))
  if (baseline && (expected.size !== paths.length || paths.some((file) => !expected.has(file)))) {
    throw new Error(
      'Registry 파일 목록과 무결성 정보가 일치하지 않습니다. Registry에서 리소스를 새로고침해 주세요.'
    )
  }
  const directory = join(root, 'skill')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const identities: { path: string; sha256: string }[] = []
  let totalBytes = 0
  for (let offset = 0; offset < paths.length; offset += 4) {
    const batch = await Promise.all(
      paths.slice(offset, offset + 4).map(async (file) => ({
        path: file,
        bytes: registryFileBytes(
          file === 'SKILL.md' ? body : await client.content(path, file, signal)
        )
      }))
    )
    signal.throwIfAborted()
    for (const file of batch) {
      totalBytes += file.bytes.length
      if (totalBytes > 32 * 1024 * 1024) {
        throw new Error('스킬의 전체 크기가 32 MiB를 초과합니다.')
      }
      const sha256 = createHash('sha256').update(file.bytes).digest('hex')
      if (expected.has(file.path) && expected.get(file.path) !== sha256) {
        throw new Error(
          'Registry에 등록된 해시와 다운로드한 파일이 다릅니다. 원본을 다시 확인해 주세요.'
        )
      }
      const destination = join(directory, ...file.path.split('/'))
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await writeFile(destination, file.bytes, { flag: 'wx', mode: 0o600 })
      identities.push({ path: file.path, sha256 })
    }
  }
  const after = await client.card(path, signal)
  if (JSON.stringify(card) !== JSON.stringify(after)) {
    throw new Error('스킬 정보를 읽는 동안 Registry 등록 정보가 바뀌었습니다. 다시 준비해 주세요.')
  }
  if (
    !baseline &&
    !registryFileBytes(await client.content(path, undefined, signal)).equals(
      registryFileBytes(body)
    )
  ) {
    throw new Error('준비 중 SKILL.md가 변경되었습니다. 다시 준비해 주세요.')
  }
  signal.throwIfAborted()
  identities.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  const sourceDigest = createHash('sha256').update(JSON.stringify(identities)).digest('hex')
  const registryUrl = new URL(client.configuration.baseUrl).href.replace(/\/+$/, '')
  const packageId = `reg_${createHash('sha256').update(`${registryUrl}\0${card.path}`).digest('hex')}`
  const created = await createSkillPackageArchive({
    sourceDirectory: directory,
    archivePath: join(root, 'package.tar.gz'),
    packageId,
    versionId: `v_${sourceDigest}`,
    createdAt: '1970-01-01T00:00:00.000Z'
  })
  if (created.manifest.name !== card.name) {
    throw new Error('SKILL.md의 이름과 Registry에 등록된 스킬 이름이 다릅니다.')
  }
  signal.throwIfAborted()
  return {
    created,
    skill: RegistrySkillSchema.parse(card),
    source: { registryUrl, path: card.path, sourceDigest, files: identities },
    totalBytes
  }
}
