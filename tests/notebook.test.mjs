import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { beforeEach, test } from 'node:test';
import { setupKernel } from './kernel.mjs';
import { CusNotebook } from '@/utils/notebook';
import { createOrFindDoc, sql } from '@/api/api';
import * as settings from '@/hooks/useSiYuan';

let kernel;
let book;
beforeEach(t => {
  kernel = setupKernel(t);
  book = new CusNotebook('box', 'Notes', '/Daily/[[dateSlot]]', '');
  settings.weekStart.value = 1;
  settings.weekNumRule.value = 'calendar';
  settings.weeklyPath.value = '/Notes/{{year}}-W{{weekly}}';
  settings.monthlyPath.value = '/Daily Notes/{{now | date "2006/01"}}';
  settings.yearlyPath.value = '/Year/{{year}}';
  settings.monthlyTemplatePath.value = '';
});

test('calendar week 1 has the correct year and leaves the previous January intact', async () => {
  const january = await book.createWeeklyNote(new Date(2026, 0, 1));
  const december = await book.createWeeklyNote(new Date(2026, 11, 31));
  assert.notEqual(january, december);
  assert.deepEqual(kernel.attrs(january), { 'custom-calendar-weekly-202601': '202601' });
  assert.deepEqual(kernel.attrs(december), { 'custom-calendar-weekly-202653': '202653' });
  assert.equal(await book.getWeeklySavePath(new Date(2026, 11, 31)), '/Notes/2027-W1');
  settings.weeklyPath.value = '/Notes/{{now | date "2006/01"}}/W{{weekly}}';
  assert.equal(await book.getWeeklySavePath(new Date(2027, 0, 1)), '/Notes/2027/01/W1');
  settings.weekNumRule.value = 'iso';
  assert.equal(await book.createWeeklyNote(new Date(2027, 0, 1)), december);
});

test('ISO fallback cannot take a neighbouring week or an ambiguous untagged document', async () => {
  settings.weekNumRule.value = 'iso';
  const later = await book.createWeeklyNote(new Date(2027, 0, 11));
  const earlier = await book.createWeeklyNote(new Date(2027, 0, 4));
  assert.notEqual(later, earlier);
  assert.deepEqual(kernel.attrs(later), { 'custom-calendar-weekly-202702': '202702' });
  kernel.doc('old', '/Notes/2021-W2');
  await assert.rejects(book.createWeeklyNote(new Date(2021, 0, 14)), /more than one week/);
  assert.deepEqual(kernel.attrs('old'), {});
});

test('a collision preserves the original owner and reuses the new sibling on retry', async () => {
  settings.monthlyPath.value = '/Month';
  const a = await book.createMonthlyNote(new Date(2026, 0, 1));
  const b = await book.createMonthlyNote(new Date(2026, 1, 1));
  assert.notEqual(a, b);
  assert.equal(await book.createMonthlyNote(new Date(2026, 1, 2)), b);
  assert.deepEqual(kernel.attrs(a), { 'custom-calendar-monthly-202601': '202601' });
});

test('moved daily notes are found by the exact date, including multiple dates per document', async () => {
  kernel.doc('moved', '/Archive', { 'custom-dailynote-20240401': '20240401', 'custom-dailynote-20261204': '20261204' });
  const date = new Date(2026, 11, 4);
  assert.deepEqual(await book.getExistDailyNote(date), [{ id: 'moved', dateStr: '2026-12-04' }]);
  assert.equal((await book.createDailyNote(date)).id, 'moved');
  assert.equal(kernel.count('createDocByParent'), 0);
});

test('daily template retries are safe and strip reserved tracking attributes', async t => {
  book.dailyNoteTemplatePath = 'note.md';
  const raw = '{: type="doc" custom-dailynote-20250511="20250511" custom-calendar-yearly-2025="2025" icon="1f4c6" custom-label="test"}';
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  const date = new Date(2026, 11, 4);
  kernel.intercept = name => name === 'render' ? { code: -1, msg: 'busy' } : undefined;
  await assert.rejects(book.createDailyNote(date), /busy/);
  kernel.intercept = undefined;
  const [a, b] = await Promise.all([book.createDailyNote(date), book.createDailyNote(date)]);
  assert.equal(a.id, b.id);
  assert.equal(kernel.count('prependBlock'), 1);
  assert.deepEqual(kernel.attrs(a.id), {
    icon: '1f4c6', 'custom-label': 'test', 'custom-dailynote-20261204': '20261204',
  });
});

