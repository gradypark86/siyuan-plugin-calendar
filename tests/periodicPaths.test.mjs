import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { CusNotebook } from '@/utils/notebook';
import * as settings from '@/hooks/useSiYuan';
import { setupKernel } from './kernel.mjs';

let kernel;
let book;
beforeEach(t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 27, 12).valueOf() });
  kernel = setupKernel(t);
  book = new CusNotebook('box', 'Notes', '/Daily/[[dateSlot]]', '');
  settings.weekStart.value = 1;
  settings.weekNumRule.value = 'calendar';
  settings.weeklyPath.value = '/Notes/{{year}}-W{{weekly}}';
  settings.monthlyPath.value = '';
  settings.yearlyPath.value = '';
});

test('the first week cannot claim the opposite end of either calendar year', async () => {
  kernel.doc('old', '/Notes/2025-W1');
  kernel.doc('other', '/Notes/2021-W1');
  const next = await book.createWeeklyNote(new Date(2026, 0, 1));
  assert.notEqual(next, 'old');
  assert.deepEqual(kernel.attrs(next), { 'custom-calendar-weekly-202601': '202601' });
  await assert.rejects(book.createWeeklyNote(new Date(2021, 0, 1)), /more than one week/);
  assert.deepEqual(kernel.attrs('old'), {});
  assert.deepEqual(kernel.attrs('other'), {});
});

test('the week-number action initializes the actual January parents of a December row', async t => {
  settings.weeklyPath.value = '/Notes/{{year}}/{{month}}/{{year}}-W{{weekly}}';
  settings.monthlyPath.value = '/Notes/{{year}}/{{month}}';
  settings.yearlyPath.value = '/Notes/{{year}}';
  settings.monthlyEnabled.value = true;
  settings.yearlyEnabled.value = true;
  t.after(() => {
    settings.monthlyEnabled.value = false;
    settings.yearlyEnabled.value = false;
  });
  const date = new Date(2026, 11, 31);
  await book.ensurePeriodNotes(date, false);
  await book.createWeeklyNote(date);
  const ids = kernel.db.prepare("SELECT id, hpath FROM blocks WHERE type='d' ORDER BY hpath").all();
  assert.deepEqual(ids.map(row => row.hpath), ['/Notes', '/Notes/2027', '/Notes/2027/01', '/Notes/2027/01/2027-W1']);
  assert.deepEqual(kernel.attrs(ids[1].id), { 'custom-calendar-yearly-2027': '2027' });
  assert.deepEqual(kernel.attrs(ids[2].id), { 'custom-calendar-monthly-202701': '202701' });
  assert.deepEqual(kernel.attrs(ids[3].id), { 'custom-calendar-weekly-202653': '202653' });
  await book.ensurePeriodNotes(date);
  assert.ok(await book.getExistMonthlyNote(date));
  assert.ok(await book.getExistYearlyNote(date));
});

