import { TokenUsage, SessionUsage, UsageSummary, ModelUsage, UnknownModelUsage, Granularity, BucketPeriod, BucketUsage, Provider } from '@/types';
import { PERIOD_HOURS } from '@/lib/buckets';
import { addUsage, emptyUsage } from './records';
import { RecordStore, createRecordStore } from './recordStore';
import { claudeSource } from './claude';
import { codexSource } from './codex';
import { antigravitySource } from './antigravity';

const STORES: Record<Provider, RecordStore> = {
  claude: createRecordStore(claudeSource),
  codex: createRecordStore(codexSource),
  antigravity: createRecordStore(antigravitySource),
};

// ── Aggregate 결과 메모이즈 (서비스별 레코드 버전 키) ──────────────────
const aggregateCache = new Map<string, { version: number; data: unknown }>();

async function memoByVersion<T>(provider: Provider, key: string, compute: () => Promise<T> | T): Promise<T> {
  const cacheKey = `${provider}:${key}`;
  const version = STORES[provider].version();
  const existing = aggregateCache.get(cacheKey);
  if (existing && existing.version === version) return existing.data as T;
  const data = await compute();
  aggregateCache.set(cacheKey, { version, data });
  return data;
}

// --- Aggregation helpers ---
// claudelytics와 동일하게 로컬 시간 기준으로 집계

function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toLocalMonthStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export async function getUsageSummary(provider: Provider): Promise<UsageSummary> {
  const records = await STORES[provider].getRecords();
  const now = new Date();
  const todayStr = toLocalDateStr(now);
  const thisMonthStr = toLocalMonthStr(now);

  let today = emptyUsage();
  let thisMonth = emptyUsage();
  let allTime = emptyUsage();
  // 단가 미등록 모델 집계 — UI 경고 배너용
  const unknownMap = new Map<string, { records: number; estimatedCost: number }>();

  for (const record of records) {
    allTime = addUsage(allTime, record.usage);
    if (toLocalMonthStr(record.timestamp) === thisMonthStr) thisMonth = addUsage(thisMonth, record.usage);
    if (toLocalDateStr(record.timestamp) === todayStr) today = addUsage(today, record.usage);
    if (record.unknownPricing) {
      const unknown = unknownMap.get(record.model) ?? { records: 0, estimatedCost: 0 };
      unknown.records++;
      unknown.estimatedCost += record.usage.totalCost;
      unknownMap.set(record.model, unknown);
    }
  }

  const unknownModels: UnknownModelUsage[] = Array.from(unknownMap.entries())
    .map(([model, unknown]) => ({ model, ...unknown }))
    .sort((a, b) => b.estimatedCost - a.estimatedCost);

  return { today, thisMonth, allTime, unknownModels };
}

export async function getModelUsage(provider: Provider): Promise<ModelUsage[]> {
  const records = await STORES[provider].getRecords();
  return memoByVersion(provider, 'models', () => {
    const modelMap = new Map<string, TokenUsage>();

    for (const r of records) {
      modelMap.set(r.family, addUsage(modelMap.get(r.family) || emptyUsage(), r.usage));
    }

    const total = Array.from(modelMap.values()).reduce((s, u) => s + u.totalCost, 0);

    return Array.from(modelMap.entries())
      .map(([model, usage]) => ({
        model,
        family: model,
        usage,
        percentage: total > 0 ? (usage.totalCost / total) * 100 : 0,
      }))
      .sort((a, b) => b.usage.totalCost - a.usage.totalCost);
  });
}

export async function getSessions(provider: Provider): Promise<SessionUsage[]> {
  const records = await STORES[provider].getRecords();
  return memoByVersion(provider, 'sessions', () => {
    const sessionMap = new Map<string, { usage: TokenUsage; lastActivity: Date; projectName: string }>();

    for (const r of records) {
      const key = r.sessionId;
      const existing = sessionMap.get(key);
      if (!existing) {
        sessionMap.set(key, { usage: r.usage, lastActivity: r.timestamp, projectName: r.projectName });
      } else {
        existing.usage = addUsage(existing.usage, r.usage);
        if (r.timestamp > existing.lastActivity) existing.lastActivity = r.timestamp;
      }
    }

    return Array.from(sessionMap.entries())
      .map(([sessionId, { usage, lastActivity, projectName }]) => ({
        sessionId,
        projectName,
        lastActivity: lastActivity.toISOString(),
        ...usage,
      }))
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  });
}

// ── 기간/집계 단위 기반 버킷 집계 ──────────────────────────────────────

function startOfBucket(d: Date, g: Granularity): Date {
  switch (g) {
    case 'hour':  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours());
    case 'day':   return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    case 'week':  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)); // 월요일 시작
    case 'month': return new Date(d.getFullYear(), d.getMonth(), 1);
  }
}

function nextBucketStart(d: Date, g: Granularity): Date {
  switch (g) {
    case 'hour':  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1);
    case 'day':   return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    case 'week':  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7);
    case 'month': return new Date(d.getFullYear(), d.getMonth() + 1, 1);
  }
}

function bucketKey(d: Date, g: Granularity): string {
  const s = startOfBucket(d, g);
  if (g === 'month') return toLocalMonthStr(s);
  if (g === 'hour') return `${toLocalDateStr(s)} ${String(s.getHours()).padStart(2, '0')}`;
  return toLocalDateStr(s);
}

/** 기간 내 사용량을 granularity 단위 버킷으로 집계. 사용량 없는 구간도 0으로 채워 시간축을 연속으로 유지 */
export async function getBucketedUsage(provider: Provider, granularity: Granularity, period: BucketPeriod): Promise<BucketUsage[]> {
  const records = await STORES[provider].getRecords();
  const now = new Date();
  const rawStart = period === 'all'
    ? (records[0]?.timestamp ?? now)
    : new Date(now.getTime() - PERIOD_HOURS[period] * 3600_000);
  const start = startOfBucket(rawStart, granularity);

  const map = new Map<string, { usage: TokenUsage; models: Map<string, TokenUsage> }>();
  for (let t = start; t <= now; t = nextBucketStart(t, granularity)) {
    map.set(bucketKey(t, granularity), { usage: emptyUsage(), models: new Map() });
  }

  for (const r of records) {
    if (r.timestamp < start) continue;
    const entry = map.get(bucketKey(r.timestamp, granularity));
    if (!entry) continue; // 미래 타임스탬프 등 방어
    entry.usage = addUsage(entry.usage, r.usage);
    entry.models.set(r.family, addUsage(entry.models.get(r.family) || emptyUsage(), r.usage));
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucket, { usage, models }]) => ({
      bucket,
      ...usage,
      modelBreakdown: Object.fromEntries(models.entries()),
    }));
}
