// 路径与环境变量配置：所有持久化文件均位于项目根目录下的 data/
import path from 'path';
import {fileURLToPath} from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT_DIR = path.resolve(__dirname, '../..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const YDOC_DIR = path.join(DATA_DIR, 'ydocs');           // 各文档已提交的 Y.Doc 二进制
export const VERSIONS_DIR = path.join(DATA_DIR, 'versions');    // 按文档分目录保存版本快照
export const DOCS_FILE = path.join(DATA_DIR, 'documents.json'); // 目录树元数据（文件夹与文档）
export const COMMENTS_FILE = path.join(DATA_DIR, 'comments.json');
export const VERSIONS_FILE = path.join(DATA_DIR, 'versions.json');
export const PORT = Number(process.env.PORT) || 3000;
export const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