test('two panels share an unfinished daily template and a rebuilt notebook can retry it', async t => {
  const open = () => new CusNotebook('box', 'Notes', '/Daily/[[dateSlot]]', 'daily.md');
  const date = new Date(2026, 11, 5);
  t.mock.method(globalThis, 'fetch', async () => new Response('Template text'));
  kernel.intercept = name => name === 'render' ? { code: -1, msg: 'busy' } : undefined;
  const results = await Promise.allSettled([open().createDailyNote(date), open().createDailyNote(date)]);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
  assert.equal(kernel.count('setBlockAttrs'), 0);

  kernel.intercept = undefined;
  const retry = await open().createDailyNote(date);
  assert.equal(retry.created, false);
  assert.equal(kernel.count('prependBlock'), 1);
  assert.deepEqual(kernel.attrs(retry.id), { 'custom-dailynote-20261205': '20261205' });
});

test('a template retry skips a replacement template and content edited during rendering', async () => {
  const first = new Date(2026, 11, 6);
  const second = new Date(2026, 11, 7);
  book.dailyNoteTemplatePath = 'original.md';
  kernel.intercept = name => name === 'render' ? { code: -1, msg: 'busy' } : undefined;
  await assert.rejects(book.createDailyNote(first), /busy/);
  await assert.rejects(book.createDailyNote(second), /busy/);
  kernel.intercept = undefined;
  book.dailyNoteTemplatePath = 'replacement.md';
  await book.createDailyNote(first);
  assert.equal(kernel.count('render'), 2);

  book.dailyNoteTemplatePath = 'original.md';
  kernel.endpoints.render = ({ id }) => {
    kernel.db.prepare("INSERT INTO blocks (root_id,type,content) VALUES (?, 'p', 'User edit')").run(id);
    return { content: 'Template text' };
  };
  await book.createDailyNote(second);
  assert.equal(kernel.count('prependBlock'), 0);
});

test('only standalone document template attributes outside code fences are copied', async t => {
  book.dailyNoteTemplatePath = 'daily.md';
  const raw = [
    '{: type="doc" custom-meta="{ok}" icon="1f4c6" custom-label="real"}',
    '~~~md', '{: type="doc" custom-label="sample"}', '~~~',
    '{: custom-type="doc" custom-label="paragraph"}',
    'For example {: type="doc" custom-example="ignore"}',
  ].join('\n');
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  const doc = await book.createDailyNote(new Date(2026, 11, 8));
  assert.equal(doc.created, true);
  assert.deepEqual(kernel.attrs(doc.id), {
    'custom-meta': '{ok}', icon: '1f4c6', 'custom-label': 'real', 'custom-dailynote-20261208': '20261208',
  });
});

test('legacy template metadata recovery preserves edits and never repeats the body', async t => {
  book.dailyNoteTemplatePath = 'daily.md';
  const raw = '{: type="doc" icon="template" custom-label="new"}';
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  t.mock.method(console, 'warn', () => {});
  kernel.intercept = (name, body) => {
    if (name === 'setBlockAttrs' && kernel.count(name) === 1) {
      kernel.endpoints.setBlockAttrs({ id: body.id, attrs: { icon: 'user' } });
      return { code: -1, msg: 'busy' };
    }
  };
  const doc = await book.createDailyNote(new Date(2026, 11, 9));
  assert.equal(kernel.count('prependBlock'), 1);
  assert.deepEqual(kernel.attrs(doc.id), {
    icon: 'user', 'custom-label': 'new', 'custom-dailynote-20261209': '20261209',
  });
});

