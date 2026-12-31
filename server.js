// 服务入口：初始化磁盘存储 → 装配 Express 应用 → 监听 HTTP，并附加 WebSocket 协同服务
import {PORT} from './src/server/config.js';
import {initStore} from './src/server/store.js';
import {createApp} from './src/server/app.js';
import {attachCollab} from './src/server/collab.js';
import {logger} from './src/server/logger.js';

initStore();

const server = createApp().listen(PORT, () => {
    logger.info(`文档协作平台已启动： http://localhost:${PORT}`);
});

attachCollab(server);
logger.info(`协同 WebSocket 已就绪： ws://localhost:${PORT}/collab/<docId>`);
