// 轻量日志工具：统一时间戳与级别前缀，便于定位接口与协同问题
// 生产环境可替换为 winston / pino，接口调用方无需改动
function timestamp() {
    return new Date().toLocaleTimeString('zh-CN', {hour12: false});
}

export const logger = {
    info(...args) {
        console.log(`[${timestamp()}] [INFO]`, ...args);
    },
    warn(...args) {
        console.warn(`[${timestamp()}] [WARN]`, ...args);
    },
    error(...args) {
        console.error(`[${timestamp()}] [ERROR]`, ...args);
    }
};
