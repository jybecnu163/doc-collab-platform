// 左栏目录树（公共根/私有根、递归渲染、折叠、新建、重命名、移动、级联删除）与标签页
import {state} from './state.js';
import {api} from './api.js';
import {openDocument, closeTab} from './sessions.js';

const PUBLIC_ROOT = 'root-public';
const privateRoot = user => 'root-private:' + user;
let movingNode = null;

// ---------- 目录树与标签页 ----------
function isFolder(node) {
    return node && node.type === 'folder';
}

function isRoot(node) {
    return node && !node.parentId;
}

function nodeIndex() {
    return new Map(state.documents.map(d => [d.id, d]));
}

// 返回节点所属顶层根 id
function rootIdOf(node) {
    const byId = nodeIndex();
    const seen = new Set();
    let cur = node;
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (!cur.parentId) return cur.id;
        cur = byId.get(cur.parentId);
    }
    return cur ? cur.id : null;
}

// 生成从顶层根到节点的完整路径，用于移动目标下拉展示
function pathOf(node) {
    const byId = nodeIndex();
    const names = [];
    const seen = new Set();
    let cur = node;
    while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        names.unshift(cur.title);
        cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
    return names.join(' / ');
}

function childrenOf(parentId, validIds) {
    const key = parentId || null;
    const list = state.documents.filter(d =>
        (d.parentId || null) === key && (!validIds || validIds.has(d.id))
    );
    return [...list.filter(isFolder), ...list.filter(d => !isFolder(d))];
}

// 递归收集节点及其全部后代 id，用于级联删除与确认提示
function descendants(rootId) {
    const ids = new Set([rootId]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const node of state.documents) {
            if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
                ids.add(node.id);
                changed = true;
            }
        }
    }
    return ids;
}

function makeAction(label, title, className, handler) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tree-act' + (className ? ' ' + className : '');
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', e => {
        e.stopPropagation();
        handler();
    });
    return btn;
}

async function createIn(parentId, type) {
    const dir = type === 'folder';
    const title = prompt(dir ? '文件夹名称' : '文档标题', dir ? '新建文件夹' : '新文档');
    if (!title || !title.trim()) return;
    let targetParent = parentId;
    if (!targetParent) {
        // 顶部新建：按「新建到」选择落到公共根或当前用户的私有根
        const choice = document.getElementById('dir-visibility').value;
        targetParent = choice === 'private' ? privateRoot(state.user ? state.user.name : '') : PUBLIC_ROOT;
        if (!state.documents.some(d => d.id === targetParent)) {
            await loadDocuments();
            if (!state.documents.some(d => d.id === targetParent)) {
                alert('请先登录后再创建私有内容');
                return;
            }
        }
    }
    const {ok, data} = await api.createDocument({title: title.trim(), parentId: targetParent, type});
    if (!ok) return;
    state.documents.push(data);
    renderDocList();
    if (!dir) openDocument(data.id);
}

async function renameNode(node) {
    const input = prompt('重命名', node.title);
    if (input === null) return;
    const title = input.trim();
    if (!title || title === node.title) return;
    const {ok, data} = await api.updateDocument(node.id, {title});
    if (!ok) return;
    Object.assign(node, data);
    renderDocList();
    state.hooks.refreshTabs?.();
}

function closeMoveDialog() {
    document.getElementById('move-overlay').classList.add('hidden');
    movingNode = null;
}

// 打开移动弹层：仅列出同一顶层根内、非自身及后代的目标文件夹
function openMoveDialog(node) {
    movingNode = node;
    const excluded = descendants(node.id);
    const rid = rootIdOf(node);
    const targets = state.documents.filter(d =>
        isFolder(d) && !excluded.has(d.id) && rootIdOf(d) === rid
    );
    const sel = document.getElementById('move-target');
    sel.innerHTML = '';
    for (const t of targets) {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = pathOf(t);
        sel.appendChild(opt);
    }
    document.getElementById('move-hint').textContent =
        `将「${node.title}」移动到目标目录（仅可在同一顶层目录内移动，公开/私有归属自动保持一致）`;
    document.getElementById('move-overlay').classList.remove('hidden');
}

async function confirmMove() {
    if (!movingNode) return;
    const parentId = document.getElementById('move-target').value;
    const {ok, data} = await api.updateDocument(movingNode.id, {parentId});
    if (!ok) {
        alert('移动失败，请刷新目录后重试');
        return;
    }
    Object.assign(movingNode, data);
    closeMoveDialog();
    renderDocList();
    state.hooks.refreshTabs?.();
}

