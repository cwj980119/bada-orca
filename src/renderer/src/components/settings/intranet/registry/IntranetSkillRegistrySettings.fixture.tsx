import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { IntranetSkillRegistrySettings } from './IntranetSkillRegistrySettings'
import { RegistryServiceRegistration } from './RegistryServiceRegistration'
import type { IntranetSkillRegistrySettings as Configuration } from '../../../../../../shared/intranet/intranet-skill-registry'
import {
  RegistryCatalogListParams,
  RegistryCatalogGetParams,
  RegistryCatalogRegisterParams,
  RegistryCatalogConnectParams
} from '../../../../../../shared/intranet/intranet-registry-catalog'

const service = {
  kind: 'mcp',
  path: '/company-search',
  name: 'Company Search',
  description: '사내 문서와 업무 자료를 검색하는 MCP 서버입니다.',
  url: 'https://search.company.internal/mcp',
  enabled: true,
  visibility: 'group',
  transport: 'http',
  authentication: 'none',
  version: '1.0.0',
  capabilities: ['search', 'read_document']
}
const agent = {
  ...service,
  kind: 'agent',
  path: '/reviewer',
  name: 'Code Reviewer',
  description: '코드 변경 사항을 검토하는 원격 A2A 에이전트입니다.',
  url: 'https://agents.company.internal/reviewer',
  capabilities: ['코드 검토', '변경 영향 분석']
}

