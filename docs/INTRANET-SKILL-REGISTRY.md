# 사내 Registry 연동

기존 Orca Cloud 공유 코드를 유지하고 별도 사내 서비스에서 Registry API를 호출한다.
설치에는 기존 스킬 패키지 생성기, 런타임 staging, 미리보기, 충돌 처리와 설치 기록을 재사용한다.
첫 화면은 **설정 → 사내 연결 → 사내 Registry**에 있다. 기존 설정 키 `skillRegistry`는 호환성을 위해 유지한다.

## MCP·Agent·Skill 통합 목록

주소·JWT를 한 번 저장하고 **연결하고 목록 보기**를 누른 뒤 MCP·에이전트·스킬 탭을 고른다.
MCP·에이전트 탭은 목록·검색·상세·이전/다음 페이지와 이름·접속 주소·설명 중심의 등록 폼을 제공한다.
공유 범위는 기본 **나만**이며 그룹을 선택하면 그룹 이름을 입력한다. 경로는 생략하면 자동 생성한다.
스킬 탭은 기존 본문·파일 조회, Git URL 등록과 설치 흐름을 유지한다.

MCP 등록은 `/api/servers/register`의 form 계약, Agent 등록은 `/api/agents/register`의 JSON 계약을 사용한다.
기존 MCP 등록을 덮어쓰지 않도록 `overwrite=false`를 보낸다. 등록 성공과 서버 활성화는 별개이며,
활성화·등록 권한과 검증 정책은 Registry 서버가 결정한다.

MCP 목록에서 **MCP 연결 추가**를 누르면 접속 주소를 확인한 후 기존 Orca MCP 설정에 추가한다.
같은 프로토콜·호스트·포트의 Registry 게이트웨이 연결은 저장된 Registry 인증을 중계한다.
다른 서버에 Registry JWT를 보내지 않는다. 별도 인증이 필요한 외부 MCP는 비활성 상태로 추가하고
MCP 설정에서 인증을 구성한 뒤 활성화한다. 이미 추가한 연결의 사용자 수정은 덮어쓰지 않는다.

Agent 탭의 대상은 원격 A2A 서비스이다. Agent Card의 제공 기능과 파일 기반 `SKILL.md`는 서로 다르다.
등록된 원격 Agent를 Orca의 로컬 Claude·Codex 에이전트로 실행하거나 A2A 메시지를 보내는 기능은 포함하지 않는다.

## 에이전트 채팅 연동 기술 검토

**AI Registry Tools(`airegistry-tools`)는 MCP Gateway Registry의 기본 MCP 서버**이며 일반 배포에서 자동 등록된다.
배포 옵션 `DISABLE_AI_REGISTRY_TOOLS_SERVER`로 비활성화할 수 있다. 현재 공개 소스는 목록·검색·스킬 본문 조회를 제공하며,
새 MCP·Agent·Skill 등록용 도구는 제공하지 않는다. 조회 도구를 Orca에서 다시 구현하는 대신 이 서버를 재사용한다.

1. Registry 화면의 AI Registry Tools 카드 설정에서 실제 **MCP 접속 주소**를 복사한다. REST `/api/servers` 주소가 아니다.
2. Orca Registry 설정의 **AI Registry Tools MCP 주소**에 입력하고 연결을 저장한다. 주소를 추측하여 `/mcp`를 붙이지 않는다.
3. 현재 구현은 같은 Registry 게이트웨이의 프로토콜·호스트·포트에 한해 저장된 인증을 사용한다.
4. 새 Claude·Codex·OpenCode 채팅에서 공식 MCP의 `list_services`, `list_agents`, `list_skills`, `search_registry` 등 실제 서버가 제공하는 도구를 사용한다.
5. 새 등록 요청은 Orca의 `company_registry_register` 도구가 처리한다. 기본 공유 범위는 private이고 토큰 입력 인자는 없다.

예: “사내에서 문서 검색에 쓸 MCP를 찾아줘”, “등록된 에이전트 목록을 보여줘”,
“이 접속 주소의 MCP를 나만 볼 수 있게 Registry에 등록해줘.” 모델과 클라이언트가 MCP 도구 호출을 지원해야 한다.
기존 채팅의 MCP 설정을 자동으로 다시 읽는다고 가정하지 않으며, 원격 호스트는 해당 호스트의 Orca 연결과 인증 설정이 필요하다.