async function deleteNode(node) {
    const ids = descendants(node.id);
    const extra = ids.size > 1 ? '及其中的 ' + (ids.size - 1) + ' 个子节点' : '';
    if (!confirm('确定删除' + (isFolder(node) ? '文件夹' : '文档') + '"' + node.title + '"' + extra + '？')) return;
    const {ok} = await api.deleteDocument(node.id);
    if (!ok) return;
    state.documents = state.documents.filter(d => !ids.has(d.id));
    for (const id of ids) {
        if (state.sessions.has(id)) closeTab(id);
    }
    renderDocList();
    state.hooks.refreshTabs?.();
}

function renderNodeInto(node, container, depth, validIds) {
    const dir = isFolder(node);
    const root = isRoot(node);
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'tree-row' + (dir ? ' folder-row' : '') +
        (!dir && node.id === state.currentDocId ? ' active' : '');
    row.style.paddingLeft = (6 + depth * 14) + 'px';

    const toggle = document.createElement('span');
    toggle.className = 'tree-toggle';
    const collapsed = dir && state.collapsedFolders.has(node.id);
    toggle.textContent = dir ? (collapsed ? '▸' : '▾') : '';

    const icon = document.createElement('span');
    icon.className = 'tree-icon';
    icon.textContent = root ? (node.visibility === 'private' ? '◈' : '◇') : (dir ? '▣' : '▤');

    const title = document.createElement('span');
    title.className = 'tree-title';
    title.textContent = node.title;
    title.title = node.title;

    const vis = document.createElement('span');
    const priv = node.visibility === 'private';
    vis.className = 'vis-tag ' + (priv ? 'private' : 'public');
    vis.textContent = priv ? '私' : '公';
    vis.title = priv ? `私有 · 仅 ${node.owner || '创建者'} 可见` : '公共 · 所有人可见';

    const actions = document.createElement('span');
    actions.className = 'tree-actions';
    if (dir) {
        actions.appendChild(makeAction('＋', '在此文件夹新建文档', '', () => createIn(node.id, 'doc')));
        actions.appendChild(makeAction('▣', '在此文件夹新建子文件夹', '', () => createIn(node.id, 'folder')));
    }
    if (!root) {
        actions.appendChild(makeAction('移', '移动到其他目录', '', () => openMoveDialog(node)));
        actions.appendChild(makeAction('改', '重命名', '', () => renameNode(node)));
        actions.appendChild(makeAction('删', '删除', 'del', () => deleteNode(node)));
    }

    row.appendChild(toggle);
    row.appendChild(icon);
    row.appendChild(title);
    row.appendChild(vis);
    row.appendChild(actions);
    row.addEventListener('click', () => {
        if (dir) {
            if (state.collapsedFolders.has(node.id)) state.collapsedFolders.delete(node.id);
            else state.collapsedFolders.add(node.id);
            renderDocList();
        } else {
            openDocument(node.id);
        }
    });
    li.appendChild(row);

    if (dir && !collapsed) {
        const sub = document.createElement('ul');
        sub.className = 'tree-children';
        for (const child of childrenOf(node.id, validIds)) {
            renderNodeInto(child, sub, depth + 1, validIds);
        }
        li.appendChild(sub);
    }
    container.appendChild(li);
}

export async function loadDocuments() {
    state.documents = await api.getDocuments();
    renderDocList();
}

export function renderDocList() {
    const ul = document.getElementById('doc-list');
    ul.innerHTML = '';
    const validIds = new Set(state.documents.map(d => d.id));
    // parentId 指向不存在节点的，兜底当作根节点渲染
    const roots = childrenOf(null, validIds);
    for (const node of roots) renderNodeInto(node, ul, 0, validIds);
}

export function renderTabs() {
    const tabs = document.getElementById('editor-tabs');
    tabs.innerHTML = '';
    for (const docId of state.sessions.keys()) {
        const doc = state.documents.find(d => d.id === docId);
        const tab = document.createElement('div');
        tab.className = 'tab' + (docId === state.currentDocId ? ' active' : '');
        const titleSpan = document.createElement('span');
        titleSpan.textContent = doc ? doc.title : '未命名';
        const closeSpan = document.createElement('span');
        closeSpan.className = 'close';
        closeSpan.textContent = '×';
        tab.appendChild(titleSpan);
        tab.appendChild(closeSpan);
        tab.addEventListener('click', (e) => {
            if (e.target.classList.contains('close')) closeTab(docId);
            else openDocument(docId);
        });
        tabs.appendChild(tab);
    }
}

export function initDirectory() {
    document.getElementById('new-doc-btn').addEventListener('click', () => createIn(null, 'doc'));
    document.getElementById('new-folder-btn').addEventListener('click', () => createIn(null, 'folder'));
    document.getElementById('move-cancel').addEventListener('click', closeMoveDialog);
    document.getElementById('move-confirm').addEventListener('click', confirmMove);
}
