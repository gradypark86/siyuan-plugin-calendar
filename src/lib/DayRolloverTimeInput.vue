<template>
  <div class="time-input" role="group" :title="label" :aria-label="label">
    <input
      class="time-part"
      type="text"
      inputmode="numeric"
      maxlength="2"
      :value="hourText"
      :aria-label="hourAria"
      @focus="selectPart"
      @input="onHourInput"
      @blur="commitHour"
      @keydown.enter.prevent="commitHour"
    />
    <span class="time-sep" aria-hidden="true">:</span>
    <input
      class="time-part"
      type="text"
      inputmode="numeric"
      maxlength="2"
      :value="minuteText"
      :aria-label="minuteAria"
      @focus="selectPart"
      @input="onMinuteInput"
      @blur="commitMinute"
      @keydown.enter.prevent="commitMinute"
    />
  </div>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import {
  dayRolloverHour,
  dayRolloverMinute,
  i18n,
} from '@/hooks/useSiYuan';
import {
  isValidDayRolloverHour,
  isValidDayRolloverMinute,
  normalizeDayRolloverHour,
  normalizeDayRolloverMinute,
} from '@/utils/dayRollover';

const label = computed(
  () => i18n.value?.dayRolloverHour?.title || 'New day starts at'
);
const hourAria = computed(
  () => i18n.value?.dayRolloverHour?.hourLabel || 'Hour'
);
const minuteAria = computed(
  () => i18n.value?.dayRolloverHour?.minuteLabel || 'Minute'
);

const hourText = ref(pad2(normalizeDayRolloverHour(dayRolloverHour.value)));
const minuteText = ref(pad2(normalizeDayRolloverMinute(dayRolloverMinute.value)));

// Padding a first keystroke would fill maxlength before the second digit.
watch(dayRolloverHour, value => {
  if (hourText.value.length === 1 && Number(hourText.value) === value) return;
  hourText.value = pad2(normalizeDayRolloverHour(value));
});
watch(dayRolloverMinute, value => {
  if (minuteText.value.length === 1 && Number(minuteText.value) === value) return;
  minuteText.value = pad2(normalizeDayRolloverMinute(value));
});

function selectPart(event: FocusEvent) {
  (event.target as HTMLInputElement).select();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Keep only digits, at most 2 chars. */
function sanitizeDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 2);
}

function onHourInput(e: Event) {
  const target = e.target as HTMLInputElement;
  hourText.value = sanitizeDigits(target.value);
  target.value = hourText.value;
  // Commit as soon as valid so settings Confirm works without blur.
  if (isValidDayRolloverHour(hourText.value)) {
    dayRolloverHour.value = Number(hourText.value);
  }
}

function onMinuteInput(e: Event) {
  const target = e.target as HTMLInputElement;
  minuteText.value = sanitizeDigits(target.value);
  target.value = minuteText.value;
  if (isValidDayRolloverMinute(minuteText.value)) {
    dayRolloverMinute.value = Number(minuteText.value);
  }
}

function commitHour() {
  if (isValidDayRolloverHour(hourText.value)) {
    dayRolloverHour.value = Number(hourText.value);
  } else {
    // Invalid/empty on blur → fall back to midnight hour.
    dayRolloverHour.value = 0;
  }
  hourText.value = pad2(normalizeDayRolloverHour(dayRolloverHour.value));
}

function commitMinute() {
  if (isValidDayRolloverMinute(minuteText.value)) {
    dayRolloverMinute.value = Number(minuteText.value);
  } else {
    dayRolloverMinute.value = 0;
  }
  minuteText.value = pad2(normalizeDayRolloverMinute(dayRolloverMinute.value));
}
</script>

<style scoped>
.time-input {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 32px;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--b3-border-color);
  border-radius: 6px;
  background: var(--b3-theme-background);
  color: var(--b3-theme-on-surface);
}

.time-input:focus-within {
  border-color: var(--b3-theme-primary);
}

.time-part {
  box-sizing: border-box;
  width: 36px;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.time-part:focus {
  outline: 1px solid var(--b3-theme-primary);
  outline-offset: -1px;
  background: var(--b3-theme-primary-lightest);
}

.time-sep {
  font-weight: 600;
  opacity: 0.8;
  user-select: none;
}
</style>
