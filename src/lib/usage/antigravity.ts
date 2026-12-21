import fs from 'fs';
import path from 'path';
import os from 'os';
import { DatabaseSync } from 'node:sqlite';
import { ParsedRecord, dropDuplicateKeys, tokenUsage } from './records';
import { RecordSource } from './recordStore';
import { claudeApiCost } from './claude';

// 대화 DB의 protobuf 스키마는 공개되지 않았습니다. 필드 번호는 agy 바이너리에 내장된 정의에서 읽고
// 실제 대화로 검증한 codetok의 매핑을 따릅니다: https://github.com/Miss-you/codetok/pull/64
const GENERATOR_CHAT_MODEL = 1;   // CortexStepGeneratorMetadata.chat_model
const GENERATOR_STEP_INDICES = 2; // CortexStepGeneratorMetadata.step_indices
const CHAT_USAGE = 4;             // ChatModelMetadata.usage
const CHAT_RESPONSE_MODEL = 19;   // ChatModelMetadata.response_model
const CHAT_DISPLAY_MODEL = 21;    // ChatModelMetadata.model_display_name
const USAGE_INPUT = 2;            // ModelUsageStats.input_tokens (캐시 읽기 제외)
const USAGE_OUTPUT = 3;           // ModelUsageStats.output_tokens (생각 토큰 포함)
const USAGE_CACHE_WRITE = 4;      // ModelUsageStats.cache_write_tokens
const USAGE_CACHE_READ = 5;       // ModelUsageStats.cache_read_tokens
const STEP_CREATED_AT = 1;        // CortexStepMetadata.created_at
const STEP_FINISHED_AT = 7;       // CortexStepMetadata.finished_generating_at

// Gemini API Standard 단가 (USD / 1M tokens) — https://aistudio.google.com/docs/pricing
// Antigravity는 Google AI 구독으로 쓰므로 실제 청구액이 아니라 "API로 썼다면" 환산값입니다.
type GeminiPricing = { input: number; output: number; cacheRead: number };
type DatedPricing = { until?: Date; pricing: GeminiPricing }[];

const GEMINI_PRICING: Record<string, DatedPricing> = {
  'gemini-4-neon': [{ pricing: { input: 3, output: 15, cacheRead: 0.15 } }],
  'gemini-4-carbon': [
    { until: new Date('2026-12-01T00:00:00Z'), pricing: { input: 2, output: 10, cacheRead: 0.1 } },
    { pricing: { input: 4, output: 20, cacheRead: 0.2 } },
  ],
  'gemini-4-argon': [
    { until: new Date('2026-12-01T00:00:00Z'), pricing: { input: 2, output: 10, cacheRead: 0.1 } },
    { pricing: { input: 4, output: 20, cacheRead: 0.2 } },
  ],
  'gemini-4-hydrogen': [{ pricing: { input: 1.5, output: 7.5, cacheRead: 0.075 } }],
  'gemini-3.8-flash': [
    { until: new Date('2027-01-01T00:00:00Z'), pricing: { input: 0.75, output: 3.75, cacheRead: 0.075 } },
    { pricing: { input: 1.5, output: 7.5, cacheRead: 0.15 } },
  ],
  'gemini-3.5-flash-lite': [{ pricing: { input: 0.3, output: 2.5, cacheRead: 0.03 } }],
  'gemini-3-flash': [{ pricing: { input: 0.5, output: 3, cacheRead: 0.05 } }],
};
// 가격표에 없는 모델(GPT-OSS 등)은 Gemini 4 Neon 단가로 추정
const FALLBACK_GEMINI_MODEL = 'gemini-4-neon';

const ANTIGRAVITY_PATH = process.env.ANTIGRAVITY_PATH || path.join(os.homedir(), '.gemini', 'antigravity-cli');
const CONVERSATIONS_PATH = path.join(ANTIGRAVITY_PATH, 'conversations');

// ── protobuf wire format 최소 리더 ──────────────────────────────────────
type WireField = { field: number; varint?: number; bytes?: Uint8Array };

