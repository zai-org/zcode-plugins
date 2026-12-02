import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import {
  listAccountsWithCredentialStatus,
  removeAccount,
  setDefaultAccount,
  upsertAccountConfig,
} from "./config.mjs";
import { ImapClient } from "./imap.mjs";
import { ENTERPRISE_PRESETS, resolveServerConfig } from "./providers.mjs";
import { verifySmtpConnection } from "./smtp.mjs";

const MAX_BODY_BYTES = 32 * 1024;

// Silky warm-gold & ivory envelope vector icon matching assets/icon.png & assets/icon.svg
const MAIL_ICON_SVG = `<svg viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <clipPath id="envClip">
      <rect x="24" y="48" width="208" height="160" rx="34"/>
    </clipPath>
    <linearGradient id="wingGrad" x1="128" y1="48" x2="128" y2="208" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFA70A"/>
      <stop offset="28%" stop-color="#FFD42E"/>
      <stop offset="85%" stop-color="#FFBB16"/>
      <stop offset="100%" stop-color="#F79800"/>
    </linearGradient>
    <linearGradient id="bottomFlapGrad" x1="128" y1="114" x2="128" y2="208" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFE66D"/>
      <stop offset="22%" stop-color="#FFD538"/>
      <stop offset="82%" stop-color="#FFB914"/>
      <stop offset="100%" stop-color="#F59B05"/>
    </linearGradient>
    <linearGradient id="topFlapGrad" x1="128" y1="48" x2="128" y2="152" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FCEFB8"/>
      <stop offset="28%" stop-color="#FFF7E2"/>
      <stop offset="70%" stop-color="#FFFBF3"/>
      <stop offset="100%" stop-color="#FFFDF9"/>
    </linearGradient>
    <filter id="flapShadow" x="-15%" y="-15%" width="130%" height="150%">
      <feDropShadow dx="0" dy="8" stdDeviation="8" flood-color="#C96F00" flood-opacity="0.30"/>
    </filter>
    <filter id="bottomShadow" x="-10%" y="-20%" width="120%" height="140%">
      <feDropShadow dx="0" dy="-3" stdDeviation="4" flood-color="#C96F00" flood-opacity="0.22"/>
    </filter>
  </defs>
  <rect width="256" height="256" fill="#FFFFFF"/>
  <g clip-path="url(#envClip)">
    <rect x="24" y="48" width="208" height="160" rx="34" fill="url(#wingGrad)"/>
    <path d="M24 196 L128 112 L232 196 L232 208 L24 208 Z" fill="url(#bottomFlapGrad)" filter="url(#bottomShadow)"/>
    <path d="M26 196 L120 119 Q128 113 136 119 L230 196" stroke="#FFF4B8" stroke-opacity="0.65" stroke-width="2.5" stroke-linecap="round" fill="none"/>
    <path d="M20 46 L236 46 L236 62 L144 143 C135 151 121 151 112 143 L20 62 Z" fill="url(#topFlapGrad)" filter="url(#flapShadow)"/>
    <rect x="25" y="49" width="206" height="158" rx="33" stroke="#E89400" stroke-opacity="0.24" stroke-width="2" fill="none"/>
  </g>
</svg>`;

