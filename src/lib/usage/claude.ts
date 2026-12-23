import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { ParsedRecord, nameAtDepth, tokenUsage } from './records';
import { RecordSource } from './recordStore';

// Claude pricing per million tokens (USD) — https://platform.claude.com/docs/en/about-claude/pricing
// 키는 normalizeModelId 결과와 정확히 일치해야 함 (부분 매칭은 신모델을 구모델 단가로 삼켜버림)
// cacheCreate = 5분 캐시 쓰기 요금 기준
type ModelPricing = { input: number; output: number; cacheCreate: number; cacheRead: number; overLongPrompt?: ModelPricing };

// Haiku 5.5는 요청의 프롬프트(입력 + 캐시 쓰기/읽기)가 100K 토큰을 넘으면 요청 전체에 상위 단가 적용
const LONG_PROMPT_THRESHOLD = 100_000;

const FABLE_5_2_TIER: ModelPricing = { input: 8.0,  output: 40.0, cacheCreate: 10.0,  cacheRead: 0.2  };
const FABLE_5_1_TIER: ModelPricing = { input: 10.0, output: 50.0, cacheCreate: 12.5,  cacheRead: 0.25 };
const FABLE_5_TIER: ModelPricing   = { input: 10.0, output: 50.0, cacheCreate: 12.5,  cacheRead: 1.0  };
const OPUS_5_5_TIER: ModelPricing  = { input: 4.0,  output: 20.0, cacheCreate: 5.0,   cacheRead: 0.2  };
const OPUS_TIER: ModelPricing      = { input: 5.0,  output: 25.0, cacheCreate: 6.25,  cacheRead: 0.5  };
const OPUS_LEGACY_TIER: ModelPricing = { input: 15.0, output: 75.0, cacheCreate: 18.75, cacheRead: 1.5 };
const SONNET_5_5_TIER: ModelPricing = { input: 2.0, output: 10.0, cacheCreate: 2.5,   cacheRead: 0.1  };
const SONNET_5_TIER: ModelPricing  = { input: 2.0,  output: 10.0, cacheCreate: 2.5,   cacheRead: 0.2  };
const SONNET_TIER: ModelPricing    = { input: 3.0,  output: 15.0, cacheCreate: 3.75,  cacheRead: 0.3  };
const HAIKU_5_5_TIER: ModelPricing = {
  input: 0.1, output: 0.5, cacheCreate: 0.125, cacheRead: 0.01,
  overLongPrompt: { input: 0.5, output: 2.5, cacheCreate: 0.625, cacheRead: 0.05 },
};
const HAIKU_4_5_TIER: ModelPricing = { input: 1.0,  output: 5.0,  cacheCreate: 1.25,  cacheRead: 0.1  };

const PRICING: Record<string, ModelPricing> = {
  'fable-5-2':  FABLE_5_2_TIER,
  'mythos-5-2': FABLE_5_2_TIER,
  'fable-5-1':  FABLE_5_1_TIER,
  'mythos-5-1': FABLE_5_1_TIER,
  'fable-5':    FABLE_5_TIER,
  'mythos-5':   FABLE_5_TIER,
  'opus-5-6':   OPUS_5_5_TIER,
  'opus-5-5':   OPUS_5_5_TIER,
  'opus-5':     OPUS_TIER,
  'sonnet-5-6': SONNET_5_5_TIER,
  'sonnet-5-5': SONNET_5_5_TIER,
  'sonnet-5':   SONNET_5_TIER,
  'opus-4-8':   OPUS_TIER,
  'opus-4-7':   OPUS_TIER,
  'opus-4-6':   OPUS_TIER,
  'opus-4-5':   OPUS_TIER,
  'opus-4-1':   OPUS_LEGACY_TIER,
  'opus-4':     OPUS_LEGACY_TIER,
  'sonnet-4-6': SONNET_TIER,
  'sonnet-4-5': SONNET_TIER,
  'sonnet-4':   SONNET_TIER,
  'haiku-5-5':  HAIKU_5_5_TIER,
  'haiku-4-5':  HAIKU_4_5_TIER,
  '3-7-sonnet': SONNET_TIER,
  '3-5-sonnet': SONNET_TIER,
  '3-5-haiku':  { input: 0.8,  output: 4.0,  cacheCreate: 1.0,    cacheRead: 0.08 },
  '3-opus':     OPUS_LEGACY_TIER,
  '3-haiku':    { input: 0.25, output: 1.25, cacheCreate: 0.3125, cacheRead: 0.03 },
  '3-sonnet':   SONNET_TIER,
  // Claude Code가 모델 별칭 문자열로 남긴 레코드
  'fable':      FABLE_5_TIER,
  'opus':       OPUS_TIER,
  'sonnet':     SONNET_5_TIER,
  'haiku':      HAIKU_4_5_TIER,
};

