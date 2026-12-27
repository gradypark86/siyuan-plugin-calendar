<template>
  <div class="siyuan-calendar">
    <!-- 确认对话框 -->
    <ConfirmDialog ref="confirmDialogRef" />

    <!-- 导航栏 -->
    <div class="calendar-nav">
      <div class="nav-center">
        <button @click="prevMonth" class="nav-btn" :title="isChineseLocale ? '上个月' : 'Previous month'">&lt;</button>
        <div class="month-title" ref="monthPickerRef">
          <span class="month-title-part year-part" @click.stop="toggleYearPicker">
            {{ displayedMonth.format('YYYY') }}
            <div v-if="showYearPicker" class="picker-dropdown year-dropdown">
              <div class="year-grid">
                <div class="year-item year-nav" @click.stop="yearGridPrev">«</div>
                <div v-for="y in yearGridYears" :key="y" class="year-item" :class="{ 'current-year': y === displayedMonth.year() }" @click.stop="selectYear(y)">{{ y }}</div>
                <div class="year-item year-nav" @click.stop="yearGridNext">»</div>
              </div>
            </div>
          </span>
          <span class="month-title-sep">-</span>
          <span class="month-title-part month-part" @click.stop="toggleMonthPicker">
            {{ displayedMonth.format('MM') }}
            <div v-if="showMonthPicker" class="picker-dropdown month-dropdown">
              <div class="month-grid">
                <div v-for="(m, idx) in months" :key="m" class="month-item" @click.stop="selectMonth(idx)">{{ m }}</div>
              </div>
            </div>
          </span>
        </div>
        <button @click="nextMonth" class="nav-btn" :title="isChineseLocale ? '下个月' : 'Next month'">&gt;</button>
      </div>
      <div class="nav-right">
        <button @click="clickToday" class="today-btn">{{ todayLabel }}</button>
        <button @click="refreshExistDates" class="refresh-btn" :title="refreshTitle">⟳</button>
      </div>
    </div>

    <!-- 日历表格 -->
    <table class="calendar-table">
      <thead>
        <tr>
          <th v-if="showWeekNum" class="week-header">{{ isChineseLocale ? '周' : 'W' }}</th>
          <th v-for="(dayName, index) in dayNames"
              :key="dayName"
              :class="{ 'weekend-header': isWeekendColumn(index) }">
            {{ dayName }}
          </th>
        </tr>
      </thead>

      <!-- 表体 - 按周组织 -->
      <tbody>
        <tr v-for="week in monthWeeks" :key="`week-${week.weekNum}`" class="week-row">
          <!-- 周号列 -->
          <td v-if="showWeekNum" class="week-cell">
            <div class="week-content">
              <template v-if="weeklyEnabled">
                <button class="week-num-btn" @click.stop="openWeeklyNote(week)">{{ week.weekNum }}</button>
              </template>
              <template v-else>
                <div class="week-num">{{ week.weekNum }}</div>
              </template>
              <div class="week-marker" v-if="existWeeklyNotesMap.has(getWeekKey(week))">•</div>
              <div class="week-marker week-marker-empty" v-else></div>
            </div>
          </td>

          <!-- 日期单元格 -->
          <td v-for="date in week.days"
              :key="date.format('YYYY-MM-DD')"
              :class="getDayClasses(date)"
              class="day-cell">
            <div class="day-content"
                 @click.stop="openDailyNote(date)">
              <!-- 日期数字 -->
              <div class="day-number">{{ date.date() }}</div>

              <!-- 存在标记 -->
              <div class="day-marker" v-if="existDailyNotesMap.has(date.format('YYYY-MM-DD'))">•</div>
              <div class="day-marker day-marker-empty" v-else></div>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, watch, toRefs, onMounted, onBeforeUnmount } from 'vue';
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
  days: Dayjs[];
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

// 年月选择器状态
const monthPickerRef = ref<HTMLElement | null>(null);
const showYearPicker = ref(false);
const showMonthPicker = ref(false);

const months = computed(() => {
  // 显示 01..12
  const arr: string[] = [];
  for (let i = 1; i <= 12; i++) arr.push(i.toString().padStart(2, '0'));
  return arr;
});

const isChineseLocale = computed(() => {
  const lang = String(localeType.value || '').replace('-', '_').toLowerCase();
  return lang.startsWith('zh');
});

// 年份网格（3x3 中间为当前年，首尾为翻页按钮）
const yearGridCenter = ref(displayedMonth.value.year());

