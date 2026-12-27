import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createRenderer, h, nextTick, shallowRef } from 'vue';
import Calendar from '@/components/Calendar.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import BackfillAttrsButton from '@/lib/BackfillAttrsButton.vue';
import DayRolloverTimeInput from '@/lib/DayRolloverTimeInput.vue';
import { CusNotebook } from '@/utils/notebook';
import * as settings from '@/hooks/useSiYuan';
import { messages, opened, setupKernel } from './kernel.mjs';

// Run the actual setup, watchers and lifecycle with a headless Vue renderer.
function mountPanel(t, component, props) {
  globalThis.document = new EventTarget();
  const renderer = createRenderer({
    createComment: () => ({}),
    insert(node, parent) { node.parent = parent; },
    parentNode: node => node.parent,
    nextSibling: () => null,
    remove() {},
  });
  let panel;
  const wrapper = {
    ...component,
    setup(props, context) {
      panel = component.setup(props, context);
      return () => null;
    },
  };
  const app = renderer.createApp({ render: () => h(wrapper, props()) });
  app.mount({});
  t.after(() => app.unmount());
  return panel;
}

function setupCalendar(t) {
  const kernel = setupKernel(t);
  settings.confirmCreateDailyNote.value = false;
  const book = new CusNotebook('box', 'A', '/Daily/[[dateSlot]]', '');
  const selection = shallowRef(book);
  const calendar = mountPanel(t, Calendar, () => ({ notebook: selection.value }));
  return { kernel, book, selection, calendar };
}

test('switching notebooks during parent initialization prevents a write to the new notebook', async t => {
  const { book, selection, calendar, kernel } = setupCalendar(t);
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  book.ensurePeriodNotes = () => {
    started.resolve();
    return wait.promise;
  };
  const operation = calendar.openDailyNote(new Date());
  await started.promise;
  selection.value = new CusNotebook('B', 'B', '/Other', '');
  await nextTick();
  wait.resolve();
  await operation;
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.deepEqual(opened, []);
});

test('completion of a previous notebook write cannot replace the new notebook cache', async t => {
  const { book, selection, calendar, kernel } = setupCalendar(t);
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  book.createDailyNote = () => {
    started.resolve();
    return wait.promise;
  };
  const date = new Date(2026, 11, 4);
  const operation = calendar.openDailyNote(date);
  await started.promise;
  kernel.doc('B-doc', '/Archive', { 'custom-dailynote-20261204': '20261204' }, 'B');
  selection.value = new CusNotebook('B', 'B', '/Other', '');
  await nextTick();
  await tick();
  wait.resolve({ id: 'A-doc', created: true });
  await operation;
  await calendar.openDailyNote(date);
  assert.deepEqual(opened, ['B-doc']);
});

test('a slow creation updates its marker without reopening over a newer selection', async t => {
  const { book, kernel, calendar } = setupCalendar(t);
  const first = calendar.displayedMonth.value.date(4);
  const second = first.date(5);
  const key = second.format('YYYYMMDD');
  kernel.doc('second', '/Archive', { ['custom-dailynote-' + key]: key });
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  book.createDailyNote = () => {
    started.resolve();
    return pending.promise;
  };
  const opening = calendar.openDailyNote(first);
  await started.promise;
  await calendar.openDailyNote(second);
  pending.resolve({ id: 'first', created: true });
  await opening;
  assert.deepEqual(opened, ['second']);
  assert.equal(calendar.existDailyNotesMap.value.get(first.format('YYYY-MM-DD')), 'first');

  const weekly = Promise.withResolvers();
  const weekStarted = Promise.withResolvers();
  book.openOrCreateWeeklyNote = () => {
    weekStarted.resolve();
    return weekly.promise;
  };
  const week = calendar.monthWeeks.value[0];
  const weekOpening = calendar.openWeeklyNote(week);
  await weekStarted.promise;
  await calendar.openDailyNote(first);
  weekly.resolve({ id: 'week', created: true });
  await weekOpening;
  assert.deepEqual(opened, ['second', 'first']);
  assert.equal(calendar.existWeeklyNotesMap.value.get(calendar.getWeekKey(week)), 'week');
});

