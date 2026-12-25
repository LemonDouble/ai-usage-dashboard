<div align="center">

# AI Usage Dashboard

**Claude Code 사용량과 AI CLI 사용 한도 대시보드**

Claude Code·Codex·Antigravity의 로컬 기록으로 비용·토큰을 집계하고, 세 서비스의 5시간·주간 한도를 함께 보여 줍니다. Codex와 Antigravity는 구독으로 쓴 사용량을 "API로 썼다면 얼마였을지" 환산해서 보여 줍니다.

[![Next.js](https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=next.js)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-06b6d4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)

</div>

---

## 스크린샷

![메인 대시보드](docs/images/main.jpg)

---

## 실행

### WSL systemd 서비스 (권장)

`agy` CLI와 각 서비스의 로그인 파일을 그대로 써야 해서 컨테이너가 아니라 WSL에서 직접 실행합니다.

```bash
pnpm install --frozen-lockfile && pnpm build
systemctl --user link "$PWD/ai-usage-dashboard.service"
systemctl --user enable --now ai-usage-dashboard
```

`http://localhost:50000` 에서 확인합니다. 사용자 서비스라서 WSL 터미널을 열면 시작되고 모두 닫으면 함께 종료됩니다. 코드를 바꾼 뒤에는 `pnpm build && systemctl --user restart ai-usage-dashboard`로 반영하고, 로그는 `journalctl --user -u ai-usage-dashboard`로 봅니다.

### 로컬 개발

Node.js 22.13 이상과 pnpm 11.28.3을 사용합니다.

```bash
npm install -g pnpm@11.28.3
pnpm install --frozen-lockfile
pnpm dev
# → http://localhost:3000
```

pnpm 11 설정은 `pnpm-workspace.yaml`에서 관리합니다. 기존 dependency override와 빌드 스크립트 허용 목록을 유지하며, 새 의존성의 빌드 스크립트는 검토 후 명시적으로 허용해야 합니다.

검증 명령:

```bash
pnpm lint
pnpm exec next typegen
pnpm exec tsc --noEmit
pnpm build
```

데이터 경로 변경 시:

```bash
CLAUDE_PATH=/path/to/.claude CODEX_PATH=/path/to/.codex ANTIGRAVITY_PATH=/path/to/antigravity-cli pnpm dev
```

---

## 동작 참고

화면에 안 드러나는 동작들:

- **사용 한도 위젯**은 PC에 로그인된 각 CLI의 인증 정보로 조회한 실측 값입니다. 인증 파일은 읽기만 하고 토큰을 갱신하지 않으므로, 토큰이 만료되면 해당 CLI를 한 번 실행해야 다시 표시됩니다.

  | 서비스 | 조회 방법 | 인증 정보 |
  |---|---|---|
  | Claude | `GET https://api.anthropic.com/api/oauth/usage` | `~/.claude/.credentials.json` |
  | Codex | `GET https://chatgpt.com/backend-api/wham/usage` | `~/.codex/auth.json` |
  | Antigravity | `agy`를 가상 터미널(`script`)로 띄워 `/usage` 화면을 읽음 | `agy` 로그인 상태 |

