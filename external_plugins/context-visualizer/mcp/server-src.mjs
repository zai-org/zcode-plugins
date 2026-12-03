/**
 * context-visualizer MCP server (MCP App).
 *
 * Serves the panel UI resource (ui://context-visualizer/panel.html) that the
 * ZCode host renders as a clickable side panel, plus the tools the panel
 * calls to load live data from ~/.zcode/cli/rollout logs.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { analyzeSession, listSessions, loadSessionTitles, fmtTok, toolBillSummary, scanAllSessions, ROLLOUT_DIR } from '../scripts/analyze-lib.mjs';
import { ResourceTemplate as SdkResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';

const PLUGIN_ROOT =
  process.env.ZCODE_PLUGIN_ROOT ??
  process.env.CLAUDE_PLUGIN_ROOT ??
  join(dirname(fileURLToPath(import.meta.url)), '..');

const PANEL_URI = 'ui://context-visualizer/panel.html';
const PANEL_MIME = 'text/html;profile=mcp-app';

const CAT_LABELS = {
  systemPrompt: '系统提示词', toolDefs: '工具定义', user: '用户消息', assistant: '助手回复',
  reasoning: '思考推理', calls: '工具调用参数', injected: '注入的系统内容', results: '工具结果', media: '图片/视频',
};

function textSummary(data) {
  const L = data.requests[data.last];
  const P = data.last > 0 ? data.requests[data.last - 1] : null;
  const total = L.est.total;
  const delta = P ? total - P.est.total : 0;
  const lines = [];
  lines.push(`## 🧩 上下文占用 — ${data.session.id}`);
  lines.push('');
  lines.push(`模型 **${data.session.models}** · ${data.session.requests} 次请求 · ${data.session.msgCount} 条消息`);
  lines.push('');
  lines.push(`**最近一次请求上下文 ≈ ${total.toLocaleString()} tokens**(${(total / data.window * 100).toFixed(1)}% of ${fmtTok(data.window)} 窗口)`);
  lines.push(`缓存读取 ${L.usage.cached.toLocaleString()} (${(L.usage.cached / total * 100).toFixed(1)}%) · 新输入 ${L.usage.input.toLocaleString()} · 输出 ${L.usage.output.toLocaleString()}`);
  if (P) lines.push(`较上一次请求 ${delta >= 0 ? '+' : ''}${delta.toLocaleString()} tokens`);
  lines.push('');
  lines.push('**占用构成(估算)**:');
  lines.push('');
  lines.push('| 类别 | tokens | 占比 |');
  lines.push('|---|---|---|');
  const order = ['toolDefs', 'results', 'systemPrompt', 'reasoning', 'assistant', 'calls', 'user', 'injected', 'media'];
  for (const k of order) {
    const v = L.est.cat[k] || 0;
    if (v <= 0) continue;
    lines.push(`| ${CAT_LABELS[k]} | ${v.toLocaleString()} | ${(v / total * 100).toFixed(1)}% |`);
  }
  const res = L.est.topResults || [];
  if (res.length) {
    lines.push('');
    lines.push('**工具结果 Top**: ' + res.slice(0, 6).map((e) => `${e.name} ${fmtTok(e.tokens)}${e.errors ? `(${e.errors} 错误)` : ''}`).join(' · '));
  }
  const z = data.toolBill?.perTool;
  if (z?.unused?.length) {
    lines.push('');
    lines.push(`**🧟 零调用工具(${z.unusedTotal} 个,合计 ${z.unusedSavings.toLocaleString()} tokens/请求)** — 定义税照付却从未调用:`);
    lines.push('');
    lines.push('| 工具 | 来源 | 定义/请求 |');
    lines.push('|---|---|---|');
    for (const t of z.unused.slice(0, 10)) {
      const src = t.kind === 'builtin' ? '内置' : t.kind === 'plugin' ? `插件:${t.plugin}` : `MCP:${t.server}`;
      lines.push(`| ${t.tool} | ${src} | ${t.def.toLocaleString()} |`);
    }
    if (z.unusedSavingsDisableable > 0) lines.push(`停用对应插件/MCP server 可省 ${z.unusedSavingsDisableable.toLocaleString()} tokens/请求(内置工具无法单独停用)。`);
  }
  lines.push('');
  const ws = data.windowSource === 'auto' ? `自动检测(模型 ${data.modelId || '?'},来自 ZCode 内置模型规则)` : data.windowSource === 'fallback' ? '默认(未识别模型)' : '手动指定';
  lines.push(`窗口大小: ${data.window.toLocaleString()} tokens(${ws})`);
  lines.push('');
  lines.push(...toolBillSummary(data));
  const lg = (L.est.largest || [])[0];
  if (lg) lines.push(`**最大单项**: ${lg.tool}${lg.brief ? `(${lg.brief})` : ''} ≈ ${fmtTok(lg.tokens)} tokens`);
  lines.push('');
  lines.push('> token 分类值为按字符比例的估算,总量已用真实 usage 校准;图片/视频为固定估算值。在 ZCode 界面打开「上下文占用」面板可查看可视化图表。');
  return lines.join('\n');
}

const server = new McpServer(
  { name: "context-visualizer", version: "0.3.0" },
  { capabilities: { resources: {}, tools: {} } },
);

// ---- panel UI resource (MCP App) ----
server.registerResource(
  'panel',
  PANEL_URI,
  { mimeType: PANEL_MIME, title: '上下文占用面板' },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: PANEL_MIME,
        text: readFileSync(join(PLUGIN_ROOT, 'ui', 'panel.html'), 'utf8'),
      },
    ],
  }),
);

// ---- data resources: full analysis payloads for the panel iframe.
// These are read DIRECTLY by the panel (host -> server), never through the
// model, so large JSON never enters the conversation context. ----
server.registerResource(
  'session-data',
  new SdkResourceTemplate('ui://context-visualizer/data/{+session}.json', { list: undefined }),
  { mimeType: 'application/json' },
  async (uri, { session }) => {
    const opts = session === '_latest' ? {} : { session: decodeURIComponent(String(session)) };
    const { payload, error } = await analyzeSession(opts);
    if (error || !payload) throw new Error(error || '分析失败');
    return {
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(payload) }],
    };
  },
);

server.registerResource(
  'leaderboard-data',
  new SdkResourceTemplate('ui://context-visualizer/leaderboard.json', { list: undefined }),
  { mimeType: 'application/json' },
  async (uri) => {
    const lb = await scanAllSessions({});
    return {
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(lb) }],
    };
  },
);

// ---- demo data for standalone development of the panel ----
server.registerResource(
  'demo',
  new ResourceTemplate('ui://context-visualizer/demo-data.json', { list: undefined }),
  { mimeType: 'application/json' },
  async (uri) => {
    const { payload } = await analyzeSession({});
    return {
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(payload) }],
    };
  },
);

// ---- tools called by the panel ----
server.registerTool(
  'get_context_usage',
  {
    title: '获取上下文占用分析',
    description:
      '分析一个 ZCode 会话的 model-io 日志,返回上下文窗口占用数据:每次请求的总量/缓存占比,以及分类占用(系统提示词、工具定义、工具结果、思考推理、注入内容等)。返回 structuredContent.payload 供面板渲染,文本内容为 Markdown 摘要。',
    inputSchema: {
      session: z.string().optional().describe('会话 ID 前缀,默认取最近活跃的会话'),
      window: z.number().optional().describe('上下文窗口大小(默认 200000)'),
      top: z.number().optional().describe('工具结果 Top N(默认 12)'),
    },
    // MCP Apps: link this tool to the panel UI — the chat renders an interactive
    // card for calls to this tool, with 打开 / 在侧栏打开 controls.
    _meta: {
      ui: { resourceUri: 'ui://context-visualizer/panel.html' },
    },
  },
  async ({ session, window: win, top }) => {
    const { payload, error } = await analyzeSession({
      session,
      window: win,
      topN: top || 12,
    });
    if (error || !payload) {
      return { isError: true, content: [{ type: 'text', text: error || '分析失败' }] };
    }
    // structuredContent kept tiny (~KB): the model-facing result must not carry
    // the full payload — the panel reads heavy data via the data resources.
    // native gen-ui channel: when the host provides the output root, write the
    // fragment and instruct the agent to emit the ::visualize content reference
    let genUiLine = '';
    if (process.env.ZCODE_GEN_UI_OUTPUT_ROOT) {
      try {
        const { writeDashboardFragment } = await import('../scripts/dashboard-fragment.mjs');
        const frag = writeDashboardFragment(payload);
        if (frag) {
          genUiLine = `\n🎨 交互视图已生成。请在你的最终回复中单独一行原样输出以下内容引用(不要放进代码块):\n::visualize{"path":"${frag.path}"}`;
        }
      } catch { /* gen-ui unavailable */ }
    }
    return {
      content: [{ type: 'text', text: textSummary(payload) + genUiLine }],
      structuredContent: {
        session: payload.session.id,
        requests: payload.session.requests,
        lastTotal: payload.requests[payload.last]?.est?.total ?? 0,
        window: payload.window,
        windowSource: payload.windowSource,
        modelId: payload.modelId,
      },
    };
  },
);

