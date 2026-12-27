<template>
  <div class="settings-root">
    <div class="settings-nav" role="tablist" :aria-label="i18n.tabName" @keydown="onTabKey">
      <button
        v-for="tab in tabs"
        :id="'calendar-tab-' + tab.key"
        :key="tab.key"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab.key"
        :aria-controls="'calendar-page-' + tab.key"
        :tabindex="activeTab === tab.key ? 0 : -1"
        @click="activeTab = tab.key"
      >
        <svg aria-hidden="true"><use :href="'#' + tab.icon" /></svg>
        {{ i18n.settingsTabs?.[tab.key] || tab.label }}
      </button>
    </div>

    <div
      v-show="activeTab === 'basic'"
      id="calendar-page-basic"
      role="tabpanel"
      aria-labelledby="calendar-tab-basic"
      class="settings-page"
    >
      <label class="setting-row">
        {{ i18n.position?.title || 'Position' }}
        <SySelect />
      </label>
      <label class="setting-row">
        {{ i18n.weekStart?.title || 'Week starts on' }}
        <WeekStartSelect />
      </label>
      <label class="setting-row">
        {{ i18n.showWeekNum?.title || 'Show week number' }}
        <ShowWeekNumToggle />
      </label>
      <div class="setting-row">
        <div>
          {{ i18n.dayRolloverHour?.title || 'New day starts at' }}
          <p class="setting-hint">{{ i18n.dayRolloverHour?.hint }}</p>
        </div>
        <DayRolloverTimeInput />
      </div>
      <label class="setting-row">
        <span>
          {{ i18n.confirmCreateDailyNote?.title || 'Confirm before creating daily note' }}
          <span class="setting-hint">{{ i18n.confirmCreateDailyNote?.hint }}</span>
        </span>
        <ConfirmCreateDailyToggle />
      </label>
    </div>

    <div
      v-show="activeTab === 'periodic'"
      id="calendar-page-periodic"
      role="tabpanel"
      aria-labelledby="calendar-tab-periodic"
      class="settings-page"
    >
      <WeeklyNoteGroup />
    </div>

    <div
      v-show="activeTab === 'advanced'"
      id="calendar-page-advanced"
      role="tabpanel"
      aria-labelledby="calendar-tab-advanced"
      class="settings-page"
    >
      <label class="setting-row">
        <span>
          {{ i18n.weekNumRule?.title || 'Week number rule' }}
          <span class="setting-hint">{{ i18n.weekNumRule?.hint }}</span>
        </span>
        <WeekNumRuleSelect />
      </label>
      <div class="setting-row backfill-row">
        <div>
          {{ i18n.backfillAttrs?.title || 'Backfill periodic note attributes' }}
          <p class="setting-hint">{{ i18n.backfillAttrs?.hint }}</p>
          <span v-if="currentNotebook" class="notebook-name">
            <svg aria-hidden="true"><use href="#iconNotebook" /></svg>
            {{ currentNotebook.name }}
          </span>
        </div>
        <BackfillAttrsButton />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { currentNotebook, i18n } from '@/hooks/useSiYuan';
import SySelect from './SySelect.vue';
import WeekStartSelect from './WeekStartSelect.vue';
import WeekNumRuleSelect from './WeekNumRuleSelect.vue';
import ShowWeekNumToggle from './ShowWeekNumToggle.vue';
import WeeklyNoteGroup from './WeeklyNoteGroup.vue';
import DayRolloverTimeInput from './DayRolloverTimeInput.vue';
import ConfirmCreateDailyToggle from './ConfirmCreateDailyToggle.vue';
import BackfillAttrsButton from './BackfillAttrsButton.vue';

const tabs = [
  { key: 'basic', icon: 'iconCalendar', label: 'Panel settings' },
  { key: 'periodic', icon: 'iconFileText', label: 'Periodic notes' },
  { key: 'advanced', icon: 'iconAlignSettings', label: 'Advanced' },
] as const;
const activeTab = ref<typeof tabs[number]['key']>('basic');

function onTabKey(event: KeyboardEvent) {
  const index = tabs.findIndex(tab => tab.key === activeTab.value);
  let next: number;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      next = (index + 1) % tabs.length;
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      next = (index + tabs.length - 1) % tabs.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = tabs.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  activeTab.value = tabs[next].key;
  (event.currentTarget as HTMLElement).querySelectorAll('button')[next].focus();
}
</script>

<style scoped>
.settings-root {
  display: grid;
  grid-template-columns: 174px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  height: 100%;
  font-size: 14px;
  line-height: 1.5;
  color: var(--b3-theme-on-background);
  background: var(--b3-theme-background);
  overflow-wrap: anywhere;
}

.settings-nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 10px;
  background: var(--b3-theme-surface);
  border-right: 1px solid var(--b3-border-color);
  overflow: auto;
}

.settings-nav button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  flex: none;
  border: none;
  border-radius: var(--b3-border-radius, 6px);
  padding: 8px 10px;
  color: var(--b3-theme-on-background);
  background: transparent;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.settings-root svg {
  width: 16px;
  height: 16px;
  flex: none;
  fill: currentColor;
  color: var(--b3-theme-on-surface);
}

.settings-nav button:hover { background: var(--b3-list-hover); }

.settings-nav button[aria-selected="true"] {
  background: var(--b3-theme-primary-lightest);
  font-weight: 600;
}

.settings-nav button[aria-selected="true"] svg {
  color: var(--b3-theme-primary);
}

.settings-root :deep(button:focus-visible),
.settings-root :deep(.b3-switch:focus-visible) {
  outline: 2px solid var(--b3-theme-primary);
  outline-offset: 2px;
}

.settings-page {
  padding: 4px 24px 16px;
  overflow: auto;
  overscroll-behavior: contain;
}

#calendar-page-periodic { padding-bottom: 6px; }

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 16px 0;
  min-height: 32px;
}

.setting-row + .setting-row {
  border-top: 1px solid var(--b3-border-color);
}

.setting-row :deep(.b3-select) {
  flex: none;
  width: 150px;
  height: 32px;
  border-radius: var(--b3-border-radius, 6px);
}

.setting-row :deep(.time-input),
.setting-row :deep(.b3-button) {
  flex-shrink: 0;
  max-width: 45%;
}

.settings-root :deep(.b3-switch:disabled) { cursor: default; }

.setting-hint {
  display: block;
  margin: 6px 0 0;
  line-height: 1.6;
  font-size: 13px;
  color: var(--b3-theme-on-surface);
}

.notebook-name {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 13px;
}

@container (max-width: 640px) {
  .settings-root {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }

  .settings-nav {
    flex-direction: row;
    padding: 6px;
    border-right: 0;
    border-bottom: 1px solid var(--b3-border-color);
  }

  .settings-nav button {
    flex: 1;
    min-width: 0;
    justify-content: center;
    padding: 6px 4px;
    text-align: center;
    font-size: 13px;
    gap: 5px;
  }

  .settings-page { padding-inline: 16px; }
  .setting-row { gap: 12px; }
  .setting-row :deep(.b3-select) { width: min(150px, 46%); }
}

@container (max-width: 460px) {
  .settings-nav svg { display: none; }
  .setting-row { align-items: flex-start; }
  .setting-row :deep(.switch-container) { padding-top: 2px; }
  #calendar-page-advanced .setting-row {
    flex-direction: column;
  }
  #calendar-page-advanced :deep(.b3-select),
  .backfill-row :deep(.b3-button) {
    width: 100%;
    max-width: none;
  }
}
</style>
