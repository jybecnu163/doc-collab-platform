// public/js/ai.js
// 右栏 AI 辅助：本地 Ollama 模型选择、SSE 消费、续写合入与改写确认
import {state} from './state.js';
import {api} from './api.js';

const MODEL_KEY = 'doc-collab-ai-model';

// ========== 会话历史管理 ==========
const SESSION_KEY_PREFIX = 'doc-collab-ai-session-';
const sessions = new Map(); // docId -> Message[]
// ========== @ai 快捷引用上下文 ==========
// null 或 { type: 'document' | 'selection', text: string, label: string }
let chatContext = null;

function loadSession(docId) {
    if (!docId) return [];
    if (sessions.has(docId)) return sessions.get(docId);
    let arr = [];
    try {
        const raw = sessionStorage.getItem(SESSION_KEY_PREFIX + docId);
        if (raw) arr = JSON.parse(raw);
    } catch {}
    sessions.set(docId, arr);
    return arr;
}

function saveSession(docId) {
    if (!docId) return;
    const arr = sessions.get(docId) || [];
    const safe = arr.map(m => ({
        role: m.role, content: m.content, action: m.action, time: m.time
    }));
    try {
        sessionStorage.setItem(SESSION_KEY_PREFIX + docId, JSON.stringify(safe));
    } catch {}
}

function addMessage(docId, msg) {
    const arr = loadSession(docId);
    arr.push(msg);
    saveSession(docId);
    return msg;
}

// ========== 会话渲染 ==========
function buildMessageEl(msg) {
    const wrap = document.createElement('div');
    wrap.className = 'ai-msg ai-msg-' + msg.role;
    if (msg.streaming) wrap.classList.add('streaming');

    if (msg.action) {
        const tag = document.createElement('span');
        tag.className = 'ai-msg-tag';
        tag.textContent = msg.action;
        wrap.appendChild(tag);
    }
    const body = document.createElement('div');
    body.className = 'ai-msg-body';
    body.textContent = msg.content || (msg.streaming ? '' : '(空)');
    wrap.appendChild(body);

    msg._el = body;
    msg._wrap = wrap;
    return wrap;
}

function renderSession() {
    const container = document.getElementById('ai-output');
    const docId = state.currentDocId;
    if (!docId) {
        container.classList.add('empty');
        container.textContent = '请先打开一个文档。';
        return;
    }
    const msgs = loadSession(docId);
    if (msgs.length === 0) {
        container.classList.add('empty');
        container.textContent = '暂无会话，点击上方按钮或输入问题开始。';
        return;
    }
    container.classList.remove('empty');
    container.innerHTML = '';
    for (const msg of msgs) container.appendChild(buildMessageEl(msg));
    container.scrollTop = container.scrollHeight;
}

function appendDelta(msg, text) {
    msg.content = (msg.content || '') + text;
    if (msg._el) {
        msg._el.textContent = msg.content;
        const c = document.getElementById('ai-output');
        c.scrollTop = c.scrollHeight;
    }
}

function markStreaming(msg, streaming) {
    msg.streaming = streaming;
    if (msg._wrap) msg._wrap.classList.toggle('streaming', streaming);
}

// 供 app.js 在切换文档时调用
export function onDocumentSwitch() {
    hideAcceptBar();
    updateAIScope();
    renderSession();
    clearChatContext();       // 切换文档时清空引用，避免引错文档
}

function setSource(text, ok) {
    const el = document.getElementById('ai-source');
    el.textContent = text;
    el.className = 'ai-source ' + (ok ? 'ok' : 'warn');
}

function getSelectedModel() {
    const select = document.getElementById('ai-model-select');
    return select && !select.disabled ? select.value : null;
}

async function loadModels() {
    const select = document.getElementById('ai-model-select');
    let info;
    try {
        info = await api.getAIModels();
    } catch {
        info = {available: false, models: []};
    }
    select.innerHTML = '';
    if (info.models && info.models.length > 0) {
        for (const name of info.models) {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            select.appendChild(opt);
        }
        const saved = sessionStorage.getItem(MODEL_KEY);
        const target = info.models.includes(saved) ? saved : info.defaultModel;
        if (target) select.value = target;
        select.disabled = false;
        select.addEventListener('change', () => sessionStorage.setItem(MODEL_KEY, select.value));
        setSource('Ollama 本地', true);
    } else {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Mock 模式（未检测到本地模型）';
        select.appendChild(opt);
        select.disabled = true;
        setSource('离线回退', false);
    }
}

