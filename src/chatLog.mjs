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
 * 每筆紀錄自動分類主題（classifyChatTopic），並提供主題統計摘要（getChatTopicSummary）。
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
import { getTeacherDirectory } from './bookSearch.mjs';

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

/* ------------------------------------------------------------------ *
 * 主題分類
 * ------------------------------------------------------------------ */

const TOPIC_EXAM = '高普考・行政與政治';
const TOPIC_REAL_ESTATE = '不動產與地政證照';
const TOPIC_LAW = '民法與法科基礎';
const TOPIC_TEACHER = '依老師找書';
const TOPIC_PRICE = '購書價格與預算';
const TOPIC_STUDY = '備考方法與閒聊諮詢';
const TOPIC_MENU = '加入好友與選單互動';
const TOPIC_OTHER = '其他諮詢';

/** 固定分類順序（同時作為摘要排序的 tie-breaker） */
export const CHAT_TOPICS = Object.freeze([
  TOPIC_EXAM,
  TOPIC_REAL_ESTATE,
  TOPIC_LAW,
  TOPIC_TEACHER,
  TOPIC_PRICE,
  TOPIC_STUDY,
  TOPIC_MENU,
  TOPIC_OTHER,
]);

const EXAM_KEYWORDS = [
  '高普考', '高考', '普考', '初考', '地方特考', '司法特考', '警察特考', '鐵路特考',
  '公職', '國考', '公務員', '行政法', '行政學', '公共政策', '政治學', '憲法',
  '比較政府', '國際關係', '公共管理', '人事行政', '一般行政', '民政', '戶政',
  '教育行政', '財稅行政', '法制', '廉政', '考銓', '行政訴訟', '申論題',
];

const REAL_ESTATE_KEYWORDS = [
  '不動產', '經紀人', '地政士', '地政', '土地法', '土地稅', '土地登記', '土地估價',
  '不動產估價', '租賃', '公寓大廈', '祭祀公業', '市地重劃', '區段徵收', '地籍',
];

const LAW_KEYWORDS = [
  '民法', '刑法', '民事訴訟', '刑事訴訟', '法學緒論', '法學大意', '票據法', '公司法',
  '保險法', '強制執行', '債編', '物權', '親屬', '繼承', '商事法', '法律', '法科',
];

const PRICE_KEYWORDS = [
  '多少錢', '價錢', '價格', '預算', '便宜', '折扣', '優惠', '會員價', '定價', '特價',
  '划算', '省錢', '費用', '售價', '報價', '買書', '購書', '想買', '購買', '學生價', '貴',
];

const STUDY_KEYWORDS = [
  '怎麼準備', '如何準備', '讀書計畫', '讀書方法', '考試技巧', '時間分配', '推薦',
  '建議', '心得', '上榜', '複習', '衝刺', '一個月', '三個月', '半年', '適合',
  '非本科', '在職', '邊工作', '沒基礎', '第一次考', '方向', '安排', '規劃',
  '你好', '您好', '嗨', '哈囉', '謝謝', '感謝', '請問', '想考', '目標', '迷惘',
  '焦慮', '壓力', '動力', '效率', '記憶', '筆記', '準備',
];

const MENU_KEYWORDS = new Set([
  '老師列表', '老师列表', '名單', '名单', '選單', '选单', 'menu', 'help',
  '說明', '说明', '?', '開始', '开始', '使用說明', '功能',
]);

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\s\u3000]+/gu, '')
    .toLowerCase();
}

const TEACHER_NAMES = Object.freeze(
  getTeacherDirectory()
    .map((teacher) => normalizeText(teacher.name))
    .filter(Boolean),
);

function includesAny(haystack, keywords) {
  return keywords.some((keyword) => haystack.includes(keyword));
}

/**
 * 自動分類單筆對話主題。
 * 綜合 userText、eventType、bookTitles、route、usedTools。
 * @param {object} entry
 * @returns {string} CHAT_TOPICS 之一
 */
export function classifyChatTopic(entry = {}) {
  const record = entry && typeof entry === 'object' ? entry : {};
  const eventType = String(record.eventType ?? '').toLowerCase();
  const rawText = record.userText ?? record.text ?? '';
  const text = normalizeText(rawText);
  const route = String(record.route ?? '').toLowerCase();
  const tools = Array.isArray(record.usedTools) ? record.usedTools.map(String) : [];
  const rawBooks = Array.isArray(record.bookTitles)
    ? record.bookTitles
    : (Array.isArray(record.recommendedBooks) ? record.recommendedBooks : []);

  // 加入好友 / 選單互動（postback 若帶 teacher= 仍視為找老師）
  if (eventType === 'follow') return TOPIC_MENU;
  if (eventType === 'postback') {
    return /teacher=/iu.test(String(rawText)) ? TOPIC_TEACHER : TOPIC_MENU;
  }
  if (!text) return route === 'fast-path' ? TOPIC_MENU : TOPIC_OTHER;
  if (MENU_KEYWORDS.has(text)) return TOPIC_MENU;

  // 價格與預算（使用者明確問錢）
  if (includesAny(text, PRICE_KEYWORDS) || /\d+元|\d+塊|\d+nt/iu.test(text)) {
    return TOPIC_PRICE;
  }

  // 學科主題：以使用者提問為優先，提問沒有線索時才看最相關的前 3 本書
  if (includesAny(text, REAL_ESTATE_KEYWORDS)) return TOPIC_REAL_ESTATE;
  if (includesAny(text, LAW_KEYWORDS)) return TOPIC_LAW;
  if (includesAny(text, EXAM_KEYWORDS)) return TOPIC_EXAM;

  const topBookText = normalizeText(rawBooks.slice(0, 3).join(' '));
  if (includesAny(topBookText, REAL_ESTATE_KEYWORDS)) return TOPIC_REAL_ESTATE;
  if (includesAny(topBookText, LAW_KEYWORDS)) return TOPIC_LAW;
  if (includesAny(topBookText, EXAM_KEYWORDS)) return TOPIC_EXAM;

  // 依老師找書
  if (
    tools.includes('list_teachers')
    || text.includes('老師') || text.includes('老师')
    || TEACHER_NAMES.some((name) => name && text.includes(name))
  ) {
    return TOPIC_TEACHER;
  }

  // 備考方法與閒聊
  if (includesAny(text, STUDY_KEYWORDS)) return TOPIC_STUDY;

  return TOPIC_OTHER;
}