const FALLBACK_ICON_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(MAIL_ICON_SVG, "utf8").toString("base64")}`;

function loadBrandIcon() {
  try {
    const pngBytes = readFileSync(new URL("../../assets/icon.png", import.meta.url));
    const uri = `data:image/png;base64,${pngBytes.toString("base64")}`;
    return {
      mime: "image/png",
      uri,
      markup: `<img src="${uri}" alt="" width="48" height="48" />`,
    };
  } catch {
    return {
      mime: "image/svg+xml",
      uri: FALLBACK_ICON_DATA_URI,
      markup: MAIL_ICON_SVG,
    };
  }
}

const BRAND_ICON = loadBrandIcon();

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const TUTORIAL_CARDS = [
  {
    id: "personal",
    match: ["163.com", "126.com", "yeah.net", "188.com", "vip.163.com", "vip.126.com"],
    title: "网易个人邮（163 / 126 / yeah.net / 188 / vip）",
    link: "https://help.mail.163.com/",
    linkLabel: "网易邮箱帮助中心",
    steps: [
      [
        "电脑浏览器登录网页版邮箱（",
        { label: "mail.163.com", href: "https://mail.163.com/" },
        " / ",
        { label: "mail.126.com", href: "https://mail.126.com/" },
        " / ",
        { label: "www.yeah.net", href: "https://www.yeah.net/" },
        "）",
      ],
      "顶部导航「设置」→ 左侧「POP3/SMTP/IMAP」（部分版本在「邮箱安全设置」内）",
      "开启「IMAP/SMTP 服务」，按提示发送短信完成验证",
      "生成并复制 16 位「客户端授权码」（仅显示一次，勿与登录密码混淆）",
    ],
  },
  {
    id: "enterprise",
    match: ["qiye.163.com", "ym.163.com"],
    title: "网易企业邮（qiye.163.com / ym.163.com）",
    link: "https://qiye.163.com/",
    linkLabel: "网易企业邮官网",
    steps: [
      [
        "管理员登录企业邮管理后台（",
        { label: "qiye.163.com", href: "https://qiye.163.com/" },
        " / ",
        { label: "ym.163.com", href: "https://ym.163.com/" },
        "）→「安全与认证」→ 开启「客户端授权/IMAP 功能」",
      ],
      "成员登录网页版邮箱 →「设置」→「客户端设置」→ 开启 IMAP 并生成「客户端专用密码」",
      "若企业开启了安全手机/二次验证，按页面提示完成验证",
      "在下方「高级选项」中选择对应的企业邮集群或填写管理员提供的 IMAP/SMTP 主机",
    ],
  },
];

function renderStep(step) {
  if (typeof step === "string") return escapeHtml(step);
  return step
    .map((part) =>
      typeof part === "string"
        ? escapeHtml(part)
        : `<a href="${escapeHtml(part.href)}" target="_blank" rel="noreferrer noopener">${escapeHtml(part.label)}</a>`,
    )
    .join("");
}

function renderTutorials() {
  return TUTORIAL_CARDS.map((card) => {
    const steps = card.steps.map((s) => `<li>${renderStep(s)}</li>`).join("");
    return `
    <details class="tut" data-tut="${card.id}" data-domains="${escapeHtml(card.match.join("|"))}">
      <summary>
        <svg class="tut-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        <span class="tut-title">${escapeHtml(card.title)}</span>
        <span class="pill">官方教程</span>
      </summary>
      <ol>${steps}</ol>
      <p><a href="${escapeHtml(card.link)}" target="_blank" rel="noreferrer noopener">${escapeHtml(card.linkLabel)} ↗</a></p>
    </details>`;
  }).join("\n");
}

function renderSetupHtml({ actionPath, csrfToken, hasAccounts }) {
  const presetOptions = Object.entries(ENTERPRISE_PRESETS)
    .map(([key, item]) => `<option value="${escapeHtml(key)}">${escapeHtml(item.label)} (${escapeHtml(item.imapHost)})</option>`)
    .join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>网易邮箱助手 · 本机安全配置</title>
  <link rel="icon" type="${BRAND_ICON.mime}" href="${BRAND_ICON.uri}" />
  <!-- Warm white + #FEE632 yellow + #231815 ink palette derived from the custom mailbox icon. Zero external requests. -->
  <style>
    :root {
      color-scheme: light;
      --yellow: #FFD42E;
      --yellow-soft: #FDF0C2;
      --yellow-tint: #FFFBF0;
      --yellow-deep: #E5A000;
      --yellow-text: #8A5A00;
      --ink: #2B2118;
      --ink-dim: #75685C;
      --card-bg: #FFFFFF;
      --card-border: rgba(43, 33, 24, 0.08);
      --field-bg: #FFFDF8;
      --field-border: #EFE5CC;
      --ok: #15803D;
      --ok-bg: #F2FBF5;
      --ok-border: #BBE7C9;
      --danger: #C2410C;
      --danger-bg: #FFF5F0;
      --danger-border: #F5C2AC;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background:
        radial-gradient(760px 340px at 50% -4%, rgba(254, 230, 50, 0.28), transparent 68%),
        radial-gradient(640px 300px at 85% 95%, rgba(254, 230, 50, 0.14), transparent 72%),
        linear-gradient(180deg, #FFFFFF 0%, #FFFDF5 58%, #FAF7EC 100%);
      color: var(--ink);
      line-height: 1.6;
      position: relative;
    }

    /* ---- gentle warm grid masked to center ---- */
    .bg-grid {
      position: fixed; inset: 0; z-index: 0; pointer-events: none;
      background-image:
        linear-gradient(to right, rgba(35, 24, 21, 0.032) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(35, 24, 21, 0.032) 1px, transparent 1px);
      background-size: 56px 56px;
      -webkit-mask-image: radial-gradient(ellipse 88% 60% at 50% 28%, #000 18%, transparent 72%);
      mask-image: radial-gradient(ellipse 88% 60% at 50% 28%, #000 18%, transparent 72%);
    }

    .wrap {
      position: relative; z-index: 1;
      max-width: 580px; margin: 0 auto;
      padding: clamp(28px, 6vh, 60px) 18px 44px;
    }

    /* ---- header with custom vector icon ---- */
    .brand { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; }
    .brand-mark {
      width: 48px; height: 48px; border-radius: 13px; flex: none;
      overflow: hidden; border: 1px solid #EFE4B8;
      box-shadow: 0 8px 22px -12px rgba(35, 24, 21, 0.22), 0 2px 6px rgba(254, 230, 50, 0.28);
    }
    .brand-mark svg, .brand-mark img { width: 100%; height: 100%; display: block; object-fit: cover; }
    h1 { font-size: 1.32rem; margin: 0; letter-spacing: 0.2px; color: var(--ink); }
    .sub { color: var(--ink-dim); font-size: 0.88rem; margin: 0 0 22px; }
    .sub code {
      background: var(--yellow-tint); border: 1px solid #EFE4B8;
      color: var(--ink); border-radius: 6px; padding: 1px 6px; font-size: 0.82rem;
    }

    /* ---- warm white card ---- */
    .card {
      position: relative;
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 20px;
      box-shadow:
        0 22px 54px -26px rgba(35, 24, 21, 0.16),
        0 2px 8px rgba(35, 24, 21, 0.04);
      padding: 24px 24px 22px;
      overflow: hidden;
    }
    .card::before {
      content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px;
      background: linear-gradient(90deg, #FDF0C2 0%, #FFD42E 50%, #FEBE1E 100%);
    }
    @media (prefers-reduced-motion: no-preference) {
      .rise { animation: rise 0.45s cubic-bezier(0.16, 1, 0.3, 1) both; }
      @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    }

    /* ---- segmented tabs ---- */
    .tabs {
      display: grid; grid-template-columns: 1fr 1fr; gap: 5px;
      background: #F6F2E4; border: 1px solid #EAE2C7;
      border-radius: 13px; padding: 4px; margin-bottom: 12px;
    }
    .tabs button {
      all: unset; cursor: pointer; text-align: center; padding: 9px 8px;
      border-radius: 9px; font-weight: 650; font-size: 0.9rem; color: var(--ink-dim);
      transition: color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
    }
    .tabs button:hover { color: var(--ink); }
    .tabs button.active {
      color: var(--ink); background: #FFFFFF;
      box-shadow: 0 2px 6px -1px rgba(43, 33, 24, 0.1), inset 0 -2px 0 #FFD42E;
    }

    /* ---- fields ---- */
    label { display: block; font-weight: 650; font-size: 0.86rem; margin: 15px 0 0; color: var(--ink); }
    .field { position: relative; margin-top: 6px; }
    .field svg { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; stroke: var(--ink-dim); pointer-events: none; }
    .field input, .field select, select.plain {
      width: 100%; padding: 10px 12px 10px 38px; font-size: 0.93rem; color: var(--ink);
      background: var(--field-bg); border: 1px solid var(--field-border); border-radius: 11px;
      outline: none; transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
    }
    select.plain { padding-left: 12px; }
    .field input:focus, .field select:focus, select.plain:focus {
      background: #FFFFFF;
      border-color: var(--yellow-deep);
      box-shadow: 0 0 0 3.5px rgba(254, 230, 50, 0.36);
    }
    .hint { font-size: 0.8rem; color: var(--ink-dim); margin: 8px 2px 0; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

    /* ---- primary yellow CTA with crisp espresso ink ---- */
    .btn-primary {
      all: unset; display: block; width: 100%; margin-top: 20px; padding: 12px;
      text-align: center; font-weight: 750; font-size: 0.95rem; color: var(--ink);
      background: linear-gradient(180deg, #FFE159 0%, #FFD026 55%, #FFB914 100%);
      border: 1px solid #E8A608;
      border-radius: 12px; cursor: pointer;
      box-shadow: 0 8px 20px -10px rgba(201, 111, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.65);
      transition: filter 0.15s ease, transform 0.12s ease, box-shadow 0.15s ease;
    }
    .btn-primary:hover {
      filter: brightness(1.02);
      box-shadow: 0 10px 24px -10px rgba(186, 146, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.75);
    }
    .btn-primary:active { transform: scale(0.99); }
    .btn-primary:disabled { opacity: 0.6; cursor: wait; }
    .spin {
      display: none; width: 14px; height: 14px; margin-right: 8px; vertical-align: -2px;
      border: 2px solid rgba(35, 24, 21, 0.25); border-top-color: var(--ink); border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    .loading .spin { display: inline-block; }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* ---- status ---- */
    #status {
      display: none; margin-top: 14px; padding: 12px 13px; border-radius: 11px;
      font-size: 0.87rem; white-space: pre-wrap; color: var(--ink);
    }
    #status.ok { background: var(--ok-bg); border: 1px solid var(--ok-border); }
    #status.err { background: var(--danger-bg); border: 1px solid var(--danger-border); }

    /* ---- account rows ---- */
    .acct {
      display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
      padding: 13px 14px; border-radius: 14px; margin-top: 10px;
      background: var(--field-bg); border: 1px solid var(--field-border);
      transition: border-color 0.16s ease, background 0.16s ease;
    }
    .acct:first-child { margin-top: 0; }
    .acct:hover { background: #FFFFFF; border-color: #E6C714; }
    .avatar {
      width: 38px; height: 38px; border-radius: 11px; flex: none;
      display: grid; place-items: center; font-weight: 800; color: var(--ink); font-size: 0.92rem;
      background: linear-gradient(145deg, #FFE66D 0%, #FFB914 100%);
      border: 1px solid rgba(232, 148, 0, 0.35);
      box-shadow: 0 4px 10px -4px rgba(201, 111, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.6);
    }
    .acct .info { flex: 1 1 190px; min-width: 0; }
    .acct .email { font-weight: 750; font-size: 0.93rem; color: var(--ink); word-break: break-all; }
    .acct .meta { color: var(--ink-dim); font-size: 0.78rem; }
    .badge { font-size: 0.72rem; font-weight: 700; padding: 2px 10px; border-radius: 999px; }
    .badge.default { color: var(--yellow-text); background: var(--yellow-soft); border: 1px solid #EED458; }
    .badge.noauth { color: var(--danger); background: var(--danger-bg); border: 1px solid var(--danger-border); }
    .acct button {
      all: unset; cursor: pointer; padding: 5px 13px; border-radius: 8px;
      font-size: 0.8rem; font-weight: 650; color: var(--ink); background: #FFFFFF;
      border: 1px solid var(--field-border); transition: all 0.14s ease;
    }
    .acct button:hover { border-color: var(--yellow-deep); background: var(--yellow-tint); }
    .acct button.danger:hover { color: #FFFFFF; background: #DC2626; border-color: #DC2626; }
    .empty { color: var(--ink-dim); font-size: 0.88rem; padding: 4px 2px; }

    /* ---- tutorials ---- */
    details { margin-top: 10px; }
    details.adv > summary { cursor: pointer; font-weight: 650; font-size: 0.86rem; color: var(--ink-dim); }
    .tut {
      border: 1px solid var(--field-border); border-radius: 12px; padding: 9px 13px;
      background: var(--field-bg); transition: border-color 0.18s ease, background 0.18s ease;
    }
    .tut summary { cursor: pointer; display: flex; align-items: center; gap: 8px; font-weight: 650; font-size: 0.86rem; list-style: none; color: var(--ink); }
    .tut summary::-webkit-details-marker { display: none; }
    .tut-ico { width: 15px; height: 15px; stroke: var(--yellow-deep); flex: none; }
    .tut-title { flex: 1; }
    .tut .pill {
      font-size: 0.68rem; font-weight: 700; color: var(--yellow-text);
      background: var(--yellow-soft); border: 1px solid #EED458;
      border-radius: 999px; padding: 1px 8px;
    }
    .tut ol { margin: 7px 0 3px 19px; padding: 0; font-size: 0.84rem; color: var(--ink-dim); }
    .tut li { margin: 3px 0; }
    .tut a { color: var(--yellow-text); font-weight: 700; text-decoration: underline; text-decoration-color: #EED458; text-underline-offset: 2px; }
    .tut a:hover { color: var(--ink); text-decoration-color: var(--ink); }
    .tut.highlight { border-color: var(--yellow-deep); background: #FFFBE2; }
    .tut.highlight .pill { background: var(--yellow); color: var(--ink); border-color: var(--yellow-deep); }

    .foot { color: var(--ink-dim); font-size: 0.76rem; text-align: center; margin-top: 22px; }
  </style>
</head>
<body>
  <div class="bg-grid" aria-hidden="true"></div>
  <div class="wrap">
    <div class="brand">
      <div class="brand-mark">${BRAND_ICON.markup}</div>
      <h1>网易邮箱助手 · 本机安全配置</h1>
    </div>
    <p class="sub">此页面仅在本机 <code>127.0.0.1</code> 运行。授权码直接验证连接并加密保存到本机（DPAPI / 钥匙串），全程不经过任何第三方服务器或 AI 对话。</p>

    <div class="tabs" role="tablist">
      <button id="tabManage" class="active" onclick="switchTab('manage')">账号管理</button>
      <button id="tabAdd" onclick="switchTab('add')">新增 / 更新账号</button>
    </div>

    <!-- ======== 账号管理 ======== -->
    <div id="viewManage">
      <div class="card rise" id="acctList"><div class="empty">加载中…</div></div>
      <p class="hint">提示：删除账号会同时从本机凭证存储中移除其授权码；切换默认账号立即生效于后续所有邮件操作。</p>
    </div>

    <!-- ======== 新增 / 更新 ======== -->
    <div id="viewAdd" style="display:none">
      <form id="form" class="card rise" method="post" action="${escapeHtml(actionPath)}">
        <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}" />

        <label for="email">邮箱地址</label>
        <div class="field">
          <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m2 7 10 6L22 7"/></svg>
          <input id="email" name="email" type="email" required placeholder="name@163.com / name@126.com / 企业邮箱" autocomplete="username" />
        </div>

        <label for="authCode">客户端授权码（非网页登录密码）</label>
        <div class="field">
          <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <input id="authCode" name="authCode" type="password" required placeholder="按下方对应域名的官方教程获取" autocomplete="current-password" />
        </div>

        <div style="margin-top:12px">${renderTutorials()}</div>

        <label for="mode">插件权限模式</label>
        <select id="mode" name="mode" class="plain">
          <option value="draft" selected>draft（推荐：读信、验证码、附件、草稿；禁止直接发信）</option>
          <option value="readonly">readonly（最保守：仅只读查信、附件、验证码）</option>
          <option value="full">full（完整：发信与移动仍需两阶段确认）</option>
        </select>

        <details class="adv">
          <summary>高级选项（网易企业邮箱 / 自定义 IMAP &amp; SMTP 主机）</summary>
          <label for="provider">邮箱类型</label>
          <select id="provider" name="provider" class="plain">
            <option value="auto" selected>自动识别（推荐）</option>
            <option value="personal">网易个人邮</option>
            <option value="enterprise">网易企业邮</option>
          </select>

          <label for="enterprisePreset">企业邮预设集群</label>
          <select id="enterprisePreset" name="enterprisePreset" class="plain">
            ${presetOptions}
          </select>

          <div class="row">
            <div>
              <label for="imapHost">自定义 IMAP 主机（可选）</label>
              <div class="field">
                <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>
                <input id="imapHost" name="imapHost" type="text" placeholder="留空按域名自动推算" />
              </div>
            </div>
            <div>
              <label for="imapPort">IMAP 端口</label>
              <input id="imapPort" name="imapPort" type="number" value="993" min="1" max="65535" class="plain" style="width:100%;margin-top:6px" />
            </div>
          </div>

          <div class="row">
            <div>
              <label for="smtpHost">自定义 SMTP 主机（可选）</label>
              <div class="field">
                <svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
                <input id="smtpHost" name="smtpHost" type="text" placeholder="留空按域名自动推算" />
              </div>
            </div>
            <div>
              <label for="smtpPort">SMTP 端口</label>
              <input id="smtpPort" name="smtpPort" type="number" value="465" min="1" max="65535" class="plain" style="width:100%;margin-top:6px" />
            </div>
          </div>
        </details>

        <button id="submitBtn" class="btn-primary" type="submit"><span class="spin"></span>验证 IMAP + SMTP 连接并保存</button>
        <div id="status"></div>
      </form>
    </div>

    <p class="foot">授权码仅加密保存于本机 · 直连网易服务器 · 无任何外部请求</p>
  </div>

  <script>
    const BASE = ${JSON.stringify(actionPath)};
    const CSRF = ${JSON.stringify(csrfToken)};
    const statusBox = document.getElementById("status");
    const submitBtn = document.getElementById("submitBtn");

    function switchTab(tab) {
      document.getElementById("viewManage").style.display = tab === "manage" ? "" : "none";
      document.getElementById("viewAdd").style.display = tab === "add" ? "" : "none";
      document.getElementById("tabManage").className = tab === "manage" ? "active" : "";
      document.getElementById("tabAdd").className = tab === "add" ? "active" : "";
      if (tab === "manage") loadAccounts();
    }

    function showStatus(text, ok) {
      statusBox.style.display = "block";
      statusBox.className = ok ? "ok" : "err";
      statusBox.textContent = text;
    }

    async function api(path, body) {
      const res = await fetch(BASE + path, {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify({ ...body, csrf: CSRF }) : undefined,
      });
      const data = await res.json().catch(() => ({ ok: false, error: res.statusText }));
      if (!res.ok || !data.ok) throw new Error(data.error || res.statusText);
      return data;
    }

    function esc(s) { const d = document.createElement("div"); d.textContent = String(s ?? ""); return d.innerHTML; }

    async function loadAccounts() {
      const box = document.getElementById("acctList");
      try {
        const data = await api("/accounts");
        if (!data.accounts.length) {
          box.innerHTML = '<div class="empty">尚未配置任何账号。请切换到「新增 / 更新账号」添加第一个邮箱。</div>';
          return;
        }
        box.innerHTML = data.accounts.map(a => {
          const initial = esc((a.email.split("@")[0] || "?").slice(0, 1).toUpperCase());
          const badge = a.isDefault
            ? '<span class="badge default">默认</span>'
            : (a.hasCredential ? '' : '<span class="badge noauth">缺授权码</span>');
          const defaultBtn = a.isDefault ? '' : \`<button onclick="setDefault('\${esc(a.email)}')">设为默认</button>\`;
          return \`
          <div class="acct">
            <div class="avatar">\${initial}</div>
            <div class="info">
              <div class="email">\${esc(a.email)}</div>
              <div class="meta">\${esc(a.provider)} · \${esc(a.imapHost)} · 凭证: \${esc(a.credentialSource)}</div>
            </div>
            \${badge}
            \${defaultBtn}
            <button class="danger" onclick="removeAcct('\${esc(a.email)}')">删除</button>
          </div>\`;
        }).join("");
      } catch (err) {
        box.innerHTML = \`<div class="empty">加载失败：\${esc(err.message)}</div>\`;
      }
    }

    async function setDefault(email) {
      try { await api("/default", { email }); loadAccounts(); } catch (err) { showStatus("切换默认失败：" + err.message, false); }
    }

    async function removeAcct(email) {
      if (!confirm("确定删除账号 " + email + " ？其本机授权码也将被移除。")) return;
      try { await api("/delete", { email }); loadAccounts(); showStatus("已删除 " + email, true); } catch (err) { showStatus("删除失败：" + err.message, false); }
    }

    // 域名输入 → 高亮对应官方教程卡片
    document.getElementById("email").addEventListener("input", (e) => {
      const domain = (e.target.value.split("@")[1] || "").toLowerCase();
      document.querySelectorAll(".tut").forEach(el => {
        const domains = (el.dataset.domains || "").split("|");
        el.classList.toggle("highlight", domain && domains.includes(domain));
      });
    });

    document.getElementById("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      submitBtn.disabled = true;
      submitBtn.classList.add("loading");
      showStatus("正在验证 IMAP（含 RFC 2971 ID）与 SMTP 连接，请稍候…", true);
      try {
        const payload = Object.fromEntries(new FormData(e.target).entries());
        const data = await api("", payload);
        showStatus(
          "配置成功！账号：" + data.account.email +
          "\\n权限模式：" + data.mode +
          "\\n凭证存储：" + data.secretBackend +
          "\\n文件夹数：" + data.folderCount +
          "\\n\\n此配置页将在几秒后自动关闭。", true);
        setTimeout(() => window.close(), 3000);
      } catch (err) {
        showStatus("验证或保存失败：" + err.message + (err.hint ? "\\n" + err.hint : ""), false);
        submitBtn.disabled = false;
        submitBtn.classList.remove("loading");
      }
    });

    switchTab(${hasAccounts ? "'manage'" : "'add'"});
    if (${hasAccounts ? "true" : "false"}) loadAccounts();
  </script>
</body>
</html>`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request payload exceeds 32 KiB limit."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });
    req.on("error", reject);
  });
}

