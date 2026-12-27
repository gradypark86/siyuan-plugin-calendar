<template>
  <div class="siyuan-calendar">
    <ConfirmDialog ref="confirmDialogRef" />

    <div ref="calendarRef" class="calendar-view" @keydown.esc="dismissPicker" @focusout="onFocusOut">
      <div class="calendar-nav">
        <div class="period-title" aria-live="polite">
          <button
            ref="yearButton"
            type="button"
            :title="labels.year"
            :aria-expanded="picker === 'year'"
            @click="togglePicker('year')"
          >{{ displayedMonth.format('YYYY') }}<span v-if="isChineseLocale">年</span></button>
          <button
            ref="monthButton"
            type="button"
            :title="labels.month"
            :aria-expanded="picker === 'month'"
            @click="togglePicker('month')"
          >{{ months[displayedMonth.month()] }}</button>
        </div>
        <div class="nav-actions" @click="picker = null">
          <button type="button" :title="labels.previous" :aria-label="labels.previous" @click="prevMonth">
            <svg aria-hidden="true"><use href="#iconLeft" /></svg>
          </button>
          <button type="button" class="today-btn" :title="today" @click="clickToday">{{ labels.today }}</button>
          <button type="button" :title="labels.next" :aria-label="labels.next" @click="nextMonth">
            <svg aria-hidden="true"><use href="#iconRight" /></svg>
          </button>
          <button
            type="button"
            class="refresh-btn"
            :title="labels.refresh"
            :aria-label="labels.refresh"
            :aria-busy="refreshing"
            :disabled="refreshing"
            @click="refreshExistDates"
          >
            <svg aria-hidden="true"><use href="#iconRefresh" /></svg>
          </button>
        </div>
      </div>

      <div class="calendar-body">
        <div v-if="picker === 'year'" class="picker-grid" role="group" :aria-label="labels.year">
          <button type="button" :aria-label="String(yearGridCenter - 7)" @click="yearGridCenter -= 7">
            <svg aria-hidden="true"><use href="#iconLeft" /></svg>
          </button>
          <button
            v-for="year in yearGridYears" :key="year"
            type="button"
            :aria-pressed="year === displayedMonth.year()"
            @click="selectPeriod(displayedMonth.year(year))"
          >{{ year }}</button>
          <button type="button" :aria-label="String(yearGridCenter + 7)" @click="yearGridCenter += 7">
            <svg aria-hidden="true"><use href="#iconRight" /></svg>
          </button>
        </div>
        <div v-else-if="picker === 'month'" class="picker-grid month-grid" role="group" :aria-label="labels.month">
          <button
            v-for="(month, index) in months" :key="index"
            type="button"
            :aria-pressed="index === displayedMonth.month()"
            @click="selectPeriod(displayedMonth.month(index))"
          >{{ month }}</button>
        </div>

        <table ref="tableRef" class="calendar-table" :class="{ 'picker-open': picker }">
          <thead>
            <tr>
              <th v-if="showWeekNum" scope="col" class="week-column" :aria-label="labels.week">
                {{ isChineseLocale ? '周' : 'W' }}
              </th>
              <th
                v-for="day in dayNames" :key="day.long"
                scope="col"
                :title="day.long"
                :aria-label="day.long"
                :class="{ 'weekend-header': day.weekend }"
              >{{ day.short }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="week in monthWeeks" :key="week.days[0].key">
              <th v-if="showWeekNum" scope="row" class="week-column">
                <button
                  v-if="weeklyEnabled"
                  type="button"
                  class="date-button"
                  :class="{ 'has-note': existWeeklyNotesMap.has(getWeekKey(week)) }"
                  :aria-label="labels.week + ' ' + week.weekNum"
                  :title="week.days[0].key + ' – ' + week.days[6].key"
                  @click="openWeeklyNote(week)"
                >{{ week.weekNum }}</button>
                <span v-else>{{ week.weekNum }}</span>
              </th>
              <td v-for="{ date, key } in week.days" :key="key">
                <button
                  type="button"
                  class="date-button"
                  :class="getDayClasses(date, key)"
                  :aria-label="key"
                  :aria-current="key === today ? 'date' : undefined"
                  :aria-pressed="key === selectedDate"
                  :tabindex="key === tabDate ? 0 : -1"
                  @focus="focusedDate = key"
                  @keydown="moveDayFocus($event, date)"
                  @click="openDailyNote(date)"
                >{{ date.date() }}</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, nextTick, watch, toRefs, onMounted, onBeforeUnmount } from 'vue';
