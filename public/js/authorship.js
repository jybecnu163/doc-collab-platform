import * as Y from 'yjs';
import {Plugin, PluginKey} from 'prosemirror-state';
import {Decoration, DecorationSet} from 'prosemirror-view';
import {Extension} from '@tiptap/core';
import {state, syncClientUsers} from './state.js';
import {hexToRgba} from './config.js';

// 修改点高亮扩展：按 Yjs 内容项的 clientID 映射登录用户，以用户颜色高亮其编辑
// ---------- 修改点高亮扩展 ----------
// 依据 Yjs 内容项的 clientID 找到对应登录用户，按用户颜色高亮其编辑过的文字
const authorshipKey = new PluginKey('authorshipMarks');

// 读取 XmlText 中每个 ContentString 项的文本与 clientID（作为作者归属依据）
function collectTextSegments(yElement) {
    const segs = [];
    for (const child of yElement.toArray()) {
        if (child instanceof Y.XmlText) {
            let item = child._start;
            while (item) {
                if (!item.deleted) {
                    const text = item.content.str;
                    if (typeof text === 'string' && text) segs.push({client: item.id.client, text});
                }
                item = item.right;
            }
        }
    }
    return segs;
}

function buildAuthorshipDecorations(doc, ydoc, provider) {
    syncClientUsers(provider);
    const decos = [];
    const yBlocks = ydoc.getXmlFragment('default').toArray();
    if (yBlocks.length !== doc.childCount) return DecorationSet.empty;
    let yIdx = 0;

    function walk(pmNode, pmPos, yElement) {
        if (!yElement) return;
        const yChildren = yElement.toArray();
        const hasText = yChildren.some(c => c instanceof Y.XmlText);
        if (hasText) {
            const segs = collectTextSegments(yElement);
            if (segs.map(s => s.text).join('') === pmNode.textContent) {
                let offset = 0;
                for (const seg of segs) {
                    const user = state.clientUsers.get(seg.client);
                    if (user) {
                        const from = pmPos + 1 + offset;
                        const to = from + seg.text.length;
                        decos.push(Decoration.inline(from, to, {
                            class: 'authorship-mark',
                            style: `background-color:${hexToRgba(user.color, 0.25)};border-bottom:2px solid ${user.color};`,
                            title: `${user.name} 的修改`
                        }));
                    }
                    offset += seg.text.length;
                }
            }
            return;
        }
        let ci = 0;
        pmNode.forEach((child, rel) => {
            if (child.isText) return;
            while (ci < yChildren.length && !(yChildren[ci] instanceof Y.XmlElement)) ci++;
            walk(child, pmPos + 1 + rel, yChildren[ci++]);
        });
    }

    doc.forEach((block, offset) => walk(block, offset, yBlocks[yIdx++]));
    return DecorationSet.create(doc, decos);
}

export const AuthorshipMarks = Extension.create({
    name: 'authorshipMarks',
    addOptions() {
        return {ydoc: null, provider: null};
    },
    addProseMirrorPlugins() {
        const {ydoc, provider} = this.options;
        return [new Plugin({
            key: authorshipKey,
            state: {
                init: (_, pmState) => buildAuthorshipDecorations(pmState.doc, ydoc, provider),
                apply(tr, old) {
                    if (tr.docChanged || tr.getMeta(authorshipKey)) {
                        return buildAuthorshipDecorations(tr.doc, ydoc, provider);
                    }
                    return old.map(tr.mapping, tr.doc);
                }
            },
            props: {
                decorations(pmState) {
                    return authorshipKey.getState(pmState);
                }
            },
            view(view) {
                let timer = null;
                const refresh = () => {
                    if (timer) return;
                    timer = setTimeout(() => {
                        timer = null;
                        if (!view.isDestroyed) {
                            view.dispatch(view.state.tr.setMeta(authorshipKey, {refresh: true}));
                        }
                    }, 0);
                };
                provider.awareness.on('change', refresh);
                ydoc.on('update', refresh);
                return {
                    destroy() {
                        provider.awareness.off('change', refresh);
                        ydoc.off('update', refresh);
                        if (timer) clearTimeout(timer);
                    }
                };
            }
        })];
    }
});