function sendHeaders(res, statusCode, contentType, body) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
  });
  res.end(body);
}

export function openBrowser(url) {
  if (process.env.NETEASE_MAIL_NO_BROWSER === "1") return false;
  try {
    let child;
    if (process.platform === "win32") {
      child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true });
    } else if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.unref();
    return true;
  } catch {
    return false;
  }
}

let activeWizard = null;

export async function startSetupWizard({ timeoutMs = 10 * 60 * 1000, verifyConnections = true, autoOpen = true } = {}) {
  if (activeWizard && !activeWizard.closed) {
    return {
      url: activeWizard.url,
      expiresAt: activeWizard.expiresAt,
      reused: true,
      opened: false,
      server: activeWizard.server,
    };
  }

  const pathToken = randomBytes(24).toString("hex");
  const csrfToken = randomBytes(24).toString("hex");
  const setupPath = `/setup/${pathToken}`;

  let port = 0;
  let timer = null;

  const closeWizard = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (activeWizard) activeWizard.closed = true;
    server.close();
  };

  const server = http.createServer(async (req, res) => {
    const expectedHost = `127.0.0.1:${port}`;
    if (req.headers.host !== expectedHost) {
      sendHeaders(res, 403, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Invalid Host header." }));
      return;
    }

    const urlPath = req.url.split("?")[0];
    if (urlPath !== setupPath && !urlPath.startsWith(`${setupPath}/`)) {
      sendHeaders(res, 404, "text/plain; charset=utf-8", "Not Found");
      return;
    }

    // ---- GET: HTML page / account list ----
    if (req.method === "GET") {
      if (urlPath === setupPath) {
        const overview = await listAccountsWithCredentialStatus();
        sendHeaders(res, 200, "text/html; charset=utf-8", renderSetupHtml({
          actionPath: setupPath,
          csrfToken,
          hasAccounts: overview.accounts.length > 0,
        }));
        return;
      }
      if (urlPath === `${setupPath}/accounts`) {
        const overview = await listAccountsWithCredentialStatus();
        sendHeaders(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, ...overview }));
        return;
      }
      sendHeaders(res, 404, "text/plain; charset=utf-8", "Not Found");
      return;
    }

    // ---- POST: shared validation ----
    const origin = req.headers.origin;
    if (origin && origin !== `http://${expectedHost}`) {
      sendHeaders(res, 403, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Invalid Origin." }));
      return;
    }
    if (!(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      sendHeaders(res, 415, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Expected application/json." }));
      return;
    }

    try {
      const body = await readJsonBody(req);
      const given = Buffer.from(String(body.csrf || ""), "utf8");
      const expected = Buffer.from(csrfToken, "utf8");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        sendHeaders(res, 403, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "CSRF validation failed." }));
        return;
      }

      // ---- POST /delete: remove account + local secrets ----
      if (urlPath === `${setupPath}/delete`) {
        const result = await removeAccount(String(body.email || ""));
        sendHeaders(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, ...result }));
        return;
      }

      // ---- POST /default: switch default account ----
      if (urlPath === `${setupPath}/default`) {
        const result = await setDefaultAccount(String(body.email || ""));
        sendHeaders(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, ...result }));
        return;
      }

      // ---- POST base: add or update account with live verification ----
      if (urlPath === setupPath) {
        const accountInput = {
          email: body.email,
          provider: body.provider === "auto" ? undefined : body.provider,
          enterprisePreset: body.enterprisePreset || "hz",
          imapHost: body.imapHost || undefined,
          imapPort: body.imapPort || 993,
          smtpHost: body.smtpHost || undefined,
          smtpPort: body.smtpPort || 465,
        };
        const resolved = resolveServerConfig(accountInput);
        const testAccount = { ...resolved, authCode: String(body.authCode || "").trim() };
        if (!testAccount.authCode) {
          throw new Error("客户端授权码不能为空。");
        }

        let folderCount = 0;
        if (verifyConnections) {
          const imap = new ImapClient(testAccount);
          try {
            await imap.connect();
            const folders = await imap.listFolders();
            folderCount = folders.length;
            await imap.selectFolder("INBOX", true);
          } finally {
            await imap.logout();
          }
          await verifySmtpConnection(testAccount);
        }

        const saved = await upsertAccountConfig(accountInput, testAccount.authCode, {
          mode: body.mode || "draft",
          setDefault: true,
        });

        sendHeaders(
          res,
          200,
          "application/json; charset=utf-8",
          JSON.stringify({
            ok: true,
            account: saved.account,
            mode: saved.mode,
            secretBackend: saved.secretBackend,
            folderCount,
          }),
        );
        setTimeout(closeWizard, 2500).unref();
        return;
      }

      sendHeaders(res, 404, "application/json; charset=utf-8", JSON.stringify({ ok: false, error: "Unknown endpoint." }));
    } catch (err) {
      sendHeaders(
        res,
        400,
        "application/json; charset=utf-8",
        JSON.stringify({
          ok: false,
          error: err.message || "Configuration failed.",
          hint: err.hint || "",
        }),
      );
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      port = addr.port;
      resolve();
    });
  });

  const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
  const url = `http://127.0.0.1:${port}${setupPath}`;
  timer = setTimeout(closeWizard, timeoutMs);
  timer.unref();

  const opened = autoOpen ? openBrowser(url) : false;
  activeWizard = { url, expiresAt, closed: false, close: closeWizard, server, opened };
  return { url, expiresAt, reused: false, opened, close: closeWizard, server };
}