- 위 API는 공개 문서가 없는 내부 API이고, Antigravity는 공개 API가 없어 화면을 읽습니다. 응답 형식이나 화면 문구가 바뀌면 해당 카드가 "불러올 수 없습니다"로 바뀝니다. Antigravity 방식은 [QuotaBeacon의 Provider 계약](https://github.com/coreline-ai/agent-quota-monitor/blob/main/docs/provider-contracts.md)을 참고했습니다.
- Claude·Codex는 1분, Antigravity는 5분마다 다시 조회합니다. 조회하는 동안에는 이전 값을 바로 응답하고, 1시간 넘게 갱신에 실패하면 값을 버립니다.
- `/api/rate-limits`는 서비스별 `fiveHour`·`weekly`(사용률 %, 초기화 시각)와 마지막 조회 시각 `observedAt`을 배열로 돌려줍니다. 키오스크 위젯도 이 API를 씁니다.
- 사용 한도 카드는 ~50% 기본색, ≥50% 보조색, ≥80% 경고색으로 바뀝니다.
- 아래 탭은 서비스별 사용 기록입니다. 각 서비스가 로컬에 남기는 기록만 집계합니다.

  | 서비스 | 기록 위치 | 집계 단위 | 프로젝트 |
  |---|---|---|---|
  | Claude | `~/.claude/projects/**/*.jsonl` | API 응답 (`messageId`·`requestId`로 중복 제거) | 세션 `cwd` |
  | Codex | `~/.codex/sessions/**/*.jsonl`의 `token_usage_record`, `~/.codex/generated_images/**/*.png` | 응답 (`response_id`로 중복 제거), 이미지 파일 1장 | `turn_context`의 `cwd`, 임시 폴더는 하나로 묶음 |
  | Antigravity | `~/.gemini/antigravity-cli/conversations/*.db`의 `gen_metadata` | 모델 호출 | 기록에 없음 |

- 한 번 집계한 기록은 원본 파일이 지워져도 유지됩니다. 집계하기 전에 지워진 기록은 포함되지 않고, 세션 기록이 없는 Codex 이미지는 "프로젝트 정보 없음"으로 묶입니다.
- Antigravity 대화 DB는 공개되지 않은 protobuf 형식입니다. 필드 번호는 [codetok의 매핑](https://github.com/Miss-you/codetok/pull/64)을 따랐고, 실행 중인 `agy`와 충돌하지 않도록 DB를 임시 폴더에 복사해서 읽습니다.
- 서비스별 파싱 결과는 파일 단위로 `DATA_DIR`(기본 `~/.local/share/ai-usage-dashboard`)에 저장하고, 바뀐 파일만 다시 읽습니다. 원본이 지워진 기록은 이 폴더에만 남으므로 삭제하면 복구할 수 없습니다. Codex 기록은 이미지 원본이 들어 있어 수 GB라서 첫 조회에 수십 초가 걸립니다.
- **프로젝트별 분포**는 비용 기준 상위 8개만 표시하고, 9번째부터는 "기타 (N개)"로 묶입니다.
- 프로젝트명에서 홈 디렉터리 prefix와 `CLAUDE_REPO_PREFIX`(기본 `repo-`)가 자동 제거됩니다.
- **누적 차트**는 기울기가 가장 가파른 지점(최고 지출일)에 기준선이 표시됩니다.
- 환율, 토큰 단위(만/억 ↔ K/M), 서비스별 월 구독료는 상단 오른쪽 설정 버튼에서 바꿉니다.

---

## 계산식

### 비용

```
비용 = (inputTokens × input단가
      + outputTokens × output단가
      + cacheCreationTokens × cacheWrite단가
      + cacheReadTokens × cacheRead단가) ÷ 1,000,000
```

### 요금표

단가표는 서비스별 파일에 있고, 단가가 없는 모델은 폴백 단가로 추정한 뒤 해당 탭에 경고 배너를 띄웁니다.

| 서비스 | 파일 | 기준 | 폴백 |
|---|---|---|---|
| Claude | `src/lib/usage/claude.ts` | [Claude 가격표](https://platform.claude.com/docs/en/about-claude/pricing) | Sonnet |
| Codex | `src/lib/usage/codex.ts` | [OpenAI 가격표](https://developers.openai.com/api/docs/pricing) | gpt-6-sol |
| Antigravity | `src/lib/usage/antigravity.ts` | [Gemini 가격표](https://aistudio.google.com/docs/pricing), Claude 모델은 Claude 가격표 | Gemini 4 Neon |

- Claude 모델 ID는 날짜·`[1m]` 접미사를 떼어낸 뒤 **정확히 일치**하는 키로 조회합니다. 1시간 TTL 캐시 쓰기는 input 단가의 2배, Haiku 5.5는 프롬프트가 100K 토큰을 넘으면 요청 전체에 상위 구간 단가를 적용합니다.
- Codex는 OpenAI의 `input_tokens`가 캐시 입력을 포함하므로 캐시 입력을 빼고 계산하고, 입력이 272K 토큰을 넘으면 장문 단가를 적용합니다. `codex-auto-review`는 가격표에 없어서 gpt-6-sol 단가로 어림합니다.
- Codex 이미지는 `gpt-image-2.5`의 장당 단가표가 없고 기록에 품질도 남지 않아서, 같은 출력 단가를 쓰는 `gpt-image-2`의 medium 장당 비용(정사각형 $0.053, 직사각형 $0.041)으로 어림합니다.
- Gemini는 날짜에 따라 단가가 바뀌는 모델(Carbon·Argon은 2026-12-01, 3.8 Flash는 2027-01-01부터 인상)을 기록 시각 기준으로 계산합니다.

---

## 설정

### 환경변수

| 변수 | 기본값 | 설명 |
|------|--------|------|
| `CLAUDE_PATH` | `~/.claude` | Claude 데이터 루트 경로 |
| `CODEX_PATH` | `~/.codex` | Codex 데이터 루트 경로 |
| `ANTIGRAVITY_PATH` | `~/.gemini/antigravity-cli` | Antigravity CLI 데이터 루트 경로 |
| `DATA_DIR` | `~/.local/share/ai-usage-dashboard` | 파일별 파싱 결과 저장 위치 |
| `CLAUDE_REPO_PREFIX` | `repo-` | 프로젝트명에서 제거할 추가 prefix |

### localStorage

| 키 | 기본값 | 설명 |
|----|--------|------|
| `claude-dashboard-exchange-rate` | `1480` | USD→KRW 환율 |
| `claude-dashboard-subscription-usd` | `200` | Claude 월 구독료 (USD, 구독 가치 계산용) |
| `ai-usage-dashboard-subscription-codex-usd` | `20` | Codex(ChatGPT) 월 구독료 |
| `ai-usage-dashboard-subscription-antigravity-usd` | `20` | Antigravity(Google AI) 월 구독료 |
| `claude-dashboard-unit-mode` | `kr` | 토큰 단위 (`kr`: 만/억, `en`: K/M) |
| `ai-usage-dashboard-tab` | `claude` | 마지막으로 연 서비스 탭 |

`claude-dashboard-`로 시작하는 키는 저장된 설정을 유지하려고 이전 이름을 그대로 씁니다.
