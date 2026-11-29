import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { RateLimitWindow, RateLimitWindows } from '@/types';
import { cachedSource } from './cachedSource';

// agy /usage는 화면을 띄우는 데 몇 초가 걸리므로 다른 서비스보다 드물게 조회합니다.
const REFRESH_MS = 5 * 60_000;
const STARTUP_TIMEOUT_MS = 15_000;
const STARTUP_QUIET_MS = 1_500;
const TOTAL_TIMEOUT_MS = 45_000;
const POLL_MS = 200;
const LOG_FILE = path.join(os.tmpdir(), 'ai-usage-dashboard-agy.log');

const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]/g;
const SCREEN_COMPLETE_PATTERN = /CLAUDE AND GPT MODELS[\s\S]*Five Hour Limit Remaining[\s\S]*(Refreshes in|Quota available)/;
const SCREEN_TOKEN_PATTERN =
  /(GEMINI MODELS|CLAUDE AND GPT MODELS)|(Weekly|Five Hour) Limit Remaining|([\d.]+)%|Refreshes in ((?:\d+[dhms] ?)+)|Quota available/g;
const DURATION_UNIT_MS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };

export interface AntigravityRateLimits {
  gemini: RateLimitWindows | null;
  claudeAndGpt: RateLimitWindows | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// agy는 신뢰한 작업 폴더에서 실행해야 확인 프롬프트 없이 바로 입력을 받습니다.
async function findTrustedWorkspace(): Promise<string | null> {
  try {
    const settingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    for (const workspace of settings?.trustedWorkspaces ?? []) {
      const stat = await fs.stat(workspace).catch(() => null);
      if (stat?.isDirectory()) return workspace;
    }
    return null;
  } catch {
    return null;
  }
}

/** agy를 가상 터미널(script)에서 띄워 /usage를 입력하고, 그 뒤에 그려진 화면 텍스트를 돌려줍니다. */
async function readUsageScreen(): Promise<string | null> {
  const workspace = await findTrustedWorkspace();
  if (!workspace) return null;

  const startedAt = Date.now();
  const agy = spawn('script', ['-qfec', `stty cols 120 rows 50; exec agy --log-file ${LOG_FILE}`, '/dev/null'], {
    cwd: workspace,
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let output = '';
  let lastOutputAt = Date.now();
  let exited = false;
  agy.stdout.on('data', (chunk) => {
    output += chunk;
    lastOutputAt = Date.now();
  });
  agy.on('error', () => { exited = true; });
  agy.on('exit', () => { exited = true; });

  try {
    while (!exited && Date.now() - startedAt < STARTUP_TIMEOUT_MS) {
      if (output.length > 0 && Date.now() - lastOutputAt > STARTUP_QUIET_MS) break;
      await sleep(POLL_MS);
    }
    const usageStart = output.length;
    agy.stdin.write('/usage');
    await sleep(500);
    agy.stdin.write('\r');

    while (!exited && Date.now() - startedAt < TOTAL_TIMEOUT_MS) {
      const screen = output.slice(usageStart).replace(ANSI_PATTERN, '');
      if (SCREEN_COMPLETE_PATTERN.test(screen)) return screen;
      await sleep(POLL_MS);
    }
    return null;
  } finally {
    if (agy.pid && !exited) process.kill(-agy.pid, 'SIGKILL');
  }
}

function parseDurationMs(text: string): number {
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+)([dhms])/g)) total += Number(amount) * DURATION_UNIT_MS[unit];
  return total;
}

function parseUsageScreen(screen: string): AntigravityRateLimits | null {
  const groups: Record<string, RateLimitWindows> = {};
  let currentGroup: RateLimitWindows | null = null;
  let currentWindowKey: keyof RateLimitWindows | null = null;
  let lastWindow: RateLimitWindow | null = null;

  for (const [, groupName, windowName, remainingPercent, refreshIn] of screen.matchAll(SCREEN_TOKEN_PATTERN)) {
    if (groupName) {
      currentGroup = groups[groupName] = { fiveHour: null, weekly: null };
      currentWindowKey = null;
    } else if (windowName) {
      currentWindowKey = windowName === 'Weekly' ? 'weekly' : 'fiveHour';
    } else if (remainingPercent && currentGroup && currentWindowKey) {
      lastWindow = { utilization: Math.round((100 - Number(remainingPercent)) * 100) / 100, resetsAt: null };
      currentGroup[currentWindowKey] = lastWindow;
      currentWindowKey = null;
    } else if (refreshIn && lastWindow) {
      lastWindow.resetsAt = new Date(Date.now() + parseDurationMs(refreshIn)).toISOString();
      lastWindow = null;
    }
  }

  const gemini = groups['GEMINI MODELS'] ?? null;
  const claudeAndGpt = groups['CLAUDE AND GPT MODELS'] ?? null;
  return gemini || claudeAndGpt ? { gemini, claudeAndGpt } : null;
}

export const getAntigravityRateLimits = cachedSource(async () => {
  const screen = await readUsageScreen();
  return screen ? parseUsageScreen(screen) : null;
}, REFRESH_MS);
