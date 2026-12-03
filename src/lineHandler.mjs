/**
 * src/lineHandler.mjs
 * LINE Messaging API：簽章驗證、回覆訊息建構（Flex Carousel / Quick Reply）、Reply API 呼叫
 *
 * 零外部套件，僅使用 Node.js 內建模組。
 * 契約來源：ARCHITECTURE.md §2.2
 */

import crypto from 'node:crypto';
import { getTeacherDirectory, searchBooks } from './bookSearch.mjs';
import { isFastPathQuery, runAiConcierge } from './aiConcierge.mjs';
import { recordChatLog } from './chatLog.mjs';

const LINE_REPLY_ENDPOINT = 'https://api.line.me/v2/bot/message/reply';
const LINE_LOADING_ENDPOINT = 'https://api.line.me/v2/bot/chat/loading/start';
const LINE_REPLY_TIMEOUT_MS = 8000;
const LINE_LOADING_TIMEOUT_MS = 3000;

/** LINE 規格硬性上限 */
const MAX_MESSAGES = 5;
const MAX_CAROUSEL_BUBBLES = 10;
const MAX_QUICK_REPLY_ITEMS = 13;
const MAX_QUICK_REPLY_LABEL = 20;
const MAX_ALT_TEXT = 400;
const MAX_TEXT_MESSAGE = 5000;

/** 指令關鍵字（正規化後完全相符即視為指令） */
const COMMAND_WORDS = new Set([
  '老師', '老师', '老師列表', '老师列表', '名單', '名单',
  'help', '說明', '说明', '?', '？', '選單', '选单', 'menu',
]);

/** 依字元（而非 UTF-16 code unit）截斷，避免切壞 emoji */
function clip(value, max) {
  const chars = [...String(value ?? '')];
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
}

/** 正規化：去空白、統一全半形、轉小寫 */
function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

/* ------------------------------------------------------------------ *
 * 1. 簽章
 * ------------------------------------------------------------------ */

/**
 * 計算 LINE Channel Secret 的 HMAC-SHA256 Base64 簽章。
 * @param {Buffer|string} rawBody
 * @param {string} channelSecret
 * @returns {string}
 */
export function computeLineSignature(rawBody, channelSecret) {
  return crypto
    .createHmac('sha256', String(channelSecret ?? ''))
    .update(rawBody ?? Buffer.alloc(0))
    .digest('base64');
}

/**
 * 驗證 x-line-signature。
 * @param {Buffer|string} rawBody
 * @param {string|undefined} signatureHeader
 * @param {string} channelSecret
 * @returns {boolean}
 */
export function verifyLineSignature(rawBody, signatureHeader, channelSecret) {
  if (!signatureHeader || !channelSecret) return false;

  const expected = computeLineSignature(rawBody, channelSecret);
  const provided = String(signatureHeader).trim();
  if (!provided) return false;

  const expectedBuffer = Buffer.from(expected, 'utf8');
  const providedBuffer = Buffer.from(provided, 'utf8');

  // 長度不同時 timingSafeEqual 會丟 RangeError，必須先比對 byte length
  if (expectedBuffer.length !== providedBuffer.length) return false;

  return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

/* ------------------------------------------------------------------ *
 * 2. Quick Reply
 * ------------------------------------------------------------------ */

/**
 * 建立 quickReply 物件（最多 13 項、label 最多 20 字元）。
 * @param {string[]} labels
 * @returns {{ items: Array<object> } | undefined}
 */
function buildQuickReply(labels) {
  const items = [];
  const seen = new Set();

  for (const rawLabel of labels) {
    const text = String(rawLabel ?? '').trim();
    if (!text) continue;

    const label = clip(text, MAX_QUICK_REPLY_LABEL);
    if (seen.has(label)) continue;
    seen.add(label);

    items.push({
      type: 'action',
      action: { type: 'message', label, text },
    });

    if (items.length >= MAX_QUICK_REPLY_ITEMS) break;
  }

  return items.length ? { items } : undefined;
}

/** 熱門老師 + 常用指令的 Quick Reply 標籤 */
function popularQuickReplyLabels(extra = []) {
  const popular = getTeacherDirectory()
    .slice(0, 4)
    .map((teacher) => teacher.name);
  return [...popular, ...extra, '老師列表'];
}

/* ------------------------------------------------------------------ *
 * 3. UTM 追蹤參數
 * ------------------------------------------------------------------ */

/**
 * 安全附加 UTM 參數（保留原始 query，例如 ?BKID=15502）。
 * 僅接受 http/https 絕對網址；無法解析或非 http(s) 時回傳空字串。
 * @param {string} url
 * @param {{ source?: string, medium?: string }} [options]
 * @returns {string}
 */
export function appendUtmParams(url, options = {}) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';

  const source = String(options.source ?? 'line_bot').trim() || 'line_bot';
  const medium = String(options.medium ?? 'quick_menu').trim() || 'quick_menu';

  parsed.searchParams.set('utm_source', source);
  parsed.searchParams.set('utm_medium', medium);

  return parsed.href;
}

