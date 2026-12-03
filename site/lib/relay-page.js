import { esc } from './util.js';
import { renderQrSvg } from './qr.js';

// relay.js 的内容哈希前 10 位（sha256）。修改 public/assets/relay.js 后必须同步更新，
// test/relay-unit.mjs 会校验，避免浏览器拿到旧脚本。
export const RELAY_JS_VERSION = '59f1dd1cb4';

const BASE_CSP = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TURNSTILE_CSP = "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const THEMES = new Set(['warm', 'business', 'minimal']);

// 手机优先：基础样式按 360–430px 编写，再用 min-width 向平板 / 桌面增强。
// 配色、字号、圆角与按钮尺寸与官网 public/assets/site.css 保持一致。
const PAGE_CSS = `
:root, body[data-theme="warm"] {
  --canvas: #FFFFFF;
  --surface: #FFFFFF;
  --surface-soft: #FAF8F6;
  --surface-sunk: #F4EFE8;
  --ink: #17171C;
  --ink-2: #3D3D46;
  --muted: #62626D;
  --line: #ECE5DC;
  --line-strong: #DDD3C7;
  --accent: #E5533A;
  --accent-ink: #B93A23;
  --accent-soft: #FFF1EC;
  --ring: rgba(229, 83, 58, .28);
  --primary: #17171C;
  --primary-hover: #000000;
  --ok: #0F7A55;
  --radius: 16px;
  --radius-lg: 24px;
  --btn-radius: 8px;
  --input-radius: 12px;
  --avatar-radius: 18px;
  --chip-radius: 12px;
  --card-border: 1px solid var(--line);
  --font: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
body[data-theme="business"] {
  --surface-soft: #F6F8FB;
  --surface-sunk: #EDF1F6;
  --ink: #0F172A;
  --ink-2: #334155;
  --muted: #5B6779;
  --line: #E3E8EF;
  --line-strong: #D3DBE6;
  --accent: #2563EB;
  --accent-ink: #1D4ED8;
  --accent-soft: #EEF4FF;
  --ring: rgba(37, 99, 235, .28);
  --primary: #0F172A;
  --primary-hover: #1E3A5F;
  --radius: 12px;
  --radius-lg: 16px;
  --btn-radius: 12px;
  --input-radius: 10px;
  --avatar-radius: 14px;
  --chip-radius: 10px;
}
body[data-theme="minimal"] {
  --surface-soft: #F7F7F7;
  --surface-sunk: #F1F1F1;
  --ink: #111111;
  --ink-2: #333333;
  --muted: #5F5F66;
  --line: #E4E4E7;
  --line-strong: #C9C9CF;
  --accent: #111111;
  --accent-ink: #111111;
  --accent-soft: #F1F1F2;
  --ring: rgba(17, 17, 17, .22);
  --primary: #111111;
  --primary-hover: #2A2A2A;
  --radius: 10px;
  --radius-lg: 12px;
  --btn-radius: 8px;
  --input-radius: 8px;
  --avatar-radius: 10px;
  --chip-radius: 8px;
  --card-border: 1px solid #18181B;
}

*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
html.has-dialog, html.has-dialog body { overflow: hidden; }
body {
  margin: 0;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background: var(--canvas);
  color: var(--ink);
  font-family: var(--font);
  font-size: 16px;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}
a { color: inherit; }
h1, h2, h3, p { margin: 0; }
button, input, select, textarea { font: inherit; color: inherit; }
button { -webkit-tap-highlight-color: transparent; }
[hidden] { display: none !important; }
:focus-visible { outline: 3px solid var(--ring); outline-offset: 2px; }
.sr-only {
  position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}

/* ---------- 顶栏 ---------- */
.bar {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: env(safe-area-inset-top) max(12px, env(safe-area-inset-right)) 0 max(12px, env(safe-area-inset-left));
  min-height: 56px;
}
.brand {
  display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 4px;
  text-decoration: none; font-weight: 700; font-size: 15px; white-space: nowrap;
}
.brand img { width: 24px; height: 24px; display: block; }
.bar-link {
  display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px;
  border: 1px solid var(--line); border-radius: var(--btn-radius); background: var(--surface);
  text-decoration: none; font-size: 14px; font-weight: 600; color: var(--ink-2); white-space: nowrap;
}
.bar-link:hover { border-color: var(--line-strong); color: var(--ink); }

/* ---------- 主卡片 ---------- */
.page {
  flex: 1;
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  padding: 4px max(12px, env(safe-area-inset-right)) 24px max(12px, env(safe-area-inset-left));
}
.sheet {
  background: var(--surface);
  border: var(--card-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.sheet-body { padding: 22px 18px 24px; }

.who { display: grid; grid-template-columns: 60px minmax(0, 1fr); gap: 14px; align-items: start; }
.avatar, .avatar-img { width: 60px; height: 60px; border-radius: var(--avatar-radius); }
.avatar-img { display: block; object-fit: cover; border: 1px solid var(--line); background: var(--surface-soft); }
.avatar { display: grid; place-items: center; user-select: none; }
.avatar-emoji { background: var(--surface-sunk); border: 1px solid var(--line); font-size: 28px; line-height: 1; }
.avatar-mono { background: var(--primary); color: #FFFFFF; font-size: 24px; font-weight: 700; line-height: 1; }
.who-main { min-width: 0; }
.who-name {
  font-size: 24px; font-weight: 800; line-height: 1.25; letter-spacing: -.02em;
  overflow-wrap: anywhere;
}
.who-nick { display: block; margin-top: 2px; font-size: 14px; color: var(--muted); overflow-wrap: anywhere; }
.availability { display: block; margin-top: 6px; color: var(--muted); font-size: 14px; }
.tagline { margin-top: 16px; font-size: 16px; line-height: 1.6; color: var(--ink-2); overflow-wrap: anywhere; }
.meta-line {
  margin-top: 8px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
  font-size: 13px; line-height: 1.5; color: var(--muted);
}
.meta-handle { flex-basis: 100%; font-family: var(--mono); font-size: 12.5px; overflow-wrap: anywhere; }
.meta-sep { display: none; opacity: .45; }

.btn {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  width: 100%; min-height: 52px; padding: 0 22px;
  border: 1px solid transparent; border-radius: var(--btn-radius);
  font-size: 16px; font-weight: 650; line-height: 1.2; text-align: center; text-decoration: none;
  cursor: pointer; transition: background-color .18s ease, border-color .18s ease, transform .12s ease;
}
.btn:active:not(:disabled) { transform: translateY(1px); }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.btn-primary { background: var(--primary); color: #FFFFFF; }
.btn-primary:hover:not(:disabled) { background: var(--primary-hover); }
.btn-secondary { background: var(--surface); color: var(--ink); border-color: var(--line-strong); }
.btn-secondary:hover { border-color: var(--ink); }
.btn.is-copied { background: var(--ok); border-color: var(--ok); color: #FFFFFF; }
.cta-row { margin-top: 20px; }

.card-section { margin-top: 22px; padding-top: 20px; border-top: 1px solid var(--line); }
.section-label { margin: 0 0 12px; font-size: 13px; font-weight: 700; letter-spacing: .04em; color: var(--accent-ink); }
.bio p { font-size: 16px; line-height: 1.75; color: var(--ink-2); overflow-wrap: anywhere; }
.bio p + p { margin-top: 10px; }
.offer-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.offer-list li { font-size: 15.5px; line-height: 1.6; color: var(--ink-2); overflow-wrap: anywhere; }
.offer-list strong { font-weight: 700; color: var(--ink); }
.offer-sep { color: var(--muted); }

.card-share { display: grid; gap: 12px; justify-items: start; align-items: center; }
.card-share h2 { font-size: 18px; }
.card-share p { margin-top: 4px; font-size: 14px; color: var(--muted); }
.card-share .btn { width: auto; min-height: 44px; margin-top: 12px; font-size: 14px; }
.card-share .qr-svg { display: block; width: 184px; max-width: 100%; height: auto; }

.slot-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.slot-chip {
  display: grid; gap: 2px; align-content: center; text-align: left;
  min-height: 56px; padding: 8px 12px;
  border: 1px solid var(--line); border-radius: var(--chip-radius); background: var(--surface);
  color: var(--ink); cursor: pointer; transition: border-color .15s ease, background-color .15s ease;
}
.slot-chip:hover { border-color: var(--accent); background: var(--accent-soft); }
.slot-day { font-size: 12.5px; color: var(--muted); line-height: 1.35; }
.slot-time { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.35; overflow-wrap: anywhere; }
.slot-more { border-style: dashed; color: var(--ink-2); font-size: 14px; font-weight: 600; }
.slot-empty-note { font-size: 15px; line-height: 1.7; color: var(--muted); }

.tags { margin-top: 18px; display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); font-size: 13px; }
.tags span { overflow-wrap: anywhere; }

.card-foot {
  margin-top: 18px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0;
  font-size: 13px; color: var(--muted); text-align: center;
}
.card-foot a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; color: var(--ink-2); font-weight: 600; text-underline-offset: 3px; }
.card-foot a:hover { color: var(--accent-ink); }

/* 手机底部常驻预约按钮（滚过卡片里的按钮后出现） */
.dock {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 20;
  padding: 10px max(12px, env(safe-area-inset-right)) calc(10px + env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  background: rgba(255, 255, 255, .94); border-top: 1px solid var(--line);
  -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
  transform: translateY(110%); transition: transform .25s ease;
}
.dock.is-visible { transform: none; }
body.has-dock .page { padding-bottom: 96px; }

/* ---------- 预约弹窗：手机为底部抽屉，桌面为居中弹窗 ---------- */
.book-dialog {
  margin: auto 0 0;
  padding: 0;
  width: 100%;
  max-width: 100%;
  max-height: calc(100vh - 16px);
  max-height: calc(100dvh - 16px);
  border: 0;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 -12px 40px -12px rgba(15, 23, 42, .28);
  overflow: hidden;
}
.book-dialog[open] { display: flex; flex-direction: column; }
.book-dialog:not([open]) { display: none; }
.book-dialog::backdrop { background: rgba(15, 23, 42, .45); }
.dialog-head {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 10px 10px 18px; border-bottom: 1px solid var(--line);
}
.dialog-title { font-size: 18px; font-weight: 800; line-height: 1.3; letter-spacing: -.01em; overflow-wrap: anywhere; }
.dialog-close {
  flex: none; width: 44px; height: 44px; display: grid; place-items: center;
  border: 0; border-radius: var(--btn-radius); background: var(--surface-sunk); color: var(--ink-2);
  font-size: 22px; line-height: 1; cursor: pointer;
}
.dialog-close:hover { color: var(--ink); background: var(--line); }
.dialog-body {
  flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
  padding: 14px 18px calc(20px + env(safe-area-inset-bottom));
}

.tabs {
  display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; margin-bottom: 16px;
  border-radius: calc(var(--input-radius) + 4px); background: var(--surface-sunk);
}
.tab-btn {
  min-height: 44px; padding: 0 10px; border: 0; border-radius: var(--input-radius);
  background: transparent; color: var(--muted); font-size: 15px; font-weight: 600; cursor: pointer;
}
.tab-btn:hover { color: var(--ink); }
.tab-btn[aria-selected="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 3px rgba(15, 23, 42, .1); }

.booking-form { display: grid; gap: 14px; min-width: 0; }
.field-row { display: grid; gap: 14px; min-width: 0; }
.field { display: grid; gap: 6px; min-width: 0; }
.field > span { font-size: 14px; font-weight: 600; color: var(--ink-2); }
.field-hint { font-weight: 400; color: var(--muted); }
.field input, .field select, .field textarea {
  display: block; width: 100%; min-width: 0; min-height: 48px;
  padding: 0 14px; border: 1px solid var(--line-strong); border-radius: var(--input-radius);
  background-color: var(--surface); color: var(--ink);
  font-size: 16px; line-height: 1.4;
  transition: border-color .15s ease, box-shadow .15s ease;
}
.field textarea { padding: 12px 14px; min-height: 88px; resize: vertical; }
.field select {
  appearance: none; -webkit-appearance: none; padding-right: 40px; cursor: pointer;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%2352525B' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 14px center; background-size: 14px 14px;
}
.field select::picker-icon { display: none; }
.field input::placeholder, .field textarea::placeholder { color: #9A9AA3; }
.field input:focus, .field select:focus, .field textarea:focus {
  outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--ring);
}
.booking-summary {
  padding: 10px 14px; border-radius: var(--input-radius); background: var(--accent-soft);
  color: var(--ink); font-size: 14.5px; line-height: 1.5; font-variant-numeric: tabular-nums;
}
.booking-summary:empty { display: none; }
.privacy-note { font-size: 13px; color: var(--muted); line-height: 1.55; }
.turnstile-slot { min-height: 65px; max-width: 100%; overflow-x: auto; }
.form-output { display: block; font-size: 14.5px; line-height: 1.6; color: #B42318; white-space: pre-line; }
.form-output:empty { display: none; }
.form-output.is-pending { color: var(--muted); }

.empty-panel { padding: 20px 16px; border-radius: var(--radius); background: var(--surface-soft); border: 1px solid var(--line); text-align: center; }
.empty-panel p { font-size: 15px; color: var(--ink-2); }
.empty-panel .empty-sub { margin-top: 6px; font-size: 14px; color: var(--muted); }

.ai-lead { margin-bottom: 12px; font-size: 15px; color: var(--ink-2); }
.ai-prompt {
  margin: 0 0 14px; padding: 14px 16px; border-radius: var(--input-radius);
  background: var(--surface-soft); border: 1px solid var(--line);
  font-family: var(--font); font-size: 15px; line-height: 1.7; color: var(--ink);
  white-space: pre-wrap; overflow-wrap: anywhere;
}

/* ---------- 预约结果页 ---------- */
.status-heading { margin-top: 6px; font-size: 24px; font-weight: 800; line-height: 1.3; letter-spacing: -.02em; }
.status-body { margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--line); }
.status-badge { color: var(--ink); font-weight: 700; }
.status-badge.is-error { color: var(--accent-ink); }
.status-details {
  margin: 14px 0 0; padding: 4px 16px; border-radius: var(--radius);
  background: var(--surface-soft); border: 1px solid var(--line);
}
.status-details > div { display: grid; gap: 2px; padding: 10px 0; }
.status-details > div + div { border-top: 1px solid var(--line); }
.status-details dt { font-size: 13px; color: var(--muted); }
.status-details dd { margin: 0; font-size: 15.5px; color: var(--ink); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.status-time-note { display: block; margin-top: 3px; color: var(--muted); font-size: 13px; }
.status-hint { margin-top: 12px; font-size: 14px; color: var(--muted); }
.status-keep { margin-top: 20px; padding-top: 18px; border-top: 1px solid var(--line); display: grid; gap: 10px; }
.status-keep p { font-size: 14px; color: var(--muted); }

/* ---------- ≥ 640px：平板 / 桌面增强 ---------- */
@media (min-width: 640px) {
  .bar { padding-left: 24px; padding-right: 24px; min-height: 64px; }
  .page { padding: 12px 24px 56px; }
  .sheet-body { padding: 34px 40px 36px; }
  .who { grid-template-columns: 76px minmax(0, 1fr); gap: 20px; }
  .avatar, .avatar-img { width: 76px; height: 76px; }
  .avatar-emoji { font-size: 34px; }
  .avatar-mono { font-size: 30px; }
  .who-name { font-size: 30px; }
  .cta-row { margin-top: 24px; }
  .meta-handle { flex-basis: auto; }
  .meta-sep { display: inline; }
  .slot-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .card-share { grid-template-columns: minmax(0, 1fr) auto; }
  .card-share .qr-svg { width: 168px; }
  .field-row { grid-template-columns: 1fr 1fr; }
  .dock { display: none; }
  body.has-dock .page { padding-bottom: 56px; }
  .book-dialog {
    margin: auto;
    width: min(560px, calc(100% - 48px));
    max-height: min(88vh, 880px);
    border: var(--card-border);
    border-radius: var(--radius-lg);
    box-shadow: 0 28px 64px -20px rgba(15, 23, 42, .32);
  }
  .dialog-head { padding: 14px 14px 14px 24px; }
  .dialog-title { font-size: 20px; }
  .dialog-body { padding: 18px 24px 24px; }
  .status-heading { font-size: 28px; }
  .status-keep { grid-template-columns: 1fr auto; align-items: center; }
  .status-keep .btn { width: auto; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
`;