watch(showYearPicker, (v) => {
  if (v) {
    yearGridCenter.value = displayedMonth.value.year();
  }
});

const yearGridYears = computed(() => {
  const center = yearGridCenter.value;
  const arr: number[] = [];
  for (let offset = -3; offset <= 3; offset++) {
    arr.push(center + offset);
  }
  return arr;
});

function yearGridPrev() {
  // 翻到更早的一页（向前 7 年）
  yearGridCenter.value -= 7;
}

function yearGridNext() {
  // 翻到更晚的一页（向后 7 年）
  yearGridCenter.value += 7;
}

function toggleYearPicker() {
  showYearPicker.value = !showYearPicker.value;
  if (showYearPicker.value) showMonthPicker.value = false;
}

function toggleMonthPicker() {
  showMonthPicker.value = !showMonthPicker.value;
  if (showMonthPicker.value) showYearPicker.value = false;
}

function selectYear(y: number) {
  changeMonth(displayedMonth.value.year(y));
  showYearPicker.value = false;
}

function selectMonth(idx: number) {
  changeMonth(displayedMonth.value.month(idx));
  showMonthPicker.value = false;
}

function onDocumentClick(e: MouseEvent) {
  const target = e.target as Node;
  if (!monthPickerRef.value) return;
  if (!monthPickerRef.value.contains(target)) {
    showYearPicker.value = false;
    showMonthPicker.value = false;
  }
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
  return getWeekIsoKey(week.days[3], weekStart.value);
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
    const days = Array.from({ length: 7 }, (_, offset) => start.add(offset, 'day'));
    const weekNum = getWeekInfo(days[3], effectiveWeekRule.value, weekStart.value).week;
    weeks.push({ weekNum, days });
    start = start.add(7, 'day');
  }
  return weeks;
});

/**
 * 日期列标题（星期一到星期日等）
 */
const dayNames = computed(() => {
  const startDay = weekStart.value;
  // 中文短名（0=Sun .. 6=Sat）
  const chineseDays = ['日', '一', '二', '三', '四', '五', '六'];
  const dayNameArray = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const result: string[] = [];
  for (let i = 0; i < 7; i++) {
    const index = (startDay + i) % 7;
    if (isChineseLocale.value) {
      result.push(chineseDays[index]);
    } else {
      result.push(dayNameArray[index].toUpperCase());
    }
  }

  return result;
});

const todayLabel = computed(() => {
  if (isChineseLocale.value) return '今';
  if (localeType && typeof localeType.value === 'string' && localeType.value.startsWith('en')) return 'TODAY';
  return (locale && locale.value && locale.value.datePicker && locale.value.datePicker.today) || 'Today';
});

const refreshTitle = computed(() => {
  if (isChineseLocale.value) return '刷新';
  return 'Refresh';
});

/**
 * 获取日期的 CSS 类
 */
function getDayClasses(date: Dayjs) {
  const dateStr = date.format('YYYY-MM-DD');
  const isOtherMonth = !date.isSame(displayedMonth.value, 'month');
  // "Today" follows day-rollover hour so pre-rollover hours still highlight yesterday.
  const isToday = dateStr === today.value;
  const isWeekend = [0, 6].includes(date.day());
  const hasNote = existDailyNotesMap.value.has(dateStr);
  const isSelected = selectedDate.value === dateStr && !isOtherMonth;

  return {
    'other-month': isOtherMonth,
    'today': isToday,
    'weekend': isWeekend,
    'has-note': hasNote,
    'selected': isSelected
  };
}

/**
 * 判断列是否是周末（周六/周日）
 */
