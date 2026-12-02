import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { SealedJsonFile } from '../../shared/secure-storage/sealed-json-file'
import {
  registryTokenSource,
  type IntranetSkillRegistrySettings,
  type RegistryAuthStatus
} from '../../shared/intranet/intranet-skill-registry'

const tokenContainer = z.object({ access_token: z.string().optional() })
const tokenDocument = tokenContainer.extend({
  tokens: tokenContainer.optional(),
  token_data: tokenContainer.optional()
})

function readTokenInput(input: string): string {
  let token = input.trim()
  if (token.startsWith('{')) {
    try {
      const document = tokenDocument.parse(JSON.parse(token))
      token =
        document.tokens?.access_token ??
        document.token_data?.access_token ??
        document.access_token ??
        ''
    } catch {
      throw new Error('JWT 또는 Copy JSON으로 복사한 토큰 정보를 입력해 주세요.')
    }
  }
  token = token.replace(/^Bearer\s+/i, '').trim()
  if (!token || token.length > 16_384 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error('유효한 JWT 또는 access_token이 포함된 JSON을 입력해 주세요.')
  }
  return token
}

export class IntranetSkillRegistryVault {
  constructor(private readonly root = join(homedir(), '.orca', 'intranet-skill-registry')) {}

  private file(configuration: IntranetSkillRegistrySettings): SealedJsonFile {
    const baseUrl = new URL(configuration.baseUrl).href.replace(/\/+$/, '')
    const key = createHash('sha256').update(baseUrl).digest('hex')
    return new SealedJsonFile(join(this.root, `${key}.json`))
  }

  read(configuration: IntranetSkillRegistrySettings): string | undefined {
    const saved = z
      .object({ token: z.string().min(1).max(16_384) })
      .safeParse(this.file(configuration).read())
    return saved.success ? saved.data.token : undefined
  }

  status(configuration: IntranetSkillRegistrySettings): RegistryAuthStatus {
    return { hasToken: Boolean(this.read(configuration)) }
  }

  save(configuration: IntranetSkillRegistrySettings, input: string): RegistryAuthStatus {
    if (registryTokenSource(configuration) !== 'stored') {
      throw new Error('앱에 토큰 저장 방식을 선택해 주세요.')
    }
    if (!this.file(configuration).save({ token: readTokenInput(input) })) {
      throw new Error('토큰을 저장하지 못했습니다. 이 PC의 보안 저장소를 확인해 주세요.')
    }
    return this.status(configuration)
  }

  clear(configuration: IntranetSkillRegistrySettings): RegistryAuthStatus {
    this.file(configuration).clear()
    return { hasToken: false }
  }
}