test('SQL errors, truncated results and a late non-empty paragraph prohibit template writes', async () => {
  settings.monthlyTemplatePath.value = 'month.md';
  kernel.doc('month', '/Archive', { 'custom-calendar-monthly-202612': '202612' });
  const insert = kernel.db.prepare("INSERT INTO blocks (root_id,type,markdown) VALUES ('month','p',?)");
  for (let i = 0; i < 64; i++) insert.run('');
  insert.run('User content');
  const date = new Date(2026, 11, 1);
  kernel.intercept = (name, body) => name === 'sql' && body.stmt.includes('has_content')
    ? { code: -1, msg: 'query failed' } : undefined;
  await assert.rejects(book.createMonthlyNote(date), /query failed/);
  kernel.intercept = () => ({ code: 0, data: [], truncated: true });
  await assert.rejects(sql('SELECT 1'), /Incomplete/);
  kernel.intercept = undefined;
  assert.equal(await book.createMonthlyNote(date), 'month');
  assert.equal(kernel.count('prependBlock'), 0);
});

test('backfill pages through other attributes, matches whole paths and is idempotent', async () => {
  for (let i = 0; i < 270; i++) kernel.doc('aaa' + i, '/Other/' + i);
  kernel.doc('unrelated', '/Daily Notes Archived/Project 2026-10 kickoff');
  kernel.doc('month', '/Daily Notes/2024/02', { 'custom-tag': 'keep' });
  kernel.doc('child', '/Daily Notes/2024/02/Meeting');
  kernel.doc('invalid', '/Daily Notes/2023/18');
  const preview = await book.backfillPeriodicNoteAttrs(async plan => {
    assert.deepEqual(plan.entries.map(row => row.id), ['month']);
    return false;
  });
  assert.equal(preview.cancelled, true);
  assert.equal(kernel.count('setBlockAttrs'), 0);
  assert.equal((await book.backfillPeriodicNoteAttrs()).monthly, 1);
  assert.equal((await book.backfillPeriodicNoteAttrs()).monthly, 0);
  assert.equal(kernel.count('setBlockAttrs'), 1);
  assert.deepEqual(kernel.attrs('month'), { 'custom-tag': 'keep', 'custom-calendar-monthly-202402': '202402' });
});

test('backfill skips duplicate paths, reports failed writes and rechecks moved targets', async t => {
  kernel.doc('a', '/Daily Notes/2025/01');
  kernel.doc('b', '/Daily Notes/2025/01');
  kernel.doc('c', '/Daily Notes/2025/02');
  kernel.doc('d', '/Daily Notes/2025/03');
  t.mock.method(console, 'warn', () => {});
  kernel.intercept = name => name === 'setBlockAttrs' ? { code: -1, msg: 'write failed' } : undefined;
  const counts = await book.backfillPeriodicNoteAttrs(async () => {
    kernel.db.exec("UPDATE blocks SET hpath='/Archive' WHERE id='c'");
    return true;
  });
  assert.equal(counts.monthly, 0);
  assert.equal(counts.skipped, 3);
  assert.equal(counts.failed, 1);
  assert.equal(kernel.count('setBlockAttrs'), 1);
});

test('backfill with no matching notes needs only a flush and one page', async () => {
  kernel.doc('irrelevant', '/Other');
  await book.backfillPeriodicNoteAttrs();
  assert.deepEqual(kernel.calls.map(call => call.name), ['flushTransaction', 'sql']);
});

test('numeric ISOWeekDate paths match the actual week across New Year without kernel rendering', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 27).valueOf() });
  settings.weeklyPath.value = '/{{ (now | ISOWeekDate 1) | date "2006/200601" }}/' +
    '{{ (now | ISOWeekDate 1) | date "0102" }}-{{ (now | ISOWeekDate 7) | date "0102" }}';
  assert.equal(await book.getWeeklySavePath(new Date(2027, 0, 1)), '/2026/202612/1228-0103');
  kernel.doc('legacy-week', '/2026/202612/1207-1213');
  const result = await book.backfillPeriodicNoteAttrs(async plan => {
    assert.deepEqual(plan.entries.map(e => [e.id, e.key]), [['legacy-week', '202650']]);
    return false;
  });
  assert.equal(result.cancelled, true);
  assert.equal(kernel.count('renderSprig'), 0);
  assert.equal(kernel.count('sql'), 1);
  settings.weekStart.value = 0;
  settings.monthlyPath.value = '/{{ (now | ISOWeekDate 1) | date "2006-01-02" }}';
  assert.equal(await book.getMonthlySavePath(new Date(2027, 0, 3)), '/2026-12-28');
  settings.monthlyPath.value = '/{{ (now | ISOWeekDate 1) | date "Monday" }}';
  kernel.endpoints.renderSprig = () => '/Monday';
  assert.equal(await book.getMonthlySavePath(new Date(2027, 0, 3)), '/Monday');
  assert.equal(kernel.count('renderSprig'), 1);
});

