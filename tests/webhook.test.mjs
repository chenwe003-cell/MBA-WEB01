/**
 * tests/webhook.test.mjs
 * MBA-Web01 自動化測試套件（簽章、Webhook、搜尋、Flex 規格、Mock LINE API、路由與靜態防護）
 *
 * 執行：npm test  （node --test tests/*.test.mjs）
 * 零外部套件：僅使用 node:test、node:assert/strict 與 Node 內建模組。
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.mjs';
import {
  computeLineSignature,
  verifyLineSignature,
  buildReplyMessagesForInput,
} from '../src/lineHandler.mjs';
import { getAllBooks, getTeacherDirectory, searchBooks } from '../src/bookSearch.mjs';
import {
  appendTurn,
  clearSession,
  getSession,
  pruneExpiredSessions,
  DEFAULT_TTL_MS,
} from '../src/chatSession.mjs';
import { resetModelPoolState } from '../src/aiConcierge.mjs';

const CHANNEL_SECRET = 'test-channel-secret';
const CHANNEL_TOKEN = 'test-channel-access-token';
const LINE_REPLY_URL = 'https://api.line.me/v2/bot/message/reply';
const LINE_LOADING_URL = 'https://api.line.me/v2/bot/chat/loading/start';

function geminiResponse(parts) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts } }] }),
  };
}

/** 啟動測試伺服器，回傳 { base, close, calls } */
async function startServer(config = {}) {
  const calls = [];
  const fetchImpl = config.fetchImpl || (async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  });
  const server = createAppServer({
    channelSecret: CHANNEL_SECRET,
    channelAccessToken: CHANNEL_TOKEN,
    dryRun: false,
    fetchImpl,
    ...config,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function postJson(base, path, body, headers = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** 以原始 HTTP request-target 連線，避免 fetch URL 正規化路徑。 */
function rawGet(base, requestTarget) {
  const port = Number(new URL(base).port);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let response = '';
    socket.setTimeout(5000, () => socket.destroy(new Error('Raw socket request timed out')));
    socket.on('connect', () => {
      socket.write(
        `GET ${requestTarget} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
      );
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('latin1');
    });
    socket.on('end', () => {
      const status = /^HTTP\/1\.[01] (\d{3})/u.exec(response);
      if (!status) {
        reject(new Error(`Invalid raw HTTP response: ${response}`));
        return;
      }
      resolve({ status: Number(status[1]), response });
    });
    socket.on('error', reject);
  });
}

/** 送出帶正確簽章的 webhook 請求 */
function postSignedWebhook(base, payload, secret = CHANNEL_SECRET) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signature = computeLineSignature(raw, secret);
  return postJson(base, '/webhook/line', raw, { 'x-line-signature': signature });
}

/* ================================================================== *
 * 1. 簽章驗證
 * ================================================================== */

test('簽章：正確簽章 + 空 events 回傳 200', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postSignedWebhook(base, { destination: 'Uxxx', events: [] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.handled, 0);
  assert.deepEqual(data.replies, []);
});

test('簽章：遺漏 x-line-signature 回傳 401', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postJson(base, '/webhook/line', { events: [] });
  assert.equal(res.status, 401);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /signature/i);
});

test('簽章：錯誤簽章回傳 401', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const raw = JSON.stringify({ events: [] });
  const res = await postJson(base, '/webhook/line', raw, {
    'x-line-signature': computeLineSignature(raw, 'wrong-secret'),
  });
  assert.equal(res.status, 401);
});

test('簽章：未設 channelSecret 且未允許 unsigned → 503', async (t) => {
  const { base, close } = await startServer({
    channelSecret: undefined,
    allowUnsignedDev: false,
  });
  t.after(close);

  const res = await postJson(base, '/webhook/line', { events: [] });
  assert.equal(res.status, 503);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /LINE_CHANNEL_SECRET/);
});

test('簽章：未設 secret 但 allowUnsignedDev → 200', async (t) => {
  const { base, close } = await startServer({
    channelSecret: undefined,
    allowUnsignedDev: true,
  });
  t.after(close);

  const res = await postJson(base, '/webhook/line', { events: [] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
});

/* ================================================================== *
 * 2. LINE Verify 空事件
 * ================================================================== */

test('Webhook：events 為空陣列（LINE Console Verify）→ 200 handled:0', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postSignedWebhook(base, { events: [] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.handled, 0);
  assert.deepEqual(data.replies, []);
});

/* ================================================================== *
 * 3. 書籍／老師搜尋與事件
 * ================================================================== */

test('搜尋：老師姓名命中書籍數（高維奇4 / 時旭3 / 童律師2 / 松阪微晟1）', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const cases = [
    ['高維奇', 4, '高維奇'],
    ['時旭', 3, '時旭'],
    ['童律師', 2, '童律師'],
    ['松阪 微晟', 1, '松阪 微晟'],
  ];
  for (const [q, expectedTotal, expectedTeacher] of cases) {
    const res = await fetch(`${base}/api/books?q=${encodeURIComponent(q)}`);
    assert.equal(res.status, 200, `q=${q}`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.total, expectedTotal, `q=${q} total`);
    assert.equal(data.matchedTeacher, expectedTeacher, `q=${q} matchedTeacher`);
    assert.equal(data.books.length, expectedTotal);
  }
});

test('搜尋：查無關鍵字 → total 0', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/books?q=${encodeURIComponent('查無關鍵字XYZ')}`);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.total, 0);
  assert.deepEqual(data.books, []);
});

test('搜尋：模組層 searchBooks 與 /api/books 一致', () => {
  assert.equal(getAllBooks().length, 28);
  assert.equal(getTeacherDirectory().length, 21);
  assert.equal(searchBooks('高維奇').total, 4);
  assert.equal(searchBooks('時旭').total, 3);
  assert.equal(searchBooks('童律師').total, 2);
  assert.equal(searchBooks('松阪 微晟').total, 1);
  assert.equal(searchBooks('').total, 28);
});

test('指令：老師列表 / help / 名單 → command 訊息', () => {
  for (const cmd of ['老師列表', '老師', '名單', 'help', '?', '選單']) {
    const result = buildReplyMessagesForInput({ text: cmd });
    assert.equal(result.matched.type, 'command', `cmd=${cmd}`);
    assert.equal(result.messages[0].type, 'text');
    assert.match(result.messages[0].text, /師資名單/);
    assert.ok(result.messages[0].quickReply, `cmd=${cmd} 應附 quickReply`);
  }
});

test('事件：follow → 歡迎訊息；postback teacher= → 查詢結果', async (t) => {
  const { base, calls, close } = await startServer();
  t.after(close);

  const followEvent = {
    type: 'follow',
    replyToken: 'rt-follow-1',
    source: { type: 'user', userId: 'U123' },
  };
  const postbackEvent = {
    type: 'postback',
    replyToken: 'rt-postback-1',
    source: { type: 'user', userId: 'U123' },
    postback: { data: 'teacher=%E9%AB%98%E7%B6%AD%E5%A5%87' }, // teacher=高維奇
  };

  const res = await postSignedWebhook(base, { events: [followEvent, postbackEvent] });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.handled, 2);
  assert.equal(data.replies.length, 2);

  // follow → 歡迎文字
  const followReply = data.replies[0];
  assert.equal(followReply.replyToken, 'rt-follow-1');
  assert.equal(followReply.mode, 'live');
  assert.equal(followReply.delivered, true);
  assert.equal(followReply.messages[0].type, 'text');
  assert.match(followReply.messages[0].text, /歡迎加入知識達/);

  // postback → 高維奇搜尋（summary + flex）
  const pbReply = data.replies[1];
  assert.equal(pbReply.replyToken, 'rt-postback-1');
  assert.ok(pbReply.messages.length >= 2);
  const flexMsg = pbReply.messages.find((m) => m.type === 'flex');
  assert.ok(flexMsg, 'postback 應回傳 flex carousel');

  // 兩次都應呼叫 LINE Reply API
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.url === LINE_REPLY_URL));
});

