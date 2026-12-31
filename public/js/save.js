import {state} from './state.js';
import {api} from './api.js';
import {escapeHtml} from './config.js';
import {ownSavePayload, resetBaseline} from './sessions.js';

// 保存栏状态、显式保存/自动合并提示、冲突解决弹层与「撤销未保存修改」
// ---------- 显式保存 / 合并 / 冲突解决 ----------
export function updateUndoButton(session = state.activeSession) {
    const btn = document.getElementById('undo-changes-btn');
    if (btn) btn.disabled = !(session && session.dirty);
}

export function updateSaveStatus(session = state.activeSession) {
    const el = document.getElementById('save-status');
    const saveBtn = document.getElementById('save-btn');
    if (!session) {
        el.textContent = '已保存';
        el.classList.remove('dirty');
        updateUndoButton(null);
        if (saveBtn) saveBtn.disabled = true;
        return;
    }
    if (session.dirty) {
        el.textContent = '有未保存修改（基于 v' + session.baseVersion + '）';
        el.classList.add('dirty');
    } else {
        el.textContent = '已保存（v' + session.baseVersion + '）';
        el.classList.remove('dirty');
    }
    // 仅本人有未保存修改时允许保存；他人实时同步的修改不会启用按钮
    updateUndoButton(session);
    if (saveBtn) saveBtn.disabled = !session.dirty;
}

// 撤销当前文档所有未保存修改，恢复在线内容到最近一次已提交版本
export async function undoUnsavedChanges() {
    const session = state.activeSession;
    if (!session || !state.activeEditor || !session.dirty) return;
    const btn = document.getElementById('undo-changes-btn');
    btn.disabled = true;
    try {
        await session.versionReady;
        const {ok, data} = await api.revert(state.currentDocId);
        if (!ok) {
            alert(data.error || '撤销失败');
            return;
        }
        session.baseVersion = data.version;
        if (data.state) resetBaseline(session, data.state);
        session.dirty = false;
        updateSaveStatus(session);
    } catch (e) {
        alert('撤销失败：' + e.message);
    } finally {
        updateUndoButton(session);
    }
}

export function hideConflictDialog() {
    document.getElementById('conflict-overlay').classList.add('hidden');
    state.conflictData = null;
}

export async function saveDocument() {
    const session = state.activeSession;
    if (!session || !state.activeEditor) {
        alert('请先打开文档');
        return;
    }
    if (!session.dirty) return;
    const btn = document.getElementById('save-btn');
    btn.disabled = true;
    try {
        await session.versionReady;
        // 仅提交本人修改（按基线状态向量剥离他人未保存内容）
        const payload = ownSavePayload(session);
        const {ok, data} = await api.save(state.currentDocId, {
            baseVersion: session.baseVersion,
            ...payload
        });
        if (!ok) {
            alert(data.error || '保存失败');
            return;
        }
        if (data.status === 'saved' || data.status === 'merged') {
            session.baseVersion = data.version;
            if (data.state) resetBaseline(session, data.state);
            session.dirty = false;
            updateSaveStatus(session);
            if (data.status === 'merged') {
                const el = document.getElementById('save-status');
                el.textContent = '已自动合并他人提交并保存（v' + data.version + '）';
            }
        } else if (data.status === 'conflict') {
            showConflictDialog(data);
        }
    } catch (e) {
        alert('保存失败：' + e.message);
    } finally {
        updateSaveStatus(session);
    }
}

function showConflictDialog(data) {
    state.conflictData = data;
    const list = document.getElementById('conflict-list');
    list.innerHTML = '';
    data.conflicts.forEach(c => {
        const item = document.createElement('div');
        item.className = 'conflict-item';
        item.innerHTML =
            '<div class="conflict-item-title">冲突 ' + (c.id + 1) + '（原文：' + escapeHtml(c.base || '(空)') + '）</div>' +
            '<label class="conflict-option"><input type="radio" name="conflict-' + c.id + '" value="ours" checked/> 我的修改</label>' +
            '<pre class="conflict-text ours">' + escapeHtml(c.ours || '(空)') + '</pre>' +
            '<label class="conflict-option"><input type="radio" name="conflict-' + c.id + '" value="theirs"/> 已提交版本（其他用户）</label>' +
            '<pre class="conflict-text theirs">' + escapeHtml(c.theirs || '(空)') + '</pre>' +
            '<label class="conflict-option"><input type="radio" name="conflict-' + c.id + '" value="custom"/> 自定义合并结果</label>' +
            '<textarea class="conflict-custom-input" data-id="' + c.id + '">' + escapeHtml(c.ours || '') + '</textarea>';
        list.appendChild(item);
    });
    document.getElementById('conflict-overlay').classList.remove('hidden');
}

export function initSave() {
    document.getElementById('save-btn').addEventListener('click', saveDocument);
    document.getElementById('undo-changes-btn').addEventListener('click', undoUnsavedChanges);
    document.getElementById('conflict-cancel').addEventListener('click', hideConflictDialog);
    document.getElementById('conflict-save').addEventListener('click', async () => {
        if (!state.conflictData || !state.activeSession) return;
        const resolutions = state.conflictData.conflicts.map(c => {
            const choice = document.querySelector('input[name="conflict-' + c.id + '"]:checked').value;
            const text = choice === 'custom'
                ? document.querySelector('.conflict-custom-input[data-id="' + c.id + '"]').value
                : undefined;
            return {id: c.id, choice, text};
        });
        const btn = document.getElementById('conflict-save');
        btn.disabled = true;
        try {
            const {ok, data} = await api.resolve(state.currentDocId, resolutions);
            if (!ok) {
                alert(data.error || '解决冲突失败');
                return;
            }
            state.activeSession.baseVersion = data.version;
            if (data.state) resetBaseline(state.activeSession, data.state);
            state.activeSession.dirty = false;
            updateSaveStatus(state.activeSession);
            hideConflictDialog();
        } catch (e) {
            alert('解决冲突失败：' + e.message);
        } finally {
            btn.disabled = false;
        }
    });
}