import dayjs, { type Dayjs } from 'dayjs';
import { showMessage, type IWebSocketData } from 'siyuan';
import { openDoc } from '@/api/daily-note';
import { useLocale, formatMsg } from '@/hooks/useLocale';
import {
  eventBus,
  weekStart,
  showWeekNum,
  weeklyEnabled,
  weeklyBackfillVersion,
  effectiveWeekRule,
  i18n,
  confirmCreateDailyNote,
  dayRolloverHour,
  dayRolloverMinute,
} from '@/hooks/useSiYuan';
import { readDailySettings, type CusNotebook } from '@/utils/notebook';
import { refreshSql } from '@/api/utils';
import { getEffectiveNow } from '@/utils/dayRollover';
import { getWeekInfo, getWeekIsoKey, startOfWeek } from '@/utils/weekNum';
import { AmbiguousWeekError } from '@/utils/periodicPaths';
import ConfirmDialog from './ConfirmDialog.vue';

defineOptions({ name: 'CalendarPanel' });

interface CalendarWeek {
  weekNum: number;
  days: { date: Dayjs; key: string }[];
}

const { locale, localeType } = useLocale();
const props = defineProps<{ notebook: CusNotebook | undefined }>();
const { notebook } = toRefs(props);
const confirmDialogRef = ref<InstanceType<typeof ConfirmDialog> | null>(null);

const initialDate = getEffectiveNow();
const displayedMonth = shallowRef(initialDate.startOf('month'));
const today = ref(initialDate.format('YYYY-MM-DD'));
const selectedDate = ref<string | null>(null);
let rolloverTimer: ReturnType<typeof setTimeout> | undefined;

function changeMonth(date: Dayjs) {
  if (!date.isSame(displayedMonth.value, 'month')) {
    displayedMonth.value = date.startOf('month');
  }
}

function updateToday() {
  clearTimeout(rolloverTimer);
  const now = new Date();
  const effective = getEffectiveNow(now);
  if (displayedMonth.value.isSame(today.value, 'month')) {
    changeMonth(effective);
  }
  today.value = effective.format('YYYY-MM-DD');
  const nextRollover = effective
    .add(1, 'day')
    .startOf('day')
    .hour(dayRolloverHour.value)
    .minute(dayRolloverMinute.value);
  rolloverTimer = setTimeout(updateToday, Math.max(1000, nextRollover.valueOf() - now.getTime()));
}

// Keep the picker in the calendar's footprint even in a narrow dock.
const calendarRef = ref<HTMLElement>();
const tableRef = ref<HTMLTableElement>();
const yearButton = ref<HTMLButtonElement>();
const monthButton = ref<HTMLButtonElement>();
const picker = ref<'year' | 'month' | null>(null);
const yearGridCenter = ref(displayedMonth.value.year());
const yearGridYears = computed(() =>
  Array.from({ length: 7 }, (_, index) => yearGridCenter.value + index - 3)
);

async function togglePicker(kind: 'year' | 'month') {
  yearGridCenter.value = displayedMonth.value.year();
  picker.value = picker.value === kind ? null : kind;
  await nextTick();
  calendarRef.value?.querySelector<HTMLButtonElement>('.picker-grid [aria-pressed="true"]')?.focus();
}

function dismissPicker(event?: KeyboardEvent) {
  if (!picker.value) return;
  event?.preventDefault();
  event?.stopPropagation();
  const trigger = picker.value === 'year' ? yearButton : monthButton;
  picker.value = null;
  trigger.value?.focus({ preventScroll: true });
}