function readVarint(buffer: Uint8Array, start: number): [number, number] {
  let value = 0;
  let multiplier = 1;
  let position = start;
  for (;;) {
    const byte = buffer[position++];
    if (byte === undefined) throw new Error('truncated varint');
    value += (byte & 0x7f) * multiplier;
    if (byte < 0x80) return [value, position];
    multiplier *= 128;
  }
}

function readFields(buffer: Uint8Array): WireField[] {
  const fields: WireField[] = [];
  let position = 0;
  while (position < buffer.length) {
    const [key, afterKey] = readVarint(buffer, position);
    const field = Math.floor(key / 8);
    const wireType = key % 8;
    position = afterKey;
    if (wireType === 0) {
      const [varint, next] = readVarint(buffer, position);
      fields.push({ field, varint });
      position = next;
    } else if (wireType === 2) {
      const [length, next] = readVarint(buffer, position);
      fields.push({ field, bytes: buffer.subarray(next, next + length) });
      position = next + length;
    } else if (wireType === 1) {
      position += 8;
    } else if (wireType === 5) {
      position += 4;
    } else {
      throw new Error(`unsupported wire type ${wireType}`);
    }
  }
  return fields;
}

const firstBytes = (fields: WireField[], field: number) => fields.find((item) => item.field === field)?.bytes;
const firstVarint = (fields: WireField[], field: number) => fields.find((item) => item.field === field)?.varint ?? 0;
const decodeText = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : '');

/** step_indices는 packed(bytes) 또는 반복 varint로 올 수 있습니다. */
function firstStepIndex(fields: WireField[]): number | null {
  const entry = fields.find((item) => item.field === GENERATOR_STEP_INDICES);
  if (!entry) return null;
  if (entry.varint !== undefined) return entry.varint;
  return entry.bytes && entry.bytes.length > 0 ? readVarint(entry.bytes, 0)[0] : null;
}

function timestampOf(bytes: Uint8Array | undefined): Date | null {
  if (!bytes) return null;
  const fields = readFields(bytes);
  const seconds = firstVarint(fields, 1);
  return seconds > 0 ? new Date(seconds * 1000 + Math.floor(firstVarint(fields, 2) / 1e6)) : null;
}

// ── 단가 ──────────────────────────────────────────────────────────────
/** 'Gemini 4 Neon (High)', 'gemini-4-argon-trial', 'Claude Opus 5.5' 등 → 'gemini-4-neon', 'gemini-4-argon', 'claude-opus-5-5' */
function normalizeModel(model: string): string {
  const normalized = model
    .toLowerCase()
    .replace(/\s*\(.*\)$/, '')
    .replace(/\s+/g, '-')
    .replace(/-(low|medium|high|xhigh|max)$/, '')
    // '-b'는 agy가 'Gemini 4 Neon'으로 표시하는 서빙 변형이라 같은 모델로 합칩니다.
    .replace(/-(trial|tiered|b)$/, '');
  // Claude 단가표는 버전을 'opus-5-5'처럼 하이픈으로 씁니다. Gemini는 'gemini-3.8-flash'처럼 점을 그대로 둡니다.
  return normalized.startsWith('claude-') ? normalized.replace(/\./g, '-') : normalized;
}

function geminiPricing(model: string, at: Date): { pricing: GeminiPricing; known: boolean } {
  const dated = GEMINI_PRICING[model] ?? GEMINI_PRICING[FALLBACK_GEMINI_MODEL];
  const pricing = dated.find((entry) => !entry.until || at < entry.until)!.pricing;
  return { pricing, known: model in GEMINI_PRICING };
}

function calculateCost(model: string, at: Date, tokens: { input: number; output: number; cacheCreate: number; cacheRead: number }) {
  // Antigravity의 Claude 모델은 Claude API 단가로 환산
  const claude = claudeApiCost(model, { input: tokens.input, output: tokens.output, cacheCreate5m: tokens.cacheCreate, cacheCreate1h: 0, cacheRead: tokens.cacheRead });
  if (claude) return claude;
  const { pricing, known } = geminiPricing(model, at);
  // Gemini 4는 캐시가 암묵적으로만 동작해서 캐시 쓰기 요금이 따로 없으므로 일반 입력 단가로 계산
  const cost =
    ((tokens.input + tokens.cacheCreate) * pricing.input + tokens.output * pricing.output + tokens.cacheRead * pricing.cacheRead) /
    1_000_000;
  return { cost, unknownPricing: !known };
}

