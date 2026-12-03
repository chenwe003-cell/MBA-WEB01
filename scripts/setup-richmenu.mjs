#!/usr/bin/env node
/**
 * scripts/setup-richmenu.mjs
 * 一鍵建立並發布「4 格常春藤風格」LINE Rich Menu。
 *
 * 特色：
 *   - 零 npm 套件（僅 Node.js 內建模組 + 系統 google-chrome-stable）
 *   - 從 .env 讀取 LINE_CHANNEL_ACCESS_TOKEN（也可用環境變數覆寫）
 *   - 從 cloudflared.log 或 --web-url 取得目前 https tunnel 網址
 *   - 以 headless Chrome 將 2500×843 HTML 模板渲染成 PNG
 *   - 建立 rich menu → 上傳圖片 → 設為預設 → 驗證 → 清理同名舊選單
 *   - 全程不列印明文 token
 *
 * 用法：
 *   node scripts/setup-richmenu.mjs
 *   node scripts/setup-richmenu.mjs --web-url https://xxxx.trycloudflare.com
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');
const CLOUDFLARED_LOG = path.join(ROOT, 'cloudflared.log');
const PREVIEW_HTML = path.join(__dirname, 'richmenu.html');
const PREVIEW_PNG = path.join(__dirname, 'richmenu.png');

const RICHMENU_NAME = '知識達找書選單';
const CHAT_BAR_TEXT = '找書選單';
const IMAGE_WIDTH = 2500;
const IMAGE_HEIGHT = 843;
const CELL_WIDTH = 625;
const MAX_IMAGE_BYTES = 1024 * 1024;

const API = {
  create: 'https://api.line.me/v2/bot/richmenu',
  list: 'https://api.line.me/v2/bot/richmenu/list',
  content: (id) => `https://api-data.line.me/v2/bot/richmenu/${id}/content`,
  setDefault: (id) => `https://api.line.me/v2/bot/user/all/richmenu/${id}`,
  getDefault: 'https://api.line.me/v2/bot/user/all/richmenu',
  remove: (id) => `https://api.line.me/v2/bot/richmenu/${id}`,
};

/* ------------------------------------------------------------------ *
 * 參數與環境
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const opts = { webUrl: '', name: RICHMENU_NAME, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--web-url') {
      opts.webUrl = argv[i + 1] || '';
      i += 1;
    } else if (arg.startsWith('--web-url=')) {
      opts.webUrl = arg.slice('--web-url='.length);
    } else if (arg === '--name') {
      opts.name = argv[i + 1] || RICHMENU_NAME;
      i += 1;
    } else if (arg.startsWith('--name=')) {
      opts.name = arg.slice('--name='.length);
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    }
  }

  return opts;
}

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return {};

  const env = {};
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/u);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[match[1]] = value;
  }
  return env;
}

function findTunnelUrl(logPath) {
  if (!existsSync(logPath)) return '';
  const text = readFileSync(logPath, 'utf8');
  const matches = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/giu);
  return matches ? matches[matches.length - 1] : '';
}

function normalizeWebUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`無效的網址：${raw}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`Rich Menu 的 URI 必須是 https，目前為 ${parsed.protocol}`);
  }

  const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/u, '');
  return `${parsed.origin}${pathname}`;
}

/* ------------------------------------------------------------------ *
 * HTML 模板（2500×843，四格各 625px）
 * ------------------------------------------------------------------ */

const PANELS = [
  {
    index: '01',
    badge: '師',
    title: '老師列表',
    sub: '21 位名師・著作一次看',
    hint: '點我查詢',
    bg: '#00ADA9',
    fg: '#FFFFFF',
    tone: 'light',
  },
  {
    index: '02',
    badge: '考',
    title: '高普考用書',
    sub: '18 本考試用書',
    hint: '點我看書',
    bg: '#FFCC4D',
    fg: '#1E3A5F',
    tone: 'dark',
  },
  {
    index: '03',
    badge: '地',
    title: '不動產<br />地政士',
    sub: '證照考用書 10 本',
    hint: '點我查詢',
    bg: '#6E8AE6',
    fg: '#FFFFFF',
    tone: 'light',
    twoLine: true,
  },
  {
    index: '04',
    badge: '網',
    title: '網頁版找書',
    sub: '完整書展・依老師分組',
    hint: '開啟網頁',
    bg: '#1E3A5F',
    fg: '#FFFFFF',
    tone: 'light',
  },
];