/** 舊紀錄沒有 topic 時動態補算 */
function ensureTopic(log) {
  if (log && CHAT_TOPICS.includes(log.topic)) return log.topic;
  return classifyChatTopic(log || {});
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
    topic: CHAT_TOPICS.includes(entry?.topic) ? entry.topic : classifyChatTopic(entry),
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

/** 依 source / q / topic 過濾，回傳由舊到新的紀錄 */
function filterLogs(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = String(opts.source ?? '').trim();
  const needle = String(opts.q ?? '').trim().toLowerCase();
  const topic = String(opts.topic ?? '').trim();

  let items = memoryLogs;
  if (source === 'webhook' || source === 'simulate') {
    items = items.filter((log) => log.source === source);
  }

  if (topic) {
    items = items.filter((log) => ensureTopic(log) === topic);
  }

  if (needle) {
    items = items.filter((log) => [
      log.userText,
      log.replyPreview,
      log.modelUsed,
      log.route,
      log.mode,
      log.eventType,
      ensureTopic(log),
      ...log.bookTitles,
    ].join(' ').toLowerCase().includes(needle));
  }

  return items;
}

/**
 * 查詢記憶體中的紀錄（新到舊）。
 * @param {{ source?: 'webhook'|'simulate', q?: string, topic?: string, limit?: number }} [options]
 * @returns {object[]}
 */
export function getChatLogs(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const requested = Number(opts.limit);
  const limit = Number.isFinite(requested) && requested > 0
    ? Math.min(MAX_QUERY_LIMIT, Math.floor(requested))
    : DEFAULT_QUERY_LIMIT;

  return filterLogs(opts)
    .slice(-limit)
    .reverse()
    .map((log) => (CHAT_TOPICS.includes(log.topic) ? log : { ...log, topic: ensureTopic(log) }));
}

/**
 * 主題統計摘要（供後台「學員詢問主題」區塊）。
 * @param {{ source?: 'webhook'|'simulate', q?: string }} [options]
 * @returns {{ total: number, topics: Array<{ topic: string, count: number, percent: number,
 *   topQuestions: string[], topBooks: string[], lastAskedAt: string|null }> }}
 */
export function getChatTopicSummary(options = {}) {
  const items = filterLogs(options);
  const total = items.length;

  const buckets = new Map(CHAT_TOPICS.map((topic) => [topic, []]));
  for (const log of items) {
    const topic = ensureTopic(log);
    if (!buckets.has(topic)) buckets.set(topic, []);
    buckets.get(topic).push(log);
  }

  const topics = [...buckets.entries()]
    .filter(([, logs]) => logs.length > 0)
    .map(([topic, logs]) => {
      const count = logs.length;

      // 最新最多 2 則不重複提問
      const topQuestions = [];
      const seenQuestions = new Set();
      for (let i = logs.length - 1; i >= 0 && topQuestions.length < 2; i -= 1) {
        const question = String(logs[i].userText ?? '').trim();
        if (!question || seenQuestions.has(question)) continue;
        seenQuestions.add(question);
        topQuestions.push(question);
      }

      // 最多 3 本最常出現的書
      const bookCounts = new Map();
      for (const log of logs) {
        for (const title of log.bookTitles || []) {
          if (!title) continue;
          bookCounts.set(title, (bookCounts.get(title) || 0) + 1);
        }
      }
      const topBooks = [...bookCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([title]) => title);

      let lastAskedAt = null;
      for (const log of logs) {
        if (log.ts && (lastAskedAt === null || log.ts > lastAskedAt)) lastAskedAt = log.ts;
      }

      return {
        topic,
        count,
        percent: total ? Number(((count / total) * 100).toFixed(1)) : 0,
        topQuestions,
        topBooks,
        lastAskedAt,
      };
    })
    .sort((a, b) => b.count - a.count);

  return { total, topics };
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
  getChatTopicSummary,
  clearChatLogs,
  maskUserId,
  classifyChatTopic,
  CHAT_TOPICS,
};
