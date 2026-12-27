<template>
  <div class="calendar-panel-root" @mousedown.stop @click.stop @wheel.stop>
    <a-config-provider :locale="configLocale">
      <a-tabs style="width: 100%">
        <template #extra>
          <div style="display:flex; gap:8px; align-items:center;">
            <a-select
              v-model="selectNotebookId"
              :options="notebooks"
              :field-names="{ value: 'id', label: 'name' }"
              :style="{ width: '160px', marginRight: '5px' }"
              :placeholder="i18n.placeholder"
              allow-search
              @popup-visible-change="handleNotebookDropdownVisibleChange"
              @mousedown.stop
              @click.stop
            >
            </a-select>
          </div>
        </template>
        <a-tab-pane key="1">
          <template #title> {{ i18n.tabName }} </template>
          <CalendarView :notebook="currentNotebook" />
        </a-tab-pane>
      </a-tabs>
    </a-config-provider>
  </div>
</template>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Constants, showMessage } from 'siyuan';
import CalendarView from '@/components/CalendarView.vue';
import { lsNotebooks, strictRequest } from '@/api/api';
import { useLocale, formatMsg } from '@/hooks/useLocale';
import {
  eventBus, i18n, weekStart, currentNotebook, weeklyEnabled, weeklyPath,
  autoCreateWeeklyForced, effectiveWeekRule, dayRolloverHour, dayRolloverMinute,
} from '@/hooks/useSiYuan';
import { CusNotebook } from '@/utils/notebook';
import { getEffectiveToday } from '@/utils/dayRollover';
import { refreshSql } from './api/utils';

const { locale } = useLocale();
const configLocale = computed(() => ({ ...locale.value, weekStart: weekStart.value }));
const notebooks = shallowRef<Notebook[]>([]);
const selectNotebookId = ref<NotebookId>();
const selectedBook = computed(() => notebooks.value.find(book => book.id === selectNotebookId.value));
type NotebookStorage = { 'local-dailynoteid'?: NotebookId };
let savedNotebookId: NotebookId | undefined;
let storageWrite = Promise.resolve();
let cleanupDropdown: (() => void) | undefined;
let dropdownVisible = false;
let initToken = 0;
let disposed = false;

function bindNotebookDropdownWheelFix() {
  if (disposed || !dropdownVisible || cleanupDropdown) return;
  const dropdowns = document.querySelectorAll('.arco-select-dropdown');
  if (!dropdowns.length) return;

  const dropdown = dropdowns[dropdowns.length - 1] as HTMLElement;

  const stopBubbleHandler = (e: Event) => {
    e.stopPropagation();
  };

  const wheelHandler = (e: WheelEvent) => {
    const target = e.target as HTMLElement | null;
    const scrollContainer =
      (target?.closest('.arco-virtual-list-holder') as HTMLElement | null) ||
      (target?.closest('.arco-scrollbar-container') as HTMLElement | null) ||
      (dropdown.querySelector('.arco-virtual-list-holder') as HTMLElement | null) ||
      (dropdown.querySelector('.arco-scrollbar-container') as HTMLElement | null) ||
      dropdown;

    const prevTop = scrollContainer.scrollTop;
    scrollContainer.scrollTop += e.deltaY;
    if (scrollContainer.scrollTop !== prevTop) {
      e.preventDefault();
    }
    e.stopPropagation();
  };

  dropdown.addEventListener('mousedown', stopBubbleHandler);
  dropdown.addEventListener('click', stopBubbleHandler);
  dropdown.addEventListener('wheel', wheelHandler, { passive: false });
  cleanupDropdown = () => {
    dropdown.removeEventListener('mousedown', stopBubbleHandler);
    dropdown.removeEventListener('click', stopBubbleHandler);
    dropdown.removeEventListener('wheel', wheelHandler);
    cleanupDropdown = undefined;
  };
}

function handleNotebookDropdownVisibleChange(visible: boolean) {
  dropdownVisible = visible;
  if (visible) nextTick(bindNotebookDropdownWheelFix);
  else cleanupDropdown?.();
}

async function init() {
  const token = ++initToken;
  const [list, storage] = await Promise.allSettled([
    lsNotebooks(),
    strictRequest<NotebookStorage | null>('/api/storage/getLocalStorage'),
  ]);
  if (disposed || token !== initToken) return;

  if (list.status === 'rejected' || !Array.isArray(list.value?.notebooks)) {
    showMessage(formatMsg('notNoteBook'), 5000, 'error');
    return;
  }
  savedNotebookId = storage.status === 'fulfilled' ? storage.value?.['local-dailynoteid'] : undefined;
  const available = list.value.notebooks.filter(book => !book.closed);
  const selected = available.find(book => book.id === selectNotebookId.value)
    ?? available.find(book => book.id === savedNotebookId);
  notebooks.value = available;
  selectNotebookId.value = selected?.id;
}

// Serialize changes to SiYuan's shared daily-note notebook, including A → B → A.
function rememberNotebook(bookId: NotebookId) {
  storageWrite = storageWrite.then(async () => {
    if (bookId !== selectNotebookId.value || bookId === savedNotebookId) return;
    await strictRequest<void>('/api/storage/setLocalStorageVal', {
      app: Constants.SIYUAN_APPID,
      key: 'local-dailynoteid',
      val: bookId,
    });
    savedNotebookId = bookId;
  }).catch(error => {
    console.warn('[calendar] failed to save the selected notebook', error);
  });
}

watch(selectedBook, async (book, _, onCleanup) => {
  currentNotebook.value = undefined;
  if (!book) return;

  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  try {
    const notebook = await CusNotebook.build(book);
    if (cancelled || selectedBook.value !== book) return;
    currentNotebook.value = notebook;
    rememberNotebook(book.id);
  } catch (error) {
    if (cancelled || selectedBook.value !== book) return;
    selectNotebookId.value = undefined;
    console.error('[calendar] failed to load the selected notebook', error);
    showMessage(formatMsg('notNoteBook'), 5000, 'error');
  }
});

watch(
  [currentNotebook, weeklyEnabled, weeklyPath, weekStart, effectiveWeekRule, dayRolloverHour, dayRolloverMinute],
  ([notebook, enabled, path], _, onCleanup) => {
    autoCreateWeeklyForced.value = false;
    if (!notebook || !enabled || !path.trim()) return;

    // Path edits arrive on each keystroke. Discard results from previous edits or notebooks.
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const forced = await notebook.refreshWeeklyPathOverlap(getEffectiveToday());
        if (!cancelled && currentNotebook.value === notebook) autoCreateWeeklyForced.value = forced;
      } catch (error) {
        if (!cancelled) console.warn('[calendar] failed to compare weekly and daily paths', error);
      }
    }, 200);
    onCleanup(() => {
      cancelled = true;
      clearTimeout(timer);
    });
  }
);

void init();
const mainEventBus = eventBus.value;
const wsMainHandler = async ({ detail }: CustomEvent<{ cmd: string }>) => {
  if (['createnotebook', 'mount', 'unmount'].includes(detail?.cmd)) {
    await refreshSql().catch(error => console.warn('[calendar] failed to flush the notebook index', error));
    if (!disposed) await init();
  }
};
mainEventBus?.on('ws-main', wsMainHandler);

onBeforeUnmount(() => {
  disposed = true;
  mainEventBus?.off('ws-main', wsMainHandler);
  cleanupDropdown?.();
  currentNotebook.value = undefined;
  autoCreateWeeklyForced.value = false;
});
</script>

<style scoped>
.calendar-panel-root {
  width: 100%;
}
</style>