function resolveTheme(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return THEMES.has(value) ? value : 'warm';
}

const CARD_FOOTER = `<footer class="card-foot">
  <p>用「约我」做的名片 · <a href="/">我也要一个</a></p>
  <p class="disclaimer">独立的小项目，和小豆、Muse 官方没有合作关系。</p>
</footer>`;

const TOP_BAR = `<header class="bar"><a class="brand" href="/"><img src="/favicon.svg" width="24" height="24" alt=""><span>约我 Hit Me Up</span></a><a class="bar-link" href="/">创建我的名片</a></header>`;

function layout(status, title, bodyHtml, { turnstile = false, theme = 'warm', bodyClass = '' } = {}) {
  const safeTheme = resolveTheme(theme);
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><meta name="theme-color" content="#FFFFFF"><title>${esc(title)} · 约我 Hit Me Up</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>${PAGE_CSS}</style></head><body data-theme="${esc(safeTheme)}"${bodyClass ? ` class="${esc(bodyClass)}"` : ''}>${TOP_BAR}${bodyHtml}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': turnstile ? TURNSTILE_CSP : BASE_CSP,
    },
  });
}

function renderAvatar(avatar, name, nickname) {
  const source = String(name || nickname || '约').trim();
  const initial = Array.from(source)[0] || '约';
  if (typeof avatar === 'string' && avatar.startsWith('https://')) {
    // 外链图片加载失败时，由 relay.js 换成首字母头像（CSP 不允许内联 onerror）。
    return `<img class="avatar-img" src="${esc(avatar)}" width="76" height="76" alt="" referrerpolicy="no-referrer" data-initial="${esc(initial)}">`;
  }
  if (typeof avatar === 'string' && avatar.trim()) {
    return `<div class="avatar avatar-emoji" aria-hidden="true">${esc(avatar.trim())}</div>`;
  }
  return `<div class="avatar avatar-mono" aria-hidden="true">${esc(initial)}</div>`;
}