test('custom weekly expressions are compared by their final rendered paths', async () => {
  settings.weeklyPath.value = '/Notes/{{ now | date "2006" | upper }}-W{{weekly}}';
  kernel.endpoints.renderSprig = ({ template }) =>
    template.replace(/\{\{.*?"2006-01-02" "(\d{4})-.*?\}\}/, '$1');
  kernel.doc('old', '/Notes/2026-W1');
  const next = await book.createWeeklyNote(new Date(2026, 11, 31));
  assert.notEqual(next, 'old');
  assert.deepEqual(kernel.attrs('old'), {});
  const expressions = kernel.calls.filter(c => c.name === 'renderSprig').map(c => c.body.template);
  assert.equal(new Set(expressions).size, expressions.length);
});

test('an ISO Monday folder has the same identity during backfill and creation at a boundary', async () => {
  settings.monthlyPath.value = '/Monthly/{{ (now | ISOWeekDate 1) | date "2006/200601" }}';
  settings.yearlyPath.value = '/Year/{{ (now | ISOWeekDate 1) | date "2006" }}';
  kernel.doc('apr', '/Monthly/2026/202604');
  kernel.doc('may', '/Monthly/2026/202605');
  kernel.doc('year', '/Year/2025');
  const result = await book.backfillPeriodicNoteAttrs();
  assert.equal(result.monthly, 2);
  assert.equal(result.yearly, 1);
  assert.deepEqual(kernel.attrs('apr'), { 'custom-calendar-monthly-202604': '202604' });
  assert.deepEqual(kernel.attrs('may'), { 'custom-calendar-monthly-202605': '202605' });
  assert.deepEqual(kernel.attrs('year'), { 'custom-calendar-yearly-2025': '2025' });
  assert.equal(await book.createMonthlyNote(new Date(2026, 4, 1)), 'apr');
  assert.equal(await book.createMonthlyNote(new Date(2026, 4, 4)), 'may');
  assert.equal(await book.createYearlyNote(new Date(2026, 0, 1)), 'year');
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.equal(kernel.count('renderSprig'), 0);
});

test('a Sunday-first row does not steal the previous ISO Monday-to-Sunday folder', async () => {
  settings.weekStart.value = 0;
  settings.weeklyPath.value = '/{{ (now | ISOWeekDate 1) | date "2006/200601/0102" }}-' +
    '{{ (now | ISOWeekDate 7) | date "0102" }}';
  kernel.doc('legacy', '/2026/202612/1207-1213');
  assert.equal(await book.getExistWeeklyNote(new Date(2026, 11, 13)), undefined);
  assert.equal(await book.getExistWeeklyNote(new Date(2026, 11, 9)), 'legacy');
  assert.equal((await book.backfillPeriodicNoteAttrs()).weekly, 1);
  assert.deepEqual(kernel.attrs('legacy'), { 'custom-calendar-weekly-202650': '202650' });
});

test('unrelated numeric titles and fully tagged matches do not trigger custom template rendering', async () => {
  settings.weeklyPath.value = '/Notes/{{ now | date "2006" | upper }}-W{{weekly}}';
  kernel.endpoints.renderSprig = () => '/unrelated';
  for (let year = 1900; year < 2025; year++) kernel.doc('n' + year, '/Notes/project-' + year + '99900012');
  kernel.doc('tagged', '/Notes/2025-W18', { 'custom-calendar-weekly-202518': '202518' });
  await book.backfillPeriodicNoteAttrs();
  assert.equal(kernel.count('renderSprig'), 0);
  assert.equal(kernel.count('setBlockAttrs'), 0);
});

test('numeric layouts copied from the old placeholders still work', async () => {
  settings.weeklyPath.value = "/Daily Notes/{{now | date '2006/01'}}/{{now | date '2006'}}-W{{weekly}}";
  settings.monthlyPath.value = "/Monthly/{{now | date '2006-01'}}";
  settings.yearlyPath.value = "/Yearly/{{now | date '2006'}}";
  const date = new Date(2026, 3, 30);
  assert.equal(await book.getWeeklySavePath(date), '/Daily Notes/2026/04/2026-W18');
  assert.equal(await book.getMonthlySavePath(date), '/Monthly/2026-04');
  assert.equal(await book.getYearlySavePath(date), '/Yearly/2026');
  assert.equal(kernel.count('renderSprig'), 0);
});

test('compact legacy years and literal punctuation survive the path filter', async () => {
  settings.weeklyPath.value = '  /[W]+//{{year}}{{weekly}}  ';
  kernel.doc('old', '/[W]+/202450');
  kernel.doc('other', '/[W]+/20245');
  kernel.doc('unrelated', '/W/202451');
  assert.equal((await book.backfillPeriodicNoteAttrs()).weekly, 2);
  assert.deepEqual(kernel.attrs('old'), { 'custom-calendar-weekly-202450': '202450' });
  assert.deepEqual(kernel.attrs('other'), { 'custom-calendar-weekly-202405': '202405' });
  assert.deepEqual(kernel.attrs('unrelated'), {});
});

test('a simultaneous weekly template request from another panel shares one insertion per notebook', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Weekly plan'));
  settings.weeklyTemplatePath.value = 'week.md';
  t.after(() => { settings.weeklyTemplatePath.value = ''; });
  const another = new CusNotebook('box', 'Notes', '', '');
  const other = new CusNotebook('other', 'Other', '', '');
  kernel.doc('week-a', '/Notes/2026-W18');
  kernel.doc('week-b', '/Notes/2026-W18', {}, 'other');
  const date = new Date(2026, 3, 30);
  const ids = await Promise.all([book, another, other].map(panel => panel.createWeeklyNote(date)));
  assert.deepEqual(ids, ['week-a', 'week-a', 'week-b']);
  assert.equal(kernel.count('render'), 2);
  assert.deepEqual(kernel.calls.filter(c => c.name === 'prependBlock').map(c => c.body.parentID).sort(), ['week-a', 'week-b']);
});