`orca registry-tools-mcp`는 기존 MCP 중계기를 재사용해 공식 서버의 도구 목록과 응답을 전달한다.
JWT는 앱 저장소 → 소유자 전용 로컬 RPC → MCP 중계 프로세스에서만 쓰며 도구 결과나 에이전트 설정 파일에 넣지 않는다.
`orca registry-mcp`는 등록용 보조 도구만 제공한다. UI와 채팅의 등록은 같은 RPC·검증·HTTP 클라이언트를 사용한다.
목록·등록 RPC는 이 PC의 desktop/local-cli 호출만 받고, 토큰 저장·삭제는 기존 desktop 제한을 유지한다.

공식 MCP가 보는 목록 범위는 사내 서버의 인증·M2M·사용자 권한 설정에 따른다. API 목록 조회 성공만으로 MCP 호출 권한까지 확인된 것은 아니다.
실제 사내 AI Registry Tools의 `tools/list`와 등록 권한은 이 환경에서 접근할 수 없으므로 사내 PC에서 최종 확인해야 한다.

근거: [기본 MCP 문서](https://github.com/agentic-community/mcp-gateway-registry/blob/main/docs/ai-registry-tools.md),
[서버 도구 구현](https://github.com/agentic-community/mcp-gateway-registry/blob/main/servers/mcpgw/server.py),
[배포 설정](https://github.com/agentic-community/mcp-gateway-registry/blob/main/docs/unified-parameter-reference.md).

## 우선순위와 진행 단계

| 우선순위 | 중요도 | 작업 단계                                     | 완료 기준                                                            | 현재 상태              |
| -------- | ------ | --------------------------------------------- | -------------------------------------------------------------------- | ---------------------- |
| P0       | 필수   | 서버·JWT 입력 → 암호화 저장 → 연결 확인       | 일반 설정에 토큰을 노출하지 않고 Registry 목록을 조회                | 구현                   |
| P0       | 필수   | 사내 호스트 정책 → 인증 → 응답 검증           | 토큰은 허용한 Registry 주소에서만 사용하고 리디렉션·과대 응답을 거절 | 구현                   |
| P1       | 필수   | 목록·검색 → 상세 → 보조 파일 목록             | 실제 API 응답으로 스킬을 선택하고 내용을 확인                        | 구현                   |
| P1       | 필수   | 파일 수집 → 해시 검증 → 기존 패키지 생성      | 바이너리를 보존하고 경로 탈출·무결성 불일치를 거절                   | 구현                   |
| P1       | 필수   | 기존 staging → 설치 미리보기 → 확인 → 설치    | 기존 로컬 변경을 보존하고 명시적 교체·취소를 지원                    | 구현                   |
| P2       | 높음   | Git URL 입력 → 공유 범위 선택 → Registry 등록 | 개인·그룹·로그인 사용자 전체 범위로 URL 등록                         | 구현                   |
| P2       | 높음   | Registry·경로·콘텐츠 해시 기록                | 실제 설치 receipt와 별도로 원본을 추적                               | 구현                   |
| P2       | 높음   | 실제 사내 주소·인증 설정 → 권한별 연결 확인   | 회사 배포 버전과 사내망에서 조회·등록·설치 확인                      | 주소·인증 설정 후 수행 |
| P3       | 후속   | 로컬 파일 Git 게시 → 커밋 URL 생성 → 등록     | 로컬 스킬의 게시 자동화                                              | 후속                   |
| P3       | 후속   | 출처 기반 업데이트 조회 → 변경 검토 → 적용    | 설치한 스킬의 업데이트·버전 선택                                     | 후속                   |
| P3       | 후속   | 대상 호스트·작업공간 선택 → 전송 → 원격 검증  | SSH·WSL·모바일에서 동일한 흐름 제공                                  | 후속                   |

## 설정

1. Registry에서 유효한 사용자 또는 서비스 계정 토큰을 준비한다.
2. 사내 연결의 Registry 설정에서 기본 주소를 입력한다. HTTP 주소는 **이 Registry 서버의 HTTP 인증 허용**을 선택한다.
3. **앱에서 JWT 직접 입력**을 선택하고 JWT 또는 **Get JWT Token → Copy JSON** 내용을 붙여넣어 **토큰 저장**을 누른다.
4. **Registry 연결 저장**을 누른 뒤 **연결하고 목록 보기**를 누른다. 토큰 교체와 삭제는 앱 재시작 없이 다음 요청부터 적용된다.

설정에 저장되는 형태는 다음과 같다. 토큰 값은 일반 설정에 저장하지 않는다.

```json
{
  "skillRegistry": {
    "baseUrl": "https://registry.company.internal",
    "tokenSource": "stored",
    "tokenEnv": ""
  }
}
```

`baseUrl`은 Registry 기본 주소이며 `/mcp`나 `/api/skills` 주소가 아니다.
역방향 프록시가 `/registry` 아래에 서비스한다면 해당 경로까지 포함한다.
설정한 Registry 호스트는 기존 사내 호스트 정책에 포함된다.
기본적으로 토큰 인증에는 HTTPS를 사용한다. 로컬 개발용 localhost는 HTTP도 지원한다.
HTTP 전용 사내 Registry라면 **이 Registry 서버의 HTTP 인증 허용**을 선택한 뒤 저장한다.
허용한 origin(프로토콜·호스트·포트)은 `httpTokenOrigin`에 기록하며, 서버 주소를 바꾸면 선택이 해제된다.
이 예외는 해당 Registry 클라이언트에만 적용하며 다른 MCP 인증 제한은 바꾸지 않는다.
토큰과 스킬 내용이 암호화되지 않으므로 HTTP가 필요한 사내 환경에서만 사용한다.
토큰은 기존 `SealedJsonFile`로 암호화하여 이 PC의 `~/.orca/intranet-skill-registry/`에 Registry 기본 주소별로 따로 저장한다.
저장한 토큰 값은 화면이나 상태 RPC로 다시 반환하지 않는다. **저장된 토큰 삭제**로 제거할 수 있다.
기존 설정의 환경변수 방식은 유지한다. **환경변수 사용**을 선택한 경우에만 환경변수를 준비하고 Orca를 다시 시작한다.
인증 없는 테스트 서버에는 **인증 없음**을 선택한다.
BADA 세션과 Registry 인증의 자동 교환은 이 구현에 포함하지 않는다.

## 조회와 설치

1. 목록 또는 검색 결과에서 스킬을 선택한다.
2. **스킬 내용과 파일**을 펼쳐 지침과 파일 목록을 확인한다.
3. **설치 준비**를 누른다. 앱은 원본과 보조 파일을 가져오고 Registry의 파일 해시가 있으면 대조한다.
4. 파일 수·스크립트·대상 에이전트와 기존 파일 상태를 확인한다.
5. **스킬 설치**를 누른다. 로컬 변경이 있으면 유지하며 명시적으로 교체할 수 있다.

첫 UI의 설치 대상은 이 PC의 감지된 에이전트에 대한 사용자 범위이다.
SSH·다른 PC·모바일 설치 선택 UI를 추가하거나 기존 원격 차단을 해제하지 않는다.
설치 코어의 folder workspace 구분은 유지한다.
스킬 안의 스크립트는 등록이나 설치 과정에서 실행하지 않는다.
준비한 패키지는 10분간 유지되고 닫기·취소 시 해제한다.
설치 직전에도 Registry 접근 권한·활성화 상태·파일 해시를 다시 확인한다.
원격에서 이미 내려받은 파일 자체의 열람을 소급 철회하는 기능은 아니다.

바이너리 자산은 `encoding: base64` 응답을 복원한다. 텍스트 변환으로 원본 바이트가 바뀌면
크기 또는 Registry 해시 검증에서 실패한다. 파일당 4 MiB, 전체 32 MiB, 512파일 제한을 따른다.
Registry 무결성 정보가 없는 이전 버전도 파일 스냅샷을 만들 수 있지만, 이는 Registry 등록 시점의
원본 해시와 대조한 결과를 의미하지 않는다. 반복 가능한 배포에는 커밋에 고정한 URL을 사용한다.

설치 코어의 receipt는 `skill-installs`에 남는다. 출처는
`intranet-skill-registry/sources/<packageId>/<versionId>.json`에 Registry 주소·스킬 경로·파일 해시로 기록한다.
출처 기록은 준비한 콘텐츠를 설명하며 설치 성공 여부는 기존 receipt가 판단한다.
서로 다른 Registry의 같은 스킬 이름은 서로 다른 패키지 ID로 구분한다.

## Git URL 등록

1. 파일을 사내 Git에 게시하고 `SKILL.md` 주소를 준비한다.
2. 사내 연결의 허용 호스트에 사내 Git 호스트를 등록한다.
3. **스킬 URL 등록**을 펼치고 URL·이름·설명을 입력한다.
4. 공유 범위를 고른다. 기본값은 **나만**이다.
5. 저장소가 인증 없이 열리지 않으면 Registry의 저장소 인증 구성을 확인한다.
   앱은 Registry 공용 GitHub 인증 사용 옵션을 제공하며 해당 옵션은 서버 관리자 권한이 필요하다.
6. **URL 등록**을 누른다. 서버의 권한·보안 스캔·등록 정책이 최종 결과를 결정한다.

일반 사용자별 Git 비밀값 전달·저장, 로컬 파일 Git 게시 자동화, 등록 삭제·공유 링크 철회는 이 UI에 포함하지 않는다.
Registry의 `public`은 로그인한 Registry 사용자 전체이며 익명 공개 링크와 다르다.
그룹 이름은 해당 Registry의 실제 IdP 그룹 이름이어야 한다.

## 구성과 API

```text
사내 스킬 화면
  → intranet.skills* RPC (로컬 데스크톱 호출만 허용)
    → IntranetSkillRegistryService
      → IntranetSkillRegistryClient → 사내 Registry
      → createSkillPackageArchive
      → beginSkillUpload / appendSkillUploadChunk / commitSkillUpload
      → installSharedSkillRequest (staged-upload)
```

| 앱 RPC                                                             | Registry API / 기존 기능                                              |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `intranet.skillsAuthStatus / skillsSaveSecret / skillsClearSecret` | 이 PC의 Registry 토큰 상태 조회·암호화 저장·삭제                      |
| `intranet.skillsList`                                              | `GET /api/skills?limit=20&offset=...`, `GET /api/skills/search?q=...` |
| `intranet.skillsGet`                                               | `GET /api/skills/{path}`, `GET /api/skills/{path}/content`            |
| `intranet.skillsPrepare`                                           | 본문·보조 파일 조회, 검증, 패키지 생성, 기존 설치 미리보기            |
| `intranet.skillsInstall`                                           | Registry 재인가 후 기존 staging·설치                                  |
| `intranet.skillsRelease`                                           | 준비 또는 설치 취소·임시 파일 정리                                    |
| `intranet.skillsRegister`                                          | `POST /api/skills`                                                    |

원본 Cloud 클라이언트, 공개 공유 링크 파서, Cloud 다운로드 허용 목록은 변경하지 않는다.
서버 REST 응답은 공개 프로젝트의 현재 계약을 기준으로 한다. 사내 배포 버전의 OpenAPI와 인증 설정으로
호환성을 최종 확인해야 한다. 응답 본문을 오류에 포함하지 않으며 토큰을 외부 원본 URL로 전달하지 않는다.

## 확인 방법

- `src/main/intranet-skills/intranet-skill-registry.test.ts`: Registry 응답에서 실제 기존 installer까지의 설치,
  바이너리 보존, 로컬 수정 보존, 해시 불일치, 경로 탈출, 준비 후 권한 철회 확인.
- `pnpm fixtures:shot settings/intranet/registry/IntranetSkillRegistrySettings --theme both`:
  720px 너비의 미설정·검색 결과·설치 준비 화면. 데이터는 예시이며 실제 연결 성공을 뜻하지 않는다.
- 실제 사내망 검증: 유효 토큰 조회 → 만료 토큰 거절 → 그룹 가시성 → 파일 준비·설치 → Git URL 등록.
  회사 서버가 정해지면 이 순서로 수행한다.

API 근거: [운영 가이드](https://github.com/agentic-community/mcp-gateway-registry/blob/main/docs/agent-skills-operational-guide.md),
[서버 라우트](https://github.com/agentic-community/mcp-gateway-registry/blob/main/registry/api/skill_routes.py).