for (const kind of ['daily', 'weekly']) {
  test(`reselecting a pending ${kind} note opens it once after visiting another date`, async t => {
    const { kernel, calendar } = setupCalendar(t);
    const weekly = kind === 'weekly';
    if (weekly) {
      settings.showWeekNum.value = true;
      settings.weeklyEnabled.value = true;
      settings.weeklyPath.value = '/Week-{{year}}-{{weekly}}';
      t.after(() => {
        settings.showWeekNum.value = false;
        settings.weeklyEnabled.value = false;
        settings.weeklyPath.value = '';
      });
    }
    const first = calendar.displayedMonth.value.date(4);
    const second = first.date(5);
    const key = second.format('YYYYMMDD');
    kernel.doc('folder', '/Daily');
    kernel.doc('second', '/Archive', { ['custom-dailynote-' + key]: key });
    const pending = Promise.withResolvers();
    kernel.intercept = name => name === 'createDocByParent' ? pending.promise : undefined;
    const clickFirst = () => weekly
      ? calendar.openWeeklyNote(calendar.monthWeeks.value[1])
      : calendar.openDailyNote(first);

    const opening = clickFirst();
    await tick();
    assert.equal(kernel.count('createDocByParent'), 1);
    await calendar.openDailyNote(second);
    const reselecting = clickFirst();
    pending.resolve();
    await Promise.all([opening, reselecting]);

    const writes = kernel.calls.filter(call => call.name === 'createDocByParent');
    assert.equal(writes.length, 1);
    assert.deepEqual([...opened], ['second', writes[0].body.id]);
    if (!weekly) assert.equal(calendar.getDayClasses(first).selected, true);
  });
}

test('returning to a month can reopen a date while its old lookup is pending', async t => {
  const { book, kernel, calendar } = setupCalendar(t);
  const date = calendar.displayedMonth.value.date(4);
  const pending = Promise.withResolvers();
  t.mock.method(book, 'findDailyNote', () => pending.promise, { times: 1 });
  const original = calendar.openDailyNote(date);
  await tick();
  calendar.nextMonth();

  const key = date.format('YYYYMMDD');
  kernel.doc('returned', '/Archive', { ['custom-dailynote-' + key]: key });
  const returning = calendar.openDailyNote(date);
  await tick();
  const beforeLateLookup = [...opened];
  pending.resolve('stale');
  await Promise.all([original, returning]);

  assert.deepEqual(beforeLateLookup, ['returned']);
  assert.deepEqual(opened, ['returned']);
  assert.equal(calendar.existDailyNotesMap.value.get(date.format('YYYY-MM-DD')), 'returned');
});

test('clicking a date during navigation waits for the target month and opens the moved note', async t => {
  const { kernel, calendar } = setupCalendar(t);
  await tick();
  const wait = Promise.withResolvers();
  const next = calendar.displayedMonth.value.add(1, 'month').date(4);
  const key = next.format('YYYYMMDD');
  kernel.doc('archived', '/Archive', { ['custom-dailynote-' + key]: key });
  kernel.intercept = (name, body) => {
    if (name === 'sql' && body.stmt.includes('LIKE')) return wait.promise;
  };
  calendar.nextMonth();
  const operation = calendar.openDailyNote(next);
  await tick();
  assert.deepEqual(opened, []);
  wait.resolve({ code: 0, data: [{ id: 'archived', name: 'custom-dailynote-' + key }] });
  await operation;
  assert.deepEqual(opened, ['archived']);
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.equal(kernel.count('getNotebookConf'), 0);
});

test('a cross-month click can use a completed refresh while the original read is still pending', async t => {
  const { book, kernel, calendar } = setupCalendar(t);
  await tick();
  const date = calendar.displayedMonth.value.add(1, 'month').date(1);
  const key = date.format('YYYYMMDD');
  kernel.doc('moved', '/Archive', { ['custom-dailynote-' + key]: key });
  const pending = Promise.withResolvers();
  t.mock.method(book, 'getExistDailyNote', () => pending.promise, { times: 1 });

  const opening = calendar.openDailyNote(date);
  await calendar.refreshExistDates();
  await tick();
  const beforeLateRead = [...opened];
  pending.resolve([]);
  await opening;
  assert.deepEqual(beforeLateRead, ['moved']);
  assert.deepEqual(opened, ['moved']);
  assert.equal(calendar.existDailyNotesMap.value.get(date.format('YYYY-MM-DD')), 'moved');
  assert.equal(kernel.count('createDocByParent'), 0);
});