// ---------- AI 范围 ----------
export function updateAIScope() {
    const editor = state.activeEditor;
    if (!editor) return;
    const {from, to} = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, '\n');
    const scope = document.getElementById('ai-scope');
    if (from !== to && selected.trim().length > 0) {
        scope.textContent = '范围：选区（' + selected.length + ' 字符）';
    } else {
        scope.textContent = '范围：整篇文档';
    }
}

export function clearAIEmpty() {
    document.getElementById('ai-scope').textContent = '请先打开一个文档';
    const output = document.getElementById('ai-output');
    output.textContent = '';
    output.classList.add('empty');
}

// 将「标题 / 小结 / 内容」等 Markdown 输出解析为 Tiptap 文档节点
function parseStructuredMarkdown(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const nodes = [];
    let list = null;
    let quote = [];

    const inline = str => {
        const parts = [];
        const re = /\*\*(.+?)\*\*/g;
        let last = 0, m;
        while ((m = re.exec(str))) {
            if (m.index > last) parts.push({type: 'text', text: str.slice(last, m.index)});
            parts.push({type: 'text', text: m[1], marks: [{type: 'bold'}]});
            last = re.lastIndex;
        }
        if (last < str.length) parts.push({type: 'text', text: str.slice(last)});
        return parts.length ? parts : [{type: 'text', text: str}];
    };
    const flushList = () => {
        if (!list) return;
        nodes.push({
            type: list.type,
            content: list.items.map(item => ({
                type: 'listItem',
                content: [{type: 'paragraph', content: item ? inline(item) : []}]
            }))
        });
        list = null;
    };
    const flushQuote = () => {
        if (!quote.length) return;
        nodes.push({
            type: 'blockquote',
            content: quote.map(t => ({type: 'paragraph', content: t ? inline(t) : []}))
        });
        quote = [];
    };

    for (const raw of lines) {
        const line = raw.trim();
        const h = /^(#{1,3})\s+(.+)$/.exec(line);
        const ul = /^[-*]\s+(.+)$/.exec(line);
        const ol = /^\d+\.\s+(.+)$/.exec(line);
        const bq = /^>\s?(.*)$/.exec(line);
        if (h) {
            flushList(); flushQuote();
            nodes.push({type: 'heading', attrs: {level: h[1].length}, content: inline(h[2])});
        } else if (ul || ol) {
            flushQuote();
            const type = ul ? 'bulletList' : 'orderedList';
            if (list && list.type !== type) flushList();
            if (!list) list = {type, items: []};
            list.items.push((ul || ol)[1]);
        } else if (bq) {
            flushList(); quote.push(bq[1]);
        } else if (line) {
            flushList(); flushQuote();
            nodes.push({type: 'paragraph', content: inline(line)});
        }
    }
    flushList(); flushQuote();
    return nodes.length ? nodes : [{type: 'paragraph', content: [{type: 'text', text: String(text || '')}]}];
}

// ---------- AI 调用 ----------
// async function runAI(action) {
//     const editor = state.activeEditor;
//     if (!editor) {
//         alert('请先打开文档');
//         return;
//     }
//
//     const {from, to} = editor.state.selection;
//     const selectedText = editor.state.doc.textBetween(from, to, '\n');
//     const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n');
//     const useSelection = from !== to && selectedText.trim().length > 0;
//     const text = useSelection ? selectedText : fullText;
//     const model = getSelectedModel();
//
//     const output = document.getElementById('ai-output');
//     output.classList.remove('empty');
//     output.textContent = '正在思考…';
//     hideAcceptBar();
//
//     let accumulated = '';
//     let failed = false;
//
//     try {
//         const res = await fetch('/api/ai/' + action, {
//             method: 'POST',
//             headers: {'Content-Type': 'application/json'},
//             body: JSON.stringify({text, docId: state.currentDocId, model})
//         });
//
//         if (!res.ok) throw new Error('HTTP ' + res.status);
//
//         const reader = res.body.getReader();
//         const decoder = new TextDecoder();
//         let buffer = '';
//         let first = true;
//
//         while (true) {
//             const {done, value} = await reader.read();
//             if (done) break;
//             buffer += decoder.decode(value, {stream: true});
//
//             let idx;
//             while ((idx = buffer.indexOf('\n\n')) !== -1) {
//                 const chunk = buffer.slice(0, idx);
//                 buffer = buffer.slice(idx + 2);
//
//                 const lines = chunk.split('\n');
//                 let event = 'message';
//                 let data = '';
//                 for (const line of lines) {
//                     if (line.startsWith('event: ')) event = line.slice(7);
//                     else if (line.startsWith('data: ')) data += line.slice(6);
//                 }
//                 if (!data) continue;
//                 const parsed = JSON.parse(data);
//
//                 if (event === 'meta') {
//                     if (parsed.source === 'ollama') setSource('Ollama · ' + parsed.model, true);
//                     else setSource('Mock 回退', false);
//                 } else if (event === 'delta') {
//                     accumulated += parsed.text;
//                     if (first) {
//                         output.textContent = '';
//                         first = false;
//                     }
//                     output.textContent += parsed.text;
//                 } else if (event === 'error') {
//                     failed = true;
//                     output.textContent = parsed.message || '生成失败';
//                     setSource('调用失败', false);
//                 } else if (event === 'done' && !failed) {
//                     if (action === 'continue' && accumulated.trim()) {
//                         editor.chain().focus().insertContent(accumulated).run();
//                     } else if ((action === 'rewrite' || action === 'polish') && useSelection) {
//                         state.aiSuggested = {from, to, original: selectedText, suggestion: accumulated};
//                         showAcceptBar('接受并替换选区');
//                     } else if (action === 'beautify' && accumulated.trim()) {
//                         state.aiSuggested = {mode: 'replaceAll', suggestion: accumulated};
//                         showAcceptBar('应用排版到全文');
//                     }
//                 }
//             }
//         }
//     } catch (e) {
//         output.textContent = '请求失败：' + e.message;
//     }
// }

const ACTION_LABELS = {
    summarize: '总结',
    outline: '大纲',
    continue: '续写',
    rewrite: '改写',
    polish: '润色',
    beautify: '美化排版'
};

async function runAI(action) {
    const editor = state.activeEditor;
    if (!editor) { alert('请先打开文档'); return; }
    const docId = state.currentDocId;
    const label = ACTION_LABELS[action] || action;

    const {from, to} = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, '\n');
    const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n');
    const useSelection = from !== to && selectedText.trim().length > 0;
    const text = useSelection ? selectedText : fullText;
    const model = getSelectedModel();

    // 记录 user 消息（标明触发的快捷动作）
    addMessage(docId, {
        role: 'user',
        action: label,
        content: useSelection
            ? `针对选区（${selectedText.length} 字）`
            : `针对全文（${fullText.length} 字）`,
        time: Date.now()
    });

    // 占位 assistant 消息
    const assistantMsg = { role: 'assistant', content: '', streaming: true, time: Date.now() };
    addMessage(docId, assistantMsg);
    renderSession();
    hideAcceptBar();

    let accumulated = '';
    let failed = false;

    try {
        const res = await fetch('/api/ai/' + action, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({text, docId, model})
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});
            let idx;
            while ((idx = buffer.indexOf('\n\n')) !== -1) {
                const chunk = buffer.slice(0, idx);
                buffer = buffer.slice(idx + 2);
                const lines = chunk.split('\n');
                let event = 'message', data = '';
                for (const line of lines) {
                    if (line.startsWith('event: ')) event = line.slice(7);
                    else if (line.startsWith('data: ')) data += line.slice(6);
                }
                if (!data) continue;
                const parsed = JSON.parse(data);

                if (event === 'meta') {
                    if (parsed.source === 'ollama') setSource('Ollama · ' + parsed.model, true);
                    else setSource('Mock 回退', false);
                } else if (event === 'delta') {
                    accumulated += parsed.text;
                    appendDelta(assistantMsg, parsed.text);
                } else if (event === 'error') {
                    failed = true;
                    assistantMsg.content = parsed.message || '生成失败';
                    if (assistantMsg._el) assistantMsg._el.textContent = assistantMsg.content;
                    setSource('调用失败', false);
                } else if (event === 'done' && !failed) {
                    if (action === 'continue' && accumulated.trim()) {
                        editor.chain().focus().insertContent(accumulated).run();
                    } else if ((action === 'rewrite' || action === 'polish') && useSelection) {
                        state.aiSuggested = {from, to, original: selectedText, suggestion: accumulated};
                        showAcceptBar('接受并替换选区');
                    } else if (action === 'beautify' && accumulated.trim()) {
                        state.aiSuggested = {mode: 'replaceAll', suggestion: accumulated};
                        showAcceptBar('应用排版到全文');
                    }
                }
            }
        }
    } catch (e) {
        assistantMsg.content = '请求失败：' + e.message;
        if (assistantMsg._el) assistantMsg._el.textContent = assistantMsg.content;
    } finally {
        markStreaming(assistantMsg, false);
        saveSession(docId);
    }
}

