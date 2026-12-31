// 编辑器富文本扩展与工具栏状态同步：
// 文字样式（字体/字号/颜色/高亮/下划线）与块样式（段落类型/行距/对齐/编号/边框）
import {Extension} from '@tiptap/core';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import Highlight from '@tiptap/extension-highlight';
import Underline from '@tiptap/extension-underline';
import {state} from './state.js';
import {hexToRgba} from './config.js';

// 在 textStyle mark 上扩展字号属性，与 color/fontFamily 共用同一 mark
const ExtendedTextStyle = TextStyle.extend({
    addAttributes() {
        return {
            ...this.parent?.(),
            fontSize: {
                default: null,
                parseHTML: element => element.style.fontSize || null,
                renderHTML: attrs => attrs.fontSize ? {style: `font-size: ${attrs.fontSize};`} : {}
            }
        };
    },
    addCommands() {
        return {
            ...this.parent?.(),
            setFontSize: size => ({commands}) => commands.setMark(this.name, {fontSize: size}),
            unsetFontSize: () => ({commands}) => commands.setMark(this.name, {fontSize: null})
        };
    }
});

// 段落/标题节点通用属性：对齐、行距与边框（穿过 Yjs XmlElement 属性同步并随保存持久化）
const BlockStyle = Extension.create({
    name: 'blockStyle',
    addGlobalAttributes() {
        return [{
            types: ['paragraph', 'heading'],
            attributes: {
                textAlign: {
                    default: null,
                    parseHTML: el => el.style.textAlign || null,
                    renderHTML: attrs => attrs.textAlign ? {style: `text-align: ${attrs.textAlign};`} : {}
                },
                lineHeight: {
                    default: null,
                    parseHTML: el => el.style.lineHeight || null,
                    renderHTML: attrs => attrs.lineHeight ? {style: `line-height: ${attrs.lineHeight};`} : {}
                },
                blockBorder: {
                    default: null,
                    parseHTML: el => el.getAttribute('data-block-border') || null,
                    renderHTML: attrs => {
                        if (!attrs.blockBorder) return {};
                        const color = attrs.blockBorderColor || '#409eff';
                        const line = attrs.blockBorder === 'dashed' ? 'dashed' : 'solid';
                        const css = attrs.blockBorder === 'left'
                            ? `border-left: 4px solid ${color}; background: ${hexToRgba(color, 0.08)};`
                            : `border: 2px ${line} ${color};`;
                        return {
                            'data-block-border': attrs.blockBorder,
                            style: css + ' padding: 8px 12px; border-radius: 6px; margin: 10px 0;'
                        };
                    }
                },
                blockBorderColor: {
                    default: null,
                    parseHTML: el => el.getAttribute('data-border-color') || null,
                    renderHTML: attrs => attrs.blockBorderColor
                        ? {'data-border-color': attrs.blockBorderColor}
                        : {}
                },
                indent: {
                    default: 0,
                    parseHTML: el => Number(el.getAttribute('data-indent')) || 0,
                    renderHTML: attrs => attrs.indent
                        ? {'data-indent': String(attrs.indent), style: `margin-left: ${attrs.indent * 2}em;`}
                        : {}
                }
            }
        }];
    }
});

export const formatExtensions = [
    ExtendedTextStyle,
    Color,
    FontFamily.configure({types: ['textStyle']}),
    Highlight.configure({multicolor: true}),
    Underline,
    BlockStyle
];

// 对选区内所有段落/标题设置块属性
function setBlockAttrs(editor, attrs) {
    const {state: pmState} = editor;
    const {from, to} = pmState.selection;
    const tr = pmState.tr;
    let touched = false;
    pmState.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name === 'paragraph' || node.type.name === 'heading') {
            tr.setNodeMarkup(pos, undefined, {...node.attrs, ...attrs});
            touched = true;
        }
    });
    if (touched) editor.view.dispatch(tr);
}

function normalizeColor(c) {
    if (!c) return null;
    if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
    if (!m) return null;
    return '#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('');
}