server.registerTool(
  'list_sessions',
  {
    title: '列出会话',
    description: '列出 ~/.zcode/cli/rollout 下所有可分析的会话日志(按最后活跃排序)。',
    inputSchema: {},
  },
  async () => {
    const sessions = listSessions();
    const titles = await loadSessionTitles();
    const enriched = sessions.map((s) => ({ ...s, name: titles[s.sessionId] || s.sessionId }));
    return {
      content: [{ type: 'text', text: enriched.map((s) => `${s.name}  [${s.sessionId.slice(0, 18)}…]  ${(s.sizeBytes / 1024).toFixed(0)}K`).join('\n') || '无会话' }],
      structuredContent: { sessions: enriched },
    };
  },
);

server.registerTool(
  'get_tool_leaderboard',
  {
    title: '工具消耗总排行',
    description:
      '跨全部会话聚合工具 token 消耗,返回排行榜:按工具的累计消耗/调用次数、按会话的排行(含各会话 Top 工具),面板据此渲染总排行视图并支持下钻到单个会话。',
    inputSchema: {
      top: z.number().optional().describe('工具榜单上限(默认 40)'),
    },
  },
  async ({ top }) => {
    const lb = await scanAllSessions({ toolLimit: top || 40 });
    const lines = [];
    const db = lb.dbTotals;
    if (db) {
      lines.push(`## 🏆 工具消耗总排行(本地库 ${db.sessionsInDb} 个会话,其中 ${db.sessions} 个有用量 · 累计上下文消耗 ${(db.contextTotal / 1e6).toFixed(1)}M tokens · ${db.requests.toLocaleString()} 次请求)`);
      lines.push('');
      lines.push('工具细分(基于仍有日志的 ' + lb.logCoverage + ' 个会话)。Top 15:');
    } else {
      lines.push(`## 🏆 工具消耗总排行(${lb.sessionCount} 个会话 · ${lb.totalRequests.toLocaleString()} 次请求)`);
      lines.push('');
      lines.push('工具结果累计 ' + lb.totalResultTokens.toLocaleString() + ' tokens。Top 15:');
    }
    lines.push('');
    lines.push('| # | 工具 | 累计 tokens | 调用 | 会话数 |');
    lines.push('|---|---|---|---|---|');
    lb.tools.slice(0, 15).forEach((t, i) => {
      lines.push(`| ${i + 1} | ${t.tool} | ${t.tokens.toLocaleString()} | ${t.calls.toLocaleString()} | ${t.sessions} |`);
    });
    if (lb.advice?.rows?.length) {
      lines.push('');
      lines.push('**💡 插件停用建议**(使用次数 × 定义开销综合):');
      lines.push('');
      lines.push('| 来源 | 建议 | 定义/请求 | 使用次数 |');
      lines.push('|---|---|---|---|---|');
      const VD = { off: '🟢 推荐停用', active: '🔵 使用中', minor: '⚪ 影响极小', builtin: '内置' };
      for (const r of lb.advice.rows) {
        lines.push(`| ${r.source} | ${VD[r.verdict]} | ${r.def} | ${r.calls.toLocaleString()} |`);
      }
      if (lb.advice.savingsTotal > 0) lines.push(`停用全部 🟢 项,每请求可省约 ${lb.advice.savingsTotal} tokens。`);
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        sessions: lb.sessionCount,
        requests: lb.totalRequests,
        resultTokens: lb.totalResultTokens,
      },
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
