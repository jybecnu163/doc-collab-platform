// Yjs 房间管理：每个文档对应一个 Room，负责 sync/awareness 协议与增量广播
// 实时协同仅驻留内存，只有显式保存（/save、/resolve）才写盘
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {readYdoc} from './store.js';
import {logger} from './logger.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;

const rooms = new Map();

class Room {
    constructor(docId) {
        this.docId = docId;
        this.doc = new Y.Doc();
        this.awareness = new awarenessProtocol.Awareness(this.doc);
        this.conns = new Map();

        // 加载已提交状态（实时协同只在内存中，不自动写盘）
        const data = readYdoc(docId);
        if (data) {
            try {
                Y.applyUpdate(this.doc, new Uint8Array(data));
            } catch (e) {
                logger.warn('加载房间状态失败', {docId, error: e.message});
            }
        }

        // 文档更新 → 仅广播给在线协作者，不写盘
        this.doc.on('update', (update, origin) => {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_SYNC);
            syncProtocol.writeUpdate(encoder, update);
            this.broadcast(encoding.toUint8Array(encoder), origin);
        });

        // Awareness 更新 → 记录 controlledIds + 广播
        this.awareness.on('update', ({added, updated, removed}, origin) => {
            const changed = [...added, ...updated, ...removed];
            const conn = this.conns.get(origin);
            if (conn) {
                added.forEach(id => conn.controlledIds.add(id));
                removed.forEach(id => conn.controlledIds.delete(id));
            }
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
            encoding.writeVarUint8Array(
                encoder,
                awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)
            );
            this.broadcast(encoding.toUint8Array(encoder), origin);
        });
    }

    // 向除发送者以外的所有在线连接广播二进制消息
    broadcast(msg, excludeWs) {
        for (const ws of this.conns.keys()) {
            if (ws !== excludeWs && ws.readyState === 1) {
                try {
                    ws.send(msg);
                } catch {
                }
            }
        }
    }

    // 新连接建立时发送 sync step 1 与当前全部 awareness 状态，并记录其控制的客户端 ID
    addConn(ws) {
        this.conns.set(ws, {controlledIds: new Set()});

        // 发送 sync step 1
        const enc1 = encoding.createEncoder();
        encoding.writeVarUint(enc1, MESSAGE_SYNC);
        syncProtocol.writeSyncStep1(enc1, this.doc);
        ws.send(encoding.toUint8Array(enc1));

        // 发送当前所有 awareness 状态
        const enc2 = encoding.createEncoder();
        encoding.writeVarUint(enc2, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(
            enc2,
            awarenessProtocol.encodeAwarenessUpdate(
                this.awareness,
                Array.from(this.awareness.getStates().keys())
            )
        );
        ws.send(encoding.toUint8Array(enc2));
    }

    // 断开时清理该连接控制的 awareness 客户端，避免在线光标残留
    removeConn(ws) {
        const conn = this.conns.get(ws);
        if (!conn) return;
        if (conn.controlledIds.size > 0) {
            awarenessProtocol.removeAwarenessStates(
                this.awareness,
                Array.from(conn.controlledIds),
                null
            );
        }
        this.conns.delete(ws);
    }

    // 按消息类型分发：0 = Yjs sync（增量同步），1 = awareness（在线状态与光标）
    handleMessage(ws, message) {
        const decoder = decoding.createDecoder(message);
        const type = decoding.readVarUint(decoder);
        if (type === MESSAGE_SYNC) {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, MESSAGE_SYNC);
            syncProtocol.readSyncMessage(decoder, encoder, this.doc, ws);
            if (encoding.length(encoder) > 1) {
                ws.send(encoding.toUint8Array(encoder));
            }
        } else if (type === MESSAGE_AWARENESS) {
            awarenessProtocol.applyAwarenessUpdate(
                this.awareness,
                decoding.readVarUint8Array(decoder),
                ws
            );
        }
    }
}

export function getRoom(docId) {
    if (!rooms.has(docId)) {
        rooms.set(docId, new Room(docId));
    }
    return rooms.get(docId);
}

export function getExistingRoom(docId) {
    return rooms.get(docId);
}

export function deleteRoom(docId) {
    rooms.delete(docId);
}
