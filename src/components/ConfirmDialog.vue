<template>
  <div v-if="isVisible" class="confirm-dialog-overlay">
    <div
      ref="dialog"
      class="confirm-dialog-container"
      role="alertdialog"
      aria-modal="true"
      :aria-label="title"
      :aria-description="message"
    >
      <div class="confirm-dialog-header">
        <span class="confirm-dialog-title">{{ title }}</span>
        <button type="button" class="b3-button confirm-dialog-close" :aria-label="cancelText" @click="handleCancel">
          ×
        </button>
      </div>
      <div class="confirm-dialog-content">
        {{ message }}
      </div>
      <div class="confirm-dialog-footer">
        <button ref="cancelButton" type="button" class="b3-button" @click="handleCancel">{{ cancelText }}</button>
        <button type="button" class="b3-button b3-button--primary" @click="handleConfirm">{{ confirmText }}</button>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import { nextTick, onUnmounted, ref } from 'vue';
import { i18n } from '@/hooks/useSiYuan';

const isVisible = ref(false);
const dialog = ref<HTMLElement>();
const cancelButton = ref<HTMLButtonElement>();
const message = ref('');
const title = ref(i18n.value?.msg?.pleaseConfirm || '请确认');
const confirmText = ref(i18n.value?.msg?.confirm || '确认');
const cancelText = ref(i18n.value?.msg?.cancel || '取消');
let resolveCallback: ((value: boolean) => void) | null = null;
let previousFocus: HTMLElement | null = null;

// 暴露给外部使用的方法
function showConfirm(
  msg: string,
  opts?: {
    title?: string;
    confirmText?: string;
    cancelText?: string;
  }
): Promise<boolean> {
  // A replacement prompt keeps the original return target.
  if (!isVisible.value) {
    previousFocus = document.activeElement as HTMLElement | null;
    document.addEventListener('keydown', handleKeyDown, true);
  }
  resolveCallback?.(false);
  return new Promise((resolve) => {
    message.value = msg;
    title.value = opts?.title || i18n.value?.msg?.pleaseConfirm || '请确认';
    confirmText.value = opts?.confirmText || i18n.value?.msg?.confirm || '确认';
    cancelText.value = opts?.cancelText || i18n.value?.msg?.cancel || '取消';
    resolveCallback = resolve;
    isVisible.value = true;
    void nextTick(() => {
      if (resolveCallback === resolve) cancelButton.value?.focus();
    });
  });
}

function finish(confirmed: boolean) {
  if (!resolveCallback) return;
  isVisible.value = false;
  document.removeEventListener('keydown', handleKeyDown, true);
  resolveCallback(confirmed);
  resolveCallback = null;
  const target = previousFocus;
  previousFocus = null;
  if (target?.isConnected) target.focus({ preventScroll: true });
}

function handleConfirm() {
  finish(true);
}

function handleCancel() {
  finish(false);
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' && event.key !== 'Tab') return;
  // The top-bar menu can be hidden without unmounting its Vue app.
  if (!dialog.value?.getClientRects().length) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.key === 'Escape') {
    handleCancel();
    return;
  }
  const buttons = Array.from(dialog.value.querySelectorAll('button'));
  const current = buttons.findIndex(button => button === document.activeElement);
  const offset = event.shiftKey ? -1 : 1;
  buttons[(current + offset + buttons.length) % buttons.length]?.focus();
}

onUnmounted(handleCancel);

defineExpose({ showConfirm, cancel: handleCancel });
</script>

<style scoped>
.confirm-dialog-overlay {
  position: fixed;
  inset: 0;
  box-sizing: border-box;
  padding: 12px;
  background: var(--b3-mask-background, rgba(0, 0, 0, 0.4));
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.confirm-dialog-container {
  box-sizing: border-box;
  background: var(--b3-theme-surface);
  color: var(--b3-theme-on-background);
  border: 1px solid var(--b3-border-color);
  border-radius: 8px;
  box-shadow: var(--b3-dialog-shadow, 0 8px 28px rgba(0, 0, 0, 0.18));
  width: min(100%, 360px);
  max-height: 100%;
  overflow: auto;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
  display: flex;
  flex-direction: column;
}

.confirm-dialog-header {
  padding: 10px 10px 0 16px;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
}

.confirm-dialog-title {
  font-weight: 600;
  font-size: 14px;
  line-height: 1.5;
}

.confirm-dialog-content {
  padding: 8px 16px 16px;
  font-size: 14px;
  line-height: 1.6;
  overflow: auto;
}

.confirm-dialog-footer {
  padding: 12px 16px;
  border-top: 1px solid var(--b3-border-color);
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.b3-button {
  box-sizing: border-box;
  height: 32px;
  padding: 0 12px;
  font-size: 14px;
  border-radius: 6px;
  border: 1px solid var(--b3-border-color);
  background: var(--b3-theme-surface);
  color: var(--b3-theme-on-surface);
  cursor: pointer;
}

.b3-button:focus-visible {
  outline: 2px solid var(--b3-theme-primary);
  outline-offset: 2px;
}

.b3-button:not(.b3-button--primary):hover {
  background: var(--b3-list-hover);
}

.b3-button--primary {
  background: var(--b3-theme-primary);
  color: var(--b3-theme-on-primary);
  border-color: var(--b3-theme-primary);
}

.b3-button--primary:hover {
  opacity: 0.9;
}

.confirm-dialog-close {
  flex: none;
  border: none;
  background: transparent;
  padding: 0;
  width: 30px;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
}
</style>
