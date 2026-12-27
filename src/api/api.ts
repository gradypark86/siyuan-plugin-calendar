/**
 * Copyright (c) 2023 frostime. All rights reserved.
 * https://github.com/frostime/sy-plugin-template-vite
 *
 * See API Document in [API.md](https://github.com/siyuan-note/siyuan/blob/master/API.md)
 * API 文档见 [API_zh_CN.md](https://github.com/siyuan-note/siyuan/blob/master/API_zh_CN.md)
 */

import { fetchSyncPost } from 'siyuan';
import type { IWebSocketData } from 'siyuan';

export async function request(url: string, data?: any) {
  const response: IWebSocketData = await fetchSyncPost(url, data);
  return response.code === 0 ? response.data : null;
}

type KernelResponse = IWebSocketData & { truncated?: boolean };

class KernelError extends Error {
  readonly code: number;
  readonly msg: string;
  readonly data: unknown;
  readonly truncated: boolean;

  constructor(url: string, response: KernelResponse) {
    super(response.truncated ? `Incomplete query result from ${url}` : response.msg || `Request failed: ${url}`);
    this.code = response.code;
    this.msg = response.msg;
    this.data = response.data;
    this.truncated = response.truncated === true;
  }
}

/** A failed or partial read must never authorize a write. Successful writes can return null. */
export async function strictRequest<T>(url: string, data?: unknown): Promise<T> {
  const response: KernelResponse = await fetchSyncPost(url, data);
  if (!response || typeof response.code !== 'number') throw new Error(`Invalid response from ${url}`);
  if (response.code !== 0 || response.truncated) throw new KernelError(url, response);
  return response.data;
}

// **************************************** Noteboook ****************************************

export async function lsNotebooks(): Promise<IReslsNotebooks> {
  const url = '/api/notebook/lsNotebooks';
  return request(url, '');
}

export async function openNotebook(notebook: NotebookId) {
  const url = '/api/notebook/openNotebook';
  return request(url, { notebook: notebook });
}

export async function closeNotebook(notebook: NotebookId) {
  const url = '/api/notebook/closeNotebook';
  return request(url, { notebook: notebook });
}

export async function renameNotebook(notebook: NotebookId, name: string) {
  const url = '/api/notebook/renameNotebook';
  return request(url, { notebook: notebook, name: name });
}

export async function createNotebook(name: string): Promise<Notebook> {
  const url = '/api/notebook/createNotebook';
  return request(url, { name: name });
}

export async function removeNotebook(notebook: NotebookId) {
  const url = '/api/notebook/removeNotebook';
  return request(url, { notebook: notebook });
}

export async function getNotebookConf(notebook: NotebookId): Promise<IResGetNotebookConf> {
  const data = { notebook: notebook };
  const url = '/api/notebook/getNotebookConf';
  return strictRequest(url, data);
}

export async function setNotebookConf(notebook: NotebookId, conf: NotebookConf): Promise<NotebookConf> {
  const data = { notebook: notebook, conf: conf };
  const url = '/api/notebook/setNotebookConf';
  return request(url, data);
}

// **************************************** File Tree ****************************************
let structuredDocumentAddressingSupported: Promise<boolean> | undefined;

