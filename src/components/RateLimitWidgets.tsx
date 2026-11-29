'use client';

import useSWR from 'swr';
import { ProviderRateLimits, RateLimitWindow } from '@/types';

const fetcher = (url: string) => fetch(url).then((r) => r.json());

function formatResetCountdown(iso: string | null): string {
  if (!iso) return '초기화 시간 미정';
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return '곧 초기화';
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}일 ${h % 24}시간 후 초기화`;
  if (h > 0) return `${h}시간 ${m}분 후 초기화`;
  return `${m}분 후 초기화`;
}

function barColor(pct: number): string {
  if (pct >= 80) return 'bg-destructive';
  if (pct >= 50) return 'bg-secondary';
  return 'bg-primary';
}

function accentBorder(pct: number): string {
  if (pct >= 80) return 'border-l-destructive';
  if (pct >= 50) return 'border-l-secondary';
  return 'border-l-primary';
}

function WindowRow({ label, window }: { label: string; window: RateLimitWindow | null }) {
  if (!window) {
    return (
      <div className="flex items-baseline justify-between text-xs text-muted-foreground/70">
        <span>{label}</span>
        <span className="font-mono">–</span>
      </div>
    );
  }
  const pct = Math.round(window.utilization);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-sm font-semibold font-mono text-foreground leading-none">{pct}%</span>
      </div>
      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
        <div className={`h-full ${barColor(pct)} transition-all`} style={{ width: `${Math.min(pct, 100)}%` }} />
      </div>
      <div className="text-xs text-muted-foreground/70 font-mono">{formatResetCountdown(window.resetsAt)}</div>
    </div>
  );
}

// 이번 주기에 한 번도 쓰지 않은 한도는 초기화 시각이 없습니다 (키오스크 위젯과 같은 기준).
function isUnused(window: RateLimitWindow | null): boolean {
  return !window || (window.utilization === 0 && window.resetsAt === null);
}

function ProviderCard({ provider }: { provider: ProviderRateLimits }) {
  const highestPct = Math.max(provider.fiveHour?.utilization ?? 0, provider.weekly?.utilization ?? 0);
  const dimmed = provider.observedAt !== null && isUnused(provider.fiveHour) && isUnused(provider.weekly);
  return (
    <div className={`bg-card border border-border border-l-2 ${accentBorder(highestPct)} rounded-xl p-3 flex flex-col gap-2 ${dimmed ? 'opacity-50' : ''}`}>
      <span className="text-xs font-semibold text-foreground">{provider.name}</span>
      {provider.observedAt ? (
        <>
          <WindowRow label="5시간 한도" window={provider.fiveHour} />
          <WindowRow label="주간 한도" window={provider.weekly} />
        </>
      ) : (
        <span className="text-xs text-muted-foreground">사용 한도를 불러올 수 없습니다.</span>
      )}
    </div>
  );
}

export function RateLimitWidgets() {
  const { data, isLoading } = useSWR<ProviderRateLimits[]>('/api/rate-limits', fetcher, {
    refreshInterval: 60_000,
  });

  if (isLoading || !data) {
    return (
      <div className="bg-card border border-border rounded-xl p-3 text-xs text-muted-foreground">
        {isLoading ? '사용 한도 불러오는 중…' : '사용 한도를 불러올 수 없습니다.'}
      </div>
    );
  }

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
      {data.map((provider) => (
        <ProviderCard key={provider.name} provider={provider} />
      ))}
    </div>
  );
}