function selectPeriod(date: Dayjs) {
  changeMonth(date);
  dismissPicker();
}

function onDocumentClick(event: MouseEvent) {
  if (picker.value && !calendarRef.value?.contains(event.target as Node)) picker.value = null;
}

function onFocusOut(event: FocusEvent) {
  if (event.relatedTarget && !calendarRef.value?.contains(event.relatedTarget as Node)) picker.value = null;
}

const focusedDate = ref<string | null>(null);
const tabDate = computed(() => {
  if (focusedDate.value) return focusedDate.value;
  if (selectedDate.value) return selectedDate.value;
  if (displayedMonth.value.isSame(today.value, 'month')) return today.value;
  return displayedMonth.value.format('YYYY-MM-DD');
});

const daySteps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

async function moveDayFocus(event: KeyboardEvent, date: Dayjs) {
  const step = daySteps[event.key];
  if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  const next = date.add(step, 'day');
  changeMonth(next);
  focusedDate.value = next.format('YYYY-MM-DD');
  await nextTick();
  tableRef.value?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
}

function prevMonth() {
  changeMonth(displayedMonth.value.subtract(1, 'month'));
}

function nextMonth() {
  changeMonth(displayedMonth.value.add(1, 'month'));
}

function clickToday() {
  return openDailyNote(getEffectiveNow());
}

const existDailyNotesMap = ref(new Map<string, string>());
const existWeeklyNotesMap = ref(new Map<string, string>());

/**
 * Doc ids recently removed via ws removeDoc.
 * SiYuan indexes SQL asynchronously after removeDoc is pushed, so a follow-up
 * query can still return deleted docs for a short window. We filter them out
 * until the tombstone expires.
 */
const recentlyRemovedDocIds = new Map<string, number>();
const REMOVED_DOC_TTL_MS = 20_000;

function markDocsRemoved(ids: string[]) {
  const expireAt = Date.now() + REMOVED_DOC_TTL_MS;
  const now = Date.now();
  for (const [id, exp] of recentlyRemovedDocIds) {
    if (exp <= now) recentlyRemovedDocIds.delete(id);
  }
  for (const id of ids) {
    if (id) recentlyRemovedDocIds.set(String(id), expireAt);
  }
}

function isRecentlyRemoved(id: string): boolean {
  const exp = recentlyRemovedDocIds.get(id);
  if (exp == null) return false;
  if (exp <= Date.now()) {
    recentlyRemovedDocIds.delete(id);
    return false;
  }
  return true;
}

function removeDocsFromMaps(ids: string[]) {
  markDocsRemoved(ids);
  for (const notes of [existDailyNotesMap.value, existWeeklyNotesMap.value]) {
    for (const [key, docId] of notes) {
      if (isRecentlyRemoved(docId)) notes.delete(key);
    }
  }
}

function getWeekKey(week: CalendarWeek): string {
  return getWeekIsoKey(week.days[3].date, weekStart.value);
}

// ===== 计算属性 =====

/**
 * 获取当月的周列表
 */
const monthWeeks = computed(() => {
  const firstDay = displayedMonth.value.startOf('month');
  const lastDay = firstDay.endOf('month');
  const weeks: CalendarWeek[] = [];
  let start = startOfWeek(firstDay, weekStart.value);
  while (start.valueOf() <= lastDay.valueOf()) {
    const days = Array.from({ length: 7 }, (_, offset) => {
      const date = start.add(offset, 'day');
      return { date, key: date.format('YYYY-MM-DD') };
    });
    const weekNum = getWeekInfo(days[3].date, effectiveWeekRule.value, weekStart.value).week;
    weeks.push({ weekNum, days });
    start = start.add(7, 'day');
  }
  return weeks;
});