// ========== @ai 快捷引用实现 ==========
function renderContextChip() {
    const el = document.getElementById('ai-chat-context');
    if (!el) return;
    el.innerHTML = '';
    if (!chatContext) {
        el.classList.add('hidden');
        return;
    }
    el.classList.remove('hidden');

    const icon = document.createElement('span');
    icon.textContent = chatContext.type === 'document' ? '📄' : '✂️';
    const label = document.createElement('span');
    label.textContent = chatContext.label;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-remove';
    remove.title = '移除引用';
    remove.textContent = '×';
    remove.addEventListener('click', () => {
        chatContext = null;
        renderContextChip();
    });
    el.appendChild(icon);
    el.appendChild(label);
    el.appendChild(remove);
}

function clearChatContext() {
    chatContext = null;
    renderContextChip();
    hideMentionMenu();
}

function showMentionMenu() {
    const menu = document.getElementById('ai-mention-menu');
    if (!menu) return;

    // 检测当前是否有选区
    const editor = state.activeEditor;
    let hasSelection = false;
    let selectionText = '';
    if (editor) {
        const { from, to } = editor.state.selection;
        if (from !== to) {
            selectionText = editor.state.doc.textBetween(from, to, '\n');
            hasSelection = selectionText.trim().length > 0;
        }
    }

    menu.innerHTML = '';

    // 选项 1：引用当前文档
    const docItem = document.createElement('div');
    docItem.className = 'ai-mention-item';
    docItem.innerHTML = '<span class="ai-mention-icon">📄</span><span>@ai 引用当前文档</span>';
    docItem.addEventListener('click', () => {
        if (!editor) return;
        const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n');
        chatContext = {
            type: 'document',
            text: fullText,
            label: '当前文档（' + fullText.length + ' 字）'
        };
        renderContextChip();
        hideMentionMenu();
        removeMentionText();
    });
    menu.appendChild(docItem);

    // 选项 2：引用选中内容
    const selItem = document.createElement('div');
    selItem.className = 'ai-mention-item' + (hasSelection ? '' : ' disabled');
    selItem.innerHTML = '<span class="ai-mention-icon">✂️</span><span>@ai 引用选中内容</span>';
    if (hasSelection) {
        selItem.addEventListener('click', () => {
            chatContext = {
                type: 'selection',
                text: selectionText,
                label: '选中内容（' + selectionText.length + ' 字）'
            };
            renderContextChip();
            hideMentionMenu();
            removeMentionText();
        });
    }
    menu.appendChild(selItem);

    menu.classList.remove('hidden');
}

