import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  IntranetSkillRegistrySettings,
  RegistrySkillDetails,
  RegistrySkillPreparation
} from '../../shared/intranet/intranet-skill-registry'
import type {
  SkillInstallDestination,
  SkillInstallRequest
} from '../../shared/skills/installation/skill-install-contract'
import type { RuntimeSkillCommandSurface } from '../runtime/integrations/skill/runtime-skill-command-contract'
import {
  IntranetSkillRegistryClient,
  registryResourcePaths
} from './intranet-skill-registry-client'
import { createRegistrySkillSnapshot } from './intranet-skill-snapshot'

type Snapshot = Awaited<ReturnType<typeof createRegistrySkillSnapshot>>
type Preparation = {
  controller: AbortController
  root: string
  snapshot?: Snapshot
  configuration: string
  destination: SkillInstallDestination
  busy: boolean
  done: Promise<void>
  finish: () => void
  timer?: ReturnType<typeof setTimeout>
}
const TTL = 10 * 60_000

export class IntranetSkillRegistryService {
  private readonly preparations = new Map<string, Preparation>()
  constructor(
    private readonly root: string,
    private readonly runtime: Pick<
      RuntimeSkillCommandSurface,
      | 'beginSkillUpload'
      | 'appendSkillUploadChunk'
      | 'commitSkillUpload'
      | 'cancelSkillUpload'
      | 'installSharedSkillRequest'
      | 'previewSharedSkillInstallRequest'
    >,
    private readonly clientFactory = (settings: IntranetSkillRegistrySettings) =>
      new IntranetSkillRegistryClient(settings)
  ) {}

