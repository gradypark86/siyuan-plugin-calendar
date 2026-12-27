<template>
  <div class="switch-container fn__flex-center">
    <input
      type="checkbox"
      class="b3-switch"
      :checked="weeklyEnabled && (autoCreateWeekly || autoCreateWeeklyForced)"
      :disabled="!weeklyEnabled || autoCreateWeeklyForced"
      @change="updatePreference"
      id="auto-create-weekly-checkbox"
    />
  </div>
</template>

<script setup lang="ts">
import { autoCreateWeekly, autoCreateWeeklyForced, weeklyEnabled } from '@/hooks/useSiYuan';

function updatePreference(event: Event) {
  if (weeklyEnabled.value && !autoCreateWeeklyForced.value) {
    autoCreateWeekly.value = (event.target as HTMLInputElement).checked;
  }
}
</script>

<style scoped>
.switch-container { display: flex; justify-content: flex-end; align-items: center; }
.b3-switch { cursor: pointer; }
</style>
