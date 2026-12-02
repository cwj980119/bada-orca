import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { IntranetSkillRegistrySettings } from './IntranetSkillRegistrySettings'
import type { IntranetSkillRegistrySettings as Configuration } from '../../../../../../shared/intranet/intranet-skill-registry'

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