// 미등록 모델의 추정 계산용 폴백 단가 (Sonnet 기준)
const FALLBACK_PRICING: ModelPricing = SONNET_TIER;

/** 'us.anthropic.claude-opus-4-5-20251101-v1:0', 'claude-opus-5[1m]' 등 → 'opus-4-5', 'opus-5' */
function normalizeModelId(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[.*\]$/, '')
    .replace(/^.*anthropic\./, '')
    .replace(/^claude-/, '')
    .replace(/-v\d+(:\d+)?$/, '')
    .replace(/[-@]\d{8}$/, '');
}

// 미등록 모델이면 null 반환 — 호출부에서 FALLBACK_PRICING으로 추정하되 unknownPricing으로 표시
function getPricing(model: string): ModelPricing | null {
  return PRICING[normalizeModelId(model)] ?? null;
}

function getModelFamily(model: string): string {
  if (!model) return 'unknown';
  const id = normalizeModelId(model);
  return id in PRICING ? `claude-${id}` : model;
}

function calculateCost(usage: { input: number; output: number; cacheCreate5m: number; cacheCreate1h: number; cacheRead: number }, model: string): { cost: number; unknownPricing: boolean } {
  const known = getPricing(model);
  const basePricing = known ?? FALLBACK_PRICING;
  const promptTokens = usage.input + usage.cacheCreate5m + usage.cacheCreate1h + usage.cacheRead;
  const pricing = promptTokens > LONG_PROMPT_THRESHOLD ? basePricing.overLongPrompt ?? basePricing : basePricing;
  // 1h TTL 캐시 쓰기는 모든 모델에서 input의 2배
  const cost =
    (usage.input * pricing.input +
      usage.output * pricing.output +
      usage.cacheCreate5m * pricing.cacheCreate +
      usage.cacheCreate1h * pricing.input * 2 +
      usage.cacheRead * pricing.cacheRead) /
    1_000_000;
  return { cost, unknownPricing: known === null };
}

/** Claude 모델이면 Claude API 단가로 계산한 비용, 아니면 null (Antigravity의 Claude 모델 환산용) */
export function claudeApiCost(model: string, usage: Parameters<typeof calculateCost>[0]): { cost: number; unknownPricing: boolean } | null {
  return model.startsWith('claude-') ? calculateCost(usage, model) : null;
}

interface RawRecord {
  type?: string;
  timestamp?: string;
  cwd?: string;
  requestId?: string;
  isSidechain?: boolean;
  message?: {
    id?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation?: {
        ephemeral_5m_input_tokens?: number;
        ephemeral_1h_input_tokens?: number;
      };
    };
    model?: string;
    stop_reason?: string | null;
  };
  costUSD?: number;
}

export function getClaudePath(): string {
  return process.env.CLAUDE_PATH || path.join(process.env.HOME || '~', '.claude');
}

function findJsonlFiles(claudePath: string): string[] {
  const projectsPath = path.join(claudePath, 'projects');
  if (!fs.existsSync(projectsPath)) return [];

  const files: string[] = [];
  function walk(dir: string) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.jsonl')) files.push(full);
      }
    } catch {}
  }
  walk(projectsPath);
  return files;
}

