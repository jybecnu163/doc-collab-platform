// 侧栏布局：目录树与 AI 辅助栏支持拖拽调整宽度、隐藏/恢复，并持久化到 localStorage
import {state} from './state.js';

const STORAGE_KEY = 'doc-collab-layout';
const DEFAULTS = {leftWidth: 260, rightWidth: 340, leftHidden: false, rightHidden: false};
const MIN_CENTER = 240;
const LIMITS = {
    left: {min: 180, max: 520},
    right: {min: 220, max: 640}
};

const app = document.getElementById('app');
const panelLeft = document.getElementById('panel-left');
const panelRight = document.getElementById('panel-right');
const resizerLeft = document.getElementById('resizer-left');
const resizerRight = document.getElementById('resizer-right');
const toggleLeft = document.getElementById('toggle-left');
const toggleRight = document.getElementById('toggle-right');

function loadConfig() {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        if (!raw || typeof raw !== 'object') return {...DEFAULTS};
        return {
            leftWidth: Number(raw.leftWidth) || DEFAULTS.leftWidth,
            rightWidth: Number(raw.rightWidth) || DEFAULTS.rightWidth,
            leftHidden: !!raw.leftHidden,
            rightHidden: !!raw.rightHidden
        };
    } catch {
        return {...DEFAULTS};
    }
}

const cfg = loadConfig();

function saveConfig() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
    }
}

// 限制宽度在合理范围，并保证中间编辑区不被完全挤占
function clampWidth(width, side) {
    const {min, max} = LIMITS[side];
    const other = side === 'left'
        ? (cfg.rightHidden ? 0 : cfg.rightWidth)
        : (cfg.leftHidden ? 0 : cfg.leftWidth);
    const viewportMax = window.innerWidth - other - 12 - MIN_CENTER;
    return Math.round(Math.max(min, Math.min(width, max, Math.max(min, viewportMax))));
}

// 通知 ProseMirror 重新测量容器宽度（grid 宽度变化不触发 window resize）
function requestEditorMeasure() {
    for (const session of state.sessions.values()) {
        session.editor?.view?.requestMeasure?.();
    }
}

function apply() {
    cfg.leftWidth = clampWidth(cfg.leftWidth, 'left');
    cfg.rightWidth = clampWidth(cfg.rightWidth, 'right');
    app.style.setProperty('--left-width', (cfg.leftHidden ? 0 : cfg.leftWidth) + 'px');
    app.style.setProperty('--right-width', (cfg.rightHidden ? 0 : cfg.rightWidth) + 'px');
    app.classList.toggle('left-hidden', cfg.leftHidden);
    app.classList.toggle('right-hidden', cfg.rightHidden);

    for (const [el, hidden] of [[panelLeft, cfg.leftHidden], [panelRight, cfg.rightHidden]]) {
        el.inert = hidden;
        el.setAttribute('aria-hidden', hidden ? 'true' : 'false');
    }

    toggleLeft.classList.toggle('active', !cfg.leftHidden);
    toggleRight.classList.toggle('active', !cfg.rightHidden);
    toggleLeft.textContent = cfg.leftHidden ? '☰ 显示目录' : '☰ 目录';
    toggleRight.textContent = cfg.rightHidden ? '显示 AI ☰' : 'AI 辅助 ☰';
    requestEditorMeasure();
}

function bindResizer(handle, side) {
    let startX = 0;
    let startWidth = 0;
    let active = false;

    handle.addEventListener('pointerdown', e => {
        e.preventDefault();
        active = true;
        startX = e.clientX;
        startWidth = side === 'left' ? cfg.leftWidth : cfg.rightWidth;
        handle.classList.add('active');
        document.body.classList.add('resizing');
        handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener('pointermove', e => {
        if (!active) return;
        const delta = e.clientX - startX;
        const next = side === 'left' ? startWidth + delta : startWidth - delta;
        cfg[side === 'left' ? 'leftWidth' : 'rightWidth'] = clampWidth(next, side);
        apply();
    });

    const finish = () => {
        if (!active) return;
        active = false;
        handle.classList.remove('active');
        document.body.classList.remove('resizing');
        saveConfig();
        requestEditorMeasure();
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);

    // 双击手柄恢复默认宽度
    handle.addEventListener('dblclick', () => {
        cfg[side === 'left' ? 'leftWidth' : 'rightWidth'] = DEFAULTS[side === 'left' ? 'leftWidth' : 'rightWidth'];
        apply();
        saveConfig();
    });
}

export function initLayout() {
    bindResizer(resizerLeft, 'left');
    bindResizer(resizerRight, 'right');

    const toggle = (side) => {
        cfg[side === 'left' ? 'leftHidden' : 'rightHidden'] =
            !cfg[side === 'left' ? 'leftHidden' : 'rightHidden'];
        apply();
        saveConfig();
    };
    toggleLeft.addEventListener('click', () => toggle('left'));
    toggleRight.addEventListener('click', () => toggle('right'));
    document.getElementById('hide-left-btn').addEventListener('click', () => toggle('left'));
    document.getElementById('hide-right-btn').addEventListener('click', () => toggle('right'));

    window.addEventListener('resize', apply);
    apply();
}
