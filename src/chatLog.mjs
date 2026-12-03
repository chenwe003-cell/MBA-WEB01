/**
 * src/chatLog.mjs
 * LINE 學員聊天紀錄（零外部套件）：記憶體環狀緩衝 + JSONL 持久化。
 *
 * 隱私與安全：
 *   - userId 一律遮罩後才寫入（U61c...f79e）
 *   - 只記錄白名單欄位，絕不寫入 token / secret / 原始 userId
 *   - NODE_TEST_CONTEXT 或 opts.persist === false 時只存記憶體，不汙染正式 log
 *
 * 契約：logs/webhook-chat.jsonl，啟動載入最新 200 筆，檔案超過 1000 行自動裁剪。
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_LOG_PATH = path.join(PROJECT_ROOT, 'logs', 'webhook-chat.jsonl');

const MEMORY_LIMIT = 200;
const FILE_MAX_LINES = 1000;
const TEXT_LIMIT = 500;
const MAX_MODEL_LIST = 12;
const MAX_TOOL_LIST = 12;
const MAX_BOOK_TITLES = 10;
const TITLE_LIMIT = 120;
const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 200;

/** @type {Array<object>} 由舊到新，最多 MEMORY_LIMIT 筆 */
const memoryLogs = [];

/** 各檔案目前行數（避免每次 append 都重讀整個檔案） */
const fileLineCounts = new Map();

/** 依字元截斷，避免切壞 emoji */
function clip(value, max) {
  const chars = [...String(value ?? '')];
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
}

function toStringList(value, max) {
  if (!Array.isArray(value)) return [];
  const list = [];
  for (const item of value) {
    const text = clip(item, 120);
    if (text && !list.includes(text)) list.push(text);
    if (list.length >= max) break;
  }
  return list;
}

function toCount(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.trunc(num));
}

/** 測試環境（node --test 會設定 NODE_TEST_CONTEXT）不落地，避免汙染正式紀錄 */
function isTestContext() {
  return Boolean(typeof process !== 'undefined' && process.env && process.env.NODE_TEST_CONTEXT);
}

function persistenceEnabled(options) {
  if (isTestContext()) return false;
  if (options && options.persist === false) return false;
  return true;
}

/**
 * 遮蔽 userId：保留前 4 碼與後 4 碼。
 * 例：U61c1234abcd5678f79e → U61c...f79e
 * @param {string} uid
 * @returns {string}
 */
export function maskUserId(uid) {
  const value = String(uid ?? '').trim();
  if (!value) return '';
  if (value.length <= 4) return `${value.slice(0, 1)}***`;
  if (value.length <= 8) return `${value.slice(0, 2)}***${value.slice(-2)}`;
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

/** 只保留白名單欄位並正規化，確保不會夾帶 token / secret */
function sanitizeEntry(entry) {
  const source = entry && entry.source === 'simulate' ? 'simulate' : 'webhook';
  const rawBooks = Array.isArray(entry?.bookTitles)
    ? entry.bookTitles
    : (Array.isArray(entry?.recommendedBooks) ? entry.recommendedBooks : []);
  const bookTitles = rawBooks
    .slice(0, MAX_BOOK_TITLES)
    .map((title) => clip(title, TITLE_LIMIT))
    .filter(Boolean);
  const latency = entry?.latencyMs ?? entry?.durationMs;

  return {
    id: typeof entry?.id === 'string' && entry.id ? entry.id : randomUUID(),
    ts: typeof entry?.ts === 'string' && entry.ts ? entry.ts : new Date().toISOString(),
    source,
    eventType: clip(entry?.eventType, 32),
    userIdMasked: maskUserId(entry?.userIdMasked ?? entry?.userId ?? ''),
    // 相容 lineHandler 的 userText 與 server 模擬器的 text
    userText: clip(entry?.userText ?? entry?.text, TEXT_LIMIT),
    route: clip(entry?.route, 32),
    mode: clip(entry?.mode, 32),
    modelUsed: clip(entry?.modelUsed, 120),
    attemptedModels: toStringList(entry?.attemptedModels, MAX_MODEL_LIST),
    usedTools: toStringList(entry?.usedTools, MAX_TOOL_LIST),
    replyPreview: clip(entry?.replyPreview ?? entry?.replyText, TEXT_LIMIT),
    bookCount: toCount(entry?.bookCount, bookTitles.length),
    bookTitles,
    delivered: entry?.delivered === true,
    status: toCount(entry?.status),
    latencyMs: toCount(latency),
  };
}

function countFileLines(filePath) {
  if (!existsSync(filePath)) return 0;
  try {
    return readFileSync(filePath, 'utf8').split(/\r?\n/u).filter(Boolean).length;
  } catch {
    return 0;
  }
}

/** 超過上限時只保留最新 FILE_MAX_LINES 行（先寫暫存檔再 rename，避免半截檔案） */
function trimFile(filePath) {
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/u).filter(Boolean);
    if (lines.length <= FILE_MAX_LINES) return lines.length;
    const kept = lines.slice(-FILE_MAX_LINES);
    const tempPath = `${filePath}.tmp`;
    writeFileSync(tempPath, `${kept.join('\n')}\n`, 'utf8');
    renameSync(tempPath, filePath);
    return kept.length;
  } catch {
    return FILE_MAX_LINES;
  }
}

