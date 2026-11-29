'use client';

import { useState } from 'react';
import Image from 'next/image';
import { PROVIDERS, parseProvider } from '@/lib/providers';
import { useStoredValue } from '@/lib/useStoredValue';
import { UnitModeProvider } from '@/lib/unitMode';
import { RateLimitWidgets } from '@/components/RateLimitWidgets';
import { ProviderPanel } from '@/components/ProviderPanel';
import { SettingsDialog } from '@/components/SettingsDialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

const SELECTED_TAB_KEY = 'ai-usage-dashboard-tab';
// 다른 토글(비용/토큰/누적 등)과 같이 선택된 탭을 프라이머리로 표시. shadcn 탭의 다크 모드 선택 스타일도 덮어씀
const SELECTED_TAB_CLASS =
  'px-3 data-active:bg-primary data-active:text-primary-foreground dark:data-active:bg-primary dark:data-active:text-primary-foreground dark:data-active:border-transparent';

function LastUpdated({ ts }: { ts: number }) {
  return (
    <span className="text-foreground/70 text-xs">
      <span className="opacity-60">갱신 </span>
      {new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
    </span>
  );
}

export default function Dashboard() {
  return (
    <UnitModeProvider>
      <DashboardInner />
    </UnitModeProvider>
  );
}

function DashboardInner() {
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [storedTab, setStoredTab] = useStoredValue(SELECTED_TAB_KEY, 'claude');
  const selected = PROVIDERS.find((provider) => provider.id === parseProvider(storedTab))!;

  return (
    <div className="h-screen bg-background text-foreground flex flex-col overflow-hidden">
      <header className="flex items-center justify-between px-4 py-2 border-b border-border shrink-0">
        <div className="flex items-center gap-3">
          <Image src="/lemon_logo.webp" alt="logo" width={28} height={28} className="rounded-full" />
          <span className="font-heading font-bold text-sm tracking-tight text-foreground">AI 사용량 대시보드</span>
        </div>
        <div className="flex items-center gap-2.5">
          {lastUpdated && <LastUpdated ts={lastUpdated} />}
          <SettingsDialog />
        </div>
      </header>

      <main className="flex-1 overflow-hidden p-3 flex flex-col gap-3">
        <section className="shrink-0">
          <RateLimitWidgets />
        </section>

        <Tabs value={selected.id} onValueChange={(value) => setStoredTab(String(value))} className="flex-1 min-h-0">
          <div className="flex items-center justify-between shrink-0">
            <TabsList>
              {PROVIDERS.map((provider) => (
                <TabsTrigger key={provider.id} value={provider.id} className={SELECTED_TAB_CLASS}>{provider.label}</TabsTrigger>
              ))}
            </TabsList>
            {selected.estimatedCost && (
              <span className="text-xs text-muted-foreground/70">
                구독으로 쓴 사용량을 API 단가로 환산한 어림값입니다.
              </span>
            )}
          </div>
          {PROVIDERS.map((provider) => (
            <TabsContent key={provider.id} value={provider.id} className="flex flex-col min-h-0">
              <ProviderPanel provider={provider} onUpdated={() => setLastUpdated(Date.now())} />
            </TabsContent>
          ))}
        </Tabs>
      </main>
    </div>
  );
}