test('事件：無 replyToken 的事件被忽略', async (t) => {
  const { base, calls, close } = await startServer();
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [
      { type: 'message', message: { type: 'text', text: '高維奇' } }, // 無 replyToken
      { type: 'unfollow', replyToken: 'rt-x' }, // 不支援類型
    ],
  });
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.handled, 0);
  assert.equal(calls.length, 0);
});

test('事件：message text 事件正常處理', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-msg-1',
      message: { type: 'text', text: '時旭' },
    }],
  });
  const data = await res.json();
  assert.equal(data.handled, 1);
  const msgs = data.replies[0].messages;
  assert.equal(msgs[0].type, 'text');
  assert.match(msgs[0].text, /3 本相關好書/);
  assert.ok(msgs.some((m) => m.type === 'flex'));
});

/* ================================================================== *
 * 4. LINE 規格硬性上限
 * ================================================================== */

function assertLineLimits(result, label) {
  assert.ok(result.messages.length <= 5, `${label}: messages <= 5（實際 ${result.messages.length}）`);
  for (const msg of result.messages) {
    if (msg.altText) {
      assert.ok([...msg.altText].length <= 400, `${label}: altText <= 400`);
    }
    if (msg.quickReply && msg.quickReply.items) {
      const items = msg.quickReply.items;
      assert.ok(items.length <= 13, `${label}: quickReply items <= 13（實際 ${items.length}）`);
      for (const item of items) {
        const l = item.action && item.action.label;
        assert.ok(l === undefined || [...String(l)].length <= 20,
          `${label}: quickReply label <= 20 字元（"${l}"）`);
      }
    }
    if (msg.type === 'flex' && msg.contents && msg.contents.type === 'carousel') {
      const bubbles = msg.contents.contents || [];
      assert.ok(bubbles.length <= 10, `${label}: carousel bubbles <= 10（實際 ${bubbles.length}）`);
    }
  }
}

test('LINE 規格：各類輸入回覆皆符合 messages/bubble/quickReply/altText 上限', () => {
  const inputs = [
    { eventType: 'follow' },
    { text: '老師列表' },
    { text: '高維奇' },
    { text: '時旭' },
    { text: '高普考' },       // 18 本 → carousel 應截斷至 10
    { text: '查無關鍵字XYZ' }, // not_found
    { text: '' },              // 空字串 → 指令分支
    { postbackData: 'teacher=松阪 微晟' },
  ];
  for (const input of inputs) {
    const label = JSON.stringify(input);
    assertLineLimits(buildReplyMessagesForInput(input), label);
  }

  // 全部書籍查詢：carousel bubble 上限驗證（10）
  const all = buildReplyMessagesForInput({ text: '書' });
  const flex = all.messages.find((m) => m.type === 'flex');
  if (flex) {
    assert.ok(flex.contents.contents.length <= 10);
  }
});

/* ================================================================== *
 * 5. Mock fetchImpl → LINE Reply API
 * ================================================================== */

