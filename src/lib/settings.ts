'use client';

import { Provider } from '@/types';
import { PROVIDERS } from '@/lib/providers';
import { useStoredPositiveNumber } from '@/lib/useStoredValue';

// 환율·Claude 구독료 키는 저장된 설정을 유지하려고 이전 이름(claude-dashboard)을 그대로 씁니다.
const EXCHANGE_RATE_KEY = 'claude-dashboard-exchange-rate';
const DEFAULT_EXCHANGE_RATE = 1480;
const SUBSCRIPTION_KEYS: Record<Provider, string> = {
  claude: 'claude-dashboard-subscription-usd',
  codex: 'ai-usage-dashboard-subscription-codex-usd',
  antigravity: 'ai-usage-dashboard-subscription-antigravity-usd',
};

export function useExchangeRate() {
  return useStoredPositiveNumber(EXCHANGE_RATE_KEY, DEFAULT_EXCHANGE_RATE);
}

export function useSubscriptionUsd(provider: Provider) {
  const fallback = PROVIDERS.find((item) => item.id === provider)!.defaultSubscriptionUsd;
  return useStoredPositiveNumber(SUBSCRIPTION_KEYS[provider], fallback);
}
