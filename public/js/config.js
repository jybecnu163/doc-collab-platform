// 用户身份预设、配色分配与通用工具函数
// ---------- 用户身份与配色 ----------
export const PALETTE = [
    '#e05d44', '#2b8cbe', '#2ca02c', '#9467bd', '#e377c2',
    '#d62728', '#00897b', '#e69138', '#5c6bc0', '#8c564b'
];
export const STORAGE_KEY = 'doc-collab-user';
export const PRESET_USERS = ['林晓', '陈默', '苏晴', '周然', '顾言', '张伟'];

export function colorForName(name) {
    let hash = 0;
    for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[hash % PALETTE.length];
}

export function hexToRgba(hex, alpha) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
        ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

export function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

export function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
