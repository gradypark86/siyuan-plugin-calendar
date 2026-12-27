/*
 * Copyright (c) 2023 by frostime. All Rights Reserved.
 * @Author       : frostime
 * @Date         : 2023-12-14 12:06:48
 * @FilePath     : /src/utils/daily-note.ts
 * @LastEditTime : 2023-12-14 12:44:40
 * @Source       : 
 */
import { openTab, openMobileFileById } from 'siyuan';
import * as serverApi from './api';
import { app, eventBus, isMobile } from '@/hooks/useSiYuan';

/**
 * Format Date to yyyyMMdd
 * https://github.com/frostime/siyuan-dailynote-today/blob/main/src/func/dailynote/basic.ts
 * @param date date, default now
 * @param sep separator, default ''
 * @returns 
 */
export function formatDate(date?: Date, sep=''): string {
    date = date === undefined ? new Date() : date;
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return `${year}${sep}${month < 10 ? '0' + month : month}${sep}${day < 10 ? '0' + day : day}`;
}

/**
 * 对 DailyNote 的自定义属性进行设置, custom-dailynote-yyyyMMdd: yyyyMMdd
 * https://github.com/frostime/siyuan-dailynote-today/blob/v1.3.0/src/func/dailynote/dn-attr.ts
 * @Ref https://github.com/siyuan-note/siyuan/issues/9807
 * @param doc_id 日记的 id
 */
export function setCustomDNAttr(doc_id: string, date?: Date): Promise<unknown> {
    const td = formatDate(date);
    const attr = `custom-dailynote-${td}`;
    // 构建 attr: td
    const attrs: { [key: string]: string } = {};
    attrs[attr] = td;
    return serverApi.setBlockAttrs(doc_id, attrs);
}

interface DailyCreationEvent {
    cmd: string;
    app?: string;
    data?: { box?: { id?: string }; path?: string };
}

// The native response only contains an ID, even when a concurrent request
// created the note first. Only the creator gets a matching creation broadcast.
export async function createNativeDailyNote(notebook: string, date: string, verifyCreation: boolean) {
    const create = async (requestApp?: string) => {
        const payload = requestApp ? { notebook, date, app: requestApp } : { notebook, date };
        const result = await serverApi.strictRequest<{ id: string }>('/api/filetree/createDailyNote', payload);
        if (!result?.id) throw new Error('Missing daily note ID');
        return result.id;
    };

    const bus = eventBus.value;
    if (!verifyCreation || !bus) return { id: await create(), confirmedNew: false };

    const requestApp = window.Lute.NewNodeID();
    let notify: (path: string) => void;
    const createdPath = new Promise<string>(resolve => { notify = resolve; });
    const onCreated = ({ detail }: CustomEvent<DailyCreationEvent>) => {
        if (detail.cmd !== 'createdailynote' || detail.app !== requestApp) return;
        const data = detail.data;
        if (data?.box?.id === notebook && typeof data.path === 'string') notify(data.path);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    bus.on('ws-main', onCreated);
    try {
        const id = await create(requestApp);
        const timeout = new Promise<string>(resolve => { timer = setTimeout(() => resolve(''), 1000); });
        const path = await Promise.race([createdPath, timeout]);
        return { id, confirmedNew: path.endsWith('/' + id + '.sy') };
    } finally {
        clearTimeout(timer);
        bus.off('ws-main', onCreated);
    }
}

/** Calendar identities are immutable, including during migration of legacy notes. */
export type PeriodicNoteKind = 'weekly' | 'monthly' | 'yearly';

export function periodAttrState(attrs: Record<string, string>, kind: PeriodicNoteKind, key: string) {
    const prefix = `custom-calendar-${kind}-`;
    const name = prefix + key;
    if (Object.prototype.hasOwnProperty.call(attrs, name)) return 'existing';
    return Object.keys(attrs).some(k => k.startsWith(prefix)) ? 'conflict' : 'missing';
}

// A click and a backfill may both claim the same document before SQL has caught up.
const pendingClaims = new Map<string, Promise<unknown>>();

export async function claimPeriod(docID: string, kind: PeriodicNoteKind, key: string) {
    const lockKey = `${docID}:${kind}`;
    while (pendingClaims.has(lockKey)) {
        await pendingClaims.get(lockKey);
    }
    const operation = async () => {
        const state = periodAttrState(await serverApi.getBlockAttrs(docID), kind, key);
        if (state !== 'missing') return state;
        await serverApi.setBlockAttrs(docID, { [`custom-calendar-${kind}-${key}`]: key });
        return 'added' as const;
    };
    const claim = operation();
    pendingClaims.set(lockKey, claim);
    try {
        return await claim;
    } finally {
        pendingClaims.delete(lockKey);
    }
}

export function openDoc(doc_id: DocumentId) {
    //打开文档
    if (isMobile.value === true) {
        openMobileFileById(app.value, doc_id, ['cb-get-all']);
    } else {
        openTab({
            app: app.value,
            doc: {
                id: doc_id,
                zoomIn: false
            }
        });
    }
}

