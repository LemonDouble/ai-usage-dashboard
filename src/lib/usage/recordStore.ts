import fs from 'fs';
import path from 'path';
import os from 'os';
import { ParsedRecord, resolveProjectNames } from './records';

// 1) 파일별 파싱 결과를 파일 시그니처(기본: mtime + size) 키로 메모리에 보관
// 2) 파일이 바뀔 때마다 version을 올려 aggregate 함수들이 버전 키로 메모이즈
// 3) DATA_DIR에 디바운스 저장 → 서버 재시작 후 콜드 스타트 제거
// 4) 원본 파일이 지워져도 파싱 결과는 계속 보관 → 용량이 큰 원본을 정리해도 사용 기록 유지

export interface RecordSource {
  /** DATA_DIR에 저장할 파일 이름 */
  name: string;
  /** 단가표가 바뀌면 올려서 원본이 남아 있는 파일을 다시 파싱. 원본이 없는 기록은 저장 당시 비용을 유지 */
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

const DATA_DIR = process.env.DATA_DIR || path.join(os.homedir(), '.local/share/ai-usage-dashboard');
const DISK_SAVE_DELAY_MS = 5_000;
const OUTDATED_SIGNATURE = '';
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
  const recordsFile = path.join(DATA_DIR, `${source.name}.json`);
  const signatureOf = source.fileSignature ?? defaultSignature;
  let mergedCache: ParsedRecord[] | null = null;
  let recordsVersion = 0;
  let diskLoaded = false;
  let inflight: Promise<ParsedRecord[]> | null = null;
  let saveTimer: NodeJS.Timeout | null = null;

  function loadSavedRecords(): void {
    try {
      if (!fs.existsSync(recordsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(recordsFile, 'utf8'));
      const isOutdated = parsed.version !== source.cacheVersion;
      for (const [file, entry] of parsed.entries as Array<[string, { signature: string; records: Array<Omit<ParsedRecord, 'timestamp'> & { timestamp: string }> }]>) {
        const records = entry.records.map((record) => ({ ...record, timestamp: new Date(record.timestamp) }));
        fileCache.set(file, { signature: isOutdated ? OUTDATED_SIGNATURE : entry.signature, records });
      }
    } catch (error) {
      // 원본이 이미 지워진 기록은 이 파일에만 있으므로, 다음 저장이 덮어쓰지 않게 옮겨 둡니다.
      console.error(`Failed to load ${recordsFile}:`, error);
      fileCache.clear();
      fs.renameSync(recordsFile, `${recordsFile}.broken-${Date.now()}`);
    }
  }

  function scheduleDiskSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      try {
        await fs.promises.mkdir(DATA_DIR, { recursive: true });
        const payload = JSON.stringify({ version: source.cacheVersion, entries: Array.from(fileCache.entries()) });
        const tmp = recordsFile + '.tmp';
        await fs.promises.writeFile(tmp, payload);
        await fs.promises.rename(tmp, recordsFile);
      } catch (error) {
        console.error(`Failed to save ${recordsFile}:`, error);
      }
    }, DISK_SAVE_DELAY_MS);
  }

  async function refresh(): Promise<ParsedRecord[]> {
    if (!diskLoaded) {
      loadSavedRecords();
      diskLoaded = true;
    }

    const files = await source.findFiles();
    let dirty = false;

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