function normalizeFamily(f) {
    return String(f || '').replace(/["']/g, '').replace(/\s+/g, ' ').trim();
}

export function syncFormatState() {
    const editor = state.activeEditor;
    if (!editor) return;

    for (const cmd of ['bold', 'italic', 'underline', 'strike']) {
        const btn = document.querySelector(`#format-toolbar .fmt-btn[data-cmd="${cmd}"]`);
        if (btn) btn.classList.toggle('active', editor.isActive(cmd));
    }

    const attrs = editor.getAttributes('textStyle');
    const fontEl = document.getElementById('fmt-font');
    const fam = normalizeFamily(attrs.fontFamily);
    const fontOpt = [...fontEl.options].find(o => normalizeFamily(o.value) === fam);
    fontEl.value = fontOpt ? fontOpt.value : '';

    document.getElementById('fmt-size').value = attrs.fontSize || '';

    const color = normalizeColor(attrs.color);
    if (color) document.getElementById('fmt-color').value = color;

    const hl = normalizeColor(editor.getAttributes('highlight').color);
    if (hl) document.getElementById('fmt-highlight').value = hl;

    // 段落类型、列表与对齐/行距/边框状态（引用块内的段落也取其属性）
    let blockType = 'paragraph';
    let blockAttrs;
    if (editor.isActive('heading')) {
        const level = editor.getAttributes('heading').level || 1;
        blockType = 'h' + level;
        blockAttrs = editor.getAttributes('heading');
    } else {
        if (editor.isActive('blockquote')) blockType = 'blockquote';
        blockAttrs = editor.getAttributes('paragraph');
    }
    document.getElementById('fmt-block').value = blockType;
    document.getElementById('fmt-line-height').value = blockAttrs.lineHeight || '';
    document.getElementById('fmt-border').value = blockAttrs.blockBorder || '';
    const borderColor = normalizeColor(blockAttrs.blockBorderColor);
    if (borderColor) document.getElementById('fmt-border-color').value = borderColor;

    const align = blockAttrs.textAlign || 'left';
    document.querySelectorAll('#format-toolbar .fmt-btn[data-align]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.align === align);
    });
    for (const cmd of ['bulletList', 'orderedList']) {
        const btn = document.querySelector(`#format-toolbar .fmt-btn[data-cmd="${cmd}"]`);
        if (btn) btn.classList.toggle('active', editor.isActive(cmd));
    }
}

export function attachFormat(editor) {
    editor.on('selectionUpdate', syncFormatState);
    editor.on('transaction', syncFormatState);
    syncFormatState();
}

export function initFormat() {
    document.querySelectorAll('#format-toolbar .fmt-btn[data-cmd]').forEach(btn => {
        btn.addEventListener('click', () => {
            const editor = state.activeEditor;
            if (!editor) return;
            const cmd = btn.dataset.cmd;
            const chain = editor.chain().focus();
            if (cmd === 'unsetColor') chain.unsetColor().run();
            else if (cmd === 'unsetHighlight') chain.unsetHighlight().run();
            else if (['bold', 'italic', 'underline', 'strike'].includes(cmd)) chain.toggleMark(cmd).run();
            else if (cmd === 'bulletList') chain.toggleBulletList().run();
            else if (cmd === 'orderedList') chain.toggleOrderedList().run();
            else if (cmd === 'indent' || cmd === 'outdent') {
                const cur = editor.getAttributes('paragraph').indent
                    ?? editor.getAttributes('heading').indent ?? 0;
                const next = cmd === 'indent' ? Math.min(4, cur + 1) : Math.max(0, cur - 1);
                setBlockAttrs(editor, {indent: next});
            }
            syncFormatState();
        });
    });

    document.querySelectorAll('#format-toolbar .fmt-btn[data-align]').forEach(btn => {
        btn.addEventListener('click', () => {
            const editor = state.activeEditor;
            if (!editor) return;
            const align = btn.dataset.align;
            const cur = editor.getAttributes('paragraph').textAlign
                || editor.getAttributes('heading').textAlign
                || 'left';
            setBlockAttrs(editor, {textAlign: cur === align ? null : align});
            syncFormatState();
        });
    });

    document.getElementById('fmt-font').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (!editor) return;
        const v = e.target.value;
        if (v) editor.chain().focus().setFontFamily(v).run();
        else editor.chain().focus().unsetFontFamily().run();
        syncFormatState();
    });

    document.getElementById('fmt-size').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (!editor) return;
        const v = e.target.value;
        if (v) editor.chain().focus().setFontSize(v).run();
        else editor.chain().focus().unsetFontSize().run();
        syncFormatState();
    });

    document.getElementById('fmt-color').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (editor) editor.chain().focus().setColor(e.target.value).run();
        syncFormatState();
    });

    document.getElementById('fmt-highlight').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (editor) editor.chain().focus().setHighlight({color: e.target.value}).run();
        syncFormatState();
    });

    document.getElementById('fmt-block').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (!editor) return;
        const v = e.target.value;
        const chain = editor.chain().focus();
        if (v === 'paragraph') chain.setParagraph().run();
        else if (v === 'blockquote') chain.toggleBlockquote().run();
        else if (v.startsWith('h')) chain.toggleHeading({level: Number(v.slice(1))}).run();
        syncFormatState();
    });

    document.getElementById('fmt-line-height').addEventListener('change', e => {
        if (state.activeEditor) setBlockAttrs(state.activeEditor, {lineHeight: e.target.value || null});
        syncFormatState();
    });

    document.getElementById('fmt-border').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (!editor) return;
        const v = e.target.value || null;
        const color = document.getElementById('fmt-border-color').value;
        setBlockAttrs(editor, {blockBorder: v, blockBorderColor: v ? color : null});
        syncFormatState();
    });

    document.getElementById('fmt-border-color').addEventListener('change', e => {
        const editor = state.activeEditor;
        if (!editor) return;
        const cur = editor.getAttributes('paragraph').blockBorder
            || editor.getAttributes('heading').blockBorder;
        setBlockAttrs(editor, {blockBorder: cur || 'solid', blockBorderColor: e.target.value});
        syncFormatState();
    });
}
