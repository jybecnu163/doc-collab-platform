// Yjs 与块列表的转换及三方合并算法
// 块结构 { tag, level, text } 用于三方 diff3 合并；text 含嵌套列表/引用内的全部文本
// 写入 Yjs 时必须使用 ContentString（insert(0, 字符串)），否则会生成 ContentEmbed 破坏 y-prosemirror 位置映射
import * as Y from 'yjs';

// ---------- Yjs 文档 <-> 块列表 ----------

// 兼容读取 ContentString 与历史 ContentEmbed 中的文本，避免合并基线丢字
function contentText(content) {
    if (typeof content.str === 'string') return content.str;
    if (typeof content.embed === 'string') return content.embed;
    if (Array.isArray(content.embed)) {
        return content.embed.map(x => typeof x === 'string' ? x : '').join('');
    }
    return '';
}

function collectText(el) {
    let s = '';
    for (const c of el.toArray()) {
        if (typeof c === 'string') s += c;
        else if (c instanceof Y.XmlText) {
            let item = c._start;
            while (item) {
                if (!item.deleted) s += contentText(item.content);
                item = item.right;
            }
        } else if (c instanceof Y.XmlElement) {
            const sub = collectText(c);
            if (s.length && !s.endsWith('\n')) s += '\n';
            s += sub;
        }
    }
    return s;
}

// 需要随块一起保存/合并的排版属性（对齐、行距、边框）
export const BLOCK_ATTR_KEYS = ['textAlign', 'lineHeight', 'blockBorder', 'blockBorderColor', 'indent'];

function attrsOf(el) {
    const attrs = {};
    for (const k of BLOCK_ATTR_KEYS) {
        const v = el.getAttribute(k);
        if (v) attrs[k] = v;
    }
    return attrs;
}

export function ydocToBlocks(ydoc) {
    const frag = ydoc.getXmlFragment('default');
    return frag.toArray().map(el => ({
        tag: el.nodeName,
        level: Number(el.getAttribute('level')) || 0,
        text: collectText(el),
        attrs: attrsOf(el)
    }));
}

// 按块描述生成符合 y-prosemirror 规范的 Y.XmlElement（含列表/引用嵌套）
function populateBlock(frag, b, idx) {
    const el = new Y.XmlElement(b.tag || 'paragraph');
    frag.insert(idx, [el]);
    if (b.level > 0 && (b.tag === 'heading' || b.tag === 'blockquote')) {
        el.setAttribute('level', b.level);
    }
    for (const k of BLOCK_ATTR_KEYS) {
        if (b.attrs && b.attrs[k]) el.setAttribute(k, b.attrs[k]);
    }
    const lines = String(b.text || '').split('\n');

    if (b.tag === 'bulletList' || b.tag === 'orderedList') {
        lines.forEach((line, i) => {
            const li = new Y.XmlElement('listItem');
            el.insert(i, [li]);
            const ip = new Y.XmlElement('paragraph');
            li.insert(0, [ip]);
            if (line) {
                const t = new Y.XmlText();
                ip.insert(0, [t]);
                t.insert(0, line);
            }
        });
    } else if (b.tag === 'blockquote') {
        lines.forEach((line, i) => {
            const ip = new Y.XmlElement('paragraph');
            el.insert(i, [ip]);
            if (line) {
                const t = new Y.XmlText();
                ip.insert(0, [t]);
                t.insert(0, line);
            }
        });
    } else {
        const t = new Y.XmlText();
        el.insert(0, [t]);
        const text = lines.join('\n');
        if (text) t.insert(0, text);
    }
}

export function blocksToYdoc(blocks) {
    const ydoc = new Y.Doc();
    const frag = ydoc.getXmlFragment('default');
    blocks.forEach((b, idx) => populateBlock(frag, b, idx));
    return ydoc;
}

// 最小化块级同步：仅替换发生变化的块，未变化的 Yjs 元素与 ProseMirror 位置保持不变
export function applyBlocksToYdoc(ydoc, blocks, origin = null) {
    ydoc.transact(() => {
        const frag = ydoc.getXmlFragment('default');
        const curBlocks = ydocToBlocks(ydoc);
        const matches = anchors(curBlocks, blocks);
        const bounds = [[-1, -1], ...matches, [curBlocks.length, blocks.length]];
        for (let k = bounds.length - 2; k >= 0; k--) {
            const cDelStart = bounds[k][0] + 1;
            const cEnd = bounds[k + 1][0];
            const tStart = bounds[k][1] + 1;
            const tEnd = bounds[k + 1][1];
            const delCount = cEnd - cDelStart;
            const insert = blocks.slice(tStart, tEnd);
            if (delCount > 0) frag.delete(cDelStart, delCount);
            insert.forEach((b, j) => populateBlock(frag, b, cDelStart + j));
        }
    }, origin);
}

