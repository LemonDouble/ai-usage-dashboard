import fs from 'fs';
import path from 'path';
import os from 'os';
import { ParsedRecord, resolveProjectNames } from './records';

// 1) 파일별 파싱 결과를 파일 시그니처(기본: mtime + size) 키로 메모리에 보관
// 2) 파일이 바뀔 때마다 version을 올려 aggregate 함수들이 버전 키로 메모이즈
// 3) CACHE_DIR에 디바운스 저장 → 서버 재시작 후 콜드 스타트 제거

export interface RecordSource {
  /** 디스크 캐시 파일 이름 */
  name: string;
  /** 단가표나 레코드 형식이 바뀌면 올려서 디스크 캐시를 무효화 */
  cacheVersion: number;
  findFiles(): Promise<string[]>;
  parseFile(file: string): Promise<ParsedRecord[]>;
  /** 파일이 바뀌었는지 판단하는 키. 기본은 mtime + size */
  fileSignature?(file: string): Promise<string>;
  /** 파일별 레코드를 모은 뒤 중복 제거·프로젝트 연결 등 후처리 */
  merge?(records: ParsedRecord[]): ParsedRecord[];
}

export interface RecordStore {
  getRecords(): Promise<ParsedRecord[]>;
  /** 레코드가 바뀔 때마다 올라가는 번호 (집계 결과 메모이즈용) */
  version(): number;
}

interface FileCacheEntry {
  signature: string;
  records: ParsedRecord[];
}

const CACHE_DIR = process.env.CACHE_DIR || path.join(os.tmpdir(), 'ai-usage-dashboard-cache');
const DISK_SAVE_DELAY_MS = 5_000;
// Codex 기록은 이미지 원본까지 담겨 수 GB라서, 한꺼번에 열면 메모리와 파일 핸들이 부족해집니다.
const PARSE_CONCURRENCY = 8;

async function defaultSignature(file: string): Promise<string> {
  const stat = await fs.promises.stat(file);
  return `${stat.mtimeMs}:${stat.size}`;
}

async function forEachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  });
  await Promise.all(workers);
}

export function createRecordStore(source: RecordSource): RecordStore {
  const fileCache = new Map<string, FileCacheEntry>();
  const diskCacheFile = path.join(CACHE_DIR, `${source.name}.json`);
  const signatureOf = source.fileSignature ?? defaultSignature;
  let mergedCache: ParsedRecord[] | null = null;
  let recordsVersion = 0;
  let diskLoaded = false;
  let inflight: Promise<ParsedRecord[]> | null = null;
  let saveTimer: NodeJS.Timeout | null = null;

  function loadDiskCache(): void {
    try {
      if (!fs.existsSync(diskCacheFile)) return;
      const parsed = JSON.parse(fs.readFileSync(diskCacheFile, 'utf8'));
      if (!parsed || parsed.version !== source.cacheVersion || !Array.isArray(parsed.entries)) return;
      for (const [file, entry] of parsed.entries as Array<[string, { signature: string; records: Array<Omit<ParsedRecord, 'timestamp'> & { timestamp: string }> }]>) {
        const records = entry.records.map((record) => ({ ...record, timestamp: new Date(record.timestamp) }));
        fileCache.set(file, { signature: entry.signature, records });
      }
    } catch {
      fileCache.clear();
    }
  }

  function scheduleDiskSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      try {
        await fs.promises.mkdir(CACHE_DIR, { recursive: true });
        const payload = JSON.stringify({ version: source.cacheVersion, entries: Array.from(fileCache.entries()) });
        const tmp = diskCacheFile + '.tmp';
        await fs.promises.writeFile(tmp, payload);
        await fs.promises.rename(tmp, diskCacheFile);
      } catch {}
    }, DISK_SAVE_DELAY_MS);
  }

  async function refresh(): Promise<ParsedRecord[]> {
    if (!diskLoaded) {
      loadDiskCache();
      diskLoaded = true;
    }

    const files = await source.findFiles();
    const currentFiles = new Set(files);
    let dirty = false;

    for (const file of Array.from(fileCache.keys())) {
      if (!currentFiles.has(file)) {
        fileCache.delete(file);
        dirty = true;
      }
    }

    await forEachLimited(files, PARSE_CONCURRENCY, async (file) => {
      try {
        const signature = await signatureOf(file);
        if (fileCache.get(file)?.signature === signature) return;
        fileCache.set(file, { signature, records: await source.parseFile(file) });
        dirty = true;
      } catch {}
    });

    if (!dirty && mergedCache) return mergedCache;

    const all: ParsedRecord[] = [];
    for (const entry of fileCache.values()) all.push(...entry.records);
    const merged = source.merge ? source.merge(all) : all;
    merged.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    // 표시명 확정 — 전체 projectPath를 보고 basename 충돌 시에만 부모 디렉토리를 붙여 구분
    const nameMap = resolveProjectNames(merged.map((record) => record.projectPath).filter(Boolean));
    for (const record of merged) record.projectName = record.projectPath ? nameMap.get(record.projectPath)! : '';

    mergedCache = merged;
    recordsVersion++;
    if (dirty) scheduleDiskSave();
    return merged;
  }

  return {
    getRecords() {
      if (!inflight) inflight = refresh().finally(() => { inflight = null; });
      return inflight;
    },
    version: () => recordsVersion,
  };
}