const isChineseLocale = computed(() => localeType.value.toLowerCase().startsWith('zh'));
const labels = computed(() => {
  const calendar = locale.value.calendar;
  const relative = new Intl.RelativeTimeFormat(locale.value.locale, { numeric: 'auto' });
  return {
    year: locale.value.datePicker?.placeholder.year || 'Select year',
    month: locale.value.datePicker?.placeholder.month || 'Select month',
    week: calendar?.view.week || 'Week',
    today: window.siyuan?.languages?.today || calendar?.today || 'Today',
    previous: relative.format(-1, 'month'),
    next: relative.format(1, 'month'),
    refresh: window.siyuan?.languages?.refresh || (isChineseLocale.value ? '刷新' : 'Refresh'),
  };
});

const months = computed(() => {
  const format = new Intl.DateTimeFormat(locale.value.locale, { calendar: 'gregory', month: 'short' });
  return Array.from({ length: 12 }, (_, index) => format.format(new Date(2000, index, 1)));
});

const dayNames = computed(() => {
  const keys = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
  const names = locale.value.calendar?.week;
  return keys.map((_, index) => {
    const key = keys[(weekStart.value + index) % 7];
    return {
      short: names?.short[key] || key.slice(0, 3),
      long: names?.long[key] || key,
      weekend: key === 'sunday' || key === 'saturday',
    };
  });
});

/**
 * 获取日期的 CSS 类
 */
function getDayClasses(date: Dayjs, dateStr = date.format('YYYY-MM-DD')) {
  const isOtherMonth = !date.isSame(displayedMonth.value, 'month');
  // "Today" follows day-rollover hour so pre-rollover hours still highlight yesterday.
  const isToday = dateStr === today.value;
  const hasNote = existDailyNotesMap.value.has(dateStr);
  const isSelected = selectedDate.value === dateStr && !isOtherMonth;

  return {
    'other-month': isOtherMonth,
    'today': isToday,
    'has-note': hasNote,
    'selected': isSelected
  };
}

// A view changes when navigation changes the target. A refresh only replaces its data.
let viewVersion = 0;
let queryVersion = 0;
const pendingSelections = new Set<string>();
let noteSelection: string | undefined;
let monthLoad = Promise.resolve(false);
let releaseMonthWaiters: (() => void) | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
const showWeeklyMarkers = computed(() => showWeekNum.value && weeklyEnabled.value);

function reportError(key: string, error: unknown) {
  console.error('[calendar]', key, error);
  const message = error instanceof AmbiguousWeekError
    ? i18n.value.msg?.ambiguousWeek || 'Multiple weeks match this document. Check the weekly note path and week rule.'
    : formatMsg(key);
  showMessage(message, 4000, 'error');
}

async function loadMonth(query: number, flush: boolean): Promise<boolean> {
  const book = notebook.value;
  if (!book) return false;
  try {
    if (flush) await refreshSql();
    if (query !== queryVersion) return false;

    const [dailyNotes, weeklyNotes] = await Promise.all([
      book.getExistDailyNote(displayedMonth.value.toDate()),
      showWeeklyMarkers.value
        ? book.getExistWeeklyNotesByKeys(monthWeeks.value.map(getWeekKey))
        : new Map<string, string>(),
    ]);
    if (query !== queryVersion) return false;

    const daily = new Map<string, string>();
    for (const { id, dateStr } of dailyNotes) {
      if (id && dateStr && !isRecentlyRemoved(id)) daily.set(dateStr, id);
    }
    const weekly = new Map<string, string>();
    for (const [key, id] of weeklyNotes) {
      if (!isRecentlyRemoved(id)) weekly.set(key, id);
    }
    existDailyNotesMap.value = daily;
    existWeeklyNotesMap.value = weekly;
    return true;
  } catch (error) {
    if (query === queryVersion) reportError('loadNotesFailed', error);
    return false;
  }
}

function reloadNotes(flush = false) {
  clearTimeout(refreshTimer);
  // Wake pending clicks immediately. The old SQL request can finish later,
  // but queryVersion prevents it from replacing the new markers.
  releaseMonthWaiters?.();
  const superseded = new Promise<boolean>(resolve => {
    releaseMonthWaiters = () => resolve(false);
  });
  monthLoad = Promise.race([loadMonth(++queryVersion, flush), superseded]);
  return monthLoad;
}

