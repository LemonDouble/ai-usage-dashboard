const STALE_LIMIT_MS = 60 * 60_000;

export interface Observed<T> {
  data: T;
  observedAt: number;
}

/**
 * 마지막 성공 값을 즉시 돌려주고, refreshMs가 지났으면 백그라운드에서 다시 조회합니다.
 * 성공 값이 한 번도 없을 때만 조회를 기다리며, 1시간보다 오래된 값은 버립니다.
 */
export function cachedSource<T>(load: () => Promise<T | null>, refreshMs: number) {
  let lastSuccess: Observed<T> | null = null;
  let lastAttemptAt = 0;
  let inflight: Promise<void> | null = null;

  function refresh(): Promise<void> {
    lastAttemptAt = Date.now();
    inflight = load()
      .then((data) => {
        if (data) lastSuccess = { data, observedAt: Date.now() };
      })
      .catch(() => {})
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return async (): Promise<Observed<T> | null> => {
    if (!inflight && Date.now() - lastAttemptAt >= refreshMs) refresh();
    if (!lastSuccess && inflight) await inflight;
    if (lastSuccess && Date.now() - lastSuccess.observedAt > STALE_LIMIT_MS) return null;
    return lastSuccess;
  };
}
