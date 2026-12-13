import fs from 'fs';
import path from 'path';
import os from 'os';
import readline from 'readline';
import { ParsedRecord, dropDuplicateKeys, emptyUsage, tokenUsage } from './records';
import { RecordSource } from './recordStore';

// OpenAI API Standard 단가 (USD / 1M tokens) — https://developers.openai.com/api/docs/pricing
// Codex는 ChatGPT 구독으로 쓰므로 실제 청구액이 아니라 "API로 썼다면" 환산값입니다.
type CodexPricing = { input: number; cachedInput: number; output: number };
type CodexModelPricing = CodexPricing & { longContext: CodexPricing };

// 요청 입력이 272K 토큰을 넘으면 요청 전체에 장문 단가 적용
const LONG_CONTEXT_THRESHOLD = 272_000;

const GPT_6_SOL: CodexModelPricing = { input: 2, cachedInput: 0.2, output: 10, longContext: { input: 4, cachedInput: 0.4, output: 15 } };

const PRICING: Record<string, CodexModelPricing> = {
  'gpt-6-astra':   { input: 10, cachedInput: 1,   output: 50, longContext: { input: 20, cachedInput: 2,   output: 75 } },
  'gpt-6.2-astra': { input: 8,  cachedInput: 0.4, output: 40, longContext: { input: 16, cachedInput: 0.8, output: 60 } },
  'gpt-6.3-astra': { input: 8,  cachedInput: 0.4, output: 40, longContext: { input: 16, cachedInput: 0.8, output: 60 } },
  'gpt-6-sol':     GPT_6_SOL,
  'gpt-6.1-sol':   { input: 2,  cachedInput: 0.1, output: 10, longContext: { input: 4,  cachedInput: 0.2, output: 15 } },
  'gpt-6.2-sol':   { input: 2,  cachedInput: 0.1, output: 10, longContext: { input: 4,  cachedInput: 0.2, output: 15 } },
  'gpt-6.1-terra': { input: 1,  cachedInput: 0.05, output: 5, longContext: { input: 2,  cachedInput: 0.1,  output: 7.5 } },
  'gpt-6-luna':    { input: 0.1, cachedInput: 0.01, output: 0.5, longContext: { input: 0.2, cachedInput: 0.02, output: 0.75 } },
  // Codex 전용 리뷰 모델은 가격표에 없어서 gpt-6-sol 단가로 어림
  'codex-auto-review': GPT_6_SOL,
};
const FALLBACK_PRICING = GPT_6_SOL;

// gpt-image-2.5는 장당 단가표가 없어서, 같은 출력 단가($30/1M)인 gpt-image-2의 medium 장당 비용으로 어림합니다.
// 기록에 품질이 남지 않으므로 모두 medium으로 가정합니다.
const IMAGE_COST_SQUARE = 0.053;
const IMAGE_COST_RECTANGLE = 0.041;
export const IMAGE_FAMILY = '이미지 생성';

const CODEX_PATH = process.env.CODEX_PATH || path.join(os.homedir(), '.codex');
const SESSIONS_PATH = path.join(CODEX_PATH, 'sessions');
const IMAGES_PATH = path.join(CODEX_PATH, 'generated_images');
// gpt-image 스킬(codex_image.sh)은 /tmp/codex-image<호출한 프로젝트 경로>/<실행별 폴더>에서 Codex를 실행합니다.
const IMAGE_SKILL_ROOT = '/tmp/codex-image';
// 그 밖의 임시 작업 폴더는 프로젝트 하나로 묶습니다.
const TEMP_PROJECT_PATH = os.tmpdir();

// 필요한 이벤트만 JSON으로 파싱합니다. 이미지 원본이 든 수 MB짜리 줄은 앞부분만 보고 건너뜁니다.
const WANTED_LINE_PATTERN = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"(session_meta|turn_context|token_usage_record)"/;

interface CodexUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_input_tokens?: number;
  output_tokens?: number;
}

function calculateCost(usage: CodexUsage, model: string): { cost: number; unknownPricing: boolean } {
  const known = PRICING[model];
  const modelPricing = known ?? FALLBACK_PRICING;
  const totalInput = usage.input_tokens || 0;
  const pricing = totalInput > LONG_CONTEXT_THRESHOLD ? modelPricing.longContext : modelPricing;
  const cached = usage.cached_input_tokens || 0;
  // OpenAI의 input_tokens는 캐시 입력을 포함합니다.
  const cost =
    ((totalInput - cached) * pricing.input + cached * pricing.cachedInput + (usage.output_tokens || 0) * pricing.output) /
    1_000_000;
  return { cost, unknownPricing: known === undefined };
}

