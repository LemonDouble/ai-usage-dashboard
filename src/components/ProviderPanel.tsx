'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { UsageSummary, ModelUsage, SessionUsage, TokenUsage } from '@/types';
import { ProviderInfo } from '@/lib/providers';
import { formatCost, formatKRW } from '@/lib/format';
import { modelColor, seriesColor, DS } from '@/lib/chartPalette';
import { useExchangeRate, useSubscriptionUsd } from '@/lib/settings';
import { useUnitMode } from '@/lib/unitMode';
import { KpiCard } from '@/components/KpiCard';
import { UsageTrendChart } from '@/components/charts/UsageTrendChart';
import { ModelPieChart } from '@/components/charts/ModelPieChart';
import { ProjectPieChart, ProjectUsage } from '@/components/charts/ProjectPieChart';

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const REFRESH_MS = 30_000;
const TOP_PROJECT_COUNT = 8;
// 세션 기록이 정리되어 작업 폴더를 알 수 없는 사용량 (예: 오래된 Codex 이미지)
const UNKNOWN_PROJECT_NAME = '프로젝트 정보 없음';

type ChartMode = 'cost' | 'tokens' | 'cumulative';

function projectDistribution(sessions: SessionUsage[]): ProjectUsage[] {
  const costMap = new Map<string, number>();
  for (const session of sessions) {
    const name = session.projectName || UNKNOWN_PROJECT_NAME;
    costMap.set(name, (costMap.get(name) ?? 0) + session.totalCost);
  }
  const sorted = Array.from(costMap.entries()).sort(([, a], [, b]) => b - a);
  const grandTotal = sorted.reduce((sum, [, cost]) => sum + cost, 0) || 1;
  // SERIES_COLORS는 검증된 8색 고정 — 순환 배정하지 않고 초과분은 '기타'로 접음
  const top = sorted.slice(0, TOP_PROJECT_COUNT);
  const rest = sorted.slice(TOP_PROJECT_COUNT);
  const items: ProjectUsage[] = top.map(([projectName, totalCost], index) => ({
    projectName,
    totalCost,
    percentage: (totalCost / grandTotal) * 100,
    color: seriesColor(index),
  }));
  if (rest.length > 0) {
    const restCost = rest.reduce((sum, [, cost]) => sum + cost, 0);
    items.push({ projectName: `기타 (${rest.length}개)`, totalCost: restCost, percentage: (restCost / grandTotal) * 100, color: DS.warmGrayDark });
  }
  return items;
}

function Legend({ items }: { items: { name: string; color: string; percentage: number }[] }) {
  return (
    <div className="flex flex-col gap-1 overflow-auto text-xs shrink-0">
      {items.map((item) => (
        <div key={item.name} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: item.color }} />
          <span className="text-foreground" title={item.name}>{item.name}</span>
          <span className="text-muted-foreground/70 shrink-0 font-mono ml-auto pl-2">{item.percentage.toFixed(0)}%</span>
        </div>
      ))}
    </div>
  );
}

function monthEndMultiple(thisMonthCost: number, subscriptionUsd: number): string {
  const now = new Date();
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return ((thisMonthCost / subscriptionUsd / now.getDate()) * daysInMonth).toFixed(1);
}

