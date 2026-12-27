import { DatabaseSync } from 'node:sqlite';
import { ref } from 'vue';

export const opened = [];
export const messages = [];
export const showMessage = text => messages.push(text);
export const confirm = (_title, _html, approve) => approve();
export const openTab = ({ doc }) => opened.push(doc.id);
export const openMobileFileById = (_, id) => opened.push(id);
export const formatMsg = key => key;
export const useLocale = () => ({ localeType: ref('zh_CN'), locale: ref({}) });

let current;
export function fetchSyncPost(url, body) {
  return current.handle(url.split('/').pop(), body);
}

export function setupKernel(t) {
  opened.length = 0;
  messages.length = 0;
  let next = 0;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE blocks (id TEXT PRIMARY KEY, box TEXT, hpath TEXT, type TEXT DEFAULT 'd',
                         root_id TEXT, content TEXT, markdown TEXT);
    CREATE TABLE attributes (block_id TEXT, name TEXT, value TEXT, PRIMARY KEY(block_id, name));
  `);
  const calls = [];
  function doc(id, path, attrs = {}, notebook = 'box') {
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (parent && !db.prepare('SELECT id FROM blocks WHERE box=? AND hpath=?').get(notebook, parent)) {
      doc('parent' + (++next), parent, {}, notebook);
    }
    db.prepare('INSERT INTO blocks (id, box, hpath, root_id) VALUES (?, ?, ?, ?)').run(id, notebook, path, id);
    setAttrs(id, attrs);
  }

  function setAttrs(id, attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      db.prepare('INSERT OR REPLACE INTO attributes VALUES (?, ?, ?)').run(id, key, value);
    }
  }

  function attrs(id) {
    return Object.fromEntries(db.prepare('SELECT name, value FROM attributes WHERE block_id=?').all(id)
      .map(row => [row.name, row.value]));
  }

  function resolve({ segments, notebook }) {
    let parentID = null;
    const nameConditions = [];
    for (const [index, title] of segments.entries()) {
      const path = '/' + segments.slice(0, index + 1).join('/');
      const matches = db.prepare('SELECT id FROM blocks WHERE box=? AND hpath=?').all(notebook, path);
      if (matches.length > 1) return { status: 'ambiguous' };
      const id = matches[0]?.id ?? null;
      nameConditions.push({ parentID, title, expectedID: id });
      if (!id) {
        return {
          status: 'missing', nextIndex: index, nameConditions,
          start: { id: null, revision: 'root' },
          resolved: parentID ? { id: parentID, revision: 'rev' } : null,
        };
      }
      parentID = id;
    }
    return { status: 'resolved', resolved: { id: parentID } };
  }

  const endpoints = {
    version: () => '3.8.9',
    getNotebookConf: () => ({ conf: { dailyNoteSavePath: '/Daily/[[dateSlot]]', dailyNoteTemplatePath: '' } }),
    sql: ({ stmt }) => db.prepare(stmt).all(),
    getBlockAttrs: ({ id }) => attrs(id),
    setBlockAttrs: ({ id, attrs }) => setAttrs(id, attrs),
    resolveDocPath: resolve,
    createDocByParent: ({ parentID, id, title, notebook }) => {
      const parent = parentID ? db.prepare('SELECT hpath FROM blocks WHERE id=?').get(parentID).hpath : '';
      doc(id, parent + '/' + title.text, {}, notebook);
      return { id };
    },
    flushTransaction: () => null,
    getConf: () => ({ conf: { system: { dataDir: '/data' } } }),
    render: () => ({ content: 'Template text' }),
    prependBlock: ({ parentID, data }) => {
      db.prepare("INSERT INTO blocks (root_id, type, content) VALUES (?, 'p', ?)").run(parentID, data);
    },
  };
  globalThis.window = { Lute: { NewNodeID: () => 'doc' + (++next) } };
  const kernel = {
    db, doc, attrs, calls, endpoints,
    count: name => calls.filter(call => call.name === name).length,
    async handle(name, body) {
      calls.push({ name, body });
      const response = await kernel.intercept?.(name, body);
      if (response) return response;
      if (!endpoints[name]) throw new Error('Unexpected API call ' + name);
      const data = await endpoints[name](body);
      return { code: 0, data: data ?? null };
    },
  };
  current = kernel;
  return kernel;
}