/* ------------------------------------------------------------------ *
 * 4. Flex Message
 * ------------------------------------------------------------------ */

/**
 * 建立單本書籍的 Flex Bubble。
 * @param {object} book
 * @param {string} [utmMedium] 購買連結的 utm_medium（quick_menu / ai_chat）
 * @returns {object}
 */
function buildBookBubble(book, utmMedium = 'quick_menu') {
  const tags = [book.category, book.exam, book.series].filter(Boolean).join('｜');
  const purchaseUrl = appendUtmParams(book.url, { medium: utmMedium }) || book.url;

  return {
    type: 'bubble',
    hero: {
      type: 'image',
      url: book.cover,
      size: 'full',
      aspectRatio: '3:4',
      aspectMode: 'cover',
      action: { type: 'uri', label: '查看書籍', uri: purchaseUrl },
    },
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      contents: [
        { type: 'text', text: tags, size: 'xs', color: '#8C8C8C', wrap: true },
        { type: 'text', text: book.title, weight: 'bold', size: 'md', wrap: true, margin: 'sm' },
        { type: 'text', text: '👤 師資', size: 'xs', color: '#8C8C8C', margin: 'md' },
        { type: 'text', text: book.teacherRaw, size: 'sm', wrap: true },
        {
          type: 'text',
          text: `出版：${book.publisher}　品號：${book.code}`,
          size: 'xs',
          color: '#8C8C8C',
          wrap: true,
          margin: 'md',
        },
        {
          type: 'text',
          text: `會員價 NT$${book.memberPrice}`,
          size: 'sm',
          weight: 'bold',
          color: '#D0021B',
          margin: 'md',
        },
        {
          type: 'text',
          text: `定價 NT$${book.listPrice}`,
          size: 'xs',
          color: '#8C8C8C',
          decoration: 'line-through',
        },
      ],
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      contents: [
        {
          type: 'button',
          style: 'primary',
          action: { type: 'uri', label: '前往購課館', uri: purchaseUrl },
        },
        {
          type: 'button',
          style: 'secondary',
          action: { type: 'message', label: '同師資著作', text: book.teacherRaw },
        },
      ],
    },
  };
}

/** 建立書籍輪播 Flex Message（bubble 上限 10） */
function buildBookCarousel(books, queryText, utmMedium = 'quick_menu') {
  const bubbles = books.slice(0, MAX_CAROUSEL_BUBBLES)
    .map((book) => buildBookBubble(book, utmMedium));
  const titles = books.map((book) => book.title).join('、');
  const altText = clip(`知識達好書推薦｜${queryText}｜${titles}`, MAX_ALT_TEXT);

  return {
    type: 'flex',
    altText,
    contents: { type: 'carousel', contents: bubbles },
  };
}

/* ------------------------------------------------------------------ *
 * 4. 訊息內容
 * ------------------------------------------------------------------ */

function welcomeText() {
  return [
    '👋 歡迎加入知識達！',
    '',
    '我是找書小幫手 📚',
    '直接輸入「老師姓名」就能找到該老師的著作，',
    '例如：高維奇、時旭、童律師、松阪 微晟。',
    '',
    '也可以輸入考試類別：高普考、不動產經紀人、地政士。',
    '輸入「老師列表」可查看全部師資名單。',
  ].join('\n');
}

function teacherListText() {
  const directory = getTeacherDirectory();
  const lines = [`📚 知識達師資名單（共 ${directory.length} 位）`, ''];

  directory.forEach((teacher, index) => {
    const exams = teacher.exams.length ? `｜${teacher.exams.join('、')}` : '';
    lines.push(`${index + 1}. ${teacher.name}（${teacher.count} 本）${exams}`);
  });

  lines.push('', '輸入老師姓名即可查詢著作 ✍️');
  return clip(lines.join('\n'), MAX_TEXT_MESSAGE);
}

function notFoundText(queryText) {
  return [
    `😅 找不到「${queryText}」相關的書籍`,
    '',
    '可以試試：',
    '・老師姓名：高維奇、時旭、童律師、松阪 微晟',
    '・考試類別：高普考、不動產經紀人、地政士',
    '・系列名稱：圖說關聯記憶、狂作題本、決戰30天',
    '',
    '或輸入「老師列表」查看完整師資。',
  ].join('\n');
}

