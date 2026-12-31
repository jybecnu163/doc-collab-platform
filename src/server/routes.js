// REST 路由：目录树 CRUD、评论、版本查询、显式保存/三方合并/冲突解决、撤销未保存修改
// 所有涉及具体节点的接口均按可见性校验：公共节点全员可见，私有子树仅 owner 可见
import {
    store, persistDocuments, persistComments, persistVersions,
    emptyState, writeYdoc, writeSnapshot, readSnapshot, readYdoc,
    getVersion, hasDocument, isFolder, deleteDocumentFiles
} from './store.js';
import {getExistingRoom, deleteRoom} from './room.js';
import {
    applyBlocksToYdoc, applyResolutions, blocksFromState,
    merge3, stateFromBlocks
} from './merge.js';
import {
    userOf, nodeMap, canWrite, visibleDocuments, findVisible,
    ensureRootFolders, isRootFolder, sameRoot, syncVisibilityFromRoot
} from './access.js';
import {logger} from './logger.js';
import * as Y from 'yjs';

// 冲突暂存：docId -> { baseVersion, ops }，等待 /resolve 提交解决方案
const pendingConflicts = new Map();

function blocksText(blocks) {
    return blocks.map(b => b.text).join('\n');
}

// 收集节点及其全部后代 id（用于目录级联删除与循环移动检测）
function descendants(rootId) {
    const ids = new Set([rootId]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const node of store.documents) {
            if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
                ids.add(node.id);
                changed = true;
            }
        }
    }
    return ids;
}

// 判断将 id 移到 parentId 下是否会形成目录环
function wouldCreateCycle(id, parentId) {
    if (!parentId) return false;
    return parentId === id || descendants(id).has(parentId);
}

// 将最终块列表写盘、递增版本，并以最小块级 diff 同步给在线房间
function commitBlocks(docId, blocks) {
    const state = stateFromBlocks(blocks);
    const newVersion = getVersion(docId) + 1;
    writeYdoc(docId, state);
    writeSnapshot(docId, newVersion, state);
    store.versions[docId] = newVersion;
    persistVersions();
    const room = getExistingRoom(docId);
    if (room) {
        // 用标准 Yjs 操作同步给在线协作者（不写盘）
        applyBlocksToYdoc(room.doc, blocks, null);
    }
    logger.info('提交版本', {docId, version: newVersion, blocks: blocks.length});
    return newVersion;
}