async function supportsStructuredDocumentAddressing(): Promise<boolean> {
  if (!structuredDocumentAddressingSupported) {
    structuredDocumentAddressingSupported = strictRequest<string>('/api/system/version', {}).then(versionString => {
      const match = String(versionString || '').match(/^(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?/i);
      if (!match) throw new Error('Cannot determine SiYuan document addressing support');

      const [, majorText, minorText, patchText, alphaText] = match;
      const actual = [Number(majorText), Number(minorText), Number(patchText)];
      const required = [3, 8, 9];
      for (let index = 0; index < required.length; index += 1) {
        if (actual[index] !== required[index]) return actual[index] > required[index];
      }

      // v3.8.9-alpha.7 introduced notebooks that reject legacy path writes.
      if (alphaText !== undefined) return Number(alphaText) >= 7;
      return true;
    }).catch(error => {
      structuredDocumentAddressingSupported = undefined;
      throw error;
    });
  }
  return structuredDocumentAddressingSupported;
}

export function normalizeDocPath(path: string): string {
  const parts = (path || '').split(/[\\/]/).map(part => part.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Document path must contain a title');
  return '/' + parts.join('/');
}

type DocResult = { id: DocumentId; created: boolean };
type NameCondition = { parentID: string | null; title: string; expectedID: string | null };
type MissingDoc = {
  index: number;
  parentID: string | null;
  expectedParentRevision: string;
  nameConditions: NameCondition[];
};

async function resolveDocPath(notebook: NotebookId, segments: string[]): Promise<{ id: DocumentId } | MissingDoc> {
  const result = await strictRequest<{
    status: 'resolved' | 'missing' | 'ambiguous';
    start: { id: null; revision: string };
    resolved: { id: string; revision: string } | null;
    nextIndex: number;
    nameConditions: NameCondition[];
  }>('/api/filetree/resolveDocPath', { notebook, start: { kind: 'root' }, segments });
  if (result?.status === 'ambiguous') throw new Error('Document path is ambiguous');
  if (result?.status === 'resolved' && result.resolved?.id) return { id: result.resolved.id };
  if (result?.status !== 'missing') throw new Error('Invalid document path resolution');

  const { nextIndex: index, resolved, start, nameConditions } = result;
  const parent = resolved ?? start;
  if (!Number.isInteger(index) || index < 0 || index >= segments.length || !parent?.revision) {
    throw new Error('Invalid missing document path');
  }
  if (index === 0 ? parent.id !== null : !resolved?.id) throw new Error('Invalid document parent');
  const missing = nameConditions?.[index];
  if (missing?.parentID !== parent.id || missing.title !== segments[index] || missing.expectedID !== null) {
    throw new Error('Invalid document name conditions');
  }
  return { index, parentID: parent.id, expectedParentRevision: parent.revision, nameConditions };
}

async function findLegacyDoc(notebook: NotebookId, path: string): Promise<DocumentId | undefined> {
  const safeNotebook = notebook.replace(/'/g, "''");
  const safePath = path.replace(/'/g, "''");
  const rows = await sql(
    `SELECT id FROM blocks WHERE type='d' AND box='${safeNotebook}' AND hpath='${safePath}' LIMIT 2`
  );
  if (rows.length > 1) throw new Error('Document path is ambiguous');
  if (rows.length && !rows[0]?.id) throw new Error('Missing document ID');
  return rows[0]?.id;
}

export async function findDocByPath(notebook: NotebookId, path: string): Promise<DocumentId | undefined> {
  const normalized = normalizeDocPath(path);
  if (!(await supportsStructuredDocumentAddressing())) return findLegacyDoc(notebook, normalized);
  const result = await resolveDocPath(notebook, normalized.slice(1).split('/'));
  return 'id' in result ? result.id : undefined;
}

const pendingDocs = new Map<string, Promise<DocResult>>();

async function shareCreation(key: string, create: () => Promise<DocResult>): Promise<DocResult> {
  const pending = pendingDocs.get(key);
  if (pending) return { id: (await pending).id, created: false };
  const operation = create();
  pendingDocs.set(key, operation);
  try {
    return await operation;
  } finally {
    pendingDocs.delete(key);
  }
}

async function createByParent(
  notebook: NotebookId, target: MissingDoc, title: string, markdown: string
): Promise<DocResult> {
  const { parentID, expectedParentRevision, nameConditions } = target;
  const id = window.Lute.NewNodeID();
  try {
    type CreatedDoc = string | { id?: string; document?: { id: string } };
    const created = await strictRequest<CreatedDoc>('/api/filetree/createDocByParent', {
      notebook, parentID, id, title: { format: 'plain', text: title }, markdown,
      expectedParentRevision, nameConditions,
    });
    const createdID = typeof created === 'string' ? created : created?.id ?? created?.document?.id;
    if (createdID !== id) throw new Error('Unconfirmed document creation');
  } catch (error) {
    // A timeout or a post-commit failure may leave a saved document. Never
    // repeat the write with another ID. Metadata alone cannot verify a body.
    if (markdown) throw error;
    if (error instanceof KernelError) {
      const failure = error.data as { commitState?: string } | null;
      if (failure?.commitState !== 'committed' && failure?.commitState !== 'unknown') throw error;
    }
    type SavedDoc = { notebook: string; id: string; parentID: string | null; title: { text: string } };
    const check = await strictRequest<{ documents: SavedDoc[] }>('/api/filetree/getDocPaths', {
      notebook, ids: [id],
    }).catch(() => null);
    const doc = check?.documents?.[0];
    if (doc?.id !== id || doc.notebook !== notebook || doc.parentID !== parentID || doc.title?.text !== title) {
      throw error;
    }
  }
  return { id, created: true };
}

export async function createOrFindDoc(notebook: NotebookId, path: string, markdown: string): Promise<DocResult> {
  const normalized = normalizeDocPath(path);
  if (!(await supportsStructuredDocumentAddressing())) {
    return shareCreation(JSON.stringify([notebook, normalized]), async () => {
      const existing = await findLegacyDoc(notebook, normalized);
      if (existing) return { id: existing, created: false };
      const id = await strictRequest<string>('/api/filetree/createDocWithMd', { notebook, path: normalized, markdown });
      if (typeof id !== 'string' || !id) throw new Error('Missing document ID');
      return { id, created: true };
    });
  }

  // Re-resolve after each missing ancestor to obtain fresh revisions and
  // name conditions. Concurrent sibling notes may need the same parent.
  const segments = normalized.slice(1).split('/');
  let target = await resolveDocPath(notebook, segments);
  let replans = 0;
  while ('index' in target) {
    const missing = target;
    const title = segments[missing.index];
    const key = JSON.stringify([notebook, missing.parentID, title]);
    const isLeaf = missing.index === segments.length - 1;
    try {
      const doc = await shareCreation(key, () => createByParent(notebook, missing, title, isLeaf ? markdown : ''));
      if (isLeaf) return doc;
    } catch (error) {
      // Another writer may have created this segment since resolveDocPath.
      if (!(error instanceof KernelError)) throw error;
      const failure = error.data as { reason?: string; commitState?: string } | null;
      if (failure?.reason !== 'planChanged' || failure.commitState !== 'none' || replans >= 2) throw error;
      // A sibling write can change the parent revision without advancing
      // nextIndex. Only a confirmed uncommitted plan may be recomputed.
      replans++;
      target = await resolveDocPath(notebook, segments);
      continue;
    }
    target = await resolveDocPath(notebook, segments);
    if ('index' in target && target.index <= missing.index) {
      throw new Error('Document path changed during creation');
    }
  }
  return { id: target.id, created: false };
}

export async function createDocWithMd(notebook: NotebookId, path: string, markdown: string): Promise<DocumentId> {
  return (await createOrFindDoc(notebook, path, markdown)).id;
}

export async function renameDoc(notebook: NotebookId, path: string, title: string): Promise<DocumentId> {
  const data = {
    doc: notebook,
    path: path,
    title: title,
  };
  const url = '/api/filetree/renameDoc';
  return request(url, data);
}

export async function removeDoc(notebook: NotebookId, path: string) {
  const data = {
    notebook: notebook,
    path: path,
  };
  const url = '/api/filetree/removeDoc';
  return request(url, data);
}

export async function moveDocs(fromPaths: string[], toNotebook: NotebookId, toPath: string) {
  const data = {
    fromPaths: fromPaths,
    toNotebook: toNotebook,
    toPath: toPath,
  };
  const url = '/api/filetree/moveDocs';
  return request(url, data);
}

export async function getHPathByPath(notebook: NotebookId, path: string): Promise<string> {
  const data = {
    notebook: notebook,
    path: path,
  };
  const url = '/api/filetree/getHPathByPath';
  return request(url, data);
}

export async function getHPathByID(id: BlockId): Promise<string> {
  const data = {
    id: id,
  };
  const url = '/api/filetree/getHPathByID';
  return request(url, data);
}

// **************************************** Asset Files ****************************************

export async function upload(assetsDirPath: string, files: any[]): Promise<IResUpload> {
  const form = new FormData();
  form.append('assetsDirPath', assetsDirPath);
  for (const file of files) {
    form.append('file[]', file);
  }
  const url = '/api/asset/upload';
  return request(url, form);
}

// **************************************** Block ****************************************
type DataType = 'markdown' | 'dom';
export async function insertBlock(
  dataType: DataType,
  data: string,
  nextID?: BlockId,
  previousID?: BlockId,
  parentID?: BlockId
): Promise<IResdoOperations[]> {
  const payload = {
    dataType: dataType,
    data: data,
    nextID: nextID,
    previousID: previousID,
    parentID: parentID,
  };
  const url = '/api/block/insertBlock';
  return request(url, payload);
}

export async function prependBlock(
  dataType: DataType,
  data: string,
  parentID: BlockId | DocumentId
): Promise<IResdoOperations[]> {
  const payload = {
    dataType: dataType,
    data: data,
    parentID: parentID,
  };
  const url = '/api/block/prependBlock';
  return strictRequest(url, payload);
}

export async function appendBlock(
  dataType: DataType,
  data: string,
  parentID: BlockId | DocumentId
): Promise<IResdoOperations[]> {
  const payload = {
    dataType: dataType,
    data: data,
    parentID: parentID,
  };
  const url = '/api/block/appendBlock';
  return request(url, payload);
}

export async function updateBlock(dataType: DataType, data: string, id: BlockId): Promise<IResdoOperations[]> {
  const payload = {
    dataType: dataType,
    data: data,
    id: id,
  };
  const url = '/api/block/updateBlock';
  return request(url, payload);
}

export async function deleteBlock(id: BlockId): Promise<IResdoOperations[]> {
  const data = {
    id: id,
  };
  const url = '/api/block/deleteBlock';
  return request(url, data);
}

export async function moveBlock(
  id: BlockId,
  previousID?: PreviousID,
  parentID?: ParentID
): Promise<IResdoOperations[]> {
  const data = {
    id: id,
    previousID: previousID,
    parentID: parentID,
  };
  const url = '/api/block/moveBlock';
  return request(url, data);
}

export async function getBlockKramdown(id: BlockId): Promise<IResGetBlockKramdown> {
  const data = {
    id: id,
  };
  const url = '/api/block/getBlockKramdown';
  return request(url, data);
}

export async function getChildBlocks(id: BlockId): Promise<IResGetChildBlock[]> {
  const data = {
    id: id,
  };
  const url = '/api/block/getChildBlocks';
  return request(url, data);
}

export async function transferBlockRef(fromID: BlockId, toID: BlockId, refIDs: BlockId[]) {
  const data = {
    fromID: fromID,
    toID: toID,
    refIDs: refIDs,
  };
  const url = '/api/block/transferBlockRef';
  return request(url, data);
}

// **************************************** Attributes ****************************************
export async function setBlockAttrs(id: BlockId, attrs: { [key: string]: string }) {
  const data = {
    id: id,
    attrs: attrs,
  };
  const url = '/api/attr/setBlockAttrs';
  return strictRequest(url, data);
}

export async function getBlockAttrs(id: BlockId): Promise<{ [key: string]: string }> {
  const data = {
    id: id,
  };
  const url = '/api/attr/getBlockAttrs';
  const attrs = await strictRequest<Record<string, string>>(url, data);
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) throw new Error('Invalid block attributes');
  return attrs;
}

// **************************************** SQL ****************************************

export async function sql<T = Block>(stmt: string): Promise<T[]> {
  const rows = await strictRequest<T[] | null>('/api/query/sql', { stmt });
  if (rows === null) return [];
  if (!Array.isArray(rows)) throw new Error('Invalid SQL result');
  return rows;
}

export async function getBlockByID(blockId: string): Promise<Block> {
  const safeId = blockId.replace(/'/g, "''");
  const sqlScript = `select * from blocks where id ='${safeId}'`;
  const data = await sql(sqlScript);
  return data[0];
}

// **************************************** Template ****************************************

export async function render(id: DocumentId, path: string): Promise<IResGetTemplates> {
  const data = {
    id: id,
    path: path,
  };
  const url = '/api/template/render';
  const result = await strictRequest<IResGetTemplates>(url, data);
  if (typeof result?.content !== 'string') throw new Error('Invalid template result');
  return result;
}

export async function renderSprig(template: string): Promise<string> {
  const url = '/api/template/renderSprig';
  const result = await strictRequest<string>(url, { template });
  if (typeof result !== 'string') throw new Error('Invalid template path');
  return result;
}

// **************************************** File ****************************************

export async function getFile(path: string): Promise<any> {
  const data = {
    path: path,
  };
  const url = '/api/file/getFile';
  try {
    const file = await fetchSyncPost(url, data);
    return file;
  } catch (error_msg) {
    return null;
  }
}

/**
 * Read a plain-text workspace file (e.g. a markdown template) as raw text.
 *
 * `/api/file/getFile` answers raw text for text files and a JSON error payload
 * for failures, so it cannot go through `fetchSyncPost` (which always parses
 * JSON). This helper keeps the raw body and only treats an explicit JSON error
 * as a miss.
 */
export async function getFileText(path: string): Promise<string> {
  try {
    const response = await fetch('/api/file/getFile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path }),
    });
    if (!response.ok) return '';

    const text = await response.text();
    if (text.startsWith('{')) {
      try {
        const json = JSON.parse(text);
        if (json && typeof json === 'object' && typeof json.code === 'number') {
          if (json.code !== 0) return '';
          return typeof json.data === 'string' ? json.data : '';
        }
      } catch {
        // Not JSON: it is the file body, keep it below.
      }
    }
    return text;
  } catch (error_msg) {
    return '';
  }
}

export async function putFile(path: string, isDir: boolean, file: any) {
  const form = new FormData();
  form.append('path', path);
  form.append('isDir', isDir.toString());
  // Copyright (c) 2023, terwer.
  // https://github.com/terwer/siyuan-plugin-importer/blob/v1.4.1/src/api/kernel-api.ts
  form.append('modTime', Math.floor(Date.now() / 1000).toString());
  form.append('file', file);
  const url = '/api/file/putFile';
  return request(url, form);
}

export async function removeFile(path: string) {
  const data = {
    path: path,
  };
  const url = '/api/file/removeFile';
  return request(url, data);
}

export async function readDir(path: string): Promise<IResReadDir> {
  const data = {
    path: path,
  };
  const url = '/api/file/readDir';
  return request(url, data);
}

// **************************************** Export ****************************************

export async function exportMdContent(id: DocumentId): Promise<IResExportMdContent> {
  const data = {
    id: id,
  };
  const url = '/api/export/exportMdContent';
  return strictRequest(url, data);
}

export async function exportResources(paths: string[], name: string): Promise<IResExportResources> {
  const data = {
    paths: paths,
    name: name,
  };
  const url = '/api/export/exportResources';
  return request(url, data);
}

// **************************************** Convert ****************************************

export type PandocArgs = string;
export async function pandoc(args: PandocArgs[]) {
  const data = {
    args: args,
  };
  const url = '/api/convert/pandoc';
  return request(url, data);
}

// **************************************** Notification ****************************************

// /api/notification/pushMsg
// {
//     "msg": "test",
//     "timeout": 7000
//   }
export async function pushMsg(msg: string, timeout: number = 7000) {
  const payload = {
    msg: msg,
    timeout: timeout,
  };
  const url = '/api/notification/pushMsg';
  return request(url, payload);
}

export async function pushErrMsg(msg: string, timeout: number = 7000) {
  const payload = {
    msg: msg,
    timeout: timeout,
  };
  const url = '/api/notification/pushErrMsg';
  return request(url, payload);
}

// **************************************** Network ****************************************
export async function forwardProxy(
  url: string,
  method: string,
  payload: any,
  headers: any[],
  timeout: number = 7000,
  contentType: string = 'text/html'
): Promise<IResForwardProxy> {
  const data = {
    url: url,
    method: method,
    timeout: timeout,
    contentType: contentType,
    headers: headers,
    payload: payload,
  };
  const url1 = '/api/network/forwardProxy';
  return request(url1, data);
}

// **************************************** System ****************************************

export async function bootProgress(): Promise<IResBootProgress> {
  return request('/api/system/bootProgress', {});
}

export async function version(): Promise<string> {
  return request('/api/system/version', {});
}

export async function currentTime(): Promise<number> {
  return request('/api/system/currentTime', {});
}