function summaryText(queryText, result) {
  const lines = [`📚 為您找到 ${result.total} 本相關好書`];
  if (result.matchedTeacher) lines.push(`👤 師資：${result.matchedTeacher}`);
  lines.push(`🔍 查詢：${queryText || '全部書籍'}`);
  lines.push('', '點擊下方卡片查看書籍詳情 👇');
  return clip(lines.join('\n'), MAX_TEXT_MESSAGE);
}

/* ------------------------------------------------------------------ *
 * 5. 輸入 → 訊息
 * ------------------------------------------------------------------ */

function isCommandWord(text) {
  const value = normalize(text);
  if (!value) return false;
  if (COMMAND_WORDS.has(value)) return true;
  return /老師列表|老师列表|名單|名单|選單|选单/.test(value);
}

/** 從 postback data 取出查詢字串（支援 teacher= / q= / text= 與 URL encoded） */
function parsePostbackData(data) {
  const raw = String(data ?? '').trim();
  if (!raw) return '';

  try {
    const params = new URLSearchParams(raw);
    for (const key of ['teacher', 'q', 'text', 'query', 'keyword']) {
      const value = params.get(key);
      if (value) return value.trim();
    }
  } catch {
    /* 非 query string 格式，直接使用原始字串 */
  }

  return raw;
}

/**
 * 依輸入建構 LINE 回覆訊息。
 * @param {{ text?: string, eventType?: string, postbackData?: string } | string} input
 * @returns {{ messages: Array<object>, matched: object }}
 */
export function buildReplyMessagesForInput(input) {
  const payload = typeof input === 'string' ? { text: input } : (input || {});
  const eventType = String(payload.eventType ?? '').toLowerCase();

  // 加入好友：歡迎訊息
  if (eventType === 'follow') {
    const message = {
      type: 'text',
      text: welcomeText(),
      quickReply: buildQuickReply(popularQuickReplyLabels()),
    };
    return {
      messages: [message].slice(0, MAX_MESSAGES),
      matched: { type: 'follow', query: '', matchedTeacher: null, total: 0, books: [] },
    };
  }

  const queryText = String(
    payload.text != null ? payload.text : parsePostbackData(payload.postbackData),
  ).trim();

  // 指令：老師名單
  if (!queryText || isCommandWord(queryText)) {
    const message = {
      type: 'text',
      text: teacherListText(),
      quickReply: buildQuickReply(popularQuickReplyLabels()),
    };
    return {
      messages: [message].slice(0, MAX_MESSAGES),
      matched: {
        type: 'command',
        query: queryText,
        matchedTeacher: null,
        total: getTeacherDirectory().length,
        books: [],
      },
    };
  }

  const result = searchBooks(queryText);

  // 查無資料
  if (result.total === 0) {
    const message = {
      type: 'text',
      text: notFoundText(queryText),
      quickReply: buildQuickReply(popularQuickReplyLabels()),
    };
    return {
      messages: [message].slice(0, MAX_MESSAGES),
      matched: { type: 'not_found', ...result },
    };
  }

  // 查到資料：摘要文字 + Flex 輪播（最後一則帶 Quick Reply）
  const carousel = buildBookCarousel(result.books, queryText);
  carousel.quickReply = buildQuickReply(
    popularQuickReplyLabels(result.matchedTeacher ? [result.matchedTeacher] : []),
  );

  const summary = { type: 'text', text: summaryText(queryText, result) };

  return {
    messages: [summary, carousel].slice(0, MAX_MESSAGES),
    matched: { type: 'search', ...result },
  };
}

/* ------------------------------------------------------------------ *
 * 6. Loading Animation
 * ------------------------------------------------------------------ */

/**
 * 顯示 LINE「正在輸入」載入動畫。
 * 僅在具備 chatId 與 channelAccessToken 時發送；任何失敗都只忽略，不中斷主流程。
 * @param {string} chatId LINE userId
 * @param {{ channelAccessToken?: string, loadingSeconds?: number, fetchImpl?: typeof fetch, dryRun?: boolean }} [options]
 * @returns {Promise<boolean>} 是否成功送出
 */
export async function sendLoadingAnimation(chatId, options = {}) {
  const id = String(chatId ?? '').trim();
  const token = options.channelAccessToken;
  const doFetch = options.fetchImpl || globalThis.fetch;

  if (!id || !token || options.dryRun === true || typeof doFetch !== 'function') return false;

  const requested = Number(options.loadingSeconds);
  const loadingSeconds = Number.isFinite(requested)
    ? Math.min(60, Math.max(5, Math.floor(requested)))
    : 15;

  try {
    const res = await doFetch(LINE_LOADING_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ chatId: id, loadingSeconds }),
      signal: AbortSignal.timeout(LINE_LOADING_TIMEOUT_MS),
    });
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 7. 混合路由（快速通道 + LLM）
 * ------------------------------------------------------------------ */