test('an open calendar picks up a new daily target for both weekly overlap and creation', async t => {
  const { kernel, calendar } = setupCalendar(t);
  settings.weeklyEnabled.value = true;
  settings.weeklyPath.value = '/NewParent';
  t.after(() => {
    settings.weeklyEnabled.value = false;
    settings.weeklyPath.value = '';
  });
  kernel.endpoints.getNotebookConf = () => ({
    conf: { dailyNoteTarget: { version: 2 }, dailyNoteSavePath: '/Old', dailyNoteTemplatePath: 'native.md' },
  });
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/NewParent/QA 2026/12/23', existed: false });
  kernel.endpoints.createDailyNote = () => ({ id: 'native' });
  await calendar.openDailyNote(new Date(2026, 11, 23));
  assert.deepEqual(opened, ['native']);
  assert.equal(kernel.count('getNotebookConf'), 1);
  assert.equal(kernel.count('createDailyNote'), 1);
  assert.equal(kernel.count('prependBlock'), 0);
  assert.deepEqual(kernel.calls.filter(c => c.name === 'createDocByParent').map(c => c.body.title.text), ['NewParent']);
});

test('reloading a legacy path and template preserves the retry of a failed insertion', async t => {
  const { kernel, calendar } = setupCalendar(t);
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response(''));
  kernel.endpoints.getNotebookConf = () => ({
    conf: { dailyNoteSavePath: '/New/[[dateSlot]]', dailyNoteTemplatePath: 'new.md' },
  });
  const date = new Date(2026, 11, 23);
  kernel.intercept = name => name === 'render' ? { code: -1, msg: 'busy' } : undefined;
  await calendar.openDailyNote(date);
  assert.deepEqual(opened, []);
  kernel.intercept = undefined;
  await calendar.openDailyNote(date);
  const doc = kernel.db.prepare('SELECT hpath FROM blocks WHERE id=?').get(opened[0]);
  assert.equal(doc.hpath, '/New/2026-12-23');
  assert.equal(kernel.calls.find(c => c.name === 'render').body.path, '/data/templates/new.md');
  assert.equal(kernel.count('prependBlock'), 1);
  assert.equal(kernel.count('createDocByParent'), 2);
});

test('a failed or outdated configuration read stops creation before parent writes', async t => {
  const { kernel, book, selection, calendar } = setupCalendar(t);
  t.mock.method(console, 'error', () => {});
  const parents = t.mock.method(book, 'ensurePeriodNotes', async () => {});
  const date = new Date(2026, 11, 23);
  kernel.intercept = name => name === 'getNotebookConf' ? { code: -1, msg: 'offline' } : undefined;
  await calendar.openDailyNote(date);
  assert.deepEqual(messages, ['loadNotesFailed']);
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  kernel.intercept = name => {
    if (name === 'getNotebookConf') {
      started.resolve();
      return pending.promise;
    }
  };
  const operation = calendar.openDailyNote(date);
  await started.promise;
  selection.value = new CusNotebook('B', 'B', '/Other', '');
  await nextTick();
  pending.resolve({ code: 0, data: { conf: { dailyNoteSavePath: '/New' } } });
  await operation;
  assert.equal(parents.mock.callCount(), 0);
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.deepEqual(opened, []);
});

test('a failed date lookup cannot authorize creation', async t => {
  const { kernel, calendar } = setupCalendar(t);
  await tick();
  t.mock.method(console, 'error', () => {});
  kernel.intercept = () => ({ code: -1, msg: 'offline' });
  await calendar.openDailyNote(new Date());
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.deepEqual(messages, ['loadNotesFailed']);
});

test('unrelated events are ignored and a burst refreshes daily markers only once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { kernel, calendar } = setupCalendar(t);
  await tick();
  const initial = kernel.count('sql');
  const create = box => calendar.wsMainHandler({ detail: { cmd: 'createDoc', data: { box } } });
  create('other');
  calendar.wsMainHandler({ detail: { cmd: 'createdailynote', data: { box: { id: 'other' }, path: '/note.sy' } } });
  t.mock.timers.tick(1500);
  await tick();
  assert.equal(kernel.count('flushTransaction'), 0);
  create('box');
  create('box');
  t.mock.timers.tick(1500);
  await tick();
  assert.equal(kernel.count('flushTransaction'), 1);
  assert.equal(kernel.count('sql'), initial + 1);
});

