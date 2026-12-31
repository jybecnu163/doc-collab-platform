// 可见性权限判定：公共根下全部公开，私有根下全部私有（仅所属用户可见/可写）
import {store, persistDocuments} from './store.js';

export const PUBLIC_ROOT_ID = 'root-public';

export function privateRootId(user) {
    return 'root-private:' + user;
}

// 从请求头 X-User（URL 编码，兼容中文名）或查询参数获取当前登录用户
export function userOf(req) {
    const raw = req.get('X-User') || req.query.user || '';
    try {
        return decodeURIComponent(String(raw)).trim();
    } catch {
        return '';
    }
}

// 构造 nodeId -> node 索引
export function nodeMap() {
    return new Map(store.documents.map(d => [d.id, d]));
}

// 按需确保「公共目录」与当前用户的「我的私有目录」两个顶层根存在
export function ensureRootFolders(user) {
    const byId = nodeMap();
    let changed = false;
    if (!byId.has(PUBLIC_ROOT_ID)) {
        store.documents.unshift({
            id: PUBLIC_ROOT_ID,
            title: '公共目录',
            type: 'folder',
            parentId: null,
            visibility: 'public',
            owner: null,
            createdAt: Date.now()
        });
        changed = true;
    }
    if (user) {
        const pid = privateRootId(user);
        if (!byId.has(pid)) {
            store.documents.push({
                id: pid,
                title: '我的私有目录',
                type: 'folder',
                parentId: null,
                visibility: 'private',
                owner: user,
                createdAt: Date.now()
            });
            changed = true;
        }
    }
    if (changed) persistDocuments();
}

// 是否为受保护的顶层根
export function isRootFolder(node) {
    return !!(node && !node.parentId &&
        (node.id === PUBLIC_ROOT_ID || node.id.startsWith('root-private:')));
}

// 返回节点所属的顶层根（沿 parentId 上溯）
export function rootOf(node, byId) {
    const map = byId || nodeMap();
    let cur = node;
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (!cur.parentId) return cur;
        cur = map.get(cur.parentId);
    }
    return cur;
}

// 两个节点是否同属一个顶层根
export function sameRoot(a, b, byId) {
    const map = byId || nodeMap();
    const ra = rootOf(a, map);
    const rb = rootOf(b, map);
    return !!(ra && rb && ra.id === rb.id);
}

// 强制节点可见性与所有者与其顶层根一致
export function syncVisibilityFromRoot(node, byId) {
    const root = rootOf(node, byId);
    if (!root) return;
    node.visibility = root.visibility === 'private' ? 'private' : 'public';
    node.owner = root.visibility === 'private' ? root.owner : null;
}

// 返回从节点到根的路径（含自身），用于继承父目录的私有属性
function chainOf(node, byId) {
    const chain = [];
    const seen = new Set();
    let cur = node;
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.push(cur);
        cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return chain;
}

// 可见性判定：路径上任一私有节点的所有者不是 user 时不可见
export function isVisible(node, user, byId) {
    const map = byId || nodeMap();
    if (!node) return false;
    for (const n of chainOf(node, map)) {
        if (n.visibility === 'private' && n.owner !== user) return false;
    }
    return true;
}

// 写权限与可见性一致：私有子树仅 owner 可修改
export function canWrite(node, user, byId) {
    return isVisible(node, user, byId);
}

export function visibleDocuments(user) {
    const byId = nodeMap();
    return store.documents.filter(d => isVisible(d, user, byId));
}

// 查找用户可见的节点；不存在或无权访问返回 null（避免泄露私有节点是否存在）
export function findVisible(id, user) {
    const byId = nodeMap();
    const node = byId.get(id);
    return node && isVisible(node, user, byId) ? node : null;
}
