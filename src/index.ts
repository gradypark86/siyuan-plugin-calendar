import App from './App.vue';
import { createApp, reactive, type App as VueApp } from 'vue';
import { Plugin, Menu, Dialog, getFrontend, showMessage } from 'siyuan';
import {
  app,
  i18n,
  isMobile,
  eventBus,
  position,
  weekStart,
  weekNumRule,
  showWeekNum,
  weeklyEnabled,
  autoCreateWeekly,
  autoCreateWeeklyForced,
  weeklyPath,
  weeklyTemplatePath,
  monthlyEnabled,
  monthlyPath,
  monthlyTemplatePath,
  yearlyEnabled,
  yearlyPath,
  yearlyTemplatePath,
  dayRolloverHour,
  dayRolloverMinute,
  confirmCreateDailyNote,
} from './hooks/useSiYuan';
import SettingsTabs from './lib/SettingsTabs.vue';
import { strictRequest } from './api/api';
import './index.less';
import { normalizeDayRolloverHour, normalizeDayRolloverMinute } from './utils/dayRollover';
import { ensureSpeedSwitchModule, unregisterSpeedSwitchModule } from './integrations/speed-switch';

const STORAGE_NAME = 'arco-calendar-entry';

// Vue unwraps the primitive settings refs. A shallow copy is a stable snapshot
// for storage and for cancelling the live preview in the settings dialog.
const settings = reactive({
  position, weekStart, weekNumRule, showWeekNum,
  weeklyEnabled, autoCreateWeekly, weeklyPath, weeklyTemplatePath,
  monthlyEnabled, monthlyPath, monthlyTemplatePath,
  yearlyEnabled, yearlyPath, yearlyTemplatePath,
  dayRolloverHour, dayRolloverMinute, confirmCreateDailyNote,
});

function normalizeSettings(data: Partial<typeof settings>) {
  const weeklyPathValue = String(data.weeklyPath ?? '').trim();
  const monthlyPathValue = String(data.monthlyPath ?? '').trim();
  const yearlyPathValue = String(data.yearlyPath ?? '').trim();
  return {
    position: data.position === 'dock' || data.position === 'top-right' ? data.position : 'top-left',
    weekStart: Number(data.weekStart) === 0 ? 0 : 1,
    weekNumRule: data.weekNumRule === 'iso' ? 'iso' : 'calendar',
    showWeekNum: Boolean(data.showWeekNum),
    weeklyEnabled: Boolean(data.weeklyEnabled && weeklyPathValue),
    autoCreateWeekly: Boolean(data.autoCreateWeekly),
    weeklyPath: weeklyPathValue,
    weeklyTemplatePath: String(data.weeklyTemplatePath ?? ''),
    monthlyEnabled: Boolean(data.monthlyEnabled && monthlyPathValue),
    monthlyPath: monthlyPathValue,
    monthlyTemplatePath: String(data.monthlyTemplatePath ?? ''),
    yearlyEnabled: Boolean(data.yearlyEnabled && yearlyPathValue),
    yearlyPath: yearlyPathValue,
    yearlyTemplatePath: String(data.yearlyTemplatePath ?? ''),
    dayRolloverHour: normalizeDayRolloverHour(data.dayRolloverHour),
    dayRolloverMinute: normalizeDayRolloverMinute(data.dayRolloverMinute),
    confirmCreateDailyNote: data.confirmCreateDailyNote !== false,
  };
}

function reportSettingsError(error: unknown) {
  console.error('[calendar] failed to save settings', error);
  showMessage(i18n.value.msg?.saveSettingsFailed || 'Failed to save calendar settings. Try again.', 5000, 'error');
}

export default class ArcoCalendarPlugin extends Plugin {
  private topEle!: HTMLElement;
  private menuEle!: HTMLElement;
  private calendarMenu?: Menu;
  private menuVueApp: VueApp | null = null;
  private dockVueApp: VueApp | null = null;
  private settingsDialog: Dialog | null = null;
  private savingSettings = false;
  private unloaded = false;