function appendRecord(record, filePath) {
  const target = filePath ? path.resolve(filePath) : DEFAULT_LOG_PATH;
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    appendFileSync(target, `${JSON.stringify(record)}\n`, 'utf8');

    const current = fileLineCounts.has(target)
      ? fileLineCounts.get(target)
      : countFileLines(target) - 1; // 這次 append 前既有的行數
    const next = Math.max(0, current) + 1;
    if (next > FILE_MAX_LINES) {
      fileLineCounts.set(target, trimFile(target));
    } else {
      fileLineCounts.set(target, next);
    }
  } catch {
    /* 紀錄失敗不可影響 webhook 主流程 */
  }
}

/** 啟動時載入最新 200 筆（測試環境不讀正式 log） */
function loadFromDisk() {
  if (isTestContext()) return;
  try {
    if (!existsSync(DEFAULT_LOG_PATH)) return;
    const lines = readFileSync(DEFAULT_LOG_PATH, 'utf8').split(/\r?\n/u).filter(Boolean);
    fileLineCounts.set(DEFAULT_LOG_PATH, lines.length);

    for (const line of lines.slice(-MEMORY_LIMIT)) {
      try {
        memoryLogs.push(sanitizeEntry(JSON.parse(line)));
      } catch {
        /* 忽略毀損行 */
      }
    }
  } catch {
    /* 讀檔失敗時以空紀錄啟動 */
  }
}

loadFromDisk();

/**
 * 寫入一筆聊天紀錄。
 * @param {object} entry
 * @param {{ persist?: boolean, filePath?: string }} [options]
 * @returns {object} 正規化後的紀錄
 */
export function recordChatLog(entry, options = {}) {
  const record = sanitizeEntry(entry || {});

  memoryLogs.push(record);
  if (memoryLogs.length > MEMORY_LIMIT) {
    memoryLogs.splice(0, memoryLogs.length - MEMORY_LIMIT);
  }

  if (persistenceEnabled(options)) appendRecord(record, options.filePath);
  return record;
}

/**
 * 查詢記憶體中的紀錄（新到舊）。
 * @param {{ source?: 'webhook'|'simulate', q?: string, limit?: number }} [options]
 * @returns {object[]}
 */
export function getChatLogs(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = String(opts.source ?? '').trim();
  const needle = String(opts.q ?? '').trim().toLowerCase();

  let items = memoryLogs;
  if (source === 'webhook' || source === 'simulate') {
    items = items.filter((log) => log.source === source);
  }

  if (needle) {
    items = items.filter((log) => [
      log.userText,
      log.replyPreview,
      log.modelUsed,
      log.route,
      log.mode,
      log.eventType,
      ...log.bookTitles,
    ].join(' ').toLowerCase().includes(needle));
  }

  const requested = Number(opts.limit);
  const limit = Number.isFinite(requested) && requested > 0
    ? Math.min(MAX_QUERY_LIMIT, Math.floor(requested))
    : DEFAULT_QUERY_LIMIT;

  return items.slice(-limit).reverse();
}

/**
 * 清空紀錄（記憶體 + 預設 log 檔）。
 * @param {{ persist?: boolean, filePath?: string }} [options]
 * @returns {{ cleared: number }}
 */
export function clearChatLogs(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const cleared = memoryLogs.length;
  memoryLogs.length = 0;

  if (persistenceEnabled(opts)) {
    const target = opts.filePath ? path.resolve(opts.filePath) : DEFAULT_LOG_PATH;
    try {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, '', 'utf8');
      fileLineCounts.set(target, 0);
    } catch {
      /* 清檔失敗不影響呼叫端 */
    }
  }

  return { cleared };
}

export default {
  recordChatLog,
  getChatLogs,
  clearChatLogs,
  maskUserId,
};
