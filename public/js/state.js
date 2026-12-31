// 全局共享状态与模块间 hooks 容器（hooks 由 main.js 注入以避免循环依赖）
// ---------- 全局状态 ----------
export const state = {
    user: null,
    documents: [],
    currentDocId: null,
    activeEditor: null,
    activeSession: null,
    sessions: new Map(), // docId -> { ydoc, provider, editor, baseVersion, dirty, versionReady }
    started: false,
    clientUsers: new Map(), // Yjs clientID -> {name, color}
    conflictData: null,
    aiSuggested: null,
    collapsedFolders: new Set(), // 默认展开全部文件夹
    hooks: {} // 由 main.js 注入，避免模块间循环依赖
};

export function syncClientUsers(provider) {
    provider.awareness.getStates().forEach((awState, clientId) => {
        if (awState && awState.user && awState.user.name) {
            state.clientUsers.set(clientId, awState.user);
        }
    });
}