function extractSessionInfo(filePath: string, claudePath: string): { sessionId: string; projectName: string } {
  const projectsPath = path.join(claudePath, 'projects');
  const relative = path.relative(projectsPath, filePath);
  const parts = relative.split(path.sep);
  const rawName = parts[0] || 'unknown';
  // Claude Code는 세션 ID를 파일명으로 사용 (<uuid>.jsonl)
  const sessionId = path.basename(filePath, '.jsonl') || 'unknown';

  // Claude Code names project dirs by replacing '/' with '-' in the full path.
  // Strip the home directory prefix (e.g. '-home-lemon-') to get a readable name.
  const home = process.env.HOME || '';
  const homePrefix = home.replace(/\//g, '-') + '-'; // e.g. '-home-lemon-'
  let projectName = rawName.startsWith(homePrefix) ? rawName.slice(homePrefix.length) : rawName;
  // Strip one additional common path segment (e.g. 'repo-') if present
  const repoDir = process.env.CLAUDE_REPO_PREFIX ?? 'repo-';
  if (projectName.startsWith(repoDir)) projectName = projectName.slice(repoDir.length);

  return { sessionId, projectName };
}

async function parseFile(filePath: string, claudePath: string): Promise<ParsedRecord[]> {
  const { sessionId, projectName: fallbackName } = extractSessionInfo(filePath, claudePath);
  const records: ParsedRecord[] = [];
  let cwd: string | null = null;

  const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const raw: RawRecord = JSON.parse(line);
      if (!cwd && typeof raw.cwd === 'string' && raw.cwd) cwd = raw.cwd;
      if (!raw.timestamp || !raw.message?.usage) continue;

      const ts = new Date(raw.timestamp);
      if (isNaN(ts.getTime())) continue;

      const u = raw.message.usage;
      const model = raw.message.model || '';
      if (model.startsWith('<') && model.endsWith('>')) continue; // <synthetic> 등 내부 레코드 제외
      const family = getModelFamily(model);
      const input = u.input_tokens || 0;
      const output = u.output_tokens || 0;
      const cacheCreate = u.cache_creation_input_tokens || 0;
      const cacheRead = u.cache_read_input_tokens || 0;
      // 캐시 쓰기는 5m/1h TTL 단가가 다르므로 breakdown이 있으면 분리, 없으면 전량 5m으로 간주
      const cacheCreate1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
      const cacheCreate5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens || 0) : cacheCreate;
      // claudelytics/ccusage와 동일하게 항상 토큰으로 재계산
      // costUSD는 모델 정보 없이 계산 불가한 경우에만 폴백으로 사용
      const calc = calculateCost({ input, output, cacheCreate5m, cacheCreate1h, cacheRead }, model);
      let cost = calc.cost;
      if (cost === 0 && raw.costUSD) cost = raw.costUSD;

      records.push({
        timestamp: ts,
        model,
        family,
        usage: tokenUsage({ input, output, cacheCreate, cacheRead }, cost),
        sessionId,
        projectPath: '', // 파일 전체를 읽은 뒤 아래에서 일괄 확정
        projectName: '',
        ...(calc.unknownPricing ? { unknownPricing: true } : {}),
        messageId: raw.message.id,
        requestId: raw.requestId,
        ...(raw.isSidechain ? { isSidechain: true } : {}),
      });
    } catch {}
  }

  // cwd가 있으면 실제 경로 사용, 없으면 디렉토리명 기반 폴백.
  // 표시명(projectName)은 병합 시점에 전체 projectPath를 보고 재계산되므로 여기선 잠정값만.
  const projectPath = cwd ?? fallbackName;
  const provisionalName = nameAtDepth(projectPath, 1);
  for (const r of records) {
    r.projectPath = projectPath;
    r.projectName = provisionalName;
  }
  return records;
}

// ── 응답 단위 dedup ────────────────────────────────────────────────────
// Claude Code는 한 API 응답을 content block 수만큼 여러 JSONL 줄로 기록하고,
// 줄마다 동일한 usage 객체가 복사된다. 과금은 응답당 1회이므로
// (messageId, requestId) 기준으로 토큰 합계가 가장 큰 스냅샷 하나만 남긴다.
// sidechain(서브에이전트) 로그는 부모 메시지를 새 requestId로 재기록할 수 있어
// messageId 단독으로도 한 번 더 걸러낸다. — ccusage와 동일한 규칙

function shouldReplaceDeduped(candidate: ParsedRecord, existing: ParsedRecord): boolean {
  if (!!candidate.isSidechain !== !!existing.isSidechain) return !!existing.isSidechain; // 비-sidechain 우선
  if (candidate.usage.totalTokens !== existing.usage.totalTokens) {
    return candidate.usage.totalTokens > existing.usage.totalTokens;
  }
  return candidate.usage.totalCost > existing.usage.totalCost;
}

function dedupeRecords(records: ParsedRecord[]): ParsedRecord[] {
  const out: ParsedRecord[] = [];
  const byExact = new Map<string, number>();     // 'messageId:requestId' → out 인덱스
  const byMessage = new Map<string, number[]>(); // messageId → out 인덱스들 (sidechain 재기록 대비)
  for (const r of records) {
    if (!r.messageId) { out.push(r); continue; }
    const exactKey = `${r.messageId}:${r.requestId ?? ''}`;
    let idx = byExact.get(exactKey);
    if (idx === undefined) {
      const candidates = byMessage.get(r.messageId);
      if (candidates) idx = candidates.find((i) => r.isSidechain || out[i].isSidechain);
    }
    if (idx !== undefined) {
      if (shouldReplaceDeduped(r, out[idx])) out[idx] = r;
      continue;
    }
    const i = out.length;
    out.push(r);
    byExact.set(exactKey, i);
    const list = byMessage.get(r.messageId);
    if (list) list.push(i); else byMessage.set(r.messageId, [i]);
  }
  return out;
}


export const claudeSource: RecordSource = {
  name: 'claude-records',
  // 단가 테이블/레코드 스키마 변경 시 bump — 캐시된 totalCost/family/projectPath가 구버전으로 남는 것을 방지
  // v10: 공통 레코드 저장소로 이동 (캐시 형식 변경) + imageCount 추가 + Fable·Mythos 5.2 단가
  // v11: Opus·Sonnet 5.6 단가
  cacheVersion: 11,
  findFiles: async () => findJsonlFiles(getClaudePath()),
  parseFile: (file) => parseFile(file, getClaudePath()),
  merge: dedupeRecords,
};
