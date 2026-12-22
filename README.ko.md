# pi-devin-modes

[English](README.md) | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | **한국어**

[Pi](https://pi.dev)를 위한 Devin 스타일 **Ask** 및 **Plan** 모드 확장 패키지입니다. 엄격한 읽기 전용 Q&A, 5단계 구현 계획 워크플로, 대화형 확인 프롬프트, 그리고 긴 대화에서도 KV 프롬프트 캐시를 유지하는 캐시 친화적 아키텍처를 제공합니다.

## 개요

`pi-devin-modes`는 긴 대화 중 KV 프롬프트 캐시를 무효화하지 않으면서 Pi에 두 가지 전용 모드와 네 가지 워크플로 도구를 추가합니다.

- **Ask 모드 (`/devin-ask`)**: 엄격한 읽기 전용 코드베이스 탐색 및 질의응답 모드입니다. 파일을 수정하거나 변경 명령을 실행하지 않고 아키텍처 설명, 호출 체인 추적, 파일 경로·줄 번호 인용 및 접근 방식 제안을 제공합니다.
- **Plan 모드 (`/devin-plan`)**: `.pi/plans/` Markdown 계획 파일과 사용자 승인 절차를 기반으로 하는 구조화된 5단계 조사·설계 워크플로(`Understand → Design → Verification Planning → Present Plan → Call ExitPlanMode`)입니다.

## 주요 기능

### Ask 모드

- **지속 모드 전환**: `/devin-ask`(인자 없음)를 실행하거나 `Ctrl+Alt+A`를 눌러 일반 모드와 Ask 모드를 전환합니다(Plan 모드에서 바로 전환 가능).
- **상시 상태 표시 및 수동 전환**: 현재 모드 배지(`⚡ normal` / `🔍 ask` / `📝 plan`)는 Pi 푸터의 모델 및 사고 수준 옆에 인라인으로 표시됩니다(별도 줄을 차지하지 않으며 커스텀 푸터를 지원하지 않으면 상태 표시줄로 폴백). `/devin-ask <question>`은 지속 Ask 모드로 전환해 `<question>`을 전송하며 `/devin-mode`, `/devin-ask`, `/devin-plan`, `Ctrl+Alt+A`, `Ctrl+Alt+P`, `Ctrl+Alt+M`으로 직접 전환할 때까지 유지됩니다.
- **시작 플래그**: `pi --ask`로 처음부터 Ask 모드로 Pi를 실행합니다(`--plan`과 함께 지정되면 `--ask`가 우선).

### Plan 모드

- **지속 모드 전환**: `/devin-plan`(인자 없음)을 실행하거나 `Ctrl+Alt+P`를 눌러 Plan 모드를 전환합니다(Ask 모드에서 바로 전환 가능).
- **작업과 함께 계획 시작**: `/devin-plan <task>`로 지속 Plan 모드에 진입해 즉시 `<task>`를 전송하여 여러 턴에 걸친 탐색·질의·계획 수정을 진행합니다.
- **승인 전 엄격한 읽기 전용**: 허용 목록의 읽기 전용 `bash` 명령은 자동 허용되며, 모든 변경 도구 및 비읽기 전용 `bash` 명령은 `exit_plan_mode`로 사용자가 승인(또는 수동으로 모드 전환)할 때까지 엄격히 차단됩니다.
- **시작 플래그**: `pi --plan`으로 처음부터 Plan 모드로 Pi를 실행합니다.

### 내장 워크플로 도구

| 도구 | 선언 상태 | 호출 가능 모드 | 용도 |
|---|---|---|---|
| `write_plan` | 지연 활성화 (`defaultActive: false`, 첫 모드 전환 시 활성화) | Plan 모드 전용 | `.pi/plans/YYYY-MM-DD-<slug>.md` 경로에 Markdown 계획 파일을 생성하거나 덮어씁니다(경로 순회 방지 포함). |
| `exit_plan_mode` | 지연 활성화 (`defaultActive: false`, 첫 모드 전환 시 활성화) | Plan 모드 전용 | 승인 후 실행, 승인 후 종료, 수정 피드백 제공, Plan 모드 유지 중 선택하도록 사용자에게 프롬프트를 표시합니다. |
| `ask_user_question` | 지연 활성화 (`defaultActive: false`, `readOnlyHint: true`, 첫 모드 전환 시 활성화) | 활성화 후 모든 모드 | 1~4개의 구조화된 단일/다중 선택 질문(사용자 지정 `"Other"` 입력 지원)을 묻습니다(UI가 없으면 일반 텍스트로 대체). |
| `todo_write` | 지연 활성화 (`defaultActive: false`, `readOnlyHint: true`, 첫 모드 전환 시 활성화) | 활성화 후 모든 모드 | 세션 브랜치 todo 목록을 교체하고 실시간 Pi 위젯(`pending`, `in_progress`, `completed`, `cancelled`)을 갱신합니다. |

> 조건부 프롬프트 렌더링을 통해 현재 세션에서 활성화된 선택 도구(`grep`, `find`, `ls`, `web_search`, `todo_write`, `ask_user_question`, `write_plan`, `exit_plan_mode`)에 맞춰 Ask/Plan 안내 문구를 자동으로 조정합니다.

### 프롬프트 캐시 친화적 아키텍처

대화 도중에 도구 정의를 변경하거나 시스템 프롬프트를 수정하거나 이전 메시지를 삭제하면 접두사 KV 캐시가 무효화됩니다. `pi-devin-modes`는 다음 세 가지 설계로 이를 방지합니다.

1. **기본 비활성화 및 활성화 후 선언 고정**: 일반 시작 시 4개 도구는 `defaultActive: false`로 비활성 상태를 유지하며 기본 푸터도 건드리지 않습니다. 사용자가 수동으로 모드를 전환(`/devin-mode`, `/devin-ask`, `/devin-plan`, `Ctrl+Alt+A/P/M`, `--ask`/`--plan`)하면 한 번만 활성화되고 이후 `normal ↔ ask ↔ plan` 전환 동안 도구 선언이 고정됩니다.
2. **끝부분 추가 전용 컨텍스트 (Append-Only)**: `systemPromptOptions.sections`를 변경하거나 `context` 훅으로 기록을 잘라내지 않고, Ask/Plan 모드의 사용자 턴에서 `before_agent_start`를 통해 묵시적 컨텍스트 메시지(`customType: "devin-mode-context"`, `display: false`)를 대화 끝에 추가합니다.
3. **일회성 종료 알림**: 제한된 Ask/Plan 컨텍스트를 거쳐 일반 모드로 복귀한 첫 번째 사용자 턴에서 `devin-mode-exit` 메시지를 한 번만 추가해 이전 읽기 전용 제약을 해제합니다(`exit_plan_mode`로 즉시 구현을 시작할 때는 실행 프롬프트가 이를 대체하므로 중복 추가하지 않습니다).

### 보안 및 도구 제한 매트릭스

모드 제한은 런타임 `tool_call` 훅과 도구 실행 가드로 엄격히 적용됩니다.

| 도구 / 작업 | Normal 모드 | Ask 모드 | Plan 모드 |
|---|---|---|---|
| `read`, `grep`, `find`, `ls` | 허용 | 허용 | 허용 |
| `edit`, `write`, `powershell` | 허용 | 차단 | 차단 |
| 읽기 전용 `bash` (인용부호 인식 세그먼트 허용 목록) | 허용 | 허용 | 허용 |
| 변경성 / 미허용 `bash` | 허용 | 차단 | 차단 (`exit_plan_mode` 승인 후 해제) |
| `write_plan`, `exit_plan_mode` | 차단 | 차단 | 허용 |
| `ask_user_question`, `todo_write` | 허용 | 허용 | 허용 |
| 기타 MCP / 확장 도구 (`readOnlyHint === true`) | 허용 | 허용 | 허용 |
| 기타 MCP / 확장 도구 (미지정 또는 `readOnlyHint !== true`, 예: `codemode`) | 허용 | 차단 | 차단 |

### 브랜치 인식 세션 영속화

모드 상태(`mode`, 경로 검증된 `.pi/plans/` 메타데이터, `todos`, 종료 알림 플래그)는 `pi.appendEntry("devin-modes", ...)`로 세션 브랜치에 저장되며 `session_start` 및 `session_tree` 시 자동 복원됩니다(기존 `ask-mode` 항목과 하위 호환).

## 설치 방법

[Pi 패키지 사양](https://pi.dev)(`pi-package`)을 따르며 모든 표준 Pi 설치 방식을 지원합니다.

### 1. npm으로 설치 (사용자 설정: `~/.pi/agent/settings.json`)

```bash
pi install npm:pi-devin-modes
```

### 2. Git / GitHub에서 설치

```bash
pi install git:github.com/ddacxhs/pi-devin-modes
# 또는 HTTPS URL 사용:
pi install https://github.com/ddacxhs/pi-devin-modes
# 특정 태그나 커밋 고정:
pi install git:github.com/ddacxhs/pi-devin-modes@v1.1.0
```

### 3. 프로젝트 로컬 설치 (`.pi/settings.json`, project trust 필요)

```bash
pi install -l npm:pi-devin-modes
# 또는
pi install -l git:github.com/ddacxhs/pi-devin-modes
```

### 4. 설치 없이 한 번 실행 (`-e`)

```bash
pi -e npm:pi-devin-modes
# 또는
pi -e git:github.com/ddacxhs/pi-devin-modes
```

### 5. 로컬 클론에서 설치 (개발 / 기여용)

```bash
git clone https://github.com/ddacxhs/pi-devin-modes.git
pi install ./pi-devin-modes
```

### 관리 및 리로드

```bash
pi list                        # 설치된 패키지 목록 확인
pi update --extensions         # 설치된 확장 동기화 및 업데이트
pi config                      # 패키지 리소스 활성화/비활성화 (프로젝트 범위는 --local)
pi remove npm:pi-devin-modes   # 제거 (git: 또는 로컬 경로 설치 시 해당 소스 지정)
```

이미 Pi가 실행 중이라면 세션 내에서 `/reload`를 입력해 변경 사항을 즉시 반영할 수 있습니다.

## 명령어, 단축키 및 CLI 플래그

| 구분 | 이름 | 동작 |
|---|---|---|
| 명령어 | `/devin-mode` | 대화형 메뉴에서 `normal` / `ask` / `plan` 전환. |
| 명령어 | `/devin-mode <normal\|ask\|plan>` | 지정 모드로 직접 전환 (별칭: `code`, `default` → `normal`). |
| 명령어 | `/devin-ask` | 지속 Ask 모드 전환 (Plan 모드에서 바로 전환 가능). |
| 명령어 | `/devin-ask <question>` | 지속 Ask 모드에 진입해 `<question>`을 즉시 전송. |
| 명령어 | `/devin-plan` | 지속 Plan 모드 전환 (Ask 모드에서 바로 전환 가능). |
| 명령어 | `/devin-plan <task>` | 지속 Plan 모드에 진입해 `<task>`를 즉시 전송. |
| 명령어 | `/devin-todos` | 현재 세션 todo 요약 알림 표시. |
| 명령어 | `/devin-todos clear` | 모든 todo 삭제 및 위젯 제거. |
| 단축키 | `Ctrl+Alt+A` | 지속 Ask 모드 전환. |
| 단축키 | `Ctrl+Alt+P` | 지속 Plan 모드 전환. |
| 단축키 | `Ctrl+Alt+M` | 모드 순환 전환 (`normal → ask → plan → normal`). |
| CLI 플래그 | `--ask` | Ask 모드로 Pi 시작 (`--plan`보다 우선). |
| CLI 플래그 | `--plan` | Plan 모드로 Pi 시작. |

> 모든 모드 전환과 작업 실행 명령은 스트리밍 중 상태 손상을 막기 위해 `ctx.isIdle()`로 보호됩니다.

## Plan 워크플로

1. **이해 (Understand)**: `read`(및 활성화된 `grep`/`find`/`ls` 또는 `rg`/`fd`/`git log` 같은 읽기 전용 `bash`)로 탐색하고, `todo_write`로 미해결 질문을 기록하며, `ask_user_question`으로 요구사항의 모호한 부분을 초기에 명확히 합니다.
2. **설계 및 검증 계획 (Design & Verification Planning)**: 대안과 트레이드오프, 엣지 케이스를 검토하고 구체적인 구현 단계와 검증 명령을 정의합니다.
3. **저장 및 제시 (Save & Present)**: `write_plan`으로 `.pi/plans/YYYY-MM-DD-<slug>.md`에 전체 Markdown 계획을 저장합니다(호출할 때마다 전체 덮어쓰기, 상단에 `# <title>` 제목 및 한 줄 요약 포함).
4. **승인 (`exit_plan_mode`)**: `ctx.ui.select`를 통해 네 가지 선택지를 제공합니다.
   - **Approve and execute plan**: 즉시 Plan 모드를 종료하고 `agent_settled` 시 구현 턴을 자동으로 시작합니다(중단 시 건너뜀).
   - **Approve and exit Plan mode (execute later)**: Plan 모드를 종료하고 다음 사용자 입력을 기다립니다(다음 사용자 턴에 `devin-mode-exit` 추가).
   - **Refine plan (provide feedback)**: `ctx.ui.editor`(또는 `input`)로 수정 피드백을 받아 Plan 모드를 유지한 채 에이전트에 전달합니다.
   - **Stay in Plan mode**: Plan 모드를 계속 유지합니다.

## 프로젝트 구조

```text
pi-devin-modes/
├── index.ts              # 루트 확장 진입점 (Pi에서 `pi-devin-modes`로 표시)
├── package.json          # Pi 패키지 매니페스트 (`pi.extensions`, 외부 런타임 의존성 없음)
├── src/
│   ├── footer.ts         # 모델·사고 수준 옆에 모드 배지를 표시하는 커스텀 인라인 푸터
│   ├── index.ts          # 모드 상태 머신, 명령어, 단축키, 플래그, 라이프사이클 훅
│   ├── tools.ts          # 도구 등록 (write_plan, exit_plan_mode, ask_user_question, todo_write)
│   └── utils.ts          # 순수 프롬프트 생성기, 계획 경로 검증, shell 세그먼트 및 명령 검증기
├── test/
│   ├── extension.test.ts # 모의 ExtensionAPI & ExtensionContext 기반 통합 테스트
│   ├── footer.test.ts    # ANSI 너비, 잘라내기, 인라인 푸터 렌더링 단위 테스트
│   └── utils.test.ts     # 프롬프트, 도구 검사, 계획 경로, shell 검증기 단위 테스트
├── README.md
├── README.zh-CN.md
├── README.ja.md
├── README.ko.md
├── CHANGELOG.md
└── LICENSE
```

## 개발 및 테스트

`pi-devin-modes`는 서드파티 런타임 의존성이 없으므로(Node.js 내장 모듈과 Pi 타입용 `import type`만 사용) `npm install` 없이 Node.js에서 바로 테스트를 실행할 수 있습니다.

```bash
npm test
```

CLI에서 확장 로드 상태를 직접 검증할 수 있습니다.

```bash
pi --verbose --list-models
pi --ask --list-models
pi --plan --list-models
```

## 라이선스

[MIT](LICENSE)