function renderOffer(item) {
  const zhIdx = item.indexOf('：');
  const enIdx = item.indexOf(': ');
  let idx = -1;
  let sepLen = 0;
  if (zhIdx > 0 && (enIdx <= 0 || zhIdx < enIdx)) {
    idx = zhIdx;
    sepLen = 1;
  } else if (enIdx > 0) {
    idx = enIdx;
    sepLen = 2;
  }
  if (idx > 0) {
    return `<li><strong>${esc(item.slice(0, idx))}</strong><span class="offer-sep">${esc(item.slice(idx, idx + sepLen))}</span>${esc(item.slice(idx + sepLen))}</li>`;
  }
  return `<li>${esc(item)}</li>`;
}

function slotFormatters(tz) {
  const range = new Intl.DateTimeFormat('zh-CN', {
    timeZone: tz, month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const day = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: 'numeric', day: 'numeric', weekday: 'short' });
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return {
    range: (start, end) => range.formatRange(new Date(start), new Date(end)),
    chip(start, end) {
      const s = new Date(start);
      const e = new Date(end);
      const sameDay = day.format(s) === day.format(e);
      return { day: day.format(s), time: sameDay ? `${time.format(s)}–${time.format(e)}` : range.formatRange(s, e) };
    },
  };
}

const PREVIEW_SLOTS = 4;

