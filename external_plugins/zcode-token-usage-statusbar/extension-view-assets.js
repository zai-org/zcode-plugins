<!doctype html>
<!--
  会话资源中心 · 视图页（规格：specs/session-assets-ui.md）。
  本文件是生成物：由 scripts/build_assets_view.py 把 src/assets-view/ 下的分片按文件名序拼接而来，
  不要直接编辑——改分片后重新构建。

  宿主按纯文本读取本文件作为沙箱页面内容（view entry）。文件放在插件顶层、用 .js 后缀，
  是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与 hooks/*.py、commands/*.md、skills/…，
  新建子目录或 .html 会让旧版用户无法自动更新。本文件不是 JavaScript：
  不要对它做语法检查，也不要当作脚本加载。

  只读、不联网、不上传：页面只经宿主的视图工具接口取数，动态文本一律经 textContent 写入，
  不拼接 HTML，不加载任何外部资源。图标全部由脚本程序生成（文件里不出现内联 SVG 文本）。
-->
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Session Assets</title>
  <style>
    /* ---------- Token（界面分册 §6）---------- */
    /* 颜色字面量只出现在 var() 的回退位：宿主下发标准变量就用宿主的，没给才落到本机实测值。
       深色是缺省一套（脚本执行前页面不闪白），浅色在 html[data-theme="light"] 下整体覆盖。 */
    :root {
      color-scheme: dark;
      --ui-font-size: var(--font-text-sm-size);
      --sa-bg: var(--color-background-primary, #161616);
      --sa-card: var(--color-background-secondary, #202020);
      --sa-soft: var(--color-background-tertiary, #ffffff0d);
      --sa-ghost: var(--color-background-ghost, #ffffff0d);
      --sa-fg: var(--color-text-primary, #f3f3f3);
      --sa-muted: var(--color-text-secondary, #ffffff99);
      --sa-faint: var(--color-text-tertiary, #ffffff66);
      --sa-border: var(--color-border-primary, #ffffff1a);
      --sa-border-strong: var(--color-border-secondary, #ffffff26);
      --sa-danger: var(--color-text-danger, #ff5c5c);
      --sa-success: var(--color-text-success, #46bf72);
      --sa-warning: var(--color-text-warning, #ff8a30);
      --sa-disabled: var(--color-text-disabled, #ffffff4d);
      --sa-thumb: var(--color-thumbnail, #252730);
      --sa-scrim: var(--color-scrim, #08090cc9);
      --sa-accent: var(--color-primary, #80b4ff);
      --sa-accent-soft: var(--color-primary-soft, #263549);
      --sa-tone-image: var(--color-asset-image, #77a9e6);
      --sa-tone-document: var(--color-asset-document, #e58d8d);
      --sa-tone-spreadsheet: var(--color-asset-spreadsheet, #55b98e);
      --sa-tone-archive: var(--color-asset-archive, #e2b85a);
      --sa-tone-code: var(--color-asset-code, #b59ae9);
      --sa-tone-media: var(--color-asset-media, #e194b6);
      --sa-tone-web: var(--color-asset-web, #67b6c8);
      --sa-tone-presentation: var(--color-asset-presentation, #e6a36f);
      --sa-tone-other: var(--color-asset-other, #a4aab6);
      --sa-shadow: var(--shadow-popup, 0 12px 40px #00000066);
      --sa-r-xs: var(--border-radius-xs, .125rem);
      --sa-r-sm: var(--border-radius-sm, .25rem);
      --sa-r-md: var(--border-radius-md, .375rem);
      --sa-r-lg: var(--border-radius-lg, .5rem);
      --sa-r-xl: var(--border-radius-xl, .75rem);
      --sa-r-full: var(--border-radius-full, 9999px);
      --sa-line: var(--border-width-regular, 1px);
      --sa-hover: color-mix(in oklab, var(--sa-fg) 8%, transparent);
      --sa-active: color-mix(in oklab, var(--sa-fg) 14%, transparent);
      --sa-selected: color-mix(in oklab, var(--sa-accent) 18%, transparent);
      --sa-tag-bg: color-mix(in oklab, var(--sa-bg) 84%, transparent);
      --sa-thumb-line: color-mix(in oklab, var(--sa-fg) 10%, transparent);
    }
    html[data-theme="light"] {
      color-scheme: light;
      --sa-bg: var(--color-background-primary, #f8f8f8);
      --sa-card: var(--color-background-secondary, #ffffff);
      --sa-soft: var(--color-background-tertiary, #0d0d0d08);
      --sa-ghost: var(--color-background-ghost, #0d0d0d08);
      --sa-fg: var(--color-text-primary, #2d2d2d);
      --sa-muted: var(--color-text-secondary, #2d2d2db3);
      --sa-faint: var(--color-text-tertiary, #2d2d2d66);
      --sa-border: var(--color-border-primary, #0d0d0d1a);
      --sa-border-strong: var(--color-border-secondary, #0d0d0d26);
      --sa-danger: var(--color-text-danger, #e03131);
      --sa-success: var(--color-text-success, #1e8a3e);
      --sa-warning: var(--color-text-warning, #e07b00);
      --sa-disabled: var(--color-text-disabled, #2d2d2d4d);
      --sa-thumb: var(--color-thumbnail, #eff1f5);
      --sa-scrim: var(--color-scrim, #00000066);
      --sa-accent: var(--color-primary, #377de4);
      --sa-accent-soft: var(--color-primary-soft, #edf4ff);
      --sa-shadow: var(--shadow-popup, 0 12px 40px #15192326);
    }
    /* ---------- 基础 ---------- */
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      background: var(--sa-bg);
      color: var(--sa-fg);
      font-family: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
      font-size: var(--ui-font-size, 12px);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      overflow: hidden;
    }
    h1, h2, h3, p, dl, dd, dt { margin: 0; }
    button, input, select { font: inherit; color: inherit; }
    button { cursor: pointer; }
    button:disabled { cursor: not-allowed; }
    [hidden] { display: none !important; }
    :focus-visible { outline: 2px solid var(--sa-accent); outline-offset: 2px; }
    .sa-icon { width: 1.25em; height: 1.25em; flex: 0 0 auto; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; vertical-align: -0.2em; }
    .sa-icon-lg { width: 2.75em; height: 2.75em; stroke-width: 1.25; }
    .sa-num { font-variant-numeric: tabular-nums; }
    .sa-ellipsis { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sa-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    /* ---------- 应用壳（界面分册 §10、§11）----------
       纵向 flex 占满视口：框架区固定在上，条目区独立滚动，页脚固定在下。断点只认根节点的 data-sa-width。 */
    .sa-app { display: flex; flex-direction: column; height: 100vh; min-width: 0; }
    .sa-app[data-sa-masked] > :not(.sa-header):not(.sa-mask) { display: none; }

    .sa-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px 8px; flex: 0 0 auto; }
    .sa-heading { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .sa-logo { display: inline-flex; color: var(--sa-accent); }
    .sa-logo .sa-icon { width: 1.75em; height: 1.75em; }
    /* 标题不折行：窗格 239 宽时标题块只有 77 像素、六个字差一两像素放不下，折成两行把头部撑高 16 像素 */
    .sa-title { font-size: 1.17em; font-weight: 650; line-height: 1.25; white-space: nowrap; }
    .sa-sub { color: var(--sa-muted); font-size: .83em; line-height: 1.3; }
    .sa-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }

    .sa-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 0; min-height: 28px; padding: 3px 9px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); white-space: nowrap; }
    .sa-btn:hover:not(:disabled) { background: var(--sa-hover); }
    .sa-btn:active:not(:disabled) { background: var(--sa-active); }
    .sa-btn:disabled { color: var(--sa-disabled); }
    .sa-btn > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .sa-btn-icon { width: 28px; padding: 0; }
    .sa-btn-icon .sa-icon { margin: 0; }
    .sa-btn-ghost { background: transparent; border-color: transparent; }
    .sa-btn-primary { background: var(--sa-accent-soft); border-color: var(--sa-accent); color: var(--sa-accent); font-weight: 600; }
    .sa-btn-spin .sa-icon { animation: sa-spin 1s linear infinite; }
    @keyframes sa-spin { to { transform: rotate(360deg); } }

    /* 范围条本身是尺寸容器：内容宽不足 322 像素（= 窗格不足 360：外边距 10×2、边框 1×2、内边距 8×2）时收起右侧的
       「本地项目 · 含归档」提示，把宽度让给范围名称——范围名称是这一条的主角，提示只是注解。
       实验室量过（2026-12-06）：提示在场时名称在 320 宽只有 101 像素、300 宽只有 81 像素；收起后是 192 像素起 */
    .sa-scopebar { display: flex; align-items: center; gap: 7px; margin: 0 12px 10px; padding: 6px 9px; min-height: 34px; background: var(--sa-card); border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); container-type: inline-size; }
    .sa-scope-icon { display: inline-flex; color: var(--sa-accent); }
    /* 范围名称只占一行、放不下用省略号（完整名称在 title 里）：折行会让范围条在常见的项目名长度下长高两三行
       （真机取证：zcode-token-usage-statusbar 在 320 宽折成两行、300 宽折成三行） */
    .sa-scope-name { font-weight: 600; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #sa-scope-hint { flex: 0 0 auto; }   /* 提示胶囊的骨架键就是 id；按类名 .sa-scope-hint 选不中它 */
    @container (max-width: 321px) {
      #sa-scope-hint { display: none; }
    }
    .sa-pill { border: 1px solid var(--sa-border); color: var(--sa-muted); border-radius: var(--sa-r-full); padding: 1px 8px; white-space: nowrap; font-size: .92em; line-height: 1.5; }
    .sa-pill-accent { color: var(--sa-accent); border-color: var(--sa-accent); }
    .sa-pill-muted { color: var(--sa-faint); }

    .sa-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0 12px 10px; container-type: inline-size; }
    .sa-kpi { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 8px 12px; background: var(--sa-card); border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); }
    .sa-kpi-label { display: flex; align-items: center; gap: 5px; color: var(--sa-muted); min-width: 0; }
    .sa-kpi-label .sa-icon { color: var(--sa-faint); }
    .sa-kpi-num { font-size: 1.75em; font-weight: 650; line-height: 1.2; }
    .sa-kpi-sub { color: var(--sa-muted); font-size: .83em; min-width: 0; }

    /* 横向滚动容器的自动最小高度是 0：整列出现负空间时它第一个被压扁（真机取证：资源超过一屏时导航被压到 10 像素）。不许收缩 */
    .sa-tabs { display: flex; align-items: center; gap: 3px; margin: 0 12px 8px; padding: 3px; flex: 0 0 auto; overflow-x: auto; overflow-y: hidden; white-space: nowrap; scrollbar-width: none; }
    .sa-tabs::-webkit-scrollbar { display: none; }
    .sa-tab { display: inline-flex; align-items: center; gap: 5px; min-height: 28px; padding: 3px 9px; border: 1px solid transparent; border-radius: var(--sa-r-md); background: transparent; color: var(--sa-muted); white-space: nowrap; }
    .sa-tab:hover { background: var(--sa-hover); }
    .sa-tab[aria-pressed="true"] { color: var(--sa-accent); background: var(--sa-accent-soft); font-weight: 600; }
    .sa-tab-count { font-size: .83em; opacity: .85; }

    .sa-filterbar { display: flex; align-items: center; gap: 6px; margin: 0 12px 6px; flex-wrap: wrap; }
    .sa-search { display: flex; align-items: center; gap: 6px; flex: 1 1 140px; min-width: 0; min-height: 30px; padding: 0 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-muted); }
    .sa-search:focus-within { outline: 2px solid var(--sa-accent); outline-offset: 1px; }
    .sa-search input { flex: 1 1 auto; min-width: 0; padding: 4px 0; border: 0; background: transparent; color: var(--sa-fg); outline: none; }
    .sa-badge { min-width: 1.5em; padding: 0 5px; border-radius: var(--sa-r-full); background: var(--sa-accent-soft); color: var(--sa-accent); font-size: .83em; line-height: 1.5; text-align: center; }
    .sa-seg { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; padding: 2px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-soft); }
    .sa-seg-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 28px; min-height: 24px; padding: 2px 8px; border: 0; border-radius: var(--sa-r-sm); background: transparent; color: var(--sa-muted); }
    .sa-seg-btn:hover { color: var(--sa-fg); }
    .sa-seg-btn[aria-pressed="true"] { background: var(--sa-card); color: var(--sa-fg); box-shadow: 0 1px 3px color-mix(in oklab, var(--sa-scrim) 55%, transparent); }
    .sa-filter-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 12px 8px; }
    .sa-select { min-height: 30px; max-width: 100%; padding: 3px 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); text-overflow: ellipsis; }
    .sa-select:hover { background: var(--sa-hover); }
    .sa-check { display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 0 8px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-card); cursor: pointer; }
    .sa-check input { margin: 0; accent-color: var(--sa-accent); }

    .sa-viewbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 12px 6px; min-height: 24px; color: var(--sa-muted); }
    .sa-result { flex: 1 1 auto; min-width: 0; }
    .sa-nowrap { white-space: nowrap; }
    .sa-banner { display: flex; align-items: center; gap: 8px; margin: 0 12px 8px; padding: 5px 10px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-soft); color: var(--sa-muted); }
    .sa-banner-text { flex: 1 1 auto; min-width: 0; }
    .sa-banner-warn { color: var(--sa-warning); }
    .sa-banner-warn .sa-icon { color: var(--sa-warning); }

    /* 基准取 0：主区按内容高度参与分配的话，条目一多整列就是负空间，框架区会被一起压缩；这里只让它吃掉剩余空间 */
    .sa-main { position: relative; flex: 1 1 0; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
    .sa-app[data-sa-detail="side"] .sa-main { grid-template-columns: minmax(0, 1fr) 312px; }
    .sa-scroll { grid-column: 1; grid-row: 1; position: relative; min-width: 0; min-height: 0; padding: 0 12px 12px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; outline: none; }
    .sa-canvas { position: relative; min-height: 100%; }
    .sa-overlay { grid-column: 1; grid-row: 1; z-index: 5; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px 16px; overflow-y: auto; text-align: center; color: var(--sa-muted); }
    .sa-overlay-icon { display: inline-flex; color: var(--sa-faint); }
    .sa-overlay-icon .sa-icon { width: 2.5em; height: 2.5em; stroke-width: 1.25; }
    .sa-overlay-title { color: var(--sa-fg); font-size: 1.08em; font-weight: 600; }
    .sa-overlay-text { max-width: 36em; overflow-wrap: anywhere; }
    .sa-overlay-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 4px; }
    .sa-skel-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; width: 100%; margin-bottom: 8px; }
    .sa-app[data-sa-width="mid"] .sa-skel-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .sa-app[data-sa-width="wide"] .sa-skel-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .sa-skel { height: 132px; border-radius: var(--sa-r-lg); background: var(--sa-soft); animation: sa-pulse 1.4s ease-in-out infinite; }
    @keyframes sa-pulse { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }

    .sa-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 6px 14px; border-top: var(--sa-line) solid var(--sa-border); color: var(--sa-muted); font-size: .92em; }
    .sa-foot { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sa-dot { display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--sa-success); vertical-align: 1px; }
    .sa-dot-warn { background: var(--sa-warning); }
    .sa-dot-err { background: var(--sa-danger); }

    /* 未绑定 / 无权限 / 不支持：占满头部以下的整页遮罩 */
    .sa-mask { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; padding: 24px 16px; overflow-y: auto; }
    .sa-mask-card { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; max-width: 440px; padding: 28px 20px; border: var(--sa-line) dashed var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); text-align: center; color: var(--sa-muted); }
    .sa-mask-icon { display: inline-flex; color: var(--sa-accent); }
    .sa-mask-icon .sa-icon { width: 3em; height: 3em; stroke-width: 1.2; }
    .sa-mask-title { color: var(--sa-fg); font-size: 1.17em; font-weight: 600; }
    .sa-mask-text { max-width: 34em; overflow-wrap: anywhere; }
    .sa-mask-text p + p { margin-top: 4px; }
    .sa-mask-hint { color: var(--sa-faint); font-size: .92em; }   /* 附注（如右键入口提示）比正文弱一档 */
    .sa-mask-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }

    .sa-help { position: fixed; z-index: 30; top: 52px; right: 12px; width: min(360px, calc(100vw - 24px)); padding: 12px 14px; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-help-title { margin-bottom: 6px; font-weight: 600; }
    .sa-help-line { display: flex; gap: 8px; padding: 4px 0; color: var(--sa-muted); text-align: left; }
    .sa-help-line .sa-icon { flex: 0 0 auto; margin-top: 2px; color: var(--sa-accent); }
    .sa-help-close { position: absolute; top: 6px; right: 6px; }

    .sa-toast { position: fixed; z-index: 50; left: 50%; bottom: 46px; max-width: calc(100vw - 32px); padding: 8px 14px; transform: translateX(-50%); border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-md); background: var(--sa-card); color: var(--sa-fg); box-shadow: var(--sa-shadow); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    /* 窄屏（真机侧栏）：框架区压到三百三十像素以内 */
    .sa-app[data-sa-width="narrow"] .sa-header { padding: 8px 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-title { font-size: 1.08em; }
    .sa-app[data-sa-width="narrow"] .sa-scopebar { margin: 0 10px 8px; padding: 4px 8px; min-height: 30px; }
    .sa-app[data-sa-width="narrow"] .sa-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-kpi { flex-direction: row; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 10px; }
    .sa-app[data-sa-width="narrow"] .sa-kpi-num { font-size: 1.25em; }
    .sa-app[data-sa-width="narrow"] .sa-kpi-sub { display: none; }
    /* 窗格拖到最小（约 240 像素）：两列的指标卡一行放不下「图标 + 标签 + 数字」，中文标签折出孤字（真机取证：「全部资 / 源」）。
       指标区自己声明为尺寸容器，内容宽不足 280 像素时标签回到数字上方（同宽屏的上下排，数字再多也不挤） */
    @container (max-width: 279px) {
      .sa-app[data-sa-width="narrow"] .sa-kpi { flex-direction: column; align-items: flex-start; gap: 0; }
    }
    .sa-app[data-sa-width="narrow"] .sa-tabs { margin: 0 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-filterbar { margin: 0 10px 6px; flex-wrap: nowrap; }
    .sa-app[data-sa-width="narrow"] .sa-search { flex: 1 1 auto; }
    .sa-app[data-sa-width="narrow"] .sa-seg-label,
    .sa-app[data-sa-width="narrow"] .sa-btn-label { display: none; }
    .sa-app[data-sa-width="narrow"] .sa-seg-btn { padding: 2px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-filter-row { margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-select { flex: 1 1 calc(50% - 3px); min-width: 0; }
    .sa-app[data-sa-width="narrow"] .sa-viewbar { margin: 0 10px 6px; }
    .sa-app[data-sa-width="narrow"] .sa-banner { margin: 0 10px 8px; }
    .sa-app[data-sa-width="narrow"] .sa-scroll { padding: 0 10px 10px; }
    .sa-app[data-sa-width="narrow"] .sa-footer { padding: 5px 10px; font-size: .83em; }
    /* ---------- 条目区（界面分册 §13）----------
       三种布局都摊平等高的行，行绝对定位、按 translateY 摆放；行高是脚本常量（同时写进行内联的 height），CSS 不另记一套。 */
    .sa-row { position: absolute; left: 0; right: 0; display: flex; align-items: stretch; }
    .sa-gridrow { gap: 10px; }

    .sa-card { position: relative; display: flex; flex-direction: column; min-width: 0; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg); background: var(--sa-card); overflow: hidden; cursor: pointer; outline: none; }
    .sa-card:hover { border-color: var(--sa-border-strong); }
    .sa-card.sa-selected { border-color: var(--sa-accent); box-shadow: 0 0 0 1px var(--sa-accent); }
    .sa-card:focus-visible { outline: 2px solid var(--sa-accent); outline-offset: 2px; }
    .sa-card.sa-selected:focus-visible { outline-offset: 3px; }
    .sa-thumb { position: relative; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; overflow: hidden; background: var(--sa-thumb); border-bottom: var(--sa-line) solid var(--sa-thumb-line); }
    .sa-thumb-media { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; width: 100%; height: 100%; min-width: 0; }
    /* 等比完整显示、不裁切（产品规格：缩略图 16:10、contain）；比例不是 16:10 的图在缩略图底色上留边 */
    .sa-thumb-img { display: block; width: 100%; height: 100%; object-fit: contain; }
    .sa-fileart { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-width: 0; max-width: 100%; padding: 4px; }
    .sa-fileart .sa-icon { color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-fileart-caption { max-width: 100%; color: var(--sa-muted); font-size: .92em; font-weight: 600; letter-spacing: .02em; text-transform: uppercase; }
    .sa-fileart-note { max-width: 100%; color: var(--sa-warning); font-size: .83em; text-transform: none; letter-spacing: 0; }
    .sa-tag { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 1px 5px; border-radius: var(--sa-r-xs); background: var(--sa-tag-bg); color: var(--sa-fg); font-size: .83em; line-height: 1.5; }
    .sa-tag-warn { color: var(--sa-warning); }
    .sa-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 7px 9px 8px; }
    .sa-fname { font-weight: 600; }
    .sa-meta-line { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--sa-muted); font-size: .92em; }
    .sa-meta-line .sa-icon { color: var(--sa-faint); }
    .sa-meta-line > span { min-width: 0; }
    .sa-meta-end { display: flex; justify-content: space-between; gap: 6px; }
    .sa-warn-text { flex: 0 0 auto; color: var(--sa-warning); }

    /* 列表与时间线：行内网格列由布局与断点决定；窄屏隐藏来源 / 会话 / 时间，中屏隐藏会话与状态 */
    .sa-listrow, .sa-listhead { display: grid; align-items: center; gap: 10px; flex: 1 1 auto; min-width: 0; padding: 0 11px; grid-template-columns: minmax(150px, 2.1fr) minmax(86px, 1fr) minmax(90px, 1.1fr) 68px 96px 65px; }
    .sa-app[data-sa-width="mid"] .sa-listrow, .sa-app[data-sa-width="mid"] .sa-listhead { grid-template-columns: minmax(120px, 2fr) minmax(70px, 1fr) 68px 96px; }
    .sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead { grid-template-columns: minmax(0, 1fr) 64px 56px; gap: 8px; padding: 0 9px; }
    .sa-app[data-sa-width="mid"] .sa-col-session, .sa-app[data-sa-width="mid"] .sa-col-status { display: none; }
    .sa-app[data-sa-width="narrow"] .sa-col-source, .sa-app[data-sa-width="narrow"] .sa-col-session, .sa-app[data-sa-width="narrow"] .sa-col-date { display: none; }
    .sa-tlrow .sa-listrow { grid-template-columns: minmax(150px, 2fr) minmax(80px, 1fr) 75px 95px 65px; }
    .sa-app[data-sa-width="mid"] .sa-tlrow .sa-listrow { grid-template-columns: minmax(120px, 2fr) minmax(70px, 1fr) 68px 88px; }
    .sa-app[data-sa-width="narrow"] .sa-tlrow .sa-listrow { grid-template-columns: minmax(0, 1fr) 64px; }
    .sa-tlrow .sa-col-session { display: none; }   /* 时间线行不设会话列：会话就是分组头 */
    .sa-app[data-sa-width="mid"] .sa-tlrow .sa-col-status, .sa-app[data-sa-width="narrow"] .sa-tlrow .sa-col-status { display: none; }
    /* 极窄收列（真机取证：窗格拖到最小约 240 像素时，三条轨道把名称列挤到只剩「im…」）。
       按滚动容器的实际内容宽度判断，不看 data-sa-width：内边距、滚动条占位都算在内，经典滚动条的平台上也准。
       容器不足 300 像素时列表再收掉状态列，只留 名称 / 大小（与时间线的窄屏行同形）；选择器带上窄屏前缀是为了
       盖过上面同特异度的窄屏轨道规则（容器查询不加分），必须写在它后面 */
    .sa-scroll { container-type: inline-size; }
    @container (max-width: 299px) {
      .sa-app[data-sa-width="narrow"] .sa-listrow, .sa-app[data-sa-width="narrow"] .sa-listhead { grid-template-columns: minmax(0, 1fr) 64px; }
      .sa-app[data-sa-width="narrow"] .sa-col-status { display: none; }
    }

    .sa-listhead { color: var(--sa-muted); font-size: .92em; }
    .sa-listrow { cursor: pointer; background: var(--sa-card); }
    .sa-listrow:hover, .sa-listrow.sa-selected { background: var(--sa-selected); }
    .sa-listrow[tabindex] { outline: none; }
    .sa-listrow[tabindex]:focus-visible { outline: 2px solid var(--sa-accent); outline-offset: -2px; }
    .sa-col { min-width: 0; }
    .sa-col-size, .sa-col-date { text-align: right; }
    .sa-col-status { text-align: right; }
    .sa-app[data-sa-layout="list"] .sa-row { border-right: var(--sa-line) solid var(--sa-border); border-left: var(--sa-line) solid var(--sa-border); background: var(--sa-card); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-head { border-top: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg) var(--sa-r-lg) 0 0; background: var(--sa-soft); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-item { border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-app[data-sa-layout="list"] .sa-row.sa-row-last { border-bottom-left-radius: var(--sa-r-lg); border-bottom-right-radius: var(--sa-r-lg); }

    .sa-listfile { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .sa-typeicon { display: inline-flex; color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-typeicon .sa-icon { width: 1.5em; height: 1.5em; }
    .sa-listfile-text { min-width: 0; }
    .sa-listsub { color: var(--sa-muted); font-size: .92em; }

    /* 时间线：每个分组是一张卡；分组头带上间距，组内各行左右描边，末行收圆角 */
    .sa-tlcell { display: flex; flex: 1 1 auto; min-width: 0; border-right: var(--sa-line) solid var(--sa-border); border-left: var(--sa-line) solid var(--sa-border); background: var(--sa-card); }
    .sa-tlrow.sa-tl-head .sa-tlcell { border-top: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-lg) var(--sa-r-lg) 0 0; }
    .sa-tlrow.sa-tl-last .sa-tlcell { border-bottom: var(--sa-line) solid var(--sa-border); border-radius: 0 0 var(--sa-r-lg) var(--sa-r-lg); }
    .sa-tlrow.sa-tl-head.sa-tl-last .sa-tlcell { border-radius: var(--sa-r-lg); }
    .sa-tlhead { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0; padding: 0 11px; background: var(--sa-soft); font-weight: 600; cursor: pointer; }
    .sa-tlhead:hover { background: var(--sa-hover); }
    .sa-tlhead .sa-icon { color: var(--sa-muted); }
    .sa-tlhead .sa-chevron { transition: transform .15s ease; }
    .sa-tlrow.sa-collapsed .sa-chevron { transform: rotate(-90deg); }
    .sa-tltitle { min-width: 0; }
    .sa-tlcount { color: var(--sa-muted); font-weight: 400; font-size: .92em; white-space: nowrap; }

    .sa-more { display: flex; align-items: center; justify-content: center; flex: 1 1 auto; color: var(--sa-muted); font-size: .92em; }

    /* 文件类型色调：类型类落在图标或占位图的容器上，图标取 --sa-tone */
    .sa-tone-image { --sa-tone: var(--sa-tone-image); }
    .sa-tone-document { --sa-tone: var(--sa-tone-document); }
    .sa-tone-spreadsheet { --sa-tone: var(--sa-tone-spreadsheet); }
    .sa-tone-archive { --sa-tone: var(--sa-tone-archive); }
    .sa-tone-code { --sa-tone: var(--sa-tone-code); }
    .sa-tone-media { --sa-tone: var(--sa-tone-media); }
    .sa-tone-web { --sa-tone: var(--sa-tone-web); }
    .sa-tone-presentation { --sa-tone: var(--sa-tone-presentation); }
    .sa-tone-other { --sa-tone: var(--sa-tone-other); }
    /* ---------- 详情栏、抽屉与范围选择器（界面分册 §10、§16、§17）---------- */
    .sa-detail { grid-column: 2; grid-row: 1; display: flex; flex-direction: column; min-height: 0; overflow-y: auto; background: var(--sa-card); border-left: var(--sa-line) solid var(--sa-border); scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; }
    .sa-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 10px 8px 14px; border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-detail > * { min-width: 0; }
    .sa-detail-title { flex: 1 1 auto; min-width: 0; font-weight: 600; }
    .sa-detail-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 12px; }
    .sa-detail-thumb { position: relative; display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 10; overflow: hidden; border: var(--sa-line) solid var(--sa-border); border-radius: var(--sa-r-md); background: var(--sa-thumb); cursor: zoom-in; }
    .sa-detail-thumb.sa-not-previewable { cursor: default; }
    .sa-detail-name { font-size: 1.17em; font-weight: 600; overflow-wrap: anywhere; }
    .sa-detail-sub { margin-top: 2px; color: var(--sa-muted); overflow-wrap: anywhere; }
    .sa-props { display: flex; flex-direction: column; gap: 6px; }
    .sa-prop { display: flex; justify-content: space-between; gap: 10px; }
    .sa-props dt { color: var(--sa-muted); white-space: nowrap; }
    .sa-props dd { min-width: 0; text-align: right; overflow-wrap: anywhere; }
    .sa-detail-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
    .sa-detail-actions .sa-btn { min-height: 30px; }
    .sa-detail-actions .sa-btn-span { grid-column: 1 / -1; }
    .sa-detail-note { color: var(--sa-faint); font-size: .92em; text-align: center; }
    /* 已变动文件的内联确认（动作分册 §9）：占满动作区一整行，问题加确认 / 取消 */
    .sa-ask { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-md); background: var(--sa-soft); }
    .sa-ask-text { color: var(--sa-fg); overflow-wrap: anywhere; }
    .sa-ask-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .sa-refs { display: flex; flex-direction: column; gap: 2px; padding-top: 10px; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-refs-title { margin-bottom: 4px; font-weight: 600; }
    .sa-refrow { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px 4px; border-radius: var(--sa-r-sm); cursor: pointer; background: transparent; border: 0; text-align: left; }
    .sa-refrow:hover { background: var(--sa-hover); }
    .sa-refrow > div { flex: 1 1 auto; min-width: 0; }
    .sa-refrow .sa-icon { color: var(--sa-faint); }
    .sa-refname { display: block; font-weight: 500; }
    .sa-refmeta { color: var(--sa-muted); font-size: .92em; }
    .sa-reftag { margin-left: 5px; padding: 0 4px; border: 1px solid var(--sa-border); border-radius: var(--sa-r-xs); color: var(--sa-muted); font-size: .83em; font-weight: 400; white-space: nowrap; }
    .sa-loading { padding: 8px; color: var(--sa-muted); text-align: center; }
    .sa-refs-more { margin-top: 6px; }

    /* 中屏与窄屏：详情变成带遮罩的抽屉（焦点进入、Esc 关闭）；窄屏铺满 */
    .sa-drawer-mask { position: fixed; z-index: 20; inset: 0; background: var(--sa-scrim); }
    .sa-app[data-sa-detail="drawer"] .sa-detail { position: fixed; z-index: 21; top: 0; right: 0; bottom: 0; width: min(380px, 100vw); border-left: var(--sa-line) solid var(--sa-border-strong); box-shadow: var(--sa-shadow); }
    .sa-app[data-sa-width="narrow"][data-sa-detail="drawer"] .sa-detail { width: 100%; }

    .sa-picker { position: fixed; z-index: 30; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--sa-scrim); }
    .sa-picker-dialog { display: flex; flex-direction: column; width: min(520px, 100%); max-height: min(78vh, 640px); overflow: hidden; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-picker-head { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; padding: 10px 10px 10px 8px; border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-picker-title { flex: 1 1 auto; min-width: 0; font-weight: 600; }
    .sa-picker-sub { color: var(--sa-muted); font-size: .92em; }
    .sa-picker .sa-search { margin: 10px 12px 6px; flex: 0 0 auto; }
    .sa-picker-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 8px 8px; scrollbar-width: thin; scrollbar-color: var(--sa-border-strong) transparent; }
    .sa-pickrow { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 6px 8px; border-radius: var(--sa-r-md); cursor: pointer; }
    .sa-pickrow:hover { background: var(--sa-hover); }
    .sa-pickrow[aria-disabled="true"] { color: var(--sa-disabled); cursor: not-allowed; }
    .sa-pickrow[aria-disabled="true"]:hover { background: transparent; }
    .sa-pickicon { display: inline-flex; color: var(--sa-accent); }
    .sa-pickrow[aria-disabled="true"] .sa-pickicon { color: var(--sa-disabled); }
    .sa-picktext { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }
    .sa-pickname { min-width: 0; }
    .sa-pickmeta { color: var(--sa-muted); font-size: .92em; }
    .sa-pickrow .sa-btn { flex: 0 0 auto; min-height: 24px; padding: 1px 7px; font-size: .92em; }
    .sa-picker-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 12px; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-picker-error { flex: 1 1 auto; min-width: 0; color: var(--sa-danger); }
    /* ---------- 预览浮层（界面分册 §15）---------- */
    .sa-lightbox { position: fixed; z-index: 40; inset: 0; display: flex; align-items: center; justify-content: center; padding: 14px; background: var(--sa-scrim); }
    .sa-dialog { display: flex; flex-direction: column; width: min(100%, 1000px); max-height: 94vh; overflow: hidden; border: var(--sa-line) solid var(--sa-border-strong); border-radius: var(--sa-r-xl); background: var(--sa-card); box-shadow: var(--sa-shadow); }
    .sa-dialoghead, .sa-dialogfoot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: 0 0 auto; padding: 8px 12px; }
    .sa-dialoghead { border-bottom: var(--sa-line) solid var(--sa-border); }
    .sa-dialogfoot { flex-wrap: wrap; border-top: var(--sa-line) solid var(--sa-border); }
    .sa-dialoghead-text { min-width: 0; }
    .sa-lb-name { font-weight: 600; }
    .sa-lb-sub { color: var(--sa-muted); font-size: .92em; }
    .sa-dialogfoot-group { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .sa-lb-zoom { min-width: 3.6em; color: var(--sa-muted); text-align: center; }
    .sa-lb-body { position: relative; flex: 1 1 auto; min-height: 0; height: min(65vh, 560px); overflow: auto; background: var(--sa-thumb); overscroll-behavior: contain; outline: none; }
    html[data-sa-width="narrow"] .sa-lb-body { height: 56vh; }
    .sa-lb-stage { display: flex; align-items: center; justify-content: center; min-width: 100%; min-height: 100%; }
    .sa-preview-img { display: block; max-width: none; max-height: none; user-select: none; -webkit-user-drag: none; cursor: grab; }
    .sa-preview-img.sa-dragging { cursor: grabbing; }
    .sa-preview-text { align-self: stretch; width: 100%; margin: 0; padding: 14px 16px; white-space: pre-wrap; word-break: break-all; font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: .92em; line-height: 1.6; }
    .sa-lb-meta { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 20px; color: var(--sa-muted); text-align: center; }
    .sa-lb-meta .sa-icon { color: var(--sa-tone, var(--sa-tone-other)); }
    .sa-lb-props { display: flex; flex-direction: column; gap: 4px; text-align: left; }
    .sa-lb-props dt { color: var(--sa-faint); }
    .sa-lb-props dd { min-width: 0; text-align: right; overflow-wrap: anywhere; }
    .sa-lb-note { position: absolute; top: 8px; left: 50%; max-width: calc(100% - 24px); padding: 2px 10px; transform: translateX(-50%); border-radius: var(--sa-r-full); background: var(--sa-tag-bg); color: var(--sa-muted); font-size: .92em; pointer-events: none; }
    .sa-lb-status { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 24px; color: var(--sa-muted); text-align: center; }
    .sa-lb-status .sa-icon { width: 2em; height: 2em; stroke-width: 1.25; }
    .sa-lb-status.sa-error { color: var(--sa-danger); }
    .sa-lb-spin { animation: sa-spin 1s linear infinite; }
  </style>
</head>
<body>
<script>
  (function () {
    "use strict";
    /* ---------- 文案（界面分册 §7）----------
       三张字典表各在自己的分片里（12 / 14 / 16），都是顶层字面量：键带模块前缀，zh 与 en 的键集合必须相同。
       saI18n 第一次取词时才把表并起来——分片加载期没有任何登记调用。 */
    var saI18n = {
      lang: "zh",
      table: null,
      setLang: function (locale) {
        saI18n.lang = locale === "en-US" ? "en" : "zh";
      },
      row: function (key) {
        if (!saI18n.table) {
          var table = {};
          [SA_I18N_CORE, SA_I18N_ITEMS, SA_I18N_PREVIEW].forEach(function (source) {
            var zh = source && source.zh ? source.zh : {};
            var en = source && source.en ? source.en : {};
            Object.keys(zh).forEach(function (name) {
              table[name] = { zh: zh[name], en: en[name] };
            });
          });
          saI18n.table = table;
        }
        return Object.prototype.hasOwnProperty.call(saI18n.table, key) ? saI18n.table[key] : null;
      },
      /* 缺键回退英文、再回退键名，不抛错；params 做 {name} 占位替换。
         单复数：params 里的计数（n，没有则 total）恰好是 1 时优先取「键名.one」（两种语言都登记，键集才对齐） */
      t: function (key, params) {
        var count = params ? (params.n !== undefined ? params.n : params.total) : undefined;
        var row = count === 1 ? saI18n.row(key + ".one") : null;
        if (!row) row = saI18n.row(key);
        var text = row ? (row[saI18n.lang] != null ? row[saI18n.lang] : (row.zh != null ? row.zh : key)) : key;
        if (params) {
          Object.keys(params).forEach(function (name) {
            text = text.split("{" + name + "}").join(String(params[name]));
          });
        }
        return text;
      }
    };
    /* ---------- 核心文案：框架区、筛选、状态层、范围选择器、详情 ---------- */
    var SA_I18N_CORE = {
      zh: {
        "core.title": "会话资源中心",
        "core.subtitle": "Session Assets",
        "core.scope.switch": "切换范围",
        "core.refresh": "刷新",
        "core.help": "帮助",
        "core.help.title": "关于资源中心",
        "core.help.1": "范围来自右键打开它的项目或任务行，也可以在这里手动选择。",
        "core.help.2": "只读：不修改、不移动任何原附件。",
        "core.help.3": "索引只在本机建立，不联网、不上传。",
        "core.help.4": "文件操作（打开、定位、另存为、复制路径）在本机执行，不联网、不上传。",
        "core.help.close": "关闭",
        "core.scope.project": "项目",
        "core.scope.session": "会话",
        "core.scope.hint.project": "本地项目 · 含归档",
        "core.scope.hint.session": "指定会话",
        "core.kpi.all": "全部资源",
        "core.kpi.all.sub": "唯一资源",
        "core.kpi.all.scanning": "已发现 {n}",
        "core.kpi.image": "图片",
        "core.kpi.image.sub": "图片及截图",
        "core.kpi.other": "其他附件",
        "core.kpi.other.sub": "文档及产物",
        "core.kpi.sessions": "关联会话",
        "core.kpi.sessions.sub": "当前范围",
        "core.type.all": "全部",
        "core.type.nav": "按类型筛选",
        "core.type.image": "图片",
        "core.type.document": "文档",
        "core.type.spreadsheet": "表格",
        "core.type.archive": "压缩包",
        "core.type.code": "代码",
        "core.type.media": "媒体",
        "core.type.web": "网页",
        "core.type.presentation": "演示",
        "core.type.other": "其他",
        "core.source.upload": "用户上传",
        "core.source.paste": "用户粘贴",
        "core.source.reference": "文件引用",
        "core.source.unknown": "来源未知",
        "core.avail.available": "可用",
        "core.avail.missing": "缺失",
        "core.avail.denied": "无权限",
        "core.avail.changed": "已变动",
        "core.avail.unknown": "未知",
        "core.avail.unsupported": "不支持",
        "core.avail.remote": "远程",
        "core.integrity.snapshot": "历史快照",
        "core.integrity.mutable": "当前引用",
        "core.filter": "筛选",
        "core.search.placeholder": "搜索文件名",
        "core.filter.session.all": "全部会话",
        "core.filter.session.more": "其余成员未列出",
        "core.filter.source.all": "全部来源",
        "core.filter.time.all": "全部时间",
        "core.filter.time.today": "今天",
        "core.filter.time.week": "近 7 天",
        "core.filter.status.all": "全部状态",
        "core.filter.status.unavailable": "不可用",
        "core.filter.archived.include": "全部（含归档）",
        "core.filter.archived.exclude": "仅未归档",
        "core.filter.archived.only": "仅已归档",
        "core.filter.agent": "仅子代理来源",
        "core.filter.refs": "显示文件引用",
        "core.sort.recent": "最新优先",
        "core.sort.name": "文件名称",
        "core.sort.size": "大小",
        "core.sort.type": "类型",
        "core.layout.grid": "网格",
        "core.layout.nav": "切换布局",
        "core.layout.list": "列表",
        "core.layout.timeline": "时间线",
        "core.result": "显示 {shown} / {total} 个资源 · {layout}",
        "core.result.unavailable": "{n} 个不可用",
        "core.clear": "清除筛选",
        "core.banner.scanning": "仍在扫描，已发现 {n}",
        "core.banner.stale": "刷新失败，显示的是上次结果",
        "core.retry": "重试",
        "core.overlay.scanning": "已发现 {n}",
        "core.overlay.connecting": "正在读取本地索引…",
        "core.empty.title": "此范围内没有资源",
        "core.empty.text": "上传附件或让工具产出文件后，它们会出现在这里。",
        "core.filtered.title": "没有匹配的资源",
        "core.filtered.text": "换个搜索词，或清除筛选再看。",
        "core.error.title": "加载失败",
        "core.error.timeout": "读取本地索引超时，请重试。",
        "core.error.denied": "没有读取这个范围的权限。",
        "core.error.unavailable": "暂时读不到本地索引，请重试。",
        "core.banner.incomplete": "部分会话未能读取，结果可能不完整",
        "core.footer.index": "本地资源索引",
        "core.footer.complete": "完整",
        "core.footer.scanning": "仍在扫描",
        "core.footer.failed": "刷新失败",
        "core.footer.error": "暂时读不到",
        "core.footer.incomplete": "部分会话未纳入",
        "core.footer.right": "更新于 {time} · 只读，不修改原文件",
        "core.mask.unbound.title": "选择要查看的范围",
        "core.mask.unbound.text": "在下面选择一个项目或会话。",
        "core.mask.unbound.hint": "也可以从项目或任务行的右键菜单打开。",
        "core.mask.permission-denied.title": "需要会话读取授权",
        "core.mask.permission-denied.text": "授权后才能读取这个范围内的会话与附件。",
        "core.mask.unsupported-version.title": "当前宿主版本不支持资源中心",
        "core.mask.unsupported-version.text": "更新 ZCode 后再试。",
        "core.mask.remote-unavailable.title": "远程会话的资源暂不支持查看",
        "core.mask.remote-unavailable.text": "换一个本地项目或会话。",
        "core.grant": "去授权",
        "core.picker.title.projects": "选择项目",
        "core.picker.title.sessions": "选择会话",
        "core.picker.search.projects": "搜索项目",
        "core.picker.search.sessions": "搜索会话",
        "core.picker.whole": "查看整个项目",
        "core.picker.more": "加载更多",
        "core.picker.loading": "加载中…",
        "core.picker.empty": "没有匹配的项",
        "core.picker.none": "没有可选的范围",
        "core.picker.remote": "远程",
        "core.picker.archived": "已归档",
        "core.picker.back": "返回",
        "core.picker.close": "关闭",
        "core.picker.denied": "需要会话读取授权才能列出范围。",
        "core.toast.expired": "选择已过期，请重新选择",
        "core.toast.remote": "远程项目暂不支持",
        "core.toast.denied": "需要会话读取授权",
        "core.toast.scopeFail": "无法切换到该范围",
        "core.toast.noProject": "该会话未归属项目",
        "core.toast.grantDenied": "未获得授权",
        "core.toast.grantUnavailable": "无法弹出授权窗口：请到「新标签页 → 扩展」里授权",
        "core.toast.queryTooLong": "搜索词过长（至多 200 个字符）",
        "core.toast.copied": "已复制文件名",
        "core.toast.clipboard": "剪贴板不可用",
        "core.detail.title": "资源详情",
        "core.detail.close": "关闭详情",
        "core.detail.loading": "加载详情…",
        "core.detail.preview": "快速预览",
        "core.detail.copyName": "复制文件名",
        "core.detail.scopeSession": "该会话的资源",
        "core.detail.scopeProject": "所属项目",
        "core.detail.actionsNote": "文件操作（打开、定位、另存为）将在后续版本提供。",
        "core.detail.refs": "引用记录",
        "core.detail.refsMore": "加载更多",
        "core.detail.refsError": "引用记录暂时读不到，请刷新后重试。",
        "core.detail.props.type": "类型",
        "core.detail.props.size": "大小",
        "core.detail.props.status": "状态",
        "core.detail.props.integrity": "完整性",
        "core.detail.props.time": "时间",
        "core.detail.props.refs": "引用",
        "core.detail.props.dimensions": "尺寸",
        "core.detail.props.dimensionsValue": "{w} × {h}",
        "core.detail.refsValue": "{n} 次",
        "core.detail.ref.archived": "已归档",
        "core.detail.ref.agent": "子代理",
        "core.detail.ref.inherited": "继承自父会话",
        "core.detail.ref.open": "查看该会话的资源",
        "actions.open": "打开",
        "actions.reveal": "在文件管理器中显示",
        "actions.export": "另存为…",
        "actions.copyPath": "复制路径",
        "actions.pending": "正在处理…",
        "actions.pendingExport": "另存为对话框已打开，请选择保存位置",
        "actions.ok.open": "已用默认应用打开",
        "actions.ok.reveal": "已在文件管理器中显示",
        "actions.ok.export": "已保存",
        "actions.ok.copyPath": "路径已复制",
        "actions.cancelled": "已取消",
        "actions.changed.question": "文件在磁盘上已经改变。要打开的是现在的文件。",
        "actions.changed.confirm": "打开现在的文件",
        "actions.changed.cancel": "取消",
        "actions.fail": "操作没有完成。",
        "actions.reason.zero_patch": "当前是零补丁安装，不能操作文件。完整安装后可用。",
        "actions.reason.bridge_probing": "正在确认文件操作是否可用，请稍后再试。",
        "actions.reason.bridge": "主桥没有响应。更新插件后请完全退出，再重新打开 ZCode。",
        "actions.reason.multi_window": "开着多个主窗口时不能操作文件。",
        "actions.reason.deny": "出于安全，这个位置不能从这里操作。",
        "actions.reason.local_missing": "原文件已经不在磁盘上了。",
        "actions.reason.not_regular_file": "这不是普通文件，不能打开。",
        "actions.reason.changed_file": "文件在磁盘上已经改变。",
        "actions.reason.too_large": "文件超过可处理的大小上限。",
        "actions.reason.executable_file": "出于安全，可执行文件和脚本不从这里直接打开。可以另存为，或在文件管理器里打开。",
        "actions.reason.no_file": "保存在会话记录里，没有原文件",
        "actions.reason.no_original_file": "这个附件保存在会话记录里，没有对应的原文件。可以另存为。",
        "actions.reason.artifact_missing": "附件内容已经不在了。",
        "actions.reason.write_failed": "没能写入所选位置。",
        "actions.reason.open_failed": "系统没能打开它。",
        "actions.reason.busy": "正在处理其它操作，请稍后再试。",
        "actions.reason.scope_changed": "范围已经切换，这次操作已取消。",
        "actions.reason.unsupported": "此类文件暂不支持这样操作。",
        "actions.nav.open": "打开来源会话",
        "actions.nav.ok": "已跳转到来源会话。",
        "actions.nav.unsupported": "当前宿主不支持从资源跳转会话。"
      },
      en: {
        "core.title": "Session Assets",
        "core.subtitle": "Local, read-only index",
        "core.scope.switch": "Switch scope",
        "core.refresh": "Refresh",
        "core.help": "Help",
        "core.help.title": "About the asset center",
        "core.help.1": "The scope comes from the project or task row you opened it from, or you can pick one here.",
        "core.help.2": "Read-only: original attachments are never modified or moved.",
        "core.help.3": "The index is built on this machine. Nothing is uploaded.",
        "core.help.4": "File actions (open, reveal, save as, copy path) run on this machine. Nothing is uploaded.",
        "core.help.close": "Close",
        "core.scope.project": "Project",
        "core.scope.session": "Session",
        "core.scope.hint.project": "Local project · includes archived",
        "core.scope.hint.session": "Single session",
        "core.kpi.all": "All assets",
        "core.kpi.all.sub": "Unique assets",
        "core.kpi.all.scanning": "{n} found",
        "core.kpi.image": "Images",
        "core.kpi.image.sub": "Images and screenshots",
        "core.kpi.other": "Other files",
        "core.kpi.other.sub": "Documents and outputs",
        "core.kpi.sessions": "Sessions",
        "core.kpi.sessions.sub": "In this scope",
        "core.type.all": "All",
        "core.type.nav": "Filter by type",
        "core.type.image": "Images",
        "core.type.document": "Documents",
        "core.type.spreadsheet": "Spreadsheets",
        "core.type.archive": "Archives",
        "core.type.code": "Code",
        "core.type.media": "Media",
        "core.type.web": "Web",
        "core.type.presentation": "Presentations",
        "core.type.other": "Other",
        "core.source.upload": "Uploaded",
        "core.source.paste": "Pasted",
        "core.source.reference": "File reference",
        "core.source.unknown": "Unknown source",
        "core.avail.available": "Available",
        "core.avail.missing": "Missing",
        "core.avail.denied": "No access",
        "core.avail.changed": "Changed",
        "core.avail.unknown": "Unknown",
        "core.avail.unsupported": "Unsupported",
        "core.avail.remote": "Remote",
        "core.integrity.snapshot": "Saved snapshot",
        "core.integrity.mutable": "Current file",
        "core.filter": "Filters",
        "core.search.placeholder": "Search file names",
        "core.filter.session.all": "All sessions",
        "core.filter.session.more": "More sessions not listed",
        "core.filter.source.all": "All sources",
        "core.filter.time.all": "Any time",
        "core.filter.time.today": "Today",
        "core.filter.time.week": "Last 7 days",
        "core.filter.status.all": "Any status",
        "core.filter.status.unavailable": "Unavailable",
        "core.filter.archived.include": "All (incl. archived)",
        "core.filter.archived.exclude": "Not archived",
        "core.filter.archived.only": "Archived only",
        "core.filter.agent": "Subagent sources only",
        "core.filter.refs": "Include file references",
        "core.sort.recent": "Newest first",
        "core.sort.name": "File name",
        "core.sort.size": "Size",
        "core.sort.type": "Type",
        "core.layout.grid": "Grid",
        "core.layout.nav": "Switch layout",
        "core.layout.list": "List",
        "core.layout.timeline": "Timeline",
        "core.result": "Showing {shown} / {total} · {layout}",
        "core.result.unavailable": "{n} unavailable",
        "core.clear": "Clear filters",
        "core.banner.scanning": "Still scanning, {n} found so far",
        "core.banner.stale": "Refresh failed, showing previous results",
        "core.retry": "Retry",
        "core.overlay.scanning": "{n} found so far",
        "core.overlay.connecting": "Reading the local index…",
        "core.empty.title": "No assets in this scope",
        "core.empty.text": "Attachments and files produced by tools appear here.",
        "core.filtered.title": "No matching assets",
        "core.filtered.text": "Try another search or clear the filters.",
        "core.error.title": "Couldn't load",
        "core.error.timeout": "Reading the local index timed out. Try again.",
        "core.error.denied": "This scope can't be read.",
        "core.error.unavailable": "The local index can't be read right now. Try again.",
        "core.banner.incomplete": "Some sessions couldn't be read. Results may be incomplete",
        "core.footer.index": "Local asset index",
        "core.footer.complete": "Complete",
        "core.footer.scanning": "Still scanning",
        "core.footer.failed": "Refresh failed",
        "core.footer.error": "Unavailable",
        "core.footer.incomplete": "Partial",
        "core.footer.right": "Updated {time} · Read-only, original files are never modified",
        "core.mask.unbound.title": "Choose a scope",
        "core.mask.unbound.text": "Pick a project or session below.",
        "core.mask.unbound.hint": "You can also open it from the context menu of a project or task row.",
        "core.mask.permission-denied.title": "Session access required",
        "core.mask.permission-denied.text": "Session access is needed to read the sessions and attachments in this scope.",
        "core.mask.unsupported-version.title": "This host version doesn't support the asset center",
        "core.mask.unsupported-version.text": "Update ZCode and try again.",
        "core.mask.remote-unavailable.title": "Assets of remote sessions aren't supported yet",
        "core.mask.remote-unavailable.text": "Choose a local project or session instead.",
        "core.grant": "Grant access",
        "core.picker.title.projects": "Choose a project",
        "core.picker.title.sessions": "Choose a session",
        "core.picker.search.projects": "Search projects",
        "core.picker.search.sessions": "Search sessions",
        "core.picker.whole": "View whole project",
        "core.picker.more": "Load more",
        "core.picker.loading": "Loading…",
        "core.picker.empty": "No matches",
        "core.picker.none": "Nothing to choose from",
        "core.picker.remote": "Remote",
        "core.picker.archived": "Archived",
        "core.picker.back": "Back",
        "core.picker.close": "Close",
        "core.picker.denied": "Session access is needed to list scopes.",
        "core.toast.expired": "That choice expired. Choose again",
        "core.toast.remote": "Remote projects aren't supported yet",
        "core.toast.denied": "Session access required",
        "core.toast.scopeFail": "Couldn't switch to that scope",
        "core.toast.noProject": "This session isn't in a project",
        "core.toast.grantDenied": "Access was not granted",
        "core.toast.grantUnavailable": "Couldn't show the access prompt; grant it on the New tab page",
        "core.toast.queryTooLong": "Search text is too long (200 characters max)",
        "core.toast.copied": "File name copied",
        "core.toast.clipboard": "Clipboard unavailable",
        "core.detail.title": "Asset details",
        "core.detail.close": "Close details",
        "core.detail.loading": "Loading details…",
        "core.detail.preview": "Quick preview",
        "core.detail.copyName": "Copy file name",
        "core.detail.scopeSession": "This session's assets",
        "core.detail.scopeProject": "Parent project",
        "core.detail.actionsNote": "File actions (open, reveal, save as) arrive in a later version.",
        "core.detail.refs": "References",
        "core.detail.refsMore": "Load more",
        "core.detail.refsError": "References can't be read right now. Refresh and try again.",
        "core.detail.props.type": "Type",
        "core.detail.props.size": "Size",
        "core.detail.props.status": "State",
        "core.detail.props.integrity": "Integrity",
        "core.detail.props.time": "Time",
        "core.detail.props.refs": "References",
        "core.detail.props.dimensions": "Dimensions",
        "core.detail.props.dimensionsValue": "{w} × {h}",
        "core.detail.refsValue": "{n} uses",
        "core.detail.ref.archived": "Archived",
        "core.detail.ref.agent": "Subagent",
        "core.detail.ref.inherited": "Inherited from parent",
        "core.detail.ref.open": "View this session's assets",
        "actions.open": "Open",
        "actions.reveal": "Reveal in File Manager",
        "actions.export": "Save As…",
        "actions.copyPath": "Copy Path",
        "actions.pending": "Working…",
        "actions.pendingExport": "The save dialog is open — choose where to save",
        "actions.ok.open": "Opened with the default app",
        "actions.ok.reveal": "Revealed in the file manager",
        "actions.ok.export": "Saved",
        "actions.ok.copyPath": "Path copied",
        "actions.cancelled": "Cancelled",
        "actions.changed.question": "The file on disk has changed. This opens the file as it is now.",
        "actions.changed.confirm": "Open current file",
        "actions.changed.cancel": "Cancel",
        "actions.fail": "The action didn't complete.",
        "actions.reason.zero_patch": "File actions need the full install — zero-patch mode can't touch files.",
        "actions.reason.bridge_probing": "Still checking whether file actions are available — try again shortly.",
        "actions.reason.bridge": "The main bridge isn't responding. Fully quit and reopen ZCode after updating.",
        "actions.reason.multi_window": "File actions aren't available while multiple main windows are open.",
        "actions.reason.deny": "For safety, this location can't be used from here.",
        "actions.reason.local_missing": "The original file is no longer on disk.",
        "actions.reason.not_regular_file": "This isn't a regular file, so it can't be opened.",
        "actions.reason.changed_file": "The file on disk has changed.",
        "actions.reason.too_large": "The file is over the size limit.",
        "actions.reason.executable_file": "For safety, executables and scripts aren't opened from here. Save a copy, or open it from the file manager.",
        "actions.reason.no_file": "Saved in the session record — there's no original file",
        "actions.reason.no_original_file": "This attachment lives in the session record — there's no original file. Use Save As instead.",
        "actions.reason.artifact_missing": "The attachment content is gone.",
        "actions.reason.write_failed": "Couldn't write to the chosen location.",
        "actions.reason.open_failed": "The system couldn't open it.",
        "actions.reason.busy": "Another action is still running — try again shortly.",
        "actions.reason.scope_changed": "The scope changed, so the action was cancelled.",
        "actions.reason.unsupported": "This file type can't be handled this way yet.",
        "actions.nav.open": "Open source session",
        "actions.nav.ok": "Jumped to the source session.",
        "actions.nav.unsupported": "This host can't jump to sessions from here."
      }
    };
    /* ---------- 条目区文案：卡片与列表行、缩略图占位原因、时间线 ---------- */
    var SA_I18N_ITEMS = {
      zh: {
        "items.tag.refs": "{n} 次引用",
        "items.tag.refs.one": "{n} 次引用",
        "items.tag.unavailable": "不可用",
        "items.missing": "缺失",
        "items.col.name": "名称",
        "items.col.source": "来源",
        "items.col.session": "会话",
        "items.col.size": "大小",
        "items.col.time": "时间",
        "items.col.status": "状态",
        "items.timeline.count": "{n} 个资源",
        "items.timeline.count.one": "{n} 个资源",
        "items.timeline.today": "今天",
        "items.timeline.yesterday": "昨天",
        "items.timeline.untitled": "未命名会话",
        "items.card.select": "选择这个资源",
        "items.card.open": "打开预览",
        "items.list.label": "资源列表",
        "items.more.loading": "加载中…",
        "items.thumb.unavailable": "原文件不可用",
        "items.thumb.unsupported": "暂不支持这种图片格式",
        "items.thumb.imageTooLarge": "图片过大",
        "items.thumb.tooLarge": "缩略图过大",
        "items.thumb.denied": "无权限",
        "items.thumb.retry": "缩略图暂不可用",
        "items.thumb.undecodable": "无法解码这张图片"
      },
      en: {
        "items.tag.refs": "{n} uses",
        "items.tag.refs.one": "{n} use",
        "items.tag.unavailable": "Unavailable",
        "items.missing": "Missing",
        "items.col.name": "Name",
        "items.col.source": "Source",
        "items.col.session": "Session",
        "items.col.size": "Size",
        "items.col.time": "Time",
        "items.col.status": "State",
        "items.timeline.count": "{n} assets",
        "items.timeline.count.one": "{n} asset",
        "items.timeline.today": "Today",
        "items.timeline.yesterday": "Yesterday",
        "items.timeline.untitled": "Untitled session",
        "items.card.select": "Select this asset",
        "items.card.open": "Open preview",
        "items.list.label": "Asset list",
        "items.more.loading": "Loading…",
        "items.thumb.unavailable": "Original unavailable",
        "items.thumb.unsupported": "This image format isn't supported yet",
        "items.thumb.imageTooLarge": "Image too large",
        "items.thumb.tooLarge": "Thumbnail too large",
        "items.thumb.denied": "No access",
        "items.thumb.retry": "Thumbnail unavailable",
        "items.thumb.undecodable": "This image can't be decoded"
      }
    };
    /* ---------- 预览文案：浮层、三种预览方式、失败原因 ---------- */
    var SA_I18N_PREVIEW = {
      zh: {
        "preview.title": "快速预览",
        "preview.close": "关闭预览",
        "preview.prev": "上一项",
        "preview.next": "下一项",
        "preview.zoomIn": "放大",
        "preview.zoomOut": "缩小",
        "preview.fit": "适应",
        "preview.copyName": "复制文件名",
        "preview.loading": "加载预览…",
        "preview.error": "预览加载失败",
        "preview.retry": "重试",
        "preview.position": "第 {n} / {total} 项",
        "preview.meta.title": "文件属性预览",
        "preview.meta.text": "此类文件暂不支持在线预览。",
        "preview.meta.type": "类型",
        "preview.meta.size": "大小",
        "preview.meta.dimensions": "尺寸",
        "preview.meta.mime": "MIME 类型",
        "preview.text.lines": "仅显示前 100 行",
        "preview.text.cols": "每行只显示前 {n} 列",
        "preview.text.bytes": "内容较长，只显示前 64 KB",
        "preview.reason.artifact_missing": "原文件已不在保存位置",
        "preview.reason.local_missing": "原文件已不在原位",
        "preview.reason.denied": "无权限读取原文件",
        "preview.reason.changed": "原文件已被修改",
        "preview.reason.unsupported_mime": "暂不支持预览这种格式",
        "preview.reason.too_large": "文件过大，无法预览",
        "preview.reason.busy": "正在加载其他预览",
        "preview.reason.timeout": "预览超时",
        "preview.reason.stale_generation": "资源列表已更新，请重试",
        "preview.reason.scope_mismatch": "范围已变化",
        "preview.reason.schema_unsupported": "无法读取这种存储格式",
        "preview.reason.undecodable": "无法解码这张图片",
        "preview.reason.default": "原文件不可用"
      },
      en: {
        "preview.title": "Quick preview",
        "preview.close": "Close preview",
        "preview.prev": "Previous",
        "preview.next": "Next",
        "preview.zoomIn": "Zoom in",
        "preview.zoomOut": "Zoom out",
        "preview.fit": "Fit",
        "preview.copyName": "Copy file name",
        "preview.loading": "Loading preview…",
        "preview.error": "Couldn't load preview",
        "preview.retry": "Retry",
        "preview.position": "{n} of {total}",
        "preview.meta.title": "File properties",
        "preview.meta.text": "Inline preview isn't supported for this file type yet.",
        "preview.meta.type": "Type",
        "preview.meta.size": "Size",
        "preview.meta.dimensions": "Dimensions",
        "preview.meta.mime": "MIME type",
        "preview.text.lines": "Showing the first 100 lines",
        "preview.text.cols": "Each line shows its first {n} columns",
        "preview.text.bytes": "The content is long. Showing the first 64 KB",
        "preview.reason.artifact_missing": "The original is no longer where it was saved",
        "preview.reason.local_missing": "The original file is no longer at its location",
        "preview.reason.denied": "No access to the original file",
        "preview.reason.changed": "The original file has changed",
        "preview.reason.unsupported_mime": "Inline preview isn't supported for this format",
        "preview.reason.too_large": "The file is too large to preview",
        "preview.reason.busy": "Another preview is still loading",
        "preview.reason.timeout": "The preview timed out",
        "preview.reason.stale_generation": "The asset list changed. Try again",
        "preview.reason.scope_mismatch": "The scope changed",
        "preview.reason.schema_unsupported": "This storage format can't be read",
        "preview.reason.undecodable": "This image can't be decoded",
        "preview.reason.default": "The original file is unavailable"
      }
    };
    /* ---------- 工具（界面分册 §11、§13、§15）---------- */
    var SA_SVG_NS = "http://www.w3.org/2000/svg";
    /* 图标形状表：24 × 24 网格的描边图标，由 icon() 用 createElementNS 程序生成（文件里不出现内联 SVG 文本） */
    var SA_ICONS = {
      images: [["rect", { x: 3, y: 3, width: 15, height: 15, rx: 2 }], ["path", { d: "M7 21h12a2 2 0 0 0 2-2V7M3 14l5-5 4 4 3-3 3 3" }], ["circle", { cx: 13, cy: 7, r: 1 }]],
      image: [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 3 }], ["circle", { cx: 9, cy: 9, r: 2 }], ["path", { d: "m3 17 5-5 4 4 4-6 5 7" }]],
      file: [["path", { d: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6" }]],
      sheet: [["path", { d: "M5 3h10l4 4v14H5zM15 3v5h4M5 11h14M5 15h14M11 11v10" }]],
      archive: [["rect", { x: 4, y: 3, width: 16, height: 5, rx: 1 }], ["path", { d: "M5 8v13h14V8M10 12h4" }]],
      code: [["path", { d: "M8 3h8l4 4v14H4V3h4M9 11l-3 3 3 3M15 11l3 3-3 3M13 10l-2 8" }]],
      video: [["rect", { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ["path", { d: "m10 9 5 3-5 3z" }]],
      globe: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M3 12h18M12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18" }]],
      presentation: [["path", { d: "M3 4h18v13H3zM12 17v4M7 21h10M7 13l4-5 3 3 3-4" }]],
      folder: [["path", { d: "M3 5h6l2 3h10v11H3z" }]],
      message: [["path", { d: "M4 4h16v13H9l-5 4z" }]],
      search: [["circle", { cx: 10, cy: 10, r: 6 }], ["path", { d: "m15 15 5 5" }]],
      refresh: [["path", { d: "M20 11a8 8 0 1 0-2 6M20 4v7h-7" }]],
      grid: [["rect", { x: 3, y: 3, width: 7, height: 7, rx: 1 }], ["rect", { x: 14, y: 3, width: 7, height: 7, rx: 1 }], ["rect", { x: 3, y: 14, width: 7, height: 7, rx: 1 }], ["rect", { x: 14, y: 14, width: 7, height: 7, rx: 1 }]],
      list: [["path", { d: "M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1" }]],
      timeline: [["path", { d: "M5 3v18M10 5h11M10 12h11M10 19h11" }], ["circle", { cx: 5, cy: 5, r: 1 }], ["circle", { cx: 5, cy: 12, r: 1 }], ["circle", { cx: 5, cy: 19, r: 1 }]],
      x: [["path", { d: "m6 6 12 12M18 6 6 18" }]],
      copy: [["rect", { x: 8, y: 8, width: 12, height: 12, rx: 2 }], ["path", { d: "M16 8V4H4v12h4" }]],
      left: [["path", { d: "m15 5-7 7 7 7" }]],
      right: [["path", { d: "m9 5 7 7-7 7" }]],
      down: [["path", { d: "m6 9 6 6 6-6" }]],
      alert: [["path", { d: "m12 3 10 18H2zM12 9v5M12 17v1" }]],
      eye: [["path", { d: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z" }], ["circle", { cx: 12, cy: 12, r: 3 }]],
      plus: [["path", { d: "M12 4v16M4 12h16" }]],
      minus: [["path", { d: "M5 12h14" }]],
      check: [["path", { d: "m5 12 5 5 9-10" }]],
      filter: [["path", { d: "M3 5h18l-7 8v6l-4-2v-4z" }]],
      help: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 1-1 1.7M12 17v.01" }]],
      lock: [["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }]],
      switch: [["path", { d: "M4 7h13M14 4l3 3-3 3M20 17H7M10 14l-3 3 3 3" }]],
      fit: [["path", { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" }]],
      open: [["path", { d: "M14 4h6v6M20 4l-8 8" }], ["path", { d: "M19 13v6H5V5h6" }]],
      save: [["path", { d: "M12 4v10M8 10l4 4 4-4" }], ["path", { d: "M5 19h14" }]],
      info: [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M12 11v5M12 8v.01" }]]
    };
    var SA_TYPES = ["image", "document", "spreadsheet", "archive", "code", "media", "web", "presentation", "other"];
    var SA_TYPE_ICON = { image: "image", document: "file", spreadsheet: "sheet", archive: "archive", code: "code", media: "video", web: "globe", presentation: "presentation", other: "file" };
    var SA_IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
    var SA_IMAGE_EXTS = ["PNG", "JPG", "JPEG", "GIF", "WEBP"];
    var SA_MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    function saPad2(n) { return (n < 10 ? "0" : "") + n; }

    var saUtil = {
      icon: function (name, cls) {
        var svg = document.createElementNS(SA_SVG_NS, "svg");
        svg.setAttribute("class", cls ? "sa-icon " + cls : "sa-icon");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        var shapes = SA_ICONS[name] || SA_ICONS.file;
        for (var i = 0; i < shapes.length; i += 1) {
          var node = document.createElementNS(SA_SVG_NS, shapes[i][0]);
          var attrs = shapes[i][1] || {};
          Object.keys(attrs).forEach(function (key) { node.setAttribute(key, String(attrs[key])); });
          svg.appendChild(node);
        }
        return svg;
      },
      /* 建元素：cls 进 class；opts = { id, text, title, attrs: {名: 值}, props: {属性名: 值} }。文本只经 textContent */
      el: function (tag, cls, opts) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (opts) {
          if (opts.id) node.id = opts.id;
          if (opts.text != null) node.textContent = String(opts.text);
          if (opts.title != null) node.setAttribute("title", String(opts.title));
          if (opts.attrs) {
            Object.keys(opts.attrs).forEach(function (key) { node.setAttribute(key, String(opts.attrs[key])); });
          }
          if (opts.props) {
            Object.keys(opts.props).forEach(function (key) { node[key] = opts.props[key]; });
          }
        }
        return node;
      },
      add: function (parent) {
        for (var i = 1; i < arguments.length; i += 1) {
          if (arguments[i] != null) parent.appendChild(arguments[i]);
        }
        return parent;
      },
      clear: function (node) {
        while (node && node.firstChild) node.removeChild(node.firstChild);
        return node;
      },
      /* 动作按钮：动作名进 data-sa-action，图标名与文案由调用方给；label 为空时是纯图标按钮 */
      btn: function (action, icon, label, opts) {
        var o = opts || {};
        var node = saUtil.el("button", o.cls || "sa-btn", {
          id: o.id,
          attrs: Object.assign({ type: "button", "data-sa-action": action }, o.attrs || {}),
          props: { disabled: o.disabled === true, hidden: o.hidden === true }
        });
        if (icon) node.appendChild(saUtil.icon(icon));
        if (label) node.appendChild(saUtil.el("span", o.labelCls || "", { text: label }));
        if (o.title) node.setAttribute("title", o.title);
        if (o.aria) node.setAttribute("aria-label", o.aria);
        return node;
      },
      on: function (node, type, handler, opts) {
        if (!node || typeof node.addEventListener !== "function") return function () {};
        node.addEventListener(type, handler, opts);
        return function () { node.removeEventListener(type, handler, opts); };
      },
      clamp: function (value, lo, hi) { return value < lo ? lo : value > hi ? hi : value; },
      /* 起一个到点必清的计时器（结算时 clearTimeout，不留悬挂定时器） */
      arm: function (fn, ms) {
        var id = setTimeout(fn, ms);
        if (id && typeof id.unref === "function") id.unref();
        return id;
      },
      /* 防抖：返回 { call, cancel }，call 每次重新计时 */
      debounce: function (fn, ms) {
        var timer = null;
        return {
          call: function () {
            var args = arguments;
            if (timer != null) clearTimeout(timer);
            timer = setTimeout(function () { timer = null; fn.apply(null, args); }, ms);
            return timer;
          },
          cancel: function () {
            if (timer != null) { clearTimeout(timer); timer = null; }
          }
        };
      },
      fmtSize: function (bytes) {
        if (typeof bytes !== "number" || !isFinite(bytes) || bytes < 0) return "—";
        if (bytes < 1024) return bytes + " B";
        var units = ["KB", "MB", "GB", "TB"];
        var value = bytes / 1024;
        var unit = 0;
        while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
        return (value < 10 ? value.toFixed(1) : Math.round(value)) + " " + units[unit];
      },
      fmtInt: function (n) {
        if (typeof n !== "number" || !isFinite(n)) return "—";
        return String(n);
      },
      fmtTime: function (ms) {
        if (!saUtil.validTime(ms)) return "—";
        var d = new Date(ms);
        return saPad2(d.getHours()) + ":" + saPad2(d.getMinutes());
      },
      validTime: function (ms) { return typeof ms === "number" && isFinite(ms) && ms > 0; },
      /* 日期时间：中文「MM-DD HH:mm」（当年省略年份，今天只给时刻）；英文「Dec 5, 22:36」 */
      fmtDate: function (ms, lang, now) {
        if (!saUtil.validTime(ms)) return "—";
        var d = new Date(ms);
        var ref = new Date(typeof now === "number" ? now : Date.now());
        var sameDay = d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate();
        var hm = saPad2(d.getHours()) + ":" + saPad2(d.getMinutes());
        if (sameDay) return hm;
        if (lang === "en") {
          var day = SA_MONTHS_EN[d.getMonth()] + " " + d.getDate();
          return d.getFullYear() === ref.getFullYear() ? day + ", " + hm : day + ", " + d.getFullYear() + ", " + hm;
        }
        var md = saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
        return d.getFullYear() === ref.getFullYear() ? md + " " + hm : d.getFullYear() + "-" + md + " " + hm;
      },
      /* 文件扩展名（大写，至多五个字符）；没有扩展名或名字以点开头时为空串 */
      extOf: function (name) {
        var base = typeof name === "string" ? name : "";
        var cut = base.lastIndexOf(".");
        if (cut <= 0 || cut === base.length - 1) return "";
        return base.slice(cut + 1).toUpperCase().slice(0, 5);
      },
      fileArt: function (asset) {
        var type = SA_TYPES.indexOf(asset && asset.type) >= 0 ? asset.type : "other";
        return { icon: SA_TYPE_ICON[type], tone: "sa-tone-" + type, ext: saUtil.extOf(asset && asset.name) };
      },
      /* 预览方式：能打开的回 image / text / metadata，不能打开（原文件不可用）回空串 */
      previewMode: function (asset) {
        if (!asset || asset.availability !== "available" || !asset.hasContent) return "";
        var mime = typeof asset.mime === "string" ? asset.mime.toLowerCase() : "";
        if (asset.type === "image") {
          var byMime = mime ? SA_IMAGE_MIMES.indexOf(mime) >= 0 : true;
          return byMime ? "image" : "metadata";
        }
        if (mime === "text/html" || mime === "image/svg+xml") return "metadata";
        return /^text\//.test(mime) || mime === "application/json" ? "text" : "metadata";
      },
      /* 解不出回 null、不抛：调用方在 Promise 回调里同步调它，抛出去就是一条没人接的拒绝。worker 发的 base64 由
       * 标准库生成，正常走不到这里 */
      b64ToBytes: function (b64) {
        var text = String(b64 || "");
        var out = new Uint8Array(Math.floor(text.length * 3 / 4));
        var at = 0;
        try {
          for (var i = 0; i < text.length; i += 8192) {
            var chunk = atob(text.slice(i, i + 8192));
            for (var j = 0; j < chunk.length; j += 1) {
              out[at] = chunk.charCodeAt(j);
              at += 1;
            }
          }
        } catch (err) {
          return null;
        }
        return out.subarray(0, at);
      },
      bytesToBlob: function (bytes, mime) {
        return new Blob([bytes], { type: typeof mime === "string" && mime ? mime : "application/octet-stream" });
      },
      /* 复制到剪贴板：navigator.clipboard 失败时退回临时 textarea + execCommand；都失败回 false，不假装成功 */
      copyText: function (text) {
        return new Promise(function (resolve) {
          var done = false;
          function finish(ok) { if (!done) { done = true; resolve(ok === true); } }
          function fallback() {
            try {
              var ta = document.createElement("textarea");
              ta.value = text;
              ta.setAttribute("readonly", "");
              ta.style.setProperty("position", "fixed");
              ta.style.setProperty("opacity", "0");
              document.body.appendChild(ta);
              ta.select();
              var ok = false;
              try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
              ta.remove();
              finish(ok);
            } catch (e) {
              finish(false);
            }
          }
          try {
            var clipboard = typeof navigator !== "undefined" ? navigator.clipboard : null;
            if (!clipboard || typeof clipboard.writeText !== "function") { fallback(); return; }
            clipboard.writeText(text).then(function () { finish(true); }, fallback);
          } catch (e) {
            fallback();
          }
        });
      }
    };
    /* ---------- 工具调用封装（界面分册 §9）----------
       页面只经这里调视图工具。回包统一成 {ok: true, data} 或 {ok: false, code, reason}：
       异常、畸形应答、宿主的 isError 一律归一成 unavailable；超时归 timeout；过期（代际或 epoch 变了）归 cancelled。
       在途的调用无法中止（宿主没有中止接口），「取消」= 丢弃回包。这里只计数、不记内容。 */
    var SA_TOOL_LIMITS = { assets_list: 1, assets_snapshot: 1, assets_sessions: 1, assets_detail: 1, assets_references: 1, assets_thumbnail: 3, assets_preview: 1, assets_refresh: 1 };
    /* 动作工具不做这里的上限（页面对同一资源一次只放一个动作，超出由扩展进程回 busy）；
       action_status 不带代际（入参只有 actionRef），回包的 generation 也不查——换绑时页面已把待定动作清零 */
    var SA_GEN_TOOLS = { assets_list: 1, assets_sessions: 1, assets_detail: 1, assets_references: 1, assets_thumbnail: 1, assets_preview: 1, assets_refresh: 1,
      assets_open: 1, assets_reveal: 1, assets_export: 1, assets_copy_path: 1, assets_open_session: 1 };
    var SA_ERROR_CODES = { scope_unbound: 1, scope_mismatch: 1, stale_generation: 1, denied: 1, remote_unsupported: 1, schema_unsupported: 1,
      artifact_missing: 1, local_missing: 1, changed: 1, unsupported_mime: 1, too_large: 1, busy: 1, timeout: 1, cancelled: 1, unavailable: 1,
      navigation_unsupported: 1, ambiguous_instance: 1, binding_unverified: 1, multi_window: 1, expired: 1,
      zero_patch: 1, bridge_probing: 1, bridge_unavailable: 1, actions_unsupported: 1, no_target: 1, no_original_file: 1, executable_file: 1 };
    var saApi = {
      STATE_URI: "ui://zusage/session-assets/state",
      TIMEOUT_MS: 15000,
      epoch: 0,
      live: {},
      stats: { calls: 0, timeouts: 0 },
      /* 让全部在途回包作废（换绑、重置、关闭时调） */
      bump: function () { saApi.epoch += 1; },
      inflight: function (name) { return (saApi.live[name] || []).length; },
      /* 关闭页面：全部在途调用立即按取消结算、计时器清空（宿主没有中止接口，回包到达后自然丢弃） */
      abort: function () {
        saApi.bump();
        Object.keys(saApi.live).forEach(function (name) {
          saApi.live[name].slice().forEach(function (entry) { saApi.settle(entry, { ok: false, code: "cancelled" }); });
        });
      },
      /* 把宿主的调用结果拆成工具层给的对象；拿不到回 null */
      unwrap: function (res) {
        if (!res) return null;
        if (typeof res === "string") {
          try { return JSON.parse(res); } catch (e) { return null; }
        }
        if (typeof res !== "object") return null;
        if (res.isError === true) return null;
        if (res.structuredContent && typeof res.structuredContent === "object") return res.structuredContent;
        if (Array.isArray(res.content)) {
          var text = "";
          res.content.forEach(function (part) { if (part && typeof part.text === "string") text += part.text; });
          if (!text) return null;
          try { return JSON.parse(text); } catch (e) { return null; }
        }
        return res;
      },
      normalize: function (name, res, epoch) {
        if (epoch !== saApi.epoch) return { ok: false, code: "cancelled" };
        var data = saApi.unwrap(res);
        if (!data || typeof data !== "object") return { ok: false, code: "unavailable" };
        if (data.error && typeof data.error === "object") {
          var code = SA_ERROR_CODES[data.error.code] ? data.error.code : "unavailable";
          /* error 原样透传：调用方要能分辨「工具给了失败裁决」（有 error）与「调用本身超时 / 异常」
             （没有 error，动作分册 §9 的状态查询补偿只认后者） */
          return { ok: false, code: code, reason: typeof data.error.reason === "string" ? data.error.reason : undefined, error: data.error };
        }
        if (SA_GEN_TOOLS[name] && typeof data.generation === "number" && saStore.state
          && data.generation !== saStore.state.generation) {
          return { ok: false, code: "stale_generation" };
        }
        return { ok: true, data: data };
      },
      call: function (name, input) {
        var params = input ? JSON.parse(JSON.stringify(input)) : {};
        var epoch = saApi.epoch;
        if (SA_GEN_TOOLS[name] && params.generation === undefined && saStore.state) {
          params.generation = saStore.state.generation;
        }
        var live = saApi.live[name] || (saApi.live[name] = []);
        var limit = SA_TOOL_LIMITS[name] || 0;
        var i;
        if (params.assetId) {
          /* 同一资源、同一方式的重复请求合并成一次 */
          for (i = 0; i < live.length; i += 1) {
            if (live[i].params.assetId === params.assetId && live[i].params.mode === params.mode) return live[i].promise;
          }
        }
        if (limit && live.length >= limit) {
          if (limit > 1) return Promise.resolve({ ok: false, code: "busy" });
          saApi.settle(live[0], { ok: false, code: "cancelled" });   // 上限为 1：后来的顶掉先来的
        }
        var entry = { params: params, settled: false, timer: null, resolve: null, promise: null };
        live.push(entry);   // 先入表再起 Promise：执行体里同步结算时 settle 才能把条目摘掉
        entry.promise = new Promise(function (resolve) {
          entry.resolve = resolve;
          var bridge = typeof window !== "undefined" ? window.zcode : null;
          if (!bridge || typeof bridge.callTool !== "function") {
            saApi.settle(entry, { ok: false, code: "unavailable" });
            return;
          }
          saApi.stats.calls += 1;
          entry.timer = saUtil.arm(function () {
            entry.timer = null;
            saApi.stats.timeouts += 1;
            saApi.settle(entry, { ok: false, code: "timeout" });
          }, saApi.TIMEOUT_MS);
          var pending;
          try {
            pending = Promise.resolve(bridge.callTool(name, params));
          } catch (e) {
            pending = Promise.reject(e);
          }
          pending.then(function (res) {
            saApi.settle(entry, saApi.normalize(name, res, epoch));
          }, function () {
            saApi.settle(entry, { ok: false, code: "unavailable" });
          });
        });
        return entry.promise;
      },
      settle: function (entry, result) {
        if (!entry || entry.settled) return;
        entry.settled = true;
        if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
        Object.keys(saApi.live).forEach(function (name) {
          var live = saApi.live[name];
          var i = live.indexOf(entry);
          if (i >= 0) live.splice(i, 1);
        });
        entry.resolve(result);
      },
      snapshot: function () { return saApi.call("assets_snapshot", {}); },
      list: function (params) { return saApi.call("assets_list", params || {}); },
      sessions: function (cursor) { return saApi.call("assets_sessions", cursor ? { cursor: cursor, limit: 60 } : { limit: 60 }); },
      targets: function (params) { return saApi.call("assets_targets", params || {}); },
      selectScope: function (token) { return saApi.call("assets_select_scope", { scopeToken: token }); },
      detail: function (assetId) { return saApi.call("assets_detail", { assetId: assetId }); },
      references: function (assetId, cursor) { return saApi.call("assets_references", cursor ? { assetId: assetId, cursor: cursor } : { assetId: assetId }); },
      thumbnail: function (assetId) { return saApi.call("assets_thumbnail", { assetId: assetId }); },
      preview: function (assetId, mode) { return saApi.call("assets_preview", { assetId: assetId, mode: mode }); },
      refresh: function () { return saApi.call("assets_refresh", {}); },
      requestGrant: function () { return saApi.call("assets_request_grant", {}); },
      /* 文件动作（动作分册 §8）：入参只有 assetId、generation（这里补）与 viewCurrent；没有路径、没有别的键。
         viewCurrent 只在用户对「文件已变动」的 inline 确认后为真。应答 {actionRef, action, generation} 只说明
         票据已经写好，动作结果靠 assets_action_status 取 */
      fileAction: function (name, assetId, viewCurrent) {
        var input = { assetId: assetId };
        if (viewCurrent === true) input.viewCurrent = true;
        return saApi.call(name, input);
      },
      actionStatus: function (actionRef) { return saApi.call("assets_action_status", { actionRef: actionRef }); },
      /* 打开引用的来源会话（总纲 §7 工具表；宿主事实 §8）：入参只有 refId，generation 由这里补（代际回显）。
         成功 {ok, generation, sessionId}；宿主没有会话导航入口回 navigation_unsupported */
      openSession: function (refId) { return saApi.call("assets_open_session", { refId: refId }); }
    };
    /* ---------- 页面状态与订阅（界面分册 §8、§9）----------
       状态是一棵普通的对象树，改写一律经 set(补丁)：补丁里的键逐个与现值比较，变了的记进 changedKeys，
       再同步通知订阅者 fn(state, changedKeys)。嵌套对象（filters / references / picker / scope …）改写时
       由调用方给出新对象，不就地改。 */
    function saFreshState() {
      return {
        phase: "loading",
        snapshotStatus: "",
        generation: 0,
        scope: { kind: "", label: "", sessions: 0, membersComplete: true },
        capabilities: { actions: false, preview: false, manualScope: false },
        entry: { contextMenu: false },
        progress: null,
        snapshotCounts: null,
        collectionCounts: null,
        sessionOptions: [],
        sessionsComplete: true,
        sessionsLoading: false,
        filters: { type: "", query: "", session: "", source: "", time: "", status: "", archived: "include", agent: false, refs: false },
        sort: "recent",
        layout: "grid",
        width: "narrow",
        items: [],
        nextCursor: null,
        filteredCount: 0,
        listLoaded: false,
        listLoading: false,
        moreLoading: false,
        selectedId: "",
        fileActions: { pending: {}, ask: null },
        references: { items: [], nextCursor: null, loading: false, error: "" },
        groupsCollapsed: {},
        filterRowOpen: false,
        searchDraft: "",
        picker: { open: false, level: "projects", parentToken: "", parentLabel: "", items: [], nextCursor: null, loading: false, error: "", code: "", query: "" },
        helpOpen: false,
        stale: false,
        error: "",
        refreshing: false,
        updatedAt: 0,
        locale: "zh",
        theme: "dark"
      };
    }
    var saStore = {
      state: null,
      subs: [],
      init: function () {
        saStore.state = saFreshState();
        saStore.subs = [];
      },
      set: function (patch) {
        var state = saStore.state;
        var changed = {};
        var touched = 0;
        if (!state || !patch) return changed;
        Object.keys(patch).forEach(function (key) {
          if (!Object.is(state[key], patch[key])) {
            state[key] = patch[key];
            changed[key] = true;
            touched += 1;
          }
        });
        if (touched) saStore.subs.slice().forEach(function (fn) { fn(state, changed); });
        return changed;
      },
      subscribe: function (fn) {
        saStore.subs.push(fn);
        return function () {
          var i = saStore.subs.indexOf(fn);
          if (i >= 0) saStore.subs.splice(i, 1);
        };
      },
      dispose: function () {
        saStore.subs = [];
        saStore.state = null;
      }
    };
    /* ---------- 骨架（界面分册 §11）----------
       整棵结构由 build() 用 createElement 一次建好（不解析 HTML）。样式分片、条目区分片与详情分片都按这里
       的 id / 类名 / 钩子写——改这里要同时改三处，并由骨架契约测试锁住。骨架里不放任何文案：
       文案由框架区渲染按当前语言填进 .sa-*-label / .sa-kpi-label-text 这些占位节点。 */
    var saSkeleton = {
      built: false,
      root: null,
      doc: null,
      layers: [],
      build: function (doc) {
        if (saSkeleton.built && saSkeleton.root) return saSkeleton.root;
        doc = doc || document;
        var el = saUtil.el;
        var add = saUtil.add;
        function iconBtn(id, action, icon, cls) {
          var node = el("button", cls || "sa-btn sa-btn-icon", { id: id, attrs: { type: "button", "data-sa-action": action } });
          node.appendChild(saUtil.icon(icon));
          return node;
        }
        function iconWrap(cls, icon) {
          var node = el("span", cls);
          node.appendChild(saUtil.icon(icon));
          return node;
        }

        var app = el("div", "sa-app", { id: "sa-app",
          attrs: { "data-sa-layout": "grid", "data-sa-width": "narrow", "data-sa-phase": "loading", "data-sa-detail": "none" } });

        var logo = iconWrap("sa-logo", "images");
        var header = add(el("header", "sa-header"),
          add(el("div", "sa-heading"), logo,
            add(el("div", "sa-heading-text"),
              el("div", "sa-title", { id: "sa-title" }),
              el("div", "sa-sub", { id: "sa-sub" }))),
          add(el("div", "sa-actions"),
            add(el("button", "sa-btn sa-btn-ghost", { id: "sa-scope-btn", attrs: { type: "button", "data-sa-action": "scope-pick" } }),
              saUtil.icon("switch"),
              el("span", "sa-btn-label", { id: "sa-scope-btn-label" })),
            iconBtn("sa-refresh-btn", "refresh", "refresh"),
            iconBtn("sa-help-btn", "help", "help")));

        var scopebar = add(el("section", "sa-scopebar"),
          iconWrap("sa-scope-icon", "folder"),
          el("span", "sa-pill sa-pill-accent", { id: "sa-scope-kind" }),
          el("span", "sa-scope-name", { id: "sa-scope-name" }),
          el("span", "sa-pill sa-pill-muted", { id: "sa-scope-hint" }));

        var kpis = el("section", "sa-kpis", { id: "sa-kpis" });
        [["all", "images"], ["image", "image"], ["other", "file"], ["sessions", "message"]].forEach(function (kpi) {
          var label = el("span", "sa-kpi-label");
          label.appendChild(saUtil.icon(kpi[1]));
          label.appendChild(el("span", "sa-kpi-label-text"));
          var box = el("div", "sa-kpi", { attrs: { "data-sa-kpi": kpi[0] } });
          add(box, label, el("strong", "sa-kpi-num sa-num", { text: "—" }), el("small", "sa-kpi-sub"));
          kpis.appendChild(box);
        });

        var tabs = el("nav", "sa-tabs", { id: "sa-tabs" });
        [""].concat(SA_TYPES).forEach(function (type) {
          var tab = el("button", "sa-tab", { attrs: { type: "button", "data-sa-type": type, "aria-pressed": "false" } });
          add(tab, saUtil.icon(type ? SA_TYPE_ICON[type] : "images"),
            el("span", "sa-tab-label"), el("span", "sa-tab-count sa-num"));
          tabs.appendChild(tab);
        });

        var search = el("label", "sa-search");
        add(search, saUtil.icon("search"),
          el("input", "sa-search-input", { id: "sa-search",
            attrs: { type: "search", autocomplete: "off", spellcheck: "false", "aria-label": "" } }));
        var filterToggle = el("button", "sa-btn", { id: "sa-filter-toggle",
          attrs: { type: "button", "data-sa-action": "filter-toggle", "aria-expanded": "false", "aria-controls": "sa-filter-row" } });
        add(filterToggle, saUtil.icon("filter"),
          el("span", "sa-btn-label", { id: "sa-filter-toggle-label" }),
          el("span", "sa-badge sa-num", { id: "sa-filter-count", props: { hidden: true } }));
        var seg = el("div", "sa-seg", { id: "sa-layout-seg", attrs: { role: "group", "aria-label": "" } });
        [["grid", "grid"], ["list", "list"], ["timeline", "timeline"]].forEach(function (layout) {
          var node = el("button", "sa-seg-btn", { attrs: { type: "button", "data-sa-set-layout": layout[0], "aria-pressed": "false" } });
          add(node, saUtil.icon(layout[1]), el("span", "sa-seg-label"));
          seg.appendChild(node);
        });
        var filterbar = add(el("section", "sa-filterbar"), search, filterToggle, seg);

        var filterRow = el("div", "sa-filter-row", { id: "sa-filter-row", props: { hidden: true } });
        ["sa-f-session", "sa-f-source", "sa-f-time", "sa-f-status", "sa-f-archived", "sa-f-sort"].forEach(function (id) {
          filterRow.appendChild(el("select", "sa-select", { id: id, attrs: { "aria-label": "" } }));
        });
        ["sa-f-agent", "sa-f-refs"].forEach(function (id) {
          var check = el("label", "sa-check");
          add(check, el("input", "", { id: id, attrs: { type: "checkbox" } }), el("span", "sa-check-label"));
          filterRow.appendChild(check);
        });

        var viewbar = add(el("div", "sa-viewbar"),
          el("span", "sa-result", { id: "sa-result" }),
          el("button", "sa-btn sa-btn-ghost", { id: "sa-clear", attrs: { type: "button", "data-sa-action": "clear-filters" }, props: { hidden: true } }));
        var banner = add(el("div", "sa-banner", { id: "sa-banner", attrs: { role: "status" }, props: { hidden: true } }),
          iconWrap("sa-banner-icon", "alert"),
          el("span", "sa-banner-text", { id: "sa-banner-text" }),
          el("button", "sa-btn sa-btn-ghost", { id: "sa-banner-retry", attrs: { type: "button", "data-sa-action": "retry" }, props: { hidden: true } }));

        var scroll = add(el("section", "sa-scroll", { id: "sa-scroll", attrs: { tabindex: "0", "aria-label": "" } }),
          el("div", "sa-canvas", { id: "sa-canvas" }));
        var overlay = el("div", "sa-overlay", { id: "sa-overlay", props: { hidden: true } });
        var detail = el("aside", "sa-detail", { id: "sa-detail", attrs: { "aria-label": "" }, props: { hidden: true } });
        add(detail,
          add(el("div", "sa-detail-head"),
            el("div", "sa-detail-title", { id: "sa-detail-title" }),
            iconBtn("sa-detail-close", "detail-close", "x")),
          el("div", "sa-detail-body", { id: "sa-detail-body" }));
        var main = add(el("main", "sa-main", { id: "sa-main" }), scroll, overlay, detail);

        var footer = add(el("footer", "sa-footer"),
          el("span", "sa-foot", { id: "sa-foot-left" }),
          el("span", "sa-foot", { id: "sa-foot-right" }));

        var mask = el("div", "sa-mask", { id: "sa-mask", props: { hidden: true } });
        add(mask, add(el("div", "sa-mask-card"),
          iconWrap("sa-mask-icon", "images"),
          el("div", "sa-mask-title", { id: "sa-mask-title" }),
          el("div", "sa-mask-text", { id: "sa-mask-text" }),
          el("div", "sa-mask-actions", { id: "sa-mask-actions" })));

        add(app, header, scopebar, kpis, tabs, filterbar, filterRow, viewbar, banner, main, footer, mask,
          el("div", "sa-drawer-mask", { id: "sa-drawer-mask", props: { hidden: true } }));

        var help = el("div", "sa-help", { id: "sa-help", attrs: { role: "dialog", "aria-label": "" }, props: { hidden: true } });
        add(help,
          el("div", "sa-help-title", { id: "sa-help-title" }),
          el("div", "sa-help-lines", { id: "sa-help-lines" }),
          iconBtn("sa-help-close", "help-close", "x", "sa-btn sa-btn-icon sa-help-close"));

        var picker = el("div", "sa-picker", { id: "sa-picker",
          attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "sa-picker-title" }, props: { hidden: true } });
        var pickerBack = iconBtn("sa-picker-back", "picker-back", "left");
        pickerBack.hidden = true;
        var pickerSearch = el("label", "sa-search sa-picker-search");
        add(pickerSearch, saUtil.icon("search"),
          el("input", "sa-search-input", { id: "sa-picker-query",
            attrs: { type: "search", autocomplete: "off", spellcheck: "false", "aria-label": "" } }));
        var pickerMore = el("button", "sa-btn", { id: "sa-picker-more", attrs: { type: "button", "data-sa-action": "picker-more" }, props: { hidden: true } });
        var pickerGrant = el("button", "sa-btn sa-btn-primary", { id: "sa-picker-grant", attrs: { type: "button", "data-sa-action": "grant" }, props: { hidden: true } });
        add(picker,
          add(el("div", "sa-picker-dialog"),
            add(el("div", "sa-picker-head"), pickerBack,
              el("div", "sa-picker-title", { id: "sa-picker-title" }),
              el("div", "sa-picker-sub", { id: "sa-picker-sub" }),
              iconBtn("sa-picker-close", "picker-close", "x")),
            pickerSearch,
            el("div", "sa-picker-list", { id: "sa-picker-list" }),
            add(el("div", "sa-picker-foot"),
              el("div", "sa-picker-error", { id: "sa-picker-error" }), pickerGrant, pickerMore)));

        var lightbox = el("div", "sa-lightbox", { id: "sa-lightbox",
          attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "sa-lb-name" }, props: { hidden: true } });
        var zoomOut = iconBtn("sa-lb-zoom-out", "lb-zoom-out", "minus");
        var zoomIn = iconBtn("sa-lb-zoom-in", "lb-zoom-in", "plus");
        var fitBtn = el("button", "sa-btn", { id: "sa-lb-fit", attrs: { type: "button", "data-sa-action": "lb-fit" } });
        add(fitBtn, saUtil.icon("fit"), el("span", "sa-btn-label", { id: "sa-lb-fit-label" }));
        /* 文件动作工具栏（动作分册 §9）：能力位为真才显示（saLightbox.actionBar 控制显隐与启用）。
           复制文件名保持在最后——预览浮层的 Tab 循环与焦点落点都按「复制文件名是末项」写 */
        var fileBar = el("div", "sa-dialogfoot-group", { id: "sa-lb-fileactions", props: { hidden: true } });
        [["sa-lb-open", "file-open", "open"], ["sa-lb-reveal", "file-reveal", "folder"],
          ["sa-lb-export", "file-export", "save"], ["sa-lb-copypath", "file-copypath", "copy"]].forEach(function (row) {
          var node = el("button", "sa-btn", { id: row[0], attrs: { type: "button", "data-sa-action": row[1] } });
          add(node, saUtil.icon(row[2]), el("span", "sa-btn-label", { id: row[0] + "-label" }));
          fileBar.appendChild(node);
        });
        var copyBtn = el("button", "sa-btn", { id: "sa-lb-copy", attrs: { type: "button", "data-sa-action": "lb-copy" } });
        add(copyBtn, saUtil.icon("copy"), el("span", "sa-btn-label", { id: "sa-lb-copy-label" }));
        add(lightbox,
          add(el("div", "sa-dialog", { id: "sa-lb-dialog" }),
            add(el("div", "sa-dialoghead"),
              add(el("div", "sa-dialoghead-text"),
                el("div", "sa-lb-name", { id: "sa-lb-name" }),
                el("div", "sa-lb-sub", { id: "sa-lb-sub" })),
              iconBtn("sa-lb-close", "lb-close", "x")),
            el("div", "sa-lb-body", { id: "sa-lb-body", attrs: { tabindex: "0" } }),
            add(el("div", "sa-dialogfoot"),
              add(el("div", "sa-dialogfoot-group"),
                iconBtn("sa-lb-prev", "lb-prev", "left"), iconBtn("sa-lb-next", "lb-next", "right"),
                zoomOut, el("span", "sa-lb-zoom sa-num", { id: "sa-lb-zoom" }), zoomIn, fitBtn),
              fileBar,
              add(el("div", "sa-dialogfoot-group"), copyBtn))));

        var toast = el("div", "sa-toast", { id: "sa-toast", attrs: { role: "status" }, props: { hidden: true } });

        add(doc.body, app, help, picker, lightbox, toast);
        saSkeleton.built = true;
        saSkeleton.root = app;
        saSkeleton.doc = doc;
        saSkeleton.layers = [app, help, picker, lightbox, toast];
        return app;
      },
      el: function (id) { return saSkeleton.doc ? saSkeleton.doc.getElementById(id) : null; },
      /* 卸载：整棵骨架从文档里摘掉（关闭页面后不留节点，再次 build 也不会长出第二份） */
      dispose: function () {
        (saSkeleton.layers || []).forEach(function (node) { if (node && node.parentNode) node.parentNode.removeChild(node); });
        saSkeleton.layers = [];
        saSkeleton.built = false;
        saSkeleton.root = null;
        saSkeleton.doc = null;
      }
    };
    /* ---------- 筛选模型（界面分册 §12）----------
       筛选状态存在页面状态的 filters 里；这里把它变成 assets_list 的入参：缺省值不传，
       取值不合形状的一律按缺省处理（不让页面发出畸形入参）。 */
    var SA_QUERY_MAX = 200;
    var SA_SOURCE_VALUES = ["upload", "paste", "reference", "unknown"];
    var SA_AVAIL_VALUES = ["available", "unavailable", "missing", "denied", "changed", "unsupported", "unknown"];
    var SA_ARCHIVED_VALUES = ["include", "exclude", "only"];
    var SA_SORTS = ["recent", "name", "size", "type"];
    var SA_FILTER_DEFAULTS = { type: "", query: "", session: "", source: "", time: "", status: "", archived: "include", agent: false, refs: false };
    var saFilters = {
      defaults: function () { return Object.assign({}, SA_FILTER_DEFAULTS); },
      /* 生效的筛选项数：类型、搜索、两个开关都算 */
      count: function (filters) {
        var f = filters || {};
        var n = 0;
        if (f.type) n += 1;
        if (typeof f.query === "string" && f.query.trim()) n += 1;
        if (f.session) n += 1;
        if (f.source) n += 1;
        if (f.time) n += 1;
        if (f.status) n += 1;
        if (f.archived && f.archived !== "include") n += 1;
        if (f.agent) n += 1;
        if (f.refs) n += 1;
        return n;
      },
      isDefault: function (filters) { return saFilters.count(filters) === 0; },
      /* 时间筛选的起点（毫秒时间戳）：今天 = 本地零点；近 7 天 = 当前时刻减七天 */
      timeFrom: function (value, now) {
        var at = typeof now === "number" ? now : Date.now();
        if (value === "today") {
          var d = new Date(at);
          d.setHours(0, 0, 0, 0);
          return d.getTime();
        }
        if (value === "week") return at - 7 * 24 * 60 * 60 * 1000;
        return null;
      },
      toParams: function (filters, sort, now) {
        var f = filters || {};
        var filter = {};
        if (f.refs) filter.collection = "references";
        if (SA_TYPES.indexOf(f.type) >= 0) filter.type = f.type;
        var query = typeof f.query === "string" ? f.query.trim() : "";
        if (query && query.length <= SA_QUERY_MAX) filter.query = query;
        if (typeof f.session === "string" && f.session) filter.session = f.session;
        if (SA_SOURCE_VALUES.indexOf(f.source) >= 0) filter.source = f.source;
        var from = saFilters.timeFrom(f.time, now);
        if (from !== null) filter.timeFrom = Math.max(0, Math.floor(from));
        if (SA_AVAIL_VALUES.indexOf(f.status) >= 0) filter.availability = f.status;
        if (SA_ARCHIVED_VALUES.indexOf(f.archived) >= 0 && f.archived !== "include") filter.archived = f.archived;
        if (f.agent) filter.agent = "only";
        var params = { sort: SA_SORTS.indexOf(sort) >= 0 ? sort : "recent", limit: 60 };
        if (Object.keys(filter).length) params.filter = filter;
        return params;
      }
    };
    /* ---------- 页面动作与数据流（界面分册 §8、§9、§12、§17）----------
       页面不自行轮询：打开与通知到达时取快照，快照说可以显示数据再取首页；滚到末尾取下一页。
       换绑与代际变化一律整页清空重来（saApi.bump 让在途回包作废）；同代际的刷新保留滚动与仍然存在的选中项。 */
    var SA_MASK_PHASES = ["unbound", "permission-denied", "unsupported-version", "remote-unavailable"];
    var SA_FILTER_INPUTS = { "sa-f-session": "session", "sa-f-source": "source", "sa-f-time": "time", "sa-f-status": "status",
      "sa-f-archived": "archived", "sa-f-agent": "agent", "sa-f-refs": "refs" };
    var SA_SESSIONS_MAX = 300;
    /* ---------- 文件动作（动作分册 §8、§9）----------
       页面只拿不透明句柄：入参只有 assetId / generation / viewCurrent，应答与通知里没有路径。
       结果靠视图通知到达；兜底是重新获得焦点 / 重新可见、至多 6 次翻倍短查询（250ms 起）与 65 秒处一次长查询。
       所有查询定时器在动作定稿（fileDrop）、换绑（clearData）、关闭（dispose）时清零。不长轮询。 */
    var SA_ACTION_TOOLS = { open: "assets_open", reveal: "assets_reveal", export: "assets_export", copyPath: "assets_copy_path" };
    /* 结果原因 → 文案键（动作分册 §5.5 与 §9 的原因表；同义的标记共用一句，表外的按 actions.fail 兜底） */
    var SA_ACTION_REASON = {
      zero_patch: "actions.reason.zero_patch", bridge_probing: "actions.reason.bridge_probing",
      bridge_unavailable: "actions.reason.bridge", timeout: "actions.reason.bridge", ticket_ttl: "actions.reason.bridge", replayed: "actions.reason.bridge",
      multi_window: "actions.reason.multi_window",
      invalid_path: "actions.reason.deny", outside_staging: "actions.reason.deny", deny_list: "actions.reason.deny",
      unsafe_destination: "actions.reason.deny", same_file: "actions.reason.deny",
      relative_path: "actions.reason.deny", unc_path: "actions.reason.deny", device_path: "actions.reason.deny",
      local_missing: "actions.reason.local_missing", not_regular_file: "actions.reason.not_regular_file",
      size_mismatch: "actions.reason.changed_file", view_current_required: "actions.reason.changed_file",
      too_large: "actions.reason.too_large", executable_file: "actions.reason.executable_file",
      no_original_file: "actions.reason.no_original_file", artifact_missing: "actions.reason.artifact_missing",
      write_failed: "actions.reason.write_failed", open_failed: "actions.reason.open_failed",
      busy: "actions.reason.busy", scope_changed: "actions.reason.scope_changed"
    };
    var SA_POLL_FIRST = 250;
    var SA_POLL_MAX = 6;
    var SA_POLL_LONG = 65000;
    var SA_POLL_COMPENSATE = 30000;   // 状态查询超时后的补偿查询：+30 秒一次，也失败才收口
    var saActions = {
      inited: false,
      started: false,
      unsubs: [],
      observer: null,
      listSeq: 0,
      snapSeq: 0,
      sessionsSeq: 0,
      notifyTimer: null,
      refreshTimer: null,
      searchDebounce: null,
      file: { byRef: {} },

      init: function () {
        if (saActions.inited) return;
        saActions.inited = true;
        var app = saSkeleton.root;
        saActions.searchDebounce = saUtil.debounce(function (value) { saActions.setFilter("query", value); }, 250);
        saActions.unsubs.push(saUtil.on(app, "click", saActions.onClick));
        saActions.unsubs.push(saUtil.on(app, "keydown", saActions.onKey));
        saActions.unsubs.push(saUtil.on(app, "input", saActions.onInput));
        saActions.unsubs.push(saUtil.on(app, "change", saActions.onChange));
        saActions.unsubs.push(saUtil.on(app, "dblclick", saActions.onDblClick));
        /* 等待动作结果的兜底触发（动作分册 §9）：从系统对话框回来时窗口重新获得焦点 / 重新可见 */
        saActions.unsubs.push(saUtil.on(window, "focus", saActions.onWake));
        saActions.unsubs.push(saUtil.on(document, "visibilitychange", saActions.onWake));
        saActions.unsubs.push(saStore.subscribe(saActions.onStore));
        if (typeof ResizeObserver === "function") {
          saActions.observer = new ResizeObserver(function () { saActions.updateWidth(); });
          saActions.observer.observe(app);
        } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("resize", saActions.updateWidth);
          saActions.unsubs.push(function () { window.removeEventListener("resize", saActions.updateWidth); });
        }
        saActions.updateWidth();
        // 初值与缺省相同时不会有变更通知：根元素上的分档要在这里先落一次，窄屏规则（如预览区高度）才生效
        document.documentElement.setAttribute("data-sa-width", saStore.state.width);
      },
      dispose: function () {
        saActions.unsubs.splice(0).forEach(function (off) { off(); });
        if (saActions.observer && typeof saActions.observer.disconnect === "function") saActions.observer.disconnect();
        saActions.observer = null;
        if (saActions.searchDebounce) saActions.searchDebounce.cancel();
        saActions.finishRefresh();
        saActions.fileStopTimers();
        if (saActions.notifyTimer != null) { clearTimeout(saActions.notifyTimer); saActions.notifyTimer = null; }
        saActions.inited = false;
        saActions.started = false;
      },
      onStore: function (state, changed) {
        if (changed.locale) {
          document.title = saI18n.t("core.title");
          document.documentElement.setAttribute("lang", state.locale === "en" ? "en" : "zh-CN");
        }
        if (changed.width) document.documentElement.setAttribute("data-sa-width", state.width);
      },

      /* ---------- 事件（全部委托在 #sa-app 上）---------- */
      onClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-drawer-mask") { saActions.select(""); return; }   // 点抽屉遮罩关详情
        var actionNode = target.closest("[data-sa-action]");
        if (actionNode) {
          var itemNode = target.closest("[data-sa-id]");
          if (saActions.runAction(actionNode.getAttribute("data-sa-action"), actionNode, itemNode ? itemNode.getAttribute("data-sa-id") : "")) {
            if (ev.preventDefault) ev.preventDefault();
            return;
          }
        }
        var tab = target.closest("[data-sa-type]");
        if (tab && tab.classList.contains("sa-tab")) { saActions.setFilter("type", tab.getAttribute("data-sa-type")); return; }
        var segBtn = target.closest("[data-sa-set-layout]");
        if (segBtn) { saActions.setLayout(segBtn.getAttribute("data-sa-set-layout")); return; }
        var head = target.closest("[data-sa-group]");
        if (head) { saItems.toggleGroup(head.getAttribute("data-sa-group")); return; }
        var row = target.closest("[data-sa-id]");
        if (row) saActions.select(row.getAttribute("data-sa-id"));
      },
      /* 动作名 → 行为；返回 true 表示已处理（不再往下做条目选择） */
      runAction: function (action, node, id) {
        var s = saStore.state;
        var asset = saItems.find(id || s.selectedId);
        switch (action) {
          case "scope-pick": saShell.openPicker(); return true;
          case "refresh": saActions.refresh(); return true;
          case "help": saShell.toggleHelp(!saStore.state.helpOpen); return true;
          case "filter-toggle": {
            var open = !s.filterRowOpen;
            saStore.set({ filterRowOpen: open });
            if (open) saActions.loadSessions();
            return true;
          }
          case "clear-filters": saActions.clearFilters(); return true;
          case "retry": saActions.retry(); return true;
          case "grant": saActions.requestGrant(); return true;
          case "detail-close": saActions.select(""); return true;
          case "preview":
            if (asset) saActions.openPreview(asset.assetId, node);
            return true;
          case "copy-name":
            if (asset) saShell.copyName(asset.name);
            return true;
          case "scope-session":
            saActions.pickSessionScope(node.getAttribute("data-sa-session") || (asset && asset.sessionId) || "");
            return true;
          case "scope-project": saActions.pickParentScope(); return true;
          case "refs-more": saDetail.loadMoreRefs(); return true;
          case "refs-open-session": saDetail.openRefSession(node.getAttribute("data-sa-ref") || ""); return true;
          case "file-open": saActions.runFile("open", asset); return true;
          case "file-reveal": saActions.runFile("reveal", asset); return true;
          case "file-export": saActions.runFile("export", asset); return true;
          case "file-copypath": saActions.runFile("copyPath", asset); return true;
          case "file-confirm": saActions.confirmChanged(); return true;
          case "file-cancel": saActions.dismissChanged(); return true;
          default: return false;
        }
      },
      onDblClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        var row = target.closest("[data-sa-id]");
        if (row) saActions.openPreview(row.getAttribute("data-sa-id"), row);
      },
      onInput: function (ev) {
        if (!ev.target || ev.target.id !== "sa-search") return;
        var value = typeof ev.target.value === "string" ? ev.target.value : "";
        saStore.set({ searchDraft: value });
        var query = value.trim();
        if (query.length > 200) {
          saActions.searchDebounce.cancel();   // 输入框里已经是超长词：此前在途的防抖一并撤掉，不发请求
          saShell.toast(saI18n.t("core.toast.queryTooLong"));
          return;
        }
        saActions.searchDebounce.call(query);
      },
      onChange: function (ev) {
        var key = SA_FILTER_INPUTS[ev.target && ev.target.id];
        if (key) {
          saActions.setFilter(key, ev.target.type === "checkbox" ? ev.target.checked === true : ev.target.value);
          return;
        }
        if (ev.target && ev.target.id === "sa-f-sort") saActions.setSort(ev.target.value);
      },
      onKey: function (ev) {
        if (ev.defaultPrevented) return;
        if (saItems.handleKey(ev)) return;
        var s = saStore.state;
        if (ev.key === "Tab" && s.selectedId && s.width !== "wide") return saActions.trapDetail(ev);   // 抽屉形态的详情是模态的
        if (ev.key !== "Escape") return;
        if (s.helpOpen) saShell.toggleHelp(false);
        else if (s.selectedId && s.width !== "wide") saActions.select("");   // 抽屉形态的详情：Esc 关闭
        else return;
        if (ev.preventDefault) ev.preventDefault();
      },

      /* 焦点陷阱：抽屉打开期间 Tab / Shift+Tab 只在抽屉内可操作的元素之间循环，到不了遮罩后面的列表与框架区 */
      trapDetail: function (ev) {
        var root = saSkeleton.el("sa-detail");
        if (!root) return false;
        var nodes = root.querySelectorAll("button, [tabindex]");
        var list = [];
        for (var i = 0; i < nodes.length; i += 1) if (!nodes[i].disabled && !nodes[i].hidden) list.push(nodes[i]);
        if (!list.length) return false;
        var at = list.indexOf(document.activeElement);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        list[next].focus();
        if (ev.preventDefault) ev.preventDefault();
        return true;
      },

      /* ---------- 数据流 ---------- */
      start: function () {
        if (saActions.started) return Promise.resolve();
        saActions.started = true;
        return saActions.reload();
      },
      isScanning: function () {
        var s = saStore.state;
        if (s.progress) return s.progress.state !== "complete";
        return s.snapshotStatus === "loading";
      },
      isMasked: function () { return SA_MASK_PHASES.indexOf(saStore.state.phase) >= 0; },
      /* 由快照状态与已加载的数据推导页面状态（界面分册 §8 的表） */
      derivePhase: function () {
        var s = saStore.state;
        var status = s.snapshotStatus;
        var phase;
        if (status === "unbound" || status === "permission-denied" || status === "unsupported-version" || status === "remote-unavailable") {
          phase = status;
        } else if (saActions.isScanning()) {
          phase = s.items.length ? "partial" : "loading";
        } else if (!s.items.length && !s.listLoaded) {
          phase = "loading";
        } else if (!s.items.length) {
          phase = saFilters.isDefault(s.filters) ? "empty" : "filtered-empty";
        } else {
          phase = s.scope.membersComplete ? "ready" : "partial";
        }
        saStore.set({ phase: phase });
      },
      applySnapshot: function (data) {
        var scope = data.scope && typeof data.scope === "object" ? data.scope : {};
        var caps = data.capabilities && typeof data.capabilities === "object" ? data.capabilities : {};
        var entry = data.entry && typeof data.entry === "object" ? data.entry : {};
        saStore.set({
          snapshotStatus: typeof data.status === "string" ? data.status : "error",
          generation: typeof data.generation === "number" ? data.generation : 0,
          scope: {
            kind: scope.kind === "project" || scope.kind === "session" ? scope.kind : "",
            label: typeof scope.label === "string" ? scope.label : "",
            sessions: typeof scope.sessions === "number" ? scope.sessions : 0,
            membersComplete: scope.membersComplete !== false
          },
          capabilities: { actions: caps.actions === true, preview: caps.preview === true, manualScope: caps.manualScope === true,
            actionsReason: typeof caps.actionsReason === "string" ? caps.actionsReason : "" },
          entry: { contextMenu: entry.contextMenu === true },
          progress: data.progress && typeof data.progress === "object" ? data.progress : null,
          snapshotCounts: data.counts && typeof data.counts === "object" ? data.counts : null,
          updatedAt: Date.now()
        });
        saActions.derivePhase();
      },
      /* 换绑、重置、发现未绑定时的统一清空：旧数据、选择、详情、缩略图与在途请求一律不留 */
      clearData: function (extra) {
        saApi.bump();
        saActions.listSeq += 1;
        saThumbs.reset();
        saLightbox.close();
        saActions.fileStopTimers();   // 换绑 / 重置：待定动作的查询定时器一并清零（动作分册 §9）
        saStore.set(Object.assign({
          items: [], nextCursor: null, filteredCount: 0, listLoaded: false, listLoading: false, moreLoading: false,
          selectedId: "", stale: false, fileActions: { pending: {}, ask: null },
          references: { items: [], nextCursor: null, loading: false, error: "" }, groupsCollapsed: {}
        }, extra || {}));
      },
      /* 取快照。回 null 表示没有可用的结果（失败、被顶掉或已作废） */
      refreshSnapshot: function () {
        var seq = ++saActions.snapSeq;
        return saApi.snapshot().then(function (r) {
          if (seq !== saActions.snapSeq) return null;
          if (!r.ok) {
            var s = saStore.state;
            if (r.code === "cancelled") return null;
            if (s.generation > 0 && (s.items.length || s.snapshotStatus)) { saStore.set({ stale: true }); return null; }
            saStore.set({ phase: "error", error: r.code === "timeout" ? "timeout" : r.code === "denied" ? "denied" : "unavailable", listLoaded: true });
            return null;
          }
          if (SA_MASK_PHASES.indexOf(r.data.status) >= 0) saActions.clearData();   // 未绑定 / 权限失效：旧数据一律不留（§8）
          saActions.applySnapshot(r.data);
          return r.data;
        });
      },
      /* 整页重置后重取：打开、选定新范围、加载失败后的重试。
         筛选与搜索词一并回到缺省（与被右键打开同一条路径）：旧范围的会话筛选对
         新范围没有意义，留着只会得到一个解释不了的空结果。布局与排序保留。 */
      reload: function (extra) {
        saActions.finishRefresh();
        saItems.resetScroll();
        var input = saSkeleton.el("sa-search");
        if (input) input.value = "";
        saActions.clearData(Object.assign({ filters: saFilters.defaults(), searchDraft: "",
          snapshotCounts: null, collectionCounts: null, sessionOptions: [], sessionsComplete: true,
          sessionsLoading: false, phase: "loading" }, extra || {}));
        saActions.sessionsSeq += 1;
        return saActions.refreshSnapshot().then(function (data) {
          if (!data || saActions.isMasked()) return;   // 未绑定 / 无权限 / 不支持：只显示遮罩，不取列表
          // 会话下拉的选项等筛选行第一次展开才取；筛选行本来就开着（换了范围）时补一次
          var more = saStore.state.filterRowOpen ? saActions.loadSessions() : null;
          return Promise.all([saActions.loadFirst(), more]);
        });
      },
      onNotify: function (uri) {
        if (uri && uri !== saApi.STATE_URI) return;
        if (saActions.notifyTimer != null) return;
        saActions.notifyTimer = saUtil.arm(saActions.sync, 500);   // 至多 500 ms 合并一次
      },
      sync: function () {
        saActions.notifyTimer = null;
        saActions.finishRefresh();
        saActions.pollFileActions();   // 通知到达：待定动作先查一次状态（动作分册 §9 的主通道）
        var wasGeneration = saStore.state.generation;
        var wasScanning = saActions.isScanning();
        return saActions.refreshSnapshot().then(function (data) {
          if (!data) return;
          if (saStore.state.generation !== wasGeneration) return saActions.reload({});   // 代际变了：整页清空重来
          if (wasScanning && !saActions.isScanning()) return saActions.loadFirst({ keepSelection: true });   // 扫描完成：静默重取首页
        });
      },
      /* 取首页（后来的调用顶掉先来的）；keepSelection 为真时保留滚动与仍然存在的选中项 */
      loadFirst: function (opts) {
        var keep = !!(opts && opts.keepSelection);
        var seq = ++saActions.listSeq;
        saStore.set({ listLoading: true });
        return saApi.list(saFilters.toParams(saStore.state.filters, saStore.state.sort)).then(function (r) {
          if (seq !== saActions.listSeq) return;
          if (!r.ok) { saActions.listFailed(r, false); return; }
          var d = r.data;
          var items = Array.isArray(d.items) ? d.items : [];
          var patch = {
            items: items,
            nextCursor: typeof d.nextCursor === "string" && d.nextCursor ? d.nextCursor : null,
            listLoaded: true, listLoading: false, moreLoading: false, stale: false,
            filteredCount: typeof d.filteredCount === "number" ? d.filteredCount : items.length,
            collectionCounts: d.counts && typeof d.counts === "object" ? d.counts : null,
            updatedAt: Date.now()
          };
          if (saStore.state.selectedId && !saItems.findIn(items, saStore.state.selectedId)) patch.selectedId = "";
          saStore.set(patch);
          if (d.complete === true && saActions.isScanning()) saActions.refreshSnapshot();
          saActions.derivePhase();
        });
      },
      loadMore: function () {
        var s = saStore.state;
        if (!s.nextCursor || s.moreLoading || s.listLoading) return Promise.resolve();
        saStore.set({ moreLoading: true });
        var params = saFilters.toParams(s.filters, s.sort);
        params.cursor = s.nextCursor;
        return saApi.list(params).then(function (r) {
          if (saStore.state.moreLoading === false && r.code === "cancelled") return;
          if (!r.ok) { saActions.listFailed(r, true); return; }
          var d = r.data;
          saStore.set({
            items: saStore.state.items.concat(Array.isArray(d.items) ? d.items : []),
            nextCursor: typeof d.nextCursor === "string" && d.nextCursor ? d.nextCursor : null,
            moreLoading: false, stale: false,
            filteredCount: typeof d.filteredCount === "number" ? d.filteredCount : saStore.state.filteredCount,
            updatedAt: Date.now()
          });
        });
      },
      listFailed: function (r, append) {
        var s = saStore.state;
        if (r.code === "cancelled") return;
        saStore.set({ listLoading: false, moreLoading: false });
        if (r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "scope_unbound" || r.code === "denied") {
          saActions.sync();
          return;
        }
        if (r.code === "unavailable" && r.reason === "cursor_mismatch") {   // 游标与数据不再对得上：回到首页重取
          saActions.loadFirst({ keepSelection: true });
          return;
        }
        if (!append && s.items.length === 0 && !s.listLoaded) {
          saStore.set({ phase: "error", error: r.code === "timeout" ? "timeout" : "unavailable", listLoaded: true });
          return;
        }
        saStore.set({ stale: true, listLoaded: true });   // 仍有同一代际的旧数据：保留并给出横幅
      },
      retry: function () {
        var s = saStore.state;
        if (s.phase === "error" && s.items.length === 0) return saActions.reload({});
        saStore.set({ stale: false });
        return saActions.refreshSnapshot().then(function (data) {
          if (data && !saActions.isMasked()) return saActions.loadFirst({ keepSelection: true });
        });
      },
      /* 头部刷新：转圈到通知到达或超时 */
      refresh: function () {
        var s = saStore.state;
        if (s.refreshing || !s.generation) return Promise.resolve();
        saStore.set({ refreshing: true });
        saActions.refreshTimer = saUtil.arm(saActions.finishRefresh, 8000);
        return saApi.refresh().then(function (r) {
          if (!r.ok) {
            saActions.finishRefresh();
            if (r.code === "timeout") saStore.set({ stale: true });
            else if (r.code !== "cancelled") saActions.sync();
          }
        });
      },
      finishRefresh: function () {
        if (saActions.refreshTimer != null) { clearTimeout(saActions.refreshTimer); saActions.refreshTimer = null; }
        if (saStore.state && saStore.state.refreshing) saStore.set({ refreshing: false });
      },
      /* 申请授权只由用户的显式点击触发 */
      requestGrant: function () {
        var fromPicker = saStore.state.picker.open;
        return saApi.requestGrant().then(function (r) {
          if (!r.ok || r.data.granted !== true) {
            if (!r.ok && r.code === "cancelled") return;
            if (!r.ok && r.code === "unavailable") {   // 宿主弹不出授权框：告诉用户另一条路
              saShell.toast(saI18n.t("core.toast.grantUnavailable"));
              return;
            }
            saShell.toast(saI18n.t(r.code === "denied" ? "core.toast.denied" : "core.toast.grantDenied"));
            return;
          }
          saShell.closePicker();
          return saActions.reload({}).then(function () {
            // 授权是在未绑定遮罩的选择器里申请的：授权后范围还在等人选，把选择器重新打开；已绑定的实例重取后直接恢复
            if (fromPicker && saStore.state.phase === "unbound") saShell.openPicker();
          });
        });
      },
      /* 会话下拉的选项：只在项目范围、筛选行第一次展开时取，至多 300 个成员 */
      loadSessions: function () {
        var s = saStore.state;
        if (s.scope.kind !== "project" || s.sessionsLoading || s.sessionOptions.length || !s.sessionsComplete) return Promise.resolve();
        saStore.set({ sessionsLoading: true });
        var seq = ++saActions.sessionsSeq;
        var seen = {};
        var options = [];
        function page(cursor, retried) {
          return saApi.sessions(cursor).then(function (r) {
            if (seq !== saActions.sessionsSeq) return;
            if (!r.ok) {
              if (r.reason === "cursor_mismatch" && !retried) return page(null, true);   // 成员清单变了：从头取一次
              saStore.set({ sessionsLoading: false });
              return;
            }
            (Array.isArray(r.data.items) ? r.data.items : []).forEach(function (item) {
              if (item && typeof item.sessionId === "string" && item.sessionId && !seen[item.sessionId]) {
                seen[item.sessionId] = true;
                options.push({ sessionId: item.sessionId, title: typeof item.title === "string" ? item.title : "", archived: item.archived === true });
              }
            });
            var next = typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null;
            if (next && options.length < SA_SESSIONS_MAX) return page(next, retried);
            var capped = options.length > SA_SESSIONS_MAX;   // 整页并入后可能越过 300：截到 300 并按未取全处理
            if (capped) options.length = SA_SESSIONS_MAX;
            saStore.set({ sessionOptions: options, sessionsComplete: !next && !capped, sessionsLoading: false });
          });
        }
        return page(null, false);
      },

      /* ---------- 动作 ---------- */
      select: function (id) {
        if (saStore.state.selectedId === id) return;
        if (id) saDetail.noteTrigger();   // 关闭详情后焦点回到选中的条目（开着详情换一条时跟着换）
        saStore.set({ selectedId: id && saItems.find(id) ? id : "" });
      },
      openPreview: function (id, trigger) {
        var asset = saItems.find(id);
        if (!asset) return;
        if (!saStore.state.capabilities.preview || !saUtil.previewMode(asset)) {
          saShell.toast(saI18n.t("items.thumb.unavailable"));
          return;
        }
        saActions.select(id);
        saLightbox.open(asset, trigger || null);
      },
      /* 任一筛选或排序变化：清游标、取首页、回到滚动顶部；选中项不在新结果里就取消选中
         （取消与否由首页回包按结果判定，不提前清：仍在结果里的选中项保留） */
      reloadList: function () {
        saItems.resetScroll();
        return saActions.loadFirst();
      },
      setFilter: function (key, value) {
        if (!(key in SA_FILTER_DEFAULTS)) return;
        if (saStore.state.filters[key] === value) return;   // 点了已经生效的选项：不重取
        var filters = Object.assign({}, saStore.state.filters);
        filters[key] = value;
        if (saStore.set({ filters: filters }).filters) saActions.reloadList();
      },
      setSort: function (sort) {
        if (SA_SORTS.indexOf(sort) < 0 || saStore.state.sort === sort) return;
        saStore.set({ sort: sort });
        saActions.reloadList();
      },
      setLayout: function (layout) {
        if (["grid", "list", "timeline"].indexOf(layout) < 0) return;
        saStore.set({ layout: layout });   // 布局切换不重取
      },
      clearFilters: function () {
        var input = saSkeleton.el("sa-search");
        if (saFilters.isDefault(saStore.state.filters) && !saStore.state.searchDraft) return;
        saActions.searchDebounce.cancel();
        saStore.set({ filters: saFilters.defaults(), searchDraft: "" });
        if (input) input.value = "";
        saActions.reloadList();
      },
      updateWidth: function () {
        var app = saSkeleton.root;
        var width = app ? app.clientWidth : 0;
        if (!width && typeof window !== "undefined") width = window.innerWidth || 0;
        var name = width >= 1000 ? "wide" : width >= 600 ? "mid" : "narrow";
        if (saStore.state.width !== name) saStore.set({ width: name });
      },
      /* 选定范围：与被右键打开走同一条路径——页面重置到新代际与新范围 */
      pickScope: function (token) {
        if (typeof token !== "string" || !token) return Promise.resolve();
        return saApi.selectScope(token).then(function (r) {
          if (!r.ok) { saActions.scopeFailed(r); return; }
          saShell.closePicker();
          return saActions.reload({});
        });
      },
      scopeFailed: function (r) {
        var key = r.code === "expired" ? "core.toast.expired"
          : r.code === "remote_unsupported" ? "core.toast.remote"
          : r.code === "denied" ? "core.toast.denied" : "core.toast.scopeFail";
        saShell.toast(saI18n.t(key));
        if (r.code === "denied") saShell.pickerDenied();
      },
      pickSessionScope: function (sessionId) {
        if (typeof sessionId !== "string" || !sessionId) return Promise.resolve();
        return saApi.targets({ session: sessionId }).then(function (r) {
          if (!r.ok) {
            if (r.code === "scope_mismatch") saShell.toast(saI18n.t("core.toast.scopeFail"));
            else saActions.scopeFailed(r);
            return;
          }
          saActions.pickFirstTarget(r.data, "core.toast.scopeFail");
        });
      },
      pickParentScope: function () {
        return saApi.targets({ parent: true }).then(function (r) {
          if (!r.ok) {
            if (r.code === "scope_mismatch") saShell.toast(saI18n.t("core.toast.noProject"));
            else saActions.scopeFailed(r);
            return;
          }
          saActions.pickFirstTarget(r.data, "core.toast.noProject");
        });
      },
      pickFirstTarget: function (data, failKey) {
        var first = data && Array.isArray(data.items) ? data.items[0] : null;
        if (first && typeof first.token === "string" && first.token) saActions.pickScope(first.token);
        else saShell.toast(saI18n.t(failKey));
      },

      /* ---------- 文件动作（动作分册 §8、§9）---------- */
      /* 启用矩阵：能力位为假 → 全部禁用（按 actionsReason 给原因）；已知不可用（missing / denied / unsupported）
         → 禁用并写原因；附件类（integrity 不是 mutable）→ 定位与复制路径禁用；同一资源有在途动作 → 禁用并显示在途文案 */
      fileGate: function (asset, which) {
        var s = saStore.state;
        var pend = s.fileActions.pending[asset.assetId];
        if (pend) return { disabled: true, title: saI18n.t(pend.action === "export" ? "actions.pendingExport" : "actions.pending") };
        if (asset.availability === "missing") return { disabled: true, title: saI18n.t("actions.reason.local_missing") };
        if (asset.availability === "denied") return { disabled: true, title: saI18n.t("actions.reason.deny") };
        if (asset.availability === "unsupported") return { disabled: true, title: saI18n.t("actions.reason.unsupported") };
        if ((which === "reveal" || which === "copyPath") && asset.integrity !== "mutable") {
          return { disabled: true, title: saI18n.t("actions.reason.no_file") };
        }
        return { disabled: false, title: "" };
      },
      /* 入口只有详情栏动作行与预览浮层工具栏（卡片与列表行不加入口）；同一资源一次只放一个动作 */
      runFile: function (action, asset) {
        if (!asset || !SA_ACTION_TOOLS[action]) return;
        var s = saStore.state;
        if (!s.capabilities.actions || s.fileActions.pending[asset.assetId]) return;
        /* 防御纵深：程序化派发（浮层、测试、以后的新入口）也绕不过启用矩阵——
           缺失 / 无权限 / 不支持 / 附件类的定位与复制路径在这里再拦一道 */
        if (saActions.fileGate(asset, action).disabled) return;
        var ask = s.fileActions.ask;
        if (ask && ask.assetId === asset.assetId) {   // 旧的问题还没答又起了别的动作：问题按被搁置处理
          saStore.set({ fileActions: Object.assign({}, s.fileActions, { ask: null }) });
        }
        saApi.fileAction(SA_ACTION_TOOLS[action], asset.assetId, false).then(function (r) {
          saActions.fileReply(action, asset.assetId, false, r);
        });
      },
      /* 票据写好（{actionRef, action}）→ 挂在途与查询调度；同步失败 → changed 问一次，其余按原因提示 */
      fileReply: function (action, assetId, viewCurrent, r) {
        if (r.ok) {
          var ref = r.data && typeof r.data.actionRef === "string" ? r.data.actionRef : "";
          if (!ref) { saShell.toast(saI18n.t("actions.fail")); return; }
          saActions.fileTrack(ref, action, assetId);
          return;
        }
        if (r.code === "cancelled") return;
        if (r.code === "changed") {
          if (!viewCurrent) {
            /* 资源已被后台刷新挤出列表时不再提问：问题渲染在详情栏的动作区里，列表里没有它就永远看不见，
               只会留下一个没人能答的悬挂状态——改按「文件已改变」提示收口（不造不可见的状态） */
            if (!saItems.find(assetId)) { saShell.toast(saI18n.t("actions.reason.changed_file")); return; }
            /* 问题渲染在详情栏的动作区里：浮层开着先收起（它是模态的，盖着详情栏；关闭时会把焦点送回触发元素，
               所以要赶在下面的落点之前），这份资源没选进详情栏时选进去（浮层里前后切换过就会这样）；
               最后一次更新把焦点交给详情分片的 settleFocus，落到「打开现在的文件」 */
            if (saLightbox.isOpen()) saLightbox.close();
            if (saStore.state.selectedId !== assetId) saActions.select(assetId);
            saDetail.askFocus = true;
            saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { ask: { assetId: assetId, action: action } }) });
            return;
          }
          saActions.fileFail(r);
          return;
        }
        if (r.code === "stale_generation" || r.code === "scope_unbound" || r.code === "scope_mismatch") { saActions.sync(); return; }
        saActions.fileFail(r);
      },
      failText: function (reason, code) {
        var key = reason && SA_ACTION_REASON[reason] ? SA_ACTION_REASON[reason]
          : code === "denied" ? "actions.reason.deny"
          : code && SA_ACTION_REASON[code] ? SA_ACTION_REASON[code]
          : "actions.fail";
        return saI18n.t(key);
      },
      fileFail: function (r) { saShell.toast(saActions.failText(r.reason, r.code)); },
      /* 在途登记：状态以 assets_action_status 为准；期间按钮由启用矩阵禁用（fileGate）。
         同一 actionRef 已有 entry（理论上不该发生，防御扩展进程重发票据）：先撤旧 entry 的全部调度再登记新的，
         短查询与长查询的预算不双耗 */
      fileTrack: function (actionRef, action, assetId) {
        var old = saActions.file.byRef[actionRef];
        if (old) saActions.fileClearTimers(old);
        var entry = { action: action, assetId: assetId, polls: 0, timer: null, longTimer: null, compTimer: null };
        saActions.file.byRef[actionRef] = entry;
        var pend = Object.assign({}, saStore.state.fileActions.pending);
        pend[assetId] = { actionRef: actionRef, action: action };
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { pending: pend }) });
        entry.timer = saUtil.arm(function () { entry.timer = null; saActions.fileStep(actionRef); }, SA_POLL_FIRST);
        entry.longTimer = saUtil.arm(function () { entry.longTimer = null; saActions.filePoll(actionRef); }, SA_POLL_LONG);
      },
      fileClearTimers: function (entry) {
        if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
        if (entry.longTimer != null) { clearTimeout(entry.longTimer); entry.longTimer = null; }
        if (entry.compTimer != null) { clearTimeout(entry.compTimer); entry.compTimer = null; }
      },
      /* 短查询步进：间隔 250ms 起翻倍，至多 6 次（250 / 500 / 1000 / 2000 / 4000 / 8000）；65 秒的长查询单独一拍 */
      fileStep: function (actionRef) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        entry.polls += 1;
        saActions.filePoll(actionRef);
        if (!saActions.file.byRef[actionRef]) return;   // 这一拍里定稿了：不再排下一拍
        if (entry.polls < SA_POLL_MAX) {
          entry.timer = saUtil.arm(function () { entry.timer = null; saActions.fileStep(actionRef); }, SA_POLL_FIRST * Math.pow(2, entry.polls));
        }
      },
      /* 状态查询：短链、长查询、兜底通道与补偿查询共用。opts.comp = 这次是补偿查询。
         超时 / 一时调不动（30-api 归一出的这两种没有 error，工具没给裁决）≠ 主桥死：
         不结算、保持 pending、停掉短链（别再喂注定挂死的查询），安排一次 +30 秒的补偿；
         迟到的原始查询失败不叠加、等补偿定夺；补偿自己再失败才按 failed/timeout 收口（提示照旧按原因表）。
         工具给了 error 是动作本身的失败裁决（30-api 原样透传），立即收口，不让用户多等 30 秒 */
      filePoll: function (actionRef, opts) {
        if (!saActions.file.byRef[actionRef]) return;
        return saApi.actionStatus(actionRef).then(function (r) {
          var entry = saActions.file.byRef[actionRef];
          if (!entry) return;   // 定稿 / 换绑 / 关闭后迟到的应答：丢弃
          if (!r.ok) {
            if (r.code === "cancelled") return;
            if (!r.error && (r.code === "timeout" || r.code === "unavailable")) {
              if (opts && opts.comp) { saActions.fileSettle(actionRef, "failed", r.reason || "", r.code); return; }
              if (entry.compTimer != null) return;   // 已有补偿在途：迟到的原始查询失败不再叠加
              if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
              entry.compTimer = saUtil.arm(function () { entry.compTimer = null; saActions.filePoll(actionRef, { comp: true }); }, SA_POLL_COMPENSATE);
              return;
            }
            /* 句柄不在了（扩展进程换代或条目已清理，动作分册 §8）：结果拿不到，按失败收口，不悬着也不谎报成功 */
            saActions.fileSettle(actionRef, "failed", r.reason || "", r.code);
            return;
          }
          var d = r.data;
          var status = d && typeof d.status === "string" ? d.status : "";
          if (status === "succeeded" || status === "cancelled" || status === "failed") {
            /* scope_changed 的标记在应答顶层（{status:'cancelled', reason:'scope_changed'}）；老形状的 error.reason 兼容 */
            var reason = d && typeof d.reason === "string" && d.reason ? d.reason
              : d && d.error && typeof d.error.reason === "string" ? d.error.reason : "";
            saActions.fileSettle(actionRef, status, reason,
              d && d.error && typeof d.error.code === "string" ? d.error.code : "");
          }
        });
      },
      /* 终态：提示只用常量文案（没有路径与文件名）；成功在定稿之后才说，pending 从不提示。
         cancelled 且带 scope_changed 标记（范围切换把动作作废）给专属句，其余取消仍是一句「已取消」 */
      fileSettle: function (actionRef, status, reason, code) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        saActions.fileDrop(actionRef);
        if (status === "succeeded") saShell.toast(saI18n.t(SA_ACTION_TOOLS[entry.action] ? "actions.ok." + entry.action : "actions.fail"));
        else if (status === "cancelled") saShell.toast(saI18n.t(reason === "scope_changed" ? "actions.reason.scope_changed" : "actions.cancelled"));
        else saShell.toast(saActions.failText(reason, code));
      },
      fileDrop: function (actionRef) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        delete saActions.file.byRef[actionRef];
        saActions.fileClearTimers(entry);
        var pend = Object.assign({}, saStore.state.fileActions.pending);
        if (pend[entry.assetId] && pend[entry.assetId].actionRef === actionRef) delete pend[entry.assetId];
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { pending: pend }) });
      },
      /* 兜底触发共用：通知（sync）、重新获得焦点 / 重新可见；都不动短查询的预算 */
      pollFileActions: function () {
        Object.keys(saActions.file.byRef).forEach(function (actionRef) { saActions.filePoll(actionRef); });
      },
      onWake: function () {
        if (document.visibilityState === "hidden") return;
        saActions.pollFileActions();
      },
      /* 换绑 / 关闭：查询定时器清零、在途清空（回包到达后按 epoch 丢弃）。store 的清空走 clearData 的补丁 */
      fileStopTimers: function () {
        var entries = saActions.file.byRef;
        saActions.file.byRef = {};
        Object.keys(entries).forEach(function (actionRef) { saActions.fileClearTimers(entries[actionRef]); });
      },
      /* 已变动的文件：在详情栏里内联问一次（不用 confirm）。确认后带 viewCurrent: true 重发同一动作；取消什么都不做 */
      confirmChanged: function () {
        var ask = saStore.state.fileActions.ask;
        if (!ask || !SA_ACTION_TOOLS[ask.action]) return;
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { ask: null }) });
        saApi.fileAction(SA_ACTION_TOOLS[ask.action], ask.assetId, true).then(function (r) {
          saActions.fileReply(ask.action, ask.assetId, true, r);
        });
      },
      dismissChanged: function () {
        var s = saStore.state;
        if (!s.fileActions.ask) return;
        saStore.set({ fileActions: Object.assign({}, s.fileActions, { ask: null }) });
      }
    };
    /* ---------- 框架区渲染、状态层、帮助弹层、范围选择器、提示（界面分册 §8、§10、§11、§17）----------
       骨架由 saSkeleton.build 建好；这里只往占位节点里填文案与状态。每次状态变化整段重画，
       写入都是幂等的（文本没变不写、下拉选项按签名比对后才重建）。 */
    var saShell = {
      inited: false,
      unsubs: [],
      toastTimer: null,
      pickerSeq: 0,
      lastScopeIcon: null,
      overlaySig: "",
      maskSig: "",
      helpSig: "",
      pickerSig: "",

      init: function () {
        if (saShell.inited) return;
        saShell.inited = true;
        saShell.unsubs.push(saStore.subscribe(saShell.render));
        var help = saSkeleton.el("sa-help");
        var picker = saSkeleton.el("sa-picker");
        saShell.unsubs.push(saUtil.on(help, "click", saShell.onHelpClick));
        saShell.unsubs.push(saUtil.on(help, "keydown", saShell.onHelpKey));
        saShell.unsubs.push(saUtil.on(picker, "click", saShell.onPickerClick));
        saShell.unsubs.push(saUtil.on(picker, "keydown", saShell.onPickerKey));
        saShell.unsubs.push(saUtil.on(saSkeleton.el("sa-picker-query"), "input", saShell.onPickerInput));
        saShell.unsubs.push(saUtil.on(document, "click", saShell.onDocClick));
        saShell.render(saStore.state, {});
      },
      dispose: function () {
        saShell.unsubs.splice(0).forEach(function (off) { off(); });
        if (saShell.toastTimer != null) { clearTimeout(saShell.toastTimer); saShell.toastTimer = null; }
        saShell.inited = false;
        saShell.lastScopeIcon = null;
        saShell.overlaySig = saShell.maskSig = saShell.helpSig = saShell.pickerSig = "";
      },

      /* ---------- 小工具 ---------- */
      text: function (id, value) {
        var node = saSkeleton.el(id);
        if (!node) return;
        var text = value == null ? "" : String(value);
        if (node.textContent !== text) node.textContent = text;
      },
      /* 分段文本：每段各占一个不折行的 span，段间以「 · 」相连——窄窗格下只在段与段之间换行，不会把一个词拆出孤字；
         全文没变就不碰 DOM */
      segments: function (node, parts) {
        if (!node) return;
        var text = parts.join("");
        if (node.getAttribute("data-sa-text") === text) return;
        node.textContent = "";
        parts.forEach(function (part, index) {
          if (index > 0) node.appendChild(document.createTextNode(" \u00b7 "));
          node.appendChild(saUtil.el("span", "sa-nowrap", { text: part }));
        });
        node.setAttribute("data-sa-text", text);
      },
      attr: function (node, name, value) {
        if (!node) return;
        if (value == null || value === "") {
          if (node.hasAttribute(name)) node.removeAttribute(name);
        } else if (node.getAttribute(name) !== String(value)) {
          node.setAttribute(name, String(value));
        }
      },
      hidden: function (node, value) { if (node && node.hidden !== !!value) node.hidden = !!value; },
      labeled: function (id, label, title) {
        var node = saSkeleton.el(id);
        if (!node) return;
        if (title) saShell.attr(node, "title", title);
        saShell.attr(node, "aria-label", label);
      },
      /* 下拉选项：签名没变就不碰 DOM（展开中的下拉不会被重画打断） */
      fillSelect: function (select, entries, value) {
        var sig = entries.map(function (entry) { return entry[0] + "\u0001" + entry[1] + (entry[2] ? "\u0004" : ""); }).join("\u0002") + "\u0003" + value;
        if (select.getAttribute("data-sa-sig") === sig) return;
        saUtil.clear(select);
        entries.forEach(function (entry) {
          select.appendChild(saUtil.el("option", "", { text: entry[1], props: { value: entry[0], disabled: entry[2] === true } }));
        });
        select.setAttribute("data-sa-sig", sig);
        select.value = value;
      },
      countOf: function (counts, key) {
        return counts && counts.byType && typeof counts.byType[key] === "number" ? counts.byType[key] : null;
      },
      isMask: function (phase) { return SA_MASK_PHASES.indexOf(phase) >= 0; },

      /* ---------- 框架区 ---------- */
      render: function (state, changed) {
        var s = state;
        if (!s || !saSkeleton.root) return;
        var app = saSkeleton.root;
        var t = saI18n.t;
        var masked = saShell.isMask(s.phase);
        var scanning = saActions.isScanning();
        var detailMode = s.selectedId ? (s.width === "wide" ? "side" : "drawer") : "none";
        saShell.attr(app, "data-sa-layout", s.layout);
        saShell.attr(app, "data-sa-width", s.width);
        saShell.attr(app, "data-sa-phase", s.phase);
        saShell.attr(app, "data-sa-detail", detailMode);
        saShell.attr(app, "data-sa-masked", masked ? "1" : null);
        saShell.hidden(saSkeleton.el("sa-detail"), detailMode === "none");
        saShell.hidden(saSkeleton.el("sa-drawer-mask"), detailMode !== "drawer");
        saDetail.settleFocus();   // 抽屉此刻才可见：详情分片记下的「焦点进入」在这里落定

        /* 头部 */
        saShell.text("sa-title", t("core.title"));
        saShell.text("sa-sub", t("core.subtitle"));
        saShell.text("sa-scope-btn-label", t("core.scope.switch"));
        saShell.labeled("sa-scope-btn", t("core.scope.switch"), t("core.scope.switch"));
        saShell.labeled("sa-refresh-btn", t("core.refresh"), t("core.refresh"));
        saShell.labeled("sa-help-btn", t("core.help"), t("core.help"));
        saShell.hidden(saSkeleton.el("sa-refresh-btn"), masked);   // 没有绑定范围时刷新无事可做：按钮收起
        var refreshBtn = saSkeleton.el("sa-refresh-btn");
        if (refreshBtn.classList.contains("sa-btn-spin") !== s.refreshing) refreshBtn.classList.toggle("sa-btn-spin", s.refreshing);

        /* 范围条 */
        var kind = s.scope.kind;
        var scopeIcon = saSkeleton.el("sa-scope-icon");
        if (scopeIcon && saShell.lastScopeIcon !== kind) {
          saUtil.clear(scopeIcon);
          scopeIcon.appendChild(saUtil.icon(kind === "project" ? "folder" : kind === "session" ? "message" : "images"));
          saShell.lastScopeIcon = kind;
        }
        saShell.text("sa-scope-kind", kind ? t("core.scope." + kind) : "");
        saShell.hidden(saSkeleton.el("sa-scope-kind"), !kind);
        var name = saSkeleton.el("sa-scope-name");
        saShell.text("sa-scope-name", s.scope.label || "—");
        saShell.attr(name, "title", s.scope.label);
        saShell.text("sa-scope-hint", kind ? t("core.scope.hint." + kind) : "");
        saShell.hidden(saSkeleton.el("sa-scope-hint"), !kind);

        /* KPI：与类型导航同一份「当前集合」的全范围计数（缺省集合时就是快照里的那份） */
        var counts = s.collectionCounts || s.snapshotCounts;
        var discovered = s.progress && typeof s.progress.discoveredAssets === "number" ? s.progress.discoveredAssets : 0;
        var assets = counts && typeof counts.assets === "number" ? counts.assets : null;
        var images = saShell.countOf(counts, "image");
        saShell.kpi("all", !counts ? "—" : scanning ? discovered : assets,
          !counts ? "" : scanning ? t("core.kpi.all.scanning", { n: discovered }) : t("core.kpi.all.sub"), t("core.kpi.all"));
        saShell.kpi("image", images === null ? "—" : images, t("core.kpi.image.sub"), t("core.kpi.image"));
        saShell.kpi("other", assets === null || images === null ? "—" : Math.max(0, assets - images), t("core.kpi.other.sub"), t("core.kpi.other"));
        var sessions = kind === "project" ? s.scope.sessions : kind === "session" ? 1 : null;
        saShell.kpi("sessions", sessions === null ? "—" : String(sessions) + (s.scope.membersComplete ? "" : "+"), t("core.kpi.sessions.sub"), t("core.kpi.sessions"));

        /* 类型导航：数字是当前集合的全范围分类计数 */
        var tabCounts = s.collectionCounts || counts;
        var tabs = saSkeleton.el("sa-tabs");
        saShell.attr(tabs, "aria-label", t("core.type.nav"));
        var tabList = tabs.querySelectorAll("[data-sa-type]");
        for (var i = 0; i < tabList.length; i += 1) {
          var tab = tabList[i];
          var type = tab.getAttribute("data-sa-type");
          saShell.attr(tab, "aria-pressed", type === s.filters.type ? "true" : "false");
          var label = tab.querySelector(".sa-tab-label");
          var text = type ? t("core.type." + type) : t("core.type.all");
          if (label && label.textContent !== text) label.textContent = text;
          var num = tab.querySelector(".sa-tab-count");
          var value = type ? saShell.countOf(tabCounts, type) : tabCounts && typeof tabCounts.assets === "number" ? tabCounts.assets : null;
          if (num && num.textContent !== (value === null ? "" : String(value))) num.textContent = value === null ? "" : String(value);
          saShell.attr(tab, "title", text);
        }

        /* 筛选条 */
        var search = saSkeleton.el("sa-search");
        saShell.attr(search, "placeholder", t("core.search.placeholder"));
        saShell.labeled("sa-search", t("core.search.placeholder"));
        saShell.text("sa-filter-toggle-label", t("core.filter"));
        saShell.attr(saSkeleton.el("sa-filter-toggle"), "aria-expanded", s.filterRowOpen ? "true" : "false");
        var active = saFilters.count(s.filters);
        saShell.text("sa-filter-count", String(active));
        saShell.hidden(saSkeleton.el("sa-filter-count"), active === 0);
        var seg = saSkeleton.el("sa-layout-seg");
        saShell.attr(seg, "aria-label", t("core.layout.nav"));
        var segList = seg.querySelectorAll("[data-sa-set-layout]");
        for (var j = 0; j < segList.length; j += 1) {
          var layout = segList[j].getAttribute("data-sa-set-layout");
          saShell.attr(segList[j], "aria-pressed", layout === s.layout ? "true" : "false");
          var segLabel = segList[j].querySelector(".sa-seg-label");
          if (segLabel && segLabel.textContent !== t("core.layout." + layout)) segLabel.textContent = t("core.layout." + layout);
          saShell.attr(segList[j], "title", t("core.layout." + layout));
        }
        saShell.hidden(saSkeleton.el("sa-filter-row"), !s.filterRowOpen);
        if (s.filterRowOpen) saShell.renderFilters(s);

        /* 视图栏 */
        var byAvailability = s.collectionCounts && s.collectionCounts.byAvailability ? s.collectionCounts.byAvailability : {};
        var unavailable = 0;
        /* 与「不可用」筛选同一口径：已知不可用的四种才算（表在 saItems.unavailableKinds，与数据层同一张） */
        Object.keys(byAvailability).forEach(function (key) { if (saItems.isUnavailable({ availability: key })) unavailable += byAvailability[key]; });
        var result = s.listLoaded || s.items.length
          ? t("core.result", { shown: s.items.length, total: s.filteredCount, layout: t("core.layout." + s.layout) })
          : "";
        /* 「K 个不可用」自成一段：窗格拖到最窄（约 240）时整句放不下，原先在任意字间折行，「不可用」被拆成
          「… · 1 个不可」+「用」（2026-12-06 真机取证，时间线布局——比「网格」多一个字） */
        saShell.segments(saSkeleton.el("sa-result"), result && unavailable > 0 ? [result, t("core.result.unavailable", { n: unavailable })] : [result]);
        saShell.text("sa-clear", t("core.clear"));
        saShell.hidden(saSkeleton.el("sa-clear"), saFilters.isDefault(s.filters));

        /* 横幅 */
        var bannerText = "";
        var bannerWarn = false;
        if (s.stale) { bannerText = t("core.banner.stale"); bannerWarn = true; }
        else if (scanning && s.items.length) bannerText = t("core.banner.scanning", { n: discovered });
        else if (!scanning && s.phase === "partial") bannerText = t("core.banner.incomplete");
        var banner = saSkeleton.el("sa-banner");
        saShell.text("sa-banner-text", bannerText);
        saShell.hidden(banner, !bannerText);
        banner.classList.toggle("sa-banner-warn", bannerWarn);
        saShell.hidden(saSkeleton.el("sa-banner-retry"), !s.stale);
        saShell.text("sa-banner-retry", t("core.retry"));
        if (bannerText) banner.setAttribute("aria-label", bannerText);

        saShell.renderOverlay(s, scanning, discovered);
        saShell.renderMask(s, masked);

        /* 页脚 */
        var footState = s.stale ? "failed" : s.phase === "error" ? "error" : scanning ? "scanning" : s.phase === "loading" ? ""
          : s.scope.membersComplete ? "complete" : "incomplete";
        var left = saSkeleton.el("sa-foot-left");
        var footText = t("core.footer.index") + (footState ? " · " + t("core.footer." + footState) : "");
        saUtil.clear(left);   // 状态点只是文字前的一个小圆点，不是整段文字的底色
        if (footState === "scanning" || footState === "failed" || footState === "error") {
          saUtil.add(left, saUtil.el("span", "sa-dot" + (footState === "scanning" ? " sa-dot-warn" : " sa-dot-err")));
        }
        left.appendChild(document.createTextNode(footText));
        saShell.text("sa-foot-right", saUtil.validTime(s.updatedAt) ? t("core.footer.right", { time: saUtil.fmtTime(s.updatedAt) }) : "—");
        saShell.renderHelp(s);
        saShell.renderPicker(s);
      },
      kpi: function (key, number, sub, label) {
        var node = saSkeleton.root.querySelector('[data-sa-kpi="' + key + '"]');
        if (!node) return;
        var labelNode = node.querySelector(".sa-kpi-label-text");
        if (labelNode && labelNode.textContent !== label) labelNode.textContent = label;
        saShell.kpiText(node.querySelector(".sa-kpi-num"), number);
        saShell.kpiText(node.querySelector(".sa-kpi-sub"), sub);
      },
      kpiText: function (node, value) {
        if (node && node.textContent !== String(value)) node.textContent = String(value);
      },
      renderFilters: function (s) {
        var t = saI18n.t;
        var sessionEntries = [["", t("core.filter.session.all")]];
        s.sessionOptions.forEach(function (option) {
          sessionEntries.push([option.sessionId, option.title || t("items.timeline.untitled")]);
        });
        if (!s.sessionsComplete) sessionEntries.push(["", t("core.filter.session.more"), true]);
        var sourceEntries = [["", t("core.filter.source.all")]];
        SA_SOURCE_VALUES.forEach(function (value) { sourceEntries.push([value, t("core.source." + value)]); });
        var statusEntries = [["", t("core.filter.status.all")], ["available", t("core.avail.available")], ["unavailable", t("core.filter.status.unavailable")]];
        ["missing", "denied", "changed", "unsupported", "unknown"].forEach(function (value) { statusEntries.push([value, t("core.avail." + value)]); });
        var timeEntries = [["", t("core.filter.time.all")], ["today", t("core.filter.time.today")], ["week", t("core.filter.time.week")]];
        var archivedEntries = SA_ARCHIVED_VALUES.map(function (value) { return [value, t("core.filter.archived." + value)]; });
        var sortEntries = SA_SORTS.map(function (value) { return [value, t("core.sort." + value)]; });
        saShell.select("sa-f-session", sessionEntries, s.filters.session, t("items.col.session"));
        saShell.select("sa-f-source", sourceEntries, s.filters.source, t("items.col.source"));
        saShell.select("sa-f-time", timeEntries, s.filters.time, t("core.filter.time.all"));
        saShell.select("sa-f-status", statusEntries, s.filters.status, t("core.filter.status.all"));
        saShell.select("sa-f-archived", archivedEntries, s.filters.archived, t("core.filter.archived.include"));
        saShell.select("sa-f-sort", sortEntries, s.sort, t("core.sort.recent"));
        saSkeleton.el("sa-f-session").hidden = s.scope.kind !== "project";   // 会话范围不出现会话下拉
        saShell.check("sa-f-agent", s.filters.agent, t("core.filter.agent"));
        saShell.check("sa-f-refs", s.filters.refs, t("core.filter.refs"));
      },
      select: function (id, entries, value, label) {
        var node = saSkeleton.el(id);
        if (!node) return;
        saShell.attr(node, "aria-label", label);
        saShell.fillSelect(node, entries, value || "");
        if (node.value !== (value || "")) node.value = value || "";
      },
      check: function (id, checked, label) {
        var input = saSkeleton.el(id);
        if (!input) return;
        if (input.checked !== !!checked) input.checked = !!checked;
        var text = input.parentNode && input.parentNode.querySelector(".sa-check-label");
        if (text && text.textContent !== label) text.textContent = label;
      },

      /* ---------- 状态层（条目区里的骨架、空态、失败态）---------- */
      renderOverlay: function (s, scanning, discovered) {
        var t = saI18n.t;
        var overlay = saSkeleton.el("sa-overlay");
        var show = !s.items.length && ["loading", "empty", "filtered-empty", "error"].indexOf(s.phase) >= 0;
        saShell.hidden(overlay, !show);
        if (!show) {
          // 状态层退场：卸掉里面的骨架占位等子节点，签名一并作废（下次显示按当时的状态重画）
          if (saShell.overlaySig) { saUtil.clear(overlay); saShell.overlaySig = ""; }
          return;
        }
        var sig = [s.phase, s.snapshotStatus ? "1" : "0", scanning ? discovered : -1, s.error, saI18n.lang, s.capabilities.manualScope ? "1" : "0"].join("|");
        if (sig === saShell.overlaySig) return;
        saShell.overlaySig = sig;
        saUtil.clear(overlay);
        function line(cls, icon, text) {
          var node = saUtil.el("div", cls);
          if (icon) node.appendChild(saUtil.icon(icon));
          if (text != null) node.textContent = text;
          return node;
        }
        function actions() {
          var box = saUtil.el("div", "sa-overlay-actions");
          if (s.phase === "error") saUtil.add(box, saUtil.btn("retry", "", t("core.retry")));
          else if (s.phase === "filtered-empty") saUtil.add(box, saUtil.btn("clear-filters", "", t("core.clear")));
          if (s.phase !== "loading" && s.capabilities.manualScope) saUtil.add(box, saUtil.btn("scope-pick", "", t("core.scope.switch")));
          return box;
        }
        if (s.phase === "loading") {
          if (scanning) {
            var grid = saUtil.el("div", "sa-skel-grid");
            for (var i = 0; i < 12; i += 1) grid.appendChild(saUtil.el("div", "sa-skel"));
            saUtil.add(overlay, grid, line("sa-overlay-title", "", t("core.overlay.scanning", { n: discovered })));
          } else {
            var spin = saUtil.el("div", "sa-overlay-icon");
            var spinIcon = saUtil.icon("refresh");
            spinIcon.classList.add("sa-lb-spin");
            spin.appendChild(spinIcon);
            saUtil.add(overlay, spin, line("sa-overlay-text", "", t("core.overlay.connecting")));
          }
        } else if (s.phase === "empty") {
          saUtil.add(overlay, line("sa-overlay-icon", "folder"), line("sa-overlay-title", "", t("core.empty.title")),
            line("sa-overlay-text", "", t("core.empty.text")), actions());
        } else if (s.phase === "filtered-empty") {
          saUtil.add(overlay, line("sa-overlay-icon", "search"), line("sa-overlay-title", "", t("core.filtered.title")),
            line("sa-overlay-text", "", t("core.filtered.text")), actions());
        } else {
          saUtil.add(overlay, line("sa-overlay-icon", "alert"), line("sa-overlay-title", "", t("core.error.title")),
            line("sa-overlay-text", "", t("core.error." + (s.error || "unavailable"))), actions());
        }
      },

      /* ---------- 全页遮罩（未绑定 / 无权限 / 不支持 / 远程）---------- */
      renderMask: function (s, masked) {
        var t = saI18n.t;
        var mask = saSkeleton.el("sa-mask");
        saShell.hidden(mask, !masked);
        if (!masked) return;
        var sig = [s.phase, s.entry.contextMenu ? "1" : "0", saI18n.lang, s.capabilities.manualScope ? "1" : "0"].join("|");
        if (sig === saShell.maskSig) return;
        saShell.maskSig = sig;
        var icons = { unbound: "images", "permission-denied": "lock", "unsupported-version": "alert", "remote-unavailable": "globe" };
        saUtil.clear(saSkeleton.el("sa-mask-text"));
        saUtil.add(saSkeleton.el("sa-mask-text"), saUtil.el("p", "", { text: t("core.mask." + s.phase + ".text") }));
        if (s.phase === "unbound" && s.entry.contextMenu) {
          saUtil.add(saSkeleton.el("sa-mask-text"), saUtil.el("p", "sa-mask-hint", { text: t("core.mask.unbound.hint") }));
        }
        saShell.text("sa-mask-title", t("core.mask." + s.phase + ".title"));
        var iconBox = saSkeleton.root.querySelector(".sa-mask-icon");
        if (iconBox) {
          saUtil.clear(iconBox);
          iconBox.appendChild(saUtil.icon(icons[s.phase] || "images"));
        }
        var box = saUtil.clear(saSkeleton.el("sa-mask-actions"));
        if (s.phase === "permission-denied") saUtil.add(box, saUtil.btn("grant", "", t("core.grant"), { cls: "sa-btn sa-btn-primary" }));
        if (s.capabilities.manualScope) saUtil.add(box, saUtil.btn("scope-pick", "", t("core.scope.switch")));
      },

      /* ---------- 帮助弹层 ---------- */
      renderHelp: function (s) {
        var help = saSkeleton.el("sa-help");
        saShell.hidden(help, !s.helpOpen);
        var sig = saI18n.lang;
        if (sig === saShell.helpSig) return;
        saShell.helpSig = sig;
        saShell.text("sa-help-title", saI18n.t("core.help.title"));
        saShell.labeled("sa-help", saI18n.t("core.help.title"));
        saShell.labeled("sa-help-close", saI18n.t("core.help.close"), saI18n.t("core.help.close"));
        var lines = saUtil.clear(saSkeleton.el("sa-help-lines"));
        ["1", "2", "3", "4"].forEach(function (n) {
          var row = saUtil.el("div", "sa-help-line");
          saUtil.add(row, saUtil.icon("info"), saUtil.el("span", "", { text: saI18n.t("core.help." + n) }));
          lines.appendChild(row);
        });
      },
      toggleHelp: function (open) {
        var was = saStore.state.helpOpen;
        if (was === !!open) return;
        saStore.set({ helpOpen: !!open });
        if (open) {
          var close = saSkeleton.el("sa-help-close");
          if (close) close.focus();
        } else {
          var btn = saSkeleton.el("sa-help-btn");
          if (btn && saSkeleton.doc.activeElement && saSkeleton.el("sa-help").contains(saSkeleton.doc.activeElement)) btn.focus();
        }
      },
      onHelpClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        var node = target.closest("[data-sa-action]");
        if (node && node.getAttribute("data-sa-action") === "help-close") saShell.toggleHelp(false);
      },
      onHelpKey: function (ev) {
        if (ev.key === "Escape") { saShell.toggleHelp(false); if (ev.preventDefault) ev.preventDefault(); }
      },
      onDocClick: function (ev) {
        var s = saStore.state;
        var help = saSkeleton.el("sa-help");
        if (!s || !s.helpOpen) return;
        var target = ev.target;
        if (target && typeof target.closest === "function" && target.closest("#sa-help")) return;   // 弹层自己的点击由上面的监听处理
        /* 帮助按钮的这一次点击先在根上把弹层打开、再冒泡到这里：不能当成「点了外面」立刻关掉 */
        if (target && typeof target.closest === "function" && target.closest('[data-sa-action="help"]')) return;
        if (target === help) return;
        saShell.toggleHelp(false);
      },

      /* ---------- 范围选择器（界面分册 §17）---------- */
      openPicker: function () {
        var s = saStore.state;
        if (!s.capabilities.manualScope) return;
        saStore.set({ helpOpen: false, picker: Object.assign({}, saFreshState().picker, { open: true }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) { input.value = ""; input.focus(); }
        saShell.loadTargets(null);
      },
      closePicker: function () {
        if (!saStore.state.picker.open) return;
        saShell.pickerSeq += 1;
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { open: false }) });
        var btn = saSkeleton.el("sa-scope-btn");
        if (btn && saSkeleton.doc.activeElement && saSkeleton.el("sa-picker").contains(saSkeleton.doc.activeElement)) btn.focus();
      },
      pickerDenied: function () {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { code: "denied", error: saI18n.t("core.picker.denied") }) });
      },
      /* 列可选范围：先列项目，点某一行进入它的会话列表；每层都有「加载更多」 */
      loadTargets: function (cursor) {
        var s = saStore.state;
        var p = s.picker;
        if (!p.open) return Promise.resolve();
        var seq = ++saShell.pickerSeq;
        saStore.set({ picker: Object.assign({}, p, { loading: true, error: "", code: "" }) });
        var params = p.level === "sessions" ? { project: p.parentToken } : {};
        if (cursor) params.cursor = cursor;
        return saApi.targets(params).then(function (r) {
          if (seq !== saShell.pickerSeq || !saStore.state.picker.open) return;
          var cur = saStore.state.picker;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            var key = r.code === "expired" ? "core.toast.expired" : r.code === "denied" ? "core.picker.denied" : "core.toast.scopeFail";
            saStore.set({ picker: Object.assign({}, cur, { loading: false, code: r.code, error: saI18n.t(key) }) });
            return;
          }
          var items = Array.isArray(r.data.items) ? r.data.items : [];
          saStore.set({ picker: Object.assign({}, cur, {
            items: cursor ? cur.items.concat(items) : items,
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null,
            loading: false, code: "", error: ""
          }) });
        });
      },
      drill: function (token, label) {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { level: "sessions", parentToken: token, parentLabel: label, items: [], nextCursor: null, query: "" }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) input.value = "";
        saShell.loadTargets(null);
      },
      backToProjects: function () {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { level: "projects", parentToken: "", parentLabel: "", items: [], nextCursor: null, query: "" }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) input.value = "";
        saShell.loadTargets(null);
      },
      onPickerInput: function (ev) {
        var value = typeof ev.target.value === "string" ? ev.target.value : "";
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { query: value }) });
      },
      /* 下钻用的项目名按令牌从已加载的条目里取（标签是用户数据，只进文本，不进属性——§18） */
      pickerLabel: function (token) {
        var items = saStore.state.picker.items;
        for (var i = 0; i < items.length; i += 1) {
          if (items[i] && items[i].token === token && typeof items[i].label === "string") return items[i].label;
        }
        return "";
      },
      onPickerClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-picker") { saShell.closePicker(); return; }   // 点遮罩关闭
        var actionNode = target.closest("[data-sa-action]");
        var action = actionNode ? actionNode.getAttribute("data-sa-action") : "";
        var row = target.closest("[data-sa-token]");
        if (action === "picker-close") { saShell.closePicker(); return; }
        if (action === "picker-back") { saShell.backToProjects(); return; }
        if (action === "picker-more") { saShell.loadTargets(saStore.state.picker.nextCursor); return; }
        if (action === "grant") { saActions.requestGrant(); return; }
        if (!row || row.getAttribute("aria-disabled") === "true") return;
        var token = row.getAttribute("data-sa-token");
        if (action === "picker-whole") { saActions.pickScope(token); return; }   // 项目行上的「查看整个项目」
        if (row.getAttribute("data-sa-kind") === "session") { saActions.pickScope(token); return; }
        saShell.drill(token, saShell.pickerLabel(token));
      },
      onPickerKey: function (ev) {
        var picker = saSkeleton.el("sa-picker");
        if (ev.key === "Escape") { saShell.closePicker(); if (ev.preventDefault) ev.preventDefault(); return; }
        if (ev.key !== "Tab") return;
        var focusables = picker.querySelectorAll("[data-sa-token], button, input");
        var list = [];
        for (var i = 0; i < focusables.length; i += 1) {
          var node = focusables[i];
          if (node.hidden || node.disabled || (node.parentNode && node.parentNode.hidden)) continue;
          list.push(node);
        }
        if (!list.length) return;
        var active = saSkeleton.doc.activeElement;
        var at = list.indexOf(active);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        if (next !== at || at === -1) {
          list[next].focus();
          if (ev.preventDefault) ev.preventDefault();
        }
      },
      renderPicker: function (s) {
        var t = saI18n.t;
        var picker = saSkeleton.el("sa-picker");
        var p = s.picker;
        saShell.hidden(picker, !p.open);
        if (!p.open) return;
        var sessionsLevel = p.level === "sessions";
        saShell.text("sa-picker-title", t(sessionsLevel ? "core.picker.title.sessions" : "core.picker.title.projects"));
        saShell.text("sa-picker-sub", sessionsLevel ? p.parentLabel : "");
        saSkeleton.el("sa-picker-back").hidden = !sessionsLevel;
        saShell.labeled("sa-picker-back", t("core.picker.back"), t("core.picker.back"));
        saShell.labeled("sa-picker-close", t("core.picker.close"), t("core.picker.close"));
        var query = saSkeleton.el("sa-picker-query");
        var placeholder = t(sessionsLevel ? "core.picker.search.sessions" : "core.picker.search.projects");
        saShell.attr(query, "placeholder", placeholder);
        saShell.labeled("sa-picker-query", placeholder);
        saShell.text("sa-picker-more", t("core.picker.more"));
        saShell.hidden(saSkeleton.el("sa-picker-more"), !p.nextCursor);
        var grant = saSkeleton.el("sa-picker-grant");
        saShell.text("sa-picker-grant", t("core.grant"));
        saShell.hidden(grant, p.code !== "denied");
        saShell.text("sa-picker-error", p.error);
        // 底栏只有错误说明、「去授权」和「加载更多」三样：都没有就整条收起（空结果不留一条带分隔线的空栏）
        saShell.hidden(grant.parentNode, !(p.error || p.nextCursor || p.code === "denied"));
        var sig = [p.items.length, p.query, saI18n.lang, p.loading, sessionsLevel].join("|") + "#" +
          p.items.map(function (item) { return item && typeof item.token === "string" ? item.token : ""; }).join(",");
        if (sig === saShell.pickerSig) return;
        saShell.pickerSig = sig;
        var list = saUtil.clear(saSkeleton.el("sa-picker-list"));
        var needle = p.query.trim().toLowerCase();
        var shown = 0;
        p.items.forEach(function (item) {
          if (!item || typeof item.token !== "string") return;
          var label = typeof item.label === "string" ? item.label : "";
          if (needle && label.toLowerCase().indexOf(needle) < 0) return;
          shown += 1;
          var project = item.kind !== "session";
          var disabled = project && item.remote === true;
          var row = saUtil.el("div", "sa-pickrow", { attrs: {
            "data-sa-token": item.token, "data-sa-kind": project ? "project" : "session",
            role: "button", tabindex: "0" } });
          saShell.attr(row, "aria-disabled", disabled ? "true" : null);
          saShell.attr(row, "aria-label", label + (disabled ? " (" + t("core.picker.remote") + ")" : ""));
          var iconBox = saUtil.el("span", "sa-pickicon");
          iconBox.appendChild(saUtil.icon(project ? "folder" : "message"));
          var meta = disabled ? t("core.picker.remote") : !project && item.archived ? t("core.picker.archived") : "";
          var text = saUtil.add(saUtil.el("div", "sa-picktext"),
            saUtil.el("span", "sa-pickname sa-ellipsis", { text: label || "—" }),
            saUtil.el("span", "sa-pickmeta sa-ellipsis", { text: meta }));
          saUtil.add(row, iconBox, text);
          if (project) saUtil.add(row, saUtil.btn("picker-whole", "", t("core.picker.whole"), { cls: "sa-btn sa-btn-ghost", disabled: disabled, hidden: disabled }));
          list.appendChild(row);
        });
        // 请求失败（没授权 / 令牌过期 / 取不到范围）时列表区留空：说明只在底栏的错误行，这里再写一句会让人以为真的没有范围
        // （真机取证：没授权时列表区写「没有匹配的项」、底栏写「需要会话读取授权」，两句话互相打架）。
        // 加载成功但一条都没有是另一回事：没有搜索词是「没有可选的范围」，按搜索词筛空了才是「没有匹配的项」
        if (!shown && !p.error) {
          list.appendChild(saUtil.el("div", "sa-loading", { text: p.loading ? t("core.picker.loading")
            : p.items.length ? t("core.picker.empty") : t("core.picker.none") }));
        }
      },

      /* ---------- 提示与复制 ---------- */
      toast: function (message) {
        var node = saSkeleton.el("sa-toast");
        if (!node) return;
        if (saShell.toastTimer != null) clearTimeout(saShell.toastTimer);
        saShell.text("sa-toast", message);
        node.hidden = false;
        saShell.toastTimer = saUtil.arm(function () { saShell.toastTimer = null; node.hidden = true; }, 2600);
      },
      copyName: function (name) {
        return saUtil.copyText(name).then(function (ok) {
          saShell.toast(saI18n.t(ok ? "core.toast.copied" : "core.toast.clipboard"));
          return ok;
        });
      }
    };
    /* ---------- 条目区（界面分册 §13）：网格 / 列表 / 时间线 + 虚拟化 ----------
       三种布局都先摊平等高的行，只挂载滚动窗口附近的行（上下各过扫 600 像素）。行高是这里的常量，
       同时写进行元素的内联 height；行绝对定位、按 translateY 摆放。布局切换不重取数据。 */
    var SA_GRID_MIN = 140;
    var SA_GRID_MAX = 220;
    var SA_GRID_GAP = 10;
    var SA_CARD_META = 86;
    var SA_OVERSCAN = 600;
    var SA_ROW_H = { list: 48, head: 32, tlHead: 36, tlGap: 10, more: 36 };
    var SA_AVAIL_LABELS = ["available", "missing", "denied", "changed", "unknown", "unsupported", "remote"];
    var saItems = {
      inited: false,
      unsubs: [],
      resizeObserver: null,
      rows: [],
      total: 0,
      mounted: {},
      thumbBoxes: [],
      byId: {},
      perRow: 1,
      cardW: SA_GRID_MIN,
      thumbH: 88,
      rowH: SA_GRID_MIN * 10 / 16 + SA_CARD_META,

      init: function () {
        if (saItems.inited) return;
        saItems.inited = true;
        saItems.unsubs.push(saStore.subscribe(saItems.onStore));
        saItems.unsubs.push(saUtil.on(saSkeleton.el("sa-scroll"), "scroll", saItems.onScroll, { passive: true }));
        /* 滚动容器的宽度变化（窗格拉伸、宽屏详情开合）不改状态分档也要重排网格 */
        if (typeof ResizeObserver === "function") {
          saItems.resizeObserver = new ResizeObserver(function () { saItems.onResize(); });
          saItems.resizeObserver.observe(saSkeleton.el("sa-scroll"));
        }
        saItems.rebuild();
      },
      dispose: function () {
        saItems.unsubs.splice(0).forEach(function (off) { off(); });
        if (saItems.resizeObserver && typeof saItems.resizeObserver.disconnect === "function") saItems.resizeObserver.disconnect();
        saItems.resizeObserver = null;
        saItems.unmountAll();
        saItems.rows = [];
        saItems.byId = {};
        saItems.total = 0;
        saItems.inited = false;
      },
      find: function (id) { return id && Object.prototype.hasOwnProperty.call(saItems.byId, id) ? saItems.byId[id] : null; },
      findIn: function (items, id) {
        for (var i = 0; i < items.length; i += 1) { if (items[i] && items[i].assetId === id) return items[i]; }
        return null;
      },
      onStore: function (state, changed) {
        var rebuild = !!(changed.items || changed.layout || changed.width || changed.groupsCollapsed || changed.locale);
        if (changed.locale) saItems.unmountAll();   // 行元素按键复用：换语言先把挂载的行全部卸下再重建
        if (rebuild) saItems.rebuild();
        if (rebuild || changed.selectedId) saItems.syncSelection();
        if (changed.moreLoading) saItems.updateMore();
        if (changed.locale) saShell.attr(saSkeleton.el("sa-scroll"), "aria-label", saI18n.t("items.list.label"));
      },

      /* ---------- 摊平成行 ---------- */
      measure: function (scroll) {
        var width = (scroll && scroll.clientWidth) || (typeof window !== "undefined" && window.innerWidth) || 0;
        var pad = saStore.state && saStore.state.width === "narrow" ? 20 : 24;   // 滚动容器的左右内边距（与样式分片的断点一致）
        var avail = Math.max(0, width - pad);
        /* 列数：先按最大卡片宽取最少的列数，再受「不小于最小卡片宽」约束——宽屏得到少而大的卡片，窄屏不会挤出小于 140 的列 */
        var per = Math.max(1, Math.ceil((avail + SA_GRID_GAP) / (SA_GRID_MAX + SA_GRID_GAP)));
        var most = Math.max(1, Math.floor((avail + SA_GRID_GAP) / (SA_GRID_MIN + SA_GRID_GAP)));
        per = Math.min(per, most);
        var card = Math.min(SA_GRID_MAX, (avail - SA_GRID_GAP * (per - 1)) / per);
        saItems.perRow = per;
        saItems.cardW = card;
        saItems.thumbH = Math.round(card * 10 / 16);
        saItems.rowH = saItems.thumbH + SA_CARD_META;
      },
      /* 时间线分组：项目范围按主会话，会话范围按日期；组间按组内最新时间降序 */
      group: function (items, scopeKind) {
        var groups = [];
        var index = {};
        items.forEach(function (asset) {
          var key = scopeKind === "session" ? "d" + saItems.dayKey(asset.lastSeenAt) : "s" + (asset.sessionId || asset.sessionTitle || "");
          if (!index[key]) {
            index[key] = { key: key, label: scopeKind === "session" ? saItems.dayLabel(asset.lastSeenAt) : asset.sessionTitle || saI18n.t("items.timeline.untitled"), latest: 0, items: [] };
            groups.push(index[key]);
          }
          index[key].items.push(asset);
          if ((asset.lastSeenAt || 0) > index[key].latest) index[key].latest = asset.lastSeenAt || 0;
        });
        groups.sort(function (a, b) { return b.latest - a.latest || (a.key < b.key ? -1 : 1); });
        return groups;
      },
      dayKey: function (ms) {
        var d = new Date(ms || 0);
        return d.getFullYear() + "-" + saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
      },
      dayLabel: function (ms) {
        var d = new Date(ms || 0);
        var lang = saI18n.lang;
        var today = saItems.dayKey(Date.now());
        var yesterday = saItems.dayKey(Date.now() - 86400000);
        var key = saItems.dayKey(ms);
        if (key === today) return saI18n.t("items.timeline.today");
        if (key === yesterday) return saI18n.t("items.timeline.yesterday");
        var sameYear = d.getFullYear() === new Date().getFullYear();
        if (lang === "en") return SA_MONTHS_EN[d.getMonth()] + " " + d.getDate() + (sameYear ? "" : ", " + d.getFullYear());
        return sameYear ? saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate()) : String(d.getFullYear()) + "-" + saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
      },
      rebuild: function () {
        var s = saStore.state;
        if (!s) return;
        saItems.measure(saSkeleton.el("sa-scroll"));
        var items = s.items;
        var rows = [];
        var byId = {};
        items.forEach(function (asset) { if (asset && typeof asset.assetId === "string") byId[asset.assetId] = asset; });
        saItems.byId = byId;
        if (s.layout === "grid") {
          for (var g = 0; g < items.length; g += saItems.perRow) {
            /* 键里带几何：卡片宽变了（窗格拉伸、宽屏详情开合）同一行才会重建，卡片的内联宽度不会停留旧值 */
            rows.push({ kind: "grid", key: "g" + saItems.perRow + ":" + saItems.cardW + ":" + items[g].assetId, h: saItems.rowH, items: items.slice(g, g + saItems.perRow) });
          }
        } else if (s.layout === "list") {
          rows.push({ kind: "head", key: "head", h: SA_ROW_H.head });
          items.forEach(function (asset, i) {
            rows.push({ kind: "row", key: "r" + (i === items.length - 1 ? "!" : "") + asset.assetId, h: SA_ROW_H.list, asset: asset, last: i === items.length - 1 });
          });
        } else {
          saItems.group(items, s.scope.kind).forEach(function (group) {
            /* 分组头的键带折叠标记：折叠状态变化时重建头部（aria-expanded 与箭头类才跟着换） */
            rows.push({ kind: "tlhead", key: "t" + group.key + (s.groupsCollapsed[group.key] ? "!" : ""), h: SA_ROW_H.tlHead + SA_ROW_H.tlGap, group: group, collapsed: !!s.groupsCollapsed[group.key] });
            if (s.groupsCollapsed[group.key]) return;
            group.items.forEach(function (asset, i) {
              /* 键带布局前缀与末行标记：布局切换、末行换位时旧行元素不复用（外层类名与内层结构不同） */
              rows.push({ kind: "row", key: "w" + (i === group.items.length - 1 ? "!" : "") + asset.assetId, h: SA_ROW_H.list, asset: asset, timeline: true, last: i === group.items.length - 1 });
            });
          });
        }
        if (s.nextCursor) rows.push({ kind: "more", key: "more", h: SA_ROW_H.more });
        saItems.rows = rows;
        saItems.total = rows.reduce(function (sum, row) { return sum + row.h; }, 0);
        saItems.render();
      },
      /* 只挂载滚动窗口附近的行；同一位置换了内容才重建元素 */
      render: function () {
        var scroll = saSkeleton.el("sa-scroll");
        var canvas = saSkeleton.el("sa-canvas");
        if (!scroll || !canvas) return;
        var top = (scroll.scrollTop || 0) - SA_OVERSCAN;
        var bottom = (scroll.scrollTop || 0) + (scroll.clientHeight || 0) + SA_OVERSCAN;
        var offset = 0;
        var keep = {};
        saItems.rows.forEach(function (row, index) {
          var inWindow = offset + row.h >= top && offset <= bottom;
          var node = saItems.mounted[index];
          if (inWindow) {
            keep[index] = true;
            if (!node || node.saKey !== row.key) {
              if (node) saItems.unmount(index, node);
              node = saItems.buildRow(row, index);
              node.saKey = row.key;
              saItems.mounted[index] = node;
              canvas.appendChild(node);
              saItems.attachThumbs(node);
            }
            node.style.setProperty("transform", "translateY(" + offset + "px)");
            node.style.setProperty("height", row.h + "px");
          } else if (node) {
            saItems.unmount(index, node);
          }
          offset += row.h;
        });
        Object.keys(saItems.mounted).forEach(function (index) {
          if (!keep[index]) saItems.unmount(Number(index), saItems.mounted[index]);
        });
        canvas.style.setProperty("height", Math.max(saItems.total, 1) + "px");
        saItems.syncSelection();
      },
      unmount: function (index, node) {
        saItems.detachThumbs(node);
        if (node.parentNode) node.parentNode.removeChild(node);
        delete saItems.mounted[index];
      },
      unmountAll: function () {
        Object.keys(saItems.mounted).forEach(function (index) { saItems.unmount(Number(index), saItems.mounted[index]); });
        var canvas = saSkeleton.el("sa-canvas");
        if (canvas) saUtil.clear(canvas);
      },
      attachThumbs: function (node) {
        var boxes = node.querySelectorAll("[data-sa-thumb]");
        var list = [];
        for (var i = 0; i < boxes.length; i += 1) {
          list.push(boxes[i]);
          saThumbs.attach(boxes[i], saItems.find(boxes[i].getAttribute("data-sa-thumb")));
        }
        if (list.length) saItems.thumbBoxes.push([node, list]);
      },
      detachThumbs: function (node) {
        saItems.thumbBoxes = saItems.thumbBoxes.filter(function (pair) {
          if (pair[0] !== node) return true;
          pair[1].forEach(function (box) { saThumbs.detach(box); });
          return false;
        });
      },

      /* ---------- 行元素 ---------- */
      availabilityLabel: function (asset) {
        var value = asset.availability;
        return saI18n.t("core.avail." + (SA_AVAIL_LABELS.indexOf(value) >= 0 ? value : "unknown"));
      },
      /* 「不可用」= 已知不可用的四种，一张白名单，与数据层 `availability=unavailable` 筛选逐字对齐（视图栏的计数也走它）。
         `unknown` 是文件引用核对前的常态（数据分册 §5.7、§8：核对后没变也回到 unknown），按不可用处置会让没核对过的
         引用全挂警示（真机取证：勾上「显示文件引用」后视图栏把它们全计入了「N 个不可用」）。写成白名单而不是
         「不是 available 也不是 unknown」：两处口径跟着数据层的表走，数据层以后多出一种可用性取值时不会悄悄分叉 */
      unavailableKinds: { missing: true, denied: true, changed: true, unsupported: true },
      isUnavailable: function (asset) {
        return Object.prototype.hasOwnProperty.call(saItems.unavailableKinds, asset.availability) === true;
      },
      buildRow: function (row, index) {
        var s = saStore.state;
        if (row.kind === "grid") {
          var gridRow = saUtil.el("div", "sa-row sa-gridrow");
          row.items.forEach(function (asset) { gridRow.appendChild(saItems.card(asset)); });
          return gridRow;
        }
        if (row.kind === "head") {
          var head = saUtil.el("div", "sa-row sa-row-head");
          var headRow = saUtil.el("div", "sa-listhead");
          ["name", "source", "session", "size", "time", "status"].forEach(function (name) {
            /* 类名与条目行的列一一对应（「时间」列两边都是 sa-col-date）：窄屏 / 中屏按类名隐藏列，表头必须跟着行同进同退
               （真机取证：表头单独叫 sa-col-time 时窄屏下「时间」留在表头、「状态」被挤成零宽） */
            headRow.appendChild(saUtil.el("span", "sa-col sa-col-" + (name === "time" ? "date" : name) + (name === "size" || name === "time" || name === "status" ? " sa-num" : ""), { text: saI18n.t("items.col." + name) }));
          });
          head.appendChild(headRow);
          return head;
        }
        if (row.kind === "more") {
          var more = saUtil.el("div", "sa-row sa-row-more");
          more.appendChild(saUtil.el("div", "sa-more", { text: s.moreLoading ? saI18n.t("items.more.loading") : "" }));
          return more;
        }
        if (row.kind === "tlhead") {
          var headOuter = saUtil.el("div", "sa-row sa-tlrow sa-tl-head" + (row.collapsed ? " sa-collapsed" : ""));
          var headCell = saUtil.el("div", "sa-tlcell");
          var headInner = saUtil.el("div", "sa-tlhead", { attrs: { "data-sa-group": row.group.key, tabindex: "0", role: "button" } });
          headInner.setAttribute("aria-expanded", row.collapsed ? "false" : "true");
          /* 可访问名称不另设：内容里的分组名与计数比一句通用的「折叠或展开分组」更有信息量 */
          saUtil.add(headInner,
            saUtil.icon("down", "sa-chevron"),
            saUtil.el("span", "sa-tltitle sa-ellipsis", { text: row.group.label, title: row.group.label }),
            saUtil.el("span", "sa-tlcount sa-num", { text: saI18n.t("items.timeline.count", { n: row.group.items.length }) }));
          headCell.appendChild(headInner);
          headOuter.appendChild(headCell);
          headOuter.style.setProperty("padding-top", SA_ROW_H.tlGap + "px");   // 组间间距算在分组头的行高里
          return headOuter;
        }
        var outer = saUtil.el("div", "sa-row sa-row-item" + (row.timeline ? " sa-tlrow sa-tl-item" + (row.last ? " sa-tl-last" : "") : "") + (row.last ? " sa-row-last" : ""));
        var inner = saItems.listRow(row.asset);
        if (row.timeline) {
          var cell = saUtil.el("div", "sa-tlcell");
          cell.appendChild(inner);
          outer.appendChild(cell);
        } else {
          outer.appendChild(inner);
        }
        return outer;
      },
      /* 卡片：缩略图位（图片且可用时由 saThumbs 填入 img，否则是占位）、引用标签、文件名与元信息。
         缩略图管线交接的 box 是 .sa-thumb 里面的 .sa-thumb-media 子层（管线会整体改写该层的 className，
         详情栏的缩略图同款）——.sa-tag 与定位它的 .sa-thumb 不能交出去。 */
      card: function (asset) {
        var unavailable = saItems.isUnavailable(asset);
        var art = saUtil.fileArt(asset);
        var card = saUtil.el("div", "sa-card", { attrs: { "data-sa-id": asset.assetId, tabindex: "0", role: "button", "aria-selected": "false" } });
        card.setAttribute("aria-label", asset.name);
        card.style.setProperty("width", saItems.cardW + "px");
        var thumb = saUtil.el("div", "sa-thumb");
        thumb.style.setProperty("height", saItems.thumbH + "px");
        var media = saUtil.el("div", "sa-thumb-media", { attrs: { "data-sa-thumb": asset.assetId } });
        saItems.fileArt(media, art);
        thumb.appendChild(media);
        thumb.appendChild(saUtil.el("span", "sa-tag sa-num" + (unavailable ? " sa-tag-warn" : ""), {
          text: unavailable ? saI18n.t("items.tag.unavailable") : saI18n.t("items.tag.refs", { n: asset.referenceCount || 0 }) }));
        var meta = saUtil.el("div", "sa-meta");
        var kind = saUtil.el("div", "sa-meta-line");
        saUtil.add(kind, saUtil.el("span", "sa-ellipsis", { text: saUtil.fmtSize(asset.sizeBytes) + " · " + saI18n.t("core.source." + (asset.source || "unknown")) }));
        saUtil.add(meta,
          saUtil.el("div", "sa-fname sa-ellipsis", { text: asset.name, title: asset.name }),
          kind);
        if (saStore.state.scope.kind === "project" && asset.sessionTitle) {
          var session = saUtil.el("div", "sa-meta-line");
          saUtil.add(session, saUtil.icon("folder"), saUtil.el("span", "sa-ellipsis", { text: asset.sessionTitle, title: asset.sessionTitle }));
          meta.appendChild(session);
        }
        var end = saUtil.el("div", "sa-meta-end");
        saUtil.add(end, saUtil.el("span", "sa-ellipsis sa-num", { text: saUtil.fmtDate(asset.lastSeenAt, saI18n.lang) }));
        if (unavailable) saUtil.add(end, saUtil.el("span", "sa-warn-text", { text: saItems.availabilityLabel(asset) }));
        meta.appendChild(end);
        card.appendChild(thumb);
        card.appendChild(meta);
        return card;
      },
      /* 占位图：类型图标 + 扩展名；note 给出时改写成原因。
         只往容器上加自己的类，不覆盖已有类名——缩略图位自带的 .sa-thumb（定位 .sa-tag 的锚点）必须保留 */
      fileArt: function (box, art, note) {
        saUtil.clear(box);
        box.classList.add("sa-fileart", art.tone);
        saUtil.add(box, saUtil.icon(art.icon, "sa-icon-lg"),
          saUtil.el("span", note ? "sa-fileart-note" : "sa-fileart-caption", { text: note || art.ext || "" }));
      },
      listRow: function (asset) {
        var unavailable = saItems.isUnavailable(asset);
        var art = saUtil.fileArt(asset);
        var row = saUtil.el("div", "sa-listrow", { attrs: { "data-sa-id": asset.assetId, tabindex: "0", role: "button", "aria-selected": "false" } });
        row.setAttribute("aria-label", asset.name);
        var iconBox = saUtil.el("span", "sa-typeicon " + art.tone);
        iconBox.appendChild(saUtil.icon(art.icon));
        var sub = saUtil.el("div", "sa-listsub sa-ellipsis", { text: saI18n.t("items.tag.refs", { n: asset.referenceCount || 0 }) });
        /* 已知不可用的资源在次要行再挂一段「· 缺失」：状态列在中屏（时间线在中屏与窄屏）由样式收起，收起后行里
           就没有任何提示了（原型的次要行同样带「· 缺失」）；状态列看得见时两处是同一句话 */
        if (unavailable) sub.appendChild(saUtil.el("span", "sa-warn-text", { text: " · " + saItems.availabilityLabel(asset) }));
        var file = saUtil.add(saUtil.el("div", "sa-listfile"), iconBox,
          saUtil.add(saUtil.el("div", "sa-listfile-text"),
            saUtil.el("div", "sa-fname sa-ellipsis", { text: asset.name, title: asset.name }),
            /* 次要行不折行：行高是定值（虚拟化按它摆位置），折了行会压到下一行上（真机取证：窗格 240 时「1 次引用」折成两行） */
            sub));
        saUtil.add(row, file,
          saUtil.el("span", "sa-col sa-col-source sa-ellipsis", { text: saI18n.t("core.source." + (asset.source || "unknown")) }),
          saUtil.el("span", "sa-col sa-col-session sa-ellipsis", { text: asset.sessionTitle || "", title: asset.sessionTitle || "" }),
          saUtil.el("span", "sa-col sa-col-size sa-num", { text: saUtil.fmtSize(asset.sizeBytes) }),
          saUtil.el("span", "sa-col sa-col-date sa-num", { text: saUtil.fmtDate(asset.lastSeenAt, saI18n.lang) }));
        /* 状态列两种行都带：时间线行在中屏、窄屏由样式分片收起，宽屏保留（缺失资源在时间线里也看得到状态） */
        saUtil.add(row, saUtil.el("span", "sa-col sa-col-status" + (unavailable ? " sa-warn-text" : ""), { text: saItems.availabilityLabel(asset) }));
        return row;
      },
      updateMore: function () {
        var text = saStore.state.moreLoading ? saI18n.t("items.more.loading") : "";
        Object.keys(saItems.mounted).forEach(function (index) {
          var row = saItems.rows[index];
          if (row && row.kind === "more") saItems.mounted[index].firstChild.textContent = text;
        });
      },
      syncSelection: function () {
        var id = saStore.state.selectedId;
        Object.keys(saItems.mounted).forEach(function (index) {
          var nodes = saItems.mounted[index].querySelectorAll("[data-sa-id]");
          for (var i = 0; i < nodes.length; i += 1) {
            var selected = nodes[i].getAttribute("data-sa-id") === id;
            nodes[i].classList.toggle("sa-selected", selected);
            nodes[i].setAttribute("aria-selected", selected ? "true" : "false");
          }
        });
      },

      /* ---------- 滚动、焦点与键盘 ---------- */
      /* 容器尺寸变化（窗格拉伸、宽屏详情开合）：几何没变就不重排 */
      onResize: function () {
        if (!saItems.inited || !saStore.state) return;
        var per = saItems.perRow;
        var card = saItems.cardW;
        saItems.measure(saSkeleton.el("sa-scroll"));
        if (saItems.perRow === per && saItems.cardW === card) return;
        saItems.rebuild();
      },
      onScroll: function () {
        saItems.render();
        var s = saStore.state;
        var scroll = saSkeleton.el("sa-scroll");
        if (s.nextCursor && !s.moreLoading && !s.listLoading && scroll.scrollTop + (scroll.clientHeight || 0) >= (scroll.scrollHeight || saItems.total) - (scroll.clientHeight || 0) * 2) {
          saActions.loadMore();   // 距末尾两屏以内取下一页
        }
      },
      resetScroll: function () {
        var scroll = saSkeleton.el("sa-scroll");
        if (scroll && scroll.scrollTop) scroll.scrollTop = 0;
      },
      toggleGroup: function (key) {
        if (!key) return;
        var collapsed = Object.assign({}, saStore.state.groupsCollapsed);
        collapsed[key] = !collapsed[key];
        saStore.set({ groupsCollapsed: collapsed });   // 记忆只在本次页面生命周期内、按代际隔离（换绑即清）
      },
      rowIndexOf: function (id) {
        for (var i = 0; i < saItems.rows.length; i += 1) {
          var row = saItems.rows[i];
          if (row.kind === "row" && row.asset.assetId === id) return i;
          if (row.kind === "grid" && row.items.some(function (asset) { return asset.assetId === id; })) return i;
        }
        return -1;
      },
      /* 键盘只在焦点落在条目区内的条目或分组头上时接管；返回 true 表示已处理 */
      handleKey: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return false;
        var key = ev.key;
        var itemNode = target.closest("[data-sa-id]");
        if (!itemNode) {
          var head = target.closest("[data-sa-group]");
          if (head && (key === "Enter" || key === " ")) {
            saItems.toggleGroup(head.getAttribute("data-sa-group"));
            if (ev.preventDefault) ev.preventDefault();
            return true;
          }
          return false;
        }
        if (key !== " " && key !== "Enter" && key !== "ArrowDown" && key !== "ArrowUp" && key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return false;
        var id = itemNode.getAttribute("data-sa-id");
        var index = saItems.rowIndexOf(id);
        if (index < 0) return false;
        if (ev.preventDefault) ev.preventDefault();
        if (key === " " || key === "Enter") {
          var wasSelected = saStore.state.selectedId === id;
          saActions.select(id);
          if (key === "Enter" && wasSelected) saActions.openPreview(id, itemNode);   // 已选中时回车打开预览
          return true;
        }
        var pos = saItems.neighbor(index, id, key);
        if (pos) saItems.focusAt(pos.row, pos.col);
        return true;
      },
      /* 方向键的目标：{row, col}；列表与时间线上下，网格四向（同列优先，末行退到最后一列） */
      neighbor: function (index, id, key) {
        var s = saStore.state;
        var rows = saItems.rows;
        var grid = s.layout === "grid";
        function isItem(row) { return grid ? row.kind === "grid" : row.kind === "row"; }
        function step(from, delta) {
          for (var i = from + delta; i >= 0 && i < rows.length; i += delta) { if (isItem(rows[i])) return i; }
          return -1;
        }
        var col = 0;
        if (grid && rows[index]) {
          col = rows[index].items.indexOf(saItems.find(id));
          if (col < 0) col = 0;
        }
        var target = -1;
        if (key === "Home") target = step(-1, 1);
        else if (key === "End") rows.forEach(function (row, i) { if (isItem(row)) target = i; });
        else if (key === "ArrowDown") target = step(index, 1);
        else if (key === "ArrowUp") target = step(index, -1);
        else if (grid && key === "ArrowLeft" && col > 0) return { row: index, col: col - 1 };
        else if (grid && key === "ArrowRight" && rows[index] && col + 1 < rows[index].items.length) return { row: index, col: col + 1 };
        if (target < 0 || !rows[target]) return null;
        return { row: target, col: grid ? Math.min(col, rows[target].items.length - 1) : 0 };
      },
      focusAt: function (index, col) {
        saItems.ensureVisible(index);
        var node = saItems.mounted[index];
        var targets = node ? node.querySelectorAll("[data-sa-id]") : [];
        if (targets && targets[col]) targets[col].focus();
      },
      ensureVisible: function (index) {
        var scroll = saSkeleton.el("sa-scroll");
        if (!scroll) return;
        var top = 0;
        for (var i = 0; i < index; i += 1) top += saItems.rows[i].h;
        var row = saItems.rows[index];
        var viewTop = scroll.scrollTop || 0;
        var viewHeight = scroll.clientHeight || 0;
        if (top < viewTop) scroll.scrollTop = Math.max(0, top - 4);
        else if (top + row.h > viewTop + viewHeight) scroll.scrollTop = top + row.h - viewHeight + 4;
        saItems.render();
      }
    };
    /* ---------- 详情栏（界面分册 §16）：缩略图、属性、动作与引用列表 ----------
       选中条目后显示。P3 只渲染能用的动作：快速预览、复制文件名、切到该会话或所属项目的范围；
       文件动作（打开、定位、另存为）等 capabilities.actions 为真才有，这里不摆假按钮。 */
    var saDetail = {
      inited: false,
      unsubs: [],
      refsSeq: 0,
      sig: "",
      assetSig: "",
      refsSig: "",
      thumbBox: null,
      trigger: null,
      enterFocus: false,
      askFocus: false,      // 刚提出「文件变了」的问题：下一次 settleFocus 把焦点送到「打开现在的文件」

      init: function () {
        if (saDetail.inited) return;
        saDetail.inited = true;
        saDetail.unsubs.push(saStore.subscribe(saDetail.onStore));
      },
      dispose: function () {
        saDetail.unsubs.splice(0).forEach(function (off) { off(); });
        if (saDetail.thumbBox) saThumbs.detach(saDetail.thumbBox);
        saDetail.thumbBox = null;
        saDetail.sig = saDetail.assetSig = saDetail.refsSig = "";
        saDetail.trigger = null;
        saDetail.enterFocus = false;
        saDetail.askFocus = false;
        saDetail.inited = false;
      },
      onStore: function (state, changed) {
        if (changed.selectedId || changed.items || changed.capabilities || changed.scope || changed.locale || changed.fileActions) saDetail.render();
        else if (changed.references) saDetail.renderRefs();
      },

      render: function () {
        var s = saStore.state;
        var t = saI18n.t;
        var body = saSkeleton.el("sa-detail-body");
        if (!body) return;
        var asset = saItems.find(s.selectedId);
        saShell.labeled("sa-detail", t("core.detail.title"));
        saShell.labeled("sa-detail-close", t("core.detail.close"), t("core.detail.close"));
        var pend = asset && s.fileActions.pending[asset.assetId] ? s.fileActions.pending[asset.assetId].action : "";
        var ask = asset && s.fileActions.ask && s.fileActions.ask.assetId === asset.assetId ? s.fileActions.ask.action : "";
        var sig = asset ? [asset.assetId, s.generation, saI18n.lang, s.scope.kind, s.capabilities.preview, s.capabilities.actions, s.capabilities.manualScope,
          s.capabilities.actionsReason, pend, ask].join("|") : "";
        if (sig === saDetail.sig) { saDetail.renderRefs(); return; }
        saDetail.sig = sig;
        /* 只有选中的资源或代际变了才重取引用；语言、能力位变化只重画，已有的引用不重复调工具 */
        var assetSig = asset ? [asset.assetId, s.generation].join("|") : "";
        var refsChanged = assetSig !== saDetail.assetSig;
        saDetail.assetSig = assetSig;
        if (saDetail.thumbBox) { saThumbs.detach(saDetail.thumbBox); saDetail.thumbBox = null; }
        saUtil.clear(body);
        if (!asset) {
          if (saDetail.trigger && saDetail.trigger.isConnected !== false) { try { saDetail.trigger.focus(); } catch (e) { /* ignore */ } }
          saDetail.trigger = null;
          return;
        }
        var mode = saUtil.previewMode(asset);
        var art = saUtil.fileArt(asset);
        /* 缩略图：点击打开预览；不能预览的不挂动作 */
        var thumb = saUtil.el("div", "sa-detail-thumb" + (mode ? "" : " sa-not-previewable"));
        var media = saUtil.el("div", "sa-thumb-media " + art.tone);
        saItems.fileArt(media, art);
        thumb.appendChild(media);
        saDetail.thumbBox = media;
        if (mode) thumb.setAttribute("data-sa-action", "preview");

        var name = saUtil.el("div", "sa-detail-name", { text: asset.name, title: asset.name });
        var sub = saUtil.el("div", "sa-detail-sub", { text: saDetail.typeLabel(asset) + " · " + t("core.source." + (asset.source || "unknown")) });
        var props = saUtil.el("dl", "sa-props");
        saDetail.prop(props, "core.detail.props.size", saUtil.fmtSize(asset.sizeBytes));
        saDetail.prop(props, "core.detail.props.status", saItems.availabilityLabel(asset));
        saDetail.prop(props, "core.detail.props.integrity", t(asset.integrity === "mutable" ? "core.integrity.mutable" : "core.integrity.snapshot"));
        saDetail.prop(props, "core.detail.props.time", saUtil.fmtDate(asset.lastSeenAt, saI18n.lang));
        saDetail.prop(props, "core.detail.props.refs", t("core.detail.refsValue", { n: asset.referenceCount || 0 }));
        if (asset.dimensions && asset.dimensions.width && asset.dimensions.height) {
          saDetail.prop(props, "core.detail.props.dimensions", t("core.detail.props.dimensionsValue", { w: asset.dimensions.width, h: asset.dimensions.height }));
        }

        var actions = saUtil.el("div", "sa-detail-actions");
        var previewBtn = saUtil.btn("preview", "eye", t("core.detail.preview"), { cls: "sa-btn sa-btn-primary sa-btn-span" });
        var canPreview = s.capabilities.preview && !!mode;
        previewBtn.disabled = !canPreview;
        previewBtn.title = mode ? t("core.detail.preview") : t("items.thumb.unavailable");   // 置灰的原因只与资源本身有关
        actions.appendChild(previewBtn);
        actions.appendChild(saUtil.btn("copy-name", "copy", t("core.detail.copyName")));
        if (s.scope.kind === "project") {
          var sessionBtn = saUtil.btn("scope-session", "message", t("core.detail.scopeSession"));
          sessionBtn.disabled = !s.capabilities.manualScope || !asset.sessionId;
          actions.appendChild(sessionBtn);
        } else if (s.scope.kind === "session") {
          var projectBtn = saUtil.btn("scope-project", "folder", t("core.detail.scopeProject"));
          projectBtn.disabled = !s.capabilities.manualScope;
          actions.appendChild(projectBtn);
        }
        /* 文件动作行（动作分册 §9）：能力位为真才渲染四个按钮（启用矩阵在 fileGate），不摆假按钮；
           能力位为假时只给一行说明，按 actionsReason 写具体原因。在途显示在途文案；changed 的内联确认也在这里 */
        if (s.capabilities.actions) {
          [["open", "open", "file-open"], ["reveal", "folder", "file-reveal"], ["export", "save", "file-export"], ["copyPath", "copy", "file-copypath"]]
            .forEach(function (row) {
              var gate = saActions.fileGate(asset, row[0]);
              var label = t(row[0] === "copyPath" ? "actions.copyPath" : "actions." + row[0]);
              var btn = saUtil.btn(row[2], row[1], label, { title: gate.title || label });
              if (gate.disabled || pend || ask) btn.disabled = true;
              if (ask) btn.setAttribute("title", t("actions.changed.question"));
              actions.appendChild(btn);
            });
          if (pend) {
            actions.appendChild(saUtil.el("div", "sa-detail-note", { text: t(pend === "export" ? "actions.pendingExport" : "actions.pending") }));
          }
          if (ask) {
            var askBox = saUtil.el("div", "sa-ask");
            askBox.appendChild(saUtil.el("div", "sa-ask-text", { text: t("actions.changed.question") }));
            var askRow = saUtil.el("div", "sa-ask-actions");
            askRow.appendChild(saUtil.btn("file-confirm", "check", t("actions.changed.confirm"), { cls: "sa-btn sa-btn-primary" }));
            askRow.appendChild(saUtil.btn("file-cancel", "", t("actions.changed.cancel")));
            askBox.appendChild(askRow);
            actions.appendChild(askBox);
          }
        } else {
          actions.appendChild(saUtil.el("div", "sa-detail-note", { text: saDetail.capNote(s) }));
        }

        var refs = saUtil.el("div", "sa-refs", { id: "sa-detail-refs" });
        saUtil.add(refs, saUtil.el("div", "sa-refs-title", { text: t("core.detail.refs") }), saUtil.el("div", "", { id: "sa-detail-reflist" }));

        saUtil.add(body, thumb, name, sub, props, actions, refs);
        saThumbs.attach(media, asset);
        /* 抽屉形态：焦点进入。详情先于框架区渲染，这一刻抽屉还是 hidden 的——隐藏着的节点 focus() 无效
           （真机取证：焦点停在条目上）。这里只记下意图，等框架区把抽屉显示出来后由 settleFocus 落定 */
        saDetail.enterFocus = s.width !== "wide" || saDetail.askFocus;
        if (refsChanged) saDetail.loadRefs();
        else saDetail.renderRefs();
      },
      /* 抽屉显示出来之后才把焦点移进去；期间选中已被取消或已是宽屏侧栏时不再移 */
      settleFocus: function () {
        if (!saDetail.enterFocus) return;
        saDetail.enterFocus = false;
        var s = saStore.state;
        var root = saSkeleton.el("sa-detail");
        var closeBtn = saSkeleton.el("sa-detail-close");
        /* 刚提出的问题（文件变了，要打开的是现在的文件）：焦点直接落到「打开现在的文件」——宽布局的详情栏一直可见，也走这里 */
        if (saDetail.askFocus) {
          saDetail.askFocus = false;
          var confirm = saSkeleton.root.querySelector('[data-sa-action="file-confirm"]');
          if (confirm && root && !root.hidden && confirm.isConnected !== false) { confirm.focus(); return; }
        }
        if (!s.selectedId || s.width === "wide" || !root || root.hidden || !closeBtn) return;
        closeBtn.focus();
      },
      /* 记下触发元素（选中前的焦点），关闭后焦点回去 */
      noteTrigger: function () {
        var active = saSkeleton.doc.activeElement;
        saDetail.trigger = active && active.getAttribute && active.hasAttribute("data-sa-id") ? active : null;
      },
      prop: function (dl, key, value) {
        var row = saUtil.el("div", "sa-prop");
        saUtil.add(row, saUtil.el("dt", "", { text: saI18n.t(key) }), saUtil.el("dd", "sa-num", { text: value }));
        dl.appendChild(row);
      },
      typeLabel: function (asset) {
        return saI18n.t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other"));
      },
      /* 能力位为假时动作区下方的说明：快照给了 actionsReason（零补丁 / 探测中 / 主桥够不着）就写具体原因，
         没给（旧扩展进程）才用「将在后续版本提供」这句 */
      capNote: function (s) {
        var reason = s.capabilities.actionsReason;
        var key = reason === "zero_patch" ? "actions.reason.zero_patch"
          : reason === "bridge_probing" ? "actions.reason.bridge_probing"
          : reason === "bridge_unavailable" ? "actions.reason.bridge" : "";
        return saI18n.t(key || "core.detail.actionsNote");
      },
      /* 引用列表首页：换选中项时重取（详情与引用各只有一条在途，后来的顶掉先来的） */
      loadRefs: function () {
        var s = saStore.state;
        var asset = saItems.find(s.selectedId);
        if (!asset) return Promise.resolve();
        var seq = ++saDetail.refsSeq;
        saDetail.refsSig = "";
        saStore.set({ references: { items: [], nextCursor: null, loading: true, error: "" } });
        return saApi.references(asset.assetId).then(function (r) {
          if (seq !== saDetail.refsSeq) return;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            /* 实例失效类错误并入 sync：失效后只点详情也能走到快照、按需转遮罩，
               不把错误码字符串挂在引用区就算完（§8 的统一清空路径接手后续） */
            if (r.code === "scope_unbound" || r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "denied") {
              saStore.set({ references: { items: [], nextCursor: null, loading: false, error: "" } });
              saActions.sync();
              return;
            }
            saStore.set({ references: { items: [], nextCursor: null, loading: false, error: r.code } });
            return;
          }
          saStore.set({ references: { items: Array.isArray(r.data.items) ? r.data.items : [],
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null, loading: false, error: "" } });
        });
      },
      loadMoreRefs: function () {
        var s = saStore.state;
        var asset = saItems.find(s.selectedId);
        if (!asset || !s.references.nextCursor || s.references.loading) return Promise.resolve();
        var seq = saDetail.refsSeq;
        saStore.set({ references: Object.assign({}, s.references, { loading: true }) });
        return saApi.references(asset.assetId, s.references.nextCursor).then(function (r) {
          if (seq !== saDetail.refsSeq) return;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            if (r.code === "scope_unbound" || r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "denied") {
              saStore.set({ references: { items: [], nextCursor: null, loading: false, error: "" } });
              saActions.sync();
              return;
            }
            saStore.set({ references: Object.assign({}, saStore.state.references, { loading: false }) });
            return;
          }
          var cur = saStore.state.references;
          saStore.set({ references: Object.assign({}, cur, {
            items: cur.items.concat(Array.isArray(r.data.items) ? r.data.items : []),
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null, loading: false }) });
        });
      },
      /* 「打开来源会话」（总纲 §7 的 assets_open_session；宿主事实 §8）：成功只提示（宿主自己接管跳转），
         宿主没有会话导航入口（navigation_unsupported）给专属句，其余错误按失败原因表 */
      openRefSession: function (refId) {
        if (typeof refId !== "string" || !refId) return;
        return saApi.openSession(refId).then(function (r) {
          if (r.ok) { saShell.toast(saI18n.t("actions.nav.ok")); return; }
          if (r.code === "navigation_unsupported") { saShell.toast(saI18n.t("actions.nav.unsupported")); return; }
          if (r.code === "cancelled") return;
          saShell.toast(saActions.failText(r.reason, r.code));
        });
      },
      renderRefs: function () {
        var s = saStore.state;
        var t = saI18n.t;
        var list = saSkeleton.el("sa-detail-reflist");
        var refs = s.references;
        if (!list || !saItems.find(s.selectedId)) return;
        var sig = [refs.items.length, saI18n.lang, refs.loading, refs.error, s.scope.kind].join("|");
        if (sig === saDetail.refsSig) return;
        saDetail.refsSig = sig;
        saUtil.clear(list);
        if (refs.loading && !refs.items.length) list.appendChild(saUtil.el("div", "sa-loading", { text: t("core.detail.loading") }));
        refs.items.forEach(function (ref) {
          if (!ref || typeof ref !== "object") return;
          var title = typeof ref.sessionTitle === "string" ? ref.sessionTitle : "";
          var meta = saUtil.fmtDate(ref.time, saI18n.lang);
          var clickable = s.scope.kind === "project" && s.capabilities.manualScope && typeof ref.sessionId === "string" && !!ref.sessionId;
          var row = saUtil.el(clickable ? "button" : "div", "sa-refrow", clickable
            ? { attrs: { type: "button", "data-sa-action": "scope-session", "data-sa-session": ref.sessionId, title: t("core.detail.ref.open") } }
            : {});
          var iconBox = saUtil.el("span", "sa-typeicon");
          iconBox.appendChild(saUtil.icon("message"));
          var text = saUtil.el("div");
          var nameLine = saUtil.el("span", "sa-refname sa-ellipsis", { text: title || t("items.timeline.untitled"), title: title });
          if (ref.inherited === true) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.inherited") }));
          if (ref.agentRole) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.agent") }));
          if (ref.archived === true) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.archived") }));
          saUtil.add(text, nameLine, saUtil.el("span", "sa-refmeta sa-ellipsis", { text: meta }));
          /* 「打开来源会话」：只要有 refId 就渲染，不设能力门（宿主有没有这个入口只有调用才知道）。
             图标按钮不占标题的省略空间；点击经 assets_open_session 跳转，失败按码提示（§16） */
          if (typeof ref.refId === "string" && ref.refId) {
            /* 引用行本身是 button：内层导航不能再用 button（嵌套非法），用 span 挂同一套 data-sa-action 委托 */
            var nav = saUtil.el("span", "sa-btn sa-btn-ghost");
            nav.setAttribute("data-sa-action", "refs-open-session");
            nav.setAttribute("data-sa-ref", ref.refId);
            nav.setAttribute("role", "button");
            nav.setAttribute("aria-label", t("actions.nav.open"));
            nav.setAttribute("title", t("actions.nav.open"));
            saUtil.add(nav, saUtil.icon("message"));
            saUtil.add(row, nav);
          }
          saUtil.add(row, iconBox, text, clickable ? saUtil.icon("right") : null);
          list.appendChild(row);
        });
        if (!refs.items.length && !refs.loading && refs.error) {
          list.appendChild(saUtil.el("div", "sa-loading", { text: t("core.detail.refsError") }));
        }
        if (refs.nextCursor) {
          var more = saUtil.btn("refs-more", "", t("core.detail.refsMore"), { cls: "sa-btn sa-btn-ghost sa-refs-more" });
          more.disabled = refs.loading;
          list.appendChild(more);
        }
      }
    };
    /* ---------- 缩略图管线（界面分册 §14）----------
       只有「图片、可用、有内容」的资源才有缩略图，其余一律占位。条目行挂载时 attach、卸载时 detach；
       调度器同一时刻最多 3 个在途（后挂载的先，可见优先）；结果按资源 id 记进内存缓存（LRU 至多 240 张，
       淘汰与 reset 时立刻 revokeObjectURL）。失败也记原因，同一页面生命周期内不重试。不落盘。 */
    var SA_THUMB_MAX_ACTIVE = 3;
    var SA_THUMB_CACHE_MAX = 240;
    var SA_THUMB_EDGE = 320;
    var SA_THUMB_SMALL_EDGE = 200;
    var SA_THUMB_BYTES = 128 * 1024;
    /* 工具回 too_large（原图超过缩略图源的上限，或超过像素上限）是「图片过大」；页面侧编码降级之后仍超 128 KiB
       （thumb_too_large）才是「缩略图过大」——两种原因各说各的（界面分册 §14；2026-12-06 真机上 19 MB 的原图挂着「缩略图过大」） */
    var SA_THUMB_REASON = { unsupported_mime: "items.thumb.unsupported", too_large: "items.thumb.imageTooLarge", thumb_too_large: "items.thumb.tooLarge",
      denied: "items.thumb.denied",
      timeout: "items.thumb.retry", unavailable: "items.thumb.retry", busy: "items.thumb.retry" };
    var saThumbs = {
      inited: false,
      queue: [],
      active: 0,
      cache: {},
      order: [],
      failed: {},
      boxes: [],
      token: 0,
      timer: null,

      init: function () { saThumbs.inited = true; },
      dispose: function () {
        saThumbs.reset();
        saThumbs.inited = false;
      },
      /* 谁有缩略图：type 图片、可用、有内容（mime 不设限——SVG 等由数据层回 unsupported_mime，页面照实给原因） */
      eligible: function (asset) {
        return !!asset && asset.type === "image" && asset.availability === "available" && !!asset.hasContent;
      },
      /* 登记一个缩略图位；同一个位重复登记先解绑旧的 */
      attach: function (box, asset) {
        saThumbs.detach(box);
        if (!box || !asset) return;
        var entry = { box: box, asset: asset, queued: false };
        saThumbs.boxes.push(entry);
        saThumbs.show(entry);
      },
      detach: function (box) {
        if (!box) return;
        saThumbs.boxes = saThumbs.boxes.filter(function (entry) { return entry.box !== box; });
        saThumbs.queue = saThumbs.queue.filter(function (entry) { return entry.box !== box; });
      },
      show: function (entry) {
        var id = entry.asset.assetId;
        if (!entry.asset) return;
        if (saItems.isUnavailable(entry.asset)) { saThumbs.placeholder(entry, "items.thumb.unavailable"); return; }   // 未知（引用核对前）走下面的常规占位
        if (Object.prototype.hasOwnProperty.call(saThumbs.cache, id)) saThumbs.paint(entry, saThumbs.cache[id]);
        else if (Object.prototype.hasOwnProperty.call(saThumbs.failed, id)) saThumbs.placeholder(entry, saThumbs.failed[id]);
        else if (!saThumbs.eligible(entry.asset)) saThumbs.placeholder(entry, "");
        else if (!entry.queued) {
          entry.queued = true;
          saThumbs.queue.push(entry);
          saThumbs.schedule();
        }
      },
      schedule: function () {
        if (saThumbs.timer != null) return;
        saThumbs.timer = saUtil.arm(saThumbs.pump, 16);   // 攒一拍再发：同一帧里挂载的行一起排队，可见优先才排得准
      },
      pump: function () {
        saThumbs.timer = null;
        while (saThumbs.active < SA_THUMB_MAX_ACTIVE && saThumbs.queue.length) {
          var entry = saThumbs.queue.pop();
          entry.queued = false;
          if (saThumbs.boxes.indexOf(entry) < 0) continue;   // 行已卸载：排队中的取消
          saThumbs.load(entry);
        }
      },
      load: function (entry) {
        var token = saThumbs.token;
        var id = entry.asset.assetId;
        saThumbs.active += 1;
        saApi.thumbnail(id).then(function (r) {
          saThumbs.active -= 1;
          saThumbs.pump();
          if (!r.ok) {
            if (r.code === "cancelled" || token !== saThumbs.token) return;
            saThumbs.fail(id, r.code);
            return;
          }
          /* 失败应答不走 error 通道而是 {state: "<错误码>"}：这里不查 state 就会拿 undefined 去解码 */
          var d = r.data;
          if (!d || d.state !== "ok") {
            if (token === saThumbs.token) saThumbs.fail(id, d && typeof d.state === "string" && d.state ? d.state : "unavailable");
            return;
          }
          if (token !== saThumbs.token) return;
          saThumbs.decode(d).then(function (url) {
            if (token !== saThumbs.token) { URL.revokeObjectURL(url); return; }
            saThumbs.remember(id, url);
            saThumbs.repaint(id);
          }, function (reason) {
            if (token !== saThumbs.token) return;
            saThumbs.fail(id, reason);
          });
        });
      },
      /* base64 → 位图 → Canvas 缩到长边 320 → WebP 0.85（超 128 KiB 降 0.6，仍超缩到长边 200；再超判过大）→ 对象地址 */
      decode: function (data) {
        var bytes = saUtil.b64ToBytes(data.data);
        if (!bytes) return Promise.reject("unavailable");   // base64 不合法（契约外）：按「暂不可用」占位
        return saThumbs.bitmap(saUtil.bytesToBlob(bytes, data.mime)).then(function (source) {
          function scaled(edge) {
            var canvas = document.createElement("canvas");
            var ratio = Math.min(1, edge / Math.max(source.width, source.height));
            canvas.width = Math.max(1, Math.round(source.width * ratio));
            canvas.height = Math.max(1, Math.round(source.height * ratio));
            var context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
            if (!context) throw "unavailable";
            context.drawImage(source.image || source, 0, 0, canvas.width, canvas.height);
            return canvas;
          }
          function encode(canvas, quality) {
            return saThumbs.toBlob(canvas, "image/webp", quality).then(function (blob) {
              if (blob && blob.size > SA_THUMB_BYTES && quality > 0.6) return saThumbs.toBlob(canvas, "image/webp", 0.6);
              return blob;
            });
          }
          function finish(blob) {
            if (source.close) { try { source.close(); } catch (e) { /* ignore */ } }
            if (!blob) throw "unavailable";
            if (blob.size > SA_THUMB_BYTES) throw "thumb_too_large";
            return URL.createObjectURL(blob);
          }
          return encode(scaled(SA_THUMB_EDGE), 0.85).then(function (blob) {
            return blob && blob.size > SA_THUMB_BYTES ? encode(scaled(SA_THUMB_SMALL_EDGE), 0.6) : blob;
          }).then(finish, function () { if (source.close) { try { source.close(); } catch (e) { /* ignore */ } } throw "unavailable"; });
        });
      },
      /* 位图：优先 createImageBitmap；不可用时退回 Image 加临时对象地址 */
      bitmap: function (blob) {
        if (typeof createImageBitmap === "function") return createImageBitmap(blob);
        return new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(blob);
          var img = new Image();
          img.onload = function () { resolve({ width: img.naturalWidth, height: img.naturalHeight, image: img, close: function () { URL.revokeObjectURL(url); } }); };
            img.onerror = function () { URL.revokeObjectURL(url); reject("undecodable"); };   // 数据层只发四种位图的字节：解不开就是解不开
          img.src = url;
        });
      },
      toBlob: function (canvas, type, quality) {
        return new Promise(function (resolve) {
          if (typeof canvas.toBlob !== "function") { resolve(null); return; }
          canvas.toBlob(function (blob) { resolve(blob || null); }, type, quality);
        });
      },
      remember: function (id, url) {
        var at = saThumbs.order.indexOf(id);
        if (at >= 0) saThumbs.order.splice(at, 1);   // 重新命中就挪到队尾（LRU 而不是 FIFO）
        else if (saThumbs.cache[id] && saThumbs.cache[id] !== url) saThumbs.revoke(id);
        saThumbs.order.push(id);
        saThumbs.cache[id] = url;
        saThumbs.evict();
      },
      /* LRU：淘汰最旧且当前没有挂载在页面上的地址；全部在挂载中就允许临时超过上限 */
      evict: function () {
        var shown = {};
        saThumbs.boxes.forEach(function (entry) { shown[entry.asset.assetId] = true; });
        while (saThumbs.order.length > SA_THUMB_CACHE_MAX) {
          var index = -1;
          for (var i = 0; i < saThumbs.order.length; i += 1) {
            if (!shown[saThumbs.order[i]]) { index = i; break; }
          }
          if (index < 0) return;
          var evicted = saThumbs.order.splice(index, 1)[0];
          saThumbs.revoke(evicted);
        }
      },
      revoke: function (id) {
        var url = saThumbs.cache[id];
        delete saThumbs.cache[id];
        if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }
      },
      /* 原因只认工具回包的错误码：已知的转成文案键；artifact_missing 文案同「原文件不可用」；
         其余（解码器抛的是 DOMException，不是字符串码；或契约外的码）一律是「无法解码」——
         文件在、状态列写「可用」的卡片不能挂「原文件不可用」（2026-12-06 真机取证） */
      fail: function (id, code) {
        saThumbs.failed[id] = SA_THUMB_REASON[code] || (code === "artifact_missing" ? "items.thumb.unavailable" : "items.thumb.undecodable");
        saThumbs.repaint(id);
      },
      repaint: function (id) {
        saThumbs.boxes.forEach(function (entry) {
          if (entry.asset.assetId !== id) return;
          if (Object.prototype.hasOwnProperty.call(saThumbs.cache, id)) saThumbs.paint(entry, saThumbs.cache[id]);
          else saThumbs.placeholder(entry, saThumbs.failed[id]);
        });
      },
      paint: function (entry, url) {
        var box = entry.box;
        saUtil.clear(box);
        box.className = "sa-thumb-media";
        var img = saUtil.el("img", "sa-thumb-img");
        img.setAttribute("alt", "");
        img.setAttribute("decoding", "async");
        img.setAttribute("src", url);   // 只可能是本页用工具回包字节建出的 blob: 对象地址
        box.appendChild(img);
      },
      /* 占位：没有原因时是类型图标 + 扩展名；有原因（不可用、失败）时是警示图标 + 原因文字 */
      placeholder: function (entry, reasonKey) {
        var box = entry.box;
        var note = reasonKey ? saI18n.t(reasonKey) : "";
        if (!note) { saItems.fileArt(box, saUtil.fileArt(entry.asset)); return; }
        saUtil.clear(box);
        box.className = "sa-thumb-media sa-fileart";
        var warn = saUtil.icon("alert", "sa-icon-lg");
        warn.style.setProperty("color", "var(--sa-warning)");
        saUtil.add(box, warn, saUtil.el("span", "sa-fileart-note", { text: note }));
      },
      /* 换绑、清空、关闭：队列与缓存全清，在途结果一律丢弃 */
      reset: function () {
        saThumbs.token += 1;
        if (saThumbs.timer != null) { clearTimeout(saThumbs.timer); saThumbs.timer = null; }
        saThumbs.queue = [];
        saThumbs.boxes = [];
        saThumbs.failed = {};
        saThumbs.order.slice().forEach(saThumbs.revoke);
        saThumbs.order = [];
      },
      stats: function () {
        return { active: saThumbs.active, queued: saThumbs.queue.length, cached: saThumbs.order.length, failed: Object.keys(saThumbs.failed).length };
      }
    };
    /* ---------- 预览浮层（界面分册 §15）----------
       图片：工具回包字节 → 对象地址 → img（同一时刻只保留一个对象地址，切换或关闭即回收）；
       文本：只经 textContent 写进 pre，HTML / Markdown / SVG 源码只作纯文本；其余类型给文件属性。
       不可用资源不能打开预览。打开时记下触发元素，关闭后焦点回去；打开期间 Tab 在浮层内循环。 */
    var SA_LB_MIN = 0.5;
    var SA_LB_MAX = 3;
    var SA_LB_LINES = 100;
    var SA_LB_COLS = 200;
    var SA_LB_CSV_COLS = 20;
    var SA_LB_REASON = { artifact_missing: 1, local_missing: 1, denied: 1, changed: 1, unsupported_mime: 1, too_large: 1, busy: 1,
      timeout: 1, stale_generation: 1, scope_mismatch: 1, schema_unsupported: 1 };
    /* 浮层工具栏的文件动作（动作分册 §9）：钩子名 → 动作键 */
    var SA_LB_FILE = { "file-open": "open", "file-reveal": "reveal", "file-export": "export", "file-copypath": "copyPath" };
    var saLightbox = {
      inited: false,
      shown: false,
      unsubs: [],
      asset: null,
      trigger: null,
      seq: 0,
      url: null,
      data: null,
      mode: "",
      zoom: 1,
      fit: 1,
      natural: { w: 0, h: 0 },
      drag: null,

      init: function () {
        if (saLightbox.inited) return;
        saLightbox.inited = true;
        var root = saSkeleton.el("sa-lightbox");
        var body = saSkeleton.el("sa-lb-body");
        saLightbox.unsubs.push(saUtil.on(root, "click", saLightbox.onClick));
        saLightbox.unsubs.push(saUtil.on(root, "keydown", saLightbox.onKey));
        saLightbox.unsubs.push(saUtil.on(root, "focusout", saLightbox.onFocusOut));
        saLightbox.unsubs.push(saUtil.on(body, "wheel", saLightbox.onWheel, { passive: false }));
        saLightbox.unsubs.push(saUtil.on(body, "pointerdown", saLightbox.onPointerDown));
        saLightbox.unsubs.push(saUtil.on(body, "pointermove", saLightbox.onPointerMove));
        saLightbox.unsubs.push(saUtil.on(body, "pointerup", saLightbox.onPointerUp));
        saLightbox.unsubs.push(saUtil.on(body, "pointercancel", saLightbox.onPointerUp));
        saLightbox.unsubs.push(saStore.subscribe(saLightbox.onStore));
        saLightbox.texts();
      },
      dispose: function () {
        saLightbox.close();
        saLightbox.unsubs.splice(0).forEach(function (off) { off(); });
        saLightbox.inited = false;
      },
      onStore: function (state, changed) {
        /* 文件动作的在途状态 / 能力位变化：工具栏的显隐与启用跟着走（动作分册 §9） */
        if (changed.fileActions || changed.capabilities) saLightbox.actionBar();
        if (!changed.locale) return;
        saLightbox.texts();
        /* 语言切换即时重渲染浮层里的文案：文本与属性视图按已拿到的回包重画，不重新调工具 */
        if (!saLightbox.shown || !saLightbox.asset) return;
        if (saLightbox.mode === "text" && saLightbox.data) saLightbox.textView(saLightbox.data, saLightbox.asset);
        else if (saLightbox.mode === "metadata") saLightbox.metaView(saLightbox.asset);
      },
      texts: function () {
        var t = saI18n.t;
        saShell.labeled("sa-lightbox", t("preview.title"));
        saShell.labeled("sa-lb-close", t("preview.close"), t("preview.close"));
        saShell.labeled("sa-lb-prev", t("preview.prev"), t("preview.prev"));
        saShell.labeled("sa-lb-next", t("preview.next"), t("preview.next"));
        saShell.labeled("sa-lb-zoom-in", t("preview.zoomIn"), t("preview.zoomIn"));
        saShell.labeled("sa-lb-zoom-out", t("preview.zoomOut"), t("preview.zoomOut"));
        saShell.labeled("sa-lb-fit", t("preview.fit"), t("preview.fit"));
        saShell.labeled("sa-lb-copy", t("preview.copyName"), t("preview.copyName"));
        saShell.text("sa-lb-fit-label", t("preview.fit"));
        saShell.text("sa-lb-copy-label", t("preview.copyName"));
        if (saLightbox.shown) saLightbox.header();
        saLightbox.actionBar();
      },
      /* 文件动作工具栏（动作分册 §9）：能力位为真且浮层里有资源时才显示，不摆假按钮；
         启用矩阵与详情栏同源（saActions.fileGate）；「文件变了」的问题压着这份资源时四按钮全禁用、
         title 用问题句（与详情栏动作区一致）；另存为待定期间该按钮位置显示专属文案 */
      actionBar: function () {
        var bar = saSkeleton.el("sa-lb-fileactions");
        var asset = saLightbox.asset;
        var s = saStore.state;
        var show = !!(bar && s && s.capabilities.actions && asset && saLightbox.shown);
        saShell.hidden(bar, !show);
        if (!show) return;
        var ask = s.fileActions.ask && s.fileActions.ask.assetId === asset.assetId ? s.fileActions.ask : null;
        [["sa-lb-open", "open"], ["sa-lb-reveal", "reveal"], ["sa-lb-export", "export"], ["sa-lb-copypath", "copyPath"]]
          .forEach(function (row) {
            var btn = saSkeleton.el(row[0]);
            if (!btn) return;
            var gate = saActions.fileGate(asset, row[1]);
            var label = saI18n.t(row[1] === "copyPath" ? "actions.copyPath" : "actions." + row[1]);
            btn.disabled = gate.disabled || !!ask;
            var title = ask ? saI18n.t("actions.changed.question") : (gate.disabled ? gate.title : label);
            saShell.attr(btn, "title", title);
            saShell.labeled(btn.id, label, title);
          });
        var pend = s.fileActions.pending[asset.assetId];
        saShell.text("sa-lb-export-label", saI18n.t(pend && pend.action === "export" ? "actions.pendingExport" : "actions.export"));
      },
      isOpen: function () { return saLightbox.shown; },

      open: function (asset, trigger) {
        if (!asset || !saUtil.previewMode(asset)) return;   // 不可用的资源不能打开预览（入口已给原因，这里兜底）
        saLightbox.trigger = trigger || null;
        saLightbox.shown = true;
        saSkeleton.el("sa-lightbox").hidden = false;
        saStore.set({ helpOpen: false });
        saLightbox.show(asset);
        saLightbox.actionBar();
        var close = saSkeleton.el("sa-lb-close");
        if (close) close.focus();
      },
      /* 关闭后焦点回去的落点，关闭时才定（浮层开着的时候触发元素可能已被重画掉）：触发元素本身；
         它聚焦不了（详情缩略图是个 div）或已不在页面里时，退到详情关闭按钮，再退到选中的条目——
         真机上焦点掉到 body 的话，键盘用户要重新 Tab 一整圈 */
      landing: function (trigger, asset) {
        var out = [];
        var detail = saSkeleton.el("sa-detail");
        var close = saSkeleton.el("sa-detail-close");
        var nodes = saSkeleton.root.querySelectorAll("[data-sa-id]");
        var id = asset ? asset.assetId : "";
        for (var i = 0; i < nodes.length; i += 1) {
          if (id && nodes[i].getAttribute("data-sa-id") === id && nodes[i].getAttribute("aria-selected") === "true") out.push(nodes[i]);
        }
        if (detail && !detail.hidden && close) out.unshift(close);
        if (trigger) out.unshift(trigger);
        for (var j = 0; j < out.length; j += 1) if (saLightbox.canFocus(out[j])) return out[j];
        return null;
      },
      canFocus: function (node) {
        if (!node || node.disabled === true || node.isConnected === false) return false;
        for (var cur = node; cur; cur = cur.parentNode) {
          if (cur.hidden === true) return false;
          if (cur === saSkeleton.el("sa-lightbox")) return false;   // 浮层自己里面的按钮不能当落点
        }
        var tag = String(node.tagName || "").toUpperCase();
        return tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "A" || node.hasAttribute("tabindex");
      },
      close: function () {
        if (!saLightbox.shown) return;
        saLightbox.shown = false;
        saLightbox.seq += 1;
        saLightbox.release();
        saLightbox.data = null;
        saLightbox.drag = null;
        var root = saSkeleton.el("sa-lightbox");
        if (root) root.hidden = true;
        var target = saLightbox.landing(saLightbox.trigger, saLightbox.asset);
        saLightbox.trigger = null;
        if (target) { try { target.focus(); } catch (e) { /* ignore */ } }
      },
      release: function () {
        if (saLightbox.url) { try { URL.revokeObjectURL(saLightbox.url); } catch (e) { /* ignore */ } }
        saLightbox.url = null;
      },
      /* 当前已加载条目里可预览的那些（前后切换只在它们之间移动） */
      previewables: function () {
        return saStore.state.items.filter(function (asset) { return !!saUtil.previewMode(asset); });
      },
      show: function (asset) {
        var seq = ++saLightbox.seq;
        saLightbox.asset = asset;
        saLightbox.release();
        saLightbox.data = null;
        saLightbox.mode = saUtil.previewMode(asset);
        saLightbox.zoom = 1;
        saLightbox.drag = null;
        saLightbox.header();
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        body.scrollTop = 0;
        body.scrollLeft = 0;
        saLightbox.controls();
        if (!saLightbox.mode) { saLightbox.status("error", "preview.reason.default"); return; }
        if (saLightbox.mode === "metadata") { saLightbox.metaView(asset); return; }
        saLightbox.status("", "preview.loading");
        saApi.preview(asset.assetId, saLightbox.mode).then(function (r) {
          if (seq !== saLightbox.seq) return;   // 已切换或关闭：回包丢弃
          if (!r.ok) {
            if (r.code === "cancelled") return;
            saLightbox.status("error", "preview.reason." + (SA_LB_REASON[r.code] ? r.code : "default"));
            return;
          }
          /* 失败应答不走 error 通道而是 {state: "<错误码>"}：不查 state 会拿 undefined 当内容展示 */
          var d = r.data;
          if (!d || d.state !== "ok") {
            saLightbox.status("error", "preview.reason." + (d && typeof d.state === "string" && SA_LB_REASON[d.state] ? d.state : "default"));
            return;
          }
          saLightbox.data = d;
          if (saLightbox.mode === "image") saLightbox.imageView(d);
          else saLightbox.textView(d, asset);
        });
      },
      header: function () {
        var asset = saLightbox.asset;
        if (!asset) return;
        var list = saLightbox.previewables();
        var at = list.indexOf(asset);
        saShell.text("sa-lb-name", asset.name);
        var name = saSkeleton.el("sa-lb-name");
        if (name) name.setAttribute("title", asset.name);
        var parts = [saI18n.t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other")),
          saI18n.t("core.source." + (asset.source || "unknown")), saUtil.fmtSize(asset.sizeBytes)];
        if (at >= 0) parts.push(saI18n.t("preview.position", { n: at + 1, total: list.length }));
        saShell.text("sa-lb-sub", parts.join(" · "));
      },
      controls: function () {
        var list = saLightbox.previewables();
        var at = list.indexOf(saLightbox.asset);
        var image = saLightbox.mode === "image" && !!saLightbox.url;
        var prev = saSkeleton.el("sa-lb-prev");
        var next = saSkeleton.el("sa-lb-next");
        var zoomIn = saSkeleton.el("sa-lb-zoom-in");
        var zoomOut = saSkeleton.el("sa-lb-zoom-out");
        var fit = saSkeleton.el("sa-lb-fit");
        if (prev) prev.disabled = at <= 0;
        if (next) next.disabled = at < 0 || at >= list.length - 1;
        if (zoomIn) zoomIn.disabled = !image || saLightbox.zoom >= SA_LB_MAX;
        if (zoomOut) zoomOut.disabled = !image || saLightbox.zoom <= SA_LB_MIN;
        if (fit) fit.disabled = !image;
        saShell.text("sa-lb-zoom", image ? Math.round(saLightbox.zoom * 100) + "%" : "");
      },
      /* 状态提示（加载中 / 失败）：icon 为空时是转圈 */
      status: function (cls, key) {
        saLightbox.data = null;
        var node = saUtil.el("div", "sa-lb-status" + (cls ? " " + cls : ""));
        var icon = saUtil.icon(cls === "error" ? "alert" : "refresh");
        if (cls !== "error") icon.classList.add("sa-lb-spin");
        saUtil.add(node, icon, saUtil.el("div", "", { text: saI18n.t(key) }));
        if (cls === "error") saUtil.add(node, saUtil.btn("lb-retry", "", saI18n.t("preview.retry")));
        saUtil.clear(saSkeleton.el("sa-lb-body"));
        saSkeleton.el("sa-lb-body").appendChild(node);
        saLightbox.controls();   // 没有图就没有缩放：解码失败时地址已回收，工具栏跟着置灰（2026-12-06 真机取证：按钮看着能点，点了没反应）
        saLightbox.holdFocus();  // 「重试」正聚焦时被换掉：焦点别跟着掉出去
      },
      /* 焦点圈：浮层开着时焦点不出浮层。浮层的键盘都在浮层根上监听，焦点一出去 Esc、方向键就全失灵，而鼠标把焦点弄丢
         有三条路（2026-12-06 真机取证，后台窗口与焦点仿真两种模式下一致）：点置灰的按钮、点标题这类不可聚焦的地方、
         点「重试」（按钮随即被移除）——三条路都让焦点落到 body。Tab 键的循环只管键盘挪动，管不到鼠标。所以浮层根上再听
         focusout：焦点要落到浮层外面（relatedTarget 不在浮层里，或是空）就拉回来——先回刚失去焦点的那个元素（它已被移除、
         置灰或藏起来时聚焦不上），不行就落到内容区。只在本页面仍有焦点时拉：焦点是去了宿主的别的文档（点了视图外面）
         时不拦。浮层关闭时主动把焦点送回触发元素，那时浮层已经不算开着，不拦 */
      onFocusOut: function (ev) {
        if (!saLightbox.shown || !saSkeleton.doc.hasFocus()) return;
        var root = saSkeleton.el("sa-lightbox");
        var next = ev ? ev.relatedTarget : null;
        if (next && root.contains(next)) return;
        var from = ev ? ev.target : null;
        if (from && typeof from.focus === "function") from.focus();
        saLightbox.holdFocus();
      },
      /* 浮层开着而焦点不在浮层里：落到内容区（两个调用方都只在浮层开着时调） */
      holdFocus: function () {
        if (!saSkeleton.doc.hasFocus()) return;
        var root = saSkeleton.el("sa-lightbox");
        var active = saSkeleton.doc.activeElement;
        if (active && root.contains(active)) return;
        var body = saSkeleton.el("sa-lb-body");
        if (body) body.focus();
      },
      note: function (text) {
        if (!text) return null;
        return saUtil.el("div", "sa-lb-note", { text: text });
      },
      imageView: function (data) {
        var bytes = saUtil.b64ToBytes(data.data);
        if (!bytes) { saLightbox.status("error", "preview.reason.undecodable"); return; }   // base64 不合法（契约外）：按解不开处理
        var blob = saUtil.bytesToBlob(bytes, data.mime);
        var url = URL.createObjectURL(blob);
        var seq = saLightbox.seq;
        saLightbox.url = url;
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var stage = saUtil.el("div", "sa-lb-stage");
        var img = saUtil.el("img", "sa-preview-img");
        img.setAttribute("alt", saLightbox.asset.name);
        img.setAttribute("decoding", "async");
        img.addEventListener("load", function () {
          if (seq !== saLightbox.seq || saLightbox.url !== url) return;
          saLightbox.natural = { w: img.naturalWidth || data.width || 1, h: img.naturalHeight || data.height || 1 };
          saLightbox.applyZoom();
          saLightbox.probe(img, url, seq);
        });
        img.addEventListener("error", function () {
          if (seq !== saLightbox.seq) return;
          saLightbox.release();
          saLightbox.status("error", "preview.reason.undecodable");   // 回包是工具核过魔数的字节：解不开是内容问题，原文件在
        });
        img.setAttribute("src", url);   // 只可能是本页用工具回包字节建出的 blob: 对象地址
        stage.appendChild(img);
        body.appendChild(stage);
        var box = body.getBoundingClientRect ? body.getBoundingClientRect() : { width: 0, height: 0 };
        saLightbox.natural = { w: data.width || 1, h: data.height || 1 };
        saLightbox.fitScale(box.width, box.height);
        saLightbox.applyZoom();
        saLightbox.controls();
      },
      /* 解码探针：只认 img 的 error 不够。Chromium 对「文件头完好、数据坏」的位图照样给 <img> 派发 load（naturalWidth 取自
         文件头），不派发 error，img.decode() 则一直不结算——2026-12-06 真机取证：这种图的预览是一片空白、缩放工具栏照常可用。
         同一份字节 createImageBitmap 是拒绝的（InvalidStateError）。所以 load 之后再拿这张已解码的图铸一次位图：解不开就拒绝，
         不会把字节重新解码一遍；铸出来的位图随手关掉。宿主没有 createImageBitmap 时不探（维持只认 error） */
      probe: function (img, url, seq) {
        if (typeof createImageBitmap !== "function") return;
        createImageBitmap(img).then(function (bitmap) {
          if (bitmap && typeof bitmap.close === "function") bitmap.close();
        }, function () {
          if (seq !== saLightbox.seq || saLightbox.url !== url) return;
          saLightbox.release();
          saLightbox.status("error", "preview.reason.undecodable");
        });
      },
      /* 适应窗口的基准比例：1 倍 = 适应窗口（留边距，且不放大原图） */
      fitScale: function (width, height) {
        var w = Number(width) || 0;
        var h = Number(height) || 0;
        if (!w || !h || !saLightbox.natural.w || !saLightbox.natural.h) { saLightbox.fit = 1; return; }
        saLightbox.fit = Math.min((w - 32) / saLightbox.natural.w, (h - 32) / saLightbox.natural.h, 1);
        if (!(saLightbox.fit > 0)) saLightbox.fit = 1;
      },
      applyZoom: function () {
        var body = saSkeleton.el("sa-lb-body");
        var img = body.querySelector(".sa-preview-img");
        if (!img) return;
        var rect = body.getBoundingClientRect ? body.getBoundingClientRect() : { width: body.clientWidth || 0, height: body.clientHeight || 0 };
        saLightbox.fitScale(rect.width || body.clientWidth || 0, rect.height || body.clientHeight || 0);
        var scale = saLightbox.fit * saLightbox.zoom;
        img.style.setProperty("width", Math.round(saLightbox.natural.w * scale) + "px");
        img.style.setProperty("height", Math.round(saLightbox.natural.h * scale) + "px");
        saLightbox.controls();
      },
      setZoom: function (value) {
        if (saLightbox.mode !== "image" || !saLightbox.url) return;
        var next = saUtil.clamp(Math.round(value * 100) / 100, SA_LB_MIN, SA_LB_MAX);
        if (next === saLightbox.zoom) return;
        saLightbox.zoom = next;
        saLightbox.applyZoom();
      },
      /* 文本：只经 textContent 写入；显示截到前 100 行、每行前 200 列（CSV 是逗号分隔字段，另截到 20 列），
         截了哪一样就说明哪一样 */
      textView: function (data, asset) {
        var raw = typeof data.text === "string" ? data.text : "";
        var csv = !!asset && asset.type === "spreadsheet";
        var lines = raw.split("\n");
        var cutLines = lines.length > SA_LB_LINES;
        var cutCols = false;
        function cut(line) {
          if (csv) {
            var fields = line.split(",");
            if (fields.length > SA_LB_CSV_COLS) { cutCols = true; return fields.slice(0, SA_LB_CSV_COLS).join(","); }
            return line;
          }
          if (line.length > SA_LB_COLS) { cutCols = true; return line.slice(0, SA_LB_COLS); }
          return line;
        }
        var shown = lines.slice(0, SA_LB_LINES).map(cut);
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var pre = saUtil.el("pre", "sa-preview-text");
        pre.textContent = shown.join("\n");   // 纯文本：HTML / Markdown / SVG 源码绝不渲染
        var notes = [];
        if (cutLines) notes.push(saI18n.t("preview.text.lines"));
        if (cutCols) notes.push(saI18n.t("preview.text.cols", { n: csv ? SA_LB_CSV_COLS : SA_LB_COLS }));
        if (data.truncated === true) notes.push(saI18n.t("preview.text.bytes"));
        saUtil.add(body, notes.length ? saLightbox.note(notes.join(" · ")) : null, pre);
      },
      metaView: function (asset) {
        var t = saI18n.t;
        var art = saUtil.fileArt(asset);
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var box = saUtil.el("div", "sa-lb-meta " + art.tone);
        var icon = saUtil.icon(art.icon);
        icon.classList.add("sa-icon-lg");
        var props = saUtil.el("dl", "sa-lb-props");
        function prop(key, value) {
          var row = saUtil.el("div", "sa-prop");
          saUtil.add(row, saUtil.el("dt", "", { text: t(key) }), saUtil.el("dd", "sa-num", { text: value }));
          props.appendChild(row);
        }
        prop("preview.meta.type", t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other")));
        if (asset.mime) prop("preview.meta.mime", asset.mime);
        prop("preview.meta.size", saUtil.fmtSize(asset.sizeBytes));
        if (asset.dimensions && asset.dimensions.width) prop("preview.meta.dimensions", t("core.detail.props.dimensionsValue", { w: asset.dimensions.width, h: asset.dimensions.height }));
        saUtil.add(box, icon, saUtil.el("div", "", { text: t("preview.meta.title") }), saUtil.el("div", "", { text: t("preview.meta.text") }), props);
        body.appendChild(box);
      },
      /* 前后切换：只在当前已加载条目里可预览的那些之间移动 */
      navigate: function (delta) {
        var list = saLightbox.previewables();
        var at = list.indexOf(saLightbox.asset);
        var next = at + delta;
        if (next < 0 || next >= list.length) return;
        saLightbox.show(list[next]);
      },

      /* ---------- 浮层内的交互 ---------- */
      onClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-lightbox") { saLightbox.close(); return; }   // 点遮罩关闭
        var node = target.closest("[data-sa-action]");
        var action = node ? node.getAttribute("data-sa-action") : "";
        if (action === "lb-close") saLightbox.close();
        else if (action === "lb-prev") saLightbox.navigate(-1);
        else if (action === "lb-next") saLightbox.navigate(1);
        else if (action === "lb-zoom-in") saLightbox.setZoom(saLightbox.zoom + 0.25);
        else if (action === "lb-zoom-out") saLightbox.setZoom(saLightbox.zoom - 0.25);
        else if (action === "lb-fit") saLightbox.setZoom(1);
        else if (action === "lb-copy" && saLightbox.asset) saShell.copyName(saLightbox.asset.name);
        else if (action === "lb-retry" && saLightbox.asset) saLightbox.show(saLightbox.asset);
        else if (SA_LB_FILE[action]) {   // 文件动作工具栏：同一启用矩阵，置灰的按钮不响应
          if (!node.disabled) saActions.runFile(SA_LB_FILE[action], saLightbox.asset);
        }
      },
      onWheel: function (ev) {
        if (saLightbox.mode !== "image" || !saLightbox.url) return;
        if (ev.preventDefault) ev.preventDefault();
        saLightbox.setZoom(saLightbox.zoom + (ev.deltaY < 0 ? 0.1 : -0.1));   // 滚轮步进 0.1
      },
      onPointerDown: function (ev) {
        if (saLightbox.mode !== "image" || saLightbox.zoom <= 1) return;
        var target = ev.target;
        var body = saSkeleton.el("sa-lb-body");
        if (!target || !body || !body.contains(target)) return;
        var img = body.querySelector(".sa-preview-img");
        if (!img) return;
        saLightbox.drag = { x: ev.clientX, y: ev.clientY, left: body.scrollLeft, top: body.scrollTop };
        img.classList.add("sa-dragging");
        if (img.setPointerCapture) { try { img.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ } }   // 指针捕获
        if (ev.preventDefault) ev.preventDefault();
      },
      onPointerMove: function (ev) {
        var drag = saLightbox.drag;
        if (!drag) return;
        var body = saSkeleton.el("sa-lb-body");
        body.scrollLeft = drag.left - (ev.clientX - drag.x);   // 大于 1 倍时按住拖拽平移
        body.scrollTop = drag.top - (ev.clientY - drag.y);
      },
      onPointerUp: function () {
        var body = saSkeleton.el("sa-lb-body");
        var img = body && body.querySelector ? body.querySelector(".sa-preview-img") : null;
        if (img) img.classList.remove("sa-dragging");
        saLightbox.drag = null;
      },
      onKey: function (ev) {
        var key = ev.key;
        if (key === "Escape") { saLightbox.close(); if (ev.preventDefault) ev.preventDefault(); return; }
        if (key === "Tab") { saLightbox.trap(ev); return; }
        if (key === "ArrowLeft") saLightbox.navigate(-1);
        else if (key === "ArrowRight") saLightbox.navigate(1);
        else if (key === "+" || key === "=") saLightbox.setZoom(saLightbox.zoom + 0.25);
        else if (key === "-") saLightbox.setZoom(saLightbox.zoom - 0.25);
        else if (key === "0") saLightbox.setZoom(1);
        else return;
        if (ev.preventDefault) ev.preventDefault();
      },
      /* 焦点陷阱：Tab 在浮层内循环 */
      trap: function (ev) {
        var root = saSkeleton.el("sa-lightbox");
        var nodes = root.querySelectorAll("button, [tabindex]");
        var list = [];
        for (var i = 0; i < nodes.length; i += 1) if (!nodes[i].disabled && !nodes[i].hidden) list.push(nodes[i]);
        if (!list.length) return;
        var at = list.indexOf(saSkeleton.doc.activeElement);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        if (next !== at || at === -1) {
          list[next].focus();
          if (ev.preventDefault) ev.preventDefault();
        }
      }
    };
    /* ---------- 启动（界面分册 §3、§6、§9）：全部副作用只在这个分片里 ----------
       顺序：应用宿主主题与语言 → 建骨架 → 各模块 init（各挂各的监听、各订阅各的状态）→ 接宿主通知 → 就绪后取数。
       宿主没有给出视图工具接口（宿主过旧、或不是在宿主里打开）：按「不支持」显示，不猜任何数据。 */
    var saBoot = {
      done: false,
      unsubs: [],
      /* 宿主桥上现读上下文。真机里 window.zcode.hostContext 是活的取值器，订阅回调不带参数
         （宿主事实分册 §11）：上下文只能从桥上读，回调的入参一律不采信 */
      contextNow: function (bridge) {
        var b = bridge || (typeof window !== "undefined" ? window.zcode : null);
        var ctx = b ? b.hostContext : null;
        return ctx && typeof ctx === "object" ? ctx : null;
      },
      /* 宿主下发的标准样式变量写到根元素上（至多 200 个 -- 开头的短字符串键），主题与语言跟着 hostContext 走。
         没拿到上下文时主题与语言保持现状（缺省深色、中文），不猜 */
      applyHostContext: function (ctx) {
        var theme = "";
        var locale = "";
        if (ctx && typeof ctx === "object") {
          theme = ctx.theme === "dark" ? "dark" : "light";
          locale = typeof ctx.locale === "string" ? ctx.locale : "";
          var styles = ctx.styles;
          var variables = styles ? styles.variables : null;
          if (variables && typeof variables === "object") {
            var count = 0;
            Object.keys(variables).forEach(function (name) {
              if (count >= 200 || name.indexOf("--") !== 0 || typeof variables[name] !== "string" || variables[name].length > 1024) return;
              document.documentElement.style.setProperty(name, variables[name]);
              count += 1;
            });
          }
        }
        saI18n.setLang(locale);
        if (theme) document.documentElement.setAttribute("data-theme", theme);
        document.documentElement.setAttribute("lang", locale === "en-US" ? "en" : "zh-CN");
        document.title = saI18n.t("core.title");
        if (saStore.state) saStore.set({ theme: theme || saStore.state.theme, locale: saI18n.lang });
      },
      start: function () {
        if (saBoot.done) return;
        saBoot.done = true;
        var bridge = typeof window !== "undefined" ? window.zcode : null;
        saStore.init();
        saBoot.applyHostContext(saBoot.contextNow(bridge));
        saSkeleton.build(document);
        saActions.init();
        saItems.init();
        saDetail.init();
        saThumbs.init();
        saLightbox.init();
        saShell.init();
        if (!bridge || typeof bridge.callTool !== "function") {
          saStore.set({ snapshotStatus: "unsupported-version", phase: "unsupported-version", listLoaded: true });
          return;
        }
        if (typeof bridge.subscribe === "function") {
          var off = bridge.subscribe(function () { saBoot.applyHostContext(saBoot.contextNow(bridge)); });
          if (typeof off === "function") saBoot.unsubs.push(off);
        }
        if (typeof bridge.onResourceUpdated === "function") {
          saBoot.unsubs.push(bridge.onResourceUpdated(function (uri) { saActions.onNotify(uri); }));
        }
        if (typeof bridge.subscribeResource === "function") {
          try {
            var pending = bridge.subscribeResource(saApi.STATE_URI);
            if (pending && typeof pending.catch === "function") pending.catch(function () { /* 订阅不成：页面只是收不到通知，不影响打开时取数 */ });
          } catch (e) { /* ignore */ }
        }
        var begin = function () {
          saBoot.applyHostContext(saBoot.contextNow(bridge));   // 就绪后再对一次：初值可能晚于脚本执行到达
          saActions.start();
        };
        if (typeof bridge.ready === "function") Promise.resolve(bridge.ready()).then(begin, begin);
        else begin();
      },
      /* 关闭页面时调用：在途回包作废、对象地址回收、监听与观察器全部解绑 */
      dispose: function () {
        saBoot.unsubs.splice(0).forEach(function (off) { off(); });
        saActions.dispose();
        saItems.dispose();
        saDetail.dispose();
        saThumbs.dispose();
        saLightbox.dispose();
        saShell.dispose();
        saApi.abort();
        saSkeleton.dispose();
        saStore.dispose();
        saBoot.done = false;
      }
    };
    saBoot.start();
  })();
</script>
</body>
</html>