test('a restored document becomes visible before the deletion filter expires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { kernel, calendar } = setupCalendar(t);
  const date = calendar.displayedMonth.value.date(4);
  const key = date.format('YYYYMMDD');
  const visible = () => calendar.existDailyNotesMap.value.get(date.format('YYYY-MM-DD'));
  kernel.doc('restored', '/Notes', { ['custom-dailynote-' + key]: key });
  await calendar.refreshExistDates();
  assert.equal(visible(), 'restored');

  // SQL still contains the deleted document until the transaction is indexed.
  calendar.wsMainHandler({ detail: { cmd: 'removeDoc', data: { box: 'box', ids: ['restored'] } } });
  t.mock.timers.tick(300);
  await tick();
  assert.equal(visible(), undefined);
  calendar.wsMainHandler({ detail: { cmd: 'createDoc', data: { box: 'box', path: '/parent/restored.sy' } } });
  t.mock.timers.tick(300);
  await tick();
  assert.equal(visible(), 'restored');
  await calendar.openDailyNote(date);
  assert.deepEqual(opened, ['restored']);
});

test('backfilling an existing week updates its visible marker without navigation or a creation event', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 27, 12).valueOf() });
  settings.showWeekNum.value = true;
  settings.weeklyEnabled.value = true;
  settings.weeklyPath.value = '/Notes/{{year}}-W{{weekly}}';
  const { kernel, calendar, book } = setupCalendar(t);
  settings.currentNotebook.value = book;
  t.after(() => {
    settings.currentNotebook.value = undefined;
    settings.showWeekNum.value = false;
    settings.weeklyEnabled.value = false;
    settings.weeklyPath.value = '';
  });
  const button = mountPanel(t, BackfillAttrsButton, () => ({}));
  document.createElement = () => ({ style: {}, outerHTML: '<div></div>' });
  kernel.doc('legacy-week', '/Notes/2026-W51');
  await tick();
  assert.equal(calendar.existWeeklyNotesMap.value.has('202651'), false);
  await button.backfillAttrs();
  await nextTick();
  await tick();
  assert.equal(calendar.existWeeklyNotesMap.value.get('202651'), 'legacy-week');
  assert.equal(kernel.count('flushTransaction'), 2);
});

test('a superseded confirmation settles and frees the first date', async t => {
  const dialog = mountPanel(t, ConfirmDialog, () => ({}));
  const first = dialog.showConfirm('first');
  const second = dialog.showConfirm('second');
  assert.equal(await first, false);
  dialog.handleConfirm();
  assert.equal(await second, true);
});

test('arrow keys move the focused day across years without opening or creating notes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 25, 12).valueOf() });
  const { calendar, kernel } = setupCalendar(t);
  const event = { key: 'ArrowDown', preventDefault() {}, stopPropagation() {} };
  const december = calendar.displayedMonth.value;
  assert.equal(calendar.tabDate.value, '2026-12-25');
  await calendar.moveDayFocus(event, december.date(25));
  assert.equal(calendar.tabDate.value, '2027-01-01');
  assert.equal(calendar.displayedMonth.value.format('YYYY-MM'), '2027-01');
  await calendar.moveDayFocus({ ...event, key: 'ArrowLeft' }, calendar.displayedMonth.value);
  assert.equal(calendar.tabDate.value, '2026-12-31');
  assert.equal(calendar.selectedDate.value, null);
  assert.deepEqual(opened, []);
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.equal(kernel.count('createDailyNote'), 0);
});

test('rollover fields accept a second digit after Vue synchronizes the first', async t => {
  const control = mountPanel(t, DayRolloverTimeInput, () => ({}));
  t.after(() => {
    settings.dayRolloverHour.value = 0;
    settings.dayRolloverMinute.value = 0;
  });
  control.onHourInput({ target: { value: '2' } });
  control.onMinuteInput({ target: { value: '5' } });
  await nextTick();
  assert.equal(control.hourText.value, '2');
  assert.equal(control.minuteText.value, '5');
  control.onHourInput({ target: { value: '23' } });
  control.onMinuteInput({ target: { value: '59' } });
  await nextTick();
  assert.equal(settings.dayRolloverHour.value, 23);
  assert.equal(settings.dayRolloverMinute.value, 59);
  control.onMinuteInput({ target: { value: '7' } });
  control.commitMinute();
  assert.equal(control.minuteText.value, '07');
});

test('the visible month and today marker roll over at the configured local time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2027, 0, 1, 2, 29, 59).valueOf() });
  settings.dayRolloverHour.value = 2;
  settings.dayRolloverMinute.value = 30;
  const { calendar } = setupCalendar(t);
  assert.equal(calendar.today.value, '2026-12-31');
  t.mock.timers.tick(1000);
  assert.equal(calendar.today.value, '2027-01-01');
  assert.equal(calendar.displayedMonth.value.format('YYYY-MM'), '2027-01');
  settings.dayRolloverHour.value = 0;
  settings.dayRolloverMinute.value = 0;
});
