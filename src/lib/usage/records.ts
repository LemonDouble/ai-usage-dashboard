import { TokenUsage } from '@/types';

export interface ParsedRecord {
  timestamp: Date;
  model: string;
  /** 집계용 모델 이름 (차트·분포에 표시) */
  family: string;
  usage: TokenUsage;
  sessionId: string;
  /** 세션의 실제 작업 디렉토리. 알 수 없으면 빈 문자열 */
  projectPath: string;
  /** 표시용 프로젝트명 — 병합 시점에 projectPath 충돌을 고려해 재계산됨 */
  projectName: string;
  /** 단가 미등록 모델 — totalCost는 서비스별 폴백 단가 기준 추정치 */
  unknownPricing?: boolean;
  /** 여러 파일에 같은 호출이 기록될 때 한 번만 세기 위한 키 (Codex·Antigravity) */
  dedupeKey?: string;
  /** Claude 응답 단위 dedup 키 — 한 API 응답이 content block 수만큼 여러 줄로 기록됨 */
  messageId?: string;
  requestId?: string;
  /** Claude 서브에이전트(sidechain) 레코드 — 부모 메시지가 새 requestId로 재기록될 수 있어 dedup 판단에 사용 */
  isSidechain?: boolean;
}

export function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0, imageCount: 0 };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    totalCost: a.totalCost + b.totalCost,
    imageCount: a.imageCount + b.imageCount,
  };
}

export function tokenUsage(tokens: { input: number; output: number; cacheCreate: number; cacheRead: number }, cost: number): TokenUsage {
  return {
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheCreationTokens: tokens.cacheCreate,
    cacheReadTokens: tokens.cacheRead,
    totalTokens: tokens.input + tokens.output + tokens.cacheCreate + tokens.cacheRead,
    totalCost: cost,
    imageCount: 0,
  };
}

/** 같은 dedupeKey를 가진 레코드는 처음 것 하나만 남깁니다. 키가 없는 레코드는 그대로 둡니다. */
export function dropDuplicateKeys(records: ParsedRecord[]): ParsedRecord[] {
  const seen = new Set<string>();
  return records.filter((record) => {
    if (!record.dedupeKey) return true;
    if (seen.has(record.dedupeKey)) return false;
    seen.add(record.dedupeKey);
    return true;
  });
}

/** 경로의 마지막 depth개 세그먼트를 표시명으로 사용 (예: depth 2 → 'archived/ai-usage-dashboard') */
export function nameAtDepth(p: string, depth: number): string {
  const parts = p.split('/').filter(Boolean);
  if (parts.length === 0) return p || 'unknown';
  return parts.slice(-depth).join('/');
}

/**
 * projectPath 목록 → 표시명 맵.
 * 기본은 basename, 서로 다른 경로끼리 이름이 겹치면 겹치는 것들만 부모 디렉토리를 붙여가며 구분.
 * (예: .../hayakoe vs .../archived/hayakoe → 'claude-projects/hayakoe' / 'archived/hayakoe')
 */
export function resolveProjectNames(paths: Iterable<string>): Map<string, string> {
  const unique = Array.from(new Set(paths));
  const depth = new Map<string, number>(unique.map((p) => [p, 1]));
  for (;;) {
    const groups = new Map<string, string[]>();
    for (const p of unique) {
      const n = nameAtDepth(p, depth.get(p)!);
      const g = groups.get(n);
      if (g) g.push(p); else groups.set(n, [p]);
    }
    let changed = false;
    for (const ps of groups.values()) {
      if (ps.length <= 1) continue;
      for (const p of ps) {
        const maxDepth = p.split('/').filter(Boolean).length;
        const d = depth.get(p)!;
        if (d < maxDepth) { depth.set(p, d + 1); changed = true; }
      }
    }
    if (!changed) break;
  }
  return new Map(unique.map((p) => [p, nameAtDepth(p, depth.get(p)!)]));
}
