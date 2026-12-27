import dayjs, { type Dayjs, type ConfigType } from 'dayjs';

export function startOfWeek(date: ConfigType, weekStart = 1): Dayjs {
  const d = dayjs(date);
  const start = ((Number(weekStart) % 7) + 7) % 7;
  return d.subtract((d.day() - start + 7) % 7, 'day').startOf('day');
}

// The week containing January 1 belongs to the new calendar year.
export function getCalendarWeekNum(date: ConfigType, weekStart = 1): number {
  return getWeekInfo(date, 'calendar', weekStart).week;
}

export type WeekRule = 'calendar' | 'iso';

/**
 * ISO 8601 week number. The week containing `date` belongs to the year of its
 * Thursday; week 1 is the week containing the first Thursday (i.e. Jan 4).
 * Returns the ISO year together with the week so callers can use the correct
 * year (e.g. in note paths) for boundary weeks around New Year.
 */
export function getIsoWeekNum(date: ConfigType): { year: number; week: number } {
  const d = dayjs(date);
  // Monday of the week containing `date`.
  const monday = d.subtract((d.day() + 6) % 7, 'day');
  const thursday = monday.add(3, 'day');
  const year = thursday.year();
  const jan4 = dayjs(`${year}-01-04`);
  const firstWeekStart = jan4.subtract((jan4.day() + 6) % 7, 'day');
  const week = Math.floor(thursday.diff(firstWeekStart, 'day') / 7) + 1;
  return { year, week };
}

/**
 * Week number under the active rule.
 * - 'calendar': both year and number come from the last day of the week.
 * - 'iso': ISO 8601 year + week of the week containing `date`.
 */
export function getWeekInfo(
  date: ConfigType,
  rule: WeekRule,
  weekStart: number = 1
): { year: number; week: number } {
  if (rule === 'iso') {
    return getIsoWeekNum(date);
  }
  const end = startOfWeek(date, weekStart).add(6, 'day');
  return { year: end.year(), week: Math.floor(end.diff(end.startOf('year'), 'day') / 7) + 1 };
}

/**
 * Stable identity "YYYYWW" of the week row containing `date`, taken from the
 * ISO week of the row's representative day (weekStart + 3, e.g. the Thursday
 * when the week starts on Monday). Rule-independent, so weekly-note attributes
 * keep the same key even if the display numbering rule changes.
 */
export function getWeekIsoKey(date: ConfigType, weekStart: number = 1): string {
  const iso = getIsoWeekNum(startOfWeek(date, weekStart).add(3, 'day'));
  return `${iso.year}${String(iso.week).padStart(2, '0')}`;
}