// ── 대화 DB 읽기 ────────────────────────────────────────────────────────
/** 실행 중인 agy의 잠금·WAL과 충돌하지 않도록 DB와 WAL을 임시 폴더에 복사해서 엽니다. */
async function withDatabaseCopy<T>(file: string, read: (database: DatabaseSync) => T): Promise<T> {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ai-usage-dashboard-agy-'));
  try {
    const copy = path.join(tempDir, 'conversation.db');
    await fs.promises.copyFile(file, copy);
    await fs.promises.copyFile(`${file}-wal`, `${copy}-wal`).catch(() => {});
    const database = new DatabaseSync(copy);
    try {
      return read(database);
    } finally {
      database.close();
    }
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
}

async function parseConversation(file: string): Promise<ParsedRecord[]> {
  const sessionId = path.basename(file, '.db');
  return withDatabaseCopy(file, (database) => {
    const hasTable = database.prepare("select 1 from sqlite_master where type = 'table' and name = 'gen_metadata'").get();
    if (!hasTable) return [];
    const stepTimes = new Map<number, Date>();
    for (const step of database.prepare('select idx, metadata from steps').all() as { idx: number; metadata: Uint8Array | null }[]) {
      if (!step.metadata) continue;
      try {
        const fields = readFields(step.metadata);
        const time = timestampOf(firstBytes(fields, STEP_CREATED_AT)) ?? timestampOf(firstBytes(fields, STEP_FINISHED_AT));
        if (time) stepTimes.set(step.idx, time);
      } catch {}
    }

    const records: ParsedRecord[] = [];
    for (const row of database.prepare('select idx, data from gen_metadata order by idx').all() as { idx: number; data: Uint8Array }[]) {
      try {
        const generator = readFields(row.data);
        const chat = readFields(firstBytes(generator, GENERATOR_CHAT_MODEL) ?? new Uint8Array());
        const usage = readFields(firstBytes(chat, CHAT_USAGE) ?? new Uint8Array());
        const tokens = {
          input: firstVarint(usage, USAGE_INPUT),
          output: firstVarint(usage, USAGE_OUTPUT),
          cacheCreate: firstVarint(usage, USAGE_CACHE_WRITE),
          cacheRead: firstVarint(usage, USAGE_CACHE_READ),
        };
        if (tokens.input + tokens.output + tokens.cacheCreate + tokens.cacheRead === 0) continue;
        const stepIndex = firstStepIndex(generator);
        const timestamp = stepIndex === null ? undefined : stepTimes.get(stepIndex);
        if (!timestamp) continue;
        const model = normalizeModel(decodeText(firstBytes(chat, CHAT_RESPONSE_MODEL)) || decodeText(firstBytes(chat, CHAT_DISPLAY_MODEL)) || 'unknown');
        const calc = calculateCost(model, timestamp, tokens);
        records.push({
          timestamp,
          model,
          family: model,
          usage: tokenUsage(tokens, calc.cost),
          sessionId,
          projectPath: '',
          projectName: '',
          ...(calc.unknownPricing ? { unknownPricing: true } : {}),
          dedupeKey: `${sessionId}:${row.idx}`,
        });
      } catch {}
    }
    return records;
  });
}

async function conversationSignature(file: string): Promise<string> {
  const stat = await fs.promises.stat(file);
  const wal = await fs.promises.stat(`${file}-wal`).catch(() => null);
  return `${stat.mtimeMs}:${stat.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`;
}

export const antigravitySource: RecordSource = {
  name: 'antigravity-records',
  // v4: -trial·-tiered·-b 접미사를 떼고 단가 매칭 (생각 수준 접미사 뒤에 오는 경우 포함)
  cacheVersion: 4,
  findFiles: async () => {
    try {
      return (await fs.promises.readdir(CONVERSATIONS_PATH))
        .filter((name) => name.endsWith('.db'))
        .map((name) => path.join(CONVERSATIONS_PATH, name));
    } catch {
      return [];
    }
  },
  parseFile: parseConversation,
  fileSignature: conversationSignature,
  merge: dropDuplicateKeys,
};