export function stateFromBlocks(blocks) {
    const ydoc = blocksToYdoc(blocks);
    const state = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    ydoc.destroy();
    return state;
}

export function blocksFromState(buffer) {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, new Uint8Array(buffer));
    const blocks = ydocToBlocks(ydoc);
    ydoc.destroy();
    return blocks;
}

// ---------- 三方合并（diff3，基于块列表） ----------

function blockKey(b) {
    return JSON.stringify([b.tag, b.level, b.text, b.attrs || {}]);
}

function sameBlocks(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (blockKey(a[i]) !== blockKey(b[i])) return false;
    }
    return true;
}

// 求 base 与 side 的公共锚点 [baseIndex, sideIndex]（LCS），作为 diff3 的稳定区间
function anchors(base, side) {
    const m = base.length, n = side.length;
    const dp = Array.from({length: m + 1}, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            dp[i][j] = blockKey(base[i]) === blockKey(side[j])
                ? dp[i + 1][j + 1] + 1
                : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }
    const result = [];
    let i = 0, j = 0;
    while (i < m && j < n) {
        if (blockKey(base[i]) === blockKey(side[j])) {
            result.push([i, j]);
            i++; j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
    }
    return result;
}

/**
 * 三方合并（块级 diff3）：base 为共同祖先，ours 为本地修改，theirs 为服务端已提交修改。
 * 双方一致的区间取稳定锚点；仅一方改动取该方；双方冲突则记录冲突块供前端解决。
 * 返回 { ops: [{ type: 'equal'|'conflict', ... }], conflicts }
 */
export function merge3(base, ours, theirs) {
    const ao = anchors(base, ours);
    const at = anchors(base, theirs);
    const oMap = new Map(ao);
    const tMap = new Map(at);
    const stable = [...oMap.keys()].filter(bi => tMap.has(bi)).sort((a, b) => a - b);

    const oPos = bi => (bi === -1 ? -1 : bi === base.length ? ours.length : oMap.get(bi));
    const tPos = bi => (bi === -1 ? -1 : bi === base.length ? theirs.length : tMap.get(bi));

    const ops = [];
    const conflicts = [];
    const bounds = [-1, ...stable, base.length];

    for (let k = 0; k < bounds.length - 1; k++) {
        const bStart = bounds[k] + 1;
        const bEnd = bounds[k + 1];
        const baseSeg = base.slice(bStart, bEnd);
        const oursSeg = ours.slice(oPos(bounds[k]) + 1, oPos(bounds[k + 1]));
        const theirsSeg = theirs.slice(tPos(bounds[k]) + 1, tPos(bounds[k + 1]));

        if (sameBlocks(oursSeg, theirsSeg)) {
            ops.push({type: 'equal', value: oursSeg});
        } else if (sameBlocks(oursSeg, baseSeg)) {
            ops.push({type: 'equal', value: theirsSeg});
        } else if (sameBlocks(theirsSeg, baseSeg)) {
            ops.push({type: 'equal', value: oursSeg});
        } else {
            const id = conflicts.length;
            ops.push({type: 'conflict', id, base: baseSeg, ours: oursSeg, theirs: theirsSeg});
            conflicts.push({id, base: baseSeg, ours: oursSeg, theirs: theirsSeg});
        }
        // 稳定锚点块本身（双方一致）也要输出
        const anchor = bounds[k + 1];
        if (anchor < base.length) {
            ops.push({type: 'equal', value: [base[anchor]]});
        }
    }
    return {ops, conflicts};
}

export function applyResolutions(ops, resolutions) {
    const byId = new Map((resolutions || []).map(r => [Number(r.id), r]));
    const out = [];
    for (const op of ops) {
        if (op.type === 'equal') {
            out.push(...op.value);
            continue;
        }
        const r = byId.get(op.id);
        const choice = r ? r.choice : 'ours';
        if (choice === 'theirs') out.push(...op.theirs);
        else if (choice === 'custom') {
            const text = String(r.text || '');
            if (text.trim()) {
                out.push({tag: op.ours[0]?.tag || op.theirs[0]?.tag || op.base[0]?.tag || 'paragraph',
                    level: op.ours[0]?.level || 0, text});
            }
        } else out.push(...op.ours);
    }
    return out;
}