test('weekly parents are created only where the selected daily path requires it', async () => {
  settings.weeklyEnabled.value = true;
  settings.weeklyPath.value = '/Journal/{{year}}-W{{weekly}}';
  settings.autoCreateWeekly.value = false;
  const date = new Date(2026, 0, 7);
  const nested = new CusNotebook('box', 'A', '/Journal/2026-W2/[[dateSlot]]', '');
  await nested.ensurePeriodNotes(date);
  assert.ok(await nested.getExistWeeklyNote(date));
  const other = new CusNotebook('other', 'B', '/Other/[[dateSlot]]', '');
  await other.ensurePeriodNotes(date);
  assert.equal(await other.getExistWeeklyNote(date), undefined);
  assert.equal(settings.autoCreateWeekly.value, false);
  settings.weeklyEnabled.value = false;
});

test('concurrent siblings create a single common parent', async () => {
  await Promise.all([createOrFindDoc('box', '/2026/01', ''), createOrFindDoc('box', '/2026/02', '')]);
  assert.equal(kernel.count('createDocByParent'), 3);
});

test('a changed parent revision is replanned only if the kernel confirms no write', async () => {
  kernel.intercept = name => {
    if (name === 'createDocByParent' && kernel.count(name) === 1) {
      return { code: -1, data: { reason: 'planChanged', commitState: 'none' } };
    }
  };
  const doc = await createOrFindDoc('box', '/Note', '');
  assert.equal(doc.created, true);
  assert.equal(kernel.count('resolveDocPath'), 2);
  assert.equal(kernel.count('createDocByParent'), 2);
});

test('a reported post-commit failure is verified by ID and never retried by path', async () => {
  kernel.intercept = (name, body) => {
    if (name !== 'createDocByParent') return;
    kernel.endpoints.createDocByParent(body);
    kernel.endpoints.getDocPaths = () => ({ documents: [body] });
    return { code: -1, data: { commitState: 'committed' } };
  };
  const result = await createOrFindDoc('box', '/Saved', '');
  assert.equal(result.created, true);
  assert.equal(kernel.count('getDocPaths'), 1);
  assert.equal(kernel.count('createDocWithMd'), 0);
});

test('structured daily-note target takes precedence over the old save path', async () => {
  kernel.endpoints.getNotebookConf = () => ({
    conf: { dailyNoteSavePath: '/Unused', dailyNoteTarget: { version: 2 }, dailyNoteTemplatePath: 'old.md' },
  });
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/Parent/2026/12', existed: false });
  kernel.endpoints.createDailyNote = payload => {
    assert.deepEqual(payload, { notebook: 'box', date: '2026-12-01' });
    return { id: 'created' };
  };
  const target = await CusNotebook.build({ id: 'box', name: 'Notes' });
  assert.equal((await target.createDailyNote(new Date(2026, 11, 1))).id, 'created');
  assert.equal(kernel.count('createDocByParent'), 0);
  assert.equal(kernel.count('prependBlock'), 0);
});

