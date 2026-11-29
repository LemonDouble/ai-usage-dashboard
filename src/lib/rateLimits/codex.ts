import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { RateLimitWindow, RateLimitWindows } from '@/types';
import { cachedSource } from './cachedSource';

const API_URL = 'https://chatgpt.com/backend-api/wham/usage';
const API_TIMEOUT_MS = 5_000;
const REFRESH_MS = 60_000;
const ONE_DAY_SECONDS = 86_400;

interface UsageWindow {
  used_percent: number;
  limit_window_seconds: number;
  reset_at: number;
}

interface UsageResponse {
  rate_limit?: {
    primary_window?: UsageWindow | null;
    secondary_window?: UsageWindow | null;
  };
}

async function readAuth(): Promise<{ accessToken: string; accountId: string } | null> {
  try {
    const content = await fs.readFile(path.join(os.homedir(), '.codex', 'auth.json'), 'utf8');
    const tokens = JSON.parse(content)?.tokens;
    if (!tokens?.access_token || !tokens?.account_id) return null;
    return { accessToken: tokens.access_token, accountId: tokens.account_id };
  } catch {
    return null;
  }
}

function toWindow(raw: UsageWindow): RateLimitWindow {
  return {
    utilization: raw.used_percent,
    resetsAt: new Date(raw.reset_at * 1000).toISOString(),
  };
}

// Plus는 5시간·주간 창을 모두 주지만 요금제에 따라 주간 창 하나만 오기도 해서, 순서가 아니라 창 길이로 구분합니다.
function parseResponse(data: UsageResponse): RateLimitWindows {
  const windows = [data.rate_limit?.primary_window, data.rate_limit?.secondary_window]
    .filter((window): window is UsageWindow => typeof window?.used_percent === 'number');
  const fiveHour = windows.find((window) => window.limit_window_seconds < ONE_DAY_SECONDS);
  const weekly = windows.find((window) => window.limit_window_seconds >= ONE_DAY_SECONDS);
  return {
    fiveHour: fiveHour ? toWindow(fiveHour) : null,
    weekly: weekly ? toWindow(weekly) : null,
  };
}

export const getCodexRateLimits = cachedSource(async () => {
  const auth = await readAuth();
  if (!auth) return null;
  const response = await fetch(API_URL, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'ai-usage-dashboard/1.0',
      Authorization: `Bearer ${auth.accessToken}`,
      'ChatGPT-Account-Id': auth.accountId,
    },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  return parseResponse(await response.json());
}, REFRESH_MS);
