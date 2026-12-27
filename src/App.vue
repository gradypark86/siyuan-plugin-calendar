<template>
  <div
    class="calendar-panel-root"
    role="region"
    :aria-label="i18n.tabName"
    @mousedown.stop
    @click.stop="dropdownVisible = false"
    @wheel.stop
  >
    <a-config-provider :locale="configLocale">
      <div class="calendar-tools">
        <a-select
          v-model="selectNotebookId"
          v-model:popup-visible="dropdownVisible"
          :options="notebooks"
          :field-names="{ value: 'id', label: 'name' }"
          :trigger-props="notebookTriggerProps"
          :placeholder="i18n.placeholder"
          :aria-label="i18n.placeholder"
          :title="selectedBook?.name || i18n.placeholder"
          size="small"
          allow-search
          @click.stop
        >
          <template #prefix>
            <svg aria-hidden="true"><use href="#iconNotebook" /></svg>
          </template>
        </a-select>
        <button type="button" :title="settingsTitle" :aria-label="settingsTitle" @click="emit('openSettings')">
          <svg aria-hidden="true"><use href="#iconSettings" /></svg>
        </button>
      </div>
      <CalendarView :notebook="currentNotebook" />
    </a-config-provider>
  </div>
</template>

<script lang="ts" setup>
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { Constants, showMessage } from 'siyuan';
import CalendarView from '@/components/CalendarView.vue';
import { lsNotebooks, strictRequest } from '@/api/api';
import { useLocale, formatMsg } from '@/hooks/useLocale';
import {
  eventBus, i18n, position, weekStart, currentNotebook, weeklyEnabled, weeklyPath,
  autoCreateWeeklyForced, effectiveWeekRule, dayRolloverHour, dayRolloverMinute,
} from '@/hooks/useSiYuan';
import { CusNotebook } from '@/utils/notebook';
import { getEffectiveToday } from '@/utils/dayRollover';
import { refreshSql } from './api/utils';

const emit = defineEmits<{ openSettings: [] }>();
const settingsTitle = computed(() => i18n.value.settingsTabs?.basic || 'Panel settings');
const popupClass = 'calendar-notebooks-' + getCurrentInstance()!.uid;
const notebookTriggerProps = {
  contentClass: ['calendar-notebook-popup', popupClass],
  // Arco mounts the dropdown on body. Tell SiYuan it belongs to the open menu.
  'data-menu': position.value === 'dock' ? undefined : 'true',
};
const { locale } = useLocale();
const configLocale = computed(() => ({ ...locale.value, weekStart: weekStart.value }));
const notebooks = shallowRef<Notebook[]>([]);
const selectNotebookId = ref<NotebookId>();
const selectedBook = computed(() => notebooks.value.find(book => book.id === selectNotebookId.value));
type NotebookStorage = { 'local-dailynoteid'?: NotebookId };
let savedNotebookId: NotebookId | undefined;
let storageWrite = Promise.resolve();
let cleanupDropdown: (() => void) | undefined;
const dropdownVisible = ref(false);
let initToken = 0;
let disposed = false;

function bindNotebookDropdownWheelFix() {
  if (disposed || !dropdownVisible.value || cleanupDropdown) return;
  const dropdown = document.querySelector<HTMLElement>('.' + popupClass + ' .arco-select-dropdown');
  if (!dropdown) return;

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

watch(dropdownVisible, visible => {
  if (visible) nextTick(bindNotebookDropdownWheelFix);
  else cleanupDropdown?.();
});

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
  box-sizing: border-box;
  width: 100%;
  max-height: 100%;
  min-width: 0;
  padding: 8px;
  overflow: auto;
  color: var(--b3-theme-on-background);
  line-height: 1.4;
  font-size: 14px;
  font-weight: 400;
}

.calendar-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.calendar-tools :deep(.arco-select-view-single) {
  min-width: 0;
  flex: 1;
  border-radius: var(--b3-border-radius, 6px);
  font-size: 13px;
}

.calendar-tools svg {
  fill: currentColor;
  width: 15px;
  height: 15px;
  color: var(--b3-theme-on-surface);
}

.calendar-tools button {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: var(--b3-border-radius, 6px);
  border: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
}

.calendar-tools button:hover {
  background: var(--b3-list-hover);
}

.calendar-tools button:focus-visible {
  outline: 2px solid var(--b3-theme-primary);
  outline-offset: -2px;
}
</style>