function hideMentionMenu() {
    const menu = document.getElementById('ai-mention-menu');
    if (menu) menu.classList.add('hidden');
}

function removeMentionText() {
    const input = document.getElementById('ai-chat-input');
    if (!input) return;
    input.value = input.value.replace(/@ai\s*/g, '').trim();
    input.focus();
}

function setupMention() {
    const input = document.getElementById('ai-chat-input');
    if (!input) return;

    input.addEventListener('input', () => {
        const v = input.value;
        // 只有当末尾出现 @ / @a / @ai 时才弹菜单
        if (/(?:^|\s)@(?:a(?:i)?)?$/.test(v)) {
            showMentionMenu();
        } else {
            hideMentionMenu();
        }
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            hideMentionMenu();
        }
    });

    // textarea 失焦时延迟隐藏，让菜单项的 click 先触发
    input.addEventListener('blur', () => {
        setTimeout(hideMentionMenu, 150);
    });

    renderContextChip();
}

async function sendChat() {
    const editor = state.activeEditor;
    if (!editor) { alert('请先打开文档'); return; }

    const input = document.getElementById('ai-chat-input');
    const rawText = input.value.trim();
    // 清理 @ai 前缀（用户可能在输入后未点选菜单直接发送）
    const text = rawText.replace(/@ai\s*/g, '').trim();
    if (!text) return;

    const docId = state.currentDocId;
    const model = getSelectedModel();

    // 组装上下文
    const fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n');
    let documentContext;
    let contextType;
    let contextLabel = null;
    if (chatContext) {
        documentContext = chatContext.text.slice(0, 6000);
        contextType = chatContext.type;
        contextLabel = chatContext.label;
    } else {
        documentContext = fullText.slice(0, 6000);
        contextType = 'document';
    }

    // 写入 user 气泡（用了 @ai 引用时带上标签）
    addMessage(docId, {
        role: 'user',
        content: text,
        action: contextLabel ? ('@ai ' + contextLabel) : undefined,
        time: Date.now()
    });
    input.value = '';
    hideMentionMenu();

    const assistantMsg = { role: 'assistant', content: '', streaming: true, time: Date.now() };
    addMessage(docId, assistantMsg);
    renderSession();
    hideAcceptBar();

    const history = loadSession(docId)
        .slice(0, -2)   // 排除刚加入的 user(当前问题) 与 assistant(占位)
        .slice(-10)
        .map(m => ({ role: m.role, content: m.content }));

    try {
        const res = await fetch('/api/ai/chat', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                text, docId, model,
                history,
                documentContext,
                contextType
            })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buffer.indexOf('\n\n')) !== -1) {
                const chunk = buffer.slice(0, idx);
                buffer = buffer.slice(idx + 2);
                const lines = chunk.split('\n');
                let event = 'message', data = '';
                for (const line of lines) {
                    if (line.startsWith('event: ')) event = line.slice(7);
                    else if (line.startsWith('data: ')) data += line.slice(6);
                }
                if (!data) continue;
                const parsed = JSON.parse(data);

                if (event === 'meta') {
                    if (parsed.source === 'ollama') setSource('Ollama · ' + parsed.model, true);
                    else setSource('Mock 回退', false);
                } else if (event === 'delta') {
                    appendDelta(assistantMsg, parsed.text);
                } else if (event === 'error') {
                    assistantMsg.content = parsed.message || '生成失败';
                    if (assistantMsg._el) assistantMsg._el.textContent = assistantMsg.content;
                    setSource('调用失败', false);
                }
            }
        }
    } catch (e) {
        assistantMsg.content = '请求失败：' + e.message;
        if (assistantMsg._el) assistantMsg._el.textContent = assistantMsg.content;
    } finally {
        markStreaming(assistantMsg, false);
        saveSession(docId);
    }
}


