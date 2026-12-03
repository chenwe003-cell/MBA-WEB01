/**
 * src/chatSession.mjs
 * 多輪對話記憶（依 LINE userId 儲存於記憶體）
 *
 * 零外部套件，僅使用 Node.js 內建模組。
 * 契約來源：AI_CHAT_ARCHITECTURE.md §2.2
 *   - 30 分鐘 TTL、保留最近 8 輪（16 則訊息）、最多 500 個 session（LRU）
 */

/** 30 分鐘過期 */
export const DEFAULT_TTL_MS = 30 * 60 * 1000;
/** 保留最近 8 輪（一輪 = user + assistant） */
export const MAX_TURNS = 8;
/** 同時保留的 session 上限 */
export const MAX_SESSIONS = 500;

/** @type {Map<string, { userId: string, history: Array<{ role: 'user'|'assistant', text: string, ts: number }>, lastBooks: object[], updatedAt: number }>} */
const sessions = new Map();

/** 單則訊息保留上限，避免長文本撐爆記憶體（8 輪 × 2 × 2000 字元） */
const MAX_MESSAGE_CHARS = 2000;

function clipText(value) {
  const chars = [...String(value ?? '')];
  return chars.length > MAX_MESSAGE_CHARS ? chars.slice(0, MAX_MESSAGE_CHARS).join('') : chars.join('');
}

function normalizeUserId(userId) {
  return String(userId ?? '').trim();
}

function emptySession(userId, nowMs) {
  return { userId, history: [], lastBooks: [], updatedAt: nowMs };
}

/** 是否已過期（嚴格大於 TTL） */
function isExpired(session, nowMs) {
  return nowMs - session.updatedAt > DEFAULT_TTL_MS;
}

/** 取出並更新 LRU 順序（Map 插入順序 = 最舊 → 最新） */
function touch(userId, session) {
  sessions.delete(userId);
  sessions.set(userId, session);
}

/** 超過上限時淘汰最久未使用的 session */
function evictIfNeeded() {
  while (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey === undefined) break;
    sessions.delete(oldestKey);
  }
}

/**
 * 取得（必要時建立）指定使用者的 session。
 * @param {string} userId
 * @param {number} [nowMs]
 * @returns {{ userId: string, history: Array<{ role: 'user'|'assistant', text: string, ts: number }>, lastBooks: object[], updatedAt: number }}
 */
export function getSession(userId, nowMs = Date.now()) {
  const key = normalizeUserId(userId);
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  // 沒有 userId 時回傳一次性空 session，不佔用儲存空間
  if (!key) return emptySession('', now);

  pruneExpiredSessions(now);

  const existing = sessions.get(key);
  if (existing) {
    touch(key, existing);
    return existing;
  }

  const created = emptySession(key, now);
  sessions.set(key, created);
  evictIfNeeded();
  return created;
}

/**
 * 追加一輪對話（user + assistant），並更新 lastBooks。
 * @param {string} userId
 * @param {string} userText
 * @param {string} assistantText
 * @param {object[]} [recommendedBooks]
 * @param {number} [nowMs]
 * @returns {object | null} 更新後的 session；無 userId 時回傳 null
 */
export function appendTurn(userId, userText, assistantText, recommendedBooks = [], nowMs = Date.now()) {
  const key = normalizeUserId(userId);
  if (!key) return null;

  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const session = getSession(key, now);

  const userMessage = clipText(String(userText ?? '').trim());
  const assistantMessage = clipText(String(assistantText ?? '').trim());

  if (userMessage) {
    session.history.push({ role: 'user', text: userMessage, ts: now });
  }
  if (assistantMessage) {
    session.history.push({ role: 'assistant', text: assistantMessage, ts: now });
  }

  // 只保留最近 MAX_TURNS 輪（16 則）
  if (session.history.length > MAX_TURNS * 2) {
    session.history = session.history.slice(-MAX_TURNS * 2);
  }

  if (Array.isArray(recommendedBooks)) {
    session.lastBooks = recommendedBooks.slice(0, 10);
  }

  session.updatedAt = now;
  touch(key, session);
  evictIfNeeded();
  return session;
}

/**
 * 清除指定使用者對話。
 * @param {string} userId
 * @returns {boolean} 是否確實有 session 被清除
 */
export function clearSession(userId) {
  const key = normalizeUserId(userId);
  if (!key) return false;
  return sessions.delete(key);
}

/**
 * 清除所有過期 session。
 * @param {number} [nowMs]
 * @returns {number} 被清除的 session 數量
 */
export function pruneExpiredSessions(nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  let removed = 0;

  for (const [key, session] of sessions) {
    if (isExpired(session, now)) {
      sessions.delete(key);
      removed += 1;
    }
  }

  return removed;
}

/** 目前保留的 session 數量（供管理端／測試觀察） */
export function getSessionCount() {
  return sessions.size;
}

export default {
  getSession,
  appendTurn,
  clearSession,
  pruneExpiredSessions,
  getSessionCount,
  DEFAULT_TTL_MS,
  MAX_TURNS,
  MAX_SESSIONS,
};