export function ProviderPanel({ provider, onUpdated }: { provider: ProviderInfo; onUpdated: () => void }) {
  const [exchangeRate] = useExchangeRate();
  const [subscriptionUsd] = useSubscriptionUsd(provider.id);
  const { fmt } = useUnitMode();
  const [chartMode, setChartMode] = useState<ChartMode>('cost');

  const { data, error } = useSWR<UsageSummary>(`/api/usage?provider=${provider.id}`, fetcher, {
    refreshInterval: REFRESH_MS,
    onSuccess: onUpdated,
  });
  const { data: models } = useSWR<ModelUsage[]>(`/api/models?provider=${provider.id}`, fetcher, { refreshInterval: REFRESH_MS });
  const { data: sessions } = useSWR<SessionUsage[]>(
    provider.hasProjects ? `/api/sessions?provider=${provider.id}` : null,
    fetcher,
    { refreshInterval: REFRESH_MS },
  );

  if (error) {
    return <div className="flex-1 flex items-center justify-center text-sm text-destructive">{provider.label} 사용 기록을 불러오지 못했습니다.</div>;
  }
  if (!data) {
    return <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">{provider.label} 사용 기록을 읽는 중…</div>;
  }

  const tokensAndImages = (usage: TokenUsage) =>
    usage.imageCount > 0 ? `${fmt(usage.totalTokens)} 토큰 · 이미지 ${usage.imageCount.toLocaleString()}장` : `${fmt(usage.totalTokens)} 토큰`;
  const modelItems = (models ?? []).map((model) => ({ name: model.model, color: modelColor(model.model), percentage: model.percentage }));
  const projectData = projectDistribution(sessions ?? []);

  return (
    <div className="flex-1 flex flex-col gap-3 min-h-0">
      {data.unknownModels.length > 0 && (
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-primary/40 bg-primary/10 text-xs">
          <span aria-hidden>⚠️</span>
          <span className="text-foreground">
            <span className="font-semibold">단가 미등록 모델:</span>{' '}
            {data.unknownModels.map((unknown) => `${unknown.model} (${unknown.records.toLocaleString()}건, 추정 ${formatCost(unknown.estimatedCost)})`).join(', ')}
            {' '}— 폴백 단가로 추정 중입니다. <code className="font-mono text-foreground/80">src/lib/usage/{provider.id}.ts</code>의 단가표에 추가하세요.
          </span>
        </div>
      )}

      <div className="grid grid-cols-4 gap-2">
        <KpiCard title="오늘 비용" value={formatCost(data.today.totalCost)} krw={formatKRW(data.today.totalCost, exchangeRate)} sub={tokensAndImages(data.today)} accent="primary" />
        <KpiCard title="이번 달 비용" value={formatCost(data.thisMonth.totalCost)} krw={formatKRW(data.thisMonth.totalCost, exchangeRate)} sub={tokensAndImages(data.thisMonth)} accent="primary" />
        <KpiCard title="누적 비용" value={formatCost(data.allTime.totalCost)} krw={formatKRW(data.allTime.totalCost, exchangeRate)} sub={tokensAndImages(data.allTime)} />
        <KpiCard
          title="구독 가치 (이번 달)"
          value={`${(data.thisMonth.totalCost / subscriptionUsd).toFixed(1)}배`}
          sub={`월말 예상 ${monthEndMultiple(data.thisMonth.totalCost, subscriptionUsd)}배 · 구독 $${subscriptionUsd}/월 대비`}
          accent="secondary"
        />
      </div>

      <div className="flex-1 grid grid-cols-2 gap-3 min-h-0">
        <div className="bg-card border border-border rounded-xl p-3 flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-2 shrink-0">
            <span className="text-xs font-semibold text-foreground">사용량 추세</span>
            <div className="flex gap-1">
              {(['cost', 'tokens', 'cumulative'] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setChartMode(mode)}
                  className={`text-xs font-medium px-2 py-0.5 rounded-md transition-colors ${
                    chartMode === mode ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                >
                  {mode === 'cost' ? '비용' : mode === 'tokens' ? '토큰' : '누적'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 min-h-0">
            <UsageTrendChart provider={provider.id} mode={chartMode} />
          </div>
        </div>

        <div className={`grid gap-3 min-h-0 ${provider.hasProjects ? 'grid-rows-2' : 'grid-rows-1'}`}>
          <div className="bg-card border border-border rounded-xl p-3 flex flex-col min-h-0">
            <div className="flex items-baseline gap-2 shrink-0 mb-2">
              <span className="text-xs font-semibold text-foreground">모델별 사용 분포</span>
              <span className="text-xs text-muted-foreground/70">{formatCost((models ?? []).reduce((sum, model) => sum + model.usage.totalCost, 0))}</span>
            </div>
            <div className="flex gap-2 flex-1 min-h-0">
              <div className="flex-1 min-w-0 min-h-0">
                <ModelPieChart data={models ?? []} />
              </div>
              <Legend items={modelItems} />
            </div>
          </div>

          {provider.hasProjects && (
            <div className="bg-card border border-border rounded-xl p-3 flex flex-col min-h-0">
              <div className="flex items-baseline gap-2 shrink-0 mb-2">
                <span className="text-xs font-semibold text-foreground">프로젝트별 사용 분포</span>
                <span className="text-xs text-muted-foreground/70">상위 {TOP_PROJECT_COUNT}개 · {formatCost(projectData.reduce((sum, project) => sum + project.totalCost, 0))}</span>
              </div>
              <div className="flex gap-2 flex-1 min-h-0">
                <div className="flex-1 min-w-0 min-h-0">
                  <ProjectPieChart data={projectData} />
                </div>
                <Legend items={projectData.map((project, index) => ({ name: project.projectName, color: project.color ?? seriesColor(index), percentage: project.percentage }))} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
