// Express 应用装配：静态资源、JSON 解析、API 请求日志与路由注册
import express from 'express';
import {PUBLIC_DIR} from './config.js';
import {logger} from './logger.js';
import {registerRoutes} from './routes.js';
import {registerAIRoutes} from './ai.js';

export function createApp() {
    const app = express();
    app.use(express.json());
    app.use(express.static(PUBLIC_DIR));

    // 仅记录 /api 请求（静态资源不刷屏），输出方法、路径、状态码与耗时
    app.use((req, res, next) => {
        if (!req.path.startsWith('/api/')) return next();
        const start = Date.now();
        res.on('finish', () => {
            const ms = Date.now() - start;
            const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
            logger[level](`${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
        });
        next();
    });

    registerRoutes(app);
    registerAIRoutes(app);
    return app;
}