// If a document event starts another refresh while a click is waiting, use the latest one.
async function viewReady(view: number): Promise<boolean> {
  while (view === viewVersion) {
    const pending = monthLoad;
    const loaded = await pending;
    if (pending === monthLoad) return loaded && view === viewVersion;
  }
  return false;
}

const refreshing = ref(false);

async function refreshExistDates() {
  if (refreshing.value) return monthLoad;
  refreshing.value = true;
  try {
    return await reloadNotes(true);
  } finally {
    refreshing.value = false;
  }
}

// A → B → A should bring the first operation back to the foreground without
// writing twice. A different view must never wait for a stale lookup.
function beginSelection(key: string) {
  if (noteSelection !== key) confirmDialogRef.value?.cancel();
  noteSelection = key;
  if (pendingSelections.has(key)) return false;
  pendingSelections.add(key);
  return true;
}

async function openDailyNote(date: Date | Dayjs) {
  const day = dayjs(date);
  changeMonth(day);
  const book = notebook.value;
  if (!book) {
    showMessage(formatMsg('notNoteBook'), 4000, 'error');
    return;
  }

  const target = day.toDate();
  const dateStr = day.format('YYYY-MM-DD');
  const view = viewVersion;
  const selection = `${view}:daily:${dateStr}`;
  selectedDate.value = dateStr;
  focusedDate.value = dateStr;
  if (!beginSelection(selection)) return;
  let errorKey = 'loadNotesFailed';

  try {
    if (!(await viewReady(view)) || selection !== noteSelection) return;
    const existing = existDailyNotesMap.value.get(dateStr) ?? (await book.findDailyNote(target));
    if (view !== viewVersion || selection !== noteSelection) return;
    if (existing) {
      if (isRecentlyRemoved(existing)) {
        showMessage(formatMsg('loadNotesFailed'), 4000, 'error');
        return;
      }
      existDailyNotesMap.value.set(dateStr, existing);
      openDoc(existing);
      return;
    }

    if (confirmCreateDailyNote.value) {
      const prompt = `${dateStr} ${i18n.value.msg.confirmCreateDailyNote}`;
      if (!(await confirmDialogRef.value?.showConfirm(prompt))) return;
    }
    if (!(await viewReady(view)) || selection !== noteSelection) return;
    const refreshed = existDailyNotesMap.value.get(dateStr);
    if (refreshed) {
      openDoc(refreshed);
      return;
    }

    // SiYuan can change the active notebook's path or template without a
    // notebook switch. Use one fresh snapshot for this creation only.
    const settings = await readDailySettings(book.id);
    if (!(await viewReady(view)) || selection !== noteSelection) return;
    errorKey = 'createDailyNoteFailed';
    await book.ensurePeriodNotes(target, true, settings);
    if (!(await viewReady(view))) return;

    const { id, created } = await book.createDailyNote(target, settings);
    // A refresh that started before the write must finish before we update its map.
    if (!(await viewReady(view)) || isRecentlyRemoved(id)) return;
    if (!id) throw new Error('Missing daily note ID');
    existDailyNotesMap.value.set(dateStr, id);
    if (selection !== noteSelection) return;
    openDoc(id);
    if (created) showMessage(formatMsg('createdDailyNote'), 2000);
  } catch (error) {
    if (view === viewVersion) reportError(errorKey, error);
  } finally {
    pendingSelections.delete(selection);
  }
}

