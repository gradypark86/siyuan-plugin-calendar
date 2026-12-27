import dayjs from 'dayjs';
import * as api from '@/api/api';
import { claimPeriod, createNativeDailyNote, periodAttrState, setCustomDNAttr, type PeriodicNoteKind } from '@/api/daily-note';
import {
  weeklyEnabled,
  weeklyPath,
  weeklyTemplatePath,
  monthlyEnabled,
  monthlyPath,
  monthlyTemplatePath,
  yearlyEnabled,
  yearlyPath,
  yearlyTemplatePath,
  weekStart,
  effectiveWeekRule,
  autoCreateWeekly,
} from '@/hooks/useSiYuan';
import { AmbiguousWeekError, ambiguousWeekPath, periodForDate, resolvePath, type Period, type PeriodSettings } from './periodicPaths';
import { planBackfill, type BackfillPlan } from './backfill';
import { applyTemplate, applyTemplateIfDocEmpty, reconcileNativeTemplate } from './noteTemplate';

export type { PeriodicNoteKind } from '@/api/daily-note';

export interface RecentPeriodicNote {
  id: string;
  title: string;
  kind: PeriodicNoteKind;
  key: string;
  created: string;
  updated: string;
}

function normalizeQueryLimit(limit: number, fallback = 12): number {
  const value = Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.max(1, Math.min(24, value || fallback));
}

