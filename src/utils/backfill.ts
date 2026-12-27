import dayjs from 'dayjs';
import { normalizeDocPath, sql } from '@/api/api';
import type { PeriodicNoteKind } from '@/api/daily-note';
import { ambiguousWeekPath, periodForDate, resolvePath, type PeriodSettings } from './periodicPaths';
import { startOfWeek } from './weekNum';

interface DocumentRow {
  id: string;
  hpath: string;
  names: string | null;
}

export interface BackfillEntry {
  id: string;
  path: string;
  kind: PeriodicNoteKind;
  key: string;
}

export interface BackfillPlan {
  entries: BackfillEntry[];
  skipped: number;
}

async function readDocuments(notebook: string): Promise<DocumentRow[]> {
  const docs: DocumentRow[] = [];
  const pageSize = 256;
  let cursor = '';
  for (;;) {
    // Page documents, not joined rows. A document with unrelated attributes
    // still needs to be included, as does one with several calendar attributes.
    const page = await sql<DocumentRow>(`
      SELECT b.id, b.hpath, group_concat(a.name) AS names FROM blocks b
      LEFT JOIN attributes a ON a.block_id = b.id AND a.name LIKE 'custom-calendar-%'
      WHERE b.type='d' AND b.box='${notebook.replace(/'/g, "''")}' AND b.id > '${cursor.replace(/'/g, "''")}'
      GROUP BY b.id ORDER BY b.id LIMIT ${pageSize}`);
    docs.push(...page);
    if (page.length < pageSize) return docs;
    const last = page[page.length - 1].id;
    if (!last || last <= cursor) throw new Error('Calendar scan failed to advance');
    cursor = last;
  }
}

// All locally rendered expressions vary only in their numeric parts. A
// custom Sprig tag can return arbitrary text, so only use the outer literals.
// The final match below still requires the exact, fully rendered path.
function candidateFilter(config: PeriodSettings) {
  const shape = (path: string) => path.replace(/\d+/g, '#');
  const sample = shape(normalizeDocPath(periodForDate(config, dayjs()).paths[0]));
  const first = sample.indexOf('{{');
  if (first < 0) return (path: string) => shape(path) === sample;
  const prefix = sample.slice(0, first).replace(/[\s/]+$/, '');
  const suffix = sample.slice(sample.lastIndexOf('}}') + 2).trimStart();
  return (path: string) => {
    const normalized = shape(path);
    return normalized.startsWith(prefix) && normalized.endsWith(suffix);
  };
}

function* datesToCheck(config: PeriodSettings, paths: Iterable<string>) {
  const years = new Set<number>();
  const now = dayjs();
  for (let year = 2025; year <= now.year(); year++) years.add(year);
  // Older documents only qualify after an exact round trip through the user's
  // path template. A date-like substring alone never authorizes a write.
  for (const path of paths) {
    for (const match of path.matchAll(/(?:19|20)\d{2}/g)) {
      const year = Number(match[0]);
      if (year < 2025) years.add(year);
    }
  }

  for (const year of years) {
    let date = dayjs(`${year}-01-01`);
    if (config.kind === 'weekly') date = startOfWeek(date, config.weekStart);
    const last = year === now.year() ? now : dayjs(`${year}-12-31`);
    const unit = config.kind === 'weekly' ? 'week' : config.kind === 'monthly' ? 'month' : 'year';
    while (!date.isAfter(last, 'day')) {
      yield date;
      // On the first of the month or year an ISO weekday can still fall in
      // the preceding period. The seventh always has its weekday in this one.
      if (config.kind !== 'weekly' && config.pattern.includes('ISOWeekDate')) {
        yield date.add(6, 'day');
      }
      date = date.add(1, unit);
    }
  }
}

async function matchPaths(config: PeriodSettings, docs: DocumentRow[], plan: BackfillPlan) {
  const candidate = candidateFilter(config);
  const kindPrefix = `custom-calendar-${config.kind}-`;
  const assigned = new Set<string>();
  const paths = new Map<string, DocumentRow[]>();
  let hasUntagged = false;
  for (const doc of docs) {
    const names = doc.names?.split(',').filter(name => name.startsWith(kindPrefix)) || [];
    for (const name of names) assigned.add(name.slice(kindPrefix.length));
    if (!doc.hpath || !candidate(doc.hpath)) continue;
    if (!names.length) hasUntagged = true;
    const matches = paths.get(doc.hpath) || [];
    matches.push(doc);
    paths.set(doc.hpath, matches);
  }
  if (!hasUntagged) return;

  const keysByPath = new Map<string, Set<string>>();
  const pathsByKey = new Map<string, Set<string>>();
  const ambiguous = new Set<string>();
  const rendered = new Map<string, string>();
  for (const date of datesToCheck(config, paths.keys())) {
    const period = periodForDate(config, date);
    for (const pattern of period.paths) {
      const path = await resolvePath(pattern, rendered);
      if (!paths.has(path)) continue;
      if (config.kind === 'weekly' && await ambiguousWeekPath(period, path, rendered)) ambiguous.add(path);
      const keys = keysByPath.get(path) || new Set<string>();
      keys.add(period.key);
      keysByPath.set(path, keys);
      const matches = pathsByKey.get(period.key) || new Set<string>();
      matches.add(path);
      pathsByKey.set(period.key, matches);
    }
  }

  for (const [path, keys] of keysByPath) {
    const documents = paths.get(path)!;
    const [key] = keys;
    for (const doc of documents) {
      if (doc.names?.split(',').some(name => name.startsWith(kindPrefix))) continue;
      if (ambiguous.has(path) || documents.length > 1 || keys.size > 1 || pathsByKey.get(key)!.size > 1 || assigned.has(key)) {
        plan.skipped++;
        continue;
      }
      plan.entries.push({ id: doc.id, path, kind: config.kind, key });
    }
  }
}

export async function planBackfill(notebook: string, settings: PeriodSettings[]): Promise<BackfillPlan> {
  const plan: BackfillPlan = { entries: [], skipped: 0 };
  const docs = await readDocuments(notebook);
  for (const config of settings) {
    if (config.pattern) await matchPaths(config, docs, plan);
  }
  return plan;
}
