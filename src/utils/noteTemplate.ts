import * as api from '@/api/api';

function isPathInTemplatesDir(filePath: string, templatesDir: string): boolean {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const candidate = normalize(String(filePath || ''));
  const root = normalize(templatesDir);
  return candidate === root || candidate.startsWith(`${root}/`);
}

function getTemplateRelativePath(filePath: string): string | undefined {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const match = normalized.match(/(?:^|\/)templates\/(.+)$/i);
  return match?.[1];
}

/**
 * Document-level attributes a template may declare, which the body render path
 * cannot carry over to the new document.
 *
 * Only attributes that describe the document itself are allowed through;
 * structural keys (`id`, `type`, `updated`, `title`, ...) are ignored so a
 * template can never corrupt the new document's identity.
 */
const DOC_ATTR_ALLOWLIST = ['icon', 'title-img'];
const DOC_ATTR_PATTERN = /(?:^|\s)([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"/g;

/**
 * Extract document attributes from the doc-level inline attribute list(s) of a
 * raw markdown template, e.g. `{: icon="1f4c6" type="doc"}`.
 */
function extractDocAttrs(raw: string) {
  const attrs: Record<string, string> = {};
  const tracking: Record<string, string> = {};

  // Attribute values can contain braces. Only a standalone document IAL
  // outside fenced examples is evidence for changing document metadata.
  let fence = '';
  for (const line of raw.split(/\r?\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const body = line.match(/^ {0,3}\{:(.*)\}\s*$/)?.[1];
    if (!body) continue;
    const entries = Array.from(body.matchAll(DOC_ATTR_PATTERN));
    if (!entries.some(([, key, value]) => key === 'type' && value === 'doc')) continue;
    for (const [, key, value] of entries) {
      if (/^custom-(dailynote|calendar)-/i.test(key)) {
        tracking[key] = value;
      } else if (DOC_ATTR_ALLOWLIST.includes(key) || key.startsWith('custom-')) {
        attrs[key] = value;
      }
    }
  }
  return { attrs, tracking };
}

async function readTemplateAttrs(relative: string) {
  const path = '/data/templates/' + relative;
  // getFileText reports both a failed request and an empty file as ''.
  const raw = await api.getFileText(path) || await api.getFileText(path);
  return extractDocAttrs(raw);
}

// The body may already be committed. Retry only the metadata, computing
// changes from fresh document attributes each time to preserve user edits.
async function updateTemplateAttrs(id: string, readChanges: () => Promise<Record<string, string> | undefined>) {
  const update = async () => {
    const changes = await readChanges();
    if (!changes) return false;
    if (Object.keys(changes).length) await api.setBlockAttrs(id, changes);
    return true;
  };
  if (await update().catch(() => false)) return;
  await api.strictRequest('/api/sqlite/flushTransaction');
  await update();
}

// The native renderer honors the selected date in the template body, but can
// also inherit the source document's calendar markers. Only reconcile an
// explicitly confirmed new document, and only values present in its template.
export async function reconcileNativeTemplate(id: string, templatePath: string, dateKey: string) {
  const relative = getTemplateRelativePath(templatePath) ?? templatePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!relative || relative.split('/').includes('..')) return;
  const { attrs, tracking } = await readTemplateAttrs(relative);
  if (!Object.keys(tracking).length && !attrs['title-img']) return;

  // On desktop getBlockAttrs can still report only the date marker after a
  // flush. Read the new document's own IAL before editing any copied values.
  const dailyKey = 'custom-dailynote-' + dateKey;
  await updateTemplateAttrs(id, async () => {
    const doc = await api.strictRequest<{ id: string; ial: Record<string, string> }>('/api/block/getDocInfo', { id });
    if (doc?.id !== id || doc.ial?.[dailyKey] !== dateKey) return;
    const changes: Record<string, string> = {};
    for (const [name, value] of Object.entries(tracking)) {
      if (name !== dailyKey && doc.ial[name] === value) changes[name] = '';
    }
    if (attrs['title-img'] && !doc.ial['title-img']) changes['title-img'] = attrs['title-img'];
    return changes;
  });
}

async function getTemplatesDir(): Promise<string> {
  const system = await api.request('/api/system/getConf');
  let dataDir = String(system?.conf?.system?.dataDir || '').replace(/[\\/]+$/, '');

  // The web frontend deliberately omits dataDir from getConf. Derive it from
  // the workspace path so the template API still receives an absolute path.
  if (!dataDir) {
    const workspace = await api.request('/api/system/getWorkspaceInfo');
    const workspaceDir = String(workspace?.workspaceDir || '').replace(/[\\/]+$/, '');
    dataDir = workspaceDir ? `${workspaceDir}/data` : '';
  }

  return dataDir ? `${dataDir}/templates` : '';
}

async function resolveTemplatePath(templatePath: string): Promise<string> {
  let tplPath = (templatePath || '').trim();
  if (!tplPath) return '';

  const templatesDir = await getTemplatesDir();
  if (!templatesDir) throw new Error('Could not locate the templates directory');

  // Keep absolute paths (including Android paths) that are already inside
  // the workspace templates directory. A leading slash alone is not enough:
  // SiYuan also uses "/foo.md" for a path relative to data/templates.
  if (isPathInTemplatesDir(tplPath, templatesDir) || /^[A-Za-z]:[\\/]/.test(tplPath) || tplPath.startsWith('\\\\')) {
    const relativePath = getTemplateRelativePath(tplPath);
    if (relativePath && !isPathInTemplatesDir(tplPath, templatesDir)) {
      return `${templatesDir}/${relativePath}`;
    }
    return tplPath;
  }

  const relativePath = getTemplateRelativePath(tplPath);
  if (relativePath) {
    return `${templatesDir}/${relativePath}`;
  }

  if (!tplPath.startsWith('/') && !tplPath.startsWith('\\')) {
    tplPath = '/' + tplPath;
  }
  return templatesDir + tplPath;
}

/**
 * Copy document-level attributes (icon, title-img, custom-*) declared in the
 * template's root IAL onto the target document.
 *
 * `api.render` only renders the template body, so a `{: icon="..." type="doc"}`
 * line never reaches the document itself. Reading the raw template keeps this
 * independent of the body: an attributes-only template still themes the note.
 */
async function applyTemplateDocAttrs(docID: string, tplPath: string): Promise<void> {
  try {
    const relativePath = getTemplateRelativePath(tplPath);
    if (!relativePath) return;

    const { attrs } = await readTemplateAttrs(relativePath);
    if (Object.keys(attrs).length === 0) return;

    await updateTemplateAttrs(docID, async () => {
      const current = await api.getBlockAttrs(docID);
      return Object.fromEntries(Object.entries(attrs).filter(([name, value]) => value && !(name in current)));
    });
  } catch (e) {
    // Document theming is best-effort: never fail note creation over it.
    console.warn('[calendar] failed to apply document attributes from template', e);
  }
}

export async function applyTemplate(notebookID: NotebookId, docID: string, templatePath: string): Promise<void> {
  const tplPath = await resolveTemplatePath(templatePath);
  if (!tplPath) return;

  const res = await api.render(docID, tplPath);
  // A slow template may finish after the user has started editing the note.
  if (!(await isDocEmpty(notebookID, docID))) return;
  if (res && res.content) {
    await api.prependBlock('dom', res.content, docID);
  }
  await applyTemplateDocAttrs(docID, tplPath);
}

export async function applyTemplateIfDocEmpty(notebookID: NotebookId, docID: string, templatePath: string): Promise<void> {
  if (!templatePath.trim() || !(await isDocEmpty(notebookID, docID))) return;
  await applyTemplate(notebookID, docID, templatePath);
}

async function isDocEmpty(notebookID: NotebookId, docID: string): Promise<boolean> {
  // Test for content in SQL so the server's result limit cannot hide a
  // non-empty block. On query failure propagate the error before writing.
  await api.strictRequest('/api/sqlite/flushTransaction');
  const rows = await api.sql<{ has_content: number | string }>(
    `SELECT EXISTS (
       SELECT 1 FROM blocks b WHERE b.root_id = d.id AND b.type != 'd'
       AND (b.type != 'p' OR trim(coalesce(b.markdown, '') || coalesce(b.content, ''),
           char(9, 10, 13, 32, 8203, 8204, 8205, 65279)) != '')
     ) AS has_content FROM blocks d
     WHERE d.id = '${docID.replace(/'/g, "''")}' AND d.type = 'd' AND d.box = '${notebookID.replace(/'/g, "''")}' LIMIT 1`
  );
  const hasContent = rows[0]?.has_content;
  if (hasContent === 1 || hasContent === '1') return false;
  if (hasContent !== 0 && hasContent !== '0') throw new Error('Could not confirm document contents');
  return true;
}