function isWeekendColumn(index: number): boolean {
  const startDay = weekStart.value;
  const dayOfWeek = (startDay + index) % 7;
  return dayOfWeek === 0 || dayOfWeek === 6; // 0=Sunday, 6=Saturday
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

function refreshExistDates() {
  showMessage(formatMsg('refreshing'), 1500);
  return reloadNotes(true);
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
  const target = week.days[3].toDate();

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

<style scoped lang="less">
.siyuan-calendar {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 6px; /* reduce horizontal whitespace */
  user-select: none;
}

// 导航栏
.calendar-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  margin-bottom: 8px;
  padding: 2px 4px;
  border-radius: 4px;
  background-color: var(--b3-theme-surface);
  gap: 8px;

  .nav-btn {
    padding: 2px 2px;
    border: none;
    background: var(--b3-theme-surface);
    color: var(--b3-theme-on-surface);
    border-radius: 2px;
    cursor: pointer;
    font-size: 12px;
    min-width: 12px;
    font-weight: 700;
    transition: background-color 0.2s;

    &:hover {
      background: var(--b3-theme-surface-hover);
    }

    &:active {
      opacity: 0.7;
    }
  }

  .nav-center {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 auto;
  }

  .nav-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .month-title {
    flex: 1;
    min-width: 0; /* allow to shrink when space is tight */
    text-align: center;
    font-weight: 500;
    font-size: 14px;
    color: var(--b3-theme-on-surface);
  }

  .today-btn {
    padding: 2px 2px;
    border: 1px solid var(--b3-theme-primary);
    background: var(--b3-theme-primary);
    color: var(--b3-theme-on-primary);
    border-radius: 2px;
    cursor: pointer;
    font-size: 12px;
    min-width: 20px;
    transition: opacity 0.2s;

    &:hover {
      opacity: 0.9;
    }

    &:active {
      opacity: 0.8;
    }
  }

  .refresh-btn {
    padding: 2px 2px;
    border: 1px solid var(--b3-border-color);
    background: var(--b3-theme-surface);
    color: var(--b3-theme-on-surface);
    border-radius: 2px;
    cursor: pointer;
    font-size: 12px;
    min-width: 20px;
    transition: opacity 0.2s;
    margin-left: 6px;

    &:hover { opacity: 0.9; }
    &:active { opacity: 0.8; }
  }
}

// 日历表格
.calendar-table {
  border-collapse: collapse;
  width: 100%;
  table-layout: fixed;
  flex: 1;
  border: none;
  border-radius: 4px;
  overflow: hidden;
  position: relative;

  thead {
    /* Use same background as week header for consistency */
    background-color: var(--b3-theme-surface);
    border-bottom: 3px solid var(--b3-theme-primary);
    position: relative;
    z-index: 3;

    th {
      padding: 2px 4px;
      text-align: center;
      font-size: 12px;
      font-weight: 600;
      color: var(--b3-theme-on-surface);
      text-transform: uppercase;
      letter-spacing: 0.1px;
      border: none;
      height: 20px;
      line-height: 20px;

      &.weekend-header {
        color: #e74c3c;
        font-weight: bold;
      }
    }
  }

  tbody {
    td {
      padding: 0;
      height: 42px;
      min-height: 42px;
      vertical-align: middle;
      position: relative;
      border: none;
    }
  }
}

// 周号列样式
.week-header {
  /* 与其他列等宽，移除固定宽度 */
  background-color: var(--b3-theme-surface);
  border-bottom: 3px solid var(--b3-theme-primary);
  color: var(--b3-theme-primary);
  text-align: center;
  padding: 0;
}

.week-cell {
  /* 与其他列等宽，使用右边框作为分割线 */
  background-color: var(--b3-theme-surface);
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  font-weight: 500;
  font-size: 12px;
  color: var(--b3-theme-primary);

}

.week-content {
  position: relative;
  width: 100%;
  height: 100%;
}

/* 周号悬停效果：字体加粗 */
.week-cell:hover .week-num,
.week-cell:hover .week-num-btn {
  font-weight: 800 !important;
}

/* 周号悬停覆盖层（与日期区悬停效果一致） */
.week-cell::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: var(--b3-theme-primary);
  opacity: 0;
  transition: opacity 0.16s ease;
  z-index: 0;
}
.week-cell:hover::after {
  opacity: 0.08;
}
.week-cell > * {
  position: relative;
  z-index: 1;
}

/* 使用表格内侧边框作为周列与日期列之间的分隔线 */
.calendar-table thead tr > .week-header + th,
.calendar-table tbody tr > .week-cell + td {
  border-left: 2px solid var(--b3-theme-primary) !important;
}

.calendar-table td, .calendar-table th {
  padding-left: 6px; /* ensure border visible and not overlapped */
}

.week-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--b3-theme-primary);
  font-weight: 600;
  min-width: 22px;
  height: 22px;
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}

.week-num-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  background: transparent;
  border: none;
  color: var(--b3-theme-primary);
  font-weight: 600;
  cursor: pointer;
  padding: 0;
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}

.week-marker {
  font-size: 14px;
  color: var(--b3-theme-accent);
  line-height: 1;
  height: 14px;
  width: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0px;
}

.week-marker-empty {
  visibility: hidden;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0px;
}

/* 竖直分割线（可见性更好，非表格边框） */
/* 移除绝对定位分割线，改用周号列右边框展示分割 */