  async onload() {
    this.unloaded = false;
    i18n.value = this.i18n;
    app.value = this.app;
    eventBus.value = this.eventBus;
    isMobile.value = ['mobile', 'browser-mobile'].includes(getFrontend());
    await this.init();
    if (this.unloaded) return;
    // Optional integration: the Calendar plugin remains fully usable when
    // LvSpeed Switch is absent or does not expose the home-module API.
    ensureSpeedSwitchModule(() => this.openCalendar());
  }

  onLayoutReady() {
    if (this.unloaded) return;
    // LvSpeed Switch may finish loading after Calendar's onload. This call
    // joins the bounded retry started above (if one is still pending).
    ensureSpeedSwitchModule(() => this.openCalendar());
  }

  onunload() {
    this.unloaded = true;
    unregisterSpeedSwitchModule();
    this.settingsDialog?.destroy();
    this.menuVueApp?.unmount();
    this.menuVueApp = null;
    this.dockVueApp?.unmount();
    this.dockVueApp = null;
    this.topEle?.remove();
    this.menuEle?.remove();
  }

  private async init() {
    const data = await this.loadData(STORAGE_NAME).catch(error => {
      console.warn('[calendar] failed to read settings', error);
      return undefined;
    });
    if (this.unloaded) return;
    // Missing data and temporarily inaccessible storage can both yield an empty
    // string. Persist only when the user confirms the settings dialog.
    Object.assign(settings, normalizeSettings(data && typeof data === 'object' ? data : {}));
    autoCreateWeeklyForced.value = false;
    if (position.value === 'top-left') {
      this.addTopItem('left');
    } else if (position.value === 'top-right') {
      this.addTopItem('right');
    } else if (position.value === 'dock') {
      this.addDockItem();
    }
  }

  openSetting() {
    if (this.settingsDialog || this.savingSettings || this.unloaded) return;
    const settingsSnapshot = { ...settings };
    let settingsSaved = false;
    let closed = false;
    let settingsApp: VueApp | undefined;
    const cancelLabel = i18n.value?.msg?.cancel || 'Cancel';
    const saveLabel = window.siyuan.languages?.save || i18n.value?.msg?.confirm || 'Save';
    const title =
      this.displayName ||
      this.i18n?.tabName ||
      this.name ||
      'Calendar';

    const dialog = new Dialog({
      title,
      content: `
        <div id="calendar-setting-panel" class="calendar-setting-dialog__panel"></div>
        <div class="b3-dialog__action">
          <button class="b3-button b3-button--cancel" data-action="cancel">${cancelLabel}</button>
          <div class="fn__space"></div>
          <button class="b3-button" data-action="save">${saveLabel}</button>
        </div>
      `,
      width: isMobile.value ? '100%' : 'min(50rem, calc(100vw - 24px))',
      height: isMobile.value ? '100%' : 'min(34rem, calc(100vh - 24px))',
      destroyCallback: () => {
        closed = true;
        settingsApp?.unmount();
        this.settingsDialog = null;
        if (!settingsSaved && !this.savingSettings) Object.assign(settings, settingsSnapshot);
      },
    });
    this.settingsDialog = dialog;

    dialog.element.querySelector('.b3-dialog__container')?.classList.add('calendar-setting-dialog');

    const mountEl = dialog.element.querySelector(
      '#calendar-setting-panel'
    ) as HTMLElement | null;
    if (mountEl) {
      settingsApp = createApp(SettingsTabs);
      settingsApp.mount(mountEl);
    }

    const cancelBtn = dialog.element.querySelector('[data-action="cancel"]') as HTMLButtonElement | null;
    const saveBtn = dialog.element.querySelector('[data-action="save"]') as HTMLButtonElement | null;
    cancelBtn?.addEventListener('click', () => {
      if (!this.savingSettings) dialog.destroy();
    });
    saveBtn?.addEventListener('click', async () => {
      if (this.savingSettings || closed) return;
      this.savingSettings = true;
      saveBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
      mountEl?.setAttribute('inert', '');
      const next = normalizeSettings(settings);
      try {
        await this.saveData(STORAGE_NAME, next);
      } catch (error) {
        // The host can close a dialog via Escape while storage is still pending.
        if (closed) Object.assign(settings, settingsSnapshot);
        if (!this.unloaded) reportSettingsError(error);
        return;
      } finally {
        this.savingSettings = false;
        saveBtn.disabled = false;
        if (cancelBtn) cancelBtn.disabled = false;
        mountEl?.removeAttribute('inert');
      }
      if (this.unloaded) return;

      const disabled: string[] = [];
      if (settings.weeklyEnabled && !next.weeklyEnabled) disabled.push(i18n.value.weekly?.pathLabel || 'Weekly notes path');
      if (settings.monthlyEnabled && !next.monthlyEnabled) disabled.push(i18n.value.monthly?.pathLabel || 'Monthly notes path');
      if (settings.yearlyEnabled && !next.yearlyEnabled) disabled.push(i18n.value.yearly?.pathLabel || 'Yearly notes path');
      Object.assign(settings, next);
      settingsSaved = true;
      if (!closed) dialog.destroy();
      if (disabled.length) {
        const message = i18n.value.msg?.periodicPathAutoDisabled || 'Disabled notes with empty storage paths ({items}).';
        showMessage(message.replace('{items}', disabled.join('、')));
      }

      // The entry point is registered on plugin load. Other settings are reactive.
      if (settingsSnapshot.position !== next.position) {
        try {
          await strictRequest<void>('/api/ui/reloadUI');
        } catch (error) {
          console.warn('[calendar] failed to reload the interface', error);
          showMessage(i18n.value.msg?.reloadFailed || 'Settings saved. Reload SiYuan to move the calendar.', 5000, 'error');
        }
      }
    });
  }

