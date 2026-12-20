# Achmage Workbench

Claude Code, Codex, Google Antigravity를 한 화면에서 쓰는 데스크톱 작업실입니다. 여러 세션과 문서(워드·PPT·엑셀·한글·PDF·마크다운·디자인)를 한곳에서 다루고, AI가 고친 내용은 수정안으로 받아 확인한 뒤 반영합니다.

**Windows 설치 파일(.exe)로 설치한 0.5.7에서 업데이트 확인이 실패하면** [최신 Windows x64 설치 파일](https://github.com/laguna821/Achmage-workbench-CLI/releases/latest/download/Achmage.Workbench.Windows.x64.exe)을 받아 실행하세요. 기존 앱을 종료하고 같은 위치에 설치하면 대화와 문서를 이어서 사용할 수 있습니다. GitHub 로그인은 필요하지 않습니다.

**최신 설치 파일과 변경 사항**은 [공개 릴리스](https://github.com/laguna821/Achmage-workbench-CLI/releases/latest)에서 확인할 수 있습니다.

- 요구사항: [docs/PRD-v1.0.md](docs/PRD-v1.0.md) · 시안: [assets/ui](assets/ui) · 설계: [docs/design](docs/design)
- 진행 기록: [docs/STATUS.md](docs/STATUS.md)

## 주요 기능

- **AI 엔진 한 화면** — Claude Code, Codex, Gemini(Antigravity ACP) 세션을 나란히 씁니다. 작업 중 끼어들기, 끝나면 보내기, 권한(묻기·자동·전체 접근), 컨텍스트·사용 한도, 압축을 지원합니다. 새 대화는 묻지 않고 진행하는 「전체 접근」으로 시작하며, 설정 → AI 엔진에서 바꿉니다.
- **연결 한곳** — 위쪽 열쇠 버튼과 설정 → 연결에서 엔진 로그인, 내 MCP 서버, Claude 계정 커넥터, 메신저·기기 상태를 보고 다시 연결합니다. 처음 실행할 때 이 컴퓨터의 도구를 Workbench 대화에서도 쓸지 한 번 묻고, 새로 연결에서 Gmail·Drive 같은 서비스를 엔진마다 공식 방법으로 붙입니다.
- **대화 속 그림**: 스크린숏을 붙여넣거나 파일을 끌어 놓으면 엔진에 그림으로 전달합니다. 엔진이 찍거나 연 그림은 대화 흐름에 미리보기로 보입니다.
- **계획 먼저 · `/` 명령·스킬 · 이 요청 전으로(갈래) · 다른 곳의 대화 가져오기 · 예약 작업 · 격리 사본(git worktree)과 변경 검토**
- **그림 그리기**: Codex의 GPT Image와 Gemini(agy)의 그림 기능을 씁니다. 어느 엔진의 대화에서든 말로 부탁하면 그리고, 설정에서 그릴 엔진을 공통·엔진별로 정합니다. Flow에서 나눈 레이어도 그림 옆으로 가져옵니다.
- **문서와 AI 작업 산출물**: AI가 일하며 만든 중간 파일은 프로젝트의 「AI 작업 산출물」로 따로 모이고, 한 번에 정리할 수 있습니다. 이미 쌓인 문서는 「문서 정리…」가 기록만으로 나눕니다.
- **에이전트 브라우저**: 모든 대화에서 기본으로 켜집니다. Lightpanda로 화면 없이 정보를 수집하고 페이지를 조작합니다. Windows x64 설치본에는 네이티브 엔진이 포함되어 WSL 없이 시작합니다. 로그인 개입·화면 검증·사이트 호환에는 Chromium을 선택하며 기존 프로필을 보존합니다. [구현·검증 범위](docs/agent-browser.md)
- **세션 잇기**: 2~6개 세션이 정한 왕복 수와 시간 안에서 번갈아 답을 주고받습니다.
- **보기 모드**: 홈은 지금·보드·지도·흐름·문서, 작업 화면은 대화·문서·검토·나란히·읽기입니다. 세션을 새 창으로 떼어 낼 수도 있습니다.
- **문서 편집**: 문서 탭에서 편집기에 집중하고 메인 채팅으로 돌아오면 사이드바·입력창을 복원합니다. 문서별 AI는 독립 세션에서 실행하며 메인 세션에 현황·결과를 전달합니다. 공식 이음오피스를 별도 앱으로 자동 설치·등록·연결해 같은 파일을 외부에서 편집하고 돌아올 수 있습니다.
- **프로젝트 탐색**: 프로젝트를 눌러 오버뷰·속성을 바로 열고, 프로젝트·채팅·문서를 구분해 찾습니다. AI 실행 없이 새 문서부터 만들 수 있습니다.
- **Fast Find 검색**: 세션·요청·답변·문서·연결 볼트를 같은 Rust 엔진으로 검색합니다. 본문 미리보기·강조·관련 노트와 정확한 메시지/문단 열기를 제공합니다. [연결 범위와 실제 성능](docs/design/fast-find-search-adoption-2026-11-01.md).
- **노션식 정리 + 옵시디언 볼트**: 볼트를 읽기 전용 거울로 보여 주고, 카드 목록·페이지·저장한 보기·규칙을 씁니다. AI는 볼트에 새 파일을 넣을 수 있고 이미 있는 노트는 고치지 못합니다(볼트 창의 「AI가 볼트에 쓰기」에서 읽기만·새 파일만·모두 가운데 고릅니다).
- **알림**: 알림을 누르면 그 세션이 열립니다(Linux). 트레이에 "확인 필요 N"을 표시합니다. 알림 창은 두 줄짜리 목록이고, 앱이 계속 알려야 하는 문제도 이 창 맨 위에 모입니다.
- **화면 밀도와 스킨**: 설정 → 화면에서 「촘촘하게」(기본)·「여유 있게」와 대화 폭을 고릅니다. 클래식과 HIG 두 스킨이 있고, HIG 팔레트 21종은 팔레트의 색을 화면 전체에 나눠 씁니다.

## 설치

[Releases](https://github.com/laguna821/Achmage-workbench-CLI/releases)에서 운영체제에 맞는 파일을 받습니다.

| 운영체제 | 파일 | 비고 |
|---|---|---|
| Windows | `*-setup.exe` (NSIS), `*.msi` | Node.js 포함. 서명이 없어 SmartScreen 경고가 뜰 수 있습니다. |
| macOS (Apple silicon) | `*.dmg` | Node.js 포함. 임시 서명본으로 Apple 공증을 받지 않았습니다. [처음 열기와 손상 경고 안내](docs/releases/v0.6.5.md#mac에서-처음-열기)를 확인하세요. |
| Linux (대부분의 배포판) | `*.AppImage`, `*.deb` | Node.js 포함. AppImage는 실행 권한을 주고 바로 실행합니다. |
| Arch Linux · CachyOS | `*.pkg.tar.zst` | `sudo pacman -U achmage-workbench-*.pkg.tar.zst`. 시스템 Node.js 24 이상을 씁니다. |

**첫 설정**에서 사용할 엔진을 준비하세요. Claude Code와 Codex는 각 엔진으로 로그인합니다. Gemini는 같은 화면에서 Google 공식 Antigravity CLI를 설치하거나 업데이트하고, 필요할 때 공식 로그인 창을 엽니다. 설정 → AI 엔진에서 계정이 사용할 수 있는 모델을 새로 불러오고 내 기본 모델과 추론 강도를 저장할 수 있습니다.

## 소스에서 빌드

Node.js 24 이상, Rust stable(`wasm32-wasip1` 타깃 포함), Tauri 2의 시스템 라이브러리(Linux는 WebKitGTK 4.1)가 필요합니다.

```bash
npm ci --ignore-scripts
node node_modules/playwright-core/cli.js install chromium --only-shell   # 한 번: 오피스 빌드가 한글 편집 화면을 이 브라우저로 검사
npm run build                      # IeumOffice 소스 받기, 엑셀 엔진 wasm, UI, 편집기, 게이트웨이
(cd apps/desktop && npx tauri build --no-bundle)
bash scripts/install-linux.sh      # Linux: 사용자 폴더에 설치하고 런처 등록
```

개발 중에는 게이트웨이를 소스에서 바로 띄워 브라우저로 볼 수 있습니다.

```bash
npm run build -w @workbench/web
WORKBENCH_WEB_DIR=apps/web/dist node apps/host/src/main.ts   # WORKBENCH_READY 줄의 url/?token= 으로 접속
```

검사:
- `npm run typecheck`, `npx vitest run`
- `scripts/*-check.ts`: 가짜 엔진과 Chromium으로 돌리는 화면 검사
- `scripts/smoke-*.ts`: 실제 엔진 확인. 사용량을 씁니다.

## 구조

| 경로 | 내용 |
|---|---|
| `apps/desktop` | Tauri 2 셸. 게이트웨이를 띄우고 창·트레이·알림을 맡습니다. |
| `apps/host` | Node 게이트웨이. HTTP와 SSE, SQLite, Claude·Codex 어댑터, 문서·수정안을 다룹니다. |
| `apps/web` | React UI |
| `apps/office` | 워드·PPT·엑셀·한글·Markdown·HTML·PDF의 원본 Ieum 화면. [연결된 기능과 남은 통합 범위](docs/office-integration.md). |
| `apps/design` | 디자인 편집기. doory로 빌드합니다. |
| `packages/contracts` | UI와 게이트웨이가 함께 쓰는 타입 |
| `packages/provider-codex` | `codex app-server` JSON-RPC 클라이언트와 생성된 프로토콜 타입 |
| `packages/provider-claude` | Claude Agent SDK 메시지 변환 |

## 라이선스와 출처

- 이 저장소의 코드: [MIT](LICENSE)
- `vendor/doory`: [doory](https://github.com/shaongitbd/doory). Attribution Assurance License이며, 출처(이름, 소개, 주소)를 앱을 열 때마다 작업 영역 아래 한 줄로, 그리고 디자인 편집기와 설정 › 정보 › 오픈소스 라이선스에 표시합니다.
- IeumOffice: [pblsketch/ieumoffice](https://github.com/pblsketch/ieumoffice), Apache-2.0. 빌드할 때 고정 커밋으로 받습니다(`scripts/fetch-ieum.sh`). 옮겨 온 코드의 출처는 `third_party/ieumoffice`에 있습니다.
- `third_party/textfold`: [textfold](https://github.com/chenxiachan/textfold), Apache-2.0
- `third_party/fast-find`: [Obsidian Fast Find 10k](https://github.com/ssp-data/obsidian-fast-find-10k), MIT. 고정 원본·변경 내역과 라이선스를 함께 보존합니다.
