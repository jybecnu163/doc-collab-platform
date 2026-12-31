// 多文档协同会话管理：为每个打开的文档维护 Y.Doc、WebsocketProvider 与 Tiptap Editor
import * as Y from 'yjs';
import {WebsocketProvider} from 'y-websocket';
import {Editor} from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import {state, syncClientUsers} from './state.js';
import {api} from './api.js';
import {AuthorshipMarks} from './authorship.js';
import {formatExtensions} from './format.js';
import {base64ToBytes, bytesToBase64} from './config.js';

// 从已提交版本的完整 Yjs 更新中求出状态向量字节（update 与 stateVector 不能直接混用）
function stateVectorOf(stateBase64) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, base64ToBytes(stateBase64));
    const vec = Y.encodeStateVector(doc);
    doc.destroy();
    return vec;
}

// 依据基线状态向量把在线文档项分为「基线已有」「本人新增」「他人未保存新增」，
// 仅保留前两者构造块文本，精确剥离他人尚未保存的协同内容
function ownBlocks(ydoc, baseVectorBytes) {
    const baseVector = Y.decodeStateVector(baseVectorBytes);
    const myClient = ydoc.clientID;
    let hasOtherUnsaved = false;
    const inBase = item => baseVector.get(item.id.client) > item.id.clock;
    const isOtherUnsaved = item => !item.deleted && !inBase(item) && item.id.client !== myClient;

    function collect(el) {
        if (el._item && isOtherUnsaved(el._item)) hasOtherUnsaved = true;
        let s = '';
        for (const c of el.toArray()) {
            if (typeof c === 'string') s += c;
            else if (c instanceof Y.XmlText) {
                let item = c._start;
                while (item) {
                    if (!item.deleted) {
                        if (isOtherUnsaved(item)) hasOtherUnsaved = true;
                        const text = typeof item.content.str === 'string' ? item.content.str : '';
                        if (text && (inBase(item) || item.id.client === myClient)) s += text;
                    }
                    item = item.right;
                }
            } else if (c instanceof Y.XmlElement) {
                const sub = collect(c);
                if (s.length && !s.endsWith('\n')) s += '\n';
                s += sub;
            }
        }
        return s;
    }

    const blockAttrKeys = ['textAlign', 'lineHeight', 'blockBorder', 'blockBorderColor', 'indent'];
    const blocks = ydoc.getXmlFragment('default').toArray().map(el => {
        const attrs = {};
        for (const k of blockAttrKeys) {
            const v = el.getAttribute(k);
            if (v) attrs[k] = v;
        }
        return {
            tag: el.nodeName,
            level: Number(el.getAttribute('level')) || 0,
            text: collect(el),
            attrs
        };
    });
    return {blocks, hasOtherUnsaved};
}

// 生成保存负载：存在他人未保存内容时仅提交过滤后的本人块；
// 否则提交相对基线的本地 Yjs 更新，完整保留富文本样式
export function ownSavePayload(session) {
    if (!session.baseStateVector) {
        return {localState: bytesToBase64(Y.encodeStateAsUpdate(session.ydoc))};
    }
    const {blocks, hasOtherUnsaved} = ownBlocks(session.ydoc, session.baseStateVector);
    if (hasOtherUnsaved) return {blocks};
    return {localState: bytesToBase64(Y.encodeStateAsUpdate(session.ydoc, session.baseStateVector))};
}

// 保存/撤销/冲突解决后，用最新已提交状态重置基线向量
export function resetBaseline(session, stateBase64) {
    if (stateBase64) session.baseStateVector = stateVectorOf(stateBase64);
}

// ---------- 打开文档 / 多标签会话 ----------
export function openDocument(docId) {
    let session = state.sessions.get(docId);
    if (!session) {
        const ydoc = new Y.Doc();
        const provider = new WebsocketProvider(
            'ws://' + location.host + '/collab',
            docId,
            ydoc,
            {params: {user: state.user.name}}
        );
        provider.awareness.setLocalStateField('user', state.user);
        session = {
            ydoc, provider, editor: null,
            baseStateVector: null, baseVersion: 0, dirty: false
        };
        state.sessions.set(docId, session);

        provider.awareness.on('change', () => {
            syncClientUsers(provider);
            if (state.currentDocId === docId) state.hooks.refreshOnlineUsers?.(provider);
        });
        // 本地编辑标记未保存；来自服务端/协作者的同步（origin=provider）不标记 dirty
        ydoc.on('update', (update, origin) => {
            if (origin === provider) return;
            session.dirty = true;
            if (state.currentDocId === docId) state.hooks.refreshSaveStatus?.(session);
        });
        session.versionReady = api.getDocumentState(docId)
            .then(d => {
                if (!d || typeof d.version !== 'number' || !d.state) {
                    throw new Error('文档基线状态不可用');
                }
                session.baseVersion = d.version;
                session.baseStateVector = stateVectorOf(d.state);
                if (state.currentDocId === docId) state.hooks.refreshSaveStatus?.(session);
            })
            .catch(() => {
                // 基线获取失败时退回版本号，保存仍可用整份状态兜底
                return api.getVersion(docId).then(d => {
                    session.baseVersion = Number(d.version) || 1;
                    if (state.currentDocId === docId) state.hooks.refreshSaveStatus?.(session);
                });
            });
    }

    if (state.activeEditor) {
        state.activeEditor.destroy();
        state.activeEditor = null;
    }

    const mount = document.getElementById('editor-mount');
    mount.innerHTML = '';

    const editor = new Editor({
        element: mount,
        extensions: [
            StarterKit.configure({history: false}),
            ...formatExtensions,
            Collaboration.configure({document: session.ydoc}),
            CollaborationCursor.configure({provider: session.provider, user: state.user}),
            AuthorshipMarks.configure({ydoc: session.ydoc, provider: session.provider})
        ]
    });

    session.editor = editor;
    state.activeEditor = editor;
    state.activeSession = session;
    state.currentDocId = docId;

    state.hooks.attachFormat?.(editor);
    state.hooks.refreshDocList?.();
    state.hooks.refreshTabs?.();
    state.hooks.refreshOnlineUsers?.(session.provider);
    // state.hooks.refreshAIScope?.();
    // state.hooks.hideAcceptBar?.();
    state.hooks.onDocumentSwitch?.();
    state.hooks.refreshSaveStatus?.(session);
}

export function destroySession(docId) {
    const session = state.sessions.get(docId);
    if (!session) return;
    if (session.editor) session.editor.destroy();
    try {
        session.provider.destroy();
    } catch {
    }
    try {
        session.ydoc.destroy();
    } catch {
    }
    state.sessions.delete(docId);
}

export function destroyAllSessions() {
    for (const docId of Array.from(state.sessions.keys())) destroySession(docId);
}

export function closeTab(docId) {
    destroySession(docId);

    if (state.currentDocId === docId) {
        state.currentDocId = null;
        state.activeEditor = null;
        state.activeSession = null;
        document.getElementById('editor-mount').innerHTML = '';
        state.hooks.refreshOnlineUsers?.(null);
        const first = state.sessions.keys().next().value;
        if (first) {
            openDocument(first);
            return;
        } else {
            state.hooks.clearAIEmpty?.();
            state.hooks.refreshSaveStatus?.(null);
        }
    }
    state.hooks.refreshTabs?.();
    state.hooks.refreshDocList?.();
}