function walkFiles(dir: string, matches: (name: string) => boolean, found: string[] = []): string[] {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkFiles(full, matches, found);
      else if (matches(entry.name)) found.push(full);
    }
  } catch {}
  return found;
}

function projectPathOf(cwd: string): string {
  if (cwd.startsWith(IMAGE_SKILL_ROOT + '/')) return path.dirname(cwd.slice(IMAGE_SKILL_ROOT.length));
  return cwd.startsWith(TEMP_PROJECT_PATH + '/') ? TEMP_PROJECT_PATH : cwd;
}

/** rollout-<시각>-<thread id>.jsonl → thread id (generated_images의 폴더 이름과 같음) */
function threadIdOf(sessionFile: string): string {
  return path.basename(sessionFile, '.jsonl').slice(-36);
}

async function parseSessionFile(file: string): Promise<ParsedRecord[]> {
  const sessionId = threadIdOf(file);
  const records: ParsedRecord[] = [];
  let model = 'unknown';
  let projectPath = '';

  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    const type = WANTED_LINE_PATTERN.exec(line.slice(0, 120))?.[1];
    if (!type) continue;
    try {
      const raw = JSON.parse(line);
      const payload = raw.payload ?? {};
      if (type !== 'token_usage_record') {
        if (typeof payload.cwd === 'string' && payload.cwd) projectPath = projectPathOf(payload.cwd);
        if (typeof payload.model === 'string' && payload.model) model = payload.model;
        continue;
      }
      const usage: CodexUsage = payload.usage ?? {};
      const timestamp = new Date(raw.timestamp);
      if (isNaN(timestamp.getTime())) continue;
      const cached = usage.cached_input_tokens || 0;
      const cacheWrite = usage.cache_write_input_tokens || 0;
      const calc = calculateCost(usage, model);
      records.push({
        timestamp,
        model,
        family: model,
        usage: tokenUsage(
          {
            input: (usage.input_tokens || 0) - cached - cacheWrite,
            output: usage.output_tokens || 0,
            cacheCreate: cacheWrite,
            cacheRead: cached,
          },
          calc.cost,
        ),
        sessionId,
        projectPath,
        projectName: '',
        ...(calc.unknownPricing ? { unknownPricing: true } : {}),
        ...(payload.response_id ? { dedupeKey: `response:${payload.response_id}` } : {}),
      });
    } catch {}
  }
  // 작업 폴더가 기록 중간에 나와도 세션 전체에 적용
  for (const record of records) if (!record.projectPath) record.projectPath = projectPath;
  return records;
}

/** PNG 헤더(IHDR)에서 해상도를 읽어 장당 환산 비용을 정합니다. */
async function parseImageFile(file: string): Promise<ParsedRecord[]> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const header = Buffer.alloc(24);
    await handle.read(header, 0, 24, 0);
    const { mtime } = await handle.stat();
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    const usage = emptyUsage();
    usage.imageCount = 1;
    usage.totalCost = width === height ? IMAGE_COST_SQUARE : IMAGE_COST_RECTANGLE;
    return [{
      timestamp: mtime,
      model: IMAGE_FAMILY,
      family: IMAGE_FAMILY,
      usage,
      sessionId: path.basename(path.dirname(file)),
      projectPath: '',
      projectName: '',
    }];
  } finally {
    await handle.close();
  }
}

/** 이미지에는 작업 폴더 정보가 없으므로, 같은 thread의 세션 기록이 남아 있으면 그 프로젝트로 연결합니다. */
function mergeRecords(records: ParsedRecord[]): ParsedRecord[] {
  const merged = dropDuplicateKeys(records);
  const projectByThread = new Map<string, string>();
  for (const record of merged) {
    if (record.family !== IMAGE_FAMILY && record.projectPath) projectByThread.set(record.sessionId, record.projectPath);
  }
  for (const record of merged) {
    if (record.family === IMAGE_FAMILY) record.projectPath = projectByThread.get(record.sessionId) ?? '';
  }
  return merged;
}

export const codexSource: RecordSource = {
  name: 'codex-records',
  // v4: gpt-6.3-astra·gpt-6.1-terra·gpt-6-luna 단가
  cacheVersion: 4,
  findFiles: async () => [
    ...walkFiles(SESSIONS_PATH, (name) => name.endsWith('.jsonl')),
    ...walkFiles(IMAGES_PATH, (name) => name.endsWith('.png')),
  ],
  parseFile: (file) => (file.endsWith('.png') ? parseImageFile(file) : parseSessionFile(file)),
  merge: mergeRecords,
};
