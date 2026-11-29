export type Provider = 'claude' | 'codex' | 'antigravity';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  totalCost: number;
  /** 생성한 이미지 수 (Codex 이미지 생성만 해당) */
  imageCount: number;
}

export interface SessionUsage extends TokenUsage {
  sessionId: string;
  projectName: string;
  lastActivity: string;
}

export type Granularity = 'hour' | 'day' | 'week' | 'month';
export type BucketPeriod = '24h' | '7d' | '30d' | '90d' | 'all';

export interface BucketUsage extends TokenUsage {
  /** hour: "YYYY-MM-DD HH" · day/week(월요일 시작): "YYYY-MM-DD" · month: "YYYY-MM" */
  bucket: string;
  modelBreakdown: Record<string, TokenUsage>;
}

export interface UnknownModelUsage {
  model: string;
  records: number;
  /** 서비스별 폴백 단가로 계산한 추정치 */
  estimatedCost: number;
}

export interface UsageSummary {
  today: TokenUsage;
  thisMonth: TokenUsage;
  allTime: TokenUsage;
  /** 단가 미등록 모델 목록 — 비어 있지 않으면 UI에서 경고 배너 표시 */
  unknownModels: UnknownModelUsage[];
}

export interface ModelUsage {
  model: string;
  family: string;
  usage: TokenUsage;
  percentage: number;
}

export interface RateLimitWindow {
  utilization: number; // 0-100
  resetsAt: string | null; // ISO 8601
}

export interface RateLimitWindows {
  fiveHour: RateLimitWindow | null;
  weekly: RateLimitWindow | null;
}

export interface ProviderRateLimits extends RateLimitWindows {
  name: string;
  /** 값을 마지막으로 받아 온 시각(ISO 8601). null이면 조회 실패 */
  observedAt: string | null;
}
