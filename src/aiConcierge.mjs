/**
 * src/aiConcierge.mjs
 * LLM 智能客服：Gemini generateContent 與 OpenAI-compatible Chat Completions
 * 的 Function Calling 雙後端實作（零外部套件）。
 *
 * 契約來源：AI_CHAT_ARCHITECTURE.md §2.3
 *   - 最多 3 輪工具呼叫、單次 fetch 12 秒逾時
 *   - 嚴格防幻覺：只回傳工具實際查到的書籍
 *   - 無 API Key 或 LLM 錯誤時回傳 ok:false，由 lineHandler 降級
 *
 * 跨雲備援：Google Gemini 6 模型 → NVIDIA NIM 3 模型（OpenAI-compatible）。
 */

import {
  getAllBooks,
  getBookById,
  getTeacherDirectory,
  searchBooksStructured,
} from './bookSearch.mjs';
import { appendTurn, getSession, MAX_TURNS } from './chatSession.mjs';

/** 工具呼叫迴圈上限（同時也是 LLM 請求次數上限） */
export const MAX_TOOL_ROUNDS = 3;
/** 預設模型 */
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
/** 預設逾時 */
export const DEFAULT_TIMEOUT_MS = 12000;

const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
/** NVIDIA NIM 的 OpenAI-compatible 端點 */
export const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const MAX_TOOL_BOOKS = 10;
const MAX_TOOL_CALLS_PER_ROUND = 4;

/* ------------------------------------------------------------------ *
 * 2. 模型池（Auto-Failover Pool）
 * ------------------------------------------------------------------ */

/** 舊版預設模型：仍視為「自動模式」，以相容既有 .env 設定 */
export const LEGACY_DEFAULT_MODEL = DEFAULT_GEMINI_MODEL;

/**
 * 6 模型優先順序清單。
 * rpm / tpm / rpd 為軟上限；null 代表「浮動」不設限。
 */
export const DEFAULT_GEMINI_MODEL_CHAIN = Object.freeze([
  Object.freeze({ provider: 'gemini', model: 'gemma-4-26b-a4b-it', rpm: 30, tpm: 16000, rpd: 14400 }),
  Object.freeze({ provider: 'gemini', model: 'gemma-4-31b-it', rpm: 30, tpm: 16000, rpd: 14400 }),
  Object.freeze({ provider: 'gemini', model: 'gemini-3.5-flash-lite', rpm: 15, tpm: 250000, rpd: 500 }),
  Object.freeze({ provider: 'gemini', model: 'gemini-3.1-flash-lite', rpm: 15, tpm: 250000, rpd: 500 }),
  Object.freeze({ provider: 'gemini', model: 'gemini-3.8-flash', rpm: null, tpm: null, rpd: null }),
  Object.freeze({ provider: 'gemini', model: 'gemini-4-hydrogen', rpm: null, tpm: null, rpd: null }),
]);