test('Mock fetchImpl：驗證 Reply API URL、Bearer header 與 JSON body', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  const { base, close } = await startServer({ fetchImpl });
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-mock-1',
      message: { type: 'text', text: '高維奇' },
    }],
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.replies[0].delivered, true);
  assert.equal(data.replies[0].status, 200);
  assert.equal(data.replies[0].mode, 'live');

  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.url, LINE_REPLY_URL);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.equal(call.init.headers.Authorization, `Bearer ${CHANNEL_TOKEN}`);

  const body = JSON.parse(call.init.body);
  assert.equal(body.replyToken, 'rt-mock-1');
  assert.ok(Array.isArray(body.messages));
  assert.ok(body.messages.length >= 1 && body.messages.length <= 5);
  assert.ok(body.messages.some((m) => m.type === 'flex'));
});

test('Dry Run：不呼叫外部 API，delivered:false mode:dry-run', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  const { base, close } = await startServer({ dryRun: true, fetchImpl });
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-dry-1',
      message: { type: 'text', text: '時旭' },
    }],
  });
  const data = await res.json();
  assert.equal(data.replies[0].mode, 'dry-run');
  assert.equal(data.replies[0].delivered, false);
  assert.equal(calls.length, 0);
});

/* ================================================================== *
 * 6. API 路由與靜態檔案
 * ================================================================== */

test('GET /api/health → 200 完整欄位', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.bookCount, 28);
  assert.equal(data.teacherCount, 21);
  assert.deepEqual(data.lineConfigured, { hasSecret: true, hasAccessToken: true });
  assert.equal(data.dryRun, false);
});

test('GET /api/admin/status → 200 管理狀態欄位與端點清單', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/admin/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.port, Number(new URL(base).port));
  assert.ok(data.uptimeSec >= 0);
  assert.equal(data.bookCount, 28);
  assert.equal(data.teacherCount, 21);
  assert.deepEqual(data.lineConfigured, { hasSecret: true, hasAccessToken: true });
  assert.equal(data.dryRun, false);
  for (const endpoint of ['/', '/admin', '/api/health', '/api/books', '/api/line/simulate', '/webhook/line']) {
    assert.ok(data.endpoints.includes(endpoint), `endpoint=${endpoint}`);
  }
});

test('GET /api/books 無 q → 全部書籍＋老師目錄', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/books`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.total, 28);
  assert.equal(data.books.length, 28);
  assert.equal(data.teachers.length, 21);
});

test('POST /api/line/simulate → messages + matched', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', { text: '童律師' });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.matched.total, 2);
  assert.ok(Array.isArray(data.messages));
  assert.ok(data.messages.some((m) => m.type === 'flex'));
});

test('POST /api/line/simulate：非法 JSON → 400', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', '{not json', {
    'Content-Type': 'application/json',
  });
  assert.equal(res.status, 400);
});

test('靜態路由：前台、後台、模擬器、書籍資料與 Ivy CSS → 200', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const cases = [
    ['/', 'text/html'],
    ['/index.html', 'text/html'],
    ['/admin', 'text/html'],
    ['/line-simulator.html', 'text/html'],
    ['/books-data.json', 'application/json'],
    ['/styles/ivy-theme.css', 'text/css'],
  ];
  for (const [path, typePrefix] of cases) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') || '', new RegExp(typePrefix), path);
  }

  const booksRes = await fetch(`${base}/books-data.json`);
  const books = await booksRes.json();
  assert.equal(books.length, 28);
});

test('raw socket：原始路徑穿越 request-target → 404', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const badTargets = [
    '/../package.json',
    '/books-data.json/../server.mjs',
    '/%2e%2e%2fpackage.json',
  ];
  for (const target of badTargets) {
    const res = await rawGet(base, target);
    assert.equal(res.status, 404, target);
    assert.match(res.response, /\r\n\r\n\{"ok":false,"error":"Not found"\}/u, target);
  }
});

test('靜態路由：路徑穿越與非白名單 → 404', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const badPaths = [
    '/../package.json',
    '/..%2fpackage.json',
    '/%2e%2e/package.json',
    '/%2e%2e%2fpackage.json',
    '/books-data.json/../server.mjs',
    '/server.mjs',
    '/src/bookSearch.mjs',
    '/.env',
    '/nonexistent.html',
    '/favicon.ico',
  ];
  for (const path of badPaths) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 404, path);
    const data = await res.json();
    assert.equal(data.ok, false);
  }
});

test('未知 API 路由 → 404', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const res = await fetch(`${base}/api/nonexistent`);
  assert.equal(res.status, 404);
});

/* ================================================================== *
 * 7. 審查修復對應測試（REVIEW_REPORT G-01/G-02/G-03、F-02/F-03/F-04）
 * ================================================================== */

test('G-01 verifyLineSignature：畸形輸入回 false 且不拋錯', () => {
  const raw = JSON.stringify({ events: [] });
  const good = computeLineSignature(raw, CHANNEL_SECRET);

  // 合法簽章 → true
  assert.equal(verifyLineSignature(raw, good, CHANNEL_SECRET), true);
  assert.equal(verifyLineSignature(Buffer.from(raw), good, CHANNEL_SECRET), true);

  // 畸形／缺參數 → false，不得拋出 RangeError 等例外
  const malformed = [
    [raw, undefined, CHANNEL_SECRET],
    [raw, '', CHANNEL_SECRET],
    [raw, '!!!not-base64!!!', CHANNEL_SECRET],
    [raw, good.slice(0, -1), CHANNEL_SECRET],          // 長度不符
    [raw, good + 'x', CHANNEL_SECRET],                // 長度不符
    [raw, '中文簽章測試', CHANNEL_SECRET],             // 多位元組
    [raw, good, undefined],
    [raw, good, ''],
    [raw, good, 'wrong-secret'],
  ];
  for (const [body, sig, secret] of malformed) {
    assert.doesNotThrow(() => verifyLineSignature(body, sig, secret),
      `sig=${sig} secret=${secret}`);
    assert.equal(verifyLineSignature(body, sig, secret), false,
      `sig=${sig} secret=${secret}`);
  }
});

test('G-02 fetchImpl 拋錯 → delivered:false、status:0、mode:live、error 有值', async (t) => {
  const fetchImpl = async () => {
    throw new Error('LINE API unreachable');
  };
  const { base, close } = await startServer({ fetchImpl });
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-err-1',
      message: { type: 'text', text: '高維奇' },
    }],
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.handled, 1);

  const reply = data.replies[0];
  assert.equal(reply.replyToken, 'rt-err-1');
  assert.equal(reply.delivered, false);
  assert.equal(reply.status, 0);
  assert.equal(reply.mode, 'live');
  assert.ok(reply.error, '應記錄錯誤訊息');
  assert.ok(Array.isArray(reply.messages) && reply.messages.length > 0);
});

test('G-03 超過 1MB body → 413 {ok:false,error:"Payload too large"}', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  const bigText = '字'.repeat(400 * 1024); // ~1.2MB UTF-8
  for (const path of ['/api/line/simulate', '/webhook/line']) {
    const res = await postJson(base, path, { text: bigText });
    assert.equal(res.status, 413, path);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.equal(data.error, 'Payload too large');
  }

  // chunked 傳輸（無 Content-Length）→ 串流超限同樣回 413
  const port = Number(new URL(base).port);
  const chunkedStatus = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/line/simulate',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }, // 不設 Content-Length → chunked
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    const chunk = Buffer.alloc(256 * 1024, 'a');
    for (let i = 0; i < 5; i++) req.write(chunk); // ~1.25MB
    req.end('{"text":"');
  });
  assert.equal(chunkedStatus, 413);
});

test('F-02/F-03/F-04：安全標頭、// 路徑 404、HEAD /api/health', async (t) => {
  const { base, close } = await startServer();
  t.after(close);

  // F-02：安全標頭存在於 JSON 與靜態回應
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  const html = await fetch(`${base}/index.html`);
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff');

  // F-04：HEAD /api/health → 200 且無 body
  const head = await fetch(`${base}/api/health`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'application/json; charset=utf-8');
  const headBody = await head.text();
  assert.equal(headBody, '');

  // HEAD 靜態檔 → 200 無 body
  const headHtml = await fetch(`${base}/index.html`, { method: 'HEAD' });
  assert.equal(headHtml.status, 200);
  assert.equal(await headHtml.text(), '');

  // F-03：// 開頭路徑 → 404（不再解析成 host 後回 index.html）
  const protoRel = await fetch(`${base}//server.mjs`);
  assert.equal(protoRel.status, 404);
});