  client(configuration: IntranetSkillRegistrySettings) {
    return this.clientFactory(configuration)
  }
  async details(
    configuration: IntranetSkillRegistrySettings,
    path: string,
    signal?: AbortSignal
  ): Promise<RegistrySkillDetails> {
    const client = this.client(configuration)
    const card = await client.card(path, signal)
    const body = await client.content(path, undefined, signal)
    if (body.content === undefined) {
      throw new Error('Registry에서 SKILL.md 본문을 읽지 못했습니다.')
    }
    return {
      skill: {
        path: card.path,
        name: card.name,
        description: card.description,
        skill_md_url: card.skill_md_url,
        tags: card.tags,
        is_enabled: card.is_enabled,
        visibility: card.visibility,
        health_status: card.health_status
      },
      content: body.content,
      files: ['SKILL.md', ...registryResourcePaths(card, body)],
      integrityAvailable: Boolean(card.content_integrity)
    }
  }
  async prepare(
    configuration: IntranetSkillRegistrySettings,
    path: string,
    preparationId: string,
    destination: SkillInstallDestination,
    signal?: AbortSignal
  ): Promise<RegistrySkillPreparation> {
    if (this.preparations.size >= 4 || this.preparations.has(preparationId)) {
      throw new Error('진행 중인 스킬 준비를 마치거나 취소한 뒤 다시 시도해 주세요.')
    }
    let finish = () => {}
    const entry: Preparation = {
      controller: new AbortController(),
      root: '',
      configuration: JSON.stringify(configuration),
      destination,
      busy: true,
      done: new Promise<void>((resolve) => {
        finish = resolve
      }),
      finish: () => finish()
    }
    this.preparations.set(preparationId, entry)
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      entry.root = await mkdtemp(join(this.root, 'preparation-'))
      const operationSignal = AbortSignal.any([
        entry.controller.signal,
        AbortSignal.timeout(2 * 60_000),
        ...(signal ? [signal] : [])
      ])
      entry.snapshot = await createRegistrySkillSnapshot(
        this.client(configuration),
        path,
        entry.root,
        operationSignal
      )
      const { created, totalBytes } = entry.snapshot
      const preview = await this.runtime.previewSharedSkillInstallRequest({
        package: this.identity(entry.snapshot),
        name: created.manifest.name,
        destination
      })
      operationSignal.throwIfAborted()
      entry.timer = setTimeout(() => {
        void this.release(preparationId).catch(() => undefined)
      }, TTL)
      entry.timer.unref?.()
      return {
        preparationId,
        name: created.manifest.name,
        description: created.manifest.description,
        fileCount: created.manifest.files.length,
        totalBytes,
        digest: created.manifest.packageDigest,
        scripts: created.manifest.files
          .filter((file) => file.path.startsWith('scripts/'))
          .map((file) => file.path),
        expiresAt: new Date(Date.now() + TTL).toISOString(),
        currentState: preview.currentState,
        providers: preview.providers.map((provider) => provider.provider)
      }
    } catch (error) {
      if (entry.root) {
        await rm(entry.root, { recursive: true, force: true })
      }
      if (this.preparations.get(preparationId) === entry) {
        this.preparations.delete(preparationId)
      }
      throw error
    } finally {
      entry.busy = false
      entry.finish()
    }
  }
  private identity(snapshot: Snapshot) {
    const { created } = snapshot
    return {
      packageId: created.manifest.packageId,
      versionId: created.manifest.versionId,
      packageDigest: created.manifest.packageDigest,
      archiveSha256: created.archiveSha256,
      compressedBytes: created.compressedBytes
    }
  }
  async install(
    configuration: IntranetSkillRegistrySettings,
    preparationId: string,
    destination: SkillInstallDestination,
    conflictResolution?: SkillInstallRequest['conflictResolution']
  ) {
    const entry = this.preparations.get(preparationId)
    if (!entry?.snapshot || entry.busy || entry.controller.signal.aborted) {
      throw new Error('설치 준비가 만료되었거나 이미 사용 중입니다. 다시 준비해 주세요.')
    }
    if (
      entry.configuration !== JSON.stringify(configuration) ||
      JSON.stringify(destination) !== JSON.stringify(entry.destination)
    ) {
      throw new Error('연결 설정이나 설치 위치가 바뀌었습니다. 다시 준비해 주세요.')
    }
    entry.busy = true
    entry.done = new Promise<void>((resolve) => {
      entry.finish = resolve
    })
    let uploadId: string | undefined
    try {
      const current = await this.client(configuration).card(
        entry.snapshot.skill.path,
        entry.controller.signal
      )
      if (!current.is_enabled || current.content_integrity?.drift_detected) {
        throw new Error(
          '스킬이 비활성화되었거나 변경되었습니다. Registry에서 상태를 확인해 주세요.'
        )
      }
      if (
        current.content_integrity &&
        JSON.stringify(
          current.content_integrity.file_hashes
            .map(({ path, sha256 }) => ({ path, sha256 }))
            .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        ) !== JSON.stringify(entry.snapshot.source.files)
      ) {
        throw new Error('설치 준비 이후 Registry 원본이 바뀌었습니다. 다시 준비해 주세요.')
      }
      const identity = this.identity(entry.snapshot)
      const upload = await this.runtime.beginSkillUpload({
        package: identity,
        transferId: randomUUID()
      })
      uploadId = upload.uploadId
      const bytes = await readFile(entry.snapshot.created.archivePath)
      for (let offset = 0; offset < bytes.length; offset += upload.chunkBytes) {
        entry.controller.signal.throwIfAborted()
        await this.runtime.appendSkillUploadChunk({
          uploadId,
          offset,
          bytesBase64: bytes.subarray(offset, offset + upload.chunkBytes).toString('base64')
        })
      }
      entry.controller.signal.throwIfAborted()
      await this.runtime.commitSkillUpload(uploadId)
      // Save provenance before installation so a successful install always has its source record.
      const sourceRoot = join(this.root, 'sources', identity.packageId)
      await mkdir(sourceRoot, { recursive: true, mode: 0o700 })
      await writeFile(
        join(sourceRoot, `${identity.versionId}.json`),
        JSON.stringify(entry.snapshot.source),
        { mode: 0o600 }
      )
      return await this.runtime.installSharedSkillRequest(
        {
          operationId: preparationId,
          package: identity,
          ingress: { kind: 'staged-upload', uploadId },
          destination,
          conflictResolution
        },
        entry.controller.signal
      )
    } finally {
      try {
        if (uploadId) {
          await this.runtime.cancelSkillUpload(uploadId)
        }
      } finally {
        entry.busy = false
        entry.finish()
      }
    }
  }
  async release(preparationId: string): Promise<void> {
    const entry = this.preparations.get(preparationId)
    if (!entry) {
      return
    }
    entry.controller.abort()
    clearTimeout(entry.timer)
    await entry.done
    if (entry.root) {
      await rm(entry.root, { recursive: true, force: true })
    }
    if (this.preparations.get(preparationId) === entry) {
      this.preparations.delete(preparationId)
    }
  }
  async dispose(): Promise<void> {
    await Promise.all([...this.preparations.keys()].map((id) => this.release(id)))
  }
}
