// 前端入口：装配各模块钩子、绑定初始化，并从 sessionStorage 恢复用户会话
import {state} from './state.js';
import {STORAGE_KEY, colorForName} from './config.js';
import {initUser, renderUserBar, updateOnlineUsers} from './user.js';
import {initDirectory, loadDocuments, renderDocList, renderTabs} from './directory.js';
import {openDocument} from './sessions.js';
import {initSave, updateSaveStatus} from './save.js';
import {initAI, updateAIScope, hideAcceptBar, clearAIEmpty, onDocumentSwitch} from './ai.js';
import {initFormat, attachFormat} from './format.js';
import {initLayout} from './layout.js';

// ---------- 启动 ----------
function startApp() {
    if (state.started) return;
    state.started = true;
    loadDocuments().then(() => {
        const firstDoc = state.documents.find(d => d.type !== 'folder');
        if (firstDoc) openDocument(firstDoc.id);
    });
}

state.hooks = {
    startApp,
    refreshDocList: renderDocList,
    refreshTabs: renderTabs,
    refreshSaveStatus: updateSaveStatus,
    refreshOnlineUsers: updateOnlineUsers,
    refreshAIScope: updateAIScope,
    hideAcceptBar,
    onDocumentSwitch,            // ← 新增
    clearAIEmpty,
    attachFormat,
    refreshDirectory: loadDocuments
};

initUser();
initDirectory();
initSave();
initAI();
initFormat();
initLayout();

try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.name) {
        state.user = {name: saved.name, color: colorForName(saved.name)};
        document.getElementById('login-overlay').classList.add('hidden');
        renderUserBar();
        startApp();
    }
} catch {
}
