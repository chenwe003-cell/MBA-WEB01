import http from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAllBooks, getTeacherDirectory, searchBooks } from './src/bookSearch.mjs';
import { verifyLineSignature, buildReplyMessagesForInput, handleWebhookEvents } from './src/lineHandler.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = __dirname;

const STATIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/admin': 'admin.html',
  '/admin.html': 'admin.html',
  '/line-simulator.html': 'line-simulator.html',
  '/books-data.json': 'books-data.json',
  '/styles/ivy-theme.css': 'styles/ivy-theme.css',
};

const ADMIN_ENDPOINTS = [
  '/',
  '/admin',
  '/line-simulator.html',
  '/api/health',
  '/api/books',
  '/api/line/simulate',
  '/webhook/line',
];

const ENV_PATH = path.join(PUBLIC_ROOT, '.env');
const ENV_KEY_MAP = {
  channelSecret: 'LINE_CHANNEL_SECRET',
  channelAccessToken: 'LINE_CHANNEL_ACCESS_TOKEN',
  dryRun: 'LINE_DRY_RUN',
  llmProvider: 'LLM_PROVIDER',
  llmApiKey: 'LLM_API_KEY',
  llmModel: 'LLM_MODEL',
  llmBaseUrl: 'LLM_BASE_URL',
  nvidiaApiKey: 'NVIDIA_API_KEY',
};

// 管理 API llm* 欄位 → llmConfig 內部鍵名
const LLM_FIELD_MAP = {
  llmProvider: 'provider',
  llmApiKey: 'apiKey',
  llmModel: 'model',
  llmBaseUrl: 'baseUrl',
  nvidiaApiKey: 'nvidiaApiKey',
};

// 絕不回傳明文的敏感欄位（回應中僅以布林旗標呈現）
const SECRET_FIELDS = new Set(['channelSecret', 'channelAccessToken', 'llmApiKey', 'nvidiaApiKey']);

const LLM_PROVIDERS = new Set(['gemini', 'openai']);

function buildLlmConfig(custom = {}) {
  return {
    provider: custom.provider ?? process.env.LLM_PROVIDER ?? 'gemini',
    apiKey: custom.apiKey ?? process.env.LLM_API_KEY ?? process.env.GEMINI_API_KEY ?? '',
    // NVIDIA NIM 備援金鑰：相容 NVIDIA_API_KEY / LLM_NVIDIA_KEY / LLM_Nvida_KEY
    nvidiaApiKey: custom.nvidiaApiKey
      ?? process.env.NVIDIA_API_KEY
      ?? process.env.LLM_NVIDIA_KEY
      ?? process.env.LLM_Nvida_KEY
      ?? '',
    model: custom.model ?? process.env.LLM_MODEL ?? 'auto',
    baseUrl: custom.baseUrl ?? process.env.LLM_BASE_URL ?? '',
    timeoutMs: custom.timeoutMs,
  };
}

/** 動態載入 t11 的模型池狀態（模組未提供時回 null，不影響主流程） */
async function loadModelPoolStatus(flags = {}) {
  try {
    const mod = await import('./src/aiConcierge.mjs');
    if (typeof mod.getModelPoolStatus !== 'function') return null;
    const result = mod.getModelPoolStatus({
      hasGoogleKey: Boolean(flags.hasGoogleKey),
      hasNvidiaKey: Boolean(flags.hasNvidiaKey),
    });
    return result && typeof result.then === 'function' ? await result : result;
  } catch {
    return null;
  }
}

/** 動態載入 t11 的聊天紀錄模組（未交付時回 null） */
async function loadChatLogModule() {
  try {
    return await import('./src/chatLog.mjs');
  } catch {
    return null;
  }
}

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

function loadDotEnv() {
  const envPath = path.join(PUBLIC_ROOT, '.env');
  return readFile(envPath, 'utf8')
    .then((text) => {
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!key || process.env[key] !== undefined) continue;
        let value = trimmed.slice(eq + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
    })
    .catch(() => {});
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const BODY_LIMIT = 1024 * 1024; // 1 MB

function sendJson(res, status, obj, headOnly = false) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...SECURITY_HEADERS,
  });
  res.end(headOnly ? undefined : body);
}

function readRawBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      // 超限後繼續消耗（discard）剩餘資料，讓 socket 正常結束
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

/** 依 Content-Length 提早拒絕超大請求；已回應時回傳 true */
function rejectOversizedByLength(req, res) {
  const len = Number(req.headers['content-length']);
  if (Number.isFinite(len) && len > BODY_LIMIT) {
    req.resume();
    sendJson(res, 413, { ok: false, error: 'Payload too large' });
    return true;
  }
  return false;
}

function serveStaticFile(res, filePath, headOnly = false) {
  const ext = path.extname(filePath).toLowerCase();
  const type = CONTENT_TYPES[ext] || 'application/octet-stream';
  readFile(filePath)
    .then((data) => {
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        ...SECURITY_HEADERS,
      });
      res.end(headOnly ? undefined : data);
    })
    .catch(() => sendJson(res, 404, { ok: false, error: 'Not found' }));
}

/** 僅允許本機 loopback 存取管理 API */
function isLoopback(req) {
  const addr = req.socket.remoteAddress || '';
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1'
  );
}

/** 將 key=value 寫入/更新專案 .env（保留其他行，原子替換） */
async function updateDotEnvFile(entries) {
  let lines = [];
  try {
    lines = (await readFile(ENV_PATH, 'utf8')).split(/\r?\n/);
  } catch {
    lines = [];
  }

  const pending = new Map(Object.entries(entries));
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim();
        if (pending.has(key)) {
          out.push(`${key}=${pending.get(key)}`);
          pending.delete(key);
          continue;
        }
      }
    }
    out.push(line);
  }
  for (const [key, value] of pending) {
    out.push(`${key}=${value}`);
  }

  // 去除尾端空行後補一個換行
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  const tmpPath = `${ENV_PATH}.tmp`;
  await writeFile(tmpPath, out.join('\n') + '\n', 'utf8');
  await rename(tmpPath, ENV_PATH);
}

/** 驗證管理設定欄位；回傳正規化物件或錯誤訊息 */
function parseAdminConfig(payload) {
  const updates = {};
  const errors = [];

  for (const field of Object.keys(ENV_KEY_MAP)) {
    if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
    const value = payload[field];

    if (field === 'dryRun') {
      if (typeof value !== 'boolean') {
        errors.push('dryRun 必須為 boolean');
      } else {
        updates[field] = value;
      }
      continue;
    }

    if (field === 'llmProvider' && value !== '' && value !== null && value !== undefined) {
      const v = String(value).trim().toLowerCase();
      if (!LLM_PROVIDERS.has(v)) {
        errors.push(`llmProvider 僅支援 ${[...LLM_PROVIDERS].join(' / ')}`);
        continue;
      }
    }

    if (value === null || value === undefined || value === '') {
      updates[field] = '';
      continue;
    }
    if (typeof value !== 'string') {
      errors.push(`${field} 必須為字串`);
      continue;
    }
    // 防止 .env 注入：拒絕換行與控制字元
    if (/[\r\n\0]/.test(value)) {
      errors.push(`${field} 不可包含換行或控制字元`);
      continue;
    }
    updates[field] = value.trim();
  }

  if (errors.length) return { error: errors.join('; ') };
  if (!Object.keys(updates).length) return { error: '未提供任何可更新欄位' };
  return { updates };
}

