import type { Dayjs } from 'dayjs';
import { normalizeDocPath, renderSprig } from '@/api/api';
import type { PeriodicNoteKind } from '@/api/daily-note';
import { getCalendarWeekNum, getWeekInfo, getWeekIsoKey, startOfWeek, type WeekRule } from './weekNum';

export interface PeriodSettings {
  kind: PeriodicNoteKind;
  pattern: string;
  weekStart: number;
  rule: WeekRule;
}

export interface Period {
  kind: PeriodicNoteKind;
  key: string;
  paths: string[];
  /** Reference date for the canonical path and its parent notes. */
  date: Dayjs;
  config: PeriodSettings;
}

export class AmbiguousWeekError extends Error {
  constructor() {
    super('Weekly note path matches more than one week');
  }
}

// Earlier settings placeholders used single quotes for these numeric layouts.
const numericLayout = /^(?:now|\(\s*now\s*\|\s*ISOWeekDate\s+([1-7])\s*\))\s*\|\s*date\s+(["'])((?:2006|01|02|[-_./ 年月日])+)\2$/;

// A folder made entirely from ISOWeekDate expressions follows the specified
// weekday. A mixed or custom template still follows the selected date.
function isoWeekdays(pattern: string): number[] {
  const days: number[] = [];
  if (!pattern.includes('ISOWeekDate')) return days;
  for (const [, expression] of pattern.matchAll(/\{\{(.*?)\}\}/g)) {
    const day = expression.trim().match(numericLayout)?.[1];
    if (!day) return [];
    days.push(Number(day));
  }
  return days;
}

function isoDate(date: Dayjs, weekday: number) {
  return startOfWeek(date, 1).add(weekday - 1, 'day');
}

// Only evaluate unambiguous numeric Go date layouts locally. Other expressions
// still go through SiYuan, with "now" set to the selected date.
function preparePath(pattern: string, date: Dayjs, week?: number): string {
  const year = date.format('YYYY');
  const month = date.format('MM');
  const variables: Record<string, string> = { year, yearly: year, month, monthly: date.format('YYYY-MM') };
  if (week !== undefined) variables.weekly = String(week);
  return pattern.replace(/\{\{(.*?)\}\}/g, (tag, expression: string) => {
    const name = expression.trim();
    if (Object.prototype.hasOwnProperty.call(variables, name)) return variables[name];

    const layout = name.match(numericLayout);
    if (layout) {
      // ISOWeekDate always uses Monday = 1, even on a Sunday-first calendar.
      const [, isoDay, , format] = layout;
      const target = isoDay ? isoDate(date, Number(isoDay)) : date;
      const tokens: Record<string, string> = {
        '2006': target.format('YYYY'),
        '01': target.format('MM'),
        '02': target.format('DD'),
      };
      return format.replace(/2006|01|02/g, token => tokens[token]);
    }
    return tag.replace(/\bnow\b(?=(?:(?:[^"]*"){2})*[^"]*$)/g, `(toDate "2006-01-02" "${date.format('YYYY-MM-DD')}")`);
  });
}

export async function resolvePath(pattern: string, rendered?: Map<string, string>): Promise<string> {
  if (!pattern.includes('{{')) return normalizeDocPath(pattern);
  const cached = rendered?.get(pattern);
  if (cached) return cached;
  const path = normalizeDocPath(await renderSprig(pattern));
  rendered?.set(pattern, path);
  return path;
}

export function periodForDate(config: PeriodSettings, date: Dayjs): Period {
  const { kind, pattern, rule, weekStart } = config;
  if (!pattern) throw new Error(`${kind} path is required`);
  const weekdays = isoWeekdays(pattern);
  if (kind !== 'weekly') {
    // A Friday in May can live under the previous Monday's April folder.
    // Use that same month for its attribute, including when looking it up.
    const basis = weekdays.length && weekdays.every(day => day === weekdays[0])
      ? isoDate(date, weekdays[0]) : date;
    const key = basis.format(kind === 'monthly' ? 'YYYYMM' : 'YYYY');
    return { kind, key, date, config, paths: [preparePath(pattern, date)] };
  }

  const start = startOfWeek(date, weekStart);
  const middle = start.add(3, 'day');
  const end = start.add(6, 'day');
  const info = getWeekInfo(middle, rule, weekStart);
  // A December Thursday can belong to calendar week 1 of the following year.
  // Keep both {{year}} and {{now | date "2006"}} in the same week-year.
  const basis = weekdays.length || middle.year() === info.year ? middle : end;
  const canonical = preparePath(pattern, basis, info.week);
  const key = getWeekIsoKey(middle, weekStart);
  // On a Sunday-first calendar the first day belongs to the preceding ISO
  // week. Its explicit ISO range must never be a fallback for this row.
  if (weekdays.length) return { kind, key, date: basis, config, paths: [canonical] };
  const paths = new Set([canonical]);

  // Earlier versions used either the row's middle day or the triggering
  // day's calendar month. Retain these as read-only lookup candidates.
  const oldWeek = getCalendarWeekNum(middle, weekStart);
  paths.add(preparePath(pattern, middle, oldWeek));
  paths.add(preparePath(pattern, date, oldWeek));
  paths.add(preparePath(pattern, start, oldWeek));
  if (!start.isSame(end, 'month')) {
    paths.add(preparePath(pattern, end.startOf('month'), oldWeek));
  }
  return { kind, key, date: basis, config, paths: [...paths] };
}

// A legacy calendar week can have the same title as a neighbouring ISO
// week, or as week 1 at the other end of the same year. Without an
// attribute the path is insufficient evidence to bind such a document.
export async function ambiguousWeekPath(
  { config, key, date }: Period, path: string, rendered: Map<string, string>
): Promise<boolean> {
  const start = startOfWeek(date, config.weekStart);
  const end = start.add(6, 'day');
  const dates = [start.subtract(1, 'week'), start.add(1, 'week'), start.startOf('year'), start.endOf('year')];
  if (!start.isSame(end, 'year')) dates.push(end.startOf('year'), end.endOf('year'));
  for (const other of dates) {
    const candidate = periodForDate(config, other);
    if (candidate.key === key) continue;
    for (const pattern of candidate.paths) {
      if (await resolvePath(pattern, rendered) === path) return true;
    }
  }
  return false;
}