function showAcceptBar(label = '接受并替换选区') {
    document.getElementById('ai-accept-btn').textContent = label;
    document.getElementById('ai-accept-bar').style.display = 'flex';
}

export function hideAcceptBar() {
    document.getElementById('ai-accept-bar').style.display = 'none';
    document.getElementById('ai-accept-btn').textContent = '接受并替换选区';
    state.aiSuggested = null;
}

export function initAI() {
    loadModels();
    renderSession();

    document.querySelectorAll('.ai-action-btn[data-action]').forEach(btn => {
        btn.addEventListener('click', () => runAI(btn.dataset.action));
    });

    const mount = document.getElementById('editor-mount');
    mount.addEventListener('mouseup', () => setTimeout(updateAIScope, 100));
    mount.addEventListener('keyup', () => setTimeout(updateAIScope, 100));

    document.getElementById('ai-accept-btn').addEventListener('click', () => {
        if (!state.aiSuggested || !state.activeEditor) return;
        const editor = state.activeEditor;
        if (state.aiSuggested.mode === 'replaceAll') {
            const nodes = parseStructuredMarkdown(state.aiSuggested.suggestion);
            editor.chain().focus().setContent({type: 'doc', content: nodes}).run();
            hideAcceptBar();
            return;
        }
        const current = editor.state.doc.textBetween(state.aiSuggested.from, state.aiSuggested.to, '\n');
        if (current !== state.aiSuggested.original) {
            alert('选区内容已被修改，请重新生成。');
            hideAcceptBar();
            return;
        }
        const {from, to, suggestion} = state.aiSuggested;
        editor.chain().focus().deleteRange({from, to}).insertContentAt(from, suggestion).run();
        hideAcceptBar();
    });
    document.getElementById('ai-reject-btn').addEventListener('click', hideAcceptBar);

    // ===== 新增：对话输入绑定 =====
    const input = document.getElementById('ai-chat-input');
    document.getElementById('ai-chat-send').addEventListener('click', sendChat);
    input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            sendChat();
        }
    });
    document.getElementById('ai-chat-clear').addEventListener('click', () => {
        const docId = state.currentDocId;
        if (!docId) return;
        if (!confirm('清空当前文档的会话历史？')) return;
        sessions.set(docId, []);
        sessionStorage.removeItem(SESSION_KEY_PREFIX + docId);
        renderSession();
    });

    // 新增：@ai 快捷引用
    setupMention();
}