// 周行悬停效果
.week-row {
  &:hover .day-content {
    background-color: var(--b3-theme-surface-hover);
  }
}

// 日期单元格
.day-cell {
  background-color: var(--b3-theme-surface);
  transition: background-color 0.2s;
  cursor: pointer;

  &.other-month {
    opacity: 0.6;
    background-color: var(--b3-theme-background);
  }

  &.weekend {
    background-color: rgba(255, 0, 0, 0.05);
  }

  &.today {
    .day-number {
      border: 2px solid var(--b3-theme-primary);
      border-radius: 3px;
      color: var(--b3-theme-primary);
      font-weight: bold;
      background-color: rgba(51, 97, 255, 0.05);
    }
  }

  &.selected {
    .day-number {
      border: 2px solid #2dc8a0;
      border-radius: 3px;
      color: #2dc8a0;
      font-weight: bold;
      background-color: rgba(45, 200, 160, 0.1);
    }
  }

  &.has-note {
    .day-marker {
      color: var(--b3-theme-accent);
    }
  }
}

// 日期内容
.day-content {
  position: relative;
  padding: 4px 4px;
  height: 100%;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.16s ease;
  border-radius: 6px;
  box-sizing: border-box; /* include padding in height calculation so overlay matches cell */
  overflow: hidden; /* prevent overlay from overflowing the cell */

  /* 覆盖层：在原背景上添加半透明主色覆盖，不影响子元素文字 */
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    background: var(--b3-theme-primary);
    opacity: 0; /* 默认不显示 */
    transition: opacity 0.16s ease;
    z-index: 0;
  }

  /* 悬停时显示覆盖层并加粗文字；不再提升或产生阴影 */
  &:hover::after {
    opacity: 0.08; /* 半透明覆盖强度：可根据需要微调 */
  }

  /* 让内部文本与标记置于覆盖层之上 */
  > * {
    position: relative;
    z-index: 1;
  }

  /* 悬停时加粗日期数字 */
  &:hover .day-number {
    font-weight: 700;
  }
}

// 日期数字
.day-number {
  font-size: 14px;
  font-weight: 500;
  color: var(--b3-theme-on-surface);
  transition: all 0.2s;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  box-sizing: border-box;
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}

// 存在标记（小点）
.day-marker {
  font-size: 14px;
  color: var(--b3-theme-accent);
  line-height: 1;
  height: 14px;
  width: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0px;
}

// 空标记（用于占位）
.day-marker-empty {
  visibility: hidden;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0px;
}

/* 年月选择下拉样式 */
.picker-dropdown {
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  margin-top: 4px;
  background: var(--b3-theme-surface);
  border: 1px solid var(--b3-border-color);
  border-radius: 4px;
  z-index: 20;
  max-height: 300px;
  overflow: auto;
  box-shadow: 0 6px 12px rgba(0,0,0,0.12);
}

.month-title {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.month-title-part {
  position: relative; /* 定位基准 */
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 3px;
  white-space: nowrap;
}
.month-title-part:hover { background: var(--b3-theme-surface-hover); }
.month-title-sep { color: var(--b3-theme-on-surface); }

/* 年份和月份样式：加粗，年份使用主题主色 */
.month-title-part.year-part {
  font-weight: 700;
  color: var(--b3-theme-primary);
}
.month-title-part.month-part {
  font-weight: 700;
}

/* 年份选择 3x3 网格样式 */
.year-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  padding: 6px;
}
.year-item {
  padding: 6px 8px;
  text-align: center;
  cursor: pointer;
  border-radius: 4px;
  color: var(--b3-theme-on-surface);
  background: transparent;
  font-weight: 600;
}
.year-item:hover {
  background: var(--b3-theme-surface-hover);
}
.year-item.current-year {
  color: var(--b3-theme-primary);
  background: rgba(45, 97, 255, 0.06);
  box-shadow: none;
}
.year-item.year-nav {
  font-weight: 700;
  color: var(--b3-theme-on-surface);
}

/* 月份选择 4x3 网格样式 */
.month-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  padding: 6px;
}
.month-item {
  padding: 6px 8px;
  text-align: center;
  cursor: pointer;
  border-radius: 4px;
  color: var(--b3-theme-on-surface);
  background: transparent;
  font-weight: 600;
}
.month-item:hover {
  background: var(--b3-theme-surface-hover);
}
</style>

<!-- 仅调整日历面板内的 Arco Tabs 内容顶部间距 -->
<style>
  .calendar-panel-root .arco-tabs-content {
    padding-top: 6px !important;
  }
</style>
