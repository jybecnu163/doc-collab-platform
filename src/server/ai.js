// src/server/ai.js
// AI 辅助接口：通过本地 Ollama 真实模型流式生成，未选择模型时回退 Mock
// GET  /api/ai/models   列出已安装的可生成模型（过滤 embedding 模型）
// POST /api/ai/:action  以 SSE（start/meta/delta/error/done）流式返回结果
// POST /api/ai/chat     自由对话（带文档上下文与历史）
import {OLLAMA_BASE_URL} from './config.js';
import {logger} from './logger.js';

// 默认优先选择轻量且中文效果较好的模型
const PREFERRED_MODELS = [
    'qwen3-0.6b-uncensored:latest',
    'qwen2.5-coder:7b',
    'llama3.1:8b'
];

// 各动作对应的中文指令，要求只输出正文以便直接展示或插入文档
const PROMPTS = {
    summarize: text => `请用简洁的要点列表总结以下文档内容，保留关键结论与数据。只输出总结结果，不要额外解释：\n\n${text}`,
    outline: text => `请根据以下内容生成层级大纲（用数字与缩进表示层级）。只输出大纲，不要额外解释：\n\n${text}`,
    continue: text => `请紧接以下内容续写，保持语气与风格一致，不要重复已有内容，不要输出标题或说明，只输出续写正文：\n\n${text}`,
    rewrite: text => `请改写以下文本，使表达更简洁、逻辑更清晰，保持原意。只输出改写后的正文，不要额外解释：\n\n${text}`,
    polish: text => `请润色以下文本，修正语病与表达，保持原意。只输出润色后的正文，不要额外解释：\n\n${text}`,
    beautify: text => `请对以下内容进行美化排版，按「标题 / 小结 / 内容」的层次重新组织，保留原文核心信息。
严格使用如下 Markdown 格式输出，只输出排版后的正文，不要任何额外说明：
# 标题
## 小结
- 要点一
- 要点二
## 内容
正文段落……
### 小节标题
更多内容……

原文：
${text}`
};

const CHAT_SYSTEM_PROMPT = `你是文档协作助手，正在帮助用户处理一篇文档。
规则：
- 用户消息中会用 <document>...</document> 包裹文档内容，请基于其中的内容回答问题
- 如果用户的问题需要引用文档中的具体段落，请直接引用，不要泛泛而谈
- 不要编造文档中不存在的事实；文档中没有依据时明确说明
- 回答用中文，简洁准确；若用户要求修改文本，直接给出建议文本，不要额外解释`;

// ---------- Mock 回退（仅在未选择本地模型时使用） ----------
function generateAIResponse(action, text) {
    const src = (text || '').trim() || '(空)';
    switch (action) {
        case 'summarize':
            return '【总结】\n- 文档主题：' + src.slice(0, 60) + (src.length > 60 ? '…' : '') + '\n- 关键要点已提取\n- 建议补充数据来源与结论';
        case 'outline':
            return '【大纲】\n1. 引言\n2. 核心内容\n   2.1 要点一\n   2.2 要点二\n3. 结论与建议';
        case 'continue':
            return '\n\n基于上文继续展开：此处补充具体论证与示例，保持论述连贯。';
        case 'rewrite':
            return '【改写建议】\n' + src + '（表达更简洁、逻辑更清晰）';
        case 'polish':
            return '【润色建议】\n' + src.replace(/，/g, '，').replace(/。/g, '。');
        case 'beautify':
            return '# ' + (src.split(/[。\n]/)[0].slice(0, 30) || '文档标题') + '\n\n' +
                '## 小结\n- 核心主题：' + src.slice(0, 60) + (src.length > 60 ? '…' : '') +
                '\n- 建议补充关键结论与数据\n\n## 内容\n' + src;
        default:
            return '未知操作';
    }
}

// 查询 Ollama 已安装模型，过滤掉 embedding 等不可用于文本生成的模型
async function listModels() {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        let res;
        try {
            res = await fetch(OLLAMA_BASE_URL + '/api/tags', {signal: controller.signal});
        } finally {
            clearTimeout(timer);
        }
        if (!res.ok) throw new Error('Ollama HTTP ' + res.status);
        const data = await res.json();
        const models = (data.models || [])
            .filter(m => !Array.isArray(m.capabilities) ||
                m.capabilities.some(c => c === 'completion' || c === 'tools'))
            .map(m => m.name);
        const defaultModel = PREFERRED_MODELS.find(m => models.includes(m)) || models[0] || null;
        logger.info('查询本地模型列表', {available: models.length > 0, count: models.length, defaultModel});
        return {available: models.length > 0, models, defaultModel};
    } catch (e) {
        logger.warn('获取 Ollama 模型列表失败，将回退 Mock', {reason: e.message});
        return {available: false, models: [], defaultModel: null, reason: e.message};
    }
}

// 按动作构造提示词，并限制上下文长度避免超长推理
function buildPrompt(action, text) {
    const src = String(text || '').trim() || '(空)';
    const limited = action === 'continue' ? src.slice(-2500) : src.slice(0, 4000);
    return (PROMPTS[action] || (t => t))(limited);
}