function buildHtml() {
  const panels = PANELS.map((panel) => `
    <section class="panel${panel.tone === 'dark' ? ' dark' : ''}${panel.twoLine ? ' two-line' : ''}"
             style="background:${panel.bg};color:${panel.fg}">
      <span class="ring" aria-hidden="true"></span>
      <span class="orb" aria-hidden="true"></span>
      <span class="index">${panel.index}</span>
      <span class="badge"><span>${panel.badge}</span></span>
      <h1 class="title">${panel.title}</h1>
      <p class="sub">${panel.sub}</p>
      <span class="hint">${panel.hint} <span class="arrow">→</span></span>
    </section>`).join('');

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8" />
<title>知識達找書選單</title>
<style>
  @page { size: ${IMAGE_WIDTH}px ${IMAGE_HEIGHT}px; margin: 0; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body {
    width: ${IMAGE_WIDTH}px;
    height: ${IMAGE_HEIGHT}px;
    overflow: hidden;
    background: #FFFFFF;
  }
  body {
    font-family: "Noto Sans CJK TC", "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }
  .menu { display: flex; width: ${IMAGE_WIDTH}px; height: ${IMAGE_HEIGHT}px; }

  .panel {
    position: relative;
    width: ${CELL_WIDTH}px;
    height: ${IMAGE_HEIGHT}px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding: 148px 46px 0;
    text-align: center;
  }
  /* 白色細分隔線（覆蓋式，不影響 625px 點擊區） */
  .panel:not(:last-child)::after {
    content: "";
    position: absolute;
    top: 0;
    right: 0;
    width: 4px;
    height: 100%;
    background: #FFFFFF;
    z-index: 3;
  }

  .ring {
    position: absolute;
    top: -86px;
    left: -92px;
    width: 240px;
    height: 240px;
    border: 18px solid rgba(255, 255, 255, 0.14);
    border-radius: 50%;
  }
  .orb {
    position: absolute;
    right: -190px;
    bottom: -220px;
    width: 540px;
    height: 540px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.13);
  }
  .panel.dark .ring { border-color: rgba(30, 58, 95, 0.10); }
  .panel.dark .orb { background: rgba(30, 58, 95, 0.09); }

  .index {
    position: absolute;
    top: 40px;
    right: 44px;
    font-size: 30px;
    font-weight: 500;
    letter-spacing: 6px;
    opacity: 0.55;
  }

  .badge {
    position: relative;
    width: 150px;
    height: 150px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.18);
    border: 2px solid rgba(255, 255, 255, 0.42);
    box-shadow: 0 14px 40px rgba(15, 23, 42, 0.12);
    margin-bottom: 34px;
  }
  .badge > span {
    font-size: 74px;
    font-weight: 900;
    line-height: 1;
    letter-spacing: 2px;
  }
  .panel.dark .badge {
    background: rgba(30, 58, 95, 0.10);
    border-color: rgba(30, 58, 95, 0.24);
  }

  .title {
    width: 100%;
    min-height: 208px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 94px;
    font-weight: 900;
    line-height: 1.1;
    letter-spacing: 2px;
    text-shadow: 0 4px 18px rgba(15, 23, 42, 0.12);
  }
  .panel.dark .title { text-shadow: none; }
  .two-line .title { font-size: 88px; line-height: 1.16; letter-spacing: 4px; }

  .sub {
    margin-top: 20px;
    font-size: 36px;
    font-weight: 500;
    line-height: 1.4;
    letter-spacing: 1px;
    opacity: 0.94;
  }

  .hint {
    margin-top: 46px;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 30px;
    font-weight: 700;
    letter-spacing: 1px;
    padding: 14px 36px;
    border: 2px solid rgba(255, 255, 255, 0.52);
    border-radius: 999px;
  }
  .panel.dark .hint { border-color: rgba(30, 58, 95, 0.34); }
  .hint .arrow { font-size: 32px; line-height: 1; }
</style>
</head>
<body>
  <div class="menu">${panels}
  </div>
</body>
</html>
`;
}

/* ------------------------------------------------------------------ *
 * 渲染 PNG
 * ------------------------------------------------------------------ */

function findChrome() {
  const candidates = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'];
  for (const bin of candidates) {
    const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000 });
    if (!probe.error && probe.status === 0) return bin;
  }
  throw new Error('找不到 google-chrome-stable，請先安裝 Chrome');
}

function renderPng(htmlPath, pngPath) {
  const chrome = findChrome();
  const profileDir = mkdtempSync(path.join(tmpdir(), 'mba-richmenu-chrome-'));

  try {
    const result = spawnSync(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--force-device-scale-factor=1',
      `--user-data-dir=${profileDir}`,
      `--window-size=${IMAGE_WIDTH},${IMAGE_HEIGHT}`,
      '--virtual-time-budget=2000',
      '--default-background-color=FFFFFFFF',
      `--screenshot=${pngPath}`,
      `file://${htmlPath}`,
    ], { encoding: 'utf8', timeout: 60000 });

    if (result.error) throw result.error;
    if (result.status !== 0) {
      const detail = String(result.stderr || '').split('\n').slice(-3).join(' ').trim();
      throw new Error(`Chrome 渲染失敗（exit ${result.status}）${detail ? `：${detail}` : ''}`);
    }
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
  }

  if (!existsSync(pngPath)) throw new Error('Chrome 未產生 PNG');

  const buffer = readFileSync(pngPath);
  const size = readPngSize(buffer);
  if (!size) throw new Error('輸出檔案不是有效 PNG');
  if (size.width !== IMAGE_WIDTH || size.height !== IMAGE_HEIGHT) {
    throw new Error(`PNG 尺寸不符：${size.width}×${size.height}（應為 ${IMAGE_WIDTH}×${IMAGE_HEIGHT}）`);
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(`PNG 超過 LINE 1MB 上限（${Math.round(buffer.length / 1024)} KB）`);
  }

  return { buffer, width: size.width, height: size.height, bytes: buffer.length };
}

function readPngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/* ------------------------------------------------------------------ *
 * LINE API
 * ------------------------------------------------------------------ */

function redact(text, token) {
  let value = String(text ?? '');
  if (token && token.length >= 4) value = value.split(token).join('[redacted]');
  return value.slice(0, 400);
}

async function lineRequest(url, { method = 'GET', token, body, contentType } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (contentType) headers['Content-Type'] = contentType;

  const res = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(20000),
  });

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }

  return { status: res.status, ok: res.ok, data, raw };
}

function ensureOk(result, action, token) {
  if (result.ok) return result;
  const message = result.data && result.data.message ? result.data.message : result.raw;
  throw new Error(`${action} 失敗（HTTP ${result.status}）：${redact(message, token)}`);
}

async function listRichMenus(token) {
  const result = ensureOk(await lineRequest(API.list, { token }), '列出 Rich Menu', token);
  return Array.isArray(result.data && result.data.richmenus) ? result.data.richmenus : [];
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

function buildRichMenuPayload(name, webUrl) {
  return {
    size: { width: IMAGE_WIDTH, height: IMAGE_HEIGHT },
    selected: true,
    name,
    chatBarText: CHAT_BAR_TEXT,
    areas: [
      {
        bounds: { x: 0, y: 0, width: CELL_WIDTH, height: IMAGE_HEIGHT },
        action: { type: 'message', text: '老師列表' },
      },
      {
        bounds: { x: CELL_WIDTH, y: 0, width: CELL_WIDTH, height: IMAGE_HEIGHT },
        action: { type: 'message', text: '高普考' },
      },
      {
        bounds: { x: CELL_WIDTH * 2, y: 0, width: CELL_WIDTH, height: IMAGE_HEIGHT },
        action: { type: 'message', text: '不動產經紀人' },
      },
      {
        bounds: { x: CELL_WIDTH * 3, y: 0, width: CELL_WIDTH, height: IMAGE_HEIGHT },
        action: { type: 'uri', uri: `${webUrl}/` },
      },
    ],
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    console.log('用法：node scripts/setup-richmenu.mjs [--web-url https://xxx.trycloudflare.com] [--name 選單名稱]');
    return;
  }

  const fileEnv = loadEnvFile(ENV_PATH);
  const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || fileEnv.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
  if (!token) {
    throw new Error('找不到 LINE_CHANNEL_ACCESS_TOKEN（請設定 .env 或環境變數）');
  }

  const webUrl = normalizeWebUrl(
    opts.webUrl || process.env.WEB_URL || fileEnv.WEB_URL || findTunnelUrl(CLOUDFLARED_LOG),
  );
  if (!webUrl) {
    throw new Error('找不到 tunnel 網址：請以 --web-url 指定，或確認 cloudflared.log 已產生 trycloudflare 網址');
  }

  console.log('▶ 知識達 4 格 Rich Menu 發布流程');
  console.log(`  Web URL：${webUrl}/`);
  console.log(`  Token：已載入（${token.length} 字元，僅存於記憶體，不會輸出）`);

  // 1) 渲染圖片
  writeFileSync(PREVIEW_HTML, buildHtml(), 'utf8');
  const image = renderPng(PREVIEW_HTML, PREVIEW_PNG);
  console.log(`[1/6] 渲染完成：${image.width}×${image.height}，${Math.round(image.bytes / 1024)} KB`);
  console.log(`      HTML：${path.relative(ROOT, PREVIEW_HTML)}`);
  console.log(`      PNG ：${path.relative(ROOT, PREVIEW_PNG)}`);

  // 2) 建立 rich menu
  const payload = buildRichMenuPayload(opts.name, webUrl);
  const created = ensureOk(
    await lineRequest(API.create, {
      method: 'POST',
      token,
      body: JSON.stringify(payload),
      contentType: 'application/json',
    }),
    '建立 Rich Menu',
    token,
  );
  const richMenuId = created.data && created.data.richMenuId;
  if (!richMenuId) throw new Error('建立 Rich Menu 未回傳 richMenuId');
  console.log(`[2/6] 建立成功：richMenuId=${richMenuId}`);

  try {
    // 3) 上傳圖片
    const uploaded = await lineRequest(API.content(richMenuId), {
      method: 'POST',
      token,
      body: new Uint8Array(image.buffer),
      contentType: 'image/png',
    });
    ensureOk(uploaded, '上傳 Rich Menu 圖片', token);
    console.log(`[3/6] 圖片上傳成功（HTTP ${uploaded.status}）`);

    // 4) 設為預設選單
    const applied = await lineRequest(API.setDefault(richMenuId), { method: 'POST', token });
    ensureOk(applied, '設為預設 Rich Menu', token);
    console.log(`[4/6] 設為預設成功（HTTP ${applied.status}）`);

    // 5) 驗證
    const current = ensureOk(await lineRequest(API.getDefault, { token }), '驗證預設 Rich Menu', token);
    const currentId = current.data && current.data.richMenuId;
    if (currentId !== richMenuId) {
      throw new Error(`驗證失敗：預設 richMenuId=${currentId || '(空)'}，預期 ${richMenuId}`);
    }
    console.log(`[5/6] 驗證成功：GET /v2/bot/user/all/richmenu → ${currentId}`);

    // 6) 清理同名舊選單（保留剛建立的）
    let removed = 0;
    if (opts.name) {
      const menus = await listRichMenus(token);
      const stale = menus.filter((menu) => menu.name === opts.name && menu.richMenuId !== richMenuId);
      for (const menu of stale) {
        const deleted = await lineRequest(API.remove(menu.richMenuId), { method: 'DELETE', token });
        if (deleted.ok) {
          removed += 1;
          console.log(`      已刪除舊選單：${menu.richMenuId}`);
        } else {
          console.warn(`      ⚠ 無法刪除 ${menu.richMenuId}（HTTP ${deleted.status}）`);
        }
      }
    }
    console.log(`[6/6] 清理同名舊選單：${removed} 筆`);

    console.log('');
    console.log('✅ Rich Menu 已發布');
    console.log(`   richMenuId：${richMenuId}`);
    console.log(`   名稱：${opts.name}`);
    console.log('   四格：老師列表 / 高普考用書 / 不動產・地政士 / 網頁版找書');
    console.log(`   圖片：${path.relative(ROOT, PREVIEW_PNG)}（${Math.round(statSync(PREVIEW_PNG).size / 1024)} KB）`);
  } catch (error) {
    // 失敗時移除剛建立、尚未成為預設的選單，避免留下孤兒
    try {
      await lineRequest(API.remove(richMenuId), { method: 'DELETE', token });
      console.warn(`↩ 已回滾並刪除 ${richMenuId}`);
    } catch {
      /* 忽略回滾錯誤 */
    }
    throw error;
  }
}

main().catch((error) => {
  console.error(`✖ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