export function bookingPage(handle, profile, { turnstileSiteKey = '', origin = 'https://hitmeup-agent.pages.dev' } = {}) {
  const card = profile.card && typeof profile.card === 'object' ? profile.card : {};
  const theme = resolveTheme(card.theme);
  const city = typeof card.city === 'string' ? card.city.trim() : '';
  const tagline = typeof card.tagline === 'string' ? card.tagline.trim() : '';
  const nickname = typeof card.nickname === 'string' ? card.nickname.trim() : '';
  const avatar = typeof card.avatar === 'string' ? card.avatar.trim() : '';
  const tags = Array.isArray(card.tags) ? card.tags.filter((t) => typeof t === 'string' && t.trim()) : [];
  const bioParagraphs = typeof card.bio === 'string'
    ? card.bio.trim().split(/\r?\n+/).map((p) => p.trim()).filter(Boolean)
    : [];
  const offers = Array.isArray(card.offers)
    ? card.offers.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];
  const slots = Array.isArray(profile.slots) ? profile.slots : [];

  const fmt = slotFormatters(profile.tz);
  const windows = slots.map(({ start, end }) =>
    `<option data-end="${esc(end)}" value="${esc(start)}">${esc(fmt.range(start, end))}</option>`).join('');
  const hasSlots = Boolean(!profile.stale && windows);
  const useTurnstile = Boolean(turnstileSiteKey && hasSlots);
  const name = esc(profile.name);

  const availability = hasSlots ? `最近有 ${slots.length} 段空` : '最近没空';

  const ctaLabel = hasSlots ? `约 ${name}` : `用我的 AI 联系 ${name}`;
  const dialogHeading = hasSlots ? `约 ${name}` : `联系 ${name}`;

  const slotsHtml = hasSlots
    ? `<section class="card-section" aria-label="什么时候有空"><h2 class="section-label">什么时候有空（${esc(profile.tz)}）</h2><div class="slot-grid">${
      slots.slice(0, PREVIEW_SLOTS).map(({ start, end }, index) => {
        const chip = fmt.chip(start, end);
        return `<button type="button" class="slot-chip" data-slot-index="${index}"><span class="slot-day">${esc(chip.day)}</span><span class="slot-time">${esc(chip.time)}</span></button>`;
      }).join('')
    }${slots.length > PREVIEW_SLOTS ? `<button type="button" class="slot-chip slot-more" data-slot-index="0">查看全部 ${slots.length} 段时间</button>` : ''}</div></section>`
    : `<section class="card-section" aria-label="可约状态"><p class="slot-empty-note">可以让你的 AI 去问问，也可以过几天再来看看。</p></section>`;

  const bioHtml = bioParagraphs.length
    ? `<section class="card-section bio" aria-label="简介">${bioParagraphs.map((p) => `<p>${esc(p)}</p>`).join('')}</section>`
    : '';

  const offersHtml = offers.length
    ? `<section class="card-section" aria-label="可以聊什么"><h2 class="section-label">可以聊什么</h2><ul class="offer-list">${offers.map(renderOffer).join('')}</ul></section>`
    : '';

  const tagsHtml = tags.length
    ? `<div class="tags" aria-label="标签">${tags.map((tag) => `<span>${esc(tag.trim())}</span>`).join('')}</div>`
    : '';

  const webPanelHtml = hasSlots
    ? `<form id="booking" class="booking-form" data-handle="${esc(handle)}" data-tz="${esc(profile.tz)}" autocomplete="on">
        <label class="field"><span>选个时间 <span class="field-hint">${esc(profile.tz)}</span></span><select name="window">${windows}</select></label>
        <div class="field-row">
          <label class="field"><span>开始时间</span><select name="start" required></select></label>
          <label class="field"><span>聊多久</span><select name="duration" required></select></label>
        </div>
        <p id="booking-summary" class="booking-summary" aria-live="polite"></p>
        <label class="field"><span>你的名字</span><input name="name" maxlength="60" autocomplete="name" placeholder="姓名或昵称" required></label>
        <label class="field"><span>想约来做什么</span><input name="title" maxlength="120" placeholder="比如喝杯咖啡" required></label>
        <div class="field-row">
          <label class="field"><span>见面方式</span><select name="mode"><option value="offline">线下</option><option value="online">线上</option></select></label>
          <label class="field"><span>怎么联系你</span><select name="channel"><option>微信</option><option>邮箱</option><option>其他</option></select></label>
        </div>
        <label class="field"><span>联系方式</span><input name="reply" maxlength="220" autocomplete="off" placeholder="比如你的微信号" required></label>
        <label class="field"><span>留言 <span class="field-hint">选填，最多 200 字，别放网址</span></span><textarea name="note" rows="3" maxlength="200" placeholder="想聊什么？想在哪儿见？"></textarea></label>
        <p class="privacy-note">你留的联系方式只有 ${name} 能看到。</p>
        ${useTurnstile ? `<div class="turnstile-slot"><div class="cf-turnstile" data-sitekey="${esc(turnstileSiteKey)}" data-action="book" data-theme="light"></div></div>` : ''}
        <button type="submit" class="btn btn-primary">发出请求</button>
        <output class="form-output" aria-live="polite"></output>
      </form>
      <noscript><p class="empty-sub">网页预约需要开启 JavaScript。</p></noscript>`
    : `<div class="empty-panel"><p>最近没空。你可以让你的 AI 去问问，或者过几天再来看看。</p></div>`;

  const aiPromptText = `帮我约一下 ${profile.name}（约我 handle：${handle}）。先读 ${origin}/llms.txt，照里面的步骤来；挑一个我有空的时间，提交前先跟我确认。`;
  const cardOrigin = new URL(origin);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(cardOrigin.hostname)) cardOrigin.protocol = 'https:';
  const cardUrl = `${cardOrigin.origin}/u/${encodeURIComponent(handle)}`;
  let cardQr = '';
  try {
    cardQr = renderQrSvg(cardUrl, { fg: '#000000' });
  } catch (error) {
    // 超出编码器容量的域名仍可复制链接。
    if (!(error instanceof RangeError)) throw error;
  }

  const bodyHtml = `
    <main class="page">
      <article class="sheet">
        <div class="sheet-body">
          <header class="who">
            ${renderAvatar(avatar, profile.name, nickname)}
            <div class="who-main">
              <h1 class="who-name">${name}</h1>
              ${nickname && nickname !== profile.name ? `<span class="who-nick">${esc(nickname)}</span>` : ''}
              <p class="availability">${availability}</p>
            </div>
          </header>
          ${tagline ? `<p class="tagline">${esc(tagline)}</p>` : ''}
          <p class="meta-line">
            ${city ? `<span>${esc(city)}</span><span class="meta-sep" aria-hidden="true">·</span>` : ''}
            <span class="meta-handle">${esc(new URL(origin || 'https://hitmeup-agent.pages.dev').host)}/u/${esc(handle)}</span>
          </p>

          <div class="cta-row">
            <button type="button" id="open-booking" class="btn btn-primary" data-open-booking>${ctaLabel}</button>
          </div>

          ${slotsHtml}
          ${bioHtml}
          ${offersHtml}
          ${tagsHtml}
          <section class="card-section card-share" aria-labelledby="card-share-title">
            <div>
              <h2 id="card-share-title">${cardQr ? '扫码约我' : '分享名片'}</h2>
              ${cardQr ? '<p>截图发给朋友，微信一扫就能打开</p>' : ''}
              <button type="button" id="copy-card-link" class="btn btn-secondary" data-url="${esc(cardUrl)}">复制链接</button>
            </div>
            ${cardQr}
          </section>
        </div>
      </article>

      ${CARD_FOOTER}
    </main>

    <div class="dock" id="booking-dock" aria-hidden="true">
      <button type="button" class="btn btn-primary" data-open-booking tabindex="-1">${ctaLabel}</button>
    </div>

    <dialog id="book-dialog" class="book-dialog" aria-labelledby="dialog-title">
      <div class="dialog-head">
        <h2 id="dialog-title" class="dialog-title">${dialogHeading}</h2>
        <button type="button" id="close-booking" class="dialog-close" aria-label="关闭">×</button>
      </div>
      <div class="dialog-body">
        <div class="tabs" role="tablist" aria-label="预约方式">
          <button type="button" id="tab-web" class="tab-btn" role="tab" aria-selected="${hasSlots ? 'true' : 'false'}" aria-controls="panel-web"${hasSlots ? '' : ' tabindex="-1"'}>在网页上约</button>
          <button type="button" id="tab-ai" class="tab-btn" role="tab" aria-selected="${hasSlots ? 'false' : 'true'}" aria-controls="panel-ai"${hasSlots ? ' tabindex="-1"' : ''}>让我的 AI 去约</button>
        </div>
        <div id="panel-web" role="tabpanel" aria-labelledby="tab-web"${hasSlots ? '' : ' hidden'}>
          ${webPanelHtml}
        </div>
        <div id="panel-ai" role="tabpanel" aria-labelledby="tab-ai"${hasSlots ? ' hidden' : ''}>
          <p class="ai-lead">把这段话发给你的小豆、Muse 或其他 AI。</p>
          <pre id="ai-prompt" class="ai-prompt" data-handle="${esc(handle)}" data-name="${name}">${esc(aiPromptText)}</pre>
          <button type="button" id="copy-ai-prompt" class="btn btn-primary">复制这段话</button>
        </div>
      </div>
    </dialog>

    <script defer src="/assets/relay.js?v=${RELAY_JS_VERSION}"></script>${useTurnstile ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}`;

  return layout(200, profile.name, bodyHtml, { turnstile: useTurnstile, theme, bodyClass: 'has-dock' });
}

export function statusPage(id, handle = '') {
  const back = handle ? `<a class="btn btn-secondary" href="/u/${esc(handle)}">回到名片页</a>` : '';
  const bodyHtml = `
    <main class="page">
      <article class="sheet">
        <div class="sheet-body">
          <h1 class="status-heading">预约结果</h1>
          <section id="booking-status" class="status-body" data-id="${esc(id)}" aria-live="polite">
            <span class="status-badge">正在查…</span>
          </section>
          <div class="status-keep">
            <p>把这个链接存下来，之后可以回来看看有没有回复。</p>
            <button type="button" id="copy-status-link" class="btn btn-secondary">复制这个链接</button>
          </div>
          ${back ? `<div class="cta-row">${back}</div>` : ''}
        </div>
      </article>
      ${CARD_FOOTER}
    </main>
    <script defer src="/assets/relay.js?v=${RELAY_JS_VERSION}"></script>`;
  return layout(200, '预约结果', bodyHtml);
}
