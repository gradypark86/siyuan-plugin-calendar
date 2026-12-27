<template>
  <button
    type="button"
    class="b3-button b3-button--outline"
    @click="backfillAttrs"
    :disabled="processing"
    :title="text.hint"
  >
    {{ processing ? text.processing : text.button }}
  </button>
</template>

<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue';
import { confirm, showMessage } from 'siyuan';
import { i18n, currentNotebook, weeklyBackfillVersion } from '@/hooks/useSiYuan';
import type { BackfillPlan } from '@/utils/backfill';

const processing = ref(false);

const text = computed(() => {
  const t = i18n.value?.backfillAttrs || {};
  return {
    button: t.button || 'Backfill Attributes',
    processing: t.processing || 'Processing...',
    hint: t.hint || 'Periodic notes created after v0.5.0 already have document attributes automatically. Only notes created before v0.5.0 need backfilling. This scans the weekly/monthly/yearly notes in the current notebook and adds missing attributes, so the calendar can still find them even if you change their storage paths later.',
    success: t.success || 'Backfilled {total} notes: {weekly} weekly, {monthly} monthly, {yearly} yearly.',
    nothingToBackfill: t.nothingToBackfill || 'No matching notes need attributes under the configured paths.',
    error: t.error || 'Failed to backfill attributes. Check console for details.',
    noNotebook: t.noNotebook || 'No notebook selected. Please select a notebook first.',
    title: t.title || 'Backfill attributes',
    confirm: t.confirm || 'Backfill {total} notes? {skipped} conflicts will be skipped.',
    summary: t.summary || 'Backfilled {total} notes. Skipped {skipped}, failed {failed}.',
  };
});

let disposed = false;
onBeforeUnmount(() => { disposed = true; });

function preview(plan: BackfillPlan, notebookName: string) {
  const prompt = text.value.confirm
    .replace('{total}', String(plan.entries.length))
    .replace('{skipped}', String(plan.skipped));
  // SiYuan's confirmation dialog accepts HTML. Keep notebook and path text literal.
  const list = document.createElement('div');
  list.style.cssText = 'white-space:pre-wrap;overflow:auto;max-height:35vh;margin-top:8px';
  list.textContent = [notebookName, ...plan.entries.map(entry => `${entry.key}  ${entry.path}`)].join('\n');
  return new Promise<boolean>(resolve => {
    confirm(text.value.title, prompt + list.outerHTML, () => resolve(true), () => resolve(false));
  });
}

async function backfillAttrs() {
  if (processing.value) return;
  const notebook = currentNotebook.value;
  if (!notebook) {
    showMessage(text.value.noNotebook, 3000, 'error');
    return;
  }
  processing.value = true;
  try {
    const counts = await notebook.backfillPeriodicNoteAttrs(async plan => {
      if (disposed || currentNotebook.value !== notebook) return false;
      const approved = await preview(plan, notebook.name);
      return approved && !disposed && currentNotebook.value === notebook;
    });
    if (counts.cancelled) return;
    // Updating attributes on existing notes does not emit a document creation event.
    if (counts.weekly && currentNotebook.value?.id === notebook.id) weeklyBackfillVersion.value++;
    const total = counts.weekly + counts.monthly + counts.yearly;
    if (counts.skipped || counts.failed) {
      const summary = text.value.summary
        .replace('{total}', String(total))
        .replace('{skipped}', String(counts.skipped))
        .replace('{failed}', String(counts.failed));
      showMessage(summary, 5000, counts.failed ? 'error' : 'info');
    } else if (!total) {
      showMessage(text.value.nothingToBackfill, 3000);
    } else {
      const msg = text.value.success
        .replace('{total}', String(total))
        .replace('{weekly}', String(counts.weekly))
        .replace('{monthly}', String(counts.monthly))
        .replace('{yearly}', String(counts.yearly));
      showMessage(msg, 5000);
    }
  } catch (e) {
    console.error('[backfillAttrs]', e);
    showMessage(text.value.error, 5000, 'error');
  } finally {
    processing.value = false;
  }
}
</script>

<style scoped>
.b3-button {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  min-height: 32px;
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: center;
}
</style>
