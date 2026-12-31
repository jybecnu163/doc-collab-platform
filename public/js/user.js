import {state, syncClientUsers} from './state.js';
import {STORAGE_KEY, PRESET_USERS, colorForName, escapeHtml} from './config.js';
import {destroyAllSessions} from './sessions.js';

// 登录、切换用户与在线协作者列表（基于 awareness 状态）
// ---------- 登录 / 在线用户 ----------
export function renderUserBar() {
    const avatar = document.getElementById('current-avatar');
    avatar.textContent = state.user.name.slice(0, 1);
    avatar.style.background = state.user.color;
    document.getElementById('current-user-name').textContent = state.user.name;
}

export function renderPresets() {
    const box = document.getElementById('preset-users');
    box.innerHTML = PRESET_USERS.map(name =>
        `<button type="button" class="preset-user" data-name="${name}">` +
        `<span class="dot" style="background:${colorForName(name)}"></span>${name}</button>`
    ).join('');
    box.querySelectorAll('.preset-user').forEach(btn => {
        btn.addEventListener('click', () => login(btn.dataset.name));
    });
}

export function login(name) {
    name = (name || '').trim();
    if (!name) {
        alert('请输入用户名');
        return;
    }
    state.user = {name, color: colorForName(name)};
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state.user));
    document.getElementById('login-overlay').classList.add('hidden');
    renderUserBar();
    // 切换身份后按新用户重新拉取可见目录
    if (state.started) state.hooks.refreshDirectory?.();
    else state.hooks.startApp?.();
}

export function updateOnlineUsers(provider) {
    const list = document.getElementById('online-list');
    if (!provider) {
        list.textContent = '在线用户：无';
        return;
    }
    const states = provider.awareness.getStates();
    const users = new Map();
    states.forEach((s, clientId) => {
        if (s.user && s.user.name) {
            users.set(s.user.name, s.user.color);
            state.clientUsers.set(clientId, s.user);
        }
    });
    syncClientUsers(provider);
    if (users.size === 0) {
        list.textContent = '在线用户：无';
        return;
    }
    list.innerHTML = '在线用户：' + Array.from(users.entries()).map(([name, color]) =>
        `<span class="online-tag" style="background:${escapeHtml(color)}">${escapeHtml(name)}</span>`
    ).join('');
}

export function initUser() {
    renderPresets();
    document.getElementById('login-submit').addEventListener('click', () => {
        login(document.getElementById('login-name').value);
    });
    document.getElementById('login-name').addEventListener('keydown', e => {
        if (e.key === 'Enter') login(e.target.value);
    });
    document.getElementById('switch-user-btn').addEventListener('click', () => {
        sessionStorage.removeItem(STORAGE_KEY);
        destroyAllSessions();
        state.user = null;
        state.currentDocId = null;
        state.activeEditor = null;
        state.activeSession = null;
        document.getElementById('current-user-name').textContent = '';
        document.getElementById('current-avatar').textContent = '';
        document.getElementById('online-list').textContent = '在线用户：无';
        document.getElementById('editor-mount').innerHTML = '';
        document.getElementById('login-name').value = '';
        document.getElementById('conflict-overlay').classList.add('hidden');
        document.getElementById('login-overlay').classList.remove('hidden');
        state.hooks.hideAcceptBar?.();
        state.hooks.refreshSaveStatus?.(null);
        state.hooks.refreshDirectory?.();
    });
}
