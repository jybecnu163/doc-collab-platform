// REST 客户端：统一封装目录、版本、保存/冲突与模型列表请求
// 所有请求附带 X-User（从 sessionStorage 读取当前登录用户），供后端做私有目录权限判定
// ---------- REST 客户端 ----------
function currentUser() {
    try {
        const saved = JSON.parse(sessionStorage.getItem('doc-collab-user') || 'null');
        return saved && saved.name ? saved.name : '';
    } catch {
        return '';
    }
}

function authHeaders(extra = {}) {
    const headers = {...extra};
    const user = currentUser();
    if (user) headers['X-User'] = encodeURIComponent(user);
    return headers;
}

async function request(url, options) {
    const res = await fetch(url, options);
    const data = await res.json();
    return {ok: res.ok, data};
}

async function getJson(url) {
    const res = await fetch(url, {headers: authHeaders()});
    return res.json();
}

function jsonOptions(method, body) {
    return {
        method,
        headers: authHeaders({'Content-Type': 'application/json'}),
        body: JSON.stringify(body)
    };
}

function options(method) {
    return {method, headers: authHeaders()};
}

export const api = {
    getDocuments() {
        return getJson('/api/documents');
    },
    createDocument(payload) {
        return request('/api/documents', jsonOptions('POST', typeof payload === 'string' ? {title: payload} : payload));
    },
    updateDocument(id, patch) {
        return request('/api/documents/' + encodeURIComponent(id), jsonOptions('PATCH', patch));
    },
    deleteDocument(id) {
        return request('/api/documents/' + encodeURIComponent(id), options('DELETE'));
    },
    revert(id) {
        return request('/api/documents/' + encodeURIComponent(id) + '/revert', options('POST'));
    },
    getVersion(docId) {
        return getJson('/api/documents/' + encodeURIComponent(docId) + '/version');
    },
    getDocumentState(docId) {
        return getJson('/api/documents/' + encodeURIComponent(docId) + '/state');
    },
    save(docId, payload) {
        return request('/api/documents/' + encodeURIComponent(docId) + '/save', jsonOptions('POST', payload));
    },
    resolve(docId, resolutions) {
        return request('/api/documents/' + encodeURIComponent(docId) + '/resolve', jsonOptions('POST', {resolutions}));
    },
    getAIModels() {
        return getJson('/api/ai/models');
    }
};