function getDocumentTitle(content: unknown, hpath: unknown, id: string): string {
  const contentTitle = String(content || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (contentTitle) return contentTitle.slice(0, 160);

  const path = String(hpath || '').replace(/[\\/]+$/, '');
  const pathTitle = path.split(/[\\/]/).filter(Boolean).pop()?.trim();
  return (pathTitle || id).slice(0, 160);
}

/**
 * Read recent periodic-note documents identified by Calendar's attributes.
 *
 * This intentionally does not perform path rendering or legacy path scans.
 * The method is used by the optional home-widget integration, whose provider
 * must return a small read-only snapshot quickly. Historical notes without
 * attributes are handled by the existing Backfill Attributes action.
 */
export async function queryRecentPeriodicNotes(notebookId: NotebookId, limit = 12): Promise<RecentPeriodicNote[]> {
  const safeNotebookId = String(notebookId || '').replace(/'/g, "''");
  if (!safeNotebookId) return [];

  const resultLimit = normalizeQueryLimit(limit);
  // A document can carry more than one periodic attribute. Fetch a bounded
  // multiple, then de-duplicate by document id before applying the public
  // result limit. This keeps the query bounded without returning duplicates.
  const queryLimit = Math.min(48, resultLimit * 3);
  const rows = await api.sql(
    `SELECT b.id, b.content, b.hpath, b.created, b.updated, a.name AS attr_name
     FROM blocks b
     INNER JOIN attributes a ON b.id = a.block_id
     WHERE b.type='d' AND b.box='${safeNotebookId}'
       AND (a.name LIKE 'custom-calendar-weekly-%'
         OR a.name LIKE 'custom-calendar-monthly-%'
         OR a.name LIKE 'custom-calendar-yearly-%')
     ORDER BY b.created DESC, b.id DESC
     LIMIT ${queryLimit}`
  );

  if (!Array.isArray(rows) || rows.length === 0) return [];

  const notes = new Map<string, RecentPeriodicNote>();
  for (const raw of rows as Array<Record<string, unknown>>) {
    const id = String(raw.id || '').trim();
    const attrName = String(raw.attr_name || '').trim();
    if (!id) continue;

    const match = attrName.match(/^custom-calendar-(weekly|monthly|yearly)-(.+)$/);
    if (!match) continue;

    const note: RecentPeriodicNote = {
      id,
      title: getDocumentTitle(raw.content, raw.hpath, id),
      kind: match[1] as PeriodicNoteKind,
      key: match[2],
      created: String(raw.created || ''),
      updated: String(raw.updated || ''),
    };

    const previous = notes.get(id);
    if (!previous || note.created > previous.created || (note.created === previous.created && note.updated > previous.updated)) {
      notes.set(id, note);
    }
  }

  return [...notes.values()]
    .sort((a, b) => b.created.localeCompare(a.created) || b.updated.localeCompare(a.updated) || b.id.localeCompare(a.id))
    .slice(0, resultLimit);
}

const paths = { weekly: weeklyPath, monthly: monthlyPath, yearly: yearlyPath };
const templates = { weekly: weeklyTemplatePath, monthly: monthlyTemplatePath, yearly: yearlyTemplatePath };

function periodSettings(kind: PeriodicNoteKind): PeriodSettings {
  return { kind, pattern: paths[kind].value.trim(), weekStart: weekStart.value, rule: effectiveWeekRule.value };
}

type NoteResult = { id: string; created: boolean };

// The menu and dock can hold separate instances of the same notebook.
const pendingNotes = new Map<string, Promise<NoteResult>>();
const failedDailyTemplates = new Map<string, { id: string; template: string }>();
const MAX_FAILED_TEMPLATES = 64;

interface DailySettings {
  readonly useDailyTarget: boolean;
  readonly dailyNoteSavePath: string;
  readonly dailyNoteTemplatePath: string;
}

export async function readDailySettings(id: NotebookId): Promise<DailySettings> {
  const conf = (await api.getNotebookConf(id))?.conf;
  const dailyNoteTemplatePath = conf?.dailyNoteTemplatePath || '';
  if (conf?.dailyNoteTarget) {
    return { useDailyTarget: true, dailyNoteSavePath: '', dailyNoteTemplatePath };
  }
  if (typeof conf?.dailyNoteSavePath !== 'string') throw new Error('Could not read notebook settings');
  const dailyNoteSavePath = conf.dailyNoteSavePath.replace(/\{\{(.*?)\}\}/g, match =>
    match.replace(/\bnow\b(?=(?:(?:[^"]*"){2})*[^"]*$)/g, '(toDate "2006-01-02" "[[dateSlot]]")')
  );
  return { useDailyTarget: false, dailyNoteSavePath, dailyNoteTemplatePath };
}

export class CusNotebook implements Notebook, NotebookConf {
  constructor(
    public id: NotebookId,
    public name: string,
    public dailyNoteSavePath: string,
    public dailyNoteTemplatePath: string,
    readonly useDailyTarget = false,
  ) {}

  static async build({ id, name }: Notebook) {
    const { dailyNoteSavePath, dailyNoteTemplatePath, useDailyTarget } = await readDailySettings(id);
    return new CusNotebook(id, name, dailyNoteSavePath, dailyNoteTemplatePath, useDailyTarget);
  }

  private async withNoteLock(period: string, create: () => Promise<NoteResult>): Promise<NoteResult> {
    const key = `${this.id}:${period}`;
    const pending = pendingNotes.get(key);
    if (pending) return pending;
    const operation = create();
    pendingNotes.set(key, operation);
    try {
      return await operation;
    } finally {
      pendingNotes.delete(key);
    }
  }

  private async getDailyTarget(date: string) {
    const info = await api.strictRequest<{ id?: string; hPath: string; existed: boolean }>(
      '/api/filetree/getDailyNoteInfo', { notebook: this.id, date }
    );
    if (!info?.hPath || typeof info.existed !== 'boolean') throw new Error('Invalid daily note target');
    return info;
  }

  async getSavePath(date: Date, settings: DailySettings = this) {
    const dateStr = dayjs(date).format('YYYY-MM-DD');
    if (settings.useDailyTarget) return (await this.getDailyTarget(dateStr)).hPath;
    return resolvePath(settings.dailyNoteSavePath.replaceAll('[[dateSlot]]', dateStr));
  }

  private async findByAttribute(name: string): Promise<string | undefined> {
    const rows = await api.sql<{ id: string }>(
      `SELECT b.id FROM attributes a JOIN blocks b ON a.block_id = b.id
       WHERE b.type='d' AND b.box='${this.id.replace(/'/g, "''")}' AND a.name='${name.replace(/'/g, "''")}'
       ORDER BY b.id LIMIT 1`
    );
    return rows[0]?.id;
  }

  findDailyNote(date: Date): Promise<string | undefined> {
    return this.findByAttribute(`custom-dailynote-${dayjs(date).format('YYYYMMDD')}`);
  }

  async getExistDailyNote(date: Date): Promise<DailyNote[]> {
    const month = dayjs(date).format('YYYYMM');
    // One document may carry several daily-note attributes. Use the exact
    // matching name instead of parsing the first date in the document IAL.
    const rows = await api.sql<{ id: string; name: string }>(
      `SELECT min(b.id) AS id, a.name FROM attributes a JOIN blocks b ON a.block_id = b.id
       WHERE b.type='d' AND b.box='${this.id.replace(/'/g, "''")}' AND a.name LIKE 'custom-dailynote-${month}__'
       GROUP BY a.name LIMIT 100`
    );
    const notes: DailyNote[] = [];
    for (const { id, name } of rows) {
      const key = name.match(/^custom-dailynote-(\d{8})$/)?.[1];
      if (key && dayjs(key).format('YYYYMMDD') === key) {
        notes.push({ id, dateStr: dayjs(key).format('YYYY-MM-DD') });
      }
    }
    return notes;
  }

  async createDailyNote(date: Date, settings: DailySettings = this): Promise<DailyNote & NoteResult> {
    const dateStr = dayjs(date).format('YYYY-MM-DD');
    const key = `${this.id}:${dateStr}`;
    const template = settings.dailyNoteTemplatePath;
    const doc = await this.withNoteLock(`daily:${dateStr}`, async () => {
      // The note may have moved, or been created while the confirmation was open.
      const existing = await this.findDailyNote(date);
      if (existing || settings.useDailyTarget) failedDailyTemplates.delete(key);
      if (existing) return { id: existing, created: false };
      if (settings.useDailyTarget) {
        // Parent IDs and literal slashes in titles cannot be reconstructed from
        // hPath. The kernel owns path resolution, template and daily attributes.
        const info = await this.getDailyTarget(dateStr);
        const { id, confirmedNew } = await createNativeDailyNote(this.id, dateStr, !info.existed && !!template);
        if (confirmedNew) await reconcileNativeTemplate(id, template, dayjs(date).format('YYYYMMDD'));
        return { id, created: !info.existed };
      }
      const path = await this.getSavePath(date, settings);
      const doc = await api.createOrFindDoc(this.id, path, '');
      // A failed template must remain retryable. Only initialize documents
      // created by this flow, never pre-existing blank user documents.
      const failed = failedDailyTemplates.get(key);
      if (doc.created && template) {
        failedDailyTemplates.set(key, { id: doc.id, template });
        if (failedDailyTemplates.size > MAX_FAILED_TEMPLATES) {
          const [oldest] = failedDailyTemplates.keys();
          failedDailyTemplates.delete(oldest);
        }
        await applyTemplate(this.id, doc.id, template);
      } else if (failed?.id === doc.id && failed.template === template) {
        await applyTemplateIfDocEmpty(this.id, doc.id, template);
      }
      failedDailyTemplates.delete(key);
      await setCustomDNAttr(doc.id, date);
      return doc;
    });
    return { ...doc, dateStr };
  }

  private period(kind: PeriodicNoteKind, date: Date) {
    return periodForDate(periodSettings(kind), dayjs(date));
  }

  getWeeklySavePath(date: Date) {
    return resolvePath(this.period('weekly', date).paths[0]);
  }

  getMonthlySavePath(date: Date) {
    return resolvePath(this.period('monthly', date).paths[0]);
  }

  getYearlySavePath(date: Date) {
    return resolvePath(this.period('yearly', date).paths[0]);
  }

  private async findPeriod(period: Period, rendered = new Map<string, string>()): Promise<string | undefined> {
    const { kind, key, paths } = period;
    const byAttr = await this.findByAttribute(`custom-calendar-${kind}-${key}`);
    if (byAttr) return byAttr;
    const checked = new Set<string>();
    for (const pattern of paths) {
      const path = await resolvePath(pattern, rendered);
      if (checked.has(path)) continue;
      checked.add(path);
      const id = await api.findDocByPath(this.id, path);
      if (!id) continue;
      const state = periodAttrState(await api.getBlockAttrs(id), kind, key);
      if (state === 'conflict') continue;
      if (state === 'missing' && kind === 'weekly' && await ambiguousWeekPath(period, path, rendered)) {
        if (pattern === paths[0]) throw new AmbiguousWeekError();
        continue;
      }
      return id;
    }
    return undefined;
  }

  getExistWeeklyNote(date: Date) {
    return this.findPeriod(this.period('weekly', date));
  }

  getExistMonthlyNote(date: Date) {
    return this.findPeriod(this.period('monthly', date));
  }

  getExistYearlyNote(date: Date) {
    return this.findPeriod(this.period('yearly', date));
  }

  async getExistWeeklyNotesByKeys(weekKeys: string[]): Promise<Map<string, string>> {
    const names = weekKeys.filter(k => /^\d{6}$/.test(k)).map(k => `'custom-calendar-weekly-${k}'`);
    if (!names.length) return new Map();
    const rows = await api.sql<{ id: string; name: string }>(
      `SELECT min(b.id) AS id, a.name FROM blocks b JOIN attributes a ON b.id = a.block_id
       WHERE b.type='d' AND b.box='${this.id.replace(/'/g, "''")}' AND a.name IN (${names.join(',')})
       GROUP BY a.name LIMIT ${names.length}`
    );
    return new Map(rows.map(row => [row.name.slice('custom-calendar-weekly-'.length), row.id]));
  }

  getRecentPeriodicNotes(limit = 12): Promise<RecentPeriodicNote[]> {
    return queryRecentPeriodicNotes(this.id, limit);
  }

  private openOrCreatePeriod(kind: PeriodicNoteKind, date: Date) {
    const period = this.period(kind, date);
    const { key } = period;
    const template = templates[kind].value;
    return this.withNoteLock(`${kind}:${key}`, async () => {
      const rendered = new Map<string, string>();
      const existing = await this.findPeriod(period, rendered);
      const path = existing ? '' : await resolvePath(period.paths[0], rendered);
      let doc = existing
        ? { id: existing, created: false }
        : await api.createOrFindDoc(this.id, path, '');

      // A path that was missing during lookup may have appeared in between.
      if (!existing && !doc.created && kind === 'weekly'
        && periodAttrState(await api.getBlockAttrs(doc.id), kind, key) === 'missing'
        && await ambiguousWeekPath(period, path, rendered)) {
        throw new AmbiguousWeekError();
      }

      if (await claimPeriod(doc.id, kind, key) === 'conflict') {
        // A different period owns this path (e.g. after a week-rule change).
        // Keep its title and metadata intact and choose a deterministic sibling.
        const base = path || await resolvePath(period.paths[0], rendered);
        doc = await api.createOrFindDoc(this.id, `${base} (${key})`, '');
        if (await claimPeriod(doc.id, kind, key) === 'conflict') {
          throw new Error(`Conflicting ${kind} note for ${key}`);
        }
      }
      if (doc.created) await applyTemplate(this.id, doc.id, template);
      else await applyTemplateIfDocEmpty(this.id, doc.id, template);
      return doc;
    });
  }

  openOrCreateWeeklyNote(date: Date) {
    return this.openOrCreatePeriod('weekly', date);
  }

  async createWeeklyNote(date: Date): Promise<string> {
    return (await this.openOrCreateWeeklyNote(date)).id;
  }

  async createMonthlyNote(date: Date): Promise<string> {
    return (await this.openOrCreatePeriod('monthly', date)).id;
  }

  async createYearlyNote(date: Date): Promise<string> {
    return (await this.openOrCreatePeriod('yearly', date)).id;
  }

  async refreshWeeklyPathOverlap(date: Date, settings: DailySettings = this): Promise<boolean> {
    if (!weeklyEnabled.value || !weeklyPath.value.trim()) return false;
    const [daily, weekly] = await Promise.all([this.getSavePath(date, settings), this.getWeeklySavePath(date)]);
    return daily === weekly || daily.startsWith(`${weekly}/`);
  }

  async ensurePeriodNotes(date: Date, includeWeekly = true, settings: DailySettings = this): Promise<void> {
    // A week-number click can open next year's week 1 from a December row.
    // A daily click always initializes the parents of the selected day.
    const parentDate = includeWeekly || !weeklyPath.value.trim()
      ? date : this.period('weekly', date).date.toDate();
    if (yearlyEnabled.value) await this.createYearlyNote(parentDate);
    if (monthlyEnabled.value) await this.createMonthlyNote(parentDate);
    if (includeWeekly && weeklyEnabled.value && (autoCreateWeekly.value || await this.refreshWeeklyPathOverlap(date, settings))) {
      await this.createWeeklyNote(date);
    }
  }

  async backfillPeriodicNoteAttrs(approve?: (plan: BackfillPlan) => Promise<boolean>) {
    const counts = { weekly: 0, monthly: 0, yearly: 0, skipped: 0, failed: 0, cancelled: false };
    const settings = [periodSettings('weekly'), periodSettings('monthly'), periodSettings('yearly')];
    await api.strictRequest('/api/sqlite/flushTransaction');
    const plan = await planBackfill(this.id, settings);
    counts.skipped = plan.skipped;
    if (!plan.entries.length) return counts;
    if (approve && !(await approve(plan))) {
      counts.cancelled = true;
      return counts;
    }

    for (const { id, kind, key, path } of plan.entries) {
      try {
        // A user may move a candidate or create its counterpart during preview.
        const existing = await this.findByAttribute(`custom-calendar-${kind}-${key}`);
        if (existing || await api.findDocByPath(this.id, path) !== id) {
          counts.skipped++;
          continue;
        }
        const result = await claimPeriod(id, kind, key);
        if (result === 'added') counts[kind]++;
        else counts.skipped++;
      } catch (error) {
        counts.failed++;
        console.warn('[calendar] Failed to backfill', kind, key, error);
      }
    }
    // Preserve the verified write counts even if a final index refresh fails.
    await api.strictRequest('/api/sqlite/flushTransaction').catch(error => {
      console.warn('[calendar] Failed to refresh the attribute index', error);
    });
    return counts;
  }
}
