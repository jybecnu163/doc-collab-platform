// 持久化层：目录元数据 JSON、Y.Doc 二进制与版本快照的读写及启动初始化
import fs from 'fs';
import path from 'path';
import {
    DOCS_FILE, COMMENTS_FILE, VERSIONS_FILE, YDOC_DIR, VERSIONS_DIR
} from './config.js';
import {stateFromBlocks} from './merge.js';

fs.mkdirSync(YDOC_DIR, {recursive: true});
fs.mkdirSync(VERSIONS_DIR, {recursive: true});

export function loadJson(file, def) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return def;
    }
}

export function saveJson(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// 内存中的元数据索引，随写盘操作同步更新
export const store = {
    documents: [],
    comments: {},
    versions: {}
};

export function persistDocuments() {
    saveJson(DOCS_FILE, store.documents);
}

export function persistComments() {
    saveJson(COMMENTS_FILE, store.comments);
}

export function persistVersions() {
    saveJson(VERSIONS_FILE, store.versions);
}

// 新建文档的空正文：单个空段落
export function emptyState() {
    return stateFromBlocks([{tag: 'paragraph', level: 0, text: ''}]);
}

export function ydocFile(docId) {
    return path.join(YDOC_DIR, docId + '.bin');
}

export function snapshotFile(docId, version) {
    const dir = path.join(VERSIONS_DIR, docId);
    fs.mkdirSync(dir, {recursive: true});
    return path.join(dir, version + '.bin');
}

export function getVersion(docId) {
    return store.versions[docId] || 0;
}

export function hasDocument(docId) {
    return store.documents.some(d => d.id === docId && !isFolder(d));
}

export function isFolder(node) {
    return !!(node && node.type === 'folder');
}

export function readSnapshot(docId, version) {
    const fp = snapshotFile(docId, version);
    return fs.existsSync(fp) ? fs.readFileSync(fp) : null;
}

export function readYdoc(docId) {
    const fp = ydocFile(docId);
    return fs.existsSync(fp) ? fs.readFileSync(fp) : null;
}

export function writeYdoc(docId, state) {
    fs.writeFileSync(ydocFile(docId), state);
}

export function writeSnapshot(docId, version, state) {
    fs.writeFileSync(snapshotFile(docId, version), state);
}

// 删除某文档的 Y.Doc 与全部版本快照，并移除版本记录
export function deleteDocumentFiles(docId) {
    const fp = ydocFile(docId);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
    fs.rmSync(path.join(VERSIONS_DIR, docId), {recursive: true, force: true});
    delete store.versions[docId];
    persistVersions();
}

// 启动初始化：加载元数据，已有 .bin 的文档视为版本 1 并保存基线快照
export function initStore() {
    store.documents = loadJson(DOCS_FILE, [
        {id: 'welcome', title: '欢迎文档', createdAt: Date.now()}
    ]);
    store.comments = loadJson(COMMENTS_FILE, {});
    store.versions = loadJson(VERSIONS_FILE, {});
    persistDocuments();

    for (const doc of store.documents) {
        if (isFolder(doc)) continue;
        if (!store.versions[doc.id]) {
            const state = readYdoc(doc.id) || emptyState();
            if (!fs.existsSync(ydocFile(doc.id))) writeYdoc(doc.id, state);
            writeSnapshot(doc.id, 1, state);
            store.versions[doc.id] = 1;
        }
    }
    persistVersions();
}