/**
 * 混合路由：指令／老師／考試／書系／品號走規則快速通道，其餘自然語言交給 LLM。
 * @param {{ text?: string, eventType?: string, postbackData?: string, userId?: string,
 *           llmConfig?: object, fetchImpl?: typeof fetch }} [input]
 * @returns {Promise<{ messages: object[], matched: object, route: 'fast-path'|'ai'|'fallback',
 *   mode: string, usedTools: string[], modelUsed: string, attemptedModels: string[] }>}
 */
export async function buildHybridReplyMessages(input = {}) {
  const payload = input && typeof input === 'object' ? input : {};
  const eventType = String(payload.eventType ?? '').toLowerCase();
  const text = String(payload.text ?? '').trim();

  const fastPath = () => {
    const built = buildReplyMessagesForInput({
      text: payload.text,
      eventType,
      postbackData: payload.postbackData,
    });
    return {
      ...built,
      route: 'fast-path',
      mode: 'fast-path',
      usedTools: [],
      modelUsed: '',
      attemptedModels: [],
    };
  };

  // follow / postback / 空字串 / 規則可命中 → 0 Token 快速通道
  if (eventType === 'follow' || eventType === 'postback' || !text || isFastPathQuery(text)) {
    return fastPath();
  }

  const aiResult = await runAiConcierge({
    userId: payload.userId,
    text,
    llmConfig: payload.llmConfig,
    fetchImpl: payload.fetchImpl,
  });

  if (aiResult.ok && aiResult.mode === 'ai' && aiResult.replyText) {
    const books = Array.isArray(aiResult.recommendedBooks) ? aiResult.recommendedBooks : [];
    const messages = [];
    const aiMessage = { type: 'text', text: clip(aiResult.replyText, MAX_TEXT_MESSAGE) };

    if (books.length > 0) {
      const carousel = buildBookCarousel(books, text, 'ai_chat');
      carousel.quickReply = buildQuickReply(popularQuickReplyLabels());
      messages.push(aiMessage, carousel);
    } else {
      // 一般閒聊／概念問答：只回文字，附輕量 Quick Reply，不硬推書卡
      aiMessage.quickReply = buildQuickReply(['老師列表', '高普考', '不動產經紀人']);
      messages.push(aiMessage);
    }

    return {
      messages: messages.slice(0, MAX_MESSAGES),
      matched: {
        type: 'ai',
        query: text,
        matchedTeacher: null,
        total: books.length,
        books,
      },
      route: 'ai',
      mode: 'ai',
      usedTools: aiResult.usedTools,
      modelUsed: aiResult.modelUsed || '',
      attemptedModels: Array.isArray(aiResult.attemptedModels) ? aiResult.attemptedModels : [],
    };
  }

  // 無 LLM key 或 LLM 錯誤 → 降級回既有關鍵字檢索
  const fallback = buildReplyMessagesForInput({ text });
  return {
    ...fallback,
    route: 'fallback',
    mode: aiResult.mode || 'fallback',
    usedTools: aiResult.usedTools || [],
    modelUsed: '',
    attemptedModels: Array.isArray(aiResult.attemptedModels) ? aiResult.attemptedModels : [],
    llmError: aiResult.error || null,
  };
}

/* ------------------------------------------------------------------ *
 * 8. Webhook 事件處理
 * ------------------------------------------------------------------ */

/**
 * 逐一處理 LINE Webhook 事件並（可選）呼叫 Reply API。
 * 每筆事件處理完成後會自動寫入學員聊天紀錄（src/chatLog.mjs，僅白名單欄位、不含 token/secret）。
 * @param {Array<object>} events
 * @param {{ channelAccessToken?: string, dryRun?: boolean, fetchImpl?: typeof fetch,
 *           llmConfig?: object, enableLoadingAnimation?: boolean }} [options]
 * @returns {Promise<{ handled: number, replies: Array<object> }>}
 */