async function openWeeklyNote(week: CalendarWeek) {
  const book = notebook.value;
  if (!book) {
    showMessage(formatMsg('notNoteBook'), 4000, 'error');
    return;
  }

  const weekKey = getWeekKey(week);
  const view = viewVersion;
  const selection = `${view}:weekly:${weekKey}`;
  if (!beginSelection(selection)) return;
  const target = week.days[3].date.toDate();

  try {
    if (!(await viewReady(view)) || selection !== noteSelection) return;
    await book.ensurePeriodNotes(target, false);
    if (!(await viewReady(view))) return;

    const { id, created } = await book.openOrCreateWeeklyNote(target);
    if (!(await viewReady(view)) || isRecentlyRemoved(id)) return;
    if (!id) throw new Error('Missing weekly note ID');
    existWeeklyNotesMap.value.set(weekKey, id);
    if (selection !== noteSelection) return;
    openDoc(id);
    if (created) showMessage(formatMsg('createdWeeklyNote'), 2000);
  } catch (error) {
    if (view === viewVersion) reportError('failedToCreateWeeklyNote', error);
  } finally {
    pendingSelections.delete(selection);
  }
}

watch([notebook, displayedMonth, showWeeklyMarkers, weekStart, effectiveWeekRule], () => {
  ++viewVersion;
  confirmDialogRef.value?.cancel();
  selectedDate.value = null;
  focusedDate.value = null;
  existDailyNotesMap.value.clear();
  existWeeklyNotesMap.value.clear();
  void reloadNotes();
}, { immediate: true, flush: 'sync' });

watch([dayRolloverHour, dayRolloverMinute], updateToday);

watch(weeklyBackfillVersion, () => {
  if (showWeeklyMarkers.value) void reloadNotes();
});

const mainEventBus = eventBus.value;
type DocumentEvent = IWebSocketData & { box?: string; notebook?: string; id?: string; ids?: string[] };

function wsMainHandler({ detail }: CustomEvent<DocumentEvent>) {
  const book = notebook.value;
  if (!book || !['removeDoc', 'createdailynote', 'createDoc', 'create'].includes(detail.cmd)) return;
  const data = detail.data ?? detail;
  const box = data.box ?? data.notebook ?? data.notebookId ?? detail.box ?? detail.notebook;
  const boxId = typeof box === 'string' ? box : box?.id;
  if (boxId && boxId !== book.id) return;

  if (detail.cmd === 'removeDoc' || recentlyRemovedDocIds.size) {
    const pathId = typeof data.path === 'string' ? data.path.match(/\/([^/]+)\.sy$/)?.[1] : undefined;
    const raw = data.ids ?? data.id ?? detail.ids ?? detail.id ?? pathId;
    const ids = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(String);
    if (detail.cmd === 'removeDoc') {
      removeDocsFromMaps(ids);
    } else {
      // A restore can announce the same document ID before the SQL lag window expires.
      for (const id of ids) recentlyRemovedDocIds.delete(id);
    }
  }

  // One flush per burst lets the kernel index both new documents and their attributes.
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void reloadNotes(true), 250);
}

onMounted(() => {
  updateToday();
  document.addEventListener('visibilitychange', updateToday);
  document.addEventListener('click', onDocumentClick, true);
  mainEventBus?.on('ws-main', wsMainHandler);
});

onBeforeUnmount(() => {
  ++viewVersion;
  ++queryVersion;
  releaseMonthWaiters?.();
  clearTimeout(rolloverTimer);
  clearTimeout(refreshTimer);
  confirmDialogRef.value?.cancel();
  document.removeEventListener('visibilitychange', updateToday);
  document.removeEventListener('click', onDocumentClick, true);
  mainEventBus?.off('ws-main', wsMainHandler);
});
</script>

<style scoped>
.calendar-view {
  container-type: inline-size;
  font-variant-numeric: tabular-nums;
  --calendar-accent: var(--b3-theme-primary);
  --calendar-muted: var(--b3-theme-on-surface);
}

@supports (color: color-mix(in srgb, blue, black)) {
  .calendar-view {
    --calendar-accent: color-mix(in srgb, var(--b3-theme-primary) 74%, var(--b3-theme-on-background));
    --calendar-muted: color-mix(in srgb, var(--b3-theme-on-surface) 78%, transparent);
  }
}

.calendar-view button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  box-sizing: border-box;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: var(--b3-border-radius, 6px);
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.calendar-view button:hover {
  background: var(--b3-list-hover);
  color: var(--b3-theme-on-background);
}

