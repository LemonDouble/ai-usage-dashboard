'use client';

import { useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Settings, X } from 'lucide-react';
import { Provider } from '@/types';
import { PROVIDERS } from '@/lib/providers';
import { useExchangeRate, useSubscriptionUsd } from '@/lib/settings';
import { useUnitMode } from '@/lib/unitMode';

function NumberSetting({ label, value, prefix, suffix, onCommit }: {
  label: string;
  value: number;
  prefix: string;
  suffix: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const parsed = parseInt(draft, 10);
    if (parsed > 0) onCommit(parsed);
    else setDraft(String(value));
  };
  return (
    <label className="flex items-center justify-between gap-3 text-xs">
      <span className="text-foreground/80">{label}</span>
      <span className="flex items-center gap-1 text-muted-foreground">
        {prefix}
        <input
          type="number"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => { if (event.key === 'Enter') commit(); }}
          className="w-24 bg-muted border border-border rounded-md px-1.5 py-1 text-foreground text-right font-mono focus:outline-none focus:border-primary"
        />
        {suffix}
      </span>
    </label>
  );
}

function SubscriptionSetting({ provider, label }: { provider: Provider; label: string }) {
  const [subscriptionUsd, setSubscriptionUsd] = useSubscriptionUsd(provider);
  return <NumberSetting label={label} value={subscriptionUsd} prefix="$" suffix="/월" onCommit={setSubscriptionUsd} />;
}

export function SettingsDialog() {
  const [exchangeRate, setExchangeRate] = useExchangeRate();
  const { mode, toggle } = useUnitMode();

  const unitButtonClass = (active: boolean) =>
    `text-xs font-medium px-2 py-0.5 rounded-md transition-colors ${
      active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
    }`;

  return (
    <Dialog.Root>
      <Dialog.Trigger
        className="text-foreground/70 hover:text-foreground p-1 rounded-md hover:bg-muted transition-colors"
        title="설정"
      >
        <Settings className="size-4" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-black/60" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[340px] bg-card border border-border rounded-xl p-4 flex flex-col gap-4 shadow-lg">
          <div className="flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-foreground">설정</Dialog.Title>
            <Dialog.Close className="text-muted-foreground hover:text-foreground p-1 rounded-md hover:bg-muted" title="닫기">
              <X className="size-4" />
            </Dialog.Close>
          </div>

          <section className="flex flex-col gap-2">
            <div className="text-xs font-medium text-muted-foreground">표시</div>
            <NumberSetting label="환율" value={exchangeRate} prefix="₩" suffix="/$" onCommit={setExchangeRate} />
            <div className="flex items-center justify-between text-xs">
              <span className="text-foreground/80">토큰 단위</span>
              <span className="flex gap-1">
                <button onClick={() => mode !== 'kr' && toggle()} className={unitButtonClass(mode === 'kr')}>만/억</button>
                <button onClick={() => mode !== 'en' && toggle()} className={unitButtonClass(mode === 'en')}>K/M</button>
              </span>
            </div>
          </section>

          <section className="flex flex-col gap-2">
            <div className="text-xs font-medium text-muted-foreground">월 구독료 (구독 가치 계산용)</div>
            {PROVIDERS.map((provider) => (
              <SubscriptionSetting key={provider.id} provider={provider.id} label={provider.label} />
            ))}
          </section>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