test('only a matching native creation may remove copied template markers', async t => {
  const bus = new EventEmitter();
  settings.eventBus.value = bus;
  t.after(() => { settings.eventBus.value = undefined; });
  const raw = '{: type="doc" title-img="cover" custom-label="keep" custom-dailynote-20110101="20110101" ' +
    'custom-dailynote-20261224="20261224" custom-calendar-yearly-2011="2011" custom-calendar-weekly-201101="201101"}';
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  const native = new CusNotebook('box', 'Notes', '', '/test.md', true);
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/QA 2026/12/24', existed: false });
  kernel.endpoints.createDailyNote = ({ app }) => {
    kernel.doc('created', '/Native', { 'custom-dailynote-20261224': '20261224' });
    kernel.endpoints.getDocInfo = () => ({ id: 'created', ial: {
      'custom-dailynote-20261224': '20261224', 'custom-dailynote-20110101': '20110101',
      'custom-calendar-yearly-2011': '2011', 'custom-calendar-weekly-201101': 'edited',
      'custom-dailynote-20261225': '20261225', 'custom-label': 'keep',
    } });
    const data = { box: { id: 'box' }, path: '/parent/created.sy' };
    bus.emit('ws-main', { detail: { cmd: 'createdailynote', app: 'other', data: { ...data, path: '/wrong.sy' } } });
    setImmediate(() => bus.emit('ws-main', { detail: { cmd: 'createdailynote', app, data } }));
    return { id: 'created' };
  };
  await native.createDailyNote(new Date(2026, 11, 24));
  assert.deepEqual(kernel.calls.filter(c => c.name === 'setBlockAttrs').map(c => c.body), [{
    id: 'created',
    attrs: { 'custom-dailynote-20110101': '', 'custom-calendar-yearly-2011': '', 'title-img': 'cover' },
  }]);
  assert.equal(kernel.count('prependBlock'), 0);
  assert.equal(bus.listenerCount('ws-main'), 0);
});

test('native template recovery rechecks the document before retrying a failed write', async t => {
  const bus = new EventEmitter();
  settings.eventBus.value = bus;
  t.after(() => { settings.eventBus.value = undefined; });
  const raw = '{: type="doc" custom-calendar-weekly-201101="201101" custom-calendar-yearly-2011="2011"}';
  t.mock.method(globalThis, 'fetch', async () => new Response(raw));
  const native = new CusNotebook('box', 'Notes', '', 'source.md', true);
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/Test', existed: false });
  kernel.endpoints.createDailyNote = ({ app }) => {
    kernel.doc('new', '/Test', {
      'custom-dailynote-20261224': '20261224',
      'custom-calendar-weekly-201101': '201101', 'custom-calendar-yearly-2011': '2011',
    });
    bus.emit('ws-main', { detail: {
      cmd: 'createdailynote', app, data: { box: { id: 'box' }, path: '/new.sy' },
    } });
    return { id: 'new' };
  };
  kernel.endpoints.getDocInfo = ({ id }) => ({ id, ial: kernel.attrs(id) });
  kernel.intercept = name => {
    if (name === 'setBlockAttrs' && kernel.count(name) === 1) {
      kernel.endpoints.setBlockAttrs({ id: 'new', attrs: { 'custom-calendar-weekly-201101': 'edited' } });
      return { code: -1, msg: 'busy' };
    }
  };
  const doc = await native.createDailyNote(new Date(2026, 11, 24));
  assert.equal(doc.created, true);
  assert.equal(kernel.count('createDailyNote'), 1);
  assert.equal(kernel.count('getDocInfo'), 2);
  assert.deepEqual(kernel.calls.filter(c => c.name === 'setBlockAttrs').at(-1).body.attrs, {
    'custom-calendar-yearly-2011': '',
  });
});

test('a reused document or a mismatched native event never authorizes a metadata change', async t => {
  const bus = new EventEmitter();
  settings.eventBus.value = bus;
  t.after(() => { settings.eventBus.value = undefined; });
  const native = new CusNotebook('box', 'Notes', '', '/test.md', true);
  const readTemplate = t.mock.method(globalThis, 'fetch', async () => new Response(''));
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/Existing', existed: true });
  kernel.endpoints.createDailyNote = () => ({ id: 'existing' });
  await native.createDailyNote(new Date(2026, 11, 24));
  kernel.endpoints.getDailyNoteInfo = () => ({ hPath: '/Other', existed: false });
  kernel.endpoints.createDailyNote = ({ app }) => {
    bus.emit('ws-main', { detail: {
      cmd: 'createdailynote', app, data: { box: { id: 'box' }, path: '/different.sy' },
    } });
    return { id: 'reused' };
  };
  await native.createDailyNote(new Date(2026, 11, 25));
  kernel.intercept = name => name === 'createDailyNote' ? { code: -1, msg: 'offline' } : undefined;
  await assert.rejects(native.createDailyNote(new Date(2026, 11, 26)), /offline/);
  assert.equal(readTemplate.mock.callCount(), 0);
  assert.equal(kernel.count('setBlockAttrs'), 0);
  assert.equal(bus.listenerCount('ws-main'), 0);
});