export function registerAIRoutes(app) {
    app.get('/api/ai/models', async (req, res) => {
        res.json(await listModels());
    });

    // ---------- 自由对话（带文档上下文与历史） ----------
    app.post('/api/ai/chat', async (req, res) => {
        const {text, model, history, documentContext, contextType} = req.body || {};
        if (!text || !String(text).trim()) {
            res.status(400).json({error: 'empty text'});
            return;
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        const send = (event, data) => {
            res.write('event: ' + event + '\n' + 'data: ' + JSON.stringify(data) + '\n\n');
        };

        logger.info('AI 对话请求', {
            model: model || null,
            textLen: text.length,
            historyLen: (history || []).length,
            contextType: contextType || 'document',
            documentContextLen: (documentContext || '').length
        });
        send('start', {requestId: crypto.randomUUID(), model: model || null});

        if (model) {
            const messages = [
                {role: 'system', content: CHAT_SYSTEM_PROMPT}
            ];

            // 历史消息（前端已排除当前 user 消息）
            for (const h of history || []) {
                if (!h.content || !String(h.content).trim()) continue;
                if (h.role === 'user' || h.role === 'assistant') {
                    messages.push({role: h.role, content: String(h.content)});
                }
            }

            // 把文档内容嵌入当前 user 消息，而非 system（小模型更可靠）
            const ctx = (documentContext || '').trim();
            const userContent = ctx
                ? `以下是我正在编辑的文档内容，请基于它回答我的问题。

<document>
${ctx}
</document>

我的问题：${text}`
                : text;
            messages.push({role: 'user', content: userContent});

            logger.info('发往 Ollama 的消息结构', {
                roles: messages.map(m => m.role),
                lastUserLen: userContent.length,
                lastUserPreview: userContent.slice(0, 200)
            });

            const start = Date.now();
            let chars = 0;
            try {
                const upstream = await fetch(OLLAMA_BASE_URL + '/api/chat', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({model, messages, stream: true, think: false})
                });
                if (!upstream.ok) {
                    const detail = (await upstream.text()).slice(0, 200);
                    throw new Error('Ollama HTTP ' + upstream.status + ' ' + detail);
                }
                send('meta', {source: 'ollama', model});

                const reader = upstream.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                while (true) {
                    const {done, value} = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, {stream: true});
                    let idx;
                    while ((idx = buffer.indexOf('\n')) !== -1) {
                        const line = buffer.slice(0, idx).trim();
                        buffer = buffer.slice(idx + 1);
                        if (!line) continue;
                        const chunk = JSON.parse(line);
                        if (chunk.error) throw new Error(chunk.error);
                        const content = chunk.message && chunk.message.content;
                        if (content) {
                            chars += content.length;
                            send('delta', {text: content});
                        }
                    }
                }
                logger.info('Ollama 对话完成', {model, chars, ms: Date.now() - start});
                send('done', {finishReason: 'stop', source: 'ollama', model});
            } catch (e) {
                logger.warn('Ollama 对话失败', {error: e.message, ms: Date.now() - start});
                send('error', {message: '本地模型调用失败：' + e.message});
                send('done', {finishReason: 'error', source: 'ollama', model});
            }
            res.end();
            return;
        }

        // 未选择本地模型 → Mock 回退
        logger.info('AI 对话 Mock 回退', {textLen: text.length});
        send('meta', {source: 'mock'});
        const mockReply = '（Mock 模式）你发送的是：' + text + '\n如需真实回答，请在右栏选择本地 Ollama 模型。';
        for (const ch of Array.from(mockReply)) {
            await new Promise(r => setTimeout(r, 10));
            send('delta', {text: ch});
        }
        send('done', {finishReason: 'stop', source: 'mock'});
        res.end();
    });

    // ---------- 快捷动作（总结/大纲/续写/改写/润色/美化） ----------
    app.post('/api/ai/:action', async (req, res) => {
        const {action} = req.params;
        const {text, model} = req.body || {};

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        const send = (event, data) => {
            res.write('event: ' + event + '\n' + 'data: ' + JSON.stringify(data) + '\n\n');
        };

        logger.info('AI 请求开始', {action, model: model || null, textLen: String(text || '').length});
        send('start', {requestId: crypto.randomUUID(), model: model || null});

        if (model) {
            const start = Date.now();
            let chars = 0;
            try {
                // think:false 关闭 qwen3 等模型的 <think> 思考块，直接输出正文
                const upstream = await fetch(OLLAMA_BASE_URL + '/api/generate', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({
                        model,
                        prompt: buildPrompt(action, text),
                        stream: true,
                        think: false
                    })
                });
                if (!upstream.ok) {
                    const detail = (await upstream.text()).slice(0, 200);
                    throw new Error('Ollama HTTP ' + upstream.status + ' ' + detail);
                }
                send('meta', {source: 'ollama', model});

                const reader = upstream.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                while (true) {
                    const {done, value} = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, {stream: true});
                    let idx;
                    while ((idx = buffer.indexOf('\n')) !== -1) {
                        const line = buffer.slice(0, idx).trim();
                        buffer = buffer.slice(idx + 1);
                        if (!line) continue;
                        const chunk = JSON.parse(line);
                        if (chunk.error) throw new Error(chunk.error);
                        if (chunk.response) {
                            chars += chunk.response.length;
                            send('delta', {text: chunk.response});
                        }
                    }
                }
                logger.info('Ollama 生成完成', {action, model, chars, ms: Date.now() - start});
                send('done', {finishReason: 'stop', source: 'ollama', model});
            } catch (e) {
                logger.warn('Ollama 调用失败', {action, model, error: e.message, ms: Date.now() - start});
                send('error', {message: '本地模型调用失败：' + e.message});
                send('done', {finishReason: 'error', source: 'ollama', model});
            }
            return res.end();
        }

        // 未选择本地模型 → Mock 回退
        logger.info('使用 Mock 回退生成', {action});
        send('meta', {source: 'mock'});
        for (const ch of Array.from(generateAIResponse(action, text))) {
            await new Promise(r => setTimeout(r, 10));
            send('delta', {text: ch});
        }
        send('done', {finishReason: 'stop', source: 'mock'});
        res.end();
    });
}