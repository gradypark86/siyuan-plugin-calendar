<template>
  <section v-for="period in periods" :key="period.kind" class="period">
    <div class="period-heading">
      <button
        v-if="period.enabled.value"
        type="button"
        :aria-expanded="expanded === period.kind"
        :aria-controls="'paths-' + period.kind"
        @click="expanded = expanded === period.kind ? null : period.kind"
      >
        <svg aria-hidden="true"><use :href="expanded === period.kind ? '#iconDown' : '#iconRight'" /></svg>
        {{ i18n[period.kind]?.enable }}
      </button>
      <label v-else :for="period.kind + '-enabled-checkbox'">{{ i18n[period.kind]?.enable }}</label>
      <label>
        <span class="switch-label">{{ i18n[period.kind]?.enable }}</span>
        <component
          :is="period.toggle"
          @change="onToggle(period)"
        />
      </label>
    </div>

    <template v-if="period.enabled.value">
      <div v-if="!period.path.value.trim()" class="path-error" role="alert">
        {{ i18n[period.kind]?.pathRequired }}
      </div>
      <div v-show="expanded === period.kind" :id="'paths-' + period.kind" class="period-fields">
        <label class="field">
          {{ i18n[period.kind]?.pathLabel }}
          <textarea
            rows="2"
            v-model="period.path.value"
            :placeholder="period.placeholder"
            :aria-invalid="!period.path.value.trim()"
            :aria-label="i18n[period.kind]?.pathLabel"
            spellcheck="false"
            @keydown.enter="!$event.isComposing && $event.preventDefault()"
            @input.capture="singleLinePath"
          />
          <span class="hint">{{ i18n[period.kind]?.pathHint }}</span>
        </label>
        <label class="field">
          {{ i18n[period.kind]?.templateLabel }}
          <input
            v-model="period.templatePath.value"
            type="text"
            :placeholder="period.kind + '-template.md'"
            :aria-label="i18n[period.kind]?.templateLabel"
            spellcheck="false"
          />
          <span class="hint">{{ i18n[period.kind]?.templateHint }}</span>
        </label>
        <label v-if="period.kind === 'weekly'" class="automatic">
          <span>
            {{ i18n.autoCreateWeekly?.title }}
            <span class="hint">
              {{ autoCreateWeeklyForced ? i18n.autoCreateWeekly?.forcedHint : i18n.autoCreateWeekly?.hint }}
            </span>
          </span>
          <AutoCreateWeeklyToggle />
        </label>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import {
  weeklyEnabled, weeklyPath, weeklyTemplatePath,
  monthlyEnabled, monthlyPath, monthlyTemplatePath,
  yearlyEnabled, yearlyPath, yearlyTemplatePath,
  autoCreateWeeklyForced, i18n,
} from '@/hooks/useSiYuan';
import WeeklySettings from './WeeklySettings.vue';
import MonthlySettings from './MonthlySettings.vue';
import YearlySettings from './YearlySettings.vue';
import AutoCreateWeeklyToggle from './AutoCreateWeeklyToggle.vue';

const periods = [
  {
    kind: 'weekly', toggle: WeeklySettings, enabled: weeklyEnabled,
    path: weeklyPath, templatePath: weeklyTemplatePath,
    placeholder: '/Daily Notes/{{now | date "2006/01"}}/{{now | date "2006"}}-W{{weekly}}',
  },
  {
    kind: 'monthly', toggle: MonthlySettings, enabled: monthlyEnabled,
    path: monthlyPath, templatePath: monthlyTemplatePath,
    placeholder: '/Daily Notes/Monthly/{{now | date "2006/01"}}/{{now | date "2006-01"}}',
  },
  {
    kind: 'yearly', toggle: YearlySettings, enabled: yearlyEnabled,
    path: yearlyPath, templatePath: yearlyTemplatePath,
    placeholder: '/Daily Notes/Yearly/{{now | date "2006"}}',
  },
] as const;

type Period = typeof periods[number]['kind'];
const expanded = ref<Period | null>(periods.find(period => period.enabled.value)?.kind ?? null);

function onToggle(period: typeof periods[number]) {
  if (period.enabled.value) expanded.value = period.kind;
  else if (expanded.value === period.kind) expanded.value = null;
}

// Strip pasted line breaks before v-model reads the path. Let the IME finish first.
function singleLinePath(event: Event) {
  if ((event as InputEvent).isComposing) return;
  const field = event.target as HTMLTextAreaElement;
  if (field.value.includes('\n')) field.value = field.value.replace(/\n+/g, '');
}
</script>

<style scoped>
.period + .period {
  border-top: 1px solid var(--b3-border-color);
}

.period-heading,
.automatic {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.period-heading {
  padding-block: 6px;
  min-height: 32px;
  font-weight: 600;
}

.period-heading button,
.period-heading label[for] {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  text-align: start;
  border: 0;
  padding: 5px 4px;
  font: inherit;
  cursor: pointer;
  color: inherit;
  background: transparent;
  border-radius: var(--b3-border-radius, 6px);
}

.period-heading button:hover,
.period-heading label[for]:hover {
  background: var(--b3-list-hover);
}

.period-heading svg {
  width: 12px;
  height: 12px;
  fill: currentColor;
}

.switch-label {
  position: absolute;
  clip-path: inset(50%);
  width: 1px;
  height: 1px;
  overflow: hidden;
}

.period-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding-bottom: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  font-weight: 500;
}

.field input,
.field textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 10px;
  border-radius: var(--b3-border-radius, 6px);
  border: 1px solid var(--b3-border-color);
  color: var(--b3-theme-on-background);
  background: var(--b3-theme-surface);
  font: 13px/1.5 var(--b3-font-family-code, monospace);
}

.field textarea {
  field-sizing: content;
  min-height: 36px;
  max-height: 10em;
  overflow-wrap: anywhere;
  resize: vertical;
}

.field input:focus,
.field textarea:focus {
  border-color: var(--b3-theme-primary);
  outline: 2px solid var(--b3-theme-primary-lightest);
}

.field textarea[aria-invalid="true"] {
  border-color: var(--b3-theme-error);
}

.hint,
.path-error {
  display: block;
  color: var(--b3-theme-on-surface);
  font-size: 12px;
  line-height: 1.55;
  font-weight: 400;
}

.automatic .hint { margin-top: 2px; }

.path-error {
  color: var(--b3-theme-error);
  margin: 0 0 8px;
}
</style>
