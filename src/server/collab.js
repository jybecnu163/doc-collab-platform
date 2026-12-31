// WebSocket 协同服务：按 /collab/<docId> 路由连接至对应的 Yjs Room
import {WebSocketServer} from 'ws';
import {getRoom} from './room.js';
import {findVisible} from './access.js';
import {logger} from './logger.js';

export function attachCollab(server) {
    const wss = new WebSocketServer({server});

    wss.on('connection', (ws, req) => {
        const url = new URL(req.url, 'http://' + req.headers.host);
        if (!url.pathname.startsWith('/collab/')) {
            logger.warn('拒绝非法协同连接', {path: url.pathname});
            ws.close();
            return;
        }
        const docId = decodeURIComponent(url.pathname.slice('/collab/'.length));
        if (!docId) {
            logger.warn('协同连接缺少文档 ID');
            ws.close();
            return;
        }

        // 私有目录仅 owner 可连接协同房间，避免通过 docId 绕过目录可见性
        const user = url.searchParams.get('user') || '';
        if (!findVisible(docId, user)) {
            logger.warn('拒绝访问私有或不存在的协同房间', {docId, user});
            ws.close(4403, 'forbidden');
            return;
        }

        const room = getRoom(docId);
        room.addConn(ws);
        logger.info('协作者连接', {docId, user, conns: room.conns.size});

        ws.on('message', (data) => {
            try {
                room.handleMessage(ws, new Uint8Array(data));
            } catch (e) {
                logger.warn('协同消息处理失败', {docId, error: e.message});
            }
        });

        ws.on('close', () => {
            room.removeConn(ws);
            logger.info('协作者断开', {docId, conns: room.conns.size});
        });
        ws.on('error', () => room.removeConn(ws));
    });

    return wss;
}