export function registerRoutes(app) {
    // 获取当前用户可见的目录树（公共根 + 自己的私有根，按需创建顶层根）
    app.get('/api/documents', (req, res) => {
        const user = userOf(req);
        ensureRootFolders(user);
        res.json(visibleDocuments(user));
    });

    // 新建文件夹或文档；必须位于公共根或私有根之下，可见性继承所在根
    app.post('/api/documents', (req, res) => {
        const user = userOf(req);
        const {title, parentId, type} = req.body || {};
        const isDir = type === 'folder';
        const byId = nodeMap();
        const parent = parentId ? byId.get(parentId) : null;

        if (!parent || parent.type !== 'folder' || !canWrite(parent, user, byId)) {
            logger.warn('创建节点失败：父目录不存在或无权访问', {title, parentId, user});
            return res.status(403).json({error: '父目录不存在或无权访问'});
        }
        const doc = {
            id: crypto.randomUUID(),
            title: title || (isDir ? '新建文件夹' : '未命名文档'),
            parentId,
            createdAt: Date.now()
        };
        syncVisibilityFromRoot(doc, byId);
        if (doc.visibility === 'private' && !user) {
            return res.status(400).json({error: '创建私有目录请先登录'});
        }
        const {visibility: vis, owner} = doc;
        if (isDir) doc.type = 'folder';
        store.documents.push(doc);
        persistDocuments();
        if (!isDir) {
            const empty = emptyState();
            writeYdoc(doc.id, empty);
            writeSnapshot(doc.id, 1, empty);
            store.versions[doc.id] = 1;
            persistVersions();
        }
        logger.info('创建节点', {id: doc.id, title: doc.title, type: isDir ? 'folder' : 'doc',
            visibility: vis, owner, parentId, user});
        res.json(doc);
    });

    // 重命名或移动节点；只能在同一个顶层根内移动，可见性始终由所在根决定
    app.patch('/api/documents/:id', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        const byId = nodeMap();
        const doc = findVisible(id, user);
        if (!doc || !canWrite(doc, user, byId)) {
            logger.warn('更新节点失败：节点不存在或无权访问', {id, user});
            return res.status(404).json({error: '节点不存在或无权访问'});
        }
        if (isRootFolder(doc)) {
            return res.status(400).json({error: '顶层目录不可修改'});
        }
        const {title, parentId} = req.body || {};
        if (title !== undefined) {
            const t = String(title).trim();
            if (!t) {
                logger.warn('更新节点失败：名称为空', {id, user});
                return res.status(400).json({error: '名称不能为空'});
            }
            doc.title = t;
        }
        if (parentId !== undefined) {
            const target = parentId ? byId.get(parentId) : null;
            if (!target || target.type !== 'folder' || !canWrite(target, user, byId)) {
                logger.warn('移动节点失败：目标目录不存在或无权访问', {id, parentId, user});
                return res.status(403).json({error: '目标目录不存在或无权访问'});
            }
            if (!sameRoot(doc, target, byId)) {
                logger.warn('移动节点失败：禁止跨公共/私有根移动', {id, parentId, user});
                return res.status(400).json({error: '不能跨公共目录与私有目录移动'});
            }
            if (wouldCreateCycle(id, parentId)) {
                logger.warn('移动节点失败：检测到目录环', {id, parentId, user});
                return res.status(400).json({error: '不能移动到自身或其子目录下'});
            }
            doc.parentId = parentId;
            syncVisibilityFromRoot(doc, byId);
        }
        persistDocuments();
        logger.info('更新节点', {id, title: doc.title, parentId: doc.parentId,
            visibility: doc.visibility, user});
        res.json(doc);
    });

    // 删除节点（文件夹级联删除；保留他人私有子节点并提升到上级，避免误删）
    app.delete('/api/documents/:id', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        const byId = nodeMap();
        const node = findVisible(id, user);
        if (!node || !canWrite(node, user, byId)) {
            logger.warn('删除节点失败：节点不存在或无权访问', {id, user});
            return res.status(404).json({error: '节点不存在或无权访问'});
        }
        if (isRootFolder(node)) {
            return res.status(400).json({error: '顶层目录不可删除'});
        }
        const ids = descendants(id);
        const deletable = new Set([...ids].filter(nid => canWrite(byId.get(nid), user, byId)));
        const detached = [...ids].filter(nid => !deletable.has(nid));
        const folderIds = new Set(
            store.documents.filter(d => deletable.has(d.id) && isFolder(d)).map(d => d.id)
        );
        const parentOfDeleted = node.parentId || null;
        for (const nid of detached) {
            byId.get(nid).parentId = parentOfDeleted;
        }
        store.documents = store.documents.filter(d => !deletable.has(d.id));
        persistDocuments();
        for (const nodeId of deletable) {
            if (folderIds.has(nodeId)) continue;
            deleteDocumentFiles(nodeId);
            pendingConflicts.delete(nodeId);
            deleteRoom(nodeId);
        }
        logger.info('删除节点', {id, deletedCount: deletable.size, detached: detached.length,
            folders: folderIds.size, user});
        res.json({ok: true, deleted: Array.from(deletable), detached});
    });

    // 评论接口（元数据持久化，前端暂未实现完整交互）
    app.get('/api/documents/:id/comments', (req, res) => {
        const user = userOf(req);
        if (!findVisible(req.params.id, user)) {
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        res.json(store.comments[req.params.id] || []);
    });

    app.post('/api/documents/:id/comments', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user)) {
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        const {content, anchor} = req.body || {};
        const c = {
            id: crypto.randomUUID(),
            content,
            anchor,
            createdAt: Date.now()
        };
        store.comments[id] = store.comments[id] || [];
        store.comments[id].push(c);
        persistComments();
        logger.info('新增评论', {docId: id, commentId: c.id, user});
        res.json(c);
    });

    // ---------- 显式保存 / 版本合并 / 冲突解决 ----------
    app.get('/api/documents/:id/version', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user) || !hasDocument(id)) {
            logger.warn('查询版本失败：文档不存在或无权访问', {id, user});
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        res.json({version: getVersion(id)});
    });

    // 获取已提交版本的完整 Y.Doc 状态，供客户端建立「仅本地修改」的影子基线
    app.get('/api/documents/:id/state', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user) || !hasDocument(id)) {
            logger.warn('查询文档状态失败：文档不存在或无权访问', {id, user});
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        const buf = readYdoc(id);
        res.json({version: getVersion(id), state: buf ? buf.toString('base64') : ''});
    });

    // 仅保存提交者本人的修改：前端上传相对基线的本地 Yjs 更新（localState），
    // 服务端在 baseVersion 对应的已提交快照上重放，避免把他人尚未保存的协同内容一并写盘。
    // 保存结果：saved（无人提交新版本或内容与当前版本一致）、conflict（已有他人提交且存在差异，后保存者需解决）
    app.post('/api/documents/:id/save', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user) || !hasDocument(id)) {
            logger.warn('保存失败：文档不存在或无权访问', {id, user});
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        const {baseVersion, localState, blocks, state} = req.body || {};
        // blocks：客户端按基线状态向量过滤出的「仅本人修改」块列表（并发编辑时使用）
        // localState：相对基线的本地 Yjs 更新（无他人未保存内容时使用，完整保留富文本样式）
        // state：旧客户端提交的整份状态，保留兼容
        const updateB64 = localState !== undefined ? localState : state;
        if (!blocks && !updateB64) {
            logger.warn('保存失败：缺少本地修改', {id, user});
            return res.status(400).json({error: '缺少本地修改'});
        }

        const currentVersion = getVersion(id);
        const base = Number(baseVersion);
        pendingConflicts.delete(id);

        if (!Number.isInteger(base) || base > currentVersion || base < 1) {
            logger.warn('保存失败：基础版本无效', {id, base, currentVersion, user});
            return res.status(400).json({error: '无效的基础版本'});
        }

        // 基线是共同祖先：与当前版本相同则取磁盘状态，否则取 base 对应的历史快照
        const baseBuf = base === currentVersion ? readYdoc(id) : readSnapshot(id, base);
        if (!baseBuf) {
            logger.error('保存失败：基线版本快照缺失', {id, base, currentVersion, user});
            return res.status(400).json({error: '基线版本快照不存在'});
        }

        let oursBuf;
        try {
            if (Array.isArray(blocks)) {
                oursBuf = stateFromBlocks(blocks);
            } else {
                const oursDoc = new Y.Doc();
                Y.applyUpdate(oursDoc, new Uint8Array(baseBuf));
                Y.applyUpdate(oursDoc, new Uint8Array(Buffer.from(updateB64, 'base64')));
                oursBuf = Buffer.from(Y.encodeStateAsUpdate(oursDoc));
                oursDoc.destroy();
            }
        } catch {
            logger.warn('保存失败：状态格式错误', {id, user});
            return res.status(400).json({error: '状态格式错误'});
        }

        if (base === currentVersion) {
            // 无人提交过更新的版本，仅写盘基线 + 本人修改（保留富文本样式与完整 CRDT 状态）
            const version = currentVersion + 1;
            writeYdoc(id, oursBuf);
            writeSnapshot(id, version, oursBuf);
            store.versions[id] = version;
            persistVersions();
            logger.info('保存成功（仅本人修改）', {id, base, version, bytes: oursBuf.length, user});
            return res.json({status: 'saved', version, state: oursBuf.toString('base64')});
        }

        // 有他人已提交：仅保存本人修改，需由后保存者确认如何解决与已提交版本的差异
        const theirsBuf = readYdoc(id);
        const baseBlocks = blocksFromState(baseBuf);
        const oursBlocks = blocksFromState(oursBuf);
        const theirsBlocks = blocksFromState(theirsBuf);
        const sameBlocks = (a, b) =>
            a.length === b.length && a.every((x, i) =>
                x.tag === b[i].tag && x.level === b[i].level && x.text === b[i].text &&
                JSON.stringify(x.attrs || {}) === JSON.stringify(b[i].attrs || {}));

        if (sameBlocks(oursBlocks, theirsBlocks)) {
            logger.info('保存内容与当前版本一致，无需写盘', {id, base, currentVersion, user});
            return res.json({status: 'saved', version: currentVersion, state: theirsBuf.toString('base64')});
        }

        // 用三方 diff3 定位局部冲突；若双方改动互不影响但仍存在差异，
        // 也交由后保存者整篇确认，避免静默自动合并覆盖任何一方的修改
        const result = merge3(baseBlocks, oursBlocks, theirsBlocks);
        if (result.conflicts.length === 0) {
            result.ops = [{type: 'conflict', id: 0, base: baseBlocks, ours: oursBlocks, theirs: theirsBlocks}];
            result.conflicts = [result.ops[0]];
        }
        pendingConflicts.set(id, {baseVersion: base, ops: result.ops});
        logger.warn('保存存在冲突，等待后保存者解决', {
            id, base, currentVersion, conflicts: result.conflicts.length, user
        });
        res.json({
            status: 'conflict',
            baseVersion: base,
            currentVersion,
            conflicts: result.conflicts.map(c => ({
                id: c.id,
                base: blocksText(c.base),
                ours: blocksText(c.ours),
                theirs: blocksText(c.theirs)
            }))
        });
    });

    // 按用户在冲突弹层中的选择生成最终块列表并写盘
    app.post('/api/documents/:id/resolve', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user) || !hasDocument(id)) {
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        const pending = pendingConflicts.get(id);
        if (!pending) {
            logger.warn('解决冲突失败：无待解决冲突', {id, user});
            return res.status(400).json({error: '没有待解决的冲突，请重新保存'});
        }
        const {resolutions} = req.body || {};
        try {
            const finalBlocks = applyResolutions(pending.ops, resolutions || []);
            const version = commitBlocks(id, finalBlocks);
            pendingConflicts.delete(id);
            logger.info('冲突已解决并保存', {
                id, version, choices: (resolutions || []).map(r => r.choice), user
            });
            res.json({status: 'saved', version, state: readYdoc(id).toString('base64')});
        } catch (e) {
            logger.error('解决冲突异常', {id, error: e.message, user});
            res.status(400).json({error: '冲突解决失败：' + e.message});
        }
    });

    // 撤销未保存修改：将在线房间最小块级同步回最近一次已提交版本（不写盘）
    app.post('/api/documents/:id/revert', (req, res) => {
        const user = userOf(req);
        const id = req.params.id;
        if (!findVisible(id, user) || !hasDocument(id)) {
            logger.warn('撤销失败：文档不存在或无权访问', {id, user});
            return res.status(404).json({error: '文档不存在或无权访问'});
        }
        const committed = readYdoc(id);
        if (!committed) {
            logger.warn('撤销失败：已保存版本不存在', {id, user});
            return res.status(400).json({error: '已保存版本不存在'});
        }
        const room = getExistingRoom(id);
        if (room) {
            applyBlocksToYdoc(room.doc, blocksFromState(committed), null);
        }
        logger.info('撤销未保存修改', {id, version: getVersion(id), roomOnline: !!room, user});
        res.json({version: getVersion(id), state: committed.toString('base64')});
    });
}
