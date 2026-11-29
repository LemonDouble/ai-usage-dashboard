import { ProviderRateLimits, RateLimitWindows } from '@/types';
import { Observed } from './cachedSource';
import { getClaudeRateLimits } from './claude';
import { getCodexRateLimits } from './codex';
import { getAntigravityRateLimits } from './antigravity';

function toProvider(name: string, observed: Observed<unknown> | null, windows: RateLimitWindows | null | undefined): ProviderRateLimits {
  return {
    name,
    fiveHour: windows?.fiveHour ?? null,
    weekly: windows?.weekly ?? null,
    observedAt: observed && windows ? new Date(observed.observedAt).toISOString() : null,
  };
}

export async function getAllRateLimits(): Promise<ProviderRateLimits[]> {
  const [claude, codex, antigravity] = await Promise.all([
    getClaudeRateLimits(),
    getCodexRateLimits(),
    getAntigravityRateLimits(),
  ]);
  return [
    toProvider('Claude', claude, claude?.data),
    toProvider('Codex', codex, codex?.data),
    toProvider('Antigravity Gemini', antigravity, antigravity?.data.gemini),
    toProvider('Antigravity Claude·GPT', antigravity, antigravity?.data.claudeAndGpt),
  ];
}