export async function handleWebhookEvents(events, options = {}) {
  const list = Array.isArray(events) ? events : [];
  const replies = [];

  // LINE Console Verify 探測：空事件陣列
  if (list.length === 0) return { handled: 0, replies: [] };

  const channelAccessToken = options.channelAccessToken;
  const dryRun = options.dryRun === true;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const llmConfig = options.llmConfig || null;
  const enableLoadingAnimation = options.enableLoadingAnimation !== false;
  // dry-run 不應產生任何外部請求（含 LLM），一律走既有關鍵字檢索
  const activeLlmConfig = dryRun ? null : llmConfig;

  for (const event of list) {
    if (!event || typeof event !== 'object') continue;

    const replyToken = event.replyToken;
    if (!replyToken) continue;

    const startedAt = Date.now();
    const userId = event.source && event.source.userId ? event.source.userId : '';
    const isLive = !dryRun && Boolean(channelAccessToken);
    let userText = '';

    let built;
    if (event.type === 'follow') {
      built = await buildHybridReplyMessages({ eventType: 'follow', userId, llmConfig: activeLlmConfig, fetchImpl });
    } else if (event.type === 'message' && event.message && event.message.type === 'text') {
      const text = event.message.text;
      userText = text;

      // 只有會進 LLM 的自然語言才顯示載入動畫（快速通道不延遲）
      if (
        isLive
        && enableLoadingAnimation
        && userId
        && llmConfig
        && llmConfig.apiKey
        && !isFastPathQuery(text)
      ) {
        await sendLoadingAnimation(userId, { channelAccessToken, fetchImpl });
      }

      built = await buildHybridReplyMessages({ text, userId, llmConfig: activeLlmConfig, fetchImpl });
    } else if (event.type === 'postback') {
      const postbackData = event.postback && event.postback.data ? event.postback.data : '';
      userText = postbackData;
      built = await buildHybridReplyMessages({
        postbackData,
        userId,
        llmConfig: activeLlmConfig,
        fetchImpl,
      });
    } else {
      continue;
    }

    const messages = built.messages.slice(0, MAX_MESSAGES);

    /** 寫入學員聊天紀錄（只記錄白名單欄位，不含 token/secret） */
    const logChat = (reply) => {
      try {
        const books = Array.isArray(built.matched && built.matched.books) ? built.matched.books : [];
        const textMessage = messages.find((message) => message && message.type === 'text');
        const flexMessage = messages.find((message) => message && message.type === 'flex');
        recordChatLog({
          source: 'webhook',
          eventType: event.type,
          userId,
          userText,
          route: built.route,
          mode: built.mode,
          modelUsed: built.modelUsed || '',
          attemptedModels: built.attemptedModels || [],
          usedTools: built.usedTools || [],
          replyPreview: textMessage ? textMessage.text : (flexMessage ? flexMessage.altText : ''),
          bookCount: books.length,
          bookTitles: books.map((book) => book && book.title),
          delivered: reply.delivered === true,
          status: reply.status || 0,
          latencyMs: Date.now() - startedAt,
        });
      } catch {
        /* 紀錄失敗不可中斷 webhook 主流程 */
      }
    };

    // 未設定 token、dryRun 或無可用 fetch：不發外部請求
    if (dryRun || !channelAccessToken || typeof fetchImpl !== 'function') {
      const reply = {
        replyToken,
        messages,
        delivered: false,
        mode: 'dry-run',
        route: built.route,
        usedTools: built.usedTools || [],
        modelUsed: built.modelUsed || '',
        attemptedModels: built.attemptedModels || [],
      };
      replies.push(reply);
      logChat(reply);
      continue;
    }

    try {
      const res = await fetchImpl(LINE_REPLY_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channelAccessToken}`,
        },
        body: JSON.stringify({ replyToken, messages }),
        // 上游無回應時避免 webhook 請求長時間懸置（F-06）
        signal: AbortSignal.timeout(LINE_REPLY_TIMEOUT_MS),
      });
      const reply = {
        replyToken,
        messages,
        delivered: Boolean(res && res.ok),
        status: res ? res.status : 0,
        mode: 'live',
        route: built.route,
        usedTools: built.usedTools || [],
        modelUsed: built.modelUsed || '',
        attemptedModels: built.attemptedModels || [],
      };
      replies.push(reply);
      logChat(reply);
    } catch (error) {
      const reply = {
        replyToken,
        messages,
        delivered: false,
        status: 0,
        mode: 'live',
        route: built.route,
        usedTools: built.usedTools || [],
        modelUsed: built.modelUsed || '',
        attemptedModels: built.attemptedModels || [],
        error: error instanceof Error ? error.message : String(error),
      };
      replies.push(reply);
      logChat(reply);
    }
  }

  return { handled: replies.length, replies };
}

export default {
  computeLineSignature,
  verifyLineSignature,
  buildReplyMessagesForInput,
  handleWebhookEvents,
  appendUtmParams,
  sendLoadingAnimation,
  buildHybridReplyMessages,
};