  private openCalendar(direction?: 'left' | 'right') {
    if (!this.menuEle) return;

    let rect = this.topEle?.getBoundingClientRect();
    // If the top-bar button is hidden in the overflow menu, use that menu's
    // rectangle just as the normal top-bar callback does.
    if (!rect || rect.width === 0) {
      const more = document.querySelector('#barMore') as HTMLElement | null;
      if (!more) return;
      rect = more.getBoundingClientRect();
    }

    const active = document.activeElement;
    const editor = !isMobile.value && active instanceof HTMLElement && active.isContentEditable ? active : null;
    const menu = new Menu('Calendar', () => {
      // Restore editing only if the user hasn't moved to another document or control.
      if (editor && this.menuEle.contains(document.activeElement) && editor.getClientRects().length) {
        editor.focus({ preventScroll: true });
      }
    });
    this.calendarMenu = menu;
    menu.addItem({ element: this.menuEle });
    if (isMobile.value) {
      menu.fullscreen();
    } else {
      menu.open({
        x: direction === 'right' ? rect.right : rect.left,
        y: rect.bottom,
        isLeft: direction !== 'left',
      });
      if (editor && document.activeElement === editor && this.menuEle.isConnected) {
        this.menuEle.focus({ preventScroll: true });
      }
    }
  }

  private addTopItem(direction: 'left' | 'right') {
    this.topEle = this.addTopBar({
      icon: 'iconCalendar',
      title: this.i18n.openCalendar,
      position: direction,
      callback: () => this.openCalendar(direction),
    });
    this.menuVueApp?.unmount();
    this.menuEle?.remove();
    this.menuEle = document.createElement('div');
    this.menuEle.tabIndex = -1;
    this.menuVueApp = createApp(App, {
      onOpenSettings: () => {
        this.calendarMenu?.close();
        this.openSetting();
      },
    });
    this.menuVueApp.mount(this.menuEle);
  }

  private addDockItem() {
    const _plugin = this;
    this.addDock({
      config: {
        position: 'RightTop',
        size: { width: 300, height: 0 },
        icon: 'iconCalendar',
        title: _plugin.i18n.tabName,
        show: true,
      },
      data: {},
      type: 'dock_tab',
      init: dock => {
        this.dockVueApp?.unmount();
        this.dockVueApp = createApp(App, { onOpenSettings: () => this.openSetting() });
        this.dockVueApp.mount(dock.element);
      },
    });
  }

  uninstall() {
      // 卸载插件时删除插件数据
      // Delete plugin data when uninstalling the plugin
      this.removeData(STORAGE_NAME).catch(e => {
          showMessage(`uninstall [${this.name}] remove data [${STORAGE_NAME}] fail: ${e.msg}`);
      });
  }
}