/* ================================================================== *
 * 8. AI Concierge 混合路由、對話記憶與安全降級
 * ================================================================== */

test('AI 快速通道：高維奇與老師列表不呼叫 LLM，書卡保留 quick_menu UTM', async (t) => {
  const calls = [];
  const { base, close } = await startServer({
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      throw new Error('快速通道不應呼叫 fetch');
    },
  });
  t.after(close);

  const teacherRes = await postJson(base, '/api/line/simulate', { text: '高維奇' });
  assert.equal(teacherRes.status, 200);
  const teacherResult = await teacherRes.json();
  assert.equal(teacherResult.route, 'fast-path');
  assert.deepEqual(teacherResult.usedTools, []);
  const carousel = teacherResult.messages.find((message) => message.type === 'flex');
  assert.ok(carousel, '老師姓名快速通道應產生 Flex 書卡');
  const firstBubble = carousel.contents.contents[0];
  const quickMenuUrl = new URL(firstBubble.hero.action.uri);
  assert.equal(quickMenuUrl.searchParams.get('utm_source'), 'line_bot');
  assert.equal(quickMenuUrl.searchParams.get('utm_medium'), 'quick_menu');

  const listRes = await postJson(base, '/api/line/simulate', { text: '老師列表' });
  assert.equal(listRes.status, 200);
  const listResult = await listRes.json();
  assert.equal(listResult.route, 'fast-path');
  assert.deepEqual(listResult.usedTools, []);
  assert.match(listResult.messages[0].text, /師資名單/u);
  assert.equal(calls.length, 0, '快速通道不得呼叫 LLM 或外部服務');
});