const configuration: Configuration = {
  baseUrl: 'https://registry.company.internal',
  tokenSource: 'stored',
  tokenEnv: ''
}
const skill = {
  path: '/skills/code-review',
  name: 'code-review',
  description: '팀의 코드 검토 기준에 따라 변경 사항을 확인합니다.',
  skill_md_url: 'https://git.company.internal/team/skills/code-review/SKILL.md',
  tags: ['review'],
  is_enabled: true,
  visibility: 'group',
  health_status: 'healthy'
}
const preview = {
  preparationId: '5dbe1231-bf79-4a43-8fc7-024f369b6d31',
  name: 'code-review',
  description: skill.description,
  fileCount: 3,
  totalBytes: 4320,
  digest: 'c4d5e6f7'.repeat(8),
  scripts: ['scripts/review.py'],
  expiresAt: '2026-11-27T13:10:00.000Z',
  currentState: 'missing',
  providers: ['claude', 'codex']
}
function setup() {
  void setRendererUiLanguage('ko')
  const original = window.api.runtime.call
  window.api.runtime.call = async (request) => {
    if (request.method.startsWith('intranet.registry')) {
      let result: unknown
      if (request.method === 'intranet.registryList') {
        const params = RegistryCatalogListParams.parse(request.params)
        result = {
          entries: [params.kind === 'mcp' ? service : agent],
          total: 1,
          offset: 0,
          hasMore: false
        }
      } else if (request.method === 'intranet.registryGet') {
        const params = RegistryCatalogGetParams.parse(request.params)
        result = params.kind === 'mcp' ? service : agent
      } else if (request.method === 'intranet.registryRegister') {
        const params = RegistryCatalogRegisterParams.parse(request.params)
        result = { kind: params.kind, name: params.name, path: '/new-entry' }
      } else {
        RegistryCatalogConnectParams.parse(request.params)
        result = {
          id: 'registry-example',
          alreadyExists: false,
          needsAuthentication: false,
          server: {
            id: 'registry-example',
            name: service.name,
            purpose: 'tools',
            enabled: true,
            transport: 'http',
            url: service.url,
            command: '',
            args: [],
            tokenEnv: '',
            auth: { type: 'none' }
          }
        }
      }
      return { id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } }
    }
    if (!request.method.startsWith('intranet.skills')) {
      return original(request)
    }
    const result =
      request.method === 'intranet.skillsAuthStatus' ||
      request.method === 'intranet.skillsSaveSecret'
        ? { hasToken: true }
        : request.method === 'intranet.skillsClearSecret'
          ? { hasToken: false }
          : request.method === 'intranet.skillsList'
            ? {
                skills: [
                  skill,
                  {
                    ...skill,
                    path: '/skills/team-docs',
                    name: 'team-docs',
                    description: '사내 문서 양식과 작성 기준을 적용합니다.',
                    visibility: 'private'
                  }
                ],
                total: 2,
                offset: 0,
                hasMore: false
              }
            : request.method === 'intranet.skillsGet'
              ? {
                  skill,
                  content:
                    '---\nname: code-review\ndescription: 팀 코드 검토\n---\n\n변경 사항을 읽고 정확성과 유지 보수성을 검토합니다.\n\n검토 기준은 references/checklist.md를 참고하세요.',
                  files: ['SKILL.md', 'references/checklist.md', 'scripts/review.py'],
                  integrityAvailable: true
                }
              : request.method === 'intranet.skillsPrepare'
                ? preview
                : { released: true }
    return { id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } }
  }
}
function Preview({ empty = false, http = false }: { empty?: boolean; http?: boolean }) {
  const [value, setValue] = useState<Configuration | undefined>(
    empty
      ? undefined
      : http
        ? {
            ...configuration,
            baseUrl: 'http://registry.company.internal:8080',
            httpTokenOrigin: 'http://registry.company.internal:8080'
          }
        : configuration
  )
  return (
    <div className="settings-view-shell bg-background p-8">
      <p className="mb-4 text-xs text-muted-foreground">
        화면 예시 · 실제 사내 서버에 연결하지 않았습니다
      </p>
      <IntranetSkillRegistrySettings configuration={value} save={async (next) => setValue(next)} />
    </div>
  )
}
async function element(selector: string): Promise<HTMLElement> {
  const found = document.querySelector<HTMLElement>(selector)
  if (found) {
    return found
  }
  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      const next = document.querySelector<HTMLElement>(selector)
      if (next) {
        clearTimeout(timer)
        observer.disconnect()
        resolve(next)
      }
    })
    const timer = setTimeout(() => {
      observer.disconnect()
      reject(new Error(`Fixture element missing: ${selector}`))
    }, 5000)
    observer.observe(document.body, { subtree: true, childList: true })
  })
}
export const empty = defineFixture({ width: 720, setup, render: () => <Preview empty /> })
export const http = defineFixture({ width: 720, setup, render: () => <Preview http /> })
export const connected = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: async () => {
    document.querySelector<HTMLButtonElement>('[data-registry-browse]')?.click()
    await element('[data-registry-skill]')
  }
})
export const installation = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: async () => {
    document.querySelector<HTMLButtonElement>('[data-registry-browse]')?.click()
    const skillButton = await element('[data-registry-skill]')
    skillButton.click()
    const prepareButton = await element('[data-registry-prepare]')
    prepareButton.click()
    await element('[data-registry-prepared]')
  }
})
export const registration = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: () => {
    document
      .querySelector<HTMLInputElement>('#registry-skill-url')
      ?.closest('details')
      ?.setAttribute('open', '')
  }
})

export const mcpCatalog = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>('[data-registry-tab="mcp"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await element('#registry-mcp-name')
    document.querySelector<HTMLButtonElement>('[data-registry-browse]')?.click()
    await element('[data-registry-service]')
  }
})
export const agentCatalog = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>('[data-registry-tab="agent"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await element('#registry-agent-name')
    document.querySelector<HTMLButtonElement>('[data-registry-browse]')?.click()
    await element('[data-registry-service]')
  }
})
export const mcpRegistration = defineFixture({
  width: 720,
  setup,
  render: () => (
    <div className="settings-view-shell bg-background p-8">
      <RegistryServiceRegistration kind="mcp" disabled={false} onSubmit={() => undefined} />
    </div>
  ),
  interact: async () => {
    const input = await element('#registry-mcp-name')
    input.closest('details')?.setAttribute('open', '')
    document
      .querySelector<HTMLInputElement>('#registry-mcp-path')
      ?.closest('details')
      ?.setAttribute('open', '')
  }
})
export const mcpConnection = defineFixture({
  width: 720,
  setup,
  render: () => <Preview />,
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>('[data-registry-tab="mcp"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await element('#registry-mcp-name')
    document.querySelector<HTMLButtonElement>('[data-registry-browse]')?.click()
    const button = await element('[data-registry-connect]')
    button.click()
    await element('#registry-mcp-connect-url')
  }
})