.calendar-view button:focus-visible {
  outline: 2px solid var(--calendar-accent);
  outline-offset: -2px;
}

.calendar-view svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

.calendar-nav,
.period-title,
.nav-actions {
  display: flex;
  align-items: center;
}

.calendar-nav {
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 6px;
}

.calendar-nav button {
  min-height: 30px;
  padding-inline: 5px;
}

.period-title {
  font-size: 16px;
  font-weight: 600;
}

.period-title button[aria-expanded="true"],
.picker-grid button[aria-pressed="true"],
.nav-actions .today-btn {
  color: var(--calendar-accent);
  background: var(--b3-theme-primary-lightest);
}

.nav-actions {
  gap: 2px;
  margin-left: auto;
  color: var(--b3-theme-on-surface);
}

.nav-actions button {
  min-width: 29px;
}

.nav-actions .today-btn {
  padding-inline: 8px;
  font-size: 13px;
  font-weight: 500;
}

.nav-actions .today-btn:hover {
  color: var(--b3-theme-on-primary);
  background: var(--b3-theme-primary);
}

.refresh-btn[aria-busy="true"] {
  cursor: progress;
}

@media (prefers-reduced-motion: no-preference) {
  .refresh-btn[aria-busy="true"] svg {
    animation: spin 0.85s linear infinite;
  }
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.calendar-body {
  position: relative;
}

.picker-grid {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-auto-rows: 1fr;
  gap: 6px;
  padding: 8px 2px;
  border-top: 1px solid var(--b3-border-color);
}

.month-grid {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.picker-grid button {
  overflow-wrap: anywhere;
}

.picker-open {
  visibility: hidden;
}

.calendar-table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 14px;
  color: var(--b3-theme-on-background);
  text-align: center;
}

.calendar-table th,
.calendar-table td {
  padding: 0;
  border: 0;
  font-weight: 400;
  vertical-align: middle;
  text-align: center;
}

.calendar-table thead th {
  height: 30px;
  color: var(--b3-theme-on-surface);
  font-size: 12px;
  border-bottom: 1px solid var(--b3-border-color);
  overflow: hidden;
  white-space: nowrap;
}

.calendar-table thead .weekend-header {
  color: var(--calendar-accent);
}

.calendar-table .week-column {
  width: 11%;
  border-right: 1px solid var(--b3-border-color);
  font-size: 12px;
  color: var(--b3-theme-on-surface);
}

.calendar-table tbody tr {
  height: 40px;
  height: clamp(34px, 14.5cqi, 44px);
}

.calendar-table .date-button {
  position: relative;
  width: min(100% - 2px, 38px);
  height: 36px;
  height: clamp(32px, 13cqi, 38px);
  vertical-align: middle;
  border-radius: 10px;
}

.week-column .date-button {
  font-weight: 500;
  color: var(--calendar-accent);
}

.date-button.other-month {
  color: var(--calendar-muted);
}

.date-button.has-note::after {
  content: '';
  position: absolute;
  bottom: 3px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--calendar-accent);
}

.date-button.selected {
  color: var(--b3-theme-on-background);
  background: var(--b3-theme-primary-lightest);
  box-shadow: inset 0 0 0 1px var(--calendar-accent);
}

.calendar-table .date-button.today {
  background: var(--b3-theme-primary);
  color: var(--b3-theme-on-primary);
  font-weight: 600;
}

.date-button.today.has-note::after {
  background: currentColor;
}

.date-button.today.selected,
.date-button.today:focus-visible {
  outline: 1px solid currentColor;
  outline-offset: -3px;
}

@container (max-width: 255px) {
  .period-title { font-size: 14px; }
  .calendar-nav button { min-width: 24px; padding-inline: 3px; }
  .nav-actions { gap: 0; }
  .calendar-table { font-size: 13px; }
  .calendar-table thead th { font-size: 11px; }
  .month-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (pointer: coarse) {
  .calendar-nav button { min-height: 36px; min-width: 34px; }
}
</style>