test('Gemini Function Calling：search_books 產生 AI 文字與 ai_chat UTM Flex 輪播', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) {
      return geminiResponse([{
        functionCall: { name: 'search_books', args: { teacher: '高維奇', limit: 2 } },
      }]);
    }
    return geminiResponse([{ text: '依照查詢結果，這些是高維奇老師的相關用書。' }]);
  };
  const { base, close } = await startServer({
    fetchImpl,
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', {
    text: '請推薦高維奇老師的書',
    userId: 'U-ai-function-call',
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'ai');
  assert.ok(result.usedTools.includes('search_books'));
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].type, 'text');
  assert.match(result.messages[0].text, /依照查詢結果/u);
  assert.equal(result.messages[1].type, 'flex');
  assert.equal(calls.length, 2, '一次 Function Calling 後應再請 Gemini 整理答案');
  assert.ok(calls.every(({ url, init }) => url.startsWith('https://gemini.test/v1beta/')));
  assert.ok(calls.every(({ init }) => init.method === 'POST'));

  const followupBody = JSON.parse(calls[1].init.body);
  const functionResponse = followupBody.contents
    .flatMap((content) => content.parts || [])
    .find((part) => part.functionResponse?.name === 'search_books');
  assert.ok(functionResponse, '第二次 Gemini 請求應包含 search_books 工具結果');
  assert.ok(functionResponse.functionResponse.response.books.length > 0);

  const carousel = result.messages[1];
  assert.ok(carousel.contents.contents.length > 0);
  for (const bubble of carousel.contents.contents) {
    const url = new URL(bubble.hero.action.uri);
    assert.equal(url.searchParams.get('utm_source'), 'line_bot');
    assert.equal(url.searchParams.get('utm_medium'), 'ai_chat');
  }
});

test('Gemini 閒聊未呼叫工具時僅回覆 AI 文字，不推送書卡', async (t) => {
  const calls = [];
  const { base, close } = await startServer({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return geminiResponse([{ text: '你好，今天想聊些什麼呢？' }]);
    },
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', {
    text: '你好，最近心情如何？',
    userId: 'U-ai-chitchat',
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'ai');
  assert.equal(calls.length, 1);
  assert.equal(result.usedTools.length, 0);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].type, 'text');
  assert.match(result.messages[0].text, /你好/u);
  assert.equal(result.messages.some((message) => message.type === 'flex'), false);
});

test('chatSession：同一 userId 的後續 Gemini 請求會帶入前輪上下文', async (t) => {
  const calls = [];
  const userId = 'U-ai-memory-context';
  clearSession(userId);
  t.after(() => clearSession(userId));

  const { base, close } = await startServer({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return geminiResponse([{ text: `第 ${calls.length} 輪回覆` }]);
    },
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const firstPrompt = '我正在準備行政法考試';
  const secondPrompt = '延續剛剛的問題，如何安排複習？';
  for (const text of [firstPrompt, secondPrompt]) {
    const res = await postJson(base, '/api/line/simulate', { text, userId });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).route, 'ai');
  }

  assert.equal(calls.length, 2);
  const secondBody = JSON.parse(calls[1].init.body);
  const history = secondBody.contents.map((content) => ({
    role: content.role,
    text: (content.parts || []).map((part) => part.text || '').join(' '),
  }));
  assert.ok(history.some((turn) => turn.role === 'user' && turn.text.includes(firstPrompt)));
  assert.ok(history.some((turn) => turn.role === 'model' && turn.text === '第 1 輪回覆'));
  assert.ok(history.some((turn) => turn.role === 'user' && turn.text.includes(secondPrompt)));
  assert.equal(getSession(userId).history.length, 4);
});

test('chatSession：simulate resetSession 清除指定 userId 記憶', async (t) => {
  const userId = 'U-ai-memory-reset';
  clearSession(userId);
  appendTurn(userId, '前一輪問題', '前一輪回覆');
  t.after(() => clearSession(userId));

  const { base, close } = await startServer({
    llmConfig: { provider: 'gemini', apiKey: '', model: 'gemini-test', baseUrl: '' },
    fetchImpl: async () => {
      throw new Error('無 API key 時不可呼叫 fetch');
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', {
    text: '高維奇',
    userId,
    resetSession: true,
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).route, 'fast-path');
  assert.deepEqual(getSession(userId).history, []);
});

test('chatSession：超過 30 分鐘 TTL 後清除過期記憶', () => {
  const userId = 'U-ai-memory-ttl';
  clearSession(userId);
  const now = Date.now();
  appendTurn(userId, 'TTL 問題', 'TTL 回覆', [], now);

  const removed = pruneExpiredSessions(now + DEFAULT_TTL_MS + 1);
  assert.ok(removed >= 1, '應至少清除剛建立且已過期的 session');
  assert.deepEqual(getSession(userId, now + DEFAULT_TTL_MS + 1).history, []);
  clearSession(userId);
});

test('LINE Loading Animation：自然語言 webhook 發送正確 loading/start POST', async (t) => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === LINE_LOADING_URL || url === LINE_REPLY_URL) {
      return { ok: true, status: 200 };
    }
    if (url.startsWith('https://gemini.test/v1beta/')) {
      return geminiResponse([{ text: '備考時可以先訂定每週複習目標。' }]);
    }
    throw new Error(`Unexpected external request: ${url}`);
  };
  const { base, close } = await startServer({
    fetchImpl,
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-loading-1',
      source: { type: 'user', userId: 'U-loading-1' },
      message: { type: 'text', text: '最近準備考試有點焦慮，想聊聊讀書安排' },
    }],
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).handled, 1);

  const loadingCall = calls.find((call) => call.url === LINE_LOADING_URL);
  assert.ok(loadingCall, '應呼叫 LINE Loading Animation endpoint');
  assert.equal(loadingCall.init.method, 'POST');
  assert.equal(loadingCall.init.headers.Authorization, `Bearer ${CHANNEL_TOKEN}`);
  assert.deepEqual(JSON.parse(loadingCall.init.body), {
    chatId: 'U-loading-1',
    loadingSeconds: 15,
  });
  assert.ok(calls.some((call) => call.url === LINE_REPLY_URL), '仍應完成 LINE reply');
});

