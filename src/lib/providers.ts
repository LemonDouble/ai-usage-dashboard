import { Provider } from '@/types';

export interface ProviderInfo {
  id: Provider;
  label: string;
  /** 구독제라 실제 청구액이 아니라 API 단가로 어림한 금액인지 */
  estimatedCost: boolean;
  /** 기록에 작업 폴더가 남아 프로젝트별 분포를 보여 줄 수 있는지 */
  hasProjects: boolean;
  defaultSubscriptionUsd: number;
}

export const PROVIDERS: ProviderInfo[] = [
  { id: 'claude', label: 'Claude', estimatedCost: false, hasProjects: true, defaultSubscriptionUsd: 200 },
  { id: 'codex', label: 'Codex', estimatedCost: true, hasProjects: true, defaultSubscriptionUsd: 20 },
  { id: 'antigravity', label: 'Antigravity', estimatedCost: true, hasProjects: false, defaultSubscriptionUsd: 20 },
];

export function parseProvider(value: string | null): Provider {
  return PROVIDERS.find((provider) => provider.id === value)?.id ?? 'claude';
}