export function createAppServer(customConfig = {}) {
  const config = {
    channelSecret: customConfig.channelSecret ?? process.env.LINE_CHANNEL_SECRET,
    channelAccessToken: customConfig.channelAccessToken ?? process.env.LINE_CHANNEL_ACCESS_TOKEN,
    dryRun: customConfig.dryRun ?? (process.env.LINE_DRY_RUN === 'true' || process.env.LINE_DRY_RUN === '1'),
    allowUnsignedDev: customConfig.allowUnsignedDev ?? process.env.ALLOW_UNSIGNED_WEBHOOK === 'true',
    fetchImpl: customConfig.fetchImpl ?? globalThis.fetch,
    llmConfig: buildLlmConfig(customConfig.llmConfig),
    syncWebhook: customConfig.syncWebhook !== false,
    enableLoadingAnimation: customConfig.enableLoadingAnimation,
  };

  const startedAt = Date.now();

  const buildStatus = () => {
    const addr = server.address();
    return {
      ok: true,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      port: addr ? addr.port : null,
      bookCount: getAllBooks().length,
      teacherCount: getTeacherDirectory().length,
      lineConfigured: {
        hasSecret: Boolean(config.channelSecret),
        hasAccessToken: Boolean(config.channelAccessToken),
      },
      dryRun: config.dryRun || !config.channelAccessToken,
      aiConfigured: {
        enabled: Boolean(config.llmConfig.apiKey || config.llmConfig.nvidiaApiKey),
        provider: config.llmConfig.provider,
        model: config.llmConfig.model,
        hasApiKey: Boolean(config.llmConfig.apiKey),
        ...(config.llmConfig.nvidiaApiKey ? { hasNvidiaKey: true } : {}),
        hasBaseUrl: Boolean(config.llmConfig.baseUrl),
      },
      endpoints: ADMIN_ENDPOINTS,
    };
  };

  const server = http.createServer(async (req, res) => {
    try {
      // F-03：拒絕 protocol-relative 形式（//host 會被 URL 解析成 host）
      if (req.url.startsWith('//')) {
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }

      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;
      const headOnly = req.method === 'HEAD';
      const isGet = req.method === 'GET' || headOnly;

      // ---- 管理 API：僅限本機 loopback ----
      if (
        pathname === '/api/admin/status'
        || pathname === '/api/admin/config'
        || pathname === '/api/admin/chat-logs'
        || pathname === '/api/admin/chat-logs/clear'
        || pathname === '/api/admin/chat-topics'
      ) {
        if (!isLoopback(req)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden: loopback only' });
        }

        // ---- 學員聊天紀錄 ----
        if (isGet && pathname === '/api/admin/chat-logs') {
          const mod = await loadChatLogModule();
          if (!mod || typeof mod.getChatLogs !== 'function') {
            return sendJson(res, 200, { ok: true, total: 0, logs: [] }, headOnly);
          }
          const source = url.searchParams.get('source') || 'webhook';
          const q = url.searchParams.get('q') || '';
          const topic = url.searchParams.get('topic') || '';
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 200);
          try {
            const result = await mod.getChatLogs({ source, q, topic, limit });
            const logs = Array.isArray(result) ? result : (Array.isArray(result?.logs) ? result.logs : []);
            const total = typeof result?.total === 'number' ? result.total : logs.length;
            const topicSummary = typeof mod.getChatTopicSummary === 'function'
              ? mod.getChatTopicSummary({ source, q })
              : null;
            return sendJson(res, 200, { ok: true, total, logs, topicSummary }, headOnly);
          } catch {
            return sendJson(res, 500, { ok: false, error: '無法讀取聊天紀錄' });
          }
        }

        // ---- 學員詢問主題分析 ----
        if (isGet && pathname === '/api/admin/chat-topics') {
          const mod = await loadChatLogModule();
          if (!mod || typeof mod.getChatTopicSummary !== 'function') {
            return sendJson(res, 200, { ok: true, total: 0, topics: [] }, headOnly);
          }
          const source = url.searchParams.get('source') || 'webhook';
          const q = url.searchParams.get('q') || '';
          try {
            const summary = await mod.getChatTopicSummary({ source, q });
            return sendJson(res, 200, { ok: true, ...summary }, headOnly);
          } catch {
            return sendJson(res, 500, { ok: false, error: '無法彙整主題分析' });
          }
        }

        if (req.method === 'POST' && pathname === '/api/admin/chat-logs/clear') {
          const mod = await loadChatLogModule();
          if (mod && typeof mod.clearChatLogs === 'function') {
            try {
              await mod.clearChatLogs();
            } catch {
              return sendJson(res, 500, { ok: false, error: '清空聊天紀錄失敗' });
            }
          }
          return sendJson(res, 200, { ok: true });
        }

        if (isGet && pathname === '/api/admin/status') {
          const status = buildStatus();
          const pool = await loadModelPoolStatus({
            hasGoogleKey: Boolean(config.llmConfig.apiKey),
            hasNvidiaKey: Boolean(config.llmConfig.nvidiaApiKey),
          });
          if (pool != null) status.aiConfigured.modelPool = pool;
          return sendJson(res, 200, status, headOnly);
        }

        if (req.method === 'POST' && pathname === '/api/admin/config') {
          if (rejectOversizedByLength(req, res)) return;
          const rawBody = await readRawBody(req, 64 * 1024);
          let payload;
          try {
            payload = JSON.parse(rawBody.toString('utf8') || '{}');
          } catch {
            return sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return sendJson(res, 400, { ok: false, error: 'JSON body 必須為物件' });
          }

          const parsed = parseAdminConfig(payload);
          if (parsed.error) {
            return sendJson(res, 400, { ok: false, error: parsed.error });
          }

          const envEntries = {};
          for (const [field, value] of Object.entries(parsed.updates)) {
            if (field === 'channelSecret') {
              config.channelSecret = value;
            } else if (field === 'channelAccessToken') {
              config.channelAccessToken = value;
            } else if (field === 'dryRun') {
              config.dryRun = value;
              envEntries[ENV_KEY_MAP[field]] = value ? 'true' : 'false';
              continue;
            } else if (LLM_FIELD_MAP[field]) {
              config.llmConfig[LLM_FIELD_MAP[field]] = value;
            }
            envEntries[ENV_KEY_MAP[field]] = value;
          }

          try {
            await updateDotEnvFile(envEntries);
          } catch {
            return sendJson(res, 500, { ok: false, error: '無法寫入 .env' });
          }

          // 敏感欄位絕不回傳明文，僅以布林旗標呈現
          const safeUpdated = {};
          for (const [field, value] of Object.entries(parsed.updates)) {
            safeUpdated[field] = SECRET_FIELDS.has(field) ? Boolean(value) : value;
          }

          const status = { ok: true, updated: safeUpdated, ...buildStatus() };
          const pool = await loadModelPoolStatus({
            hasGoogleKey: Boolean(config.llmConfig.apiKey),
            hasNvidiaKey: Boolean(config.llmConfig.nvidiaApiKey),
          });
          if (pool != null) status.aiConfigured.modelPool = pool;
          return sendJson(res, 200, status);
        }

        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }

      if (isGet && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          bookCount: getAllBooks().length,
          teacherCount: getTeacherDirectory().length,
          lineConfigured: {
            hasSecret: Boolean(config.channelSecret),
            hasAccessToken: Boolean(config.channelAccessToken),
          },
          dryRun: config.dryRun || !config.channelAccessToken,
        }, headOnly);
      }

      if (isGet && pathname === '/api/books') {
        const q = url.searchParams.get('q');
        if (q === null) {
          return sendJson(res, 200, {
            ok: true,
            total: getAllBooks().length,
            books: getAllBooks(),
            teachers: getTeacherDirectory(),
          }, headOnly);
        }
        return sendJson(res, 200, { ok: true, ...searchBooks(q) }, headOnly);
      }

      if (req.method === 'POST' && pathname === '/webhook/line') {
        if (rejectOversizedByLength(req, res)) return;
        const rawBody = await readRawBody(req);

        if (!config.channelSecret) {
          if (!config.allowUnsignedDev) {
            return sendJson(res, 503, { ok: false, error: 'LINE_CHANNEL_SECRET not configured' });
          }
        } else {
          const signature = req.headers['x-line-signature'];
          if (!verifyLineSignature(rawBody, signature, config.channelSecret)) {
            return sendJson(res, 401, { ok: false, error: 'Invalid LINE signature' });
          }
        }

        let body;
        try {
          body = JSON.parse(rawBody.toString('utf8') || '{}');
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
        }

        const events = body.events || [];
        const options = {
          channelAccessToken: config.channelAccessToken,
          dryRun: config.dryRun,
          fetchImpl: config.fetchImpl,
          llmConfig: config.llmConfig,
          enableLoadingAnimation: config.enableLoadingAnimation,
        };

        // syncWebhook === false 時驗證簽章後立即回 200，背景非同步處理
        if (config.syncWebhook === false) {
          handleWebhookEvents(events, options).catch(() => {});
          return sendJson(res, 200, { ok: true, async: true, handled: 0, replies: [] });
        }

        const result = await handleWebhookEvents(events, options);

        return sendJson(res, 200, { ok: true, handled: result.handled, replies: result.replies });
      }

      if (req.method === 'POST' && pathname === '/api/line/simulate') {
        if (rejectOversizedByLength(req, res)) return;
        const rawBody = await readRawBody(req);
        let payload;
        try {
          payload = JSON.parse(rawBody.toString('utf8') || '{}');
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
        }

        const userId = typeof payload.userId === 'string' && payload.userId.trim()
          ? payload.userId.trim().slice(0, 128)
          : undefined;

        if (payload.resetSession === true && userId) {
          try {
            const sessionMod = await import('./src/chatSession.mjs');
            if (typeof sessionMod.clearSession === 'function') {
              sessionMod.clearSession(userId);
            }
          } catch {
            // chatSession 尚未提供時略過
          }
        }

        // 優先使用混合路由（buildHybridReplyMessages）；t11 交付前自動降級為既有關鍵字檢索
        const lineMod = await import('./src/lineHandler.mjs');
        const hybrid = typeof lineMod.buildHybridReplyMessages === 'function'
          ? lineMod.buildHybridReplyMessages
          : null;

        const input = {
          text: payload.text,
          eventType: payload.eventType,
          postbackData: payload.postbackData,
          userId,
        };

        const simulateStart = Date.now();
        const result = hybrid
          ? await hybrid({ ...input, llmConfig: config.llmConfig, fetchImpl: config.fetchImpl })
          : buildReplyMessagesForInput(input);

        // 記錄模擬器對話，供後台「學員實際聊天紀錄」比對（模組未交付時略過）
        try {
          const cl = await loadChatLogModule();
          if (cl && typeof cl.recordChatLog === 'function') {
            const firstText = Array.isArray(result.messages)
              ? result.messages.find((m) => m && m.type === 'text')?.text || ''
              : '';
            const bookTitles = Array.isArray(result.matched?.books)
              ? result.matched.books.map((b) => b && (b.title || b.name)).filter(Boolean)
              : [];
            await cl.recordChatLog({
              source: 'simulate',
              eventType: payload.eventType || 'message',
              userId: userId || '',
              userText: typeof payload.text === 'string' ? payload.text : '',
              route: result.route ?? result.matched?.route ?? '',
              mode: result.mode ?? '',
              modelUsed: result.modelUsed ?? '',
              attemptedModels: Array.isArray(result.attemptedModels) ? result.attemptedModels : [],
              usedTools: Array.isArray(result.usedTools) ? result.usedTools : [],
              replyPreview: String(firstText).slice(0, 500),
              bookCount: bookTitles.length,
              bookTitles,
              delivered: false,
              status: 0,
              latencyMs: Date.now() - simulateStart,
            });
          }
        } catch {
          // chatLog 寫入失敗不影響回覆
        }

        return sendJson(res, 200, {
          ok: true,
          route: result.route ?? result.matched?.route ?? null,
          mode: result.mode ?? null,
          usedTools: Array.isArray(result.usedTools) ? result.usedTools : [],
          modelUsed: result.modelUsed ?? null,
          attemptedModels: Array.isArray(result.attemptedModels) ? result.attemptedModels : [],
          messages: result.messages,
          matched: result.matched,
        });
      }

      if (isGet && Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
        const filePath = path.join(PUBLIC_ROOT, STATIC_FILES[pathname]);
        return serveStaticFile(res, filePath, headOnly);
      }

      return sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) {
        const isPayloadTooLarge = err && err.statusCode === 413;
        sendJson(res, isPayloadTooLarge ? 413 : 500, {
          ok: false,
          error: isPayloadTooLarge ? 'Payload too large' : 'Internal server error',
        });
      } else {
        res.end();
      }
    }
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  await loadDotEnv();
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`MBA-Web01 server listening on http://localhost:${port}`);
  });
}