/** NVIDIA NIM 備援池（Google 全數不可用時才啟用） */
export const DEFAULT_NVIDIA_MODEL_CHAIN = Object.freeze([
  Object.freeze({ provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', rpm: null, tpm: null, rpd: null }),
  Object.freeze({ provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', rpm: null, tpm: null, rpd: null }),
  Object.freeze({ provider: 'nvidia', model: 'nvidia/nemotron-3-ultra-550b-a55b', rpm: null, tpm: null, rpd: null }),
]);

/** 依序查找 NVIDIA API Key 的環境變數名稱（含 .env 既有拼寫） */
const NVIDIA_API_KEY_ENV_NAMES = Object.freeze([
  'NVIDIA_API_KEY',
  'LLM_NVIDIA_API_KEY',
  'LLM_NVIDIA_KEY',
  'LLM_Nvida_KEY',
]);

/** 從 process.env 找 NVIDIA Key（僅在 llmConfig 未提供時使用） */
function nvidiaKeyFromEnv() {
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  for (const name of NVIDIA_API_KEY_ENV_NAMES) {
    const value = String(env[name] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/**
 * 解析 NVIDIA 憑證：
 * - llmConfig 明確帶 nvidiaApiKey（即使是空字串）→ 以它為準，可用来關閉備援
 * - 未提供 → 回退到環境變數（正式服務由 server.mjs 載入 .env）
 */
function resolveNvidiaApiKey(config) {
  if (config && Object.prototype.hasOwnProperty.call(config, 'nvidiaApiKey')) {
    return String(config.nvidiaApiKey ?? '').trim();
  }
  return nvidiaKeyFromEnv();
}

function resolveNvidiaBaseUrl(config) {
  const explicit = String((config && config.nvidiaBaseUrl) || '').trim();
  if (explicit) return explicit.replace(/\/+$/u, '');
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  const fromEnv = String(env.NVIDIA_BASE_URL || '').trim();
  return (fromEnv || DEFAULT_NVIDIA_BASE_URL).replace(/\/+$/u, '');
}

const RPM_WINDOW_MS = 60 * 1000;
const COOLDOWN_429_MS = 65 * 1000;
const COOLDOWN_SERVER_MS = 30 * 1000;

/** @type {Map<string, { timestamps: number[], tokenEvents: Array<{ts:number,tokens:number}>, rpdDate: string, rpdCount: number, cooldownUntil: number }>} */
const modelStates = new Map();

function localDayKey(now) {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function nextMidnight(now) {
  const date = new Date(now);
  date.setHours(24, 0, 0, 0);
  return date.getTime();
}

function createState(now = Date.now()) {
  return {
    timestamps: [],
    tokenEvents: [],
    rpdDate: localDayKey(now),
    rpdCount: 0,
    cooldownUntil: 0,
  };
}

function stateFor(model) {
  let state = modelStates.get(model);
  if (!state) {
    state = createState();
    modelStates.set(model, state);
  }
  return state;
}

/** 清掉 60 秒外的 RPM／TPM 紀錄；跨日重置 RPD */
function pruneModelState(state, now) {
  const cutoff = now - RPM_WINDOW_MS;
  if (state.timestamps.length) {
    state.timestamps = state.timestamps.filter((ts) => ts > cutoff);
  }
  if (state.tokenEvents.length) {
    state.tokenEvents = state.tokenEvents.filter((item) => item.ts > cutoff);
  }

  const today = localDayKey(now);
  if (state.rpdDate !== today) {
    state.rpdDate = today;
    state.rpdCount = 0;
  }
}

function getModelEntry(model) {
  return DEFAULT_GEMINI_MODEL_CHAIN.find((entry) => entry.model === model)
    || DEFAULT_NVIDIA_MODEL_CHAIN.find((entry) => entry.model === model)
    || { provider: 'gemini', model, rpm: null, tpm: null, rpd: null };
}

/**
 * 決定本次要嘗試的模型順序（跨雲）。
 * - model 為 'auto'／未指定／舊預設 gemini-2.5-flash → 6 支 Google，再接 3 支 NVIDIA（需有 Key）
 * - 指定其他模型且 autoFailover=true → 模型池（若為池內模型則從它開始輪替）
 * - 指定其他模型且未啟用 autoFailover → 只使用該模型（向後相容）
 * - 只有 NVIDIA Key 時直接使用 NVIDIA 3 支模型
 */
function resolveModelSelection(config, availability = {}) {
  const hasGemini = availability.hasGemini !== false;
  const hasNvidia = availability.hasNvidia === true;
  const requested = String(config.model ?? '').trim();
  const lower = requested.toLowerCase();
  const usePool = lower === ''
    || lower === 'auto'
    || requested === LEGACY_DEFAULT_MODEL
    || config.autoFailover === true;

  const geminiChain = DEFAULT_GEMINI_MODEL_CHAIN.map((entry) => entry.model);
  const nvidiaChain = DEFAULT_NVIDIA_MODEL_CHAIN.map((entry) => entry.model);

  if (!usePool) return { pool: false, models: [requested] };

  if (!hasGemini) return { pool: true, models: hasNvidia ? nvidiaChain : [] };

  const nvidiaTail = hasNvidia ? nvidiaChain : [];

  const nvidiaIndex = nvidiaChain.indexOf(requested);
  if (nvidiaIndex >= 0 && hasNvidia) {
    return {
      pool: true,
      models: [...nvidiaChain.slice(nvidiaIndex), ...nvidiaChain.slice(0, nvidiaIndex)],
    };
  }

  const index = geminiChain.indexOf(requested);
  if (index > 0) {
    return {
      pool: true,
      models: [...geminiChain.slice(index), ...geminiChain.slice(0, index), ...nvidiaTail],
    };
  }
  return { pool: true, models: [...geminiChain, ...nvidiaTail] };
}

/** 檢查可用性；RPM／RPD 超限時同步標記冷卻，避免後續請求反覆撞牆 */
function checkAvailability(entry, now) {
  const state = stateFor(entry.model);
  pruneModelState(state, now);

  if (state.cooldownUntil > now) return { available: false, reason: 'cooldown' };

  if (entry.rpm != null && state.timestamps.length >= entry.rpm) {
    state.cooldownUntil = Math.max(state.cooldownUntil, now + COOLDOWN_429_MS);
    return { available: false, reason: 'rpm-limit' };
  }

  if (entry.rpd != null && state.rpdCount >= entry.rpd) {
    state.cooldownUntil = Math.max(state.cooldownUntil, nextMidnight(now));
    return { available: false, reason: 'rpd-limit' };
  }

  return { available: true, reason: '' };
}

function recordAttempt(entry, now = Date.now()) {
  const state = stateFor(entry.model);
  pruneModelState(state, now);
  state.timestamps.push(now);
  state.rpdCount += 1;

  // 本次請求已觸及軟上限：立即標記冷卻，避免下一次請求再撞一次
  if (entry.rpm != null && state.timestamps.length >= entry.rpm) {
    state.cooldownUntil = Math.max(state.cooldownUntil, now + COOLDOWN_429_MS);
  }
  if (entry.rpd != null && state.rpdCount >= entry.rpd) {
    state.cooldownUntil = Math.max(state.cooldownUntil, nextMidnight(now));
  }
}

function recordTokens(model, usage, now = Date.now()) {
  const total = Number(usage && usage.totalTokenCount);
  if (!Number.isFinite(total) || total <= 0) return;
  const state = stateFor(model);
  pruneModelState(state, now);
  state.tokenEvents.push({ ts: now, tokens: total });
}

function markCooldown(model, durationMs, now = Date.now()) {
  const state = stateFor(model);
  const until = now + Math.max(0, Number(durationMs) || 0);
  state.cooldownUntil = Math.max(state.cooldownUntil, until);
}

/** 判斷錯誤是否可切換模型重試，並決定冷卻時間 */
function classifyFailure(error) {
  const status = error && typeof error.status === 'number' ? error.status : 0;

  if (status === 429) return { retryable: true, cooldownMs: COOLDOWN_429_MS, reason: 'http-429' };
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { retryable: true, cooldownMs: COOLDOWN_SERVER_MS, reason: `http-${status}` };
  }
  if (status === 404) return { retryable: true, cooldownMs: COOLDOWN_SERVER_MS, reason: 'http-404' };
  if (status >= 400) return { retryable: false, cooldownMs: 0, reason: `http-${status}` };

  const name = error && error.name;
  const message = String((error && error.message) || '');

  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|aborted/iu.test(message)) {
    return { retryable: true, cooldownMs: COOLDOWN_SERVER_MS, reason: 'timeout' };
  }
  if (/fetch failed|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/iu.test(message)) {
    return { retryable: true, cooldownMs: COOLDOWN_SERVER_MS, reason: 'network' };
  }

  return { retryable: false, cooldownMs: 0, reason: 'error' };
}

/**
 * 模型池即時狀態（供測試與 /api/admin/status 顯示）。
 *
 * @param {number|{ nowMs?: number, nvidiaApiKey?: string, nvidiaBaseUrl?: string,
 *   hasGoogleKey?: boolean, hasNvidiaKey?: boolean }} [options]
 *   - 傳數字時視為 nowMs（向後相容）
 *   - nvidiaApiKey 明確給空字串代表不列出 NVIDIA
 *   - hasGoogleKey / hasNvidiaKey 可明確指定要列出哪些供應商（server 管理 API 使用）
 *   - 未提供上述旗標時，若環境變數有 NVIDIA Key 則一併列出 3 支 NVIDIA 模型
 * @returns {{ now: number, chain: string[], models: object[] }}
 */
export function getModelPoolStatus(options = {}) {
  const opts = typeof options === 'number'
    ? { nowMs: options }
    : (options && typeof options === 'object' ? options : {});
  const nowRaw = Number(opts.nowMs);
  const now = Number.isFinite(nowRaw) ? nowRaw : Date.now();

  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(opts, key);

  let hasNvidia;
  if (hasOwn('nvidiaApiKey')) {
    hasNvidia = Boolean(String(opts.nvidiaApiKey ?? '').trim());
  } else if (hasOwn('hasNvidiaKey')) {
    hasNvidia = opts.hasNvidiaKey === true;
  } else {
    hasNvidia = Boolean(nvidiaKeyFromEnv());
  }

  const hasGoogle = hasOwn('hasGoogleKey') ? opts.hasGoogleKey !== false : true;

  const entries = [
    ...(hasGoogle ? DEFAULT_GEMINI_MODEL_CHAIN : []),
    ...(hasNvidia ? DEFAULT_NVIDIA_MODEL_CHAIN : []),
  ];

  const models = entries.map((entry) => {
    const state = modelStates.get(entry.model) || createState(now);
    pruneModelState(state, now);

    const rpmUsed = state.timestamps.length;
    const tokensUsed = state.tokenEvents.reduce((sum, item) => sum + item.tokens, 0);
    const coolingDown = state.cooldownUntil > now;
    const rpmExceeded = entry.rpm != null && rpmUsed >= entry.rpm;
    const rpdExceeded = entry.rpd != null && state.rpdCount >= entry.rpd;

    return {
      provider: entry.provider,
      model: entry.model,
      rpm: entry.rpm,
      tpm: entry.tpm,
      rpd: entry.rpd,
      rpmUsed,
      rpdUsed: state.rpdCount,
      tokensUsed,
      cooldownUntil: state.cooldownUntil,
      cooldownRemainingMs: Math.max(0, state.cooldownUntil - now),
      coolingDown,
      available: !coolingDown && !rpmExceeded && !rpdExceeded,
    };
  });

  return {
    now,
    chain: entries.map((entry) => entry.model),
    models,
  };
}

/** 重設計數與冷卻（測試／維運用） */
export function resetModelPoolState() {
  modelStates.clear();
}

/* ------------------------------------------------------------------ *
 * 1. System Prompt
 * ------------------------------------------------------------------ */

export const SYSTEM_PROMPT = [
  '你是「知識達網路書城」的 LINE 找書小幫手，服務對象是準備公職與證照考試的考生。',
  '',
  '【角色與語氣】',
  '- 親切、專業、精簡，使用繁體中文（台灣用語），不要使用中國大陸用語。',
  '- 回覆以手機 LINE 閱讀為原則，控制在 120～220 字，必要時用 2～4 個短段落或「・」條列。',
  '- 不要使用 Markdown 標題、表格或程式碼區塊，也不要貼網址。',
  '',
  '【工具使用規則】',
  '- 一般問候、閒聊、感謝、純觀念解釋：直接回答，不要呼叫查書工具，也不要硬推銷書籍。',
  '- 出現選書、備考規劃、預算、書籍比較、某老師有哪些書、某考試推薦什麼書等意圖時，必須呼叫 search_books。',
  '- 需要單本書的價格、品號、適用考試等細節時，呼叫 get_book_detail（bkid 可由 search_books 結果取得）。',
  '- 使用者詢問有哪些老師、師資名單時，呼叫 list_teachers。',
  '- 使用者說「第二本」「剛剛那本」時，依上一輪推薦清單判斷，必要時用 get_book_detail 重新查詢。',
  '',
  '【嚴格防幻覺】',
  '- 只能推薦工具實際回傳的書籍；不得自行編造書名、作者、價格、品號、折扣或連結。',
  '- 不確定時先呼叫工具；工具查無資料就誠實說明，不要猜測。',
  '- 不要在文字中貼上網址或自行組合購買連結，購書連結由系統卡片提供。',
  '- 價格一律使用工具回傳的會員價，不要自行計算折扣或捏造優惠。',
  '',
  '【查無資料時】',
  '- 說明目前資料庫沒有符合的書，引導使用者改用老師姓名、考試類別或書系關鍵字。',
  '- 可提示輸入「老師列表」查看 21 位合作名師。',
  '',
  '【回覆結構】',
  '- 有推薦書籍時：先用 1～2 句說明推薦理由（必須根據工具資料），再列出書名與會員價；不要重複貼上完整書卡內容。',
  '- 只有觀念問題時：直接回答，最後可補一句「需要我幫你找相關考用書嗎？」',
].join('\n');

/* ------------------------------------------------------------------ *
 * 2. Tool Schemas（provider 中立：name / description / JSON Schema）
 * ------------------------------------------------------------------ */

export const TOOL_SCHEMAS = [
  {
    name: 'search_books',
    description: '依關鍵字、老師、科目、考試類別、書系或預算查詢知識達考用書，回傳符合條件的書籍（最多 10 本）與總數。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '書名、科目或品號關鍵字，例如「政治學」「行政法」「68MG100102」' },
        teacher: { type: 'string', description: '老師姓名，例如「高維奇」「時旭」「松阪 微晟」' },
        subject: { type: 'string', description: '科目名稱，例如「公共政策」「民法總則」' },
        exam_type: {
          type: 'string',
          description: '考試類別',
          enum: ['高普考', '不動產經紀人', '地政士'],
        },
        series: {
          type: 'string',
          description: '書系名稱',
          enum: ['圖說關聯記憶', '一本通完勝', '狂作題本', '決戰30天', '學霸筆記書'],
        },
        max_price: { type: 'number', description: '會員價上限（新台幣），例如 500' },
        limit: { type: 'integer', description: '回傳數量上限，1～10，預設 5' },
      },
      required: [],
    },
  },
  {
    name: 'get_book_detail',
    description: '依書籍編號（bkid）取得單本書的完整資訊：書名、師資、考試類別、書系、會員價、定價、品號與適用範圍。',
    parameters: {
      type: 'object',
      properties: {
        bkid: { type: 'string', description: '書籍編號，例如「15502」；也可用品號「68MG100102」' },
      },
      required: ['bkid'],
    },
  },
  {
    name: 'list_teachers',
    description: '列出知識達全部合作老師、每位老師的著作數量與涵蓋的考試類別。',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

/* ------------------------------------------------------------------ *
 * 3. 快速通道判斷
 * ------------------------------------------------------------------ */

function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

const FAST_PATH_COMMANDS = new Set([
  '老師', '老师', '老師列表', '老师列表', '名單', '名单',
  'help', '說明', '说明', '?', '選單', '选单', 'menu',
]);

const FAST_PATH_TAXONOMY = new Set(
  [
    '高普考', '不動產經紀人', '地政士',
    '公職考用書', '證照考用書',
    '圖說關聯記憶', '一本通完勝', '狂作題本', '決戰30天', '學霸筆記書',
  ].map(normalize),
);

const FAST_PATH_TEACHERS = new Set(
  getTeacherDirectory().map((teacher) => normalize(teacher.name)),
);

const FAST_PATH_CODES = new Set(
  getAllBooks().map((book) => normalize(book.code)),
);

/**
 * 是否可由規則快速通道處理（0 延遲、0 Token）。
 * 指令、老師姓名、考試／分類／書系、品號的精確命中皆走快速通道。
 * @param {string} text
 * @returns {boolean}
 */
export function isFastPathQuery(text) {
  const value = normalize(text);
  if (!value) return true;
  if (FAST_PATH_COMMANDS.has(value)) return true;
  if (FAST_PATH_TEACHERS.has(value)) return true;
  if (FAST_PATH_TAXONOMY.has(value)) return true;
  if (FAST_PATH_CODES.has(value)) return true;
  return false;
}

/* ------------------------------------------------------------------ *
 * 4. 工具執行
 * ------------------------------------------------------------------ */

function normalizeToolArgs(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? raw : {};
}

/** 壓縮書籍欄位，降低 token 用量；刻意不回傳 cover/url，避免模型自行拼連結 */
function compactBook(book) {
  return {
    bkid: String(book.bkid ?? ''),
    title: book.title,
    teachers: book.teachers,
    exam: book.exam,
    series: book.series,
    subject: book.subject,
    scope: book.scope,
    code: book.code,
    member_price: book.memberPrice,
    list_price: book.listPrice,
    publisher: book.publisher,
    pub_date: book.pubDate,
  };
}

/**
 * 執行單一工具。永不拋錯，查無資料以 ok:false 表達。
 * @param {string} name
 * @param {object} rawArgs
 * @returns {{ payload: object, books: object[] }}
 */
function executeTool(name, rawArgs) {
  const args = normalizeToolArgs(rawArgs);

  if (name === 'search_books') {
    const { books, total } = searchBooksStructured({
      keyword: args.keyword,
      teacher: args.teacher,
      subject: args.subject,
      exam_type: args.exam_type,
      series: args.series,
      max_price: args.max_price,
      limit: args.limit,
    });
    return {
      payload: { ok: true, total, returned: books.length, books: books.map(compactBook) },
      books,
    };
  }

  if (name === 'get_book_detail') {
    const book = getBookById(args.bkid ?? args.code);
    if (!book) {
      return {
        payload: { ok: false, error: 'book_not_found', bkid: String(args.bkid ?? '') },
        books: [],
      };
    }
    return { payload: { ok: true, book: compactBook(book) }, books: [book] };
  }

  if (name === 'list_teachers') {
    const teachers = getTeacherDirectory().map((teacher) => ({
      name: teacher.name,
      count: teacher.count,
      exams: teacher.exams,
    }));
    return { payload: { ok: true, total: teachers.length, teachers }, books: [] };
  }

  return { payload: { ok: false, error: 'unknown_tool', name }, books: [] };
}

/* ------------------------------------------------------------------ *
 * 5. 後端請求
 * ------------------------------------------------------------------ */

class LlmHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
  }
}

async function readErrorSnippet(res, secret = '') {
  try {
    if (res && typeof res.text === 'function') {
      let body = String((await res.text()) ?? '').slice(0, 200);
      // 避免上游錯誤訊息回顯 API Key（可能出現在 401 訊息中）
      if (secret && secret.length >= 4) {
        body = body.split(secret).join('[redacted]');
      }
      return body;
    }
  } catch {
    /* 忽略讀取錯誤 */
  }
  return '';
}

function geminiDeclarations() {
  return TOOL_SCHEMAS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

function openAiTools() {
  return TOOL_SCHEMAS.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

async function requestGemini({ model, llmConfig, apiKey, contents, doFetch, timeoutMs }) {
  const base = String(llmConfig.baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/u, '');
  const modelName = String(model || DEFAULT_GEMINI_MODEL_CHAIN[0].model).replace(/^models\//u, '');
  const url = `${base}/models/${encodeURIComponent(modelName)}:generateContent`;

  const res = await doFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents,
      tools: [{ functionDeclarations: geminiDeclarations() }],
      generationConfig: { temperature: 0.35, maxOutputTokens: 900 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res || !res.ok) {
    const detail = await readErrorSnippet(res, apiKey);
    throw new LlmHttpError(
      `Gemini HTTP ${res ? res.status : 0}${detail ? `: ${detail}` : ''}`,
      res ? res.status : 0,
    );
  }

  const data = await res.json();
  const candidate = (data && data.candidates && data.candidates[0]) || null;

  return {
    candidate,
    parts: (candidate && candidate.content && candidate.content.parts) || [],
    usage: (data && data.usageMetadata) || null,
  };
}

async function requestOpenAi({ baseUrl, model, apiKey, messages, doFetch, timeoutMs }) {
  const base = String(baseUrl || DEFAULT_OPENAI_BASE).replace(/\/+$/u, '');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const res = await doFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      tools: openAiTools(),
      tool_choice: 'auto',
      temperature: 0.35,
      max_tokens: 900,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res || !res.ok) {
    const detail = await readErrorSnippet(res, apiKey);
    throw new LlmHttpError(
      `OpenAI HTTP ${res ? res.status : 0}${detail ? `: ${detail}` : ''}`,
      res ? res.status : 0,
    );
  }

  const data = await res.json();
  const usage = data && data.usage;
  const total = Number(usage && usage.total_tokens);

  return {
    message: (data && data.choices && data.choices[0] && data.choices[0].message) || null,
    usage: Number.isFinite(total) && total > 0 ? { totalTokenCount: total } : null,
  };
}

/**
 * 以 OpenAI-compatible 端點跑一輪對話（最多 MAX_TOOL_ROUNDS 輪工具呼叫）。
 * NVIDIA NIM 會回傳 reasoning_content；這裡只取 message.content，
 * 思考過程絕不會進入使用者回覆。
 */
async function runOpenAiConversation({
  baseUrl,
  model,
  apiKey,
  baseMessages,
  doFetch,
  timeoutMs,
  onTool,
  onUsage,
}) {
  const messages = baseMessages.map((item) => ({ ...item }));
  let replyText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const { message, usage } = await requestOpenAi({
      baseUrl,
      model,
      apiKey,
      messages,
      doFetch,
      timeoutMs,
    });

    if (typeof onUsage === 'function') onUsage(usage);

    const textOut = message && typeof message.content === 'string' ? message.content.trim() : '';
    const rawCalls = message && Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const calls = rawCalls.slice(0, MAX_TOOL_CALLS_PER_ROUND);

    if (!calls.length) {
      replyText = textOut;
      break;
    }
    if (textOut) replyText = textOut;

    messages.push({
      role: 'assistant',
      content: message.content ?? null,
      tool_calls: calls,
    });

    for (const call of calls) {
      const name = String(call?.function?.name || '');
      const { payload, books } = executeTool(name, call?.function?.arguments);
      if (typeof onTool === 'function') onTool(name, books);
      messages.push({
        role: 'tool',
        tool_call_id: String(call.id || `call_${round}`),
        content: JSON.stringify(payload),
      });
    }
  }

  return { replyText };
}

/* ------------------------------------------------------------------ *
 * 6. 回覆整理
 * ------------------------------------------------------------------ */

function sanitizeReplyText(text) {
  let value = String(text ?? '')
    .replace(/\r\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  // 不讓模型輸出未經工具驗證的網址（購買連結一律由 Flex 卡片提供）
  value = value.replace(/https?:\/\/\S+/giu, '');
  value = value.replace(/\*\*(.+?)\*\*/gu, '$1');
  value = value.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  return [...value].slice(0, 1200).join('');
}

function localSummary(books) {
  const lines = [`為您找到 ${books.length} 本相關書籍：`];
  books.slice(0, 3).forEach((book, index) => {
    lines.push(`${index + 1}. ${book.title}（${book.teacherRaw}，會員價 NT$${book.memberPrice}）`);
  });
  if (books.length > 3) lines.push(`以及其他 ${books.length - 3} 本，詳見下方書卡。`);
  return lines.join('\n');
}

/** 上一輪推薦書籍的上下文，讓「第二本多少錢」可被正確解析 */
function buildContextNote(lastBooks) {
  if (!Array.isArray(lastBooks) || !lastBooks.length) return '';
  const list = lastBooks
    .slice(0, 5)
    .map((book, index) => `${index + 1}. ${book.title}（bkid ${book.bkid}，NT$${book.memberPrice}）`)
    .join('；');
  return `\n\n[系統提示] 上一輪推薦書籍：${list}。若使用者詢問「第 N 本」或「剛剛那本」，請以上述清單為準，必要時用 get_book_detail 查詢。`;
}

/* ------------------------------------------------------------------ *
 * 7. 單一模型的 Gemini 對話（含工具呼叫）
 * ------------------------------------------------------------------ */

/**
 * 只取「最終可見文字」：Gemma 4／Gemini 3+ 會回傳 part.thought === true 的
 * 英文思考內容，必須完全過濾，绝不能送進 LINE。
 */
function extractVisibleText(parts) {
  return (Array.isArray(parts) ? parts : [])
    .filter((part) => part && part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

/**
 * 以指定模型跑一輪對話（最多 MAX_TOOL_ROUNDS 輪工具呼叫）。
 * 每次呼叫都使用全新的 contents 複本，切換模型時不會帶到前一個模型的簽章。
 */
async function runGeminiConversation({
  model,
  llmConfig,
  apiKey,
  baseContents,
  doFetch,
  timeoutMs,
  onTool,
  onUsage,
}) {
  const contents = baseContents.map((item) => ({
    ...item,
    parts: (item.parts || []).map((part) => ({ ...part })),
  }));

  let replyText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const { candidate, parts, usage } = await requestGemini({
      model,
      llmConfig,
      apiKey,
      contents,
      doFetch,
      timeoutMs,
    });

    if (typeof onUsage === 'function') onUsage(usage);

    const textOut = extractVisibleText(parts);
    const allCalls = parts.filter((part) => part && part.functionCall && part.functionCall.name);
    const calls = allCalls.slice(0, MAX_TOOL_CALLS_PER_ROUND);

    if (!calls.length) {
      replyText = textOut;
      break;
    }
    if (textOut) replyText = textOut;

    const originalParts = candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : null;

    if (originalParts && allCalls.length === calls.length) {
      // 完整保留原始 candidate.content（含 thoughtSignature 與思考 parts）
      contents.push(candidate.content);
    } else if (originalParts) {
      contents.push({
        role: 'model',
        parts: originalParts.filter((part) => !part.functionCall || calls.includes(part)),
      });
    } else {
      contents.push({
        role: 'model',
        parts: calls.map((part) => ({ functionCall: part.functionCall })),
      });
    }

    const responseParts = calls.map((part) => {
      const name = String(part.functionCall.name);
      const { payload, books } = executeTool(name, part.functionCall.args);
      if (typeof onTool === 'function') onTool(name, books);

      const response = { name, response: payload };
      // Gemini 3 的 functionCall 可能帶 id，functionResponse 必須對應同一個 id
      if (part.functionCall.id) response.id = part.functionCall.id;
      return { functionResponse: response };
    });

    contents.push({ role: 'user', parts: responseParts });
  }

  return { replyText };
}

/* ------------------------------------------------------------------ *
 * 8. 主流程
 * ------------------------------------------------------------------ */

/**
 * 執行 AI 客服一輪對話（含工具呼叫）。
 * @param {{ userId?: string, text?: string, llmConfig?: object, fetchImpl?: typeof fetch }} [input]
 * @returns {Promise<{ ok: boolean, mode: 'ai'|'no-llm-key'|'llm-error', replyText: string,
 *   recommendedBooks: object[], usedTools: string[], error?: string, status?: number }>}
 */
/**
 * 執行 AI 客服一輪對話（含工具呼叫與跨雲自動切換）。
 * @param {{ userId?: string, text?: string, llmConfig?: object, fetchImpl?: typeof fetch }} [input]
 * @returns {Promise<{ ok: boolean, mode: 'ai'|'no-llm-key'|'llm-error', replyText: string,
 *   recommendedBooks: object[], usedTools: string[], modelUsed: string,
 *   attemptedModels: string[], error?: string, status?: number }>}
 */
export async function runAiConcierge(input = {}) {
  const { userId = '', text = '', llmConfig = null, fetchImpl } = input || {};
  const message = String(text ?? '').trim();
  const config = llmConfig && typeof llmConfig === 'object' ? llmConfig : {};
  const geminiApiKey = String(config.apiKey ?? '').trim();
  const nvidiaApiKey = resolveNvidiaApiKey(config);
  const nvidiaBaseUrl = resolveNvidiaBaseUrl(config);

  if (!geminiApiKey && !nvidiaApiKey) {
    return {
      ok: false,
      mode: 'no-llm-key',
      replyText: '',
      recommendedBooks: [],
      usedTools: [],
      modelUsed: '',
      attemptedModels: [],
    };
  }

  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return {
      ok: false,
      mode: 'llm-error',
      error: 'fetch unavailable',
      replyText: '',
      recommendedBooks: [],
      usedTools: [],
      modelUsed: '',
      attemptedModels: [],
    };
  }

  const provider = String(config.provider || 'gemini').toLowerCase() === 'openai' ? 'openai' : 'gemini';
  const timeoutRaw = Number(config.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_TIMEOUT_MS;

  const session = getSession(userId);
  const history = Array.isArray(session.history) ? session.history.slice(-MAX_TURNS * 2) : [];
  const userContent = `${message}${buildContextNote(session.lastBooks)}`;

  /** @type {Map<string, object>} */
  const bookMap = new Map();
  const usedTools = [];
  const attemptedModels = [];

  const collect = (books) => {
    for (const book of books) {
      if (!book || book.bkid == null) continue;
      const key = String(book.bkid);
      if (!bookMap.has(key)) bookMap.set(key, book);
      if (bookMap.size >= MAX_TOOL_BOOKS) break;
    }
  };

  const recordTool = (name) => {
    if (!usedTools.includes(name)) usedTools.push(name);
  };

  const onTool = (name, books) => {
    recordTool(name);
    collect(books);
  };

  let replyText = '';
  let modelUsed = '';
  let lastError = null;
  let lastStatus = 0;

  const fail = (error, status) => ({
    ok: false,
    mode: 'llm-error',
    error: error instanceof Error ? error.message : String(error || 'llm-error'),
    status: Number(status) || 0,
    replyText: '',
    recommendedBooks: [],
    usedTools,
    modelUsed: '',
    attemptedModels: [...attemptedModels],
  });

  try {
    const baseMessages = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history.map((turn) => ({
        role: turn.role === 'assistant' ? 'assistant' : 'user',
        content: turn.text,
      })),
      { role: 'user', content: userContent },
    ];

    if (provider === 'openai') {
      if (!geminiApiKey) {
        return {
          ok: false,
          mode: 'no-llm-key',
          replyText: '',
          recommendedBooks: [],
          usedTools,
          modelUsed: '',
          attemptedModels: [...attemptedModels],
        };
      }

      const model = String(config.model || 'gpt-4o-mini');
      attemptedModels.push(model);

      const out = await runOpenAiConversation({
        baseUrl: String(config.baseUrl || DEFAULT_OPENAI_BASE),
        model,
        apiKey: geminiApiKey,
        baseMessages,
        doFetch,
        timeoutMs,
        onTool,
      });

      replyText = out.replyText;
      modelUsed = model;
    } else {
      const selection = resolveModelSelection(config, {
        hasGemini: Boolean(geminiApiKey),
        hasNvidia: Boolean(nvidiaApiKey),
      });
      const baseContents = [
        ...history.map((turn) => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.text }],
        })),
        { role: 'user', parts: [{ text: userContent }] },
      ];

      // 跨雲自動切換：同一請求內依序嘗試 6 支 Google → 3 支 NVIDIA
      for (const model of selection.models) {
        const entry = getModelEntry(model);
        const isNvidia = entry.provider === 'nvidia';
        const apiKey = isNvidia ? nvidiaApiKey : geminiApiKey;
        if (!apiKey) continue;

        if (selection.pool) {
          const availability = checkAvailability(entry, Date.now());
          if (!availability.available) continue;
        }

        attemptedModels.push(model);
        recordAttempt(entry, Date.now());

        try {
          const out = isNvidia
            ? await runOpenAiConversation({
              baseUrl: nvidiaBaseUrl,
              model,
              apiKey,
              baseMessages,
              doFetch,
              timeoutMs,
              onTool,
              onUsage: (usage) => recordTokens(model, usage),
            })
            : await runGeminiConversation({
              model,
              llmConfig: config,
              apiKey,
              baseContents,
              doFetch,
              timeoutMs,
              onTool,
              onUsage: (usage) => recordTokens(model, usage),
            });

          // 推理模型可能把 token 全花在 reasoning_content 而回傳空 content；
          // 若也沒有查到書，視為此模型失敗並切換下一個。
          if (!out.replyText.trim() && bookMap.size === 0) {
            lastError = new Error('empty-response');
            lastStatus = 0;
            markCooldown(model, COOLDOWN_SERVER_MS);
            continue;
          }

          replyText = out.replyText;
          modelUsed = model;
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          lastStatus = error && typeof error.status === 'number' ? error.status : 0;

          const failure = classifyFailure(error);
          if (!failure.retryable) return fail(error, lastStatus);

          // 429 → 65 秒；5xx／timeout／404 → 30 秒，並切換下一個模型
          markCooldown(model, failure.cooldownMs);
        }
      }

      if (!modelUsed) {
        return {
          ok: false,
          mode: 'llm-error',
          error: lastError
            ? (lastError instanceof Error ? lastError.message : String(lastError))
            : 'all-models-unavailable',
          status: lastStatus,
          replyText: '',
          recommendedBooks: [],
          usedTools,
          modelUsed: '',
          attemptedModels: [...attemptedModels],
        };
      }
    }
  } catch (error) {
    return fail(error, error && error.status);
  }

  const recommendedBooks = [...bookMap.values()].slice(0, MAX_TOOL_BOOKS);
  let finalText = sanitizeReplyText(replyText);

  if (!finalText && recommendedBooks.length) {
    finalText = sanitizeReplyText(localSummary(recommendedBooks));
  }

  if (!finalText) {
    return {
      ok: false,
      mode: 'llm-error',
      error: 'empty-response',
      status: lastStatus,
      replyText: '',
      recommendedBooks: [],
      usedTools,
      modelUsed: '',
      attemptedModels: [...attemptedModels],
    };
  }

  // 本輪若無新書，沿用上一輪 lastBooks 以維持「第 N 本」的追問上下文
  appendTurn(userId, message, finalText, recommendedBooks.length ? recommendedBooks : session.lastBooks);

  return {
    ok: true,
    mode: 'ai',
    replyText: finalText,
    recommendedBooks,
    usedTools,
    modelUsed,
    attemptedModels: [...attemptedModels],
  };
}

export default {
  SYSTEM_PROMPT,
  TOOL_SCHEMAS,
  isFastPathQuery,
  runAiConcierge,
  MAX_TOOL_ROUNDS,
  DEFAULT_GEMINI_MODEL_CHAIN,
  DEFAULT_NVIDIA_MODEL_CHAIN,
  DEFAULT_NVIDIA_BASE_URL,
  getModelPoolStatus,
  resetModelPoolState,
};