test('AI 降級：無 LLM API key 時使用既有搜尋且不呼叫 fetch', async (t) => {
  let fetchCalls = 0;
  const { base, close } = await startServer({
    llmConfig: { provider: 'gemini', apiKey: '', model: 'gemini-test', baseUrl: '' },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('無 API key 時不可呼叫 fetch');
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', { text: '想找行政法考用書' });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'fallback');
  assert.equal(result.mode, 'no-llm-key');
  assert.ok(result.messages.length > 0);
  assert.equal(fetchCalls, 0);
});

test('AI 降級：Gemini fetch 拋錯時仍回傳既有搜尋結果', async (t) => {
  let fetchCalls = 0;
  const { base, close } = await startServer({
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('mock Gemini unavailable');
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', { text: '想找行政法考用書' });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'fallback');
  assert.equal(result.mode, 'llm-error');
  assert.ok(result.messages.length > 0);
  assert.equal(fetchCalls, 1);
});

test('管理 API：status 與 config 成功回應均不洩漏明文 LLM API key', async (t) => {
  const secret = 'mock-secret-never-return-this-key';
  const envPath = fileURLToPath(new URL('../.env', import.meta.url));
  let originalEnv;
  let originalMode = 0o600;
  try {
    originalEnv = await readFile(envPath);
    originalMode = (await stat(envPath)).mode & 0o777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const { base, close } = await startServer({
    llmConfig: {
      provider: 'gemini',
      apiKey: secret,
      model: 'gemini-test',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  try {
    const statusRes = await fetch(`${base}/api/admin/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.text();
    assert.equal(statusBody.includes(secret), false);
    const status = JSON.parse(statusBody);
    // modelPool 由 src/aiConcierge.mjs 的 getModelPoolStatus() 附加，屬非機密資訊，
    // 不納入本測試的憑證欄位快照比對。
    const { modelPool: _modelPool, ...aiConfigured } = status.aiConfigured;
    assert.deepEqual(aiConfigured, {
      enabled: true,
      provider: 'gemini',
      model: 'gemini-test',
      hasApiKey: true,
      hasBaseUrl: true,
    });
    if (_modelPool != null) {
      assert.equal(JSON.stringify(_modelPool).includes(secret), false);
      assert.equal(Array.isArray(_modelPool.models), true);
    }

    const configRes = await postJson(base, '/api/admin/config', { llmApiKey: secret });
    assert.equal(configRes.status, 200);
    const configBody = await configRes.text();
    assert.equal(configBody.includes(secret), false);
    const config = JSON.parse(configBody);
    assert.equal(config.updated.llmApiKey, true);
    assert.equal(config.aiConfigured.hasApiKey, true);
  } finally {
    if (originalEnv === undefined) {
      await rm(envPath, { force: true });
    } else {
      await writeFile(envPath, originalEnv, { mode: originalMode });
    }
  }
});

test('模型池：首模型回 429 後切換次模型成功並標記冷卻', async (t) => {
  resetModelPoolState();
  const calls = [];
  const { base, close } = await startServer({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/models/gemma-4-26b-a4b-it:generateContent')) {
        return { ok: false, status: 429, text: async () => 'rate limited' };
      }
      if (url.includes('/models/gemma-4-31b-it:generateContent')) {
        return geminiResponse([{ text: '已切換模型並成功回覆。' }]);
      }
      throw new Error(`Unexpected external request: ${url}`);
    },
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'auto',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', {
    text: '最近準備考試，想請你給我讀書規劃建議',
    userId: 'U-model-failover-429',
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'ai');
  assert.equal(result.modelUsed, 'gemma-4-31b-it');
  assert.deepEqual(result.attemptedModels, ['gemma-4-26b-a4b-it', 'gemma-4-31b-it']);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes('/models/gemma-4-26b-a4b-it:generateContent'));
  assert.ok(calls[1].url.includes('/models/gemma-4-31b-it:generateContent'));

  const statusRes = await fetch(`${base}/api/admin/status`);
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  const firstModel = status.aiConfigured.modelPool.models.find(
    (entry) => entry.model === 'gemma-4-26b-a4b-it',
  );
  assert.ok(firstModel, '管理狀態應列出遭遇 429 的模型');
  assert.equal(firstModel.coolingDown, true);
  assert.ok(firstModel.cooldownRemainingMs > 0);
});

test('Gemini thought 過濾：思考文字不會送入 LINE Reply payload', async (t) => {
  resetModelPoolState();
  const replyCalls = [];
  const thoughtText = 'PRIVATE_THOUGHT_MUST_NOT_REACH_LINE';
  const visibleText = '這是提供給使用者的正常回答。';
  const { base, close } = await startServer({
    enableLoadingAnimation: false,
    fetchImpl: async (url, init) => {
      if (url.startsWith('https://gemini.test/v1beta/')) {
        return geminiResponse([
          { thought: true, text: thoughtText },
          { text: visibleText },
        ]);
      }
      if (url === LINE_REPLY_URL) {
        replyCalls.push(JSON.parse(init.body));
        return { ok: true, status: 200 };
      }
      throw new Error(`Unexpected external request: ${url}`);
    },
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'auto',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken: 'rt-thought-filter',
      source: { type: 'user', userId: 'U-thought-filter' },
      message: { type: 'text', text: '最近準備考試，想請你給我讀書規劃建議' },
    }],
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).handled, 1);
  assert.equal(replyCalls.length, 1);
  const replyText = replyCalls[0].messages
    .filter((message) => message.type === 'text')
    .map((message) => message.text)
    .join('\n');
  assert.match(replyText, new RegExp(visibleText));
  assert.doesNotMatch(replyText, new RegExp(thoughtText));
});

test('/api/admin/status：AI 模型池顯示 6 個模型及正確優先順序', async (t) => {
  resetModelPoolState();
  const expectedModels = [
    'gemma-4-26b-a4b-it',
    'gemma-4-31b-it',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
  ];
  const { base, close } = await startServer({
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      model: 'auto',
      baseUrl: 'https://gemini.test/v1beta',
    },
    fetchImpl: async () => {
      throw new Error('status 查詢不應呼叫外部服務');
    },
  });
  t.after(close);

  const res = await fetch(`${base}/api/admin/status`);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.deepEqual(status.aiConfigured.modelPool.chain, expectedModels);
  assert.deepEqual(
    status.aiConfigured.modelPool.models.map((entry) => entry.model),
    expectedModels,
  );
  assert.equal(status.aiConfigured.modelPool.models.length, 6);
});

test('跨供應商備援：六個 Google 模型回 429 後由 NVIDIA Nemotron 成功回覆', async (t) => {
  resetModelPoolState();
  const calls = [];
  const googleModels = [
    'gemma-4-26b-a4b-it',
    'gemma-4-31b-it',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
  ];
  const nvidiaApiKey = 'mock-nvidia-secret-never-return-this-key';
  const nvidiaModel = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const nvidiaReply = '已切換至 NVIDIA 模型，以下是你的備考規劃建議。';
  const { base, close } = await startServer({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.startsWith('https://gemini.test/v1beta/')) {
        return { ok: false, status: 429, text: async () => 'rate limited' };
      }
      if (url === 'https://integrate.api.nvidia.com/v1/chat/completions') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: nvidiaReply } }] }),
        };
      }
      throw new Error(`Unexpected external request: ${url}`);
    },
    llmConfig: {
      provider: 'gemini',
      apiKey: 'mock-gemini-key',
      nvidiaApiKey,
      model: 'auto',
      baseUrl: 'https://gemini.test/v1beta',
    },
  });
  t.after(close);

  const res = await postJson(base, '/api/line/simulate', {
    text: '最近準備公職考試，想請你給我讀書規劃建議',
    userId: 'U-nvidia-cross-cloud-failover',
  });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.route, 'ai');
  assert.equal(result.modelUsed, nvidiaModel);
  assert.deepEqual(result.attemptedModels, [...googleModels, nvidiaModel]);
  assert.equal(calls.length, 7, '應先嘗試六個 Google 模型，再呼叫一次 NVIDIA');
  assert.deepEqual(
    calls.slice(0, 6).map(({ url }) => googleModels.find((model) => url.includes(`/models/${model}:generateContent`))),
    googleModels,
  );
  assert.ok(calls.slice(0, 6).every(({ url }) => url.startsWith('https://gemini.test/v1beta/')));

  const nvidiaCall = calls[6];
  assert.equal(nvidiaCall.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(nvidiaCall.init.method, 'POST');
  assert.equal(nvidiaCall.init.headers.Authorization, `Bearer ${nvidiaApiKey}`);
  assert.equal(JSON.parse(nvidiaCall.init.body).model, nvidiaModel);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].type, 'text');
  assert.equal(result.messages[0].text, nvidiaReply);
});

test('/api/admin/status：回傳 NVIDIA key 布林旗標且不洩漏明文金鑰', async (t) => {
  resetModelPoolState();
  const nvidiaApiKey = 'mock-nvidia-status-secret-never-return-this-key';
  const { base, close } = await startServer({
    llmConfig: {
      provider: 'gemini',
      apiKey: '',
      nvidiaApiKey,
      model: 'auto',
      baseUrl: '',
    },
    fetchImpl: async () => {
      throw new Error('管理狀態查詢不應呼叫外部服務');
    },
  });
  t.after(close);

  const res = await fetch(`${base}/api/admin/status`);
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.equal(body.includes(nvidiaApiKey), false);
  const status = JSON.parse(body);
  assert.equal(typeof status.aiConfigured.hasNvidiaKey, 'boolean');
  assert.equal(status.aiConfigured.hasNvidiaKey, true);
  assert.equal(JSON.stringify(status.aiConfigured).includes(nvidiaApiKey), false);
});

test('聊天紀錄：Webhook 遮罩敏感資料並可由管理 API 清空', async (t) => {
  const { base, close } = await startServer({ enableLoadingAnimation: false });
  t.after(close);

  const initialClear = await postJson(base, '/api/admin/chat-logs/clear', {});
  assert.equal(initialClear.status, 200);

  const userId = 'U1234567890abcdef';
  const replyToken = 'private-webhook-reply-token';
  const webhook = await postSignedWebhook(base, {
    events: [{
      type: 'message',
      replyToken,
      source: { type: 'user', userId },
      message: { type: 'text', text: '高維奇' },
    }],
  });
  assert.equal(webhook.status, 200);
  assert.equal((await webhook.json()).handled, 1);

  const logsRes = await fetch(`${base}/api/admin/chat-logs?source=webhook`);
  assert.equal(logsRes.status, 200);
  const logsBody = await logsRes.json();
  assert.equal(logsBody.total, 1);
  assert.equal(logsBody.logs.length, 1);
  const [entry] = logsBody.logs;
  assert.equal(entry.source, 'webhook');
  assert.equal(entry.userIdMasked, 'U123...cdef');
  assert.equal(entry.userId, undefined);
  assert.equal(typeof entry.route, 'string');
  assert.ok(entry.route.length > 0);
  assert.equal(typeof entry.replyPreview, 'string');
  assert.ok(entry.replyPreview.length > 0);
  assert.equal(typeof entry.latencyMs, 'number');
  assert.ok(Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0);

  const serializedLogs = JSON.stringify(logsBody);
  for (const sensitiveValue of [CHANNEL_SECRET, CHANNEL_TOKEN, replyToken, userId]) {
    assert.equal(serializedLogs.includes(sensitiveValue), false, `聊天紀錄不得洩漏 ${sensitiveValue}`);
  }
  for (const sensitiveField of ['replyToken', 'channelSecret', 'channelAccessToken']) {
    assert.equal(Object.hasOwn(entry, sensitiveField), false);
  }

  const clearRes = await postJson(base, '/api/admin/chat-logs/clear', {});
  assert.equal(clearRes.status, 200);
  assert.equal((await clearRes.json()).ok, true);
  const afterClear = await fetch(`${base}/api/admin/chat-logs?source=webhook`);
  assert.equal(afterClear.status, 200);
  const clearedBody = await afterClear.json();
  assert.equal(clearedBody.total, 0);
  assert.deepEqual(clearedBody.logs, []);
});

test('聊天紀錄：模擬器來源僅在 source=all 查詢中顯示', async (t) => {
  const { base, close } = await startServer({ enableLoadingAnimation: false });
  t.after(close);

  const clearRes = await postJson(base, '/api/admin/chat-logs/clear', {});
  assert.equal(clearRes.status, 200);

  const simulateRes = await postJson(base, '/api/line/simulate', {
    text: '高維奇',
    userId: 'U-simulated-student',
  });
  assert.equal(simulateRes.status, 200);

  const webhookLogsRes = await fetch(`${base}/api/admin/chat-logs?source=webhook`);
  assert.equal(webhookLogsRes.status, 200);
  const webhookLogs = await webhookLogsRes.json();
  assert.equal(webhookLogs.total, 0);
  assert.deepEqual(webhookLogs.logs, []);

  const allLogsRes = await fetch(`${base}/api/admin/chat-logs?source=all`);
  assert.equal(allLogsRes.status, 200);
  const allLogs = await allLogsRes.json();
  assert.equal(allLogs.total, 1);
  assert.equal(allLogs.logs.length, 1);
  assert.equal(allLogs.logs[0].source, 'simulate');
});

async function seedChatTopicFixtures(base) {
  const clearRes = await postJson(base, '/api/admin/chat-logs/clear', {});
  assert.equal(clearRes.status, 200);

  const questions = [
    { text: '不動產經紀人考試有哪些考科？' },
    { text: '高普考行政學該如何準備？' },
    { text: 'teacher=高維奇', eventType: 'postback', postbackData: 'teacher=高維奇' },
    { text: '嗨，今天天氣真好。' },
  ];
  for (const [index, question] of questions.entries()) {
    const res = await postJson(base, '/api/line/simulate', {
      ...question,
      userId: `U-topic-insights-${index}`,
    });
    assert.equal(res.status, 200);
  }
  return questions;
}

test('主題分析：依不同提問分類並彙整數量、比例與熱門問題', async (t) => {
  const { base, close } = await startServer({ enableLoadingAnimation: false });
  t.after(close);

  const questions = await seedChatTopicFixtures(base);
  const res = await fetch(`${base}/api/admin/chat-topics?source=simulate`);
  assert.equal(res.status, 200);
  const summary = await res.json();
  assert.equal(summary.total, 4);
  assert.deepEqual(
    summary.topics.map(({ topic, count, percent }) => ({ topic, count, percent })),
    [
      { topic: '高普考・行政與政治', count: 1, percent: 25 },
      { topic: '不動產與地政證照', count: 1, percent: 25 },
      { topic: '依老師找書', count: 1, percent: 25 },
      { topic: '備考方法與閒聊諮詢', count: 1, percent: 25 },
    ],
  );
  const topQuestions = Object.fromEntries(
    summary.topics.map(({ topic, topQuestions: items }) => [topic, items]),
  );
  assert.deepEqual(topQuestions, {
    '高普考・行政與政治': [questions[1].text],
    '不動產與地政證照': [questions[0].text],
    '依老師找書': [questions[2].text],
    '備考方法與閒聊諮詢': [questions[3].text],
  });
});

test('聊天紀錄：依 topic 篩選且仍附帶主題摘要', async (t) => {
  const { base, close } = await startServer({ enableLoadingAnimation: false });
  t.after(close);

  const questions = await seedChatTopicFixtures(base);
  const topic = '依老師找書';
  const res = await fetch(
    `${base}/api/admin/chat-logs?source=simulate&topic=${encodeURIComponent(topic)}`,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.logs.length, 1);
  assert.equal(body.logs[0].topic, topic);
  assert.equal(body.logs[0].userText, questions[2].text);
  assert.ok(body.logs.every((log) => log.topic === topic));

  assert.ok(body.topicSummary);
  assert.equal(body.topicSummary.total, 4);
  assert.equal(body.topicSummary.topics.length, 4);
  assert.deepEqual(
    body.topicSummary.topics.map(({ topic: summaryTopic, count, percent }) => ({
      topic: summaryTopic,
      count,
      percent,
    })),
    [
      { topic: '高普考・行政與政治', count: 1, percent: 25 },
      { topic: '不動產與地政證照', count: 1, percent: 25 },
      { topic: '依老師找書', count: 1, percent: 25 },
      { topic: '備考方法與閒聊諮詢', count: 1, percent: 25 },
    ],
  );
});
