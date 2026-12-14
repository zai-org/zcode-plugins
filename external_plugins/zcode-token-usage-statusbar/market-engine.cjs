/* core/00-const.cjs —— 常量与限额。
 * 加载期零 I/O、零网络、零定时器；全部只读常量。 */
"use strict";

/* 网关协议版本：V4.0（Market V4.0 Native Market Workspace）起为 2——移除 mcp 角色（NO_MCP），
 * 握手按版本严格相等校验：旧 v=1 客户端（含旧版插件的 peer）一律 bad_version，不跨版本混跑。 */
const MKT_PROTOCOL_VERSION = 2;

/* 出站主机白名单：在册数据源的端点主机，且仅此清单。
 * 其余主机一律拒绝（network + detail="host-not-allowed"），不发请求。
 * V4（2026-12-09）：mcp.jin10.com 随金十退役（上游 MCP-only，NO_MCP）移出；新增 CoinGecko、
 * 2026-12-12：金十解禁（登记表 APPROVED、需凭据、默认关闭），mcp.jin10.com 重新入册——适配器自己讲 MCP，
 * 与网关协议去掉 mcp 角色无关（NO_MCP 约束的是网关协议，不是某个上游的接口形态）。
 * Coinbase Exchange、Frankfurter、美国财政部收益率曲线、FRED（官方 API + 公开图表端点）、美联储官方 RSS；
 * 凭据门控的 tickflow / twelvedata / finnhub 主机在册但默认关闭且缺凭据不登记。BLS 日程源被上游反爬
 * 拒绝（403）→ BLOCKED，主机不入册。2026-12-12：同花顺金融数据（fuyao.aicubes.cn，官方 REST、用户自备
 * API Key）随「参考 Financial-API 查缺补漏」入册——需凭据、默认关闭、缺 Key 不登记不发请求。
 * 无原型宿主：查表只认自有属性，"__proto__"/"constructor" 穿透不了。 */
const MKT_HOSTS = [
  "hq.sinajs.cn",
  "stock2.finance.sina.com.cn",
  "quotes.sina.cn",
  "qt.gtimg.cn",
  "web.ifzq.gtimg.cn",
  "ifzq.gtimg.cn",
  "np-listapi.eastmoney.com",
  "api.coingecko.com",
  "api.exchange.coinbase.com",
  "api.frankfurter.dev",
  "home.treasury.gov",
  "api.stlouisfed.org",
  "fred.stlouisfed.org",
  "www.federalreserve.gov",
  "api.tickflow.org",
  "api.twelvedata.com",
  "finnhub.io",
  "mcp.jin10.com",
  "fuyao.aicubes.cn",
];
const MKT_HOST_SET = Object.create(null);
for (const h of MKT_HOSTS) MKT_HOST_SET[h] = true;

/* 只认自有属性的查表（总纲 §4.1 冻结符号）：品种表/主机表/限额表都是普通对象，
 * 查表必须过 hasOwnProperty，否则 "constructor"、"toString"、"__proto__" 会被当成已知键。 */
function mktIsOwn(table, key) {
  return table && typeof table === "object" && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}

/* 金十 MCP 端点（providers/05-jin10.cjs）：Streamable HTTP，Bearer Token 只走 Authorization 头。
 * 2026-12-12 解禁：主机在册；缺 Token 不登记、不发请求。 */
const MARKET_JIN10_URL = "https://mcp.jin10.com/mcp";

/* 限额（总纲 §6 表逐项） */
const MKT_LIMITS = {
  queryTotalMs: 10 * 1000,            // 单次查询总 deadline（含排队与解析）
  requestMs: 5 * 1000,                // 单请求超时 = min(5000, 剩余预算)
  idleMs: 5 * 1000,                   // 单跳空闲兜底
  maxHops: 2,                         // 重定向最多跳数
  urlMax: 512,
  maxBodyBytes: 2 * 1024 * 1024,      // 最大响应体；manifest 更严者从其值
  memoryBudgetBytes: 5 * 1024 * 1024, // L2 + last-good 合计（序列化字节记账）
  l2Max: { quote: 128, intraday: 32, ohlc: 32, calendar: 4, news: 8, newsPageItems: 200, macro: 16, fundamental: 16 },
  concurrency: { global: 4, perProvider: 2 },
  queueMax: 64,                       // 并发闸排队硬上限（ADR D22）：满即 unavailable+queue-full，不入队无限等
  candidatesMax: 3,
  batchMax: 32,
  subscriptionsMax: 64,
  watchlistMax: 200,                 // V4：自选容量 50 → 200（PRODUCT 建议、G13 性能场景同口径；批量仍按 32 分片）
  highFreqMax: 12,
  overviewMax: 12,
  customInstrumentsMax: 100,          // V4：用户经在线搜索添加的自定义资产上限（仅标识符，不含行情）
  watchGroupsMax: 24,                 // V4：自选分组上限（含系统分组「全部」）
  chartBarsMax: 320,                  // V4：日线请求上限（周/月线由日线聚合）
  searchPageMax: 50,                  // V4：目录本地检索单页上限
  calendarWindowMaxMs: 62 * 24 * 3600 * 1000,   // V4：日历显式时间窗上限（约两个月）
  // probeLeaseMs：半开探针的租期。路由器在 gate 放行探针之后、回写结果之前退出（又不归还槽位）时，
  // 探针位会一直被占着；租期远大于单请求总 deadline，超期按「探针丢失」重新放行（不计失败、不升冷却）。
  breaker: { failureThreshold: 3, cooldownBaseMs: 60 * 1000, cooldownMaxMs: 30 * 60 * 1000, jitterFraction: 0.1, probeLeaseMs: 30 * 1000 },
  rateLimitDefaultMs: 60 * 1000,      // 429 缺 Retry-After 时的缺省冻结
  latencySamples: 256,                // P50/P95 环形样本容量
  freshness: { liveMs: 120 * 1000, delayedMs: 10 * 60 * 1000 },
  backoff: { stallThreshold: 3, factor: 2, maxIntervalMs: 15 * 60 * 1000 },
  sleepJumpMs: 60 * 1000,             // 时钟跳变超过该值按睡眠恢复合并排程
  futureSkewMs: 5 * 60 * 1000,        // 上游时间超前容忍
  intradayMaxAgeMs: 48 * 3600 * 1000, // 1h 分时窗内各点相对最新点的跨度上限
  intradaySeriesMaxAgeMs: 16 * 24 * 3600 * 1000, // 分时序列「已死」判定：最新一点距现在的上限（周末与长假休市不算死，照常返回）
  intradayDepthSpanMs: 16 * 24 * 3600 * 1000, // 分时深度窗（4h/1d：240–320 根 m5 ≈ 5–7 个 A 股交易日）的自然日跨度上限（含周末与长假）
  // 单点报价的离群守卫：16 个自然日，与分时/日K 序列守卫（intradaySeriesMaxAgeMs）同口径（ADR D30）——
  // 超长假（春节 8 天等）尾段上游返回的最近收盘报价是合法降级数据，旧 7 日口径会把整行丢弃呈错误态
  quoteMaxAgeMs: 16 * 24 * 3600 * 1000,
  requestIdMax: 64,
  newsCursorMax: 64,
};

/* TTL 默认值（总纲 §6；数据源准入条款更严时从其值；没有条款的源按默认值执行）。
 * 芯片 = refreshBaseSeconds（配置，30–120s，默认 30）；后台（background）TTL × 4。 */
/* V4 引擎自报身份（transport 缺省 UA；适配器可自带覆盖）。诚实标识、可被服务方识别与限流，不伪装浏览器
 * 或别家客户端。带项目地址：这是自动化客户端的通行礼节（对方可据此联系维护者），也是 FRED 公开图表端点
 * 的放行条件——实测不带地址的标识、缺省 UA、浏览器 UA 一律被重置连接（s2/wire-samples/probe/ua-matrix.log）。 */
const MKT_USER_AGENT = "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
/* 重定向之后允许保留的请求头（白名单，小写比较）：只留无凭据的通用协商头。 */
const MKT_REDIRECT_SAFE_HEADERS = /^(accept|accept-encoding|accept-language|content-type|content-length|user-agent)$/i;

const MKT_TTL = {
  chipMs: 30 * 1000,
  watchlistMs: 120 * 1000,
  intradayMs: 30 * 1000,
  calendarMs: 6 * 3600 * 1000,
  newsMs: 5 * 60 * 1000,
  newsSearchMs: 10 * 60 * 1000,
  ohlcMs: 10 * 60 * 1000,
  backgroundMultiplier: 4,
};

/* 本地日预算（发起即计；UTC+8 自然日 0 点换日；只是本地让位预算，不代表服务端余额）。
 * 金十：报价 50 / 分时 30 / 搜索 30；免费源每能力 3000；全局 5000。
 * 注意批量的一次 execute 可能发多个 HTTP（同花顺按股票 / 指数 / 场内基金三族端点、按 URL 长度分段）：预算按真实出网计。 */
const MKT_DAILY_BUDGET = {
  global: 5000,
  freePerCapability: 3000,
  jin10: { "quote.latest": 50, "chart.intraday": 30, "news.search": 30 },   // 金十真实日额度未查证（tools/list 无额度说明）：沿用保守自设硬顶
  /* V4 各源每能力本地日预算：不采信营销额度，按「够一个工作区用一天」的保守值自设硬顶（超限静默让位）。 */
  perProvider: {
    coingecko: 480,     // 公开档按 IP 共享限流：每 3 分钟一次的上限
    coinbase: 1440,
    frankfurter: 240,   // 每日参考价
    ustreasury: 240,    // 按年度文件取（一个文件覆盖全部期限），每 6 小时一轮绰绰有余
    fred: 480,
    fednews: 240,
    tickflow: 300,
    finnhub: 480,
    twelvedata: 480,
    hithink: 480,        // 官方未公布额度（「以账号授权为准」）：与同类凭据源同一保守硬顶
  },
};

/* 能力集合（契约分册 §1；常量名沿用，V4 起为全部在册能力）：
 * V3 的 9 个 + V4 新增 4 个——macro.series（宏观序列，美国财政部收益率曲线 / FRED）、fundamental.snapshot（基本面快照，
 * 凭据门控）、calendar.trading（上游交易日历交叉核对，凭据门控）、trading.clock（本地经验证交易时钟，零请求）。
 * 本地能力（零请求）：instrument.search（目录检索；online=true 时才并入在线源）、trading.clock。 */
const MKT_CAPABILITIES_STAGE_A = [
  "instrument.search", "quote.latest", "quote.batch", "chart.intraday",
  "chart.sparkline", "calendar.economic", "news.feed", "news.search", "chart.ohlc",
  "macro.series", "fundamental.snapshot", "calendar.trading", "trading.clock",
];
const MKT_CAPABILITIES = MKT_CAPABILITIES_STAGE_A;
/* 不出网的本地能力：不建路由、不计预算，登记表不为其列源。instrument.search 是「本地优先 + 在线扇出」的
 * 混合能力：目录检索恒本地零请求，只有 params.online=true 才逐个在册在线源各发一次。 */
const MKT_LOCAL_CAPABILITIES = ["trading.clock"];

/* MarketQuery 的 params 白名单（契约分册 §1）；未列字段一律拒绝（invalid_data）。 */
const MKT_QUERY_PARAMS = {
  "instrument.search": {
    // keyword 可省略（契约分册 §1）：省略或为空 = 不按关键字过滤，列出目录
    keyword: { type: "string", min: 0, max: 64 },
    market: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 1000 },                      // V4：本地目录分页偏移
    online: { type: "bool" },                                          // V4：true 且有关键词时并入在册在线源
  },
  "quote.latest": {},
  "quote.batch": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "chart.intraday": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    points: { type: "int", min: 60, max: 480 },
  },
  "chart.sparkline": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    buckets: { type: "int", min: 12, max: 120 },
  },
  "chart.ohlc": {
    limit: { type: "int", min: 1, max: 320 },   // 日线条数，缺省 120
    interval: { type: "enum", values: ["1d", "1w", "1M"] },          // V4：1w/1M 由日线聚合（引擎内 mktAggregateOhlc）
    adjust: { type: "enum", values: ["none", "forward", "backward"] },   // V4：复权口径（只对声明支持的源有意义）
  },
  "calendar.economic": {
    range: { type: "enum", values: ["today", "tomorrow", "week"] },
    minImportance: { type: "int", min: 1, max: 5 },
    keyword: { type: "string", min: 0, max: 32 },
    fromMs: { type: "int", min: 0, max: 4102444800000 },             // V4：显式时间窗 [fromMs, toMs)，给定时优先于 range
    toMs: { type: "int", min: 0, max: 4102444800000 },
  },
  "news.feed": {
    cursor: { type: "opaque", min: 0, max: 64 },
    limit: { type: "int", min: 1, max: 50 },
    source: { type: "string", max: 24 },                                // V4：指定在册源（多源资讯各自分页），不指定走默认链
  },
  "news.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    range: { type: "enum", values: ["24h", "week"] },
    cursor: { type: "opaque", min: 0, max: 64 },
  },
  "macro.series": {
    limit: { type: "int", min: 1, max: 1000 },                       // V4：观测值条数，缺省 120
  },
  "fundamental.snapshot": {},
  "calendar.trading": {
    exchange: { type: "string", max: 12 },                             // V4：交易所代码（缺省由适配器决定）；交叉核对按它取休市表
  },
  "trading.clock": {
    exchange: { type: "string", max: 12 },                              // V4：指定交易所时附该所时钟与上游交叉核对
  },
};

/* 凭据档（引擎分册 §2.4）：用户自备 Key 的源各占一档（换 Key 只重置该档代际）；免 Key 源一律 "anon"。
 * 2026-12-12 金十解禁：jin10 档恢复。 */
const MKT_CREDENTIAL_PROFILES = {
  jin10: "jin10",
  coingecko: "coingecko", fred: "fred", tickflow: "tickflow", twelvedata: "twelvedata", finnhub: "finnhub", hithink: "hithink",
  sina: "anon", tencent: "anon", eastmoney: "anon", coinbase: "anon", frankfurter: "anon",
  ustreasury: "anon", "fednews": "anon", "builtin-calendar": "anon",
};
/* 凭据模式：none＝不带凭据；required＝缺凭据不登记、不路由；optional＝有则带、没有照常走公开档。 */
const MKT_CREDENTIAL_OPTIONAL = { coingecko: true, fred: true };
function mktCredentialMode(providerId, manifest) {
  const at = manifest && manifest.authType != null ? String(manifest.authType) : "none";
  if (at === "none") return "none";
  return mktIsOwn(MKT_CREDENTIAL_OPTIONAL, providerId) === true ? "optional" : "required";
}
/* core/01-errors.cjs —— 16 个统一错误码与 mktErr、清洗（总纲 §7、契约分册 §7）。
 * 旧草案的 unsupported_host / unsafe_url / redirect_rejected / too_large / no_source /
 * all_failed / upstream 等 16+1 旧码全部归并：传输层策略拒绝归 network，细节以脱敏
 * detail 附带；错误消息不含凭据、原始请求头、URL 查询串与响应体原文。 */
"use strict";

const MKT_ERRORS = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota",
  "rate_limit", "timeout", "network", "http", "parse", "invalid_data",
  "stale", "budget", "cancelled", "unavailable",
];

class MarketError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MarketError";
    this.code = code;
  }
}

function mktErr(code, message, extra) {
  const safeCode = MKT_ERRORS.indexOf(code) >= 0 ? code : "unavailable";
  const e = new MarketError(message == null ? safeCode : String(message), safeCode);
  if (extra && typeof extra === "object") {
    for (const k of Object.keys(extra)) {
      if (k === "code" || k === "message") continue;
      try { e[k] = extra[k]; } catch (err) { /* 只读属性放弃 */ }
    }
  }
  return e;
}

/* 通用脱敏（core 层）：控制字符清理、Bearer/Authorization 头、查询串里的 token 类参数、
 * 长 hex 串（可能是凭据指纹）一律替换为 "sk-…"，长度截断。金十客户端与源另按
 * Token 原文精确替换（两层独立清洗，见 providers/05-jin10.cjs）。 */
function mktScrubText(text) {
  let s = String(text == null ? "" : text);
  s = s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ");
  s = s.replace(/(Bearer\s+)[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/(Basic\s+)[A-Za-z0-9+/=_-]{8,}/gi, "$1sk-\u2026");
  s = s.replace(/(authorization\s*[:=]\s*)(?:\S{1,10}\s+)?[^\s"',;\\]{4,}/gi, "$1sk-\u2026");
  s = s.replace(/([?&](?:token|apikey|api_key|access_token|key|secret|signature|sign)=)[^&\s"']+/gi, "$1sk-\u2026");
  s = s.replace(/\b[0-9a-fA-F]{32,}\b/g, "sk-\u2026");
  if (s.length > 200) s = s.slice(0, 200) + "\u2026";
  return s;
}

/* 错误出口统一过这里：code 收敛到 16 码，message/detail 脱敏，保留 retryAt。 */
function mktScrubErr(err) {
  const code = err && err.code != null && MKT_ERRORS.indexOf(err.code) >= 0 ? err.code : "unavailable";
  const out = mktErr(code, mktScrubText(err && err.message));
  if (err && err.detail != null) out.detail = mktScrubText(err.detail);
  if (err && err.retryAt != null) out.retryAt = err.retryAt;
  if (err && err.httpStatus != null) out.httpStatus = err.httpStatus;
  if (err && err.retryAfterMs != null) out.retryAfterMs = err.retryAfterMs;
  return out;
}
/* core/02-types.cjs —— 类型归一与查询校验（契约分册 §1/§3）。
 * 数值字段缺失、不可解析、非有限数一律 null，绝不伪造 0（M10 语义）；
 * 0 只在上游真实返回 0 且该字段 0 合法时出现。 */
"use strict";

/* 宽松数值：null / undefined / 空串与纯空白 / NaN / Infinity / 非数值串 → null */
function mktNum(v) {
  if (v == null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mktRound(v, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(d));
}

/* Quote（契约 §3）：currency / quoteUnit 取自资产目录，不由 provider 填；
 * changePercent 是百分数（-0.17 = 跌 0.17%），数据层不写颜色。 */
function mktNormalizeQuote(q) {
  const o = q == null ? {} : q;
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    name: o.name == null ? null : String(o.name),
    price: mktNum(o.price),
    change: mktNum(o.change),
    changePercent: mktNum(o.changePercent),
    open: mktNum(o.open),
    high: mktNum(o.high),
    low: mktNum(o.low),
    previousClose: mktNum(o.previousClose),
    volume: mktNum(o.volume),
    currency: o.currency == null ? null : String(o.currency),
    quoteUnit: o.quoteUnit == null ? null : String(o.quoteUnit),
  };
}

/* IntradayPoint（A 阶段分时唯一类型）：{timestamp, price, volume}，没有 open/high/low/close。 */
function mktNormalizePoint(p) {
  const o = p == null ? {} : p;
  const ts = mktNum(o.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: mktNum(o.price),
    volume: mktNum(o.volume),
  };
}

/* CalendarEvent（契约 §3）：importance 不用「【」启发式；status 由 actual/updatedAt 推导；
 * affect 只收方向码（bullish/bearish），上游原文文案由各源在适配层翻译。 */
function mktNormalizeEvent(e) {
  const o = e == null ? {} : e;
  const ts = mktNum(o.scheduledAt);
  const status = o.status == null ? null : String(o.status);
  const affect = o.affect == null ? null : String(o.affect);
  const valid = ["scheduled", "awaiting", "released", "revised"];
  return {
    id: o.id == null ? null : String(o.id),
    sourceId: o.sourceId == null ? null : String(o.sourceId),
    scheduledAt: ts == null ? null : Math.floor(ts),
    timezone: o.timezone == null ? null : String(o.timezone),
    title: o.title == null ? null : String(o.title),
    importance: mktNum(o.importance),
    actual: o.actual == null ? null : String(o.actual),
    forecast: o.forecast == null ? null : String(o.forecast),
    previous: o.previous == null ? null : String(o.previous),
    unit: o.unit == null ? null : String(o.unit),
    status: valid.indexOf(status) >= 0 ? status : null,
    affect: ["bullish", "bearish"].indexOf(affect) >= 0 ? affect : null,
    updatedAt: o.updatedAt == null ? null : String(o.updatedAt),
  };
}

/* NewsItem（契约 §3）：文本是不可信数据；真实时间未知不伪造。 */
function mktNormalizeNewsItem(n) {
  const o = n == null ? {} : n;
  const ts = mktNum(o.publishedAt);
  return {
    id: o.id == null ? null : String(o.id),
    providerId: o.providerId == null ? null : String(o.providerId),
    publishedAt: ts == null ? null : Math.floor(ts),
    title: o.title == null ? null : String(o.title),
    summary: o.summary == null ? null : String(o.summary),
    url: o.url == null ? null : String(o.url),
    importance: mktNum(o.importance),
    tags: Array.isArray(o.tags) ? o.tags.map(String) : null,
  };
}

/* freshness（契约分册 §8）：Δ = fetchedAt − providerTimestamp；
 * Δ≤120s → live，Δ>120s → delayed（Δ>10min 的成功结果仍是 delayed，由调用方补警告
 * "old-provider-time"）；providerTimestamp 缺失 → unknown，绝不用 fetchedAt 冒充。 */
function mktFreshnessOf(providerTimestamp, fetchedAt) {
  if (providerTimestamp == null || fetchedAt == null) return "unknown";
  const delta = fetchedAt - providerTimestamp;
  if (delta <= MKT_LIMITS.freshness.liveMs) return "live";
  return "delayed";
}

/* MarketResult 骨架（契约分册 §3）。marketStatus 取 quality.marketStatus（V4：由经验证交易时钟给出，
 * open/pre-market/post-market/lunch-break/closed/holiday/unknown）；缺省 "unknown"，绝不猜。 */
function mktMakeResult(data, fields) {
  const o = fields == null ? {} : fields;
  const src = o.source == null ? {} : o.source;
  const timing = o.timing == null ? {} : o.timing;
  const quality = o.quality == null ? {} : o.quality;
  const error = o.error == null ? null : o.error;
  return {
    data: data === undefined ? null : data,
    source: {
      providerId: src.providerId == null ? null : String(src.providerId),
      fallbackFrom: Array.isArray(src.fallbackFrom) ? src.fallbackFrom.map(String) : [],
      fieldSources: src.fieldSources == null ? null : src.fieldSources,
    },
    timing: {
      fetchedAt: timing.fetchedAt == null ? null : timing.fetchedAt,
      providerTimestamp: timing.providerTimestamp == null ? null : timing.providerTimestamp,
      tradingDate: timing.tradingDate == null ? null : String(timing.tradingDate),
    },
    quality: {
      status: quality.status == null ? "unavailable" : String(quality.status),
      freshness: quality.freshness == null ? "unknown" : String(quality.freshness),
      marketStatus: quality.marketStatus == null ? "unknown" : String(quality.marketStatus),
      marketVerified: quality.marketVerified === true,
      marketSession: quality.marketSession == null ? null : String(quality.marketSession),
      calendarNote: quality.calendarNote == null ? null : String(quality.calendarNote),
      missingFields: Array.isArray(quality.missingFields) ? quality.missingFields.map(String) : [],
      warnings: Array.isArray(quality.warnings) ? quality.warnings.map(String) : [],
    },
    error: error == null ? null : {
      code: error.code == null ? "unavailable" : String(error.code),
      message: error.message == null ? "" : String(error.message),
      retryAt: error.retryAt == null ? null : error.retryAt,
    },
    generation: o.generation == null ? null : o.generation,
  };
}

/* MarketQuery 参数白名单校验：未列字段拒绝；required 缺失拒绝；类型/边界超限拒绝。
 * 返回 { ok:true, normalized } 或 { ok:false, reason }。instrumentIds 去重保序（保留首次出现
 * 顺序，ADR D20：批量输出按输入序逐项交付）；缓存/合并键用排序副本（facade cacheKeyOf/fkey）。 */
function mktValidateQueryParams(capability, params) {
  const spec = mktIsOwn(MKT_QUERY_PARAMS, capability);
  if (spec == null) return { ok: false, reason: "unknown-capability" };
  const p = params == null ? {} : params;
  if (typeof p !== "object" || Array.isArray(p)) return { ok: false, reason: "params-not-object" };
  const out = {};
  for (const key of Object.keys(p)) {
    if (!mktIsOwn(spec, key)) return { ok: false, reason: "field-not-allowed:" + mktScrubText(key).slice(0, 40) };
  }
  for (const key of Object.keys(spec)) {
    const rule = spec[key];
    const v = p[key];
    if (v == null || v === "") {
      if (rule.required) return { ok: false, reason: "missing:" + key };
      continue;
    }
    if (rule.type === "string" || rule.type === "opaque") {
      if (typeof v !== "string") return { ok: false, reason: "type:" + key };
      if (v.length < rule.min || v.length > rule.max) return { ok: false, reason: "range:" + key };
      if (rule.type === "opaque" && !/^[0-9A-Za-z ._,:+-]{1,64}$/.test(v)) {
        return { ok: false, reason: "charset:" + key };
      }
      out[key] = v;
    } else if (rule.type === "int") {
      const n = Number(v);
      if (!Number.isSafeInteger(n) || n < rule.min || n > rule.max) return { ok: false, reason: "range:" + key };
      out[key] = n;
    } else if (rule.type === "enum") {
      if (rule.values.indexOf(v) < 0) return { ok: false, reason: "enum:" + key };
      out[key] = v;
    } else if (rule.type === "bool") {
      if (typeof v !== "boolean") return { ok: false, reason: "type:" + key };
      out[key] = v;
    } else if (rule.type === "ids") {
      if (!Array.isArray(v)) return { ok: false, reason: "type:" + key };
      if (v.length < rule.min || v.length > rule.max) return { ok: false, reason: "range:" + key };
      const ids = [];
      const seen = Object.create(null);
      for (const raw of v) {
        if (typeof raw !== "string" || raw.length === 0 || raw.length > 96) return { ok: false, reason: "type:" + key };
        if (!seen[raw]) { seen[raw] = true; ids.push(raw); }   // 去重保首现位：交付序=输入序（ADR D20）
      }
      out[key] = ids;
    }
  }
  return { ok: true, normalized: out };
}

/* requestId（契约分册 §1）：≤64，[0-9A-Za-z._-]。缺省生成一个。 */
function mktValidateRequestId(id) {
  if (id == null || id === "") return "req" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const s = String(id);
  return s.length <= MKT_LIMITS.requestIdMax && /^[0-9A-Za-z._-]{1,64}$/.test(s) ? s : null;
}
/* core/03-time.cjs —— 时间工具：引擎内部一律 epoch ms UTC；交易日按资产目录声明的
 * 市场时区（OTC 按 UTC 日切）；日预算换日锚点是 UTC+8 自然日 0 点。 */
"use strict";

/* 北京时间 0 点的毫秒数（日预算换日用；熔断不再依赖它——quota 暂停到明确恢复）。 */
function mktNextBjMidnight(now) {
  const ms = now == null ? Date.now() : now;
  return Math.floor((ms + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

/* 北京时间 "YYYY-MM-DD HH:mm" / "YYYY-MM-DD" */
function mktBjStamp(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
function mktBjDay(ms) {
  return mktBjStamp(ms).slice(0, 10);
}

/* 北京时间日期串 + 时刻串 → epoch ms；"2026-12-04" / "2026/12/04" + "HH:mm[:ss]"。
 * 解析失败返回 null，绝不猜。 */
function mktParseBeijingTime(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

/* 腾讯 qt[30] 形如 YYYYMMDDHHMMSS → epoch ms（北京时间）。 */
function mktParseBeijingCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

let mktTzFormatters = null;   // 懒建 Intl.DateTimeFormat 缓存（加载期零副作用）
function mktTimezoneDate(epochMs, timezone) {
  if (epochMs == null) return null;
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  try {
    if (!mktTzFormatters) mktTzFormatters = Object.create(null);
    let fmt = mktTzFormatters[tz];
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
      mktTzFormatters[tz] = fmt;
    }
    return fmt.format(new Date(epochMs));   // en-CA → "YYYY-MM-DD"
  } catch (e) {
    /* 时区不存在或 ICU 缺席：OTC/UTC 语义回退 UTC 日切，绝不抛未捕获异常 */
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

/* tradingDate：按资产目录声明的市场时区日切；OTC（timezone=UTC）按 UTC。 */
function mktTradingDate(timezone, epochMs) {
  return mktTimezoneDate(epochMs, timezone);
}
/* core/04-instruments.cjs —— 精选资产目录（V4：126 项；契约分册 §2）。
 * ID 规则 assetType:market:symbol（期货连续合约追加 :continuous 段）。assetType ∈ commodity / futures /
 * fx / crypto / index / equity / etf / macro。USD ≠ USDT、spot ≠ continuous、equity:SZSE:000001 ≠ index:SSE:000001。
 * providerSymbols 只列已核过字段序/代码形态的符号；未核实的映射不得进表，也不得路由（fail-closed）。
 * 等价性：只有同一 instrumentId 的结果可互相回退；跨 ID 一律不可（即使 symbol 相同）。
 *
 * V3 遗留（新浪 / 腾讯 / 东财，维护者决定准入，不扩大抓取面）：沿用 2026-12-05 联网实测登记的全部符号
 * （PR #682；新浪 hf_/fx_/sh/sz/rt_hk 族、腾讯 hf_/wh_/us/sh/sz/hk 族），一个都没新增。
 * V4 新增（2026-12-09 主代理联网逐项核对，样本见运行现场 raxbox-market-v4-run/s2/wire-samples/）：
 *  - coingecko：/coins/markets 返回里逐个核过的 coin id（27 个，含 avalanche-2 / ripple / polygon-ecosystem-token）。
 *  - coinbase：/products 列表里逐个核过的 -USD 现货产品（TRX-USD、USDC-USD 不存在故未登记）。
 *  - frankfurter：/v1/latest?base=EUR 返回的 31 币种表内按 "BASE/QUOTE" 组合（无 CNH，用 CNY 的只有 EUR/CNY）。
 *  - fred：fredgraph.csv 逐个序列取回 HTTP 200、表头 observation_date,<序列名> 核对的 10 个序列（引擎条件下
 *    的通过依据是带项目地址的缺省 UA，见准入登记）。
 *  - ustreasury：美国财政部「国债票面收益率曲线」年度 CSV 的 14 个期限列名逐字核对；其中 9 个期限新增为资产，
 *    2 Yr / 10 Yr / 30 Yr / 10Y−2Y 挂到已有的 DGS2 / DGS10 / DGS30 / T10Y2Y 上（同一观测量）。
 *  - tickflow：标的代码形态取自官方 OpenAPI 的规范示例（600000.SH / 000001.SZ / AAPL.US）；港股 N.HK 与
 *    A 股 ETF 按同一形态推导，线上待用合法 key 校准（凭据门控、默认关闭）。
 *  - finnhub：美股代码＝Ticker（官方 Swagger /quote 参数示例 AAPL）。
 *  - hithink（2026-12-12）：A 股 6 只个股、4 只 ETF 与 6 只 A 股指数的代码形态取自官方 REST 文档示例
 *    （600519.SH / 000001.SZ / 510300.SH / 000001.SH / 399001.SZ）；其余按同一形态 <代码>.<SH|SZ> 推导，
 *    线上待用合法 Key 校准（凭据门控、默认关闭）。
 * 全球指数（日经/富时/DAX/CAC/KOSPI/ASX/Bovespa）与现货铜：金十退役后暂无在册数据源——目录可检索、
 * 可加入自选，报价不可用（界面按「暂无数据源」展示，不编造行情）。 */
"use strict";

const MKT_INSTRUMENTS = [
  { id: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XAU", tencent: "hf_XAU", jin10: "XAUUSD" }, defaultWatch: true },
  { id: "commodity:spot:XAGUSD", symbol: "XAGUSD", name: { zh: "现货白银", en: "Spot Silver" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 3, providerSymbols: {  sina: "hf_XAG", tencent: "hf_XAG", jin10: "XAGUSD" }, defaultWatch: true },
  { id: "commodity:spot:XPTUSD", symbol: "XPTUSD", name: { zh: "现货铂金", en: "Spot Platinum" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XPT", tencent: "hf_XPT", jin10: "XPTUSD" } },
  { id: "commodity:spot:XPDUSD", symbol: "XPDUSD", name: { zh: "现货钯金", en: "Spot Palladium" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XPD", tencent: "hf_XPD", jin10: "XPDUSD" } },
  { id: "commodity:spot:COPPER", symbol: "COPPER", name: { zh: "现货铜", en: "Spot Copper" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: null, kind: "spot", group: "commodity", region: "GLOBAL", precision: 4, providerSymbols: { jin10: "COPPER" }, unitUnverified: true },
  { id: "futures:NYMEX:CL:continuous", symbol: "CL:continuous", name: { zh: "WTI原油连续", en: "WTI Crude" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", group: "futures", region: "US", precision: 2, providerSymbols: { sina: "hf_CL", tencent: "hf_CL" } },
  { id: "futures:ICE:BRN:continuous", symbol: "BRN:continuous", name: { zh: "布伦特原油连续", en: "Brent Crude" }, exchange: "ICE", timezone: "Europe/London", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", group: "futures", region: "GLOBAL", precision: 2, providerSymbols: { sina: "hf_OIL", tencent: "hf_OIL" } },
  { id: "futures:NYMEX:NG:continuous", symbol: "NG:continuous", name: { zh: "天然气连续", en: "Natural Gas" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/MMBtu", kind: "future_continuous", group: "futures", region: "US", precision: 3, providerSymbols: { sina: "hf_NG", tencent: "hf_NG" } },
  { id: "futures:COMEX:HG:continuous", symbol: "HG:continuous", name: { zh: "美铜连续", en: "COMEX Copper" }, exchange: "COMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USc/lb", kind: "future_continuous", group: "futures", region: "US", precision: 4, providerSymbols: { sina: "hf_HG", tencent: "hf_HG" }, unitUnverified: true },
  /* 外汇 ID 形态 fx:<基础币>:<计价币>（market=基础币、symbol 段=计价币，与 index:SSE:000001 同构；symbol 字段是货币对串）。
     沿用 V3 的 9 个 ID 不改名；V4 新增 8 对同一形态。 */
  { id: "fx:EUR:USD", symbol: "EURUSD", name: { zh: "欧元/美元", en: "EUR/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_seurusd", tencent: "whEURUSD", frankfurter: "EUR/USD", jin10: "EURUSD" } },
  { id: "fx:USD:JPY", symbol: "USDJPY", name: { zh: "美元/日元", en: "USD/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "fx_susdjpy", tencent: "whUSDJPY", frankfurter: "USD/JPY", jin10: "USDJPY" }, defaultWatch: true },
  { id: "fx:GBP:USD", symbol: "GBPUSD", name: { zh: "英镑/美元", en: "GBP/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_sgbpusd", tencent: "whGBPUSD", frankfurter: "GBP/USD", jin10: "GBPUSD" } },
  { id: "fx:USD:CNH", symbol: "USDCNH", name: { zh: "美元/离岸人民币", en: "USD/CNH" }, exchange: "OTC", timezone: "UTC", currency: "CNH", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { sina: "fx_susdcnh" } },
  { id: "fx:USD:CHF", symbol: "USDCHF", name: { zh: "美元/瑞郎", en: "USD/CHF" }, exchange: "OTC", timezone: "UTC", currency: "CHF", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdchf", tencent: "whUSDCHF", frankfurter: "USD/CHF", jin10: "USDCHF" } },
  { id: "fx:AUD:USD", symbol: "AUDUSD", name: { zh: "澳元/美元", en: "AUD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_saudusd", tencent: "whAUDUSD", frankfurter: "AUD/USD", jin10: "AUDUSD" } },
  { id: "fx:USD:CAD", symbol: "USDCAD", name: { zh: "美元/加元", en: "USD/CAD" }, exchange: "OTC", timezone: "UTC", currency: "CAD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdcad", tencent: "whUSDCAD", frankfurter: "USD/CAD", jin10: "USDCAD" } },
  { id: "fx:NZD:USD", symbol: "NZDUSD", name: { zh: "纽元/美元", en: "NZD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_snzdusd", tencent: "whNZDUSD", frankfurter: "NZD/USD", jin10: "NZDUSD" } },
  { id: "fx:USD:HKD", symbol: "USDHKD", name: { zh: "美元/港元", en: "USD/HKD" }, exchange: "OTC", timezone: "UTC", currency: "HKD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdhkd", tencent: "whUSDHKD", frankfurter: "USD/HKD", jin10: "USDHKD" } },
  { id: "fx:EUR:JPY", symbol: "EURJPY", name: { zh: "欧元/日元", en: "EUR/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "EUR/JPY" } },
  { id: "fx:EUR:GBP", symbol: "EURGBP", name: { zh: "欧元/英镑", en: "EUR/GBP" }, exchange: "OTC", timezone: "UTC", currency: "GBP", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "EUR/GBP" } },
  { id: "fx:EUR:CNY", symbol: "EURCNY", name: { zh: "欧元/人民币", en: "EUR/CNY" }, exchange: "OTC", timezone: "UTC", currency: "CNY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "EUR/CNY" } },
  { id: "fx:USD:SGD", symbol: "USDSGD", name: { zh: "美元/新加坡元", en: "USD/SGD" }, exchange: "OTC", timezone: "UTC", currency: "SGD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/SGD" } },
  { id: "fx:USD:KRW", symbol: "USDKRW", name: { zh: "美元/韩元", en: "USD/KRW" }, exchange: "OTC", timezone: "UTC", currency: "KRW", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "USD/KRW" } },
  { id: "fx:USD:INR", symbol: "USDINR", name: { zh: "美元/印度卢比", en: "USD/INR" }, exchange: "OTC", timezone: "UTC", currency: "INR", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "USD/INR" } },
  { id: "fx:USD:TRY", symbol: "USDTRY", name: { zh: "美元/土耳其里拉", en: "USD/TRY" }, exchange: "OTC", timezone: "UTC", currency: "TRY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/TRY" } },
  { id: "fx:USD:MXN", symbol: "USDMXN", name: { zh: "美元/墨西哥比索", en: "USD/MXN" }, exchange: "OTC", timezone: "UTC", currency: "MXN", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/MXN" } },
  { id: "crypto:spot:BTCUSD", symbol: "BTCUSD", name: { zh: "比特币", en: "Bitcoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "bitcoin", coinbase: "BTC-USD" }, defaultWatch: true },
  { id: "crypto:spot:ETHUSD", symbol: "ETHUSD", name: { zh: "以太坊", en: "Ethereum" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "ethereum", coinbase: "ETH-USD" } },
  { id: "crypto:spot:SOLUSD", symbol: "SOLUSD", name: { zh: "Solana", en: "Solana" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "solana", coinbase: "SOL-USD" } },
  { id: "crypto:spot:XRPUSD", symbol: "XRPUSD", name: { zh: "瑞波币", en: "XRP" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "ripple", coinbase: "XRP-USD" } },
  { id: "crypto:spot:DOGEUSD", symbol: "DOGEUSD", name: { zh: "狗狗币", en: "Dogecoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 5, providerSymbols: { coingecko: "dogecoin", coinbase: "DOGE-USD" } },
  { id: "crypto:spot:ADAUSD", symbol: "ADAUSD", name: { zh: "艾达币", en: "Cardano" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "cardano", coinbase: "ADA-USD" } },
  { id: "crypto:spot:AVAXUSD", symbol: "AVAXUSD", name: { zh: "雪崩", en: "Avalanche" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "avalanche-2", coinbase: "AVAX-USD" } },
  { id: "crypto:spot:LINKUSD", symbol: "LINKUSD", name: { zh: "Chainlink", en: "Chainlink" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "chainlink", coinbase: "LINK-USD" } },
  { id: "crypto:spot:DOTUSD", symbol: "DOTUSD", name: { zh: "波卡", en: "Polkadot" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "polkadot", coinbase: "DOT-USD" } },
  { id: "crypto:spot:LTCUSD", symbol: "LTCUSD", name: { zh: "莱特币", en: "Litecoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "litecoin", coinbase: "LTC-USD" } },
  { id: "crypto:spot:BCHUSD", symbol: "BCHUSD", name: { zh: "比特币现金", en: "Bitcoin Cash" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "bitcoin-cash", coinbase: "BCH-USD" } },
  { id: "crypto:spot:SUIUSD", symbol: "SUIUSD", name: { zh: "Sui", en: "Sui" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "sui", coinbase: "SUI-USD" } },
  { id: "crypto:spot:HYPEUSD", symbol: "HYPEUSD", name: { zh: "Hyperliquid", en: "Hyperliquid" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "hyperliquid", coinbase: "HYPE-USD" } },
  { id: "crypto:spot:POLUSD", symbol: "POLUSD", name: { zh: "Polygon", en: "Polygon" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "polygon-ecosystem-token", coinbase: "POL-USD" } },
  { id: "crypto:spot:SHIBUSD", symbol: "SHIBUSD", name: { zh: "柴犬币", en: "Shiba Inu" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 7, providerSymbols: { coingecko: "shiba-inu", coinbase: "SHIB-USD" } },
  { id: "index:SSE:000001", symbol: "000001", name: { zh: "上证指数", en: "SSE Composite" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sh000001", tencent: "sh000001", jin10: "000001", hithink: "000001.SH" }, defaultWatch: true },
  { id: "index:CSI:000300", symbol: "000300", name: { zh: "沪深300", en: "CSI 300" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sh000300", tencent: "sh000300", jin10: "000300", hithink: "000300.SH" } },
  { id: "index:CSI:000905", symbol: "000905", name: { zh: "中证500", en: "CSI 500" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: { sina: "sh000905", tencent: "sh000905", hithink: "000905.SH" } },
  { id: "index:SSE:000688", symbol: "000688", name: { zh: "科创50", en: "STAR 50" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: { sina: "sh000688", tencent: "sh000688", hithink: "000688.SH" } },
  { id: "index:SZSE:399001", symbol: "399001", name: { zh: "深证成指", en: "SZSE Component" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sz399001", tencent: "sz399001", jin10: "399001", hithink: "399001.SZ" } },
  { id: "index:SZSE:399006", symbol: "399006", name: { zh: "创业板指", en: "ChiNext" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sz399006", tencent: "sz399006", jin10: "399006", hithink: "399006.SZ" } },
  { id: "index:HKEX:HSI", symbol: "HSI", name: { zh: "恒生指数", en: "Hang Seng" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: {  sina: "rt_hkHSI", tencent: "hkHSI", jin10: "HSI" }, defaultWatch: true },
  { id: "index:HKEX:HSTECH", symbol: "HSTECH", name: { zh: "恒生科技", en: "Hang Seng Tech" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: { sina: "rt_hkHSTECH", tencent: "hkHSTECH" } },
  { id: "index:HKEX:HSCEI", symbol: "HSCEI", name: { zh: "国企指数", en: "Hang Seng CEI" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: { sina: "rt_hkHSCEI", tencent: "hkHSCEI" } },
  { id: "index:US:DJI", symbol: "DJI", name: { zh: "道琼斯", en: "Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: {  tencent: "usDJI", jin10: "DJI" } },
  { id: "index:US:SPX", symbol: "SPX", name: { zh: "标普500", en: "S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: {  tencent: "usINX", jin10: "SPX" }, defaultWatch: true },
  { id: "index:US:NDX", symbol: "NDX", name: { zh: "纳斯达克100", en: "Nasdaq 100" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: { tencent: "usNDX" } },
  { id: "index:JP:N225", symbol: "N225", name: { zh: "日经225", en: "Nikkei 225" }, exchange: "TSE", timezone: "Asia/Tokyo", currency: "JPY", quoteUnit: "点", kind: "index", group: "index", region: "JP", precision: 2, providerSymbols: { jin10: "N225" } },
  { id: "index:UK:FTSE", symbol: "FTSE", name: { zh: "富时100", en: "FTSE 100" }, exchange: "LSE", timezone: "Europe/London", currency: "GBp", quoteUnit: "点", kind: "index", group: "index", region: "UK", precision: 2, providerSymbols: { jin10: "FTSE" }, unitUnverified: true },
  { id: "index:DE:GDAXI", symbol: "GDAXI", name: { zh: "德国DAX", en: "DAX" }, exchange: "XETR", timezone: "Europe/Berlin", currency: "EUR", quoteUnit: "点", kind: "index", group: "index", region: "EU", precision: 2, providerSymbols: { jin10: "GDAXI" } },
  { id: "index:FR:FCHI", symbol: "FCHI", name: { zh: "法国CAC40", en: "CAC 40" }, exchange: "EURONEXT", timezone: "Europe/Paris", currency: "EUR", quoteUnit: "点", kind: "index", group: "index", region: "EU", precision: 2, providerSymbols: { jin10: "FCHI" } },
  { id: "index:KR:KS11", symbol: "KS11", name: { zh: "韩国KOSPI", en: "KOSPI" }, exchange: "KRX", timezone: "Asia/Seoul", currency: "KRW", quoteUnit: "点", kind: "index", group: "index", region: "KR", precision: 2, providerSymbols: { jin10: "KS11" } },
  { id: "index:AU:AXJO", symbol: "AXJO", name: { zh: "澳洲ASX200", en: "ASX 200" }, exchange: "ASX", timezone: "Australia/Sydney", currency: "AUD", quoteUnit: "点", kind: "index", group: "index", region: "AU", precision: 2, providerSymbols: { jin10: "AXJO" } },
  { id: "index:BR:BVSP", symbol: "BVSP", name: { zh: "巴西Bovespa", en: "Bovespa" }, exchange: "B3", timezone: "America/Sao_Paulo", currency: "BRL", quoteUnit: "点", kind: "index", group: "index", region: "BR", precision: 2, providerSymbols: { jin10: "BVSP" } },
  { id: "equity:US:AAPL", symbol: "AAPL", name: { zh: "苹果", en: "Apple" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "AAPL", tickflow: "AAPL.US" } },
  { id: "equity:US:MSFT", symbol: "MSFT", name: { zh: "微软", en: "Microsoft" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "MSFT", tickflow: "MSFT.US" } },
  { id: "equity:US:NVDA", symbol: "NVDA", name: { zh: "英伟达", en: "NVIDIA" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "NVDA", tickflow: "NVDA.US" } },
  { id: "equity:US:GOOGL", symbol: "GOOGL", name: { zh: "谷歌 A", en: "Alphabet (A)" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "GOOGL", tickflow: "GOOGL.US" } },
  { id: "equity:US:AMZN", symbol: "AMZN", name: { zh: "亚马逊", en: "Amazon" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "AMZN", tickflow: "AMZN.US" } },
  { id: "equity:US:META", symbol: "META", name: { zh: "Meta", en: "Meta Platforms" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "META", tickflow: "META.US" } },
  { id: "equity:US:TSLA", symbol: "TSLA", name: { zh: "特斯拉", en: "Tesla" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "TSLA", tickflow: "TSLA.US" } },
  { id: "equity:US:JPM", symbol: "JPM", name: { zh: "摩根大通", en: "JPMorgan Chase" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "JPM", tickflow: "JPM.US" } },
  { id: "equity:US:V", symbol: "V", name: { zh: "Visa", en: "Visa" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "V", tickflow: "V.US" } },
  { id: "equity:US:KO", symbol: "KO", name: { zh: "可口可乐", en: "Coca-Cola" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "KO", tickflow: "KO.US" } },
  { id: "equity:US:XOM", symbol: "XOM", name: { zh: "埃克森美孚", en: "Exxon Mobil" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "XOM", tickflow: "XOM.US" } },
  { id: "equity:US:WMT", symbol: "WMT", name: { zh: "沃尔玛", en: "Walmart" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "WMT", tickflow: "WMT.US" } },
  { id: "etf:US:SPY", symbol: "SPY", name: { zh: "标普500 ETF", en: "SPDR S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "SPY", tickflow: "SPY.US" } },
  { id: "etf:US:QQQ", symbol: "QQQ", name: { zh: "纳指100 ETF", en: "Invesco QQQ" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "QQQ", tickflow: "QQQ.US" } },
  { id: "etf:US:DIA", symbol: "DIA", name: { zh: "道指 ETF", en: "SPDR Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "DIA", tickflow: "DIA.US" } },
  { id: "etf:US:IWM", symbol: "IWM", name: { zh: "罗素2000 ETF", en: "iShares Russell 2000" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "IWM", tickflow: "IWM.US" } },
  { id: "etf:US:VTI", symbol: "VTI", name: { zh: "全市场 ETF", en: "Vanguard Total Market" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "VTI", tickflow: "VTI.US" } },
  { id: "etf:US:GLD", symbol: "GLD", name: { zh: "黄金 ETF", en: "SPDR Gold Shares" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "GLD", tickflow: "GLD.US" } },
  { id: "etf:US:SLV", symbol: "SLV", name: { zh: "白银 ETF", en: "iShares Silver Trust" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "SLV", tickflow: "SLV.US" } },
  { id: "etf:US:TLT", symbol: "TLT", name: { zh: "20年美债 ETF", en: "iShares 20+ Year Treasury" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "TLT", tickflow: "TLT.US" } },
  { id: "etf:US:XLK", symbol: "XLK", name: { zh: "科技板块", en: "Technology Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLK", tickflow: "XLK.US" } },
  { id: "etf:US:XLF", symbol: "XLF", name: { zh: "金融板块", en: "Financial Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLF", tickflow: "XLF.US" } },
  { id: "etf:US:XLE", symbol: "XLE", name: { zh: "能源板块", en: "Energy Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLE", tickflow: "XLE.US" } },
  { id: "etf:US:XLV", symbol: "XLV", name: { zh: "医疗板块", en: "Health Care Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLV", tickflow: "XLV.US" } },
  { id: "etf:US:XLY", symbol: "XLY", name: { zh: "可选消费板块", en: "Consumer Discretionary Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLY", tickflow: "XLY.US" } },
  { id: "etf:US:XLI", symbol: "XLI", name: { zh: "工业板块", en: "Industrial Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLI", tickflow: "XLI.US" } },
  { id: "etf:US:XLP", symbol: "XLP", name: { zh: "必需消费板块", en: "Consumer Staples Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLP", tickflow: "XLP.US" } },
  { id: "etf:US:XLU", symbol: "XLU", name: { zh: "公用事业板块", en: "Utilities Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLU", tickflow: "XLU.US" } },
  { id: "etf:US:XLRE", symbol: "XLRE", name: { zh: "房地产板块", en: "Real Estate Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLRE", tickflow: "XLRE.US" } },
  { id: "etf:US:XLC", symbol: "XLC", name: { zh: "通信服务板块", en: "Communication Services Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLC", tickflow: "XLC.US" } },
  { id: "etf:US:XLB", symbol: "XLB", name: { zh: "原材料板块", en: "Materials Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLB", tickflow: "XLB.US" } },
  { id: "equity:SSE:600519", symbol: "600519", name: { zh: "贵州茅台", en: "Kweichow Moutai" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "600519.SH", hithink: "600519.SH" } },
  { id: "equity:SZSE:000001", symbol: "000001", name: { zh: "平安银行", en: "Ping An Bank" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "000001.SZ", hithink: "000001.SZ" } },
  { id: "equity:SZSE:300750", symbol: "300750", name: { zh: "宁德时代", en: "CATL" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "300750.SZ", hithink: "300750.SZ" } },
  { id: "equity:SSE:601318", symbol: "601318", name: { zh: "中国平安", en: "Ping An Insurance" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "601318.SH", hithink: "601318.SH" } },
  { id: "equity:SSE:600036", symbol: "600036", name: { zh: "招商银行", en: "China Merchants Bank" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "600036.SH", hithink: "600036.SH" } },
  { id: "equity:SZSE:000858", symbol: "000858", name: { zh: "五粮液", en: "Wuliangye" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "000858.SZ", hithink: "000858.SZ" } },
  { id: "etf:SSE:510300", symbol: "510300", name: { zh: "沪深300ETF", en: "CSI 300 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "510300.SH", hithink: "510300.SH" } },
  { id: "etf:SSE:510500", symbol: "510500", name: { zh: "中证500ETF", en: "CSI 500 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "510500.SH", hithink: "510500.SH" } },
  { id: "etf:SZSE:159915", symbol: "159915", name: { zh: "创业板ETF", en: "ChiNext ETF" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "159915.SZ", hithink: "159915.SZ" } },
  { id: "etf:SSE:588000", symbol: "588000", name: { zh: "科创50ETF", en: "STAR 50 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "588000.SH", hithink: "588000.SH" } },
  { id: "equity:HKEX:0700", symbol: "0700", name: { zh: "腾讯控股", en: "Tencent Holdings" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "0700.HK" } },
  { id: "equity:HKEX:9988", symbol: "9988", name: { zh: "阿里巴巴", en: "Alibaba Group" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "9988.HK" } },
  { id: "equity:HKEX:0005", symbol: "0005", name: { zh: "汇丰控股", en: "HSBC Holdings" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "0005.HK" } },
  { id: "equity:HKEX:1299", symbol: "1299", name: { zh: "友邦保险", en: "AIA Group" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "1299.HK" } },
  { id: "equity:HKEX:3690", symbol: "3690", name: { zh: "美团", en: "Meituan" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "3690.HK" } },
  { id: "equity:HKEX:1810", symbol: "1810", name: { zh: "小米集团", en: "Xiaomi Corp" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "1810.HK" } },
  { id: "macro:US:DGS10", symbol: "DGS10", name: { zh: "10年期美债收益率", en: "US 10Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "10 Yr", fred: "DGS10" }, frequency: "daily", defaultWatch: true },
  { id: "macro:US:DGS2", symbol: "DGS2", name: { zh: "2年期美债收益率", en: "US 2Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "2 Yr", fred: "DGS2" }, frequency: "daily" },
  { id: "macro:US:DGS30", symbol: "DGS30", name: { zh: "30年期美债收益率", en: "US 30Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "30 Yr", fred: "DGS30" }, frequency: "daily" },
  { id: "macro:US:T10Y2Y", symbol: "T10Y2Y", name: { zh: "10Y−2Y 期限利差", en: "10Y−2Y Treasury Spread" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "10 Yr-2 Yr", fred: "T10Y2Y" }, frequency: "daily" },
  { id: "macro:US:DFF", symbol: "DFF", name: { zh: "联邦基金有效利率", en: "Effective Federal Funds Rate" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { fred: "DFF" }, frequency: "daily" },
  { id: "macro:US:CPIAUCSL", symbol: "CPIAUCSL", name: { zh: "CPI（城市消费者，季调）", en: "CPI (All Urban Consumers, SA)" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "index", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { fred: "CPIAUCSL" }, frequency: "monthly" },
  { id: "macro:US:UNRATE", symbol: "UNRATE", name: { zh: "失业率", en: "Unemployment Rate" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 1, providerSymbols: { fred: "UNRATE" }, frequency: "monthly" },
  { id: "macro:US:PAYEMS", symbol: "PAYEMS", name: { zh: "非农就业人数", en: "Total Nonfarm Payrolls" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "千人", kind: "macro", group: "macro", region: "US", precision: 0, providerSymbols: { fred: "PAYEMS" }, frequency: "monthly" },
  { id: "macro:US:DTWEXBGS", symbol: "DTWEXBGS", name: { zh: "美元指数（联储广义）", en: "Nominal Broad U.S. Dollar Index" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "index", kind: "macro", group: "macro", region: "US", precision: 4, providerSymbols: { fred: "DTWEXBGS" }, frequency: "daily" },
  { id: "macro:US:GDPC1", symbol: "GDPC1", name: { zh: "实际 GDP", en: "Real GDP" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "十亿 2017 美元", kind: "macro", group: "macro", region: "US", precision: 1, providerSymbols: { fred: "GDPC1" }, frequency: "quarterly" },
  /* 美国财政部票面收益率曲线（ustreasury，免 key 官方源）：与 DGS2 / DGS10 / DGS30 / T10Y2Y 是同一观测量（逐观察日与
   * FRED 样本相等，见运行现场 s2/wire-samples/probe/ust-fred-compare.json），那四项另挂 ustreasury 符号互为来源；
   * 下面是财政部文件独有、FRED 符号未经核实故不登记的期限。providerSymbols.ustreasury = 官方 CSV 的列名（逐字核对）。 */
  { id: "macro:US:UST1M", symbol: "UST1M", name: { zh: "1个月美债收益率", en: "US 1-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "1 Mo" }, frequency: "daily" },
  { id: "macro:US:UST2M", symbol: "UST2M", name: { zh: "2个月美债收益率", en: "US 2-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "2 Mo" }, frequency: "daily" },
  { id: "macro:US:UST3M", symbol: "UST3M", name: { zh: "3个月美债收益率", en: "US 3-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "3 Mo" }, frequency: "daily" },
  { id: "macro:US:UST6M", symbol: "UST6M", name: { zh: "6个月美债收益率", en: "US 6-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "6 Mo" }, frequency: "daily" },
  { id: "macro:US:UST1Y", symbol: "UST1Y", name: { zh: "1年期美债收益率", en: "US 1-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "1 Yr" }, frequency: "daily" },
  { id: "macro:US:UST3Y", symbol: "UST3Y", name: { zh: "3年期美债收益率", en: "US 3-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "3 Yr" }, frequency: "daily" },
  { id: "macro:US:UST5Y", symbol: "UST5Y", name: { zh: "5年期美债收益率", en: "US 5-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "5 Yr" }, frequency: "daily" },
  { id: "macro:US:UST7Y", symbol: "UST7Y", name: { zh: "7年期美债收益率", en: "US 7-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "7 Yr" }, frequency: "daily" },
  { id: "macro:US:UST20Y", symbol: "UST20Y", name: { zh: "20年期美债收益率", en: "US 20-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "20 Yr" }, frequency: "daily" },
];


/* 索引：无原型宿主查表，继承属性名穿透不了（MC-CORE-02）。 */
const MKT_INSTRUMENT_BY_ID = Object.create(null);
for (const ins of MKT_INSTRUMENTS) MKT_INSTRUMENT_BY_ID[ins.id] = ins;

const MKT_INSTRUMENT_BY_PROVIDER = Object.create(null);
function mktIndexProviderSymbols(ins) {
  for (const pid of Object.keys(ins.providerSymbols)) {
    const sym = ins.providerSymbols[pid];
    if (!sym) continue;
    let table = MKT_INSTRUMENT_BY_PROVIDER[pid];
    if (!table) { table = Object.create(null); MKT_INSTRUMENT_BY_PROVIDER[pid] = table; }
    table[sym] = ins.id;
  }
}
for (const ins of MKT_INSTRUMENTS) mktIndexProviderSymbols(ins);

/* ---- 自定义资产（V4：用户经在线搜索添加；只存标识符与显示名，不含任何行情） ---- */
/* 目录是只读常量，自定义资产登记在独立的运行期索引里：条目形态受 mktNormalizeCustomInstrument 严格校验，
 * 与内置目录同一 ID 即拒绝（内置目录优先），同一进程内幂等。上限 MKT_LIMITS.customInstrumentsMax。 */
/* 市场命名空间 → 币种 / 时区的事实（ID 第二段是市场命名空间：上交所的股票以人民币计价、按上海时间交易，
 * 这是市场的事实，不是猜测）。条目没给 currency / timezone 时按它补；不在表里的市场不猜（币种 null、时区 UTC）。
 * THS 是同花顺指数 / 板块（由 A 股成分股算出）：人民币口径、北京时间，没有对应交易所。 */
const MKT_CUSTOM_MARKET_FACTS = Object.create(null);
MKT_CUSTOM_MARKET_FACTS.SSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.CSI = { currency: "CNY", timezone: "Asia/Shanghai" };   // 中证指数（目录里沪深 300 / 中证 500 的命名空间）
MKT_CUSTOM_MARKET_FACTS.SZSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.BSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.THS = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.HKEX = { currency: "HKD", timezone: "Asia/Hong_Kong" };
MKT_CUSTOM_MARKET_FACTS.US = { currency: "USD", timezone: "America/New_York" };
MKT_CUSTOM_MARKET_FACTS.spot = { currency: "USD", timezone: "UTC" };   // 现货加密（coingecko 在线候选拼出的 crypto:spot:*，与内置同口径）
const MKT_CUSTOM_INSTRUMENTS = Object.create(null);   // id → ins（无原型）
function mktNormalizeCustomInstrument(raw) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  const m = /^(commodity|futures|fx|crypto|index|equity|etf):([A-Za-z0-9]{1,12}):([A-Za-z0-9._-]{1,24})$/.exec(id);
  if (!m || mktIsOwn(MKT_INSTRUMENT_BY_ID, id)) return null;             // 形态不符或与内置目录撞名：拒绝
  const assetType = m[1];
  const market = m[2];
  const symbol = m[3];
  const nameZh = typeof raw.name === "string" ? raw.name.trim() : (raw.name && typeof raw.name.zh === "string" ? raw.name.zh.trim() : "");
  const nameEn = raw.name && typeof raw.name.en === "string" && raw.name.en.trim() !== "" ? raw.name.en.trim() : nameZh;
  if (!nameZh || nameZh.length > 40 || nameEn.length > 60) return null;
  const ps = raw.providerSymbols && typeof raw.providerSymbols === "object" && !Array.isArray(raw.providerSymbols) ? raw.providerSymbols : null;
  if (!ps) return null;
  const clean = Object.create(null);
  for (const pid of Object.keys(ps)) {
    if (!/^[a-z0-9-]{1,24}$/.test(pid)) return null;
    const sym = ps[pid];
    if (typeof sym !== "string" || sym === "" || sym.length > 48) return null;
    clean[pid] = sym;
  }
  const exchange = typeof raw.exchange === "string" && /^[A-Za-z0-9]{1,12}$/.test(raw.exchange) ? raw.exchange : market;
  const facts = mktIsOwn(MKT_CUSTOM_MARKET_FACTS, market) || null;
  const currency = typeof raw.currency === "string" && /^[A-Z]{3}$/.test(raw.currency) ? raw.currency
    : (facts ? facts.currency : null);                     // 没给：按市场事实补；不在表里的市场不猜
  const tz = typeof raw.timezone === "string" && /^[A-Za-z_]+(\/[A-Za-z_+\-]+){0,2}$/.test(raw.timezone) ? raw.timezone
    : (facts ? facts.timezone : "UTC");
  return {
    id,
    symbol,
    name: { zh: nameZh, en: nameEn },
    exchange,
    timezone: tz,
    currency,
    quoteUnit: assetType === "fx" ? "rate" : assetType === "index" ? "点" : currency,   // 指数是点位不是货币金额（与内置指数同口径）
    kind: assetType,
    group: assetType,
    region: market,
    precision: 4,
    providerSymbols: clean,
    custom: true,
  };
}
function mktRegisterCustomInstruments(list) {
  if (!Array.isArray(list)) return { added: 0, rejected: 0, removed: 0 };
  const next = Object.create(null);
  let rejected = 0;
  for (const raw of list.slice(0, MKT_LIMITS.customInstrumentsMax)) {
    const ins = mktNormalizeCustomInstrument(raw);
    if (!ins) { rejected++; continue; }
    next[ins.id] = ins;
  }
  let removed = 0;
  for (const id of Object.keys(MKT_CUSTOM_INSTRUMENTS)) {
    if (!next[id]) { removed++; delete MKT_CUSTOM_INSTRUMENTS[id]; }
  }
  let added = 0;
  let updated = 0;
  for (const id of Object.keys(next)) {
    if (!MKT_CUSTOM_INSTRUMENTS[id]) added++;
    else if (JSON.stringify(MKT_CUSTOM_INSTRUMENTS[id]) !== JSON.stringify(next[id])) updated++;   // 同 id 改了名称/符号：provider 索引要重建
    MKT_CUSTOM_INSTRUMENTS[id] = next[id];
  }
  return { added, rejected, removed, updated };
}
function mktCustomInstruments() {
  return Object.keys(MKT_CUSTOM_INSTRUMENTS).map((id) => MKT_CUSTOM_INSTRUMENTS[id]);
}
/* 全量目录（内置 + 自定义）的只读数组视图：登记表重建 provider 时用。 */
function mktAllInstruments() {
  const custom = mktCustomInstruments();
  return custom.length ? MKT_INSTRUMENTS.concat(custom) : MKT_INSTRUMENTS;
}

/* 查目录：未登记 → undefined（fail-closed，调用方回 unsupported 零请求）。 */
function mktInstrumentOf(id) {
  if (typeof id !== "string" || id === "") return undefined;
  return mktIsOwn(MKT_INSTRUMENT_BY_ID, id) || mktIsOwn(MKT_CUSTOM_INSTRUMENTS, id);
}

/* provider 符号 → instrumentId（quote.batch 逐项归一用）；未登记符号 → undefined。 */
function mktInstrumentIdByProviderSymbol(providerId, symbol) {
  const table = MKT_INSTRUMENT_BY_PROVIDER[providerId];
  if (!table || typeof symbol !== "string" || symbol === "") return undefined;
  return mktIsOwn(table, symbol);
}

/* 熔断键的 market 维（引擎分册 §2.4 四元键）：取资产目录的 exchange（OTC / NYMEX / SSE …，与 MC-SVC-11 的键形
 * 一致）。 */
function mktInstrumentMarket(ins) {
  if (!ins || typeof ins.exchange !== "string" || !ins.exchange) return "global";
  return ins.exchange;
}

/* 等价性判定唯一入口：只有同一 instrumentId 等价（契约分册 §2 规则 1–3）。 */
function mktSameInstrument(a, b) {
  return typeof a === "string" && a === b;
}

/* 默认自选（ID 形态）＝目录里标 defaultWatch 的行：直接从同一份表派生，永不漂移。
   V4：这 8 项就是契约 §8.1 的首次启动精选预设（挂载 PRESET_WATCHLIST / 主进程域同名预设的集合必须与它一致，顺序以预设为准）。 */
const MKT_DEFAULT_WATCHLIST = MKT_INSTRUMENTS.filter((ins) => ins.defaultWatch === true).map((ins) => ins.id);
const MKT_DEFAULT_CHIP_INSTRUMENT = "commodity:spot:XAUUSD";

/* instrument.search 的本地检索（零请求）：keyword 命中 symbol / 中文名 / 英文名 / id（大小写不敏感）；
 * market 可按 exchange / kind / group / region 过滤；offset/limit 分页，page 回传 total。
 * 每条带 providerIds（目录里登记了该资产的源，按默认优先级排序）——「目录可用」与「报价可用」由调用方
 * 对照在册数据源区分，这里不联网。 */
function mktSearchInstruments(keyword, market, limit, offset) {
  const kw = String(keyword == null ? "" : keyword).trim().toLowerCase();
  const cap = limit == null ? 20 : limit;
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const mk = market ? String(market).toLowerCase() : "";
  const out = [];
  let total = 0;
  const all = mktAllInstruments();
  for (const ins of all) {
    if (mk) {
      const fields = [ins.exchange, ins.kind, ins.group, ins.region].map((x) => String(x == null ? "" : x).toLowerCase());
      if (fields.indexOf(mk) < 0) continue;
    }
    const hay = (ins.symbol + " " + ins.name.zh + " " + ins.name.en + " " + ins.id).toLowerCase();
    if (kw && hay.indexOf(kw) < 0) continue;
    if (total >= off && out.length < cap) {
      out.push({
        instrumentId: ins.id, symbol: ins.symbol, name: ins.name, exchange: ins.exchange,
        currency: ins.currency, quoteUnit: ins.quoteUnit, kind: ins.kind, group: ins.group, region: ins.region,
        providerIds: Object.keys(ins.providerSymbols), custom: ins.custom === true,
      });
    }
    total++;
  }
  return { items: out, total, offset: off, limit: cap };
}
/* core/05-indicators.cjs —— 纯函数指标库（V4-07）：周/月 K 聚合、SMA/EMA/BOLL(总体标准差)/
 * MACD/RSI(Wilder)/KDJ、区间统计与同口径归一化对比。全部纯函数、无全局可变状态；
 * warm-up 不足或窗口含缺失值输出 null，绝不插假点、绝不伪造 0（M10）。 */
"use strict";

/* ---------- 周/月 K 聚合 ---------- */

/* UTC 周一归桶（ISO 周，周一为一周之首）：返回该日所在周的周一的 epoch-day 序号。
 * 1970-01-01 是周四 → dow = (dayIndex + 4) % 7（0=周日…6=周六）。 */
function mktWeekMondayIndex(ts) {
  const dayIndex = Math.floor(ts / 86400e3);
  const dow = (dayIndex + 4) % 7;
  return dayIndex - ((dow + 6) % 7);
}

/* UTC 月归桶键：year*12 + (month-1)；startTs = 该月 1 日 UTC 零点。 */
function mktMonthBucketKey(ts) {
  const d = new Date(ts);
  return { key: d.getUTCFullYear() * 12 + d.getUTCMonth(), startTs: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) };
}

function mktAggRow(timestamp, open, high, low, close, volume, barCount, interval, endTimestamp, partial, adjustment) {
  return {
    timestamp,
    open,
    high,
    low,
    close,
    volume,
    barCount,
    interval,
    endTimestamp,
    partial,
    adjustment: adjustment == null || adjustment === "" ? "none" : adjustment,
  };
}

/* dailyBars → "1d"（逐行清洗拷贝）/"1w"（ISO 周桶）/"1M"（YYYY-MM 桶）。
 * 脏行（timestamp/open/high/low/close 任一非有限）直接忽略；按 timestamp 升序处理；
 * 输入空或非数组返回 []。volume 仅当桶内所有 bar 均有非负有限 volume 且单位一致时求和，否则 null。
 * partial：仅当 opts.nowMs 落在该桶的周期边界内（周未走完/月未走完）为 true，历史已完成周期为 false。 */
function mktAggregateOhlc(dailyBars, targetInterval, opts) {
  if (!Array.isArray(dailyBars)) return [];
  const interval = targetInterval == null ? "1d" : String(targetInterval);
  if (interval !== "1d" && interval !== "1w" && interval !== "1M") return [];
  const nowMs = opts != null && typeof opts === "object" ? mktNum(opts.nowMs) : null;

  const bars = [];
  for (const raw of dailyBars) {
    const b = raw == null || typeof raw !== "object" ? null : raw;
    if (!b) continue;
    const ts = mktNum(b.timestamp);
    const open = mktNum(b.open);
    const high = mktNum(b.high);
    const low = mktNum(b.low);
    const close = mktNum(b.close);
    if (ts == null || open == null || high == null || low == null || close == null) continue;
    bars.push({
      timestamp: Math.floor(ts),
      open,
      high,
      low,
      close,
      volume: mktNum(b.volume),
      volumeUnit: b.volumeUnit == null ? null : String(b.volumeUnit),
      adjustment: b.adjustment == null ? null : String(b.adjustment),
    });
  }
  bars.sort((a, b) => a.timestamp - b.timestamp);
  if (bars.length === 0) return [];

  const partialOf = (startTs, endTs) => (nowMs != null && nowMs >= startTs && nowMs < endTs ? true : false);

  if (interval === "1d") {
    return bars.map((b) => {
      const startTs = Math.floor(b.timestamp / 86400e3) * 86400e3;
      let vol = b.volume;
      if (vol != null && vol < 0) vol = null;
      return mktAggRow(b.timestamp, b.open, b.high, b.low, b.close, vol, 1, interval, b.timestamp, partialOf(startTs, startTs + 86400e3), b.adjustment);
    });
  }

  const order = [];
  const buckets = Object.create(null);
  const starts = Object.create(null);
  for (const b of bars) {
    let key, startTs;
    if (interval === "1w") {
      key = mktWeekMondayIndex(b.timestamp);
      startTs = key * 86400e3;
    } else {
      const mk = mktMonthBucketKey(b.timestamp);
      key = mk.key;
      startTs = mk.startTs;
    }
    if (buckets[key] == null) {
      buckets[key] = [];
      starts[key] = startTs;
      order.push(key);
    }
    buckets[key].push(b);
  }

  const out = [];
  for (const key of order) {
    const group = buckets[key];
    const first = group[0];
    const last = group[group.length - 1];
    let hh = -Infinity;
    let ll = Infinity;
    for (const g of group) {
      if (g.high > hh) hh = g.high;
      if (g.low < ll) ll = g.low;
    }
    let volSum = 0;
    let volOk = true;
    let unit;
    for (const g of group) {
      if (g.volume == null || g.volume < 0) { volOk = false; break; }
      if (unit === undefined) unit = g.volumeUnit;
      else if (unit !== g.volumeUnit) { volOk = false; break; }
      volSum += g.volume;
    }
    const startTs = starts[key];
    const endTs = interval === "1w"
      ? startTs + 7 * 86400e3
      : Date.UTC(Math.floor(key / 12), (key % 12) + 1, 1);   // 次月 1 日（12 月由 Date.UTC 进位到次年 1 月）
    out.push(mktAggRow(first.timestamp, first.open, hh, ll, last.close, volOk ? volSum : null, group.length, interval, last.timestamp, partialOf(startTs, endTs), first.adjustment));
  }
  return out;
}

/* ---------- 均线族 ---------- */

/* SMA：完整 period 个连续有限数值的算术均值；不足 warm-up 或窗口含 null → null。 */
function mktCalcSMA(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period));
  if (!Number.isSafeInteger(p) || p <= 0) return nums.map(() => null);
  const out = new Array(nums.length).fill(null);
  let sum = 0;
  let bad = 0;
  const v = nums.map(mktNum);
  for (let i = 0; i < nums.length; i++) {
    if (v[i] == null) bad++;
    else sum += v[i];
    if (i >= p) {
      if (v[i - p] == null) bad--;
      else sum -= v[i - p];
    }
    if (i >= p - 1 && bad === 0) out[i] = sum / p;
  }
  return out;
}

/* EMA：alpha = 2/(period+1)；遇 null 断段（输出 null 并重置）；每段前 period 个有效值的
 * 第 period 位以这 period 个点的 SMA 初始化，之后 ema = val*alpha + prevEma*(1-alpha) 递推。 */
function mktCalcEMA(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period));
  if (!Number.isSafeInteger(p) || p <= 0) return nums.map(() => null);
  const alpha = 2 / (p + 1);
  const out = new Array(nums.length).fill(null);
  let ema = null;
  let runSum = 0;
  let runLen = 0;
  for (let i = 0; i < nums.length; i++) {
    const x = mktNum(nums[i]);
    if (x == null) {
      ema = null;
      runSum = 0;
      runLen = 0;
      continue;
    }
    if (ema == null) {
      runSum += x;
      runLen++;
      if (runLen === p) {
        ema = runSum / p;
        out[i] = ema;
      }
    } else {
      ema = x * alpha + ema * (1 - alpha);
      out[i] = ema;
    }
  }
  return out;
}

/* BOLL：中轨 = SMA(period)；带宽 = k × 总体标准差 sqrt(Σ(x-mid)^2 / period)。
 * 返回 { mid, upper, lower }，窗口不满或含缺值对应位均 null。 */
function mktCalcBOLL(values, period, k) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period == null ? 20 : period));
  const kk = mktNum(k) == null ? 2 : mktNum(k);
  const mid = mktCalcSMA(nums, p);
  const upper = new Array(nums.length).fill(null);
  const lower = new Array(nums.length).fill(null);
  for (let i = p - 1; i < nums.length; i++) {
    const m = mid[i];
    if (m == null) continue;
    let sq = 0;
    let ok = true;
    for (let j = i - p + 1; j <= i; j++) {
      if (vNum(nums[j]) == null) { ok = false; break; }
      const d = vNum(nums[j]) - m;
      sq += d * d;
    }
    if (!ok) continue;
    const sd = Math.sqrt(sq / p);
    upper[i] = m + kk * sd;
    lower[i] = m - kk * sd;
  }
  return { mid, upper, lower };
}

/* 数值窄解析（指标内部）：number 且有限 → 数值，其余 → null（不经字符串）。 */
function vNum(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/* MACD：dif = EMA(fast) − EMA(slow)；dea = EMA(dif, signal)；hist = 2×(dif−dea)。 */
function mktCalcMACD(values, fast, slow, signal) {
  const nums = Array.isArray(values) ? values : [];
  const f = mktCalcEMA(nums, fast == null ? 12 : fast);
  const s = mktCalcEMA(nums, slow == null ? 26 : slow);
  const dif = nums.map((_, i) => (vNum(f[i]) == null || vNum(s[i]) == null ? null : f[i] - s[i]));
  const dea = mktCalcEMA(dif, signal == null ? 9 : signal);
  const hist = nums.map((_, i) => (vNum(dif[i]) == null || vNum(dea[i]) == null ? null : 2 * (dif[i] - dea[i])));
  return { dif, dea, hist, formula: "2*(DIF-DEA)" };
}

/* ---------- RSI（Wilder 平滑） ---------- */

function mktRsiOf(avgGain, avgLoss) {
  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

/* RSI（Wilder）：需至少 period+1 个连续有限值；null 断段重置。首段取前 period 个相邻差值的
 * avgGain/avgLoss；之后 avgGain = (avgGain*(p-1)+gain)/p 递推。 */
function mktCalcRSI(values, period) {
  const nums = Array.isArray(values) ? values : [];
  const p = Math.floor(Number(period == null ? 14 : period));
  const out = new Array(nums.length).fill(null);
  if (!Number.isSafeInteger(p) || p <= 0) return out;
  let avgGain = null;
  let avgLoss = null;
  let count = 0;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i < nums.length; i++) {
    const prev = vNum(nums[i - 1]);
    const cur = vNum(nums[i]);
    if (prev == null || cur == null) {
      avgGain = null;
      avgLoss = null;
      count = 0;
      gainSum = 0;
      lossSum = 0;
      continue;
    }
    const chg = cur - prev;
    const gain = chg > 0 ? chg : 0;
    const loss = chg < 0 ? -chg : 0;
    if (avgGain == null) {
      count++;
      gainSum += gain;
      lossSum += loss;
      if (count === p) {
        avgGain = gainSum / p;
        avgLoss = lossSum / p;
        out[i] = mktRsiOf(avgGain, avgLoss);
      }
    } else {
      avgGain = (avgGain * (p - 1) + gain) / p;
      avgLoss = (avgLoss * (p - 1) + loss) / p;
      out[i] = mktRsiOf(avgGain, avgLoss);
    }
  }
  return out;
}

/* ---------- KDJ ---------- */

/* KDJ：近 n 根最高/最低 → RSV；hh===ll（零区间）固定 rsv=50；K/D 初始 50，
 * K = ((m1-1)*prevK + rsv)/m1，D = ((m2-1)*prevD + K)/m2，J = 3K − 2D。
 * 任一 bar 缺有限 high/low/close 即断段重置（K/D 回 50）。 */
function mktCalcKDJ(bars, n, m1, m2) {
  const list = Array.isArray(bars) ? bars : [];
  const nn = Math.floor(Number(n == null ? 9 : n));
  const mm1 = Math.floor(Number(m1 == null ? 3 : m1));
  const mm2 = Math.floor(Number(m2 == null ? 3 : m2));
  const k = new Array(list.length).fill(null);
  const d = new Array(list.length).fill(null);
  const j = new Array(list.length).fill(null);
  if (!Number.isSafeInteger(nn) || nn <= 0 || !Number.isSafeInteger(mm1) || mm1 <= 0 || !Number.isSafeInteger(mm2) || mm2 <= 0) {
    return { k, d, j, zeroRangeRule: "rsv=50" };
  }
  let prevK = 50;
  let prevD = 50;
  let run = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i] == null || typeof list[i] !== "object" ? null : list[i];
    const high = b ? vNum(b.high) : null;
    const low = b ? vNum(b.low) : null;
    const close = b ? vNum(b.close) : null;
    if (high == null || low == null || close == null) {
      run = [];
      prevK = 50;
      prevD = 50;
      continue;
    }
    run.push({ high, low });
    if (run.length > nn) run.shift();
    if (run.length < nn) continue;
    let hh = -Infinity;
    let ll = Infinity;
    for (const r of run) {
      if (r.high > hh) hh = r.high;
      if (r.low < ll) ll = r.low;
    }
    const rsv = hh === ll ? 50 : ((close - ll) / (hh - ll)) * 100;
    prevK = ((mm1 - 1) * prevK + rsv) / mm1;
    prevD = ((mm2 - 1) * prevD + prevK) / mm2;
    k[i] = prevK;
    d[i] = prevD;
    j[i] = 3 * prevK - 2 * prevD;
  }
  return { k, d, j, zeroRangeRule: "rsv=50" };
}

/* ---------- 区间统计 ---------- */

/* 区间统计：close（无则 price）为点值；无有效点 → 全 null + count 0。
 * high / low 是区间的最高 / 最低价：K 线取影线（bar.high / bar.low，缺省或非数时回落到点值）——
 * 只看收盘会把上下影线漏掉；点序列（没有 high / low）与从前一致。
 * maxDrawdownPercent = max((peak − v)/peak × 100)，峰值为历史运行最高（peak>0 才计），按点值算。 */
function mktRangeStats(bars) {
  const list = Array.isArray(bars) ? bars : [];
  const vals = [];
  const highs = [];
  const lows = [];
  for (const raw of list) {
    const b = raw == null || typeof raw !== "object" ? null : raw;
    if (!b) continue;
    let x = vNum(b.close);
    if (x == null) x = vNum(b.price);
    if (x == null) continue;
    vals.push(x);
    const hi = vNum(b.high);
    const lo = vNum(b.low);
    if (hi != null) highs.push(hi);
    if (lo != null) lows.push(lo);
  }
  if (vals.length === 0) {
    return { count: 0, startPrice: null, endPrice: null, change: null, changePercent: null, high: null, low: null, maxDrawdownPercent: null };
  }
  let high = -Infinity;
  let low = Infinity;
  let peak = -Infinity;
  let maxDd = 0;
  let ddKnown = false;
  for (const x of vals.concat(highs)) if (x > high) high = x;
  for (const x of vals.concat(lows)) if (x < low) low = x;
  for (const x of vals) {
    if (x > peak) peak = x;
    if (peak > 0) {
      const dd = ((peak - x) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
      ddKnown = true;
    }
  }
  const start = vals[0];
  const end = vals[vals.length - 1];
  return {
    count: vals.length,
    startPrice: start,
    endPrice: end,
    change: end - start,
    changePercent: start > 0 ? ((end - start) / start) * 100 : null,
    high,
    low,
    maxDrawdownPercent: ddKnown ? maxDd : null,
  };
}

/* ---------- 归一化对比 ---------- */

function mktCmpSeriesMap(series) {
  const map = Object.create(null);
  for (const raw of series) {
    const p = raw == null || typeof raw !== "object" ? null : raw;
    if (!p) continue;
    const t = mktNum(p.timestamp);
    if (t == null) continue;
    let v = vNum(p.close);
    if (v == null) v = vNum(p.price);
    if (v == null) v = vNum(p.value);
    if (v == null || v <= 0) continue;   // 只保留严格正数
    map[Math.floor(t)] = v;              // 同刻重复以后到者为准
  }
  return map;
}

/* 归一化对比：100 × P / P0。拒绝 kind 为 yield/macro 与价格资产混比；双方均声明 adjustment
 * 且不一致时拒绝；只保留严格正数并按共同时间戳对齐；共同点 < 2 → { ok:false, reason }。 */
function mktCompareSeries(seriesA, seriesB, metaA, metaB) {
  if (!Array.isArray(seriesA) || !Array.isArray(seriesB)) return { ok: false, reason: "series-not-array" };
  const kindOf = (m) => (m == null || typeof m !== "object" || m.kind == null ? null : String(m.kind));
  const ka = kindOf(metaA);
  const kb = kindOf(metaB);
  if (ka === "yield" || ka === "macro" || kb === "yield" || kb === "macro") return { ok: false, reason: "kind-not-comparable" };
  const adjOf = (m) => (m == null || typeof m !== "object" || m.adjustment == null ? null : String(m.adjustment));
  const adjA = adjOf(metaA);
  const adjB = adjOf(metaB);
  if (adjA != null && adjB != null && adjA !== adjB) return { ok: false, reason: "adjustment-mismatch" };
  const mapA = mktCmpSeriesMap(seriesA);
  const mapB = mktCmpSeriesMap(seriesB);
  const tsList = [];
  for (const t of Object.keys(mapA)) {
    if (Object.prototype.hasOwnProperty.call(mapB, t)) tsList.push(Number(t));
  }
  if (tsList.length < 2) return { ok: false, reason: "insufficient-common-points" };
  tsList.sort((a, b) => a - b);
  const a0 = mapA[tsList[0]];
  const b0 = mapB[tsList[0]];
  const points = tsList.map((t) => ({ timestamp: t, a: (100 * mapA[t]) / a0, b: (100 * mapB[t]) / b0 }));
  return { ok: true, baseTimestamp: tsList[0], points };
}
/* core/06-trading-clock.cjs —— 经验证交易时钟与动态日历 TTL（V4-08）。
 * 基于 IANA 时区 Intl.DateTimeFormat 精确提取当地字段（DST EST↔EDT、GMT↔BST 由 ICU 按时刻
 * 自动换算，绝不用固定 UTC 偏移）；内置主要交易所常规时段 + 2025/2026/2027 法定节假日与早收盘表
 * （美股至 2028）。2026-12-09 逐日核对过的官方来源：SSE 2027＝国办发明电〔2026〕10号（gov.cn）；
 * HKEX 2027＝gov.hk 年份公众假期页（12-28 非假期，已剔除）；NYSE 2026–2028＝nyse.com
 * hours-calendars（2026 早收盘仅 11-27、12-24，7 月 2 日已剔除）；LSE 2026/2027＝gov.uk bank holidays；
 * TSE 2026/2027＝JPX 休业日历（时段 9:00–11:30 / 12:30–15:30，午休仍在）。
 * 各表有覆盖截止日（MKT_HOLIDAY_COVERAGE）：超出截止日的日期节假日未知，时钟照常按时段推算
 * 但 verified:false + calendarNote，绝不把未知日当已验证的普通交易日。
 * 与报价新鲜度两维独立（R12）；未知交易所诚实返回 unknown（verified:false），绝不猜。 */
"use strict";

/* ---------- IANA 时区本地字段提取 ---------- */

const MKT_CLOCK_FORMATTERS = Object.create(null);
const MKT_CLOCK_WEEKDAY_BY_NAME = { Sun: 7, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/* 本地年/月/日/时/分/星期（ISO 1=周一…7=周日）。时区非法或 ICU 缺席 → null，调用方诚实降级。 */
function mktClockParts(epochMs, timezone) {
  if (typeof epochMs !== "number" || !Number.isFinite(epochMs)) return null;
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  let fmt = MKT_CLOCK_FORMATTERS[tz];
  if (fmt == null) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
      });
      fmt.formatToParts(new Date(0));   // 探针：部分实现延迟到首次格式化才拒绝非法时区
    } catch (e) {
      return null;                      // 非法时区不缓存
    }
    MKT_CLOCK_FORMATTERS[tz] = fmt;
  }
  let parts;
  try {
    parts = fmt.formatToParts(new Date(epochMs));
  } catch (e) {
    return null;
  }
  const pick = (type) => {
    for (const p of parts) if (p.type === type) return p.value;
    return null;
  };
  const y = Number(pick("year"));
  const mo = Number(pick("month"));
  const d = Number(pick("day"));
  const h = Number(pick("hour"));
  const mi = Number(pick("minute"));
  const wd = MKT_CLOCK_WEEKDAY_BY_NAME[pick("weekday")];
  if (!Number.isSafeInteger(y) || !Number.isSafeInteger(mo) || !Number.isSafeInteger(d) ||
    !Number.isSafeInteger(h) || !Number.isSafeInteger(mi) || wd == null) return null;
  return {
    year: y,
    month: mo,
    day: d,
    hour: h,
    minute: mi,
    weekday: wd,
    minuteOfDay: h * 60 + mi,
    dateKey: (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0"),
  };
}

function mktClockHm(p) {
  return String(p.hour).padStart(2, "0") + ":" + String(p.minute).padStart(2, "0");
}

/* 本地墙上时刻 → epoch ms（迭代校正处理 DST 跳变；最多 3 轮收敛）。 */
function mktLocalToEpoch(year, month, day, hour, minute, timezone) {
  const tz = timezone == null || timezone === "" ? "UTC" : String(timezone);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let ts = target;
  for (let i = 0; i < 3; i++) {
    const p = mktClockParts(ts, tz);
    if (!p) return null;
    const cur = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (cur === target) break;
    ts -= cur - target;
  }
  return ts;
}

/* ---------- 常规时段表（交易所本地分钟数；status: open/break/pre/post，缝隙 = closed） ---------- */

const MKT_TRADING_SESSIONS = {
  SSE: {
    timezone: "Asia/Shanghai",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60 + 30, end: 11 * 60 + 30, status: "open" },
      { start: 11 * 60 + 30, end: 13 * 60, status: "break" },
      { start: 13 * 60, end: 15 * 60, status: "open" },
    ],
  },
  HKEX: {
    timezone: "Asia/Hong_Kong",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60 + 30, end: 12 * 60, status: "open" },
      { start: 12 * 60, end: 13 * 60, status: "break" },
      { start: 13 * 60, end: 16 * 60, status: "open" },
    ],
  },
  US: {
    timezone: "America/New_York",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 4 * 60, end: 9 * 60 + 30, status: "pre" },
      { start: 9 * 60 + 30, end: 16 * 60, status: "open" },
      { start: 16 * 60, end: 20 * 60, status: "post" },
    ],
  },
  LSE: {
    timezone: "Europe/London",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [{ start: 8 * 60, end: 16 * 60 + 30, status: "open" }],
  },
  TSE: {
    timezone: "Asia/Tokyo",
    weekdays: [1, 2, 3, 4, 5],
    sessions: [
      { start: 9 * 60, end: 11 * 60 + 30, status: "open" },
      { start: 11 * 60 + 30, end: 12 * 60 + 30, status: "break" },
      { start: 12 * 60 + 30, end: 15 * 60 + 30, status: "open" },
    ],
  },
  CRYPTO: {
    timezone: "UTC",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    sessions: [{ start: 0, end: 24 * 60, status: "open" }],
  },
  /* OTC（现货金银、外汇）：交易周＝周日 17:00 纽约 → 周五 17:00 纽约（byWeekday 给出与常规不同的那两天）。
   * 没有官方休市日历（耶稣受难日、圣诞等休市未核对）→ 覆盖截止日留空，verified 恒 false。 */
  OTC: {
    timezone: "America/New_York",
    weekdays: [1, 2, 3, 4, 5, 7],
    sessions: [{ start: 0, end: 24 * 60, status: "open" }],
    byWeekday: { 5: [{ start: 0, end: 17 * 60, status: "open" }], 7: [{ start: 17 * 60, end: 24 * 60, status: "open" }] },
    coverage: null,
  },
};

const MKT_EXCHANGE_ALIASES = Object.create(null);
for (const ex of ["SSE", "SZSE", "HKEX", "US", "NYSE", "NASDAQ", "LSE", "TSE", "CRYPTO", "OTC"]) MKT_EXCHANGE_ALIASES[ex] = ex === "SZSE" ? "SSE" : ex === "NYSE" || ex === "NASDAQ" ? "US" : ex;
const MKT_EXCHANGE_TZ = Object.create(null);
for (const ex of Object.keys(MKT_TRADING_SESSIONS)) MKT_EXCHANGE_TZ[ex] = MKT_TRADING_SESSIONS[ex].timezone;

const MKT_SESSION_LABELS = Object.create(null);
MKT_SESSION_LABELS.open = "regular";
MKT_SESSION_LABELS.break = "lunch-break";
MKT_SESSION_LABELS.pre = "pre-market";
MKT_SESSION_LABELS.post = "post-market";

/* 早收盘线（分钟）：US 13:00（NYSE 早收盘日）、LSE 12:30（圣诞/新年除夕）、HKEX 12:00（半日市）。 */
const MKT_EARLY_CLOSE_MINUTE = Object.create(null);
MKT_EARLY_CLOSE_MINUTE.US = 13 * 60;
MKT_EARLY_CLOSE_MINUTE.LSE = 12 * 60 + 30;
MKT_EARLY_CLOSE_MINUTE.HKEX = 12 * 60;

/* ---------- 法定节假日表（2025/2026/2027，键 = 当地日期 "YYYY-MM-DD"） ---------- */

const MKT_HOLIDAYS = Object.create(null);

MKT_HOLIDAYS.SSE = {
  "2025-01-01": "New Year's Day",
  "2025-01-28": "Spring Festival", "2025-01-29": "Spring Festival", "2025-01-30": "Spring Festival",
  "2025-01-31": "Spring Festival", "2025-02-03": "Spring Festival", "2025-02-04": "Spring Festival",
  "2025-04-04": "Qingming Festival",
  "2025-05-01": "Labour Day", "2025-05-02": "Labour Day", "2025-05-05": "Labour Day",
  "2025-06-02": "Dragon Boat Festival",
  "2025-10-01": "National Day", "2025-10-02": "National Day", "2025-10-03": "National Day",
  "2025-10-06": "National Day", "2025-10-07": "National Day", "2025-10-08": "National Day",
  "2026-01-01": "New Year's Day", "2026-01-02": "New Year's Day",
  "2026-02-16": "Spring Festival", "2026-02-17": "Spring Festival", "2026-02-18": "Spring Festival",
  "2026-02-19": "Spring Festival", "2026-02-20": "Spring Festival", "2026-02-23": "Spring Festival",
  "2026-04-06": "Qingming Festival",
  "2026-05-01": "Labour Day", "2026-05-04": "Labour Day", "2026-05-05": "Labour Day",
  "2026-06-19": "Dragon Boat Festival",
  "2026-09-25": "Mid-Autumn Festival",
  "2026-10-01": "National Day", "2026-10-02": "National Day", "2026-10-05": "National Day",
  "2026-10-06": "National Day", "2026-10-07": "National Day",
  "2027-01-01": "New Year's Day",
  "2027-02-05": "Spring Festival", "2027-02-08": "Spring Festival", "2027-02-09": "Spring Festival",
  "2027-02-10": "Spring Festival", "2027-02-11": "Spring Festival", "2027-02-12": "Spring Festival",
  "2027-04-05": "Qingming Festival",
  "2027-05-03": "Labour Day", "2027-05-04": "Labour Day", "2027-05-05": "Labour Day",
  "2027-06-09": "Dragon Boat Festival",
  "2027-09-15": "Mid-Autumn Festival",
  "2027-10-01": "National Day", "2027-10-02": "National Day", "2027-10-04": "National Day",
  "2027-10-05": "National Day", "2027-10-06": "National Day", "2027-10-07": "National Day",
};

MKT_HOLIDAYS.HKEX = {
  "2025-01-01": "New Year's Day",
  "2025-01-29": "Lunar New Year", "2025-01-30": "Lunar New Year", "2025-01-31": "Lunar New Year",
  "2025-04-04": "Ching Ming Festival",
  "2025-04-18": "Good Friday", "2025-04-21": "Easter Monday",
  "2025-05-01": "Labour Day", "2025-05-05": "Buddha's Birthday",
  "2025-07-01": "HKSAR Establishment Day",
  "2025-10-01": "National Day", "2025-10-07": "Day following Mid-Autumn Festival",
  "2025-10-29": "Chung Yeung Festival",
  "2025-12-25": "Christmas Day", "2025-12-26": "First weekday after Christmas",
  "2026-01-01": "New Year's Day",
  "2026-02-17": "Lunar New Year", "2026-02-18": "Lunar New Year", "2026-02-19": "Lunar New Year",
  "2026-04-03": "Good Friday", "2026-04-06": "Easter Monday", "2026-04-07": "Day following Ching Ming Festival",
  "2026-05-01": "Labour Day", "2026-05-25": "Buddha's Birthday",
  "2026-06-19": "Tuen Ng Festival",
  "2026-07-01": "HKSAR Establishment Day",
  "2026-10-01": "National Day", "2026-10-19": "Chung Yeung Festival",
  "2026-12-25": "Christmas Day", "2026-12-28": "First weekday after Christmas",
  "2027-01-01": "New Year's Day",
  "2027-02-08": "Lunar New Year", "2027-02-09": "Lunar New Year",
  "2027-03-26": "Good Friday", "2027-03-29": "Easter Monday",
  "2027-04-05": "Ching Ming Festival",
  "2027-05-13": "Buddha's Birthday",
  "2027-06-09": "Tuen Ng Festival",
  "2027-07-01": "HKSAR Establishment Day",
  "2027-09-16": "Day following Mid-Autumn Festival",
  "2027-10-01": "National Day", "2027-10-08": "Chung Yeung Festival",
  "2027-12-27": "The first weekday after Christmas Day",
};

MKT_HOLIDAYS.US = {
  "2025-01-01": "New Year's Day", "2025-01-09": "National Day of Mourning",
  "2025-01-20": "Martin Luther King Jr. Day", "2025-02-17": "Washington's Birthday",
  "2025-04-18": "Good Friday", "2025-05-26": "Memorial Day", "2025-06-19": "Juneteenth",
  "2025-07-04": "Independence Day", "2025-09-01": "Labour Day",
  "2025-11-27": "Thanksgiving Day", "2025-12-25": "Christmas Day",
  "2026-01-01": "New Year's Day", "2026-01-19": "Martin Luther King Jr. Day",
  "2026-02-16": "Washington's Birthday", "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day", "2026-06-19": "Juneteenth", "2026-07-03": "Independence Day",
  "2026-09-07": "Labour Day", "2026-11-26": "Thanksgiving Day", "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year's Day", "2027-01-18": "Martin Luther King Jr. Day",
  "2027-02-15": "Washington's Birthday", "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth", "2027-07-05": "Independence Day",
  "2027-09-06": "Labour Day", "2027-11-25": "Thanksgiving Day", "2027-12-24": "Christmas Day",
  "2028-01-17": "Martin Luther King Jr. Day", "2028-02-21": "Washington's Birthday",
  "2028-04-14": "Good Friday", "2028-05-29": "Memorial Day", "2028-06-19": "Juneteenth",
  "2028-07-04": "Independence Day", "2028-09-04": "Labour Day",
  "2028-11-23": "Thanksgiving Day", "2028-12-25": "Christmas Day",
};

MKT_HOLIDAYS.LSE = {
  "2025-01-01": "New Year's Day", "2025-04-18": "Good Friday", "2025-04-21": "Easter Monday",
  "2025-05-05": "Early May bank holiday", "2025-05-26": "Spring bank holiday",
  "2025-08-25": "Summer bank holiday", "2025-12-25": "Christmas Day", "2025-12-26": "Boxing Day",
  "2026-01-01": "New Year's Day", "2026-04-03": "Good Friday", "2026-04-06": "Easter Monday",
  "2026-05-04": "Early May bank holiday", "2026-05-25": "Spring bank holiday",
  "2026-08-31": "Summer bank holiday", "2026-12-25": "Christmas Day", "2026-12-28": "Boxing Day",
  "2027-01-01": "New Year's Day", "2027-03-26": "Good Friday", "2027-03-29": "Easter Monday",
  "2027-05-03": "Early May bank holiday", "2027-05-31": "Spring bank holiday",
  "2027-08-30": "Summer bank holiday", "2027-12-27": "Christmas Day", "2027-12-28": "Boxing Day",
};

MKT_HOLIDAYS.TSE = {
  "2025-01-01": "New Year's Day", "2025-01-02": "New Year's Day", "2025-01-03": "New Year's Day",
  "2025-01-13": "Coming of Age Day", "2025-02-11": "National Foundation Day",
  "2025-02-24": "Emperor's Birthday", "2025-03-20": "Vernal Equinox Day",
  "2025-04-29": "Showa Day", "2025-05-06": "Constitution Day",
  "2025-07-21": "Marine Day", "2025-08-11": "Mountain Day",
  "2025-09-15": "Respect for the Aged Day", "2025-09-23": "Autumnal Equinox Day",
  "2025-10-13": "Sports Day", "2025-11-03": "Culture Day", "2025-11-24": "Labour Thanksgiving Day",
  "2025-12-31": "Year-end Holiday",
  "2026-01-01": "New Year's Day", "2026-01-02": "New Year's Day", "2026-01-12": "Coming of Age Day",
  "2026-02-11": "National Foundation Day", "2026-02-23": "Emperor's Birthday",
  "2026-03-20": "Vernal Equinox Day", "2026-04-29": "Showa Day",
  "2026-05-04": "Greenery Day", "2026-05-05": "Children's Day", "2026-05-06": "Constitution Day",
  "2026-07-20": "Marine Day", "2026-08-11": "Mountain Day",
  "2026-09-21": "Respect for the Aged Day", "2026-09-22": "Citizens' Holiday",
  "2026-09-23": "Autumnal Equinox Day", "2026-10-12": "Sports Day",
  "2026-11-03": "Culture Day", "2026-11-23": "Labour Thanksgiving Day",
  "2026-12-31": "Year-end Holiday",
  "2027-01-01": "New Year's Day", "2027-01-11": "Coming of Age Day",
  "2027-02-11": "National Foundation Day", "2027-02-23": "Emperor's Birthday",
  "2027-03-22": "Vernal Equinox Day", "2027-04-29": "Showa Day",
  "2027-05-03": "Constitution Day", "2027-05-04": "Greenery Day", "2027-05-05": "Children's Day",
  "2027-07-19": "Marine Day", "2027-08-11": "Mountain Day",
  "2027-09-20": "Respect for the Aged Day", "2027-09-23": "Autumnal Equinox Day",
  "2027-10-11": "Sports Day", "2027-11-03": "Culture Day", "2027-11-23": "Labour Thanksgiving Day",
  "2027-12-31": "Year-end Holiday",
};

/* ---------- 早收盘日期表（键 = 当地日期，值 = 收盘线分钟） ---------- */

const MKT_EARLY_CLOSE_DATES = Object.create(null);

MKT_EARLY_CLOSE_DATES.US = {
  "2025-07-03": 13 * 60, "2025-11-28": 13 * 60, "2025-12-24": 13 * 60,
  "2026-11-27": 13 * 60, "2026-12-24": 13 * 60,
  "2027-11-26": 13 * 60,
  "2028-07-03": 13 * 60, "2028-11-24": 13 * 60,
  /* 2026-07-02、2027-07-02、2027-12-23 不在官方早收盘表：独立日/圣诞落在周末而改期观测的年份，
   * 改期休市日的前一个交易日全天交易（nyse.com hours-calendars，2026-12-09 核对）。 */
};
MKT_EARLY_CLOSE_DATES.LSE = {
  "2025-12-24": 12 * 60 + 30, "2025-12-31": 12 * 60 + 30,
  "2026-12-24": 12 * 60 + 30, "2026-12-31": 12 * 60 + 30,
  "2027-12-24": 12 * 60 + 30, "2027-12-31": 12 * 60 + 30,
};
MKT_EARLY_CLOSE_DATES.HKEX = {
  "2025-01-28": 12 * 60, "2025-12-24": 12 * 60, "2025-12-31": 12 * 60,
  "2026-02-16": 12 * 60, "2026-12-24": 12 * 60, "2026-12-31": 12 * 60,
  "2027-02-05": 12 * 60, "2027-12-24": 12 * 60, "2027-12-31": 12 * 60,
};
MKT_EARLY_CLOSE_DATES.SSE = {};
MKT_EARLY_CLOSE_DATES.TSE = {};

/* 假日表覆盖截止日（当地日期，含当日）。超出范围的日期节假日未知 → verified:false。
 * holidaysOverride.verifiedThrough（"YYYY-MM-DD"）可由已核实的在线日历源向后延伸覆盖。 */
const MKT_HOLIDAY_COVERAGE = Object.create(null);
MKT_HOLIDAY_COVERAGE.SSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.HKEX = "2027-12-31";
MKT_HOLIDAY_COVERAGE.US = "2028-12-31";
MKT_HOLIDAY_COVERAGE.LSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.TSE = "2027-12-31";

/* 该交易所假日表覆盖到的最后一天：内置与覆写 verifiedThrough 取较晚者；非法覆写值忽略。 */
function mktHolidayCoverageEnd(exKey, holidaysOverride) {
  const cfg = mktIsOwn(MKT_TRADING_SESSIONS, exKey) ? MKT_TRADING_SESSIONS[exKey] : null;
  if (cfg && cfg.coverage === null) {
    /* 该交易所明确没有假日日历（OTC）：任何覆写都不能把它「验证」成已核对 */
    return null;
  }
  const builtin = mktIsOwn(MKT_HOLIDAY_COVERAGE, exKey) ? MKT_HOLIDAY_COVERAGE[exKey] : null;
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  const raw = o != null && mktIsOwn(o, "verifiedThrough") ? String(o.verifiedThrough) : "";
  const patch = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  if (builtin == null) return patch;
  if (patch == null) return builtin;
  return patch > builtin ? patch : builtin;
}

/* 覆写合并：patch 值为 null/undefined → 删除该日（用于纠错），其余 String() 覆盖。 */
function mktMergedDateTable(base, patch) {
  const out = Object.create(null);
  if (base != null && typeof base === "object") {
    for (const k of Object.keys(base)) out[k] = base[k];
  }
  if (patch != null && typeof patch === "object") {
    for (const k of Object.keys(patch)) {
      if (patch[k] == null) delete out[k];
      else out[k] = patch[k];
    }
  }
  return out;
}

function mktHolidayTable(exKey, holidaysOverride) {
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  if (!o) return MKT_HOLIDAYS[exKey];
  const patch = mktIsOwn(o, "holidays") && o.holidays != null && typeof o.holidays === "object" ? o.holidays : null;
  if (!patch) return MKT_HOLIDAYS[exKey];
  return mktMergedDateTable(MKT_HOLIDAYS[exKey], patch);
}

function mktEarlyCloseTable(exKey, holidaysOverride) {
  const o = holidaysOverride == null || typeof holidaysOverride !== "object" ? null : holidaysOverride;
  if (!o) return MKT_EARLY_CLOSE_DATES[exKey];
  const patch = mktIsOwn(o, "earlyCloses") && o.earlyCloses != null && typeof o.earlyCloses === "object" ? o.earlyCloses : null;
  if (!patch) return MKT_EARLY_CLOSE_DATES[exKey];
  return mktMergedDateTable(MKT_EARLY_CLOSE_DATES[exKey], patch);
}

/* ---------- 交易日推算 ---------- */

function mktDaysInMonth(y, mo) {
  const dim = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mo === 2) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return leap ? 29 : 28;
  }
  return dim[mo - 1];
}

/* 该 UTC 日历日的星期（0=周日…6=周六），不依赖本地时区。 */
function mktUtcWeekdayOf(y, mo, d) {
  const days = Math.floor(Date.UTC(y, mo - 1, d) / 86400e3);
  return ((days + 4) % 7 + 7) % 7;
}

/* 某交易所某日（当地日历日）的调整后时段：周末/假日 → null；早收盘日截断 open 段、
 * post 段平移到收盘线之后（时长不变）、break/pre 段只保留收盘线之前部分。 */
function mktTradingDaySessions(exKey, holidays, earlyCloses, dateKey, weekdayIso) {
  const cfg = MKT_TRADING_SESSIONS[exKey];
  if (cfg.weekdays.indexOf(weekdayIso) < 0) return null;
  if (cfg.byWeekday && mktIsOwn(cfg.byWeekday, weekdayIso)) return cfg.byWeekday[weekdayIso];   // 星期限定的时段（OTC 周五/周日）
  const holidayName = mktIsOwn(holidays, dateKey) ? holidays[dateKey] : null;
  if (holidayName) return null;
  const earlyRaw = mktIsOwn(earlyCloses, dateKey) ? earlyCloses[dateKey] : null;
  const early = typeof earlyRaw === "number" && Number.isFinite(earlyRaw) ? earlyRaw : null;
  if (early == null) return cfg.sessions;
  const out = [];
  for (const s of cfg.sessions) {
    if (s.status === "open") {
      const end = Math.min(s.end, early);
      if (end > s.start) out.push({ start: s.start, end, status: "open" });
    } else if (s.status === "post") {
      out.push({ start: early, end: early + (s.end - s.start), status: "post" });
    } else if (s.start < early) {
      out.push({ start: s.start, end: Math.min(s.end, early), status: s.status });
    }
  }
  return out;
}

/* 市场边界（只认常规 open 段）：start → "open"，end → "close"。 */
function mktOpenBoundsOfDay(exKey, holidays, earlyCloses, y, mo, d) {
  const dateKey = (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  const weekdayIso = ((mktUtcWeekdayOf(y, mo, d) + 6) % 7) + 1;
  const sessions = mktTradingDaySessions(exKey, holidays, earlyCloses, dateKey, weekdayIso);
  if (sessions == null) return [];
  const bounds = [];
  for (const s of sessions) {
    if (s.status !== "open") continue;
    bounds.push({ minute: s.start, kind: "open" });
    bounds.push({ minute: s.end, kind: "close" });
  }
  return bounds;
}

/* 下一个市场边界：先看今天剩余边界，再向后扫最多 400 个自然日（跳过周末/假日）。 */
function mktNextBoundaryFor(exKey, holidays, earlyCloses, tz, parts) {
  const today = mktOpenBoundsOfDay(exKey, holidays, earlyCloses, parts.year, parts.month, parts.day);
  for (const b of today) {
    if (parts.minuteOfDay < b.minute) {
      const ms = mktLocalToEpoch(parts.year, parts.month, parts.day, Math.floor(b.minute / 60), b.minute % 60, tz);
      if (ms != null) return { ms, kind: b.kind };
    }
  }
  let y = parts.year;
  let mo = parts.month;
  let d = parts.day;
  for (let i = 0; i < 400; i++) {
    d++;
    if (d > mktDaysInMonth(y, mo)) {
      d = 1;
      mo++;
      if (mo > 12) { mo = 1; y++; }
    }
    const bounds = mktOpenBoundsOfDay(exKey, holidays, earlyCloses, y, mo, d);
    if (bounds.length > 0) {
      const b0 = bounds[0];
      const ms = mktLocalToEpoch(y, mo, d, Math.floor(b0.minute / 60), b0.minute % 60, tz);
      if (ms != null) return { ms, kind: b0.kind };
    }
  }
  return null;
}

/* ---------- 对外出口 ---------- */

/* 交易时钟：{ exchange, timezone, status, sessionLabel, holidayName, earlyClose, verified,
 * calendarNote, localDate, localTime, nextBoundaryMs, nextBoundaryKind, nextBoundaryVerified }。
 * 未知交易所诚实 unknown；超出假日表覆盖范围时 verified:false + calendarNote（状态仍按时段推算，
 * 供界面照常展示，但不得当作已验证日历用于预警判定）。 */
function mktGetTradingClock(exchange, nowMs, holidaysOverride) {
  const exRaw = exchange == null ? "" : String(exchange).trim();
  const exKey = exRaw === "" ? null : mktIsOwn(MKT_EXCHANGE_ALIASES, exRaw.toUpperCase());
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const unknownClock = (tz) => ({
    exchange: exRaw,
    timezone: tz,
    status: "unknown",
    sessionLabel: "unknown",
    holidayName: null,
    earlyClose: false,
    verified: false,
    calendarNote: null,
    localDate: null,
    localTime: null,
    nextBoundaryMs: null,
    nextBoundaryKind: null,
    nextBoundaryVerified: false,
  });
  if (exKey == null) return unknownClock("UTC");
  if (exKey === "CRYPTO") {
    const pu = mktClockParts(now, "UTC");
    return {
      exchange: exRaw,
      timezone: "UTC",
      status: "open",
      sessionLabel: "24x7",
      holidayName: null,
      earlyClose: false,
      verified: true,
      calendarNote: null,
      localDate: pu ? pu.dateKey : null,
      localTime: pu ? mktClockHm(pu) : null,
      nextBoundaryMs: null,
      nextBoundaryKind: null,
      nextBoundaryVerified: false,
    };
  }
  const tz = MKT_EXCHANGE_TZ[exKey];
  const p = mktClockParts(now, tz);
  if (!p) return unknownClock(tz);
  const holidays = mktHolidayTable(exKey, holidaysOverride);
  const earlyCloses = mktEarlyCloseTable(exKey, holidaysOverride);
  const holidayName = mktIsOwn(holidays, p.dateKey) ? holidays[p.dateKey] : null;
  const sessions = mktTradingDaySessions(exKey, holidays, earlyCloses, p.dateKey, p.weekday);
  const earlyDay = sessions != null && mktIsOwn(earlyCloses, p.dateKey) ? true : false;
  let status = "closed";
  let label = holidayName ? "holiday" : sessions == null ? "weekend" : "overnight";
  if (sessions != null) {
    for (const s of sessions) {
      if (p.minuteOfDay >= s.start && p.minuteOfDay < s.end) {
        status = s.status;
        label = MKT_SESSION_LABELS[s.status];
        break;
      }
    }
  }
  const nb = mktNextBoundaryFor(exKey, holidays, earlyCloses, tz, p);
  const coveredThrough = mktHolidayCoverageEnd(exKey, holidaysOverride);
  const verified = coveredThrough == null ? false : p.dateKey <= coveredThrough;
  const nbDate = nb ? mktClockParts(nb.ms, tz) : null;
  return {
    exchange: exRaw,
    timezone: tz,
    status,
    sessionLabel: label,
    holidayName: holidayName || null,
    earlyClose: earlyDay,
    verified,
    /* 备注要说对原因（S8 审查 A-F5）：OTC 这类交易所本来就没有官方休市日历（coverage 留空），不是「日期超出假日表覆盖」 */
    calendarNote: verified ? null : (coveredThrough == null ? "no-official-holiday-calendar" : "holiday-calendar-out-of-range"),
    localDate: p.dateKey,
    localTime: mktClockHm(p),
    nextBoundaryMs: nb ? nb.ms : null,
    nextBoundaryKind: nb ? nb.kind : null,
    nextBoundaryVerified: nbDate != null && coveredThrough != null ? nbDate.dateKey <= coveredThrough : nb == null,
  };
}

/* 四地时钟：上海 / 香港 / 伦敦 / 纽约。 */
function mktGetGlobalClocks(nowMs) {
  const out = {};
  for (const ex of ["SSE", "HKEX", "LSE", "US"]) out[ex] = mktGetTradingClock(ex, nowMs);
  return out;
}

/* 内置假日表里某交易所在 [fromMs, toMs] 当地日期区间内的休市日（键 "YYYY-MM-DD" 的升序数组）。 */
function mktBuiltinHolidaysBetween(exchange, fromMs, toMs) {
  const exRaw = exchange == null ? "" : String(exchange).trim();
  const exKey = mktIsOwn(MKT_EXCHANGE_ALIASES, exRaw.toUpperCase());
  if (!exKey || exKey === "CRYPTO") return [];
  const holidays = MKT_HOLIDAYS[exKey] || {};
  const tz = MKT_EXCHANGE_TZ[exKey];
  const out = [];
  const start = mktClockParts(typeof fromMs === "number" && Number.isFinite(fromMs) ? fromMs : Date.now(), tz);
  const end = mktClockParts(typeof toMs === "number" && Number.isFinite(toMs) ? toMs : start, tz);
  if (!start || !end) return [];
  const cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const endKey = end.dateKey;
  for (let guard = 0; guard < 400 && cursor.toISOString().slice(0, 10) <= endKey; guard++) {
    const key = cursor.toISOString().slice(0, 10);
    if (mktIsOwn(holidays, key)) out.push(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/* 上游交易日历与内置假日表交叉核对（R12「特殊休市」）：比较同一区间内两边的休市日。
 * 返回 { comparedFrom, comparedTo, builtinOnly:[日期], sourceOnly:[日期], mismatch }。
 * 只有上游给了合法日期数组才比；上游缺数据 → mismatch:false、checked:false（不把「没比」说成「一致」）。 */
function mktCrossCheckTradingCalendar(exchange, sourceHolidayDates, fromMs, toMs) {
  const exRaw = exchange == null ? "" : String(exchange);
  const from = typeof fromMs === "number" && Number.isFinite(fromMs) ? fromMs : Date.now();
  const to = typeof toMs === "number" && Number.isFinite(toMs) ? toMs : from + 30 * 24 * 3600e3;
  const builtin = mktBuiltinHolidaysBetween(exRaw, from, to);
  const list = Array.isArray(sourceHolidayDates)
    ? sourceHolidayDates.map((d) => (typeof d === "string" ? d.trim() : "")).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    : null;
  if (!list) return { checked: false, mismatch: false, comparedFrom: from, comparedTo: to, builtinOnly: [], sourceOnly: [], sourceCount: 0 };
  const srcSet = Object.create(null);
  for (const d of list) srcSet[d] = true;
  const biSet = Object.create(null);
  for (const d of builtin) biSet[d] = true;
  const p = mktClockParts(from, "UTC");
  const day0 = p ? p.dateKey : "";
  const inWindow = (d) => d >= day0;
  const builtinOnly = builtin.filter((d) => !srcSet[d]);
  const sourceOnly = list.filter((d) => !biSet[d] && inWindow(d)).sort();
  return {
    checked: true,
    mismatch: builtinOnly.length > 0 || sourceOnly.length > 0,
    comparedFrom: from,
    comparedTo: to,
    builtinOnly,
    sourceOnly,
    sourceCount: list.length,
  };
}

/* 事件临近动态 TTL（R11）：
 * 远期 >6h → 6h；6h≥Δ>1h → 15min；1h≥Δ>10min → 3min；Δ≤10min（含已到点 10min 内未公布）
 * → max(30s, providerMinIntervalMs||0)；已过点 >10min 未公布 → 15min；
 * 仅已公布事件（复核修订）→ 30min；无事件 → 6h。 */
function mktDynamicCalendarTtlMs(events, nowMs, providerMinIntervalMs) {
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const list = Array.isArray(events) ? events : [];
  let haveAny = false;
  let publishedOnly = true;
  let nearest = null;
  for (const raw of list) {
    const e = raw == null || typeof raw !== "object" ? null : raw;
    if (!e) continue;
    const t = mktNum(e.scheduledAt);
    if (t == null) continue;
    haveAny = true;
    const st = e.status == null ? null : String(e.status);
    if (st === "released" || st === "revised") continue;
    publishedOnly = false;
    const delta = t - now;
    if (nearest == null || Math.abs(delta) < Math.abs(nearest)) nearest = delta;
  }
  if (!haveAny) return 6 * 3600e3;
  if (publishedOnly || nearest == null) return 30 * 60e3;
  const floorMs = Math.max(30e3, mktNum(providerMinIntervalMs) == null ? 0 : mktNum(providerMinIntervalMs));
  if (nearest < 0) return -nearest <= 10 * 60e3 ? floorMs : 15 * 60e3;
  if (nearest > 6 * 3600e3) return 6 * 3600e3;
  if (nearest > 60 * 60e3) return 15 * 60e3;
  if (nearest > 10 * 60e3) return 3 * 60e3;
  return floorMs;
}
/* core/07-alerts.cjs —— 预警状态机与低干扰联动（V4-09）。
 * DISABLED → ARMING → ARMED → TRIGGERED → COOLDOWN → ARMED；默认关闭，需显式 setEnabled(true)。
 * 防误触硬规则：首个有效样本只建基线（绝不首样本即触发）；只有 live（fresh）样本可评估，
 * invalid/stale/delayed/新鲜度未知（含缺质量位）/未开市/换源/单位或复权变化/代际变更/断网
 * 一律退回 ARMING 清基线，绝不跨源比较、绝不补发离线假触发。
 * 低干扰：跨午夜静默窗只记历史不投递、全局滚动 60s 限速、(ruleId,revision,episode) 去重、
 * deliver 失败有界重试、历史环形裁剪且默认不持久化行情价格。 */
"use strict";

/* opts: { now?, maxRules=50, maxNotifyPerMin=5, defaultCooldownMs=15min, quietStart="23:00",
 * quietEnd="06:00", quietTimezone?（缺省取设备时区；非法时区回退 UTC）, maxHistory=200, deliver? }。
 * now 可为函数或固定 ms；deliver(payload) 返回 true/undefined（或 resolving Promise）= 成功，
 * false / 抛错 / reject = 失败（有界重试，最多再加 2 次）。 */
function mktCreateAlertEngine(opts) {
  const o = opts == null || typeof opts !== "object" ? {} : opts;
  const maxRules = Number.isSafeInteger(o.maxRules) && o.maxRules > 0 ? o.maxRules : 50;
  const maxNotifyPerMin = Number.isSafeInteger(o.maxNotifyPerMin) && o.maxNotifyPerMin > 0 ? o.maxNotifyPerMin : 5;
  const defaultCooldownMs = mktNum(o.defaultCooldownMs) != null && mktNum(o.defaultCooldownMs) >= 0 ? Math.floor(mktNum(o.defaultCooldownMs)) : 15 * 60e3;
  const maxHistory = Number.isSafeInteger(o.maxHistory) && o.maxHistory >= 0 ? o.maxHistory : 200;
  const deliverFn = typeof o.deliver === "function" ? o.deliver : null;
  const quietTz = mktAlertResolveQuietTz(o.quietTimezone);

  let nowFn = typeof o.now === "function" ? o.now : typeof o.now === "number" && Number.isFinite(o.now) ? () => o.now : null;
  const now = () => {
    const t = nowFn ? nowFn() : Date.now();
    return typeof t === "number" && Number.isFinite(t) ? t : Date.now();
  };

  const ALL_TYPES = ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"];

  let enabled = false;
  let generation = null;
  let quietStart = mktAlertParseHm(o.quietStart == null ? "23:00" : o.quietStart);
  let quietEnd = mktAlertParseHm(o.quietEnd == null ? "06:00" : o.quietEnd);
  const rules = [];
  const notifyTimes = [];       // 滚动 60s 投递时间戳
  const history = [];           // 环形（最旧在前）
  const deliveredKeys = new Set();
  const deliveredOrder = [];
  const pendingKeys = new Set();
  /* id → 该 id 到过的最大轮次（S8 审查 C-F1）。去重键＝id:修订:轮次；规则重同步（同 id 同修订的 setRules 或删＋加，
   * 如改默认冷却）会经 normRule 重建、轮次归零，下一次真实触发算出的键和上次触发时相同，被当成重复吞掉。
   * 重建的规则从这里起步，保证同一条规则在同一修订下键不复用。键只在触发那一刻被占用，所以只需在 fire 之后更新。 */
  const episodeFloor = new Map();

  /* ---- 规则归一 ---- */

  function normRule(raw) {
    if (raw == null || typeof raw !== "object") return null;
    const id = raw.id == null ? null : String(raw.id);
    if (id === "" || id == null || id.length > 96) return null;
    const type = raw.type == null ? "" : String(raw.type);
    if (ALL_TYPES.indexOf(type) < 0) return null;
    const threshold = mktNum(raw.threshold);
    if (type !== "period_high_low" && type !== "calendar_before" && type !== "trading_clock" && threshold == null) return null;
    let ws = mktNum(raw.windowSamples);
    ws = ws == null ? 20 : Math.max(3, Math.min(240, Math.floor(ws)));
    const cd = mktNum(raw.cooldownMs);
    return {
      id,
      revision: Number.isSafeInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1,
      type,
      instrumentId: raw.instrumentId == null ? null : String(raw.instrumentId),
      eventId: raw.eventId == null ? null : String(raw.eventId),
      exchange: raw.exchange == null ? null : String(raw.exchange),
      threshold,
      direction: raw.direction == null ? null : String(raw.direction),
      oneShot: raw.oneShot === true,
      cooldownMs: cd != null && cd >= 0 ? Math.floor(cd) : null,
      enabled: raw.enabled !== false,
      requireMarketOpen: raw.requireMarketOpen === true,
      windowSamples: ws,
      title: raw.title == null ? type : String(raw.title),
      allowPricePersist: raw.allowPricePersist === true,
      /* 运行态 */
      state: raw.enabled !== false ? "ARMING" : "DISABLED",
      episode: 0,
      hasPrev: false,
      basePrice: null,
      lastPrice: null,
      window: [],
      srcKey: null,
      unit: null,
      adjustment: null,
      cooldownUntil: 0,
    };
  }

  function resetRuleState(r) {
    r.hasPrev = false;
    r.basePrice = null;
    r.lastPrice = null;
    r.window = [];
    r.srcKey = null;
    r.unit = null;
    r.adjustment = null;
    r.cooldownUntil = 0;
    r.episode++;
    r.state = r.enabled ? "ARMING" : "DISABLED";
  }

  function resetAllRules() {
    for (const r of rules) resetRuleState(r);
  }

  function ruleById(id) {
    for (const r of rules) if (r.id === id) return r;
    return null;
  }

  /* ---- 历史与投递 ---- */

  function pushHistory(entry) {
    history.push(entry);
    while (history.length > maxHistory) history.shift();
  }

  function pruneNotify(atMs) {
    while (notifyTimes.length > 0 && atMs - notifyTimes[0] >= 60e3) notifyTimes.shift();
  }

  function inQuietWindow(atMs) {
    if (quietStart == null || quietEnd == null || quietStart === quietEnd) return false;
    const p = mktClockParts(atMs, quietTz);
    if (!p) return false;
    const m = p.hour * 60 + p.minute;
    if (quietStart < quietEnd) return m >= quietStart && m < quietEnd;
    return m >= quietStart || m < quietEnd;   // 跨午夜（如 23:00–06:00）
  }

  function markDelivered(key) {
    deliveredKeys.add(key);
    deliveredOrder.push(key);
    while (deliveredOrder.length > 512) deliveredKeys.delete(deliveredOrder.shift());
  }

  /* 触发投递：静默窗/限速只记历史不投递（默认不补发）；deliver 有界重试；同去重键绝不重复成功投递。 */
  function emitAlert(rule, key, atMs, payload) {
    if (deliveredKeys.has(key) || pendingKeys.has(key)) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "duplicate" });
      return "duplicate";
    }
    if (inQuietWindow(atMs)) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "quiet-hours" });
      return "quiet-hours";
    }
    pruneNotify(atMs);
    if (notifyTimes.length >= maxNotifyPerMin) {
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "suppressed", suppressedReason: "rate-limited" });
      return "rate-limited";
    }
    if (!deliverFn) {
      markDelivered(key);          // 无投递通道：视为已送达（仅占用限速窗口）
      notifyTimes.push(atMs);
      pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "notified" });
      return "notified";
    }
    pendingKeys.add(key);
    const settle = (ok) => {
      pendingKeys.delete(key);
      if (ok) {
        markDelivered(key);
        pruneNotify(atMs);
        notifyTimes.push(atMs);
        const entry = { at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "notified" };
        if (rule.allowPricePersist && payload != null && payload.price != null) entry.price = payload.price;
        pushHistory(entry);
      } else {
        pushHistory({ at: atMs, ruleId: rule.id, title: rule.title, type: rule.type, status: "failed" });
      }
    };
    const attempt = (i) => {
      let result;
      try {
        result = deliverFn(payload);
      } catch (e) {
        result = false;
      }
      if (result != null && typeof result.then === "function") {
        result.then((v) => {
          if (v === false) {
            if (i < 2) attempt(i + 1);
            else settle(false);
          } else settle(true);
        }, () => {
          if (i < 2) attempt(i + 1);
          else settle(false);
        });
        return "pending";
      }
      if (result === false) {
        if (i < 2) return attempt(i + 1);
        settle(false);
        return "failed";
      }
      settle(true);
      return "notified";
    };
    /* 同步路径把结果带回来（S8 审查 C-F2）：三次全败如实回 "failed"，调用方才知道这一次没送达；
       异步路径返回时结果未知，按已发起处理（回 "notified"），成败落历史。 */
    const status = attempt(0);
    return status === "pending" ? "notified" : status;
  }

  /* 触发：一次性规则送达后转 DISABLED，重复规则转 COOLDOWN（到期回 ARMED）。 */
  function fire(rule, key, atMs, price) {
    rule.state = "TRIGGERED";
    const payload = {
      key,
      ruleId: rule.id,
      revision: rule.revision,
      title: rule.title,
      type: rule.type,
      at: atMs,
      threshold: rule.threshold,
      instrumentId: rule.instrumentId,
      eventId: rule.eventId,
      exchange: rule.exchange,
      price: price == null ? null : price,
      message: rule.title + " @" + (rule.type === "calendar_before" || rule.type === "trading_clock" ? rule.exchange || rule.eventId || "" : rule.instrumentId || ""),
    };
    const outcome = emitAlert(rule, key, atMs, payload);
    /* 一次性规则＝送达一次才作废（S8 审查 C-F2）：静默窗／限速抑制、通道失败都没送达，规则照常进冷却、
       到期回 ARMED，等下一次真实触发；送达了才停用。 */
    if (rule.oneShot && outcome === "notified") {
      rule.enabled = false;
      rule.state = "DISABLED";
    } else {
      rule.state = "COOLDOWN";
      rule.cooldownUntil = atMs + (rule.cooldownMs != null ? rule.cooldownMs : defaultCooldownMs);
    }
    rule.episode++;
    episodeFloor.set(rule.id, rule.episode);
    if (price != null && rule.hasPrev) rule.basePrice = price;   // 触发后重定基准（pct 口径）
    return outcome;
  }

  /* ---- 样本评估 ---- */

  function evaluateQuote(sample) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const s = sample == null || typeof sample !== "object" ? {} : sample;
    /* 代际变更：引擎级，任一规则命中即全部退回 ARMING */
    const gen = s.generation == null ? null : s.generation;
    if (gen != null) {
      if (generation == null) generation = gen;
      else if (gen !== generation) {
        generation = gen;
        resetAllRules();
      }
    }
    const instId = s.instrumentId == null ? null : String(s.instrumentId);
    const price = mktNum(s.price);
    const quality = s.quality == null ? (s.freshness == null ? "unknown" : String(s.freshness)) : String(s.quality);   // 缺质量位＝unknown，绝不当 live
    const srcKey = s.source == null ? "" : String(s.source);
    const unit = s.unit == null ? null : String(s.unit);
    const adjustment = s.adjustment == null ? null : String(s.adjustment);
    const marketStatus = s.marketStatus == null ? null : String(s.marketStatus);

    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type === "calendar_before" || r.type === "trading_clock") continue;
      if (r.instrumentId == null || r.instrumentId !== instId) continue;
      evaluated++;
      if (!r.enabled) { r.state = "DISABLED"; continue; }
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";   // 冷却到期惰性回 ARMED
      if (r.state === "DISABLED") continue;
      /* 硬门：只有 live（fresh）样本可评估；invalid/stale/delayed/unknown（含缺质量位）或价格非有限
       * → 退回 ARMING，绝不评估、绝不跨源比较、绝不拿未知新鲜度的价当 prev */
      if (quality !== "live" || price == null) {
        resetRuleState(r);
        continue;
      }
      /* 规则要求开市而非 open → 退回 ARMING（绝不基于盘外价触发） */
      if (r.requireMarketOpen && marketStatus !== "open") {
        resetRuleState(r);
        continue;
      }
      /* 源/单位/复权一致性：变化即断段重置，然后本样本作为新段首样本建基线 */
      const broke = (r.srcKey != null && r.srcKey !== srcKey) || (r.unit != null && r.unit !== unit) || (r.adjustment != null && r.adjustment !== adjustment);
      if (broke) resetRuleState(r);
      if (!r.hasPrev) {
        /* 首个有效样本：只建基线，ARMING → ARMED，绝不触发 */
        r.srcKey = srcKey;
        r.unit = unit;
        r.adjustment = adjustment;
        r.basePrice = price;
        r.lastPrice = price;
        r.window = [price];
        r.hasPrev = true;
        r.state = "ARMED";
        continue;
      }
      const prev = r.lastPrice;
      const canFire = r.state === "ARMED";   // TRIGGERED/COOLDOWN 期间只更新基线，不评估触发
      let hit = false;
      if (r.type === "price_cross_up") {
        hit = prev != null && prev < r.threshold && price >= r.threshold;
      } else if (r.type === "price_cross_down") {
        hit = prev != null && prev > r.threshold && price <= r.threshold;
      } else if (r.type === "pct_change") {
        if (r.basePrice != null && r.basePrice > 0) {
          const chg = ((price - r.basePrice) / r.basePrice) * 100;
          hit = r.direction === "up" ? chg >= r.threshold : r.direction === "down" ? chg <= -r.threshold : Math.abs(chg) >= r.threshold;
        }
      } else if (r.type === "short_volatility" || r.type === "period_high_low") {
        const prior = r.window;
        const next = prior.concat([price]);
        if (next.length > r.windowSamples) next.shift();
        if (r.type === "short_volatility") {
          /* 满窗后才判定。收益序列按滑后的窗 next 逐对相邻算——按下标回看 prior 会在窗口滑动后
           * 读到 next 之外的越界位（undefined → NaN → 标准差恒 NaN，规则从此静默失效）。 */
          if (next.length >= r.windowSamples) {
            const rets = [];
            for (let i = 1; i < next.length; i++) {
              if (next[i - 1] > 0) rets.push(((next[i] - next[i - 1]) / next[i - 1]) * 100);
            }
            if (rets.length >= 2) {
              const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
              const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length);
              hit = sd >= r.threshold;
            }
          }
        } else if (next.length >= r.windowSamples) {   // 同口径：满窗才判——窗口不满时的「新高」不是阶段高点
          let hh = -Infinity;
          let ll = Infinity;
          for (const x of prior) {
            if (x > hh) hh = x;
            if (x < ll) ll = x;
          }
          hit = r.direction === "up" ? price > hh : r.direction === "down" ? price < ll : price > hh || price < ll;
        }
        r.window = next;
      }
      r.lastPrice = price;
      if (canFire && hit) {
        const key = r.id + ":" + r.revision + ":" + r.episode;
        fire(r, key, atMs, price);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 日历事件评估 ---- */

  function evaluateCalendar(events) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const list = Array.isArray(events) ? events : [];
    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type !== "calendar_before" || !r.enabled) continue;
      if (r.state === "DISABLED") continue;
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";
      evaluated++;
      if (r.eventId == null) continue;
      let ev = null;
      for (const raw of list) {
        const e = raw == null || typeof raw !== "object" ? null : raw;
        if (!e) continue;
        if (e.id == null) continue;
        if (String(e.id) === r.eventId) { ev = e; break; }
      }
      if (!ev) continue;
      const st = ev.status == null ? null : String(ev.status);
      const schedAt = mktNum(ev.scheduledAt);
      if (schedAt == null) continue;
      /* 已公布/已修订且时点已过：无需提前提醒。时点未到却带 revised（改期）：按新时点照常提醒——
       * 去重键含 scheduledAt，改期即新一轮，不会与旧时点那轮撞键。 */
      if ((st === "released" || st === "revised") && atMs >= schedAt) continue;
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }   // 首评只布防，绝不首评即触发
      if (r.state !== "ARMED") continue;                            // 冷却未到期不重复触发
      const leadMin = r.threshold == null ? 15 : r.threshold;
      const due = schedAt - leadMin * 60e3;
      if (atMs >= due && atMs <= schedAt) {
        const key = r.id + ":" + r.revision + ":" + r.eventId + "@" + schedAt;
        fire(r, key, atMs, null);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 交易时钟评估 ---- */

  function evaluateClock(clockSnap) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const snap = clockSnap == null || typeof clockSnap !== "object" ? {} : clockSnap;
    let evaluated = 0;
    const triggered = [];
    for (const r of rules) {
      if (r.type !== "trading_clock" || !r.enabled) continue;
      if (r.state === "DISABLED") continue;
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";
      evaluated++;
      /* 目标交易所与快照交易所都齐才比较：快照缺交易所时不评估（别处的边界不是本规则的目标） */
      if (r.exchange == null || snap.exchange == null || String(r.exchange).toUpperCase() !== String(snap.exchange).toUpperCase()) continue;
      if (snap.nextBoundaryMs == null || snap.nextBoundaryKind == null) continue;   // 无边界信息不猜
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }                     // 首评只布防
      if (r.state !== "ARMED") continue;                                             // 冷却未到期不重复触发
      if (snap.verified === false || snap.nextBoundaryVerified === false) continue;   // 未验证日历不猜
      const want = r.direction === "before-close" ? "close" : "open";
      if (snap.nextBoundaryKind !== want) continue;
      const leadMin = r.threshold == null ? 15 : r.threshold;
      const delta = snap.nextBoundaryMs - atMs;
      if (delta > 0 && delta <= leadMin * 60e3) {
        const key = r.id + ":" + r.revision + ":" + (snap.localDate == null ? "" : snap.localDate) + "@" + snap.nextBoundaryKind + "@" + snap.nextBoundaryMs;
        fire(r, key, atMs, null);
        triggered.push(key);
      }
    }
    return { enabled: true, evaluated, triggered };
  }

  /* ---- 对外方法 ---- */

  return {
    setEnabled(v) {
      const next = v === true;
      const changed = next !== enabled;
      enabled = next;
      if (changed && next) resetAllRules();   // 重新启用：旧基线一律作废，重新布防
      return enabled;
    },
    isEnabled() {
      return enabled;
    },
    setQuietHours(start, end) {
      const s = mktAlertParseHm(start);
      const e = mktAlertParseHm(end);
      if (s == null || e == null) return false;
      quietStart = s;
      quietEnd = e;
      return true;
    },
    setRules(list) {
      if (!Array.isArray(list)) return 0;
      const next = [];
      const seen = new Set();
      for (const raw of list) {
        const r = normRule(raw);
        if (r != null && episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   // 同 id 重建不归零轮次（去重键不复用）
        if (r == null || seen.has(r.id)) continue;
        seen.add(r.id);
        next.push(r);
        if (next.length >= maxRules) break;
      }
      rules.length = 0;
      for (const r of next) rules.push(r);
      return rules.length;
    },
    addRule(raw) {
      const r = normRule(raw);
      if (r == null) return false;
      if (episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   // 同 id 重建不归零轮次（去重键不复用）
      if (ruleById(r.id) != null) return false;
      if (rules.length >= maxRules) return false;
      rules.push(r);
      return true;
    },
    toggleRule(id, flag) {
      const r = ruleById(id);
      if (r == null) return false;
      const next = flag == null ? !r.enabled : flag === true;
      r.enabled = next;
      resetRuleState(r);
      return true;
    },
    removeRule(id) {
      const idx = rules.findIndex((r) => r.id === id);
      if (idx < 0) return false;
      rules.splice(idx, 1);
      return true;
    },
    getRules() {
      return rules.map((r) => ({
        id: r.id,
        revision: r.revision,
        type: r.type,
        instrumentId: r.instrumentId,
        eventId: r.eventId,
        exchange: r.exchange,
        threshold: r.threshold,
        direction: r.direction,
        oneShot: r.oneShot,
        cooldownMs: r.cooldownMs,
        enabled: r.enabled,
        requireMarketOpen: r.requireMarketOpen,
        windowSamples: r.windowSamples,
        title: r.title,
        state: r.state,
        episode: r.episode,
      }));
    },
    getHistory(limit) {
      const n = Number.isSafeInteger(limit) && limit > 0 ? limit : history.length;
      return history.slice(-n).map((e) => {
        const copy = { at: e.at, ruleId: e.ruleId, title: e.title, type: e.type, status: e.status };
        if (e.suppressedReason != null) copy.suppressedReason = e.suppressedReason;
        if (e.price != null) copy.price = e.price;
        return copy;
      });
    },
    onNetworkReset() {
      resetAllRules();
    },
    onGenerationChange(gen) {
      generation = gen;
      resetAllRules();
    },
    evaluateQuote,
    evaluateCalendar,
    evaluateClock,
    snapshot() {
      pruneNotify(now());
      return {
        enabled,
        generation,
        quietStart: quietStart == null ? null : mktAlertHmStr(quietStart),
        quietEnd: quietEnd == null ? null : mktAlertHmStr(quietEnd),
        quietTimezone: quietTz,
        maxRules,
        maxNotifyPerMin,
        defaultCooldownMs,
        maxHistory,
        rules: this.getRules(),
        historyCount: history.length,
        notifiedLastMinute: notifyTimes.length,
      };
    },
  };
}

/* "HH:mm" → 当日分钟；非法 → null。 */
/* 静默窗时区：显式传入则校验——无效时区会让静默判断整体失效（mktClockParts → null → 视为不在窗内），
 * 必须回退到可用时区；未传入取设备时区（"23:00–06:00" 指用户所在的本地夜晚），仍不可得回退 UTC。 */
function mktAlertResolveQuietTz(explicit) {
  if (explicit != null && explicit !== "") {
    const s = String(explicit);
    return mktClockParts(0, s) ? s : "UTC";
  }
  let device = null;
  try {
    device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (e) {
    device = null;
  }
  if (device != null && device !== "" && mktClockParts(0, device)) return String(device);
  return "UTC";
}

function mktAlertParseHm(v) {
  if (v == null) return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v).trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function mktAlertHmStr(mins) {
  return String(Math.floor(mins / 60)).padStart(2, "0") + ":" + String(mins % 60).padStart(2, "0");
}
/* transport/00-url.cjs —— URL 路由校验（整仓白名单，无路径规则）。
 * 策略拒绝统一 mktErr("network", …, {detail})（总纲 §7），detail 是脱敏码。
 * 从旧 02-market-transport.cjs 保留：原始串预检 → new URL 归一 → 协议/白名单/路径段。 */
"use strict";

/* new URL() 会把 /a/../b 归一、抹掉 :443、把 %2e 当成 .，归一化之后查不出来，先查原始串。 */
function mktRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control-char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded-separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot-segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit-port";
  return null;
}

/* 校验并返回 URL 对象；违规抛 network + 脱敏 detail。 */
function mktAssertAllowedUrl(raw, isRedirect) {
  const bad = (detail) => mktErr("network", "url policy rejected", { detail: isRedirect ? "redirect-rejected:" + detail : detail });
  if (typeof raw !== "string" || raw === "") throw bad("empty-url");
  if (raw.length > MKT_LIMITS.urlMax) throw bad("url-too-long");
  const problem = mktRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("url-parse"); }
  if (u.protocol !== "https:") throw bad("non-https");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (mktNetIsIP(host)) throw bad("ip-literal");
  if (!mktIsOwn(MKT_HOST_SET, host)) throw bad("host-not-allowed");
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot-segment");
  }
  return u;
}
/* transport/01-dns.cjs —— DNS 公网守卫：解析全部地址 → 逐个过公网判定 → 只回合规地址，
 * 直连时钉住已校验的地址（连接用的 lookup 就是本函数，每次连接都重验）。
 * fake-ip 198.18.0.0/15（本机 TUN 代理）单独放行；TLS 校验不关闭。 */
"use strict";

function mktIpParseV4(str) {
  if (typeof str !== "string") return null;
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/* 返回 8 组 16 位字或 null（非法/带 scope）。支持 :: 缩写与尾部嵌入 IPv4。 */
function mktIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = mktIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const dc = s.indexOf("::");
  let head, tailParts;
  if (dc >= 0) {
    if (s.indexOf("::", dc + 2) >= 0) return null;
    head = s.slice(0, dc) ? s.slice(0, dc).split(":") : [];
    tailParts = s.slice(dc + 2) ? s.slice(dc + 2).split(":") : [];
  } else {
    head = s.split(":");
    tailParts = [];
  }
  const fill = 8 - head.length - tailParts.length;
  if (fill < 0) return null;
  if (dc < 0 && fill !== 0) return null;
  const words = [];
  for (let i = 0; i < head.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(head[i])) return null;
    words.push(parseInt(head[i], 16));
  }
  for (let i = 0; i < fill; i++) words.push(0);
  for (let i = 0; i < tailParts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(tailParts[i])) return null;
    words.push(parseInt(tailParts[i], 16));
  }
  return words.length === 8 ? words : null;
}

function mktIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + TEST-NET-1
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark（fake-ip 例外另行放行）
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。
 * IPv6 只认 2000::/3 再排除 IANA 特殊段；v4 嵌入形只认 ::ffff:0:0/96 与 64:ff9b::/96。 */
function mktIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = mktIpParseV4(ip);
  if (v4) return mktIpV4Public(v4);
  const w = mktIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [(w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255];
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);
  if (v4Embedded) return mktIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;
  if (w[0] === 0x2002) return false;
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;
  return true;
}

/* fake-ip 兼容：Clash / Mihomo / sing-box 等本机 TUN 的 fake-ip 模式把域名解析到
 * 198.18.0.0/15（RFC 2544 基准段，公网不可路由），连接由本机 TUN 按域名截走。
 * 只放行这一个段；其余私网/回环/链路本地照旧拒绝。 */
function mktIsFakeIpV4(addr) {
  const v4 = mktIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

function mktMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || mktDnsLookup;
  return function mktGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EMKTDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!mktIsPublicIp(addr) && !mktIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked");
          e.code = "EMKTDNS";
          cb(e);
          return;
        }
      }
      /* Node ≥20 autoSelectFamily 默认开，net 连接带 all:true 来要整个数组；旧二元形状照旧支持 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EMKTDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}
/* transport/02-http.cjs —— 受控单跳传输与有界请求。
 * 单跳：Node https + 守卫 lookup（直连时钉住已校验地址）、agent:false、TLS 校验不关闭。
 * 有界请求：每跳重验白名单；301/302/303/307/308 手动跟随 ≤maxHops 跳；303（及 POST 的
 * 301/302）转 GET 丢 body；重定向之后的跳一律剥离凭据类请求头；deadline = min(5000,
 * call.deadlineMs)（MC-XPORT-05）；429 采集 Retry-After（MC-XPORT-06）；响应体流式
 * 累计超限即断（too_large detail）；定时器结算后一律 clearTimeout + unref。
 * D13：A 不自建代理；opts.proxy（{host,port}）存在时走 CONNECT 隧道，目标守卫不放松
 * （隧道靠专属 agent 的 createConnection 接进 https.request——agent:false 不认 options.createConnection）。 */
"use strict";

const mktHttps = require("node:https");
const mktDns = require("node:dns");
const mktNet = require("node:net");
const mktTls = require("node:tls");

function mktNetIsIP(s) { return mktNet.isIP(s); }
function mktDnsLookup(host, opts, cb) { return mktDns.lookup(host, opts, cb); }

/* CONNECT 隧道（D13）：向代理发 CONNECT host:port，拿到 200 后把 socket 交给 TLS。
 * 只在显式传入 opts.proxy 时启用；代理地址不守卫（用户显式配置的出口），目标地址守卫照常。 */
function mktConnectViaProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = mktNet.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, sock) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { socket.destroy(); } catch (e) { /* 已毁 */ } reject(err); return; }
      resolve(sock);
    };
    const timer = setTimeout(() => finish(mktErr("timeout", "proxy connect")), timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    socket.setTimeout(timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs, () => finish(mktErr("timeout", "proxy connect")));
    socket.once("error", (e) => finish(mktErr("network", "proxy error")));
    socket.once("connect", () => {
      socket.write("CONNECT " + host + ":" + port + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\n\r\n");
    });
    let head = "";
    const onData = (chunk) => {
      head += chunk.toString("latin1");
      const idx = head.indexOf("\r\n\r\n");
      if (idx < 0) return;
      socket.removeListener("data", onData);
      const statusOk = /^HTTP\/1\.[01] 200\b/.test(head);
      const rest = head.slice(idx + 4);
      if (!statusOk) { finish(mktErr("network", "proxy refused")); return; }
      socket.setTimeout(0);
      socket.pause();
      if (rest.length) socket.unshift(Buffer.from(rest, "latin1"));
      finish(null, socket);
    };
    socket.on("data", onData);
  });
}

/* 默认单跳传输：→ {statusCode, headers, stream, abort} */
function mktHttpsRequest(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    try {
      const u = new URL(urlStr);
      const headers = Object.assign({}, reqOpts.headers);
      /* V4：缺省自报身份 UA（调用方未给才补）。Node 默认不发 UA，而准入采样与线格式实测都是带 UA 做的——
         引擎发出去的请求必须与实测条件一致，否则等于启用未经验证的请求形态。 */
      if (reqOpts.headers == null || typeof reqOpts.headers !== "object" ||
          !Object.keys(reqOpts.headers).some((k) => String(k).toLowerCase() === "user-agent")) {
        headers["User-Agent"] = MKT_USER_AGENT;
      }
      if (reqOpts.body != null && headers["Content-Length"] == null) {
        headers["Content-Length"] = String(Buffer.byteLength(reqOpts.body));
      }
      const options = {
        method: reqOpts.method || "GET",
        headers,
        lookup: reqOpts.lookup,
        agent: false,   // 不复用连接：免代理环境变量、单请求自灭
      };
      const issue = (createConnection) => {
        if (createConnection) {
          // agent:false 时 Node 不看 options.createConnection（实测调用 0 次）：请求会绕开代理直连，隧道 socket
          // 被晾着直到超时。要让这一跳走 CONNECT 隧道，只能给它一个 createConnection 返回 TLS 套接字的专属 agent。
          const agent = new mktHttps.Agent({ keepAlive: false });
          agent.createConnection = createConnection;
          options.agent = agent;
        }
        req = mktHttps.request(u, options, (res) => {
          if (settled) { res.destroy(); return; }
          settled = true;
          cleanupSignal();
          resolve({
            statusCode: res.statusCode,
            headers: res.headers || {},
            stream: res,
            abort: () => { try { res.destroy(); } catch (e) { /* 已毁 */ } },
          });
        });
        req.on("error", (e) => {
          if (settled) return;
          settled = true;
          cleanupSignal();
          reject(e);
        });
        req.setTimeout(reqOpts.idleMs || MKT_LIMITS.idleMs, () => {
          req.destroy(mktErr("timeout", "idle socket"));
        });
        if (reqOpts.signal) {
          onAbort = () => { try { req.destroy(mktErr("cancelled")); } catch (e) { /* 已毁 */ } };
          if (reqOpts.signal.aborted) onAbort();
          else reqOpts.signal.addEventListener("abort", onAbort);
        }
        if (reqOpts.body != null) req.end(String(reqOpts.body));
        else req.end();
      };
      if (reqOpts.proxy && reqOpts.proxy.host) {
        const proxy = reqOpts.proxy;
        mktConnectViaProxy(proxy, u.hostname, Number(u.port) || 443, reqOpts.idleMs || MKT_LIMITS.idleMs)
          .then((socket) => {
            issue(() => mktTls.connect({ socket, servername: u.hostname, rejectUnauthorized: true }));
          })
          .catch((e) => {
            if (settled) return;
            settled = true;
            cleanupSignal();
            reject(e);
          });
        return;
      }
      issue(null);
    } catch (e) { reject(e); return; }
  });
}

/* 读响应体：流式累计上限、signal 检查；超限断开（network + detail="too_large"）。 */
function mktReadBody(res, limitBytes, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(mktErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(mktErr("network", "body over limit", { detail: "too_large" })); return; }
      chunks.push(c);
    });
    stream.on("end", () => { if (!done) finish(null, Buffer.concat(chunks)); });
    stream.on("aborted", () => finish(mktErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(mktErr("network", "closed-before-end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EMKTDNS" ? mktErr("network", "dns policy", { detail: "private-address" }) : mktErr("network", "read error"));
    });
  });
}

/* Retry-After 头解析：秒数或 HTTP 日期 → 相对毫秒；缺失/非法 → null。 */
function mktParseRetryAfterMs(value, nowMs) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^\d{1,6}$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isFinite(t)) return Math.max(0, t - (nowMs == null ? Date.now() : nowMs));
  return null;
}

/* 有界请求：mktFetchBounded(url, {method?, headers?, body?, limitBytes?, maxHops?, idleMs?}, call)。
 * call = {signal?, deadlineMs?, beforeHttp?}；单请求总时限 = min(MKT_LIMITS.requestMs, call.deadlineMs)。
 * beforeHttp（ADR D22，2026-12-06）：每次真实 HTTP（含重定向跳、数据源内部翻页、协议握手请求）
 * 发起前调用一次；返回 false 则该 HTTP 不发起，按 budget 拒绝——本地日预算在 transport 层逐
 * HTTP 计数（检查+占用同一段同步代码，无跨 await 窗口）。
 * 401/403 → auth；429 → rate_limit（带 retryAfterMs/retryAt）；其余非 2xx → http。
 * 策略拒绝（白名单外/私网/重定向被拒/超限）→ network + 脱敏 detail。 */
function mktFetchBounded(urlStr, opts, call) {
  opts = opts || {};
  const call_ = call == null ? {} : call;
  const transport = opts.transport || mktHttpsRequest;
  const maxHops = opts.maxHops != null ? opts.maxHops : MKT_LIMITS.maxHops;
  const idleMs = opts.idleMs != null ? opts.idleMs : MKT_LIMITS.idleMs;
  const limitBytes = opts.limitBytes || MKT_LIMITS.maxBodyBytes;
  const proxy = opts.proxy || null;
  const totalMs = Math.min(MKT_LIMITS.requestMs, call_.deadlineMs != null ? Math.max(1, call_.deadlineMs) : MKT_LIMITS.requestMs);
  let totalTimer = null;
  let idleTimer = null;
  let abortCurrent = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
      reject(err);
    };
    const clearTimers = () => {
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(mktErr("timeout", "idle")), Math.min(idleMs, totalMs));
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    totalTimer = setTimeout(() => fail(mktErr("timeout", "request deadline")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    (async () => {
      try {
        let current = String(urlStr || "");
        let hopMethod = opts.method || "GET";
        let hopHeaders = opts.headers || {};
        let hopBody = opts.body;
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw mktErr("cancelled");
          if (call_.signal && call_.signal.aborted) throw mktErr("cancelled");
          const u = mktAssertAllowedUrl(current, hop > 0);
          if (hop > maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
          /* 逐 HTTP 预算闸（ADR D22）：URL 校验通过、即将发起前检查+占用；被拒则本跳不发。 */
          if (typeof call_.beforeHttp === "function" && !call_.beforeHttp()) {
            throw mktErr("budget", "local daily budget reached");
          }
          bumpIdle();
          let res;
          try {
            res = await transport(u.href, {
              method: hopMethod,
              headers: hopHeaders,
              body: hopBody,
              lookup: mktMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal || call_.signal,
              idleMs: Math.min(idleMs, totalMs),
              proxy,
            });
          } catch (e) {
            if (e instanceof MarketError) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted) || (call_.signal && call_.signal.aborted)) {
              throw mktErr("cancelled");
            }
            throw mktErr("network", "transport error");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && (res.headers.location != null ? res.headers.location : null);
            if (!loc) throw mktErr("http", "redirect without location", { httpStatus: status });
            if (hop === maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
            const locRaw = String(loc);
            const locProblem = mktRawUrlProblem(locRaw);
            if (locProblem) throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:" + locProblem });
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:bad-location" }); }
            /* RFC 7231：303 一律转 GET 并丢 body；301/302 惯例上对 POST 同样转 GET（307/308 保持原样） */
            if (status === 303 || ((status === 301 || status === 302) && hopMethod === "POST")) {
              hopMethod = "GET";
              hopBody = null;
            }
            /* 重定向之后一律不带凭据类请求头（无论目标是否同主机）。V4 改白名单：只保留无凭据的通用头——
               x-api-key / X-Finnhub-Token / x-cg-demo-api-key 这类自定义凭据头靠逐个列黑名单迟早漏一个；
               Referer 等站点标识头一并丢（跳到别的源就不该再冒充原站引用）。 */
            if (hopHeaders && typeof hopHeaders === "object") {
              const stripped = {};
              for (const k of Object.keys(hopHeaders)) {
                if (!MKT_REDIRECT_SAFE_HEADERS.test(k)) continue;
                stripped[k] = hopHeaders[k];
              }
              hopHeaders = stripped;
            }
            continue;
          }
          if (status === 401 || status === 403) {
            throw mktErr("auth", "upstream rejected credentials", { httpStatus: status });
          }
          if (status === 429) {
            const wait = mktParseRetryAfterMs(res.headers && res.headers["retry-after"], Date.now());
            const err = mktErr("rate_limit", "rate limited", { httpStatus: 429 });
            if (wait != null) {
              err.retryAfterMs = wait;
              err.retryAt = Date.now() + wait;
            }
            throw err;
          }
          if (!(status >= 200 && status < 300)) {
            throw mktErr("http", "upstream status", { httpStatus: status });
          }
          const declaredRaw = Number(res.headers && (res.headers["content-length"] != null ? res.headers["content-length"] : 0));
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > limitBytes) {
            throw mktErr("network", "body over limit", { detail: "too_large" });
          }
          bumpIdle();
          const bytes = await mktReadBody(res, limitBytes, opts.signal || call_.signal);
          settled = true;
          clearTimers();
          abortCurrent = null;
          resolve({ statusCode: status, headers: res.headers || {}, bytes });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
/* transport/03-decode.cjs —— GBK 解码与 JSON 解析（旧 00 分片迁移，parse 脱敏收紧：
 * 不回显响应体原文，只带长度信息）。 */
"use strict";

/* GBK 解码：Node/Electron 官方构建带 full-icu；小 icu 环境回退 latin1（ASCII 数值不受影响，
 * 名称可能乱码——解析以数值字段为主，不因解码器缺席而抛未捕获异常，MC-XPORT-07）。 */
let mktGbkDecoder;   // undefined=未探测, null=不可用, TextDecoder=可用
function mktDecodeGbk(buf) {
  if (buf == null) return "";
  if (mktGbkDecoder === undefined) {
    try { mktGbkDecoder = new TextDecoder("gbk"); } catch (e) { mktGbkDecoder = null; }
  }
  if (mktGbkDecoder) {
    try { return mktGbkDecoder.decode(buf); } catch (e) { /* 落到 latin1 */ }
  }
  return Buffer.from(buf).toString("latin1");
}

/* JSON 解析：异常一律转 SourceError(parse)，消息不含响应体原文（只带长度）。 */
function mktParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}
/* transport/04-factory.cjs —— mktCreateTransport（总纲 §4.1 冻结签名）。
 * 返回可调用对象：t(url, opts, call) → {statusCode, headers, stream, abort}（单跳），
 * 同时挂运行时 API（对象属性，非跨层作用域符号）：
 *   t.fetch(url, opts, call) → {statusCode, headers, bytes}——白名单/逐跳重验/DNS 守卫/
 *     大小上限/deadline/Retry-After 全套（providers 层经 call.transport.fetch 出网）。
 *   t.decodeGbk(buf) / t.decodeText(buf) —— GBK 与 UTF-8 解码（迁移自旧 core 分片）。
 * opts = { lookupImpl?, proxy? }；加载期零副作用。 */
"use strict";

function mktCreateTransport(opts) {
  const o = opts == null ? {} : opts;
  const lookup = mktMakeGuardedLookup(o.lookupImpl);
  const proxy = o.proxy && o.proxy.host ? o.proxy : null;

  function request(urlStr, reqOpts, call) {
    const c = call == null ? {} : call;
    return mktHttpsRequest(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      lookup,
      proxy,
      signal: c.signal,
      idleMs: reqOpts && reqOpts.idleMs != null ? reqOpts.idleMs : MKT_LIMITS.idleMs,
    });
  }

  function fetch(urlStr, reqOpts, call) {
    return mktFetchBounded(urlStr, {
      method: reqOpts == null ? null : reqOpts.method,
      headers: reqOpts == null ? null : reqOpts.headers,
      body: reqOpts == null ? null : reqOpts.body,
      limitBytes: reqOpts == null ? null : reqOpts.limitBytes,
      lookupImpl: o.lookupImpl,
      proxy,
      signal: c_signal(call),
    }, call);
  }
  function c_signal(call) { return call == null ? null : call.signal; }

  function decodeGbk(buf) { return mktDecodeGbk(buf); }
  function decodeText(buf) { return buf == null ? "" : Buffer.from(buf).toString("utf8"); }

  const t = request;
  t.request = request;
  t.fetch = fetch;
  t.decodeGbk = decodeGbk;
  t.decodeText = decodeText;
  return t;
}
/* providers/00-shared.cjs —— providers 层私有助手（不跨层；与 core 同语义的小副本，
 * 因跨层符号表只冻结 6 个 core 对外符号，层内自足）。
 * 数值缺失/非有限数一律 null；北京/UTC 时间解析失败返回 null，绝不猜。 */
"use strict";

const PROV_TRANSIENT_CODES = ["timeout", "network", "http", "parse", "invalid_data"];
const PROV_FUTURE_SKEW_MS = 5 * 60 * 1000;

function provNum(v) {
  if (v == null) return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function provRound(v, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(d));
}

/* 稳定哈希（FNV-1a 32 位，hex 8 位）：NewsItem/CalendarEvent 的去重 id 用。 */
function provStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}

/* 北京时间日期串 + 时刻串 → epoch ms。 */
function provParseBj(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

/* YYYYMMDDHHMMSS（腾讯 qt[30]）→ epoch ms。 */
function provParseBjCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

/* 上游时间守卫：未来时间 / 离群过期 → invalid_data（契约分册 §3）。 */
function provCheckTimestamp(ts, nowMs, maxAgeMs) {
  if (ts == null) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  if (ts > now + PROV_FUTURE_SKEW_MS) {
    return mktErr("invalid_data", "provider time in future", { detail: "future-time" });
  }
  if (maxAgeMs != null && ts < now - maxAgeMs) {
    return mktErr("invalid_data", "provider time out of range", { detail: "stale-time" });
  }
  return null;
}

/* 分时序列时间守卫（数据契约分册「时间、单位、涨跌幅总口径」）。全量：升序、不在未来。
 * 窗口 = 最后 windowCount 个点（缺省全量）：
 *   - 最新一点距今超过 intradaySeriesMaxAgeMs（16 个自然日）才算「序列已死」——A 股周末与长假休市时上游
 *     返回的仍是最近一个交易日的序列，照常返回，实时性由服务层的 freshness 标；
 *   - 窗口内最老一点不早于「最新 − windowSpanMs」（null 不限）。
 * 过期只针对窗口：深度窗 / 翻页并入的历史点跨多个自然日，不能逐点卡年龄。返回 null 或 MarketError。 */
function provCheckIntradaySeries(points, nowMs, windowSpanMs, windowCount) {
  let last = -Infinity;
  for (const p of points) {
    if (p.timestamp <= last) return mktErr("invalid_data", "provider time not ascending", { detail: "time-order" });
    const bad = provCheckTimestamp(p.timestamp, nowMs, null);
    if (bad) return bad;
    last = p.timestamp;
  }
  const win = windowCount != null ? points.slice(-windowCount) : points;
  if (!win.length) return null;
  const badEnd = provCheckTimestamp(last, nowMs, MKT_LIMITS.intradaySeriesMaxAgeMs);
  if (badEnd) return badEnd;
  if (windowSpanMs != null && win[0].timestamp < last - windowSpanMs) {
    return mktErr("invalid_data", "provider time out of range", { detail: "stale-time" });
  }
  return null;
}

/* provider 输出的 Quote 形状（服务层再补 currency/quoteUnit 并整体校验）。 */
function provQuote(o) {
  const q = o == null ? {} : o;
  return {
    instrumentId: q.instrumentId == null ? null : String(q.instrumentId),
    name: q.name == null ? null : String(q.name),
    price: provNum(q.price),
    change: provNum(q.change),
    changePercent: provNum(q.changePercent),
    open: provNum(q.open),
    high: provNum(q.high),
    low: provNum(q.low),
    previousClose: provNum(q.previousClose),
    volume: provNum(q.volume),
    providerTimestamp: q.providerTimestamp == null ? null : Math.floor(provNum(q.providerTimestamp)),
  };
}

/* 日 K 序列守卫（两家共用）：末根交易日的 UTC 零点距 now 超过 16 个自然日 → 序列已死（stale-time），
 * 末根在未来 → future-time。周末与长假休市不算死（同分时的 intradaySeriesMaxAgeMs 口径）。 */
function provCheckOhlcSeries(bars, nowMs) {
  if (!bars.length) return null;
  return provCheckTimestamp(bars[bars.length - 1].timestamp, nowMs, MKT_LIMITS.intradaySeriesMaxAgeMs);
}

/* 日 K 行 → OHLCBar（契约分册 §3）：pick(row) 给出 [日期, 开, 高, 低, 收, 量]；日期取交易日的 UTC 零点
 * （只表示日期，不是交易时刻）。升序去重；任一价格缺失或非有限数的行丢弃，不伪造。volumeScale 把源的
 * 量单位乘成目录口径（腾讯 A 股是手，×100 成股；其余 1）。指数无复权 → adjustment 恒 "none"。 */
function provBars(rows, pick, volumeScale) {
  const out = [];
  const seen = Object.create(null);
  for (const r of rows == null ? [] : rows) {
    const c = typeof pick === "function" ? pick(r) : r;
    if (!Array.isArray(c)) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(c[0] == null ? "" : c[0]));
    const open = provNum(c[1]), high = provNum(c[2]), low = provNum(c[3]), close = provNum(c[4]);
    if (!m || open == null || high == null || low == null || close == null) continue;
    const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (new Date(ts).toISOString().slice(0, 10) !== m[1] + "-" + m[2] + "-" + m[3]) continue;   // 2026-02-30 这类假日期会被 Date.UTC 悄悄滚成别的日子
    if (seen[ts]) continue;
    seen[ts] = true;
    const vol = provNum(c[5]);
    // 负成交量不是真数据 → 未知
    out.push({ timestamp: ts, open, high, low, close, volume: vol == null || vol < 0 ? null : vol * volumeScale, adjustment: "none", interval: "1d", session: "regular" });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return out;
}

/* provider 输出的分时点（IntradayPoint，无 OHLC）。 */
function provPoint(o) {
  const p = o == null ? {} : o;
  const ts = provNum(p.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: provNum(p.price),
    volume: provNum(p.volume),
  };
}

/* 传输/解析错误归一：SourceError 原样；免 Key 源的 401/403 是反爬（无凭据可换，
 * 按引擎分册 MC-PROV-05 计 http 瞬败，不冻结无凭据档）；其余归 network。 */
function provWrapErr(e, providerId, capability) {
  if (e instanceof MarketError) {
    if (e.code === "auth" && (e.httpStatus === 401 || e.httpStatus === 403)) {
      return mktErr("http", "upstream status", { httpStatus: e.httpStatus });
    }
    return e;
  }
  if (e && e.code === "cancelled") return mktErr("cancelled");
  return mktErr("network", providerId + " " + capability + " request failed");
}

/* 新浪/腾讯共用解码：优先 transport.decodeGbk（迁移自旧 core 分片），缺席回退 utf8。 */
function provDecode(buf, call) {
  const t = call && call.transport;
  if (t && typeof t.decodeGbk === "function") return t.decodeGbk(buf);
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

function provDecodeUtf8(buf) {
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

/* JSON 解析（providers 侧）：异常转 parse，不带原文。 */
function provParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}

/* manifest 能力声明匹配（纯查表）：instrumentIds:null 表示全局能力（无 instrument）。 */
function provDeclares(manifest, capability, instrumentId) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (!c || c.capability !== capability) continue;
    if (c.instrumentIds == null) return instrumentId == null;
    if (instrumentId != null && c.instrumentIds.indexOf(instrumentId) >= 0) return true;
  }
  return false;
}

function provCapabilityEntry(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability) return c;
  }
  return null;
}
/* providers/01-admission.cjs —— 准入登记表（契约分册 §6）与登记门。
 * 原则：代码 MIT 不等于数据权利。状态只允许 APPROVED | BLOCKED，只由受审登记表写入；
 * 配置（market_providers）没有准入字段，用户不能覆盖（总纲 D08）。
 * mktBuildRegistry({config, admission, credentialGet, instruments})：只有 admission === "APPROVED"、配置
 * providers[id].enabled === true、且 required 凭据模式的源已带凭据（credentialGet(profile) 真值）才登记；
 * 传输层白名单再拦一道（host 白名单）。
 *
 * V4.0（2026-12-09，Market V4.0 Native Market Workspace LOCAL_ONLY）：
 * - 技术状态与权利状态分开记：evidence 里 smoke＝主代理当日本机真实取回的样本（路径相对运行现场
 *   raxbox-market-v4-run/s2/wire-samples/），docs＝调研记录（provider-matrix.json，子代理所做、主代理未二次归档原文）。
 * - 准入口径（工作包 DATA_SOURCES.md）：「技术方案可先完整实现并离线回归，取得合法权限/真实数据后经能力门开放」
 *   「严禁为达数量启用未经验证接口」。免 key 且接口实测通过的源默认开启；只有官方规范、没有线上实测的源
 *   （需用户自备 key，本任务不注册账号、不使用用户 Token）→ APPROVED + needsCredential + 默认关闭；
 *   接口无法核实的源 BLOCKED。
 * - 2026-12-12 金十解禁：上游 MCP-only 不再构成退役理由（NO_MCP 约束网关协议；金十由适配器自己讲 MCP）。
 *   用用户提供的 Token 做了真实冒烟并留存样本，登记为「需凭据、默认关闭」。
 * - 2026-12-12 同花顺金融数据：随「参考 Financial-API 查缺补漏功能」接入（A 股个股 / ETF / 指数的检索、报价与
 *   带复权日 K，另带新股日历与 A 股栏目快讯）。官方 REST 契约已核、本机无 Key 未做线上实测 → 与 tickflow /
 *   finnhub 同档：APPROVED + needsCredential + 默认关闭；准入决定待维护者复核（见该条 evidence）。 */
"use strict";

/* 各源默认启用状态：全新安装开总开关后在册的源。凭据门控源恒为 false（设 key 后仍须用户显式开启）。 */
const MKT_PROVIDER_DEFAULTS = {
  sina: true, tencent: true, eastmoney: true,
  coingecko: true, coinbase: true, frankfurter: true, ustreasury: true, fred: true, "fednews": true, "builtin-calendar": true,
  tickflow: false, finnhub: false,
  bls: false, twelvedata: false, jin10: false, hithink: false,
};

const MARKET_PROVIDER_ADMISSION = [
  {
    id: "sina", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#sina_hq", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#sina_quote_intraday", date: "2026-12-04" },
      { kind: "terms-missing", note: "无官方接口条款；强制 Referer 证明存在主动反爬", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走新浪 25/25 个品种成功；日 K 上证 10 根、中证500 5 根", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力，不扩大抓取面（未新增任何符号或端点）"],
    maintainerNeeds: ["准入后仍待补：新浪官方授权，或改走智研平台授权 API 并留存证据"],
  },
  {
    id: "tencent", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#tencent_qt", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#tencent_minute_mkline", date: "2026-12-04" },
      { kind: "terms-missing", note: "网页自用接口，社区整理字段表，无行情接口开放授权", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走腾讯 25/25 个品种成功；日 K 上证 / 恒生科技 / 道琼斯 / 标普成功", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力，不扩大抓取面（未新增任何符号或端点）"],
    maintainerNeeds: ["准入后仍待补：腾讯官方书面许可，或改用合规行情产品并留存授权证据；补齐量单位与字段表的官方出处"],
  },
  {
    id: "eastmoney", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#eastmoney_fastnews", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#eastmoney_paging", date: "2026-12-04" },
      { kind: "terms-missing", note: "存在一般条款但均未授权程序化调用内部接口；快讯文本版权归东财", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：快讯 pageSize 5 / 20 / 50 各如数返回", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: ["V4：保留既有能力（快讯），不扩大抓取面"],
    maintainerNeeds: ["准入后仍待补：东财官方授权或改走 Choice 接口并留存证据"],
  },
  /* ================= V4 新增：免 key、接口已实测 ================= */
  {
    id: "coingecko", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/cg-markets.body + cg-markets2.body：/coins/markets HTTP 200，目录 15 个 coin id 逐个核对（另核对 12 个）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cg-ohlc30.body：days=30 → 180 根 4 小时 K；cg-ohlc90.body：days=90 → 4 天一根（公开档无日粒度，适配器据此改为 days=30 按日聚合）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cg-market-chart.body：days=1 → 288 个 5 分钟点；cg-search.body：/search HTTP 200", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#coingecko（调研记录，官方文档 docs.coingecko.com Demo/Public API）", note: "公开/演示档：须署名 Data provided by CoinGecko、不得转售或再分发；条款原文未由主代理二次归档", date: "2026-12-09" },
      { kind: "decision", note: "V4 LOCAL_ONLY 工作包授权主动实现新来源；接口经主代理实测、能力仅内存展示，按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 Data provided by CoinGecko；仅内存缓存，不持久化、不再分发", "可选 Demo Key 只走 x-cg-demo-api-key 请求头，绝不进 URL", "公开档 OHLC 无日粒度：日线由 4 小时 K 聚合并标 warnings"],
    maintainerNeeds: ["归档 Public/Demo API 条款原文（缓存、速率、署名）并回填 evidence", "按实测速率收紧本地日预算（不采信营销额度）"],
  },
  {
    id: "coinbase", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/cb-products.body：/products HTTP 200（847 个产品），目录 15 个 -USD 现货产品逐个核对在册", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/cb-stats.body、cb-candles-900.body、cb-candles-86400.body：HTTP 200，350 根，字段序 [time, low, high, open, close, volume] 实测一致", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#coinbase（调研记录，官方 OpenAPI：公开行情端点 security: []）", note: "Coinbase Exchange 行情数据使用条款适用；条款原文未由主代理二次归档", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；仅 USD 现货（非 -USD 后缀一律不登记，USD ≠ USDT）；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["仅 USD 计价现货；仅内存缓存，不持久化、不再分发", "/products/<id>/stats 是 24 小时滚动统计：无昨收、时间只认响应头 date，并标 warnings"],
    maintainerNeeds: ["归档 Coinbase Market Data Terms of Use 原文并回填 evidence"],
  },
  {
    id: "frankfurter", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/fx-latest.body：/v1/latest?base=EUR HTTP 200，31 币种；fx-range.body：/v1/<start>..<end> HTTP 200，逐日参考价", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#frankfurter（调研记录）", note: "承载 ECB 每日参考汇率的社区开放 API（ECB 无官方 API）；接口站点使用条款 2026-12-09 未归档 → 缓存按最严", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；数据为 T 日 16:00 CET 左右发布的每日参考价（延迟数据，非实时）；按「免 key 且实测通过」准入并默认开启，仅作外汇的回退来源", date: "2026-12-09" },
    ],
    conditions: ["仅内存缓存，不持久化、不再分发", "参考价＝每日一次：报价标 delayed 与 warnings ecb-daily-reference，不冒充实时", "无昨收/今开/高低/成交量：一律 null"],
    maintainerNeeds: ["归档 frankfurter.dev 与 ECB 参考汇率使用条款并回填 evidence"],
  },
  {
    id: "ustreasury", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/probe/treasury-yield-2026.body / treasury-yield-2025.body：年度 CSV HTTP 200（19064 / 20155 字节，text/csv，CloudFront），表头 Date + 14 个期限列逐字核对，按日期降序、末行无换行符、缺期限为空格", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/engine-smoke/*：引擎真实传输 + 缺省 UA（不带地址时亦通，不按 UA 判别）+ 生产 5 秒上限，适配器全能力各跑一次", date: "2026-12-09" },
      { kind: "verify", ref: "s2/wire-samples/docs/treasury-yield-textview.html：官方说明页——「These rates are commonly referred to as \"Constant Maturity Treasury\" rates, or CMTs」「obtained by the Federal Reserve Bank of New York at or near 3:30 PM each trading day」「fixed maturities, currently 1, 1.5, 2, 3, 4 and 6 months and 1, 2, 3, 5, 7, 10, 20, and 30 years」；1.5 个月序列 2025-02-18 起", date: "2026-12-09" },
      { kind: "verify", ref: "s2/wire-samples/probe/ust-fred-compare.json：与 FRED 样本逐观察日对比——DGS10 45/45、DGS2 233/233、DGS30 233/233 逐值相等；10Y−2Y 同行相减与 T10Y2Y 234/234 相等 → 与 FRED 的 DGS 资产是同一观测量，挂在同一资产上互为来源", date: "2026-12-09" },
      { kind: "rights", note: "美国财政部为美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；该数据页自身无版权声明，站点使用政策页未定位到（候选地址均 404）", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理以引擎真实传输实测；免 key、官方、公有领域；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 U.S. Department of the Treasury；仅内存缓存，不持久化、不再分发", "观测值不是价格：票面收益率单位 %，绝不冒充债券价格", "利差资产由同一观察日两列相减，标 derived-spread；无 vintage / 修订信息（releaseDate null）", "一个年度文件覆盖全部期限：最多取 2 个年度文件，不足按实际条数返回并标 observation-limit-capped"],
    maintainerNeeds: ["定位并归档财政部站点使用政策原文（公有领域声明）并回填 evidence"],
  },
  {
    id: "fred", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/probe/fred-ua-real-url.json：引擎真实传输 + 缺省 UA（带项目地址）+ 生产 5 秒上限，3 轮 × 8 序列（DFF/DGS10/DGS2/DTWEXBGS/UNRATE/CPIAUCSL/PAYEMS/GDPC1）24/24 HTTP 200，表头 observation_date,<序列名>", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/probe/ua-matrix.log：同一端点的 UA 判别——curl 默认 UA、python-requests UA、带项目地址的 RaxBox 标识 → 200；缺省 UA、浏览器 UA、node、不带地址的 RaxBox 标识 → 连接重置（curl exit 92）", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/engine-smoke/*：引擎真实传输 + 缺省 UA + 生产 5 秒上限，适配器全能力各跑一次", date: "2026-12-09" },
      { kind: "decision", note: "端点要求 UA 自报身份并带联系方式：引擎缺省 UA 改为带项目地址的诚实标识后通过，不伪装 curl / python / 浏览器。早先以 curl 默认 UA 取得的 11 个序列样本（s2/wire-samples/fred-<SERIES>.body，当日 5 次里 3 次传输层失败）不作为引擎条件下的通过依据", date: "2026-12-09" },
      { kind: "smoke", ref: "s2/wire-samples/probe/fred-api-nokey.*：api.stlouisfed.org 无 key 返回 HTTP 400 JSON（可达；官方 JSON API 需注册 key，本任务不注册）", date: "2026-12-09" },
      { kind: "docs", ref: "provider-matrix.json#fred（调研记录，官方文档 fred.stlouisfed.org/docs/api/fred/）", note: "DGS/DFF/CPIAUCSL/UNRATE/PAYEMS/DTWEXBGS 为圣路易斯联储公有领域序列；VIXCLS 有版权署名要求未登记；不归档全库、不持久化", date: "2026-12-09" },
      { kind: "terms-missing", note: "公开图表端点不是官方 API、无接口条款归档；FRED API 条款原文亦未归档，带 key 通道未做线上实测", date: "2026-12-09" },
    ],
    conditions: ["观测值不是价格：收益率序列单位 %，绝不冒充债券价格", "仅内存展示，不持久化、不归档、不再分发", "署名：This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis."],
    maintainerNeeds: ["确认公开图表端点的程序化访问政策，或改走带 key 的官方 API，并留存证据", "归档 FRED API 条款与各序列权利说明并回填 evidence", "用合法 key 实测 observations / releases-dates 并留存样本"],
  },
  {
    id: "fednews", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/frb-press-rss.body：https://www.federalreserve.gov/feeds/press_all.xml HTTP 200，RSS 2.0，20 条，5 个类别", date: "2026-12-09" },
      { kind: "rights", note: "美联储理事会为美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；该 RSS 为官方提供的订阅源", date: "2026-12-09" },
      { kind: "decision", note: "接口经主代理实测；只取标题/摘要/链接（内存），个案审批与处罚类不进资讯流；按「免 key 且实测通过」准入并默认开启", date: "2026-12-09" },
    ],
    conditions: ["署名 Federal Reserve Board；仅内存，不转载正文", "Monetary Policy 类别 importance=5，其余类别不评级"],
    maintainerNeeds: [],
  },
  {
    id: "builtin-calendar", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09",
    evidence: [
      { kind: "verify", ref: "federalreserve.gov/monetarypolicy/fomccalendars.htm（FOMC 2026/2027 会议日）", date: "2026-12-09" },
      { kind: "verify", ref: "ecb.europa.eu/press/calendars/mgcgc/html/index.en.html（ECB 2026/2027 货币政策会议日）", date: "2026-12-09" },
      { kind: "verify", ref: "bankofengland.co.uk/monetary-policy/upcoming-mpc-dates（BoE 2026/2027 公布日）", date: "2026-12-09" },
      { kind: "verify", ref: "boj.or.jp/en/mopo/mpmsche_minu/index.htm（BoJ 2026/2027 议息会议与公布日）", date: "2026-12-09" },
      { kind: "note", note: "三家央行页面均未列出决议时刻：FOMC 14:00 美东、ECB 14:15/14:45 中欧、BoE 12:00 伦敦为各央行一贯安排，事件标 timeVerified:false", date: "2026-12-09" },
    ],
    conditions: ["零网络、零抓取：只收录已核对的官方日程", "没有公布值：到点后 awaiting，不伪造实际值", "覆盖到 2027-12-31，界面明示覆盖范围"],
    maintainerNeeds: ["每年第四季度核对并续写下一年日程（四家央行官方页）"],
  },
  /* ================= V4 新增：凭据门控（官方规范已核、无线上实测） ================= */
  {
    id: "tickflow", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "s2/wire-samples/docs/tickflow-openapi.json：官方 OpenAPI（TickFlow 行情数据 API 1.0.0）取回，适配器按规范重写", date: "2026-12-09" },
      { kind: "smoke", ref: "无 key 单次 GET 返回 HTTP 401（调研记录），证实 x-api-key 请求头门控", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke；响应形状只有规范依据，离线夹具按规范示例构造", date: "2026-12-09" },
      { kind: "terms-missing", note: "tickflow.org/legal/terms 条款原文未归档；按用户自备 key 的客户端模式登记", date: "2026-12-09" },
      { kind: "decision", note: "维护者决定准入：没有供应方书面许可；只有官方规范、没有线上实测（本任务不注册账号、不使用用户 Token），按「技术方案先实现并离线回归」登记为用户自备 key 的客户端模式，默认关闭，设 key 后仍须显式开启才发请求", date: "2026-12-09" },
    ],
    conditions: ["用户自备 API key（只走请求头，不进 URL、不进日志）", "默认关闭：设 key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "港股 N.HK 与 A 股 ETF 的代码形态由规范示例推导，线上首次成功即视为校准"],
    maintainerNeeds: ["用合法账号实测 quotes/klines/instruments/metrics 并留存样本", "归档服务条款原文", "校准目录映射与量单位后回填 evidence"],
  },
  {
    id: "finnhub", admission: "APPROVED", approvedAt: "2026-12-09", updatedAt: "2026-12-09", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "s2/wire-samples/docs/finnhub-swagger-extracted.json：官方文档页内嵌 Swagger 2.0（Finnhub API 1.0.0）取回并逐端点核对", date: "2026-12-09" },
      { kind: "smoke", ref: "无 key 单次 GET 返回 HTTP 401（调研记录），证实 X-Finnhub-Token 门控", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke；premium-only 的 candles 与经济日历不声明", date: "2026-12-09" },
      { kind: "terms-missing", note: "Finnhub 服务条款原文未归档；按用户自备 key 的客户端模式登记", date: "2026-12-09" },
      { kind: "decision", note: "维护者决定准入：没有供应方书面许可；只有官方规范、没有线上实测（本任务不注册账号、不使用用户 Token），按「技术方案先实现并离线回归」登记为用户自备 key 的客户端模式，默认关闭，设 key 后仍须显式开启才发请求", date: "2026-12-09" },
    ],
    conditions: ["用户自备 API key（只走 X-Finnhub-Token 请求头）", "默认关闭：设 key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发"],
    maintainerNeeds: ["用合法账号实测 quote/metric/market-status/news 并留存样本", "归档服务条款原文并回填 evidence"],
  },
  /* ================= V4 BLOCKED ================= */
  {
    id: "bls", admission: "BLOCKED", approvedAt: null, updatedAt: "2026-12-09",
    evidence: [
      { kind: "smoke", ref: "s2/wire-samples/bls-ics.body / bls-ics-curlua.body：bls.ics 对标识型 UA 与 curl 默认 UA 均返回 HTTP 403（Akamai Access Denied）", date: "2026-12-09" },
      { kind: "note", note: "调研记录曾记 smoke PASS，主代理复测推翻；不靠伪装浏览器 UA 绕过上游访问控制", date: "2026-12-09" },
    ],
    conditions: ["适配器保留为候选；解除 BLOCKED 需上游许可程序化访问或提供官方机器可读端点，并留存真实 smoke"],
    maintainerNeeds: ["确认 BLS 对自动化访问的政策；取得可用的官方发布日程接口"],
  },
  {
    id: "twelvedata", admission: "BLOCKED", approvedAt: null, updatedAt: "2026-12-09",
    evidence: [
      { kind: "spec-missing", note: "官方文档页为 JS 渲染、无机器可读规范可取（openapi.json 404）；响应形状无法独立核实", date: "2026-12-09" },
      { kind: "smoke-missing", note: "无合法 key，未做真实 smoke", date: "2026-12-09" },
    ],
    conditions: ["适配器保留为候选实现；严禁为达数量启用未经验证接口——核实响应形状并留存样本后方可改判"],
    maintainerNeeds: ["取得官方规范或合法账号样本，逐端点校准适配器"],
  },
  /* ================= 2026-12-12 解禁：真实冒烟已做 ================= */
  {
    id: "jin10", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,
    evidence: [
      { kind: "spec", note: "mcp.jin10.com/app 接入页：标准 MCP（Streamable HTTP）、Bearer Token、覆盖贵金属/外汇/期货/股市/快讯；页面为脚本渲染单页，无服务条款正文", date: "2026-12-12" },
      { kind: "smoke", note: "无 Token 的 initialize / tools/list 一律 HTTP 401「no bearer token」（2026-12-11 两次）：无匿名通路", date: "2026-12-11" },
      { kind: "smoke", note: "用户提供的 Token 真实冒烟（样本留存，Token 不入库）：initialize 回 serverInfo jin10-mcp 1.0.0、协议版本协商接受 2025-03-26；tools/list 共 8 个工具，适配器要求的 get_quote / get_kline / list_calendar / list_flash / search_flash 全部在册且参数名一致", date: "2026-12-12" },
      { kind: "smoke", note: "get_quote 实测 XAUUSD / XAGUSD / EURUSD / USDJPY / COPPER / 000001 / SPX / HSI 均返回 close / open / high / low / ups_price / ups_percent / volume / time（+08:00）；不支持的品种回 status 400 + 说明", date: "2026-12-12" },
      { kind: "smoke", note: "get_kline 实测：time 为截止时点、返回该时点之前最新在前的分钟 K，count 上限 100（101 被钳到 100），只回溯 24 小时——与适配器翻页写法一致；list_flash 游标翻页与 has_more 正常；list_calendar 238 条，star 1–5、affect_txt 取值 利多/利空/影响较小/未公布/空", date: "2026-12-12" },
      { kind: "catalog", note: "金十官方品种表 quote://codes 共 97 项，与内置目录按代码＋名称对上 27 项（贵金属 5、外汇 8、指数 14）写入 providerSymbols；USDCNH 在金十标注「美元/人民币」，在岸离岸不明，不进表", date: "2026-12-12" },
      { kind: "terms-missing", note: "服务条款与数据授权正文未归档（接入页没有，站内未找到）；按用户自备 Token 的客户端模式登记", date: "2026-12-12" },
      { kind: "quota-unknown", note: "真实日额度未查证：本地预算沿用保守自设硬顶（报价 50 / 分时 30 / 搜索 30）", date: "2026-12-12" },
      { kind: "decision", note: "维护者决定准入（2026-12-11 用户发令解禁并提供 Token 做冒烟）：没有供应方书面许可；按用户自备 Token 的客户端模式登记，默认关闭，设 Token 后仍须显式开启才发请求", date: "2026-12-12" },
    ],
    conditions: ["用户自备 Token（只走 Authorization 头，不进 URL、不进日志、错误两层清洗）", "默认关闭：设 Token 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "报价路由排在免费源之后（优先级 9）：免费源失败时才兜底；资讯流上显式启用后会排在东财之前先被调用，受本地日预算封顶"],
    maintainerNeeds: ["归档服务条款原文并回填 evidence", "查证真实日额度后校准 MKT_DAILY_BUDGET.jin10"],
  },
  /* ================= 2026-12-12 接入：官方契约已核、无凭据未做线上实测 ================= */
  {
    id: "hithink", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,
    evidence: [
      { kind: "spec", ref: "Hithink-Tech-Org/Financial-API@850d0e7 docs/api/{README,meta/tickers-search,a-share/prices,index/a-share-index,fund/fund-market,a-share/ipo-calendar-list,news/news-flash}.md：官方 REST 契约镜像（接口正文由官方文档源确定性同步）；逐端点核对信封 {code,message,request_id,data}、字段名、参数名（基金快照是单数 thscode）与错误码表", date: "2026-12-12" },
      { kind: "smoke", ref: "s2/wire-samples/probe/hithink-api-nokey-search.body / hithink-api-nokey-snapshot.body（2026-12-12 无 Key 探测：引擎真实传输 + 缺省 UA，不带任何凭据）：GET /api/meta/tickers/search?q=600519&limit=1 与 GET /api/a-share/prices/snapshot?thscodes=600519.SH 均 HTTP 200、application/json，信封 {code:2003, message:\"Missing X-api-key\", data:null, request_id}——端点可达、缺省 UA 未被拦、鉴权走 X-api-key 请求头；业务错误也是 HTTP 200，2003 归 auth；响应头 x-ratelimit-limit: 15（未认证请求的档位，已认证档位未知）", date: "2026-12-12" },
      { kind: "smoke", ref: "s2/wire-samples/probe/hithink-api-rejected-search.body / hithink-api-rejected-smoke-20261212.json（2026-12-12 用户提供的令牌，经适配器与引擎真实传输）：检索 6 次均 HTTP 200、信封 {code:2003, message:\"Invalid or revoked API key\"}，适配器归 auth；令牌未出现在任何 URL 或响应体里。该令牌不是本服务认可的 API Key（头部 kid 为 mcp-api，经查 MCP 入口的握手与工具清单不验凭据，数据调用同样回 2003）——只验证了「带凭据被拒 → auth」这条失败路径，数据路径仍未取到", date: "2026-12-12" },
      { kind: "smoke-missing", note: "带合法 Key 的数据路径未做真实 smoke（本机没有可用 API Key；2026-12-12 用户提供的令牌被数据层拒绝，见上一条）；code=0 的响应形状只有文档依据，离线夹具按文档示例构造（spec-based）", date: "2026-12-12" },
      { kind: "terms-missing", note: "服务条款与数据授权正文未归档（文档只写「实际权限、频率和时间范围以账号授权和接口文档为准」）；按用户自备 Key 的客户端模式登记", date: "2026-12-12" },
      { kind: "quota-unknown", note: "官方未公布额度：本地预算沿用同类凭据源的保守硬顶（每能力 480 / 日，按真实出网 HTTP 计）", date: "2026-12-12" },
      { kind: "decision", note: "2026-12-12 维护者指示「参考 Financial-API 查缺补漏功能」，据此登记为用户自备 Key 的客户端模式：没有供应方书面许可、带 Key 的数据路径没有线上实测（只做过无 Key 探测与一次被拒的带令牌请求）；默认关闭，设 Key 后仍须显式开启才发请求。准入决定待维护者复核", date: "2026-12-12" },
    ],
    conditions: ["用户自备 API Key（只走 X-api-key 请求头，不进 URL、不进日志、错误两层清洗）", "默认关闭：设 Key 后仍须显式开启才发请求", "条款未归档前缓存按最严：不持久化、不再分发", "接入面只有 A 股个股 / ETF / 指数（含同花顺板块指数）的检索、报价、日线，与沪深京新股日历、A 股栏目快讯；LOF 只有快照没有日线、场外基金只有净值（不入目录）；分钟 K、港股美股行情在该服务的公开接入范围之外，不接", "路由排在免费源与 tickflow / finnhub 之后（优先级 9）"],
    maintainerNeeds: ["复核本条准入决定（登记时维护者只给了「查缺补漏」的指示，未单独明示准入）", "归档服务条款与数据授权原文并回填 evidence", "用合法 Key 实测 search / snapshot / historical / ipo / flash 并留存样本，校准字段与量单位（ETF 文档没写成交量单位；指数文档字段表经引用链是「股」、示例量额比隐含「手」，实测前不给）；确认新股日历单次是否全量（文档提分页但没有可传的页参数）、快讯 encoded_url 的主机名与限流阈值（未认证请求响应头 x-ratelimit-limit 15；参考实现按约 5 QPS 自设客户端间隔）", "查证真实额度后校准 MKT_DAILY_BUDGET.perProvider.hithink"],
  },
];

/* 默认路由优先级（契约分册 §5）：已核对的官方/公开源与轻量免费源在前，延迟数据与凭据源在后。 */
const PROV_DEFAULT_PRIORITY = {
  "builtin-calendar": 1, sina: 1,
  tencent: 2, ustreasury: 2, coinbase: 3, coingecko: 3, fred: 3,
  fednews: 8, frankfurter: 8, tickflow: 7, finnhub: 8,
  eastmoney: 10, jin10: 9, bls: 11, twelvedata: 9, hithink: 9,
};

/* 登记门：admission 表 × 配置（× 凭据）→ { instruments, providers, routes }。
 * admission 参数允许测试注入等效形状的表；没传才用受审登记表。
 * credentialGet(profile) 可选：required 凭据模式的源没有可用凭据就不登记——不进路由链，
 * 查询直接落到其它源；optional 模式（公开档可用）有则带、没有照常登记。
 * instruments 可选（自定义资产并入后的全量目录）；没传用内置目录。 */
function mktBuildRegistry(opts) {
  const o = opts == null ? {} : opts;
  // 传了但不是非空数组（空数组、null、字符串）→ 一个都不登记：畸形入参不得静默换成生产登记表（fail-closed）
  const table = o.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(o.admission) ? o.admission : []);
  const config = o.config == null ? {} : o.config;
  const providersCfg = config.providers == null ? {} : config.providers;
  const routesCfg = config.routes == null ? {} : config.routes;
  const credentialGet = typeof o.credentialGet === "function" ? o.credentialGet : null;
  const instruments = Array.isArray(o.instruments) && o.instruments.length ? o.instruments : MKT_INSTRUMENTS;
  const factories = {
    sina: mktSinaCreate,
    tencent: mktTencentCreate,
    eastmoney: mktEastmoneyCreate,
    coingecko: mktCoingeckoCreate,
    coinbase: mktCoinbaseCreate,
    frankfurter: mktFrankfurterCreate,
    ustreasury: mktUstreasuryCreate,
    fred: mktFredCreate,
    bls: mktBlsCreate,
    tickflow: mktTickflowCreate,
    twelvedata: mktTwelveDataCreate,
    finnhub: mktFinnhubCreate,
    hithink: mktHithinkCreate,
    jin10: mktJin10SourceCreate,
    "builtin-calendar": mktBuiltinCalendarCreate,
    fednews: mktFedNewsCreate,
  };
  const providers = [];
  for (const rec of table) {
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.admission !== "APPROVED") continue;               // 准入门（双层 fail-closed 的第一层）
    const cfg = mktIsOwn(providersCfg, rec.id);
    if (!cfg || cfg.enabled !== true) continue;               // 配置里显式启用才登记
    const factory = mktIsOwn(factories, rec.id);
    if (typeof factory !== "function") continue;
    let adapter = null;
    /* 工厂第二参交「该源此刻有没有凭据」：个别源的能力面随凭据变化（如 FRED 的经济日历只有带 Key 的
       官方通道——没 Key 就不该声明，否则每次日历合并都白跑一趟并落一个 unconfigured 失败）。 */
    try { adapter = factory(instruments, { hasCredential: (pid) => Boolean(credentialGet && credentialGet(pid)) }); } catch (e) { adapter = null; }
    if (!adapter || adapter.id !== rec.id) continue;
    const mode = mktCredentialMode(rec.id, adapter.manifest);
    if (mode === "required" && (!(credentialGet && credentialGet(rec.id)))) continue;   // 需凭据的源无凭据不登记
    providers.push(adapter);
  }
  providers.sort((a, b) => {
    const pa = a.manifest && a.manifest.priority != null ? a.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, a.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, a.id));
    const pb = b.manifest && b.manifest.priority != null ? b.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, b.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, b.id));
    if (pa !== pb) return pa - pb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;           // 同优先级按 id 稳定排序（登记顺序不影响路由）
  });
  /* 路由：按能力列已登记源；config.routes 只能重排已登记且声明该能力的源（fail-closed 过滤）。
   * 纯本地能力（trading.clock）不建路由。 */
  const routes = Object.create(null);
  for (const cap of MKT_CAPABILITIES_STAGE_A) {
    if (MKT_LOCAL_CAPABILITIES.indexOf(cap) >= 0) continue;
    const declaring = [];
    for (const p of providers) {
      if (provDeclares(p.manifest, cap, null) || provCapabilityHasAny(p.manifest, cap)) declaring.push(p.id);
    }
    if (!declaring.length) continue;
    const ordered = [];
    const override = mktIsOwn(routesCfg, cap);
    if (Array.isArray(override)) {
      for (const pid of override) {
        if (declaring.indexOf(pid) >= 0 && ordered.indexOf(pid) < 0) ordered.push(pid);
      }
    }
    for (const pid of declaring) {
      if (ordered.indexOf(pid) < 0) ordered.push(pid);
    }
    routes[cap] = ordered;
  }
  return { instruments, providers, routes };
}

/* 该 provider 是否为某能力声明了至少一个 instrument。 */
function provCapabilityHasAny(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability && Array.isArray(c.instrumentIds) && c.instrumentIds.length) return true;
  }
  return false;
}
/* providers/02-sina.cjs —— 新浪源适配器（契约分册 §4.1）。
 * 字段序与坑点（实测核对，参考实现 c8e2f0bd；hf_ 今开位 2026-12-05 连续取样更正）：
 *   hf_：[0]现价 [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间 [7]昨收（涨跌用它） [8]今开 [12]日期 [13]名称
 *        （[1] 黄金白银重复昨收，其余品种为空）。[3] 不是今开：它随现价同步移动、与 [2] 恒差一个买卖
 *        价差；[8] 全天不变才是今开。误用 [3] 算涨跌会把 +2% 算成 -0.01%（MC-PROV-01）。
 *   fx_s：[0]时间 [5]昨收（唯一全品种稳定） [6]最高 [7]最低 [8]现价 [9]名称 [17]日期；
 *        [10] 涨跌「点」与 [11] 涨跌幅单位不统一，禁用；无今开 → null 不拿昨收顶替。
 *   rt_：[1]名称 [2]今开 [3]昨收 [4]最高 [5]最低 [6]现价 [7]涨跌 [8]涨跌% [17]日期 [18]时间。
 *   sh/sz 指数（2026-12-05 实测）：[0]名称 [1]今开 [2]昨收 [3]现价 [4]最高 [5]最低 [30]日期 [31]时间；
 *        [8] 成交量上证按手、深证按股（与腾讯手数对照：上证相等、深证差 100 倍），口径不一致 → 不取。
 *   分时 minLine_1d：价格取 [1]、完整时间戳取末列（北京时间串）；JSONP 需正则提取 =({…})。
 * 日K kline（quotes.sina.cn，仅 sh/sz 指数，2026-12-05 实测）：行 {day, open, high, low, close, volume}，量为股；
 * 上证 10 根与腾讯逐根一致（腾讯量是手，×100 后等于这里）。
 * 必须带 Referer: https://finance.sina.com.cn，缺失一律 403。分时只产 IntradayPoint，
 * 没有 open/high/low/close（D09）；外汇与恒指无新浪分时，不声明（堵回退漏洞）。 */
"use strict";

const PROV_SINA_REFERER = "https://finance.sina.com.cn";
const PROV_SINA_BATCH_MAX = 8;       // 与 manifest limits.batchMax 一致

function mktSinaParseHf(f, instrumentId, nowMs) {
  const price = provNum(f[0]);
  if (price == null) throw mktErr("parse", "sina hf: no price");
  const prev = provNum(f[7]) != null ? provNum(f[7]) : provNum(f[1]);
  const ts = provParseBj(f[12], f[6]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[13] == null || f[13] === "" ? null : f[13],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[8]),                            // 今开是 [8]；[3] 是卖价（随现价移动），不进 open
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,                                   // 新浪报价无量
    providerTimestamp: ts,
  });
}

function mktSinaParseFx(f, instrumentId, nowMs) {
  const price = provNum(f[8]);
  if (price == null) throw mktErr("parse", "sina fx: no price");
  const prev = provNum(f[5]);
  const ts = provParseBj(f[17], f[0]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[9] == null || f[9] === "" ? null : f[9],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: null,                                     // fx_s 无今开：保持 null
    high: provNum(f[6]),
    low: provNum(f[7]),
    volume: null,
    providerTimestamp: ts,
  });
}

function mktSinaParseRt(f, instrumentId, nowMs) {
  const price = provNum(f[6]);
  if (price == null) throw mktErr("parse", "sina rt: no price");
  const prev = provNum(f[3]);
  const ts = provParseBj(f[17], f[18]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[7]) != null ? provNum(f[7]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[8]) != null ? provNum(f[8]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[2]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,
    providerTimestamp: ts,
  });
}

function mktSinaParseStock(f, instrumentId, nowMs) {
  const price = provNum(f[3]);
  if (price == null) throw mktErr("parse", "sina stock: no price");
  const prev = provNum(f[2]);
  const ts = provParseBj(f[30], f[31]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[0] == null || f[0] === "" ? null : f[0],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[1]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,                                   // [8] 上证手 / 深证股口径不一，不取
    providerTimestamp: ts,
  });
}

function mktSinaCreate(instruments) {
  const byId = Object.create(null);
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.sina) byId[ins.id] = ins;
  }
  const quoteIds = [];
  const intradayIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols) continue;
    const s = ins.providerSymbols.sina;
    if (!s) continue;
    quoteIds.push(ins.id);
    if (s.indexOf("hf_") === 0) intradayIds.push(ins.id);   // 仅 hf_ 系有分时；fx/rt 不声明
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.sina ? ins.providerSymbols.sina : null;
  }
  /* 日K：新浪现成接口只覆盖 A 股指数（sh/sz）。 */
  const ohlcIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && /^(sh|sz)\d{6}$/.test(String(ins.providerSymbols.sina || ""))) ohlcIds.push(ins.id);
  }

  function intradaySymbolFor(instrumentId) {
    const s = symbolFor(instrumentId);
    if (!s || s.indexOf("hf_") !== 0) return null;
    return s.slice(3);
  }

  const manifest = {
    id: "sina",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.sina,
    attribution: "新浪财经",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: quoteIds, quality: "live", limits: { batchMax: 8, maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: quoteIds.slice(), quality: "live", limits: { batchMax: 8, maxBodyBytes: 256 * 1024 } },
      { capability: "chart.intraday", instrumentIds: intradayIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: ohlcIds, quality: "live", limits: { maxBars: 320, maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function fetchQuoteText(symbols, capability, call) {
    let res;
    try {
      res = await call.transport.fetch("https://hq.sinajs.cn/list=" + symbols.map(encodeURIComponent).join(","), {
        method: "GET",
        headers: { "Referer": PROV_SINA_REFERER },
        limitBytes: 256 * 1024,
      }, call);
    } catch (e) { throw provWrapErr(e, "sina", capability); }
    return provDecode(res.bytes, call);
  }

  function parseBySymbol(sym, fields, instrumentId, call) {
    return sym.indexOf("hf_") === 0 ? mktSinaParseHf(fields, instrumentId, call.now)
      : sym.indexOf("fx_s") === 0 ? mktSinaParseFx(fields, instrumentId, call.now)
        : /^(sh|sz)\d{6}$/.test(sym) ? mktSinaParseStock(fields, instrumentId, call.now)
          : mktSinaParseRt(fields, instrumentId, call.now);
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "sina: no symbol for instrument");
    const text = await fetchQuoteText([sym], "quote.latest", call);
    const m = text.match(/="([^"]*)"/);
    if (!m || !m[1]) throw mktErr("parse", "sina quote: empty payload");
    const q = parseBySymbol(sym, m[1].split(","), id, call);
    return { quotes: [q], providerTimestamp: q.providerTimestamp };
  }

  /* 批量：list= 支持逗号多码；单请求至多 batchMax（8）个代码，更多则顺序分批。
   * 每行独立解析：空串（停牌 / 代码无数据）与单项时间离群只丢该项，不让一行拖垮整批；
   * 缺失项由服务层标 missing（partial），不留伪造行。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > 32) throw mktErr("invalid_data", "sina: batch size out of range");
    const idBySymbol = Object.create(null);
    for (const id of ids) {
      const s = symbolFor(id);
      if (!s) throw mktErr("unsupported", "sina: no symbol for instrument");
      idBySymbol[s] = id;
    }
    const quotes = [];
    let latest = null;
    for (let i = 0; i < ids.length; i += PROV_SINA_BATCH_MAX) {
      const syms = ids.slice(i, i + PROV_SINA_BATCH_MAX).map((id) => symbolFor(id));
      const lines = (await fetchQuoteText(syms, "quote.batch", call)).split("\n");
      for (const rawLine of lines) {
        const m = /^var hq_str_([^="]+)="([^"]*)";?\s*$/.exec(rawLine.trim());
        if (!m || !m[2]) continue;
        const id = mktIsOwn(idBySymbol, m[1]);
        if (!id) continue;                      // 上游多回的代码不认
        let q;
        try {
          q = parseBySymbol(m[1], m[2].split(","), id, call);
        } catch (e) {
          if (e instanceof MarketError && (e.code === "parse" || e.code === "invalid_data")) continue;
          throw e;
        }
        quotes.push(q);
        if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
      }
    }
    if (!quotes.length) throw mktErr("parse", "sina batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const sym = intradaySymbolFor(id);
    if (!sym) throw mktErr("unsupported", "sina: no intraday for instrument");
    const url = "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_" + encodeURIComponent(sym) +
      "=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=" + encodeURIComponent(sym);
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", headers: { "Referer": PROV_SINA_REFERER }, limitBytes: 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "sina", "chart.intraday"); }
    const text = provDecode(res.bytes, call);
    const m = text.match(/=\((\{[\s\S]*\})\)/);
    if (!m) throw mktErr("parse", "sina intraday: jsonp wrapper missing");
    const parsed = provParseJson(m[1], "sina intraday JSON 解析失败");
    const rows = Array.isArray(parsed.minLine_1d) ? parsed.minLine_1d : [];
    if (!rows.length) throw mktErr("unavailable", "sina intraday: empty series", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const stamp = r[r.length - 1];
      const ts = typeof stamp === "string" && stamp.length > 10 ? provParseBj(stamp.slice(0, 10), stamp.slice(11, 16)) : null;
      const price = provNum(r[1]);
      if (ts == null || price == null) continue;
      const last = points[points.length - 1];
      if (last && ts === last.timestamp) { last.price = price; continue; }   // 新浪开盘快照会重发同一分钟（2026-12-07 实测 07:01 两行）：后值覆盖；真倒挂仍交时间守卫拒绝
      points.push({ timestamp: ts, price, volume: null });   // IntradayPoint：无 OHLC
    }
    if (!points.length) throw mktErr("parse", "sina intraday: no usable rows");
    /* 时间守卫（provCheckIntradaySeries）：升序、不在未来；最新一点距今 ≤16 个自然日（序列没死）——
     * min_line_1d 是单日分时，周末与长假休市时返回的仍是最近一个交易日，照常返回。 */
    const bad = provCheckIntradaySeries(points, call.now, null);
    if (bad) throw bad;
    const want = request.params && request.params.points != null ? request.params.points : 240;
    return { points: points.slice(-want), providerTimestamp: points[points.length - 1].timestamp, warnings: [] };
  }

  /* 日K（scale=240 即日线）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym || !/^(sh|sz)\d{6}$/.test(sym)) throw mktErr("unsupported", "sina: no daily kline for instrument");
    const limit = request.params && request.params.limit != null ? request.params.limit : 120;
    const url = "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=" + encodeURIComponent(sym) +
      "&scale=240&ma=no&datalen=" + String(limit);
    let rows;
    try {
      const res = await call.transport.fetch(url, { method: "GET", headers: { "Referer": PROV_SINA_REFERER }, limitBytes: 1024 * 1024 }, call);
      rows = provParseJson(provDecodeUtf8(res.bytes), "新浪日K JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "sina", "chart.ohlc"); }
    if (!Array.isArray(rows)) throw mktErr("invalid_data", "sina kline: unexpected shape");
    const bars = provBars(rows, (r) => (r && typeof r === "object" ? [r.day, r.open, r.high, r.low, r.close, r.volume] : null), 1);
    if (!bars.length) throw mktErr("unavailable", "sina kline: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "sina: capability not declared");
  }

  return {
    id: "sina",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/03-tencent.cjs —— 腾讯源适配器（契约分册 §4.2）。
 * qt 以 ~ 分隔（实测 A 股行 381 字段）：
 *   [1]名称 [2]代码（回校验） [3]现价 [4]昨收 [5]今开 [6]成交量 [30]时间 [31]涨跌额 [32]涨跌%
 *   [30] 按家族分（2026-12-05 实测）：sh/sz 是 YYYYMMDDHHMMSS（北京时间）；hk 是 "YYYY/MM/DD HH:MM:SS"
 *   （港铁时间，与北京时间同为 UTC+8，照常解析）；us 是 "YYYY-MM-DD HH:MM:SS" 且为美东时间——不能当
 *   北京时间解，保持 null（数据时间未知，不猜）。
 *   [33]最高 [34]最低；none_match 占位行跳过。另有两族布局不同，按代码前缀分派（见下方两个解析器）：
 *   hf_ 外盘期货（逗号分隔）、wh 外汇（22 字段）。
 * 分时行 "HHMM 价格 量 额"；date 字段 YYYYMMDD 或空（盘中美股），空时兜底 qt[30] 前 10 位。
 * m5 行 [YYYYMMDDHHMM, open, close, high, low, volume, {}, 涨跌%]——close 是 [2]、
 * high 是 [3]、low 是 [4]。m5 仅 sh/sz（A 股指数 4 只）；close/volume 转 IntradayPoint +
 * mixed-interval 警告（D09：分时不是 K 线）；固定窗口 320 根，240 根窗口不被 100 截断。
 * 量单位：A 股口径=手。恒指/美指无 4h 深度窗口 → unavailable。
 * 日K fqkline/get（2026-12-05 实测）：行 [日期, 开, 收, 高, 低, 量]——第 2 位是收盘不是最高；键 day（指数无复权）。
 * 覆盖 sh/sz、hk 与美股（美股必须用带点的代码 us.DJI，不带点只给当天 1 根）；hf_ / wh 报 param error。
 * 量：A 股是手（×100 成股，与新浪同日逐根核对一致）、港股是港元成交额、美股是股。 */
"use strict";

/* 代码位回校验（防串号）：返回行的 [2] 必须与请求代码对应——sh/sz/bj、hk 去市场前缀，us 前加「.」
 * （usDJI → .DJI，2026-12-05 实测）。对不上就当这一行不是我们要的，不拿别的资产行顶替。 */
function mktTencentExpectedQtCode(sym) {
  const s = String(sym == null ? "" : sym);
  if (/^(sh|sz|bj|hk)/.test(s)) return s.slice(2);
  if (/^us/.test(s)) return "." + s.slice(2);
  return null;
}

function mktTencentParseQtTime(raw, sym) {
  const s = String(raw == null ? "" : raw).trim();
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (m) return /^hk/.test(String(sym == null ? "" : sym)) ? provParseBj(m[1] + "-" + m[2] + "-" + m[3], m[4] + ":" + m[5] + ":" + m[6]) : null;
  return provParseBjCompact(s);
}

function mktTencentParseQt(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  const expected = mktTencentExpectedQtCode(sym);
  if (expected != null && String(f[2] == null ? "" : f[2]) !== expected) return null;
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[4]);
  const ts = mktTencentParseQtTime(f[30], sym);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[31]) != null ? provNum(f[31]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[32]) != null ? provNum(f[32]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[5]),
    high: provNum(f[33]),
    low: provNum(f[34]),
    volume: provNum(f[6]),                          // A 股口径=手（manifest 声明）
    providerTimestamp: ts,
  });
}

/* 分时行 "0930 3657.99 3744124 6233609466.50" → 点；day 为空时由调用方兜底。 */
function mktTencentParseMinRow(row, day) {
  const parts = String(row).trim().split(/\s+/);
  if (parts.length < 2) return null;
  const hhmm = parts[0], price = provNum(parts[1]);
  if (!/^\d{4}$/.test(hhmm) || price == null) return null;
  if (!day) return null;
  const ts = provParseBj(day, hhmm.slice(0, 2) + ":" + hhmm.slice(2));
  if (ts == null) return null;
  return { timestamp: ts, price, volume: provNum(parts[2]) };
}

/* 外盘期货 hf_（逗号分隔，2026-12-05 实测）：[0]现价 [1]涨跌% [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间
 * [7]昨收 [8]今开 [12]日期 [13]名称——与新浪 hf_ 同构，只是 [1] 是涨跌% 而非昨收；[3] 同样是卖价不是今开。 */
function mktTencentParseHf(raw, instrumentId, nowMs) {
  const m = /="([^"]*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split(",");
  const price = provNum(f[0]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[7]);
  const ts = provParseBj(f[12], f[6]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[13] == null || f[13] === "" ? null : f[13],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[8]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 外汇 wh（~ 分隔 22 字段，2026-12-05 实测）：[1]名称 [2]代码 [3]现价 [5]时间（YYYYMMDDHHMMSS） [6]昨收
 * [7]今开 [8]最高 [9]最低 [12]涨跌额 [13]涨跌%；[4] 恒为 0 不用。比新浪 fx_s 多今开与可信的涨跌幅。 */
function mktTencentParseWh(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  if (f.length < 22) return null;
  if (String(f[2] == null ? "" : f[2]) !== String(sym == null ? "" : sym).slice(2)) return null;   // 代码位回校验
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[6]);
  const ts = provParseBjCompact(f[5]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[12]) != null ? provNum(f[12]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[13]) != null ? provNum(f[13]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[7]),
    high: provNum(f[8]),
    low: provNum(f[9]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 按代码族分派：hf_ 外盘期货、wh 外汇走各自的布局，其余（sh/sz/hk/us）走通用 qt。 */
function mktTencentParseRow(raw, sym, instrumentId, nowMs) {
  if (/^hf_/.test(sym)) return mktTencentParseHf(raw, instrumentId, nowMs);
  if (/^wh/.test(sym)) return mktTencentParseWh(raw, instrumentId, nowMs, sym);
  return mktTencentParseQt(raw, instrumentId, nowMs, sym);
}

function mktTencentCreate(instruments) {
  const byId = Object.create(null);
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) byId[ins.id] = ins;
  }
  const capIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) capIds.push(ins.id);
  }
  /* 日K：sh/sz/hk/us 有（fqkline/get 不认 hf_ / wh）。 */
  const ohlcIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) ohlcIds.push(id);
  }

  /* 分时只有 sh/sz/hk/us 有（minute/query 不认 hf_ / wh，2026-12-05 实测）：这两族不声明 chart.intraday，
   * 免得每问一次都打一枪空请求再回退。 */
  const minuteIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) minuteIds.push(id);
  }
  /* m5 深度窗口仅 sh/sz（A 股指数 4 只）；恒指/美指无 → 4h unavailable。 */
  const deep4h = [];
  for (const id of capIds) {
    const ins = mktIsOwn(byId, id);
    if (ins && ins.providerSymbols.tencent && /^(sh|sz)/.test(ins.providerSymbols.tencent)) deep4h.push(id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.tencent ? ins.providerSymbols.tencent : null;
  }

  const manifest = {
    id: "tencent",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.tencent,
    attribution: "腾讯财经",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, volumeUnit: { "CN": "手" } },
    capabilities: [
      { capability: "quote.latest", instrumentIds: capIds, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: capIds, quality: "live", limits: { batchMax: 32, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.intraday", instrumentIds: minuteIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"], deep4hInstrumentIds: deep4h } },
      { capability: "chart.ohlc", instrumentIds: ohlcIds, quality: "live", limits: { maxBars: 320, maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function fetchQt(symbols, call) {
    let res;
    try {
      res = await call.transport.fetch("https://qt.gtimg.cn/q=" + symbols.map(encodeURIComponent).join(","), {
        method: "GET", limitBytes: 512 * 1024,
      }, call);
    } catch (e) { throw provWrapErr(e, "tencent", "quote"); }
    return provDecode(res.bytes, call);
  }

  function parseQtBlock(text) {
    const out = [];
    for (const line of text.split(";")) {
      const codeMatch = /v_(\w+)=/.exec(line);
      if (!codeMatch) continue;
      const raw = line.trim();
      if (raw.indexOf("none_match") >= 0) continue;   // 无匹配代码的占位行跳过
      out.push({ tencentCode: codeMatch[1], raw });
    }
    return out;
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const text = await fetchQt([sym], call);
    const rows = parseQtBlock(text);
    for (const r of rows) {
      if (r.tencentCode.toLowerCase() !== sym.toLowerCase()) continue;
      const q = mktTencentParseRow(r.raw, sym, id, call.now);
      if (!q) throw mktErr("parse", "tencent quote: unparsable row");
      return { quotes: [q], providerTimestamp: q.providerTimestamp };
    }
    throw mktErr("parse", "tencent quote: row missing");
  }

  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
    if (!ids.length || ids.length > 32) throw mktErr("invalid_data", "tencent: batch size out of range");
    const symbols = [];
    for (const id of ids) {
      const s = symbolFor(id);
      if (!s) throw mktErr("unsupported", "tencent: no symbol for instrument");
      symbols.push(s);
    }
    const text = await fetchQt(symbols, call);
    const rows = parseQtBlock(text);
    const byCode = Object.create(null);
    for (const r of rows) byCode[r.tencentCode.toLowerCase()] = r.raw;
    const quotes = [];
    let latest = null;
    for (let i = 0; i < ids.length; i++) {
      const s = symbols[i].toLowerCase();
      const raw = mktIsOwn(byCode, s);
      if (!raw) continue;                            // none_match 已跳过；缺失项不留伪造行
      const q = mktTencentParseRow(raw, symbols[i], ids[i], call.now);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "tencent batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  /* 分时 + （A 股 4h 深度）m5 close/volume 转点序列。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const range = request.params && request.params.range != null ? request.params.range : "1h";
    const want = request.params && request.params.points != null ? request.params.points : (range === "1h" ? 60 : range === "4h" ? 240 : 240);
    if (range === "4h" && deep4h.indexOf(id) < 0) {
      throw mktErr("unavailable", "tencent: 4h depth only for sh/sz", { detail: "range-unsupported" });
    }
    let body;
    try {
      const res = await call.transport.fetch("https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" + encodeURIComponent(sym), {
        method: "GET", limitBytes: 1024 * 1024,
      }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯分时 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.intraday"); }
    const node = body && body.data ? mktIsOwn(body.data, sym) : null;
    const rows = node && node.data && Array.isArray(node.data.data) ? node.data.data : [];
    if (!rows.length) throw mktErr("unavailable", "tencent intraday: empty series", { detail: "empty-series" });

    /* date 双形态：YYYYMMDD（A股）或空（盘中美股）；空时兜底 qt[30] 前 10 位。 */
    let day = (node.data && node.data.date != null ? String(node.data.date) : "").replace(/\//g, "-");
    if (/^\d{8}$/.test(day)) day = day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
    if (!day) {
      const qtArr = node.qt && mktIsOwn(node.qt, sym) ? node.qt[sym] : null;
      const t30 = qtArr && qtArr[30] ? String(qtArr[30]).replace(/\D/g, "").slice(0, 8) : "";
      day = t30.length === 8 ? t30.slice(0, 4) + "-" + t30.slice(4, 6) + "-" + t30.slice(6) : "";
    }
    const warnings = [];
    const points = [];
    for (const r of rows) {
      const p = mktTencentParseMinRow(r, day);
      if (p) points.push(p);
    }
    points.sort((a, b) => a.timestamp - b.timestamp);

    /* A 股 4h：用 5 分钟 K 线补深度（320 根 ≈ 11 个交易日）；close/volume 转 IntradayPoint。 */
    if (range === "4h" || range === "1d") {
      if (deep4h.indexOf(id) >= 0) {
        let m5 = null;
        try {
          const kres = await call.transport.fetch("https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=" + encodeURIComponent(sym) + ",m5,,320,1", {
            method: "GET", limitBytes: 1024 * 1024,
          }, call);
          m5 = provParseJson(provDecodeUtf8(kres.bytes), "腾讯五分钟线 JSON 解析失败");
        } catch (e) { m5 = null; }   // 分时已可用；m5 失败不致命
        if (m5) {
          const arr = m5 && m5.data && mktIsOwn(m5.data, sym) && Array.isArray(m5.data[sym].m5) ? m5.data[sym].m5 : [];
          for (const k of arr) {
            const iso = String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00");
            const ts = Date.parse(iso);
            if (!Number.isFinite(ts)) continue;
            points.push({ timestamp: ts, price: provNum(k[2]), volume: provNum(k[5]) });   // close→price；high=[3]/low=[4] 不冒充
          }
          points.sort((a, b) => a.timestamp - b.timestamp);
          /* m5 与当日分时重叠时段去重（保留先到的分时精度） */
          const seen = Object.create(null);
          const deduped = [];
          for (const p of points) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          points.length = 0;
          for (const p of deduped) points.push(p);
          warnings.push("mixed-interval");
        }
      }
    }
    if (!points.length) throw mktErr("unavailable", "tencent intraday: no usable rows", { detail: "empty-series" });
    /* 时间守卫（provCheckIntradaySeries）：全量查升序与未来；过期只针对最终返回的窗口（先截窗口再守卫）。
     * 深度窗（4h/1d）会把 320 根 m5（≈ 5–7 个 A 股交易日，跨 7–9 个自然日）并进来，逐点卡年龄会把整次
     * 查询判成 invalid_data。窗口内：最新一根距今 ≤16 个自然日（序列没死；周末与长假休市照常返回，
     * 实时性由服务层 freshness 标）；最老一根不早于「最新 − 跨度上限」（1h 窗 48h；深度窗 16 个自然日）。 */
    const out = points.slice(-want);
    const bad = provCheckIntradaySeries(points, call.now, range === "1h" ? MKT_LIMITS.intradayMaxAgeMs : MKT_LIMITS.intradayDepthSpanMs, want);
    if (bad) throw bad;
    return { points: out, providerTimestamp: points[points.length - 1].timestamp, warnings };
  }

  /* 日K（指数无复权：param 末段留空，不带 qfq）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym || !/^(sh|sz|hk|us)/.test(sym)) throw mktErr("unsupported", "tencent: no daily kline for instrument");
    const code = /^us/.test(sym) ? "us." + sym.slice(2) : sym;
    const limit = request.params && request.params.limit != null ? request.params.limit : 120;
    const url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" + encodeURIComponent(code + ",day,,," + limit + ",");
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 1024 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯日K JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.ohlc"); }
    const node = body && body.data ? mktIsOwn(body.data, code) : null;
    const key = node && Array.isArray(mktIsOwn(node, "day")) ? "day" : null;   // 只认实测过的 day（指数无复权）
    if (!key) throw mktErr("unavailable", "tencent kline: empty series", { detail: "empty-series" });
    const scale = /^(sh|sz)/.test(sym) ? 100 : 1;   // A 股手 → 股
    const bars = provBars(node[key], (r) => (Array.isArray(r) ? [r[0], r[1], r[3], r[4], r[2], r[5]] : null), scale);
    if (!bars.length) throw mktErr("unavailable", "tencent kline: no usable rows", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "tencent: capability not declared");
  }

  return {
    id: "tencent",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/04-eastmoney.cjs —— 东方财富快讯源适配器（契约分册 §4.3）。
 * code !== "1" 即业务错误（带 message）；data.fastNewsList[]：summary/title、showTime
 * （北京时间串）；data.sortEnd 是下一页游标（实测 16 位纯数字），拼 URL 前先限字符集
 * （fail-closed，非法游标零请求）。无关键词搜索接口，不声明 news.search。
 * 「【」开头的重要性是启发式，importance 一律 null（不猜方向）。
 * 单页条数 = 请求的 limit（1..50，缺省 20）：上游按 pageSize 返回（2026-12-05 实测 5 / 20 / 50 条各如数），
 * 游标 sortEnd 即本页末条的 code，所以按 limit 取页后游标天然对齐，服务层不必裁。 */
"use strict";

const PROV_EM_CURSOR_RE = /^[0-9A-Za-z ._,:+-]{1,64}$/;

function mktEastmoneyCreate(instruments) {
  const manifest = {
    id: "eastmoney",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.eastmoney,
    attribution: "东方财富",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { pageSize: 20, pageSizeMax: 50, maxBodyBytes: 512 * 1024 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "news.feed") throw mktErr("unsupported", "eastmoney: capability not declared");
    /* 游标字符集白名单 fail-closed：真实 sortEnd 是纯数字串，其它字符或超长一律拒绝零请求。 */
    const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : "";
    if (cur !== "" && !PROV_EM_CURSOR_RE.test(cur)) {
      throw mktErr("invalid_data", "eastmoney: bad cursor", { detail: "bad-cursor" });
    }
    const nowMs = call.now != null ? call.now : Date.now();
    const pageSize = request.params && request.params.limit != null ? request.params.limit : 20;   // 参数已由 core 校验为 1..50
    const url = "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=" +
      encodeURIComponent(cur) + "&pageSize=" + String(pageSize) + "&req_trace=" + String(Math.floor(nowMs));
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 512 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "东财快讯 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "eastmoney", "news.feed"); }
    if (!body || body.code !== "1" || !body.data || !Array.isArray(body.data.fastNewsList)) {
      const biz = body && body.message != null ? "：" + mktScrubText(body.message) : "";
      throw mktErr("invalid_data", "eastmoney: business error" + biz);
    }
    const items = [];
    let latest = null;
    for (const x of body.data.fastNewsList) {
      const o = x == null ? {} : x;
      const showTime = String(o.showTime == null ? "" : o.showTime);
      const ts = showTime ? provParseBj(showTime.slice(0, 10), showTime.slice(11, 16)) : null;
      const title = o.title != null ? String(o.title) : (o.summary != null ? String(o.summary) : null);
      const summary = o.summary != null ? String(o.summary) : null;
      const upstreamCode = o.code != null ? String(o.code) : null;
      const id = "eastmoney:" + (upstreamCode != null && upstreamCode !== "" ? upstreamCode : provStableHash(showTime + "|" + title));
      items.push({
        id,
        providerId: "eastmoney",
        publishedAt: ts,
        title,
        summary,
        url: null,                       // 东财接口未给外链；渲染层禁用跳转
        importance: null,                // 「【」启发式不进 importance
        tags: [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    const nextCursor = body.data.sortEnd != null ? String(body.data.sortEnd) : null;
    return {
      items,
      cursor: nextCursor,
      hasMore: items.length >= pageSize && nextCursor != null && nextCursor !== "",   // 没取满一页 = 已经到头
      providerTimestamp: latest,
    };
  }

  return {
    id: "eastmoney",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
/* providers/05-jin10.cjs —— 金十源：Streamable HTTP MCP 客户端（两层 Token 清洗保留）+
 * 数据整理 + 适配器。协议：POST initialize → 取 Mcp-Session-Id → POST
 * notifications/initialized（失败不阻塞）→ POST tools/call（回带 Session-Id）；
 * JSON-RPC 2.0；响应可能是 JSON 或 SSE（逐行 data: 前缀抽 JSON-RPC）。
 * 2026-12-12 已用真实 Token 校准（样本见登记表 evidence）：响应为 SSE（data: 行内 JSON-RPC），工具入参
 * get_quote/get_kline 用 code、search_flash 用 keyword、list_flash 用 cursor；get_kline 的 time 是截止时点、
 * 最新在前、count ≤100、只回溯 24 小时。测试用注入传输的合成响应覆盖 JSON/SSE 双形态。
 * 首次 tools/call 前做一次 tools/list 比对：缺工具 → unsupported + detail="tool-missing"。
 * 错误特征：额度文案 /上限|额度|调用次数/ → quota；HTTP 401/403 → auth。
 * Token 只作为 Authorization 头存在于内存；错误/日志/导出一律不含 Token。 */
"use strict";

const PROV_JIN10_REQUIRED_TOOLS = ["get_quote", "get_kline", "list_calendar", "list_flash", "search_flash"];

/* 金十每日额度用尽的报错特征（照金十参考 isQuotaError）。 */
function provIsQuotaText(msg) {
  return /上限|额度|调用次数/.test(String(msg == null ? "" : msg));
}

/* SSE 响应里抽 JSON-RPC 消息：逐行取 data: 前缀，JSON.parse 直到拿到带 result/error 的消息。 */
function provSseExtract(text) {
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^data:/.test(line)) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      const msg = JSON.parse(payload);
      if (msg && (msg.result !== undefined || msg.error !== undefined || msg.method !== undefined)) return msg;
    } catch (e) { /* 非 JSON data 行跳过 */ }
  }
  throw mktErr("parse", "jin10 SSE 响应中没有可解析的 JSON-RPC 消息");
}

/* 从响应字节抽 JSON-RPC 消息：整体是 JSON 或 SSE 两种形态。 */
function provRpcFromBytes(bytes) {
  const text = bytes == null ? "" : Buffer.from(bytes).toString("utf8");
  if (text.trimStart().slice(0, 1) === "{") return provParseJson(text, "jin10 响应 JSON 解析失败");
  return provSseExtract(text);
}

/* ---------- 金十 MCP 客户端（懒连接，失败后 reset 以便下次重试） ----------
 * 第一层 Token 清洗在客户端出口：所有对外错误消息里 apiKey 原文一律替换为 "sk-…"；
 * 第二层在源适配器（两层独立，MC-PROV-14）。 */
function provJin10ClientCreate(opts) {
  const apiKey = String((opts && opts.apiKey) || "");
  const transport = opts && opts.transport;
  let sid = null;
  let ready = false;
  let toolsChecked = false;
  let connecting = null;
  let nextId = 1;

  function scrubText(text) {
    const s = String(text == null ? "" : text);
    if (!apiKey || s.indexOf(apiKey) < 0) return s;
    return s.split(apiKey).join("sk-\u2026");
  }
  function scrubErr(e) {
    if (e && typeof e.message === "string") {
      const s = scrubText(e.message);
      if (s !== e.message) { try { e.message = s; } catch (err) { /* message 只读时放弃 */ } }
    }
    return e;
  }

  function reset() { sid = null; ready = false; toolsChecked = false; connecting = null; }

  function post(body, call) {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "Authorization": "Bearer " + apiKey,
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    return transport.fetch(MARKET_JIN10_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      limitBytes: 1024 * 1024,
    }, call);
  }

  function rpcErrMessage(err) {
    const m = scrubText(err && err.message ? String(err.message) : String(err));
    return m.length > 120 ? m.slice(0, 120) + "\u2026" : m;
  }

  async function ensureSession(call) {
    if (ready) return;
    if (!apiKey) throw mktErr("unconfigured", "未配置 jin10 Token");
    if (!connecting) {
      connecting = (async () => {
        const res = await post({
          jsonrpc: "2.0", id: nextId++, method: "initialize",
          params: {
            protocolVersion: "2025-03-26", capabilities: {},
            clientInfo: { name: "zcode-market-engine", version: "1.0.0" },
          },
        }, call).catch((e) => { throw scrubErr(e); });
        let msg;
        try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
        if (msg.error) throw mktErr("invalid_data", "jin10 initialize 失败: " + rpcErrMessage(msg.error));
        const sidHeader = res.headers && (res.headers["mcp-session-id"] != null ? res.headers["mcp-session-id"] : res.headers["Mcp-Session-Id"]);
        sid = sidHeader != null ? String(sidHeader) : null;
        /* notifications/initialized：无 id 通知；202/200 即可，失败不阻塞 */
        try { await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, call); } catch (e) { /* 忽略 */ }
        ready = true;
      })().catch((e) => { reset(); throw e; });
    }
    try { await connecting; connecting = null; } catch (e) { connecting = null; throw e; }
  }

  /* 首次 tools/call 前做一次 tools/list 比对：README/参考实现的工具名不作权威。 */
  async function ensureTools(call) {
    if (toolsChecked) return;
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} }, call).catch((e) => { throw scrubErr(e); });
    let msg;
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
    if (msg.error) throw mktErr("invalid_data", "jin10 tools/list 失败: " + rpcErrMessage(msg.error));
    const tools = msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : [];
    const names = [];
    for (const t of tools) if (t && typeof t.name === "string") names.push(t.name);
    for (const required of PROV_JIN10_REQUIRED_TOOLS) {
      if (names.indexOf(required) < 0) {
        throw mktErr("unsupported", "jin10 tool missing: " + required, { detail: "tool-missing" });
      }
    }
    toolsChecked = true;
  }

  async function call(tool, args, call) {
    await ensureSession(call);
    await ensureTools(call);
    
    let res;
    try {
      res = await post({
        jsonrpc: "2.0", id: nextId++, method: "tools/call",
        params: { name: tool, arguments: args || {} },
      }, call);
    } catch (e) {
      reset();   // 连接可能已失效，下次重连
      throw scrubErr(e);
    }
    let msg;
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { reset(); throw scrubErr(e); }
    if (msg.error) { reset(); throw mktErr("invalid_data", "jin10 " + tool + " 调用失败: " + rpcErrMessage(msg.error)); }
    const result = msg.result || {};
    const content = Array.isArray(result.content) ? result.content : [];
    let text = "";
    for (const c of content) {
      if (c && c.type === "text" && typeof c.text === "string") { text = c.text; break; }
    }
    if (result.isError) throw mktErr("invalid_data", "jin10 " + tool + " 返回错误: " + scrubText(text.slice(0, 120) || "unknown"));
    let payload;
    try { payload = provParseJson(text, "jin10 " + tool + " 返回异常"); } catch (e) { throw scrubErr(e); }
    if (payload.status !== 200) throw mktErr("invalid_data", "jin10 " + tool + " 上游错误: " + scrubText(payload.message != null ? payload.message : payload.status));
    return payload.data;
  }

  return {
    call,
    reset,
    close: async () => { reset(); },
    /* 测试钩子：探测 tools/list 是否已通过（不外发任何数据） */
    isReady() { return ready && toolsChecked; },
  };
}

/* ---------- 金十源适配器（manifest 声明 + execute 统一签名） ---------- */

function mktJin10SourceCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) byId[ins.id] = ins;
  }
  const allIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) allIds.push(ins.id);
  }
  /* 每实例唯一用户档 Token（setCredential 注入；替换即整体重建客户端） */
  let client = null;
  let clientKey = "";

  function clientFor(call) {
    const key = String((call && call.credential) || "");
    if (!client || clientKey !== key) {
      client = provJin10ClientCreate({ apiKey: key, transport: call.transport });
      clientKey = key;
    }
    return client;
  }

  const manifest = {
    id: "jin10",
    version: "2026.12",
    authType: "bearer",
    priority: PROV_DEFAULT_PRIORITY.jin10,
    attribution: "金十数据",
    admission: "APPROVED",   /* 2026-12-12 解禁：登记表 APPROVED、需凭据、默认关闭；自述与登记表保持一致。 */
    rateLimit: { kind: "daily-tool-quota", verified: false },
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "chart.intraday", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
    ],
  };

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.jin10 ? ins.providerSymbols.jin10 : null;
  }

  function toQuote(id, d, nowMs) {
    const o = d == null ? {} : d;
    const price = provNum(o.close);
    if (price == null) throw mktErr("invalid_data", "jin10 quote: no close");
    /* 线上 time 是带秒与 +08:00 的 ISO（2026-12-12 实测）：能整体解析就整体解析，保住秒；
     * 旧形态「2026-12-04 15:30」仍走日期＋时分（不交给 Date.parse：它按本地时区解析，非东八区会偏移）。 */
    const timeText = String(o.time == null ? "" : o.time);
    const isoTs = /^\d{4}-\d\d-\d\dT/.test(timeText) ? Date.parse(timeText) : NaN;
    const ts = Number.isFinite(isoTs) ? isoTs : provParseBj(timeText.slice(0, 10), timeText.slice(11, 16));
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    return provQuote({
      instrumentId: id,
      name: o.name == null ? null : String(o.name),
      price,
      change: provNum(o.ups_price),
      changePercent: provNum(o.ups_percent),
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: null,            // 上游无昨收字段：null，不由 change 反推
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  /* get_kline：time 是终点、往前取、降序返回；引擎归一为升序。count 合法域 1–100，
   * 自源内钳位；翻页按 100 根/页由服务层调度。 */
  function toPoints(d) {
    const rows = d && Array.isArray(d.klines) ? d.klines : [];
    if (!rows.length) throw mktErr("unavailable", "jin10 kline: empty", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      const o = r == null ? {} : r;
      let ts = provNum(o.time);
      if (ts != null && ts < 1e12) ts = ts * 1000;   // 金十 time 秒级 → 引擎内部 ms
      ts = ts == null ? null : Math.floor(ts);
      const price = provNum(o.close);
      if (ts == null || price == null) continue;
      points.push({ timestamp: ts, price, volume: provNum(o.volume) });
    }
    points.sort((a, b) => a.timestamp - b.timestamp);
    return points;
  }

  function toEvents(rows) {
    const events = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const pubTime = String(o.pub_time == null ? "" : o.pub_time);
      const ts = pubTime ? provParseBj(pubTime.slice(0, 10), pubTime.slice(11, 16)) : null;
      const title = o.title == null ? null : String(o.title);
      const star = provNum(o.star);
      const affectTxt = o.affect_txt == null ? null : String(o.affect_txt);   // 上游方向文案：利多/利好 → bullish，利空 → bearish，其余不猜
      const affect = affectTxt === "利多" || affectTxt === "利好" ? "bullish"
        : (affectTxt === "利空" ? "bearish" : null);
      events.push({
        id: "jin10:" + provStableHash(pubTime + "|" + title),   // 上游无 id：稳定哈希
        sourceId: "jin10",
        scheduledAt: ts,
        timezone: "Asia/Shanghai",
        title,
        importance: star != null && star >= 1 && star <= 5 ? star : null,   // 金十 star 1–5 直通
        actual: o.actual == null ? null : String(o.actual),
        forecast: o.consensus == null ? null : String(o.consensus),
        previous: o.previous == null ? null : String(o.previous),
        unit: null,
        status: o.actual != null ? "released" : "scheduled",
        affect,
        updatedAt: null,
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { events, providerTimestamp: latest };
  }

  function toFlashItems(rows, keyword) {
    const items = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const time = String(o.time == null ? "" : o.time);
      let ts = Date.parse(time);
      if (!Number.isFinite(ts)) ts = provParseBj(time.slice(0, 10), time.slice(11, 16));
      if (!Number.isFinite(ts)) ts = null;
      const content = o.content == null ? "" : String(o.content);
      const title = o.title != null ? String(o.title) : (content.length > 60 ? content.slice(0, 60) : content);
      items.push({
        id: "jin10:" + provStableHash(time + "|" + content),
        providerId: "jin10",
        publishedAt: ts,               // 真实时间未知不伪造（null）
        title,
        summary: content,
        url: o.url != null && o.url !== "" ? String(o.url) : null,
        importance: provNum(o.star),
        tags: keyword != null ? ["search"] : [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { items, providerTimestamp: latest };
  }

  async function execute(request, call) {
    const cap = request.capability;
    const c = clientFor(call);
    const mapErr = (e) => {
      /* 第二层 Token 清洗（源适配器出口；与客户端出口相互独立） */
      if (e && typeof e.message === "string") {
        const key = String(call.credential || "");
        if (key && e.message.indexOf(key) >= 0) {
          try { e.message = e.message.split(key).join("sk-\u2026"); } catch (err) { /* 只读放弃 */ }
        }
      }
      if (e instanceof MarketError) {
        if (e.httpStatus === 401 || e.httpStatus === 403) return mktErr("auth", "jin10 认证失败：Token 无效或无权限", { httpStatus: e.httpStatus });
        if (provIsQuotaText(e.message)) return mktErr("quota", "jin10 额度用尽");
        return e;
      }
      if (e && e.code === "cancelled") return mktErr("cancelled");
      return mktErr("network", "jin10 " + cap + " request failed");
    };
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        const d = await c.call("get_quote", { code }, call);
        const q = toQuote(id, d, call.now);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.intraday") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        /* get_kline 的 count 合法域是 1–100（超出自源内钳位）；time 是终点、往前取、降序
         * 返回——引擎归一为升序并按 100 根/页翻页补齐（MC-PROV-13）。 */
        const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
        let collected = [];
        let timeCursor;
        const maxPages = Math.min(5, Math.ceil(want / 100));
        for (let page = 0; page < maxPages; page++) {
          const args = page === 0 ? { code, count: Math.min(100, want) } : { code, count: 100, time: timeCursor };
          const d = await c.call("get_kline", args, call);
          const pagePoints = toPoints(d);
          for (const p of pagePoints) collected.push(p);
          collected.sort((a, b) => a.timestamp - b.timestamp);
          const deduped = [];
          const seen = Object.create(null);
          for (const p of collected) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          collected = deduped;
          if (collected.length >= want) break;
          /* get_kline 的 time 参数是秒级终点：翻页游标 = 上一页最旧点（ms）换算秒 − 1 */
          timeCursor = Math.floor(collected[0].timestamp / 1000) - 1;
        }
        const points = collected.slice(-want);
        /* 时间守卫（provCheckIntradaySeries）：升序、不在未来；最新一点距今 ≤16 个自然日（序列没死）；
         * 返回窗口内最老一点不早于「最新 − 16 个自然日」。翻页并入的历史点不逐点卡年龄。 */
        const bad = provCheckIntradaySeries(collected, call.now, MKT_LIMITS.intradayDepthSpanMs, want);
        if (bad) throw bad;
        return { points, providerTimestamp: points.length ? points[points.length - 1].timestamp : null, warnings: [] };
      }
      if (cap === "calendar.economic") {
        const d = await c.call("list_calendar", {}, call);
        const out = toEvents(d);
        return { events: out.events, providerTimestamp: out.providerTimestamp };
      }
      if (cap === "news.feed") {
        const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : null;
        const d = await c.call("list_flash", cur ? { cursor: cur } : {}, call);
        const o = d == null ? {} : d;
        const out = toFlashItems(Array.isArray(o.items) ? o.items : [], null);
        return {
          items: out.items,
          cursor: o.next_cursor != null && o.next_cursor !== "" ? String(o.next_cursor) : null,
          hasMore: !!(o.has_more),
          providerTimestamp: out.providerTimestamp,
        };
      }
      if (cap === "news.search") {
        const kw = request.params && request.params.keyword != null ? String(request.params.keyword) : "";
        if (!kw) throw mktErr("invalid_data", "jin10 search: empty keyword");
        const d = await c.call("search_flash", { keyword: kw }, call);
        const rows = Array.isArray(d) ? d : (d && Array.isArray(d.items) ? d.items : []);
        const out = toFlashItems(rows, kw);
        return { items: out.items, cursor: null, hasMore: false, providerTimestamp: out.providerTimestamp };
      }
      throw mktErr("unsupported", "jin10: capability not declared");
    } catch (e) {
      throw mapErr(e);
    }
  }

  return {
    id: "jin10",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/06-coingecko.cjs —— CoinGecko 公开行情适配器（加密货币，免 Key 公开官方源批次 A3）。
 * 免 Key 公开请求即可用；用户可选配 Demo Key：只作为 x-cg-demo-api-key 请求头存在，绝不拼进
 * URL（与金十 Token 同纪律，错误/日志一律不回显）。带凭据被拒（上游 401/403 或错误体
 * status.error_code=10002）→ auth 不降级（可修复，非瞬败）；无凭据时的 401/403 是反爬 →
 * provWrapErr 按 http 瞬败（引擎分册 MC-PROV-05）。429 → rate_limit：HTTP 429 由 transport
 * 归一并带 Retry-After 的 retryAt，原样透传；错误体 429 无 Retry-After，按缺省冻结补 retryAt。
 * /coins/markets 单次 ids 上限 32（与 MKT_LIMITS.batchMax 同值）；last_updated 是 ISO 串 →
 * UTC epoch ms。/coins/markets 无今开 → null（不拿 24h 高低冒充）；previousClose =
 * price − price_change_24h（上游 24h 口径），change/changePercent 由上游直给。
 * market_chart 是「点序列」不是 OHLC：只产 IntradayPoint（volume 恒 null，明确不是 OHLC），
 * 附 warnings: ["market-chart-points"]；先按 range 截尾（最新点 − 窗长），再按 points 裁。
 * /coins/ohlc 的 K 线粒度随 days 变（2026-12-09 实测：days=30 → 180 根 4 小时 K；days=90 → 4 天一根）：
 * 公开档没有日粒度，所以固定取 days=30（4 小时 K）再按 UTC 日聚合成规范 OHLCBar（volume 恒 null，
 * 约 30 根日线），附 warnings: ["ohlc-aggregated-from-4h"]；limit 超出可得根数时按实际返回。
 * instrument.search 走 /search，命中项不是目录品种：providerSymbol/sourceProvider 供服务层
 * 组 instrumentId。本批（A3）单资产报价按新契约返回 { quote }（旧批次 sina 是 { quotes:[q] }），
 * 由主控集成的引擎按此消费。 */
"use strict";

const PROV_CG_API = "https://api.coingecko.com/api/v3";
const PROV_CG_BATCH_MAX = 32;            // /coins/markets ids 上限（与 MKT_LIMITS.batchMax 同值）
const PROV_CG_BODY_BYTES = 1024 * 1024;

/* 上游错误体归一：{status:{error_code,error_message}}。10002（Demo Key 无效/缺失鉴权）→ auth；
 * 429 → rate_limit（无 Retry-After，按缺省冻结补 retryAt）；其余 → invalid_data。消息过
 * mktScrubText，不带原文。 */
function provCgBodyErr(body, call) {
  const st = body != null && typeof body === "object" && body.status != null && typeof body.status === "object" ? body.status : null;
  const code = provNum(st && st.error_code);
  if (code == null) throw mktErr("parse", "coingecko: unexpected payload");
  const msg = mktScrubText(st && st.error_message != null ? String(st.error_message) : "error_code " + code);
  if (code === 10002) throw mktErr("auth", "coingecko: " + msg);
  if (code === 429) {
    const e = mktErr("rate_limit", "coingecko: " + msg);
    e.retryAt = (call && call.now != null ? call.now : Date.now()) + MKT_LIMITS.rateLimitDefaultMs;
    throw e;
  }
  throw mktErr("invalid_data", "coingecko: " + msg);
}

function mktCoingeckoCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const idByCoin = Object.create(null);   // coinId → instrumentId
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.coingecko) continue;
    const cid = String(ins.providerSymbols.coingecko);
    byId[ins.id] = ins;
    idByCoin[cid] = ins.id;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.coingecko ? ins.providerSymbols.coingecko : null;
  }

  /* 免 Key 公开请求；有凭据只带头不进 URL。带凭据被 auth 拒不降级（可修复）；无凭据的
   * 401/403 按 provWrapErr 降 http 瞬败。429 原样透传（transport 已附 retryAt）。 */
  async function cgGet(pathAndQuery, capability, call) {
    const cred = call && call.credential != null && call.credential !== "" ? String(call.credential) : null;
    let res;
    try {
      res = await call.transport.fetch(PROV_CG_API + pathAndQuery, {
        method: "GET",
        headers: cred ? { "x-cg-demo-api-key": cred } : {},
        limitBytes: PROV_CG_BODY_BYTES,
      }, call);
    } catch (e) {
      if (cred && e instanceof MarketError && e.code === "auth") {
        throw mktErr("auth", "coingecko: demo key rejected", { httpStatus: e.httpStatus });
      }
      throw provWrapErr(e, "coingecko", capability);
    }
    return res;
  }

  async function cgGetJson(pathAndQuery, capability, call) {
    const res = await cgGet(pathAndQuery, capability, call);
    return provParseJson(provDecodeUtf8(res.bytes), "coingecko JSON 解析失败");
  }

  /* /coins/markets 行 → Quote。previousClose = price − change（上游 24h 口径）。 */
  function cgQuoteFromRow(row, instrumentId, nowMs) {
    const c = row == null ? {} : row;
    if (typeof c.id !== "string" || c.id === "") throw mktErr("parse", "coingecko quote: no coin id");
    const price = provNum(c.current_price);
    if (price == null) throw mktErr("parse", "coingecko quote: no current_price");
    let ts = typeof c.last_updated === "string" && c.last_updated !== "" ? Date.parse(c.last_updated) : NaN;
    ts = Number.isFinite(ts) ? ts : null;
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const change = provNum(c.price_change_24h);
    return provQuote({
      instrumentId,
      name: c.name == null ? null : String(c.name),
      price,
      change,
      changePercent: provNum(c.price_change_percentage_24h),
      open: null,                       // /coins/markets 无今开：null，不拿 24h 高低冒充
      high: provNum(c.high_24h),
      low: provNum(c.low_24h),
      previousClose: change != null ? provRound(price - change, 8) : null,
      volume: provNum(c.total_volume),
      providerTimestamp: ts,
    });
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const rows = await cgGetJson("/coins/markets?vs_currency=usd&ids=" + encodeURIComponent(cid) + "&price_change_percentage=24h", "quote.latest", call);
    if (!Array.isArray(rows)) provCgBodyErr(rows, call);
    const row = rows.find((r) => r != null && r.id === cid);
    if (!row) throw mktErr("unavailable", "coingecko: coin missing in response", { detail: "empty-series" });
    const q = cgQuoteFromRow(row, id, call.now);
    return { quote: q, providerTimestamp: q.providerTimestamp };
  }

  /* 批量：单请求 ≤32 个 id；上游缺行/单行解析失败只丢该项，缺失由服务层标 missing。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "coingecko: batch size out of range");
    const coinIds = [];
    for (const id of ids) {
      const cid = symbolFor(id);
      if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
      coinIds.push(cid);
    }
    const rows = await cgGetJson("/coins/markets?vs_currency=usd&ids=" + coinIds.map(encodeURIComponent).join(",") + "&price_change_percentage=24h", "quote.batch", call);
    if (!Array.isArray(rows)) provCgBodyErr(rows, call);
    const byCid = Object.create(null);
    for (const r of rows) {
      if (r != null && typeof r.id === "string") byCid[r.id] = r;
    }
    const quotes = [];
    let latest = null;
    for (const cid of coinIds) {
      const row = mktIsOwn(byCid, cid);
      if (!row) continue;
      let q;
      try { q = cgQuoteFromRow(row, mktIsOwn(idByCoin, cid), call.now); }
      catch (e) {
        if (e instanceof MarketError && (e.code === "parse" || e.code === "invalid_data")) continue;
        throw e;
      }
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "coingecko batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  /* 分时：market_chart（days=1，≈5 分钟点距）只产 IntradayPoint，明确不是 OHLC。
   * 先按 range 截尾（最新点 − 窗长），再按 points 裁；守卫查返回窗。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const body = await cgGetJson("/coins/" + encodeURIComponent(cid) + "/market_chart?vs_currency=usd&days=1", "chart.intraday", call);
    if (body == null || typeof body !== "object" || !Array.isArray(body.prices)) provCgBodyErr(body, call);
    const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
    const spanMs = range === "1h" ? 3600 * 1000 : range === "4h" ? 4 * 3600 * 1000 : 24 * 3600 * 1000;
    const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
    const points = [];
    const seen = Object.create(null);
    for (const r of body.prices) {
      if (!Array.isArray(r) || r.length < 2) continue;
      const ts = provNum(r[0]);
      const price = provNum(r[1]);
      if (ts == null || price == null || seen[ts]) continue;
      seen[ts] = true;
      points.push(provPoint({ timestamp: ts, price, volume: null }));
    }
    if (!points.length) throw mktErr("unavailable", "coingecko market_chart: empty series", { detail: "empty-series" });
    points.sort((a, b) => a.timestamp - b.timestamp);
    const cutoff = points[points.length - 1].timestamp - spanMs;
    const windowed = points.filter((p) => p.timestamp >= cutoff).slice(-want);
    /* 时间守卫：升序、不在未来；窗内最老一点不早于「最新 − 窗长」（按构造成立，防御上游乱序）。 */
    const bad = provCheckIntradaySeries(windowed, call.now, spanMs, null);
    if (bad) throw bad;
    return { points: windowed, providerTimestamp: windowed[windowed.length - 1].timestamp, warnings: ["market-chart-points"] };
  }

  /* 日K：/coins/ohlc days=30（4 小时 K，公开档无日粒度）。行 [tsMs, o, h, l, c] → 按 UTC 日聚合：
   * open 取首值、close 取末值、high/low 取极值；日期取 UTC 零点。volume 恒 null。
   * 上游若改变粒度（步长 ≥ 24h 的根不得再聚合冒充日线）→ invalid_data，不交付假日线。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const body = await cgGetJson("/coins/" + encodeURIComponent(cid) + "/ohlc?vs_currency=usd&days=30", "chart.ohlc", call);
    if (!Array.isArray(body)) provCgBodyErr(body, call);
    /* 粒度守卫：相邻根步长 ≥ 24h 说明上游给的已不是日内 K（如 4 天一根），聚合出来会是一根根假日线。 */
    let prevTs = null;
    for (const r of body) {
      const t0 = Array.isArray(r) ? provNum(r[0]) : null;
      if (t0 != null && prevTs != null && t0 - prevTs >= 24 * 3600e3) {
        throw mktErr("invalid_data", "coingecko ohlc: candle granularity is not sub-day", { detail: "granularity" });
      }
      if (t0 != null) prevTs = t0;
    }
    const rows = [];
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 5) continue;
      const ts = provNum(r[0]);
      const o = provNum(r[1]), h = provNum(r[2]), l = provNum(r[3]), c = provNum(r[4]);
      if (ts == null || o == null || h == null || l == null || c == null) continue;
      rows.push({ ts, o, h, l, c });
    }
    rows.sort((a, b) => a.ts - b.ts);
    const byDay = Object.create(null);
    const days = [];
    for (const r of rows) {
      const key = new Date(r.ts).toISOString().slice(0, 10);
      const b = mktIsOwn(byDay, key);
      if (!b) {
        byDay[key] = { key, open: r.o, high: r.h, low: r.l, close: r.c };
        days.push(byDay[key]);
        continue;
      }
      if (r.h > b.high) b.high = r.h;
      if (r.l < b.low) b.low = r.l;
      b.close = r.c;
    }
    const bars = provBars(days, (d) => [d.key, d.open, d.high, d.low, d.close, null], 1);
    if (!bars.length) throw mktErr("unavailable", "coingecko ohlc: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["ohlc-aggregated-from-4h"] };
  }

  /* 搜索：/search?query=<kw>，有界返回 ≤limit 条。空关键词零请求返回空（无「列目录」语义）。 */
  async function executeSearch(request, call) {
    const kw = request.params && request.params.keyword != null ? String(request.params.keyword).trim() : "";
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(50, Math.floor(request.params.limit))) : 20;
    if (kw === "") return { results: [], providerTimestamp: null };
    const body = await cgGetJson("/search?query=" + encodeURIComponent(kw), "instrument.search", call);
    if (body == null || typeof body !== "object" || !Array.isArray(body.coins)) provCgBodyErr(body, call);
    const results = [];
    for (const c of body.coins) {
      const o = c == null ? {} : c;
      if (typeof o.id !== "string" || o.id === "") continue;
      const nm = o.name == null ? "" : String(o.name);
      results.push({
        symbol: o.symbol != null ? String(o.symbol) : null,
        name: { zh: nm, en: nm },
        exchange: "CRYPTO",
        currency: "USD",
        kind: "crypto",
        providerSymbol: o.id,
        sourceProvider: "coingecko",
        marketCapRank: provNum(o.market_cap_rank),
      });
      if (results.length >= limit) break;
    }
    return { results, providerTimestamp: null };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    if (request.capability === "instrument.search") return executeSearch(request, call);
    throw mktErr("unsupported", "coingecko: capability not declared");
  }

  const manifest = {
    id: "coingecko",
    version: "2026.12",
    authType: "optional_header",
    priority: PROV_DEFAULT_PRIORITY.coingecko,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "Data provided by CoinGecko",
    admission: "APPROVED",                        // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "live", limits: { batchMax: PROV_CG_BATCH_MAX, maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "chart.intraday", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: 31, maxBodyBytes: PROV_CG_BODY_BYTES } },   // 公开档约 30 根日线
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  return {
    id: "coingecko",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/07-coinbase.cjs —— Coinbase Exchange 公开行情适配器（USD 现货，免 Key 批次 A3）。
 * 符号形如 BTC-USD：登记时严守 USD 计价（非 -USD 后缀一律不登记，绝不混用 USDT）。
 * /products/<pid>/stats 是 24h 滚动统计：无昨收、无独立时间戳——providerTimestamp 只认响应头
 * date（服务器观测时刻，transport 透传小写键 headers.date），解析不了就 null，绝不用本地
 * fetchedAt 冒充；附 warnings: ["24h-rolling-stats"]。previousClose 恒 null（不拿 open 顶替）。
 * /products/<pid>/candles 行序 [timeSec, low, high, open, close, volume]——[1] 低 [2] 高 [3] 开
 * [4] 收，与直觉不同，摆错会把低当开（字段序实测核对）。返回降序，取回后升序化。
 * granularity 按 range：1h→60 / 4h→300 / 1d→900（缺省 1d）；日线固定 86400，单次至多 300 根
 * （上游上限，limit 超出时按 300 根返回）。分时只产 IntradayPoint（收盘价序列）。
 * 本批（A3）单资产报价按新契约返回 { quote }（旧批次 sina 是 { quotes:[q] }），由主控集成的
 * 引擎按此消费。 */
"use strict";

const PROV_CB_API = "https://api.exchange.coinbase.com";
const PROV_CB_CANDLE_MAX = 300;          // /candles 单次至多 300 根（上游上限）
const PROV_CB_BODY_BYTES = 1024 * 1024;

function mktCoinbaseCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.coinbase) continue;
    const pid = String(ins.providerSymbols.coinbase);
    if (!/^[A-Za-z0-9.\-]+-USD$/.test(pid)) continue;   // 严守 USD 现货；USDT 等其它计价一律不登记（fail-closed）
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.coinbase ? ins.providerSymbols.coinbase : null;
  }

  async function cbGetJson(pathAndQuery, capability, call) {
    let res;
    try {
      res = await call.transport.fetch(PROV_CB_API + pathAndQuery, { method: "GET", limitBytes: PROV_CB_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "coinbase", capability); }
    return provParseJson(provDecodeUtf8(res.bytes), "coinbase JSON 解析失败");
  }

  /* 报价：24h 滚动统计。change = last − open、changePercent 按 open>0 才算。 */
  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    let res;
    try {
      res = await call.transport.fetch(PROV_CB_API + "/products/" + encodeURIComponent(pid) + "/stats", { method: "GET", limitBytes: 64 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "coinbase", "quote.latest"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "coinbase stats JSON 解析失败");
    if (body == null || typeof body !== "object") throw mktErr("parse", "coinbase stats: unexpected shape");
    const price = provNum(body.last);
    if (price == null) throw mktErr("parse", "coinbase stats: no last");
    const open = provNum(body.open);
    /* 时间只认响应头 date（服务器观测时刻）；解析不了 → null，绝不用 fetchedAt 冒充 */
    let ts = res.headers && res.headers.date != null ? Date.parse(String(res.headers.date)) : NaN;
    ts = Number.isFinite(ts) ? ts : null;
    const bad = provCheckTimestamp(ts, call.now, MKT_LIMITS.quoteMaxAgeMs);   // null 时守卫自动放行
    if (bad) throw bad;
    const ins = mktIsOwn(byId, id);
    const q = provQuote({
      instrumentId: id,
      name: ins && ins.name ? ins.name.zh : null,
      price,
      change: open != null ? provRound(price - open, 8) : null,
      changePercent: open != null && open > 0 ? provRound((price - open) / open * 100, 2) : null,
      open,
      high: provNum(body.high),
      low: provNum(body.low),
      previousClose: null,             // 24h 滚动统计无昨收：null，不拿 open 顶替
      volume: provNum(body.volume),
      providerTimestamp: ts,
    });
    return { quote: q, providerTimestamp: ts, warnings: ["24h-rolling-stats"] };
  }

  /* 分时：candles 收盘价序列。先按 range 窗截尾（最新根 − 窗长），再按 points 裁；
   * 守卫查返回窗（升序、不在未来、序列没死——crypto 24/7 无休市误杀）。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
    const granularity = range === "1h" ? 60 : range === "4h" ? 300 : 900;
    const body = await cbGetJson("/products/" + encodeURIComponent(pid) + "/candles?granularity=" + String(granularity), "chart.intraday", call);
    if (!Array.isArray(body)) throw mktErr("invalid_data", "coinbase candles: unexpected shape");
    const points = [];
    const seen = Object.create(null);
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const sec = provNum(r[0]);
      const close = provNum(r[4]);
      if (sec == null || close == null) continue;
      const ts = Math.floor(sec * 1000);
      if (seen[ts]) continue;
      seen[ts] = true;
      points.push(provPoint({ timestamp: ts, price: close, volume: provNum(r[5]) }));
    }
    if (!points.length) throw mktErr("unavailable", "coinbase candles: empty series", { detail: "empty-series" });
    points.sort((a, b) => a.timestamp - b.timestamp);
    const rangeSpanMs = range === "1h" ? 3600 * 1000 : range === "4h" ? 4 * 3600 * 1000 : 24 * 3600 * 1000;
    const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
    const cutoff = points[points.length - 1].timestamp - rangeSpanMs;
    const windowed = points.filter((p) => p.timestamp >= cutoff).slice(-want);
    const bad = provCheckIntradaySeries(windowed, call.now, rangeSpanMs, null);
    if (bad) throw bad;
    return { points: windowed, providerTimestamp: windowed[windowed.length - 1].timestamp, warnings: [] };
  }

  /* 日线：granularity=86400。字段序 [timeSec, low, high, open, close, volume] → 摆成
   * provBars 的 [日期, 开, 高, 低, 收, 量]（升序去重、缺价行丢弃都在 provBars）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const pid = symbolFor(id);
    if (!pid) throw mktErr("unsupported", "coinbase: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const body = await cbGetJson("/products/" + encodeURIComponent(pid) + "/candles?granularity=86400", "chart.ohlc", call);
    if (!Array.isArray(body)) throw mktErr("invalid_data", "coinbase daily candles: unexpected shape");
    const rows = [];
    for (const r of body) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const sec = provNum(r[0]);
      if (sec == null) continue;
      rows.push([
        new Date(sec * 1000).toISOString().slice(0, 10),
        provNum(r[3]), provNum(r[2]), provNum(r[1]), provNum(r[4]), provNum(r[5]),
      ]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "coinbase daily candles: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };   // 上游单次至多 300 根：limit > 300 时按上游上限返回
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "coinbase: capability not declared");
  }

  const manifest = {
    id: "coinbase",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.coinbase,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "Coinbase Exchange",
    admission: "APPROVED",                       // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "chart.intraday", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: PROV_CB_BODY_BYTES, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: PROV_CB_CANDLE_MAX, maxBodyBytes: PROV_CB_BODY_BYTES } },
    ],
  };

  return {
    id: "coinbase",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/08-frankfurter.cjs —— Frankfurter 适配器（承载 ECB 参考汇率，免 Key 批次 A3）。
 * Frankfurter 是承载欧洲央行（ECB）每日参考汇率的社区开放 API（ECB 本身没有官方 API）：每个 TARGET
 * 工作日约 16:00 CET 更新当日参考价。/latest 一次带
 * base=EUR 即覆盖全部 31 币种 → quote.latest / quote.batch 共用一次请求，交叉/倒挂方向换算
 * 统一走 calcFxRate（apiBase 固定 "EUR"；查表只认自有属性；非正/非有限 → null）。
 * providerSymbols.frankfurter 形如 "EUR/USD"（三字码，登记时白名单校验，fail-closed）。
 * /latest 只有单日参考价：open/high/low/昨收/量一律 null（不伪造）；providerTimestamp =
 * body.date 的 UTC 零点（T-1 参考价的日期），warnings: ["ecb-daily-reference"]。
 * chart.ohlc 走 <start>..<end>?base=<base>&symbols=<quote>：日参考序列
 * open=high=low=close=rate、volume null，warnings: ["ecb-reference-single-rate"]；日期窗按
 * limit×1.6 + 8 自然日取（覆盖周末与 TARGET 假日），末尾裁 limit 根；守卫照
 * provCheckOhlcSeries（16 自然日口径，长假日不误杀）。
 * 授权：接口站点的使用条款 2026-12-09 未归档 → cachePolicy 按最严（不持久化、不再分发），仅内存展示。 */
"use strict";

const PROV_FX_API = "https://api.frankfurter.dev/v1";
const PROV_FX_BODY_BYTES = 256 * 1024;
const PROV_FX_BATCH_MAX = 32;

/* 日期串 → UTC 零点 ms；格式不符/假日期（2026-02-30）→ null，绝不滚日。 */
function fxDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fxIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 精确汇率方向换算：apiBase 是取数基准（本适配器固定 "EUR"）。apiBase === base 直接取
 * rates[quote]；apiBase === quote 取 1 / rates[base]；其余交叉 rates[quote] / rates[base]。
 * 查表只认自有属性（mktIsOwn）；任何非正/非有限 → null。 */
function calcFxRate(base, quote, apiBase, rates) {
  const t = rates != null && typeof rates === "object" ? rates : null;
  if (t == null || typeof base !== "string" || typeof quote !== "string" || typeof apiBase !== "string") return null;
  let r = null;
  if (apiBase === base) {
    r = provNum(mktIsOwn(t, quote));
  } else if (apiBase === quote) {
    const rb = provNum(mktIsOwn(t, base));
    r = rb != null && rb > 0 ? 1 / rb : null;
  } else {
    const rq = provNum(mktIsOwn(t, quote));
    const rb = provNum(mktIsOwn(t, base));
    r = rq != null && rb != null && rb > 0 ? rq / rb : null;
  }
  return r != null && Number.isFinite(r) && r > 0 ? r : null;
}

function mktFrankfurterCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.frankfurter) continue;
    if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(String(ins.providerSymbols.frankfurter))) continue;   // 只认 "BASE/QUOTE" 三字码
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function pairOf(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    const s = ins && ins.providerSymbols.frankfurter ? String(ins.providerSymbols.frankfurter) : null;
    if (!s) return null;
    return { base: s.slice(0, 3), quote: s.slice(4, 7) };
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.frankfurter ? ins.providerSymbols.frankfurter : null;
  }

  async function fxLatest(call) {
    let res;
    try {
      res = await call.transport.fetch(PROV_FX_API + "/latest?base=EUR", { method: "GET", limitBytes: PROV_FX_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "frankfurter", "quote"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "frankfurter JSON 解析失败");
    if (body == null || typeof body !== "object" || typeof body.date !== "string" || fxDayTs(body.date) == null ||
      body.rates == null || typeof body.rates !== "object") {
      throw mktErr("parse", "frankfurter latest: unexpected shape");
    }
    return body;
  }

  /* /latest 单日参考价 → Quote：只有 price 与日期，其余字段 null（T-1 官方参考价没有盘中量价）。 */
  function fxQuote(instrumentId, body) {
    const p = pairOf(instrumentId);
    const ins = mktIsOwn(byId, instrumentId);
    const rate = calcFxRate(p.base, p.quote, "EUR", body.rates);
    if (rate == null) throw mktErr("invalid_data", "frankfurter: pair not covered by ECB table");
    return provQuote({
      instrumentId,
      name: ins && ins.name ? ins.name.zh : null,
      price: rate,
      change: null,
      changePercent: null,
      open: null,
      high: null,
      low: null,
      previousClose: null,
      volume: null,
      providerTimestamp: fxDayTs(body.date),
    });
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    if (!pairOf(id)) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    const body = await fxLatest(call);
    const q = fxQuote(id, body);
    return { quote: q, providerTimestamp: q.providerTimestamp, warnings: ["ecb-daily-reference"] };
  }

  /* 批量：一次 /latest 覆盖全部 31 币种；不在 ECB 表里的对只丢该项（服务层标 missing）。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "frankfurter: batch size out of range");
    for (const id of ids) {
      if (!pairOf(id)) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    }
    const body = await fxLatest(call);
    const quotes = [];
    for (const id of ids) {
      try { quotes.push(fxQuote(id, body)); }
      catch (e) {
        if (e instanceof MarketError && e.code === "invalid_data") continue;
        throw e;
      }
    }
    if (!quotes.length) throw mktErr("parse", "frankfurter batch: no usable rows");
    return { quotes, providerTimestamp: quotes[0].providerTimestamp, warnings: ["ecb-daily-reference"] };
  }

  /* 日参考序列：日期窗 = limit×1.6 + 8 自然日（周末与 TARGET 假日按日历折算），末尾裁 limit 根。
   * 单利率日序列：open=high=low=close=rate、volume null（provBars 统一升序去重/假日期丢弃）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const p = pairOf(id);
    if (!p) throw mktErr("unsupported", "frankfurter: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const nowMs = call.now != null ? call.now : Date.now();
    const endMs = fxDayTs(fxIsoDay(nowMs));
    const startMs = endMs - (Math.ceil(limit * 1.6) + 8) * 24 * 3600 * 1000;
    const url = PROV_FX_API + "/" + fxIsoDay(startMs) + ".." + fxIsoDay(endMs) +
      "?base=" + encodeURIComponent(p.base) + "&symbols=" + encodeURIComponent(p.quote);
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes: PROV_FX_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "frankfurter", "chart.ohlc"); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "frankfurter JSON 解析失败");
    if (body == null || typeof body !== "object" || body.rates == null || typeof body.rates !== "object") {
      throw mktErr("parse", "frankfurter timeseries: unexpected shape");
    }
    const rows = [];
    for (const day of Object.keys(body.rates)) {
      const r = provNum(mktIsOwn(body.rates[day], p.quote));
      if (r == null) continue;
      rows.push([day, r, r, r, r, null]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "frankfurter timeseries: empty series", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, nowMs);   // 序列已死 / 末根在未来 → 不当活数据给出去（16 自然日口径，长假日不误杀）
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["ecb-reference-single-rate"] };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "frankfurter: capability not declared");
  }

  const manifest = {
    id: "frankfurter",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.frankfurter,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: "ECB reference rates (via Frankfurter API)",
    admission: "APPROVED",                          // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 条款未归档：按最严
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "delayed", limits: { maxBodyBytes: PROV_FX_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "delayed", limits: { batchMax: PROV_FX_BATCH_MAX, maxBodyBytes: PROV_FX_BODY_BYTES } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBars: 320, maxBodyBytes: PROV_FX_BODY_BYTES } },
    ],
  };

  return {
    id: "frankfurter",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/09-fred.cjs —— FRED（圣路易斯联储）宏观序列适配器（双通道，可选 Key，批次 A3）。
 * 有 Key：官方 JSON API api.stlouisfed.org/fred/series/observations（sort_order=desc 按期取，
 *   "." → null，带 vintage 日期），并支持 calendar.economic（/fred/releases/dates）。api_key 按官方协议只进
 *   URL 查询；错误/日志一律不回显——出口统一过 mktScrubText（其 [?&]api_key= 规则）+ Key 原文
 *   精确替换双层清洗（同金十 MC-PROV-14 纪律）。带 Key 被 401/403 拒 → auth 不降级（可修复）；
 *   provWrapErr 把 auth+401/403 降 http 瞬败是无凭据反爬的口径，这里语义不同。
 * 无 Key：公开无密钥 CSV fred.stlouisfed.org/graph/fredgraph.csv（官方图表数据端点），日期窗
 *   cosd/coed 由 limit 推导（CSV 没有条数参数，按 limit×31+16 自然日取窗，末尾裁 limit 条，
 *   覆盖日/月/季节奏）。
 * 该端点按 User-Agent 放行（2026-12-09 实测，s2/wire-samples/probe/ua-matrix.log）：缺省 UA、浏览器 UA、
 *   "node"、不带地址的 RaxBox 标识一律被重置连接；带项目地址的诚实标识（transport 缺省 UA
 *   MKT_USER_AGENT）稳定 200（引擎真实传输、生产 5 秒上限 3 轮 24/24，fred-ua-real-url.json）。
 *   本适配器不自带 UA：不伪装成 curl / python / 浏览器，靠如实自报身份通过。
 * 宏观数据节奏随序列（日/月/季）：provider 只拒未来时间；陈旧度按频率由服务层判（16 日口径
 * 会误杀月度序列，故 quote/chart 不套 quoteMaxAgeMs/intradaySeriesMaxAgeMs）。
 * 宏观序列是观测值不是市场价：unit "%" 的收益率系列照样忠实给绝对变化（基点）与百分比变化，
 * 绝不冒充债券价格。VIXCLS 有版权署名要求 → warnings: ["copyrighted-citation-required"]。
 * 宏观数据严禁持久化存档（cachePolicy 双 false）。macro.series 是 A3 新增能力（不在
 * MKT_CAPABILITIES_STAGE_A），由主控集成的引擎按本文件返回形状消费。 */
"use strict";

const PROV_FRED_API = "https://api.stlouisfed.org/fred";
const PROV_FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const PROV_FRED_LIMIT_MAX = 1000;
const PROV_FRED_ATTRIBUTION = "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.";

/* 观测值归一："." / 空 / 非数 → null（FRED 缺测标记）。 */
function fredObsValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === "" || s === ".") return null;
  return provNum(s);
}

/* 日期串 → UTC 零点 ms；格式不符/假日期（2026-02-30）→ null，绝不滚日。 */
function fredDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fredIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 两层清洗：先通用脱敏（查询串 api_key 规则等），再按 Key 原文精确替换（与 core 层相互独立）。 */
function fredScrub(text, key) {
  let s = mktScrubText(text);
  if (key && s.indexOf(key) >= 0) s = s.split(key).join("[redacted]");
  return s;
}

function mktFredCreate(instruments, factoryCtx) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  /* 经济日历只有带 Key 的官方通道：没 Key 不声明（声明了每次日历合并都会白跑并落一个 unconfigured）。 */
  const withKey = Boolean(factoryCtx && typeof factoryCtx.hasCredential === "function" && factoryCtx.hasCredential("fred"));
  const byId = Object.create(null);       // instrumentId → ins
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.fred) continue;
    const sid = String(ins.providerSymbols.fred);
    if (!/^[A-Z0-9_]{1,32}$/.test(sid)) continue;   // FRED series id 形态白名单（fail-closed）
    byId[ins.id] = ins;
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.fred ? ins.providerSymbols.fred : null;
  }

  function credOf(call) {
    return call && call.credential != null && call.credential !== "" ? String(call.credential) : null;
  }

  /* 带 Key 被 401/403 拒 → auth 不降级（用户可修复）。 */
  function fredWrapErr(e, capability, key) {
    if (key && e instanceof MarketError && e.code === "auth") {
      return mktErr("auth", "fred: api key rejected", { httpStatus: e.httpStatus });
    }
    return provWrapErr(e, "fred", capability);
  }

  /* 官方 API 错误体 {error_code,error_message} → 归一；消息清洗，不回显 Key。 */
  function fredBodyErr(body, key) {
    const code = provNum(body != null && typeof body === "object" ? body.error_code : null);
    if (code == null) throw mktErr("parse", "fred: unexpected payload");
    const msg = fredScrub(body && body.error_message != null ? String(body.error_message) : "error_code " + code, key);
    if (/api_key/i.test(msg)) throw mktErr("auth", "fred: " + msg);
    throw mktErr("invalid_data", "fred: " + msg);
  }

  /* 官方 JSON 通道（带 Key）：qs 以 "?" 开头；api_key/file_type 在此追加。 */
  async function fredApiGet(qs, capability, call) {
    const key = credOf(call);
    if (!key) throw mktErr("unconfigured", "fred: credential required for " + capability);
    let res;
    try {
      res = await call.transport.fetch(PROV_FRED_API + qs + "&api_key=" + encodeURIComponent(key) + "&file_type=json",
        { method: "GET", limitBytes: 2 * 1024 * 1024 }, call);
    } catch (e) { throw fredWrapErr(e, capability, key); }
    const body = provParseJson(provDecodeUtf8(res.bytes), "fred JSON 解析失败");
    if (body == null || typeof body !== "object") throw mktErr("parse", "fred: unexpected payload");
    return body;
  }

  /* observations（desc）→ 升序 [{date, timestamp, value, releaseDate}]；releaseDate 取
   * realtime_start（vintage 日期）。坏日期行丢弃，不伪造。 */
  function obsFromJson(body, key) {
    if (!Array.isArray(body.observations)) fredBodyErr(body, key);
    const obs = [];
    for (const o of body.observations) {
      if (o == null || typeof o !== "object") continue;
      const d = String(o.date == null ? "" : o.date);
      const ts = fredDayTs(d);
      if (ts == null) continue;
      const rel = o.realtime_start != null ? fredDayTs(String(o.realtime_start)) : null;
      obs.push({ date: d, timestamp: ts, value: fredObsValue(o.value), releaseDate: rel != null ? String(o.realtime_start) : null });
    }
    obs.reverse();   // 上游 sort_order=desc → 引擎口径升序
    return obs;
  }

  /* 公开 CSV 通道：observation_date,<sid> 表；空值/"." → null；升序原样。 */
  function obsFromCsvText(text, sid) {
    const lines = String(text == null ? "" : text).split(/\r?\n/);
    if (!lines.length || lines[0].trim() === "") throw mktErr("parse", "fred csv: empty payload");
    const head = lines[0].split(",").map((s) => s.trim());
    if (head[0] !== "observation_date") throw mktErr("parse", "fred csv: unexpected header");
    let col = -1;
    for (let i = 1; i < head.length; i++) {
      if (head[i] === sid) { col = i; break; }
    }
    if (col < 0) throw mktErr("parse", "fred csv: series column missing");
    const obs = [];
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "") continue;
      const cells = lines[i].split(",");
      const d = cells[0] != null ? cells[0].trim() : "";
      const ts = fredDayTs(d);
      if (ts == null) continue;
      obs.push({ date: d, timestamp: ts, value: fredObsValue(cells[col]), releaseDate: null });
    }
    return obs;
  }

  async function obsViaJson(sid, limit, call) {
    const body = await fredApiGet("/series/observations?series_id=" + encodeURIComponent(sid) +
      "&sort_order=desc&limit=" + String(limit), "macro.series", call);
    return obsFromJson(body, credOf(call));
  }

  /* CSV 通道没有条数参数：按 limit×31+16 自然日取窗（覆盖月/季节奏），末尾由调用方裁 limit 条。 */
  async function obsViaCsv(sid, limit, call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const end = fredIsoDay(nowMs);
    const start = fredIsoDay(fredDayTs(end) - (limit * 31 + 16) * 24 * 3600 * 1000);
    const url = PROV_FRED_CSV + "?id=" + encodeURIComponent(sid) + "&cosd=" + start + "&coed=" + end;
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes: 2 * 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "fred", "macro.series"); }
    return obsFromCsvText(provDecodeUtf8(res.bytes), sid);
  }

  function obsFor(sid, limit, call) {
    return credOf(call) ? obsViaJson(sid, limit, call) : obsViaCsv(sid, limit, call);
  }

  /* 最新两期有效观测（缺测 "." 行跳过）：不足两期不成 quote/change。 */
  function latestTwo(obs) {
    let last = null;
    let prev = null;
    for (let i = obs.length - 1; i >= 0; i--) {
      if (obs[i].value == null) continue;
      if (last == null) { last = obs[i]; continue; }
      prev = obs[i];
      break;
    }
    return { last, prev };
  }

  function baseWarnings(sid) {
    return sid === "VIXCLS" ? ["copyrighted-citation-required"] : [];
  }

  async function executeSeries(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const ins = mktIsOwn(byId, id);
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(PROV_FRED_LIMIT_MAX, Math.floor(request.params.limit))) : 120;
    const obs = await obsFor(sid, limit, call);
    if (!obs.length) throw mktErr("unavailable", "fred: empty series", { detail: "empty-series" });
    const two = latestTwo(obs);
    if (!two.last || !two.prev) throw mktErr("unavailable", "fred: not enough valid observations", { detail: "empty-series" });
    return {
      seriesId: sid,
      instrumentId: id,
      unit: ins && ins.quoteUnit != null ? ins.quoteUnit : null,
      frequency: ins && ins.frequency != null ? ins.frequency : "daily",
      observations: obs,
      latest: two.last.value,
      previous: two.prev.value,
      change: provRound(two.last.value - two.prev.value, 6),
      warnings: baseWarnings(sid),
      attribution: PROV_FRED_ATTRIBUTION,
    };
  }

  /* 报价：由最新两期有效观测值构造——price/previousClose 是观测值，change/changePercent 是
   * 观测值变化。宏观序列不是市场价：unit "%" 的收益率系列同样忠实给绝对变化（基点）与百分比
   * 变化，绝不冒充债券价格。 */
  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const ins = mktIsOwn(byId, id);
    const obs = await obsFor(sid, 8, call);   // 只需最新两期有效观测：多取几期防末期为缺测
    const two = latestTwo(obs);
    if (!two.last || !two.prev) throw mktErr("unavailable", "fred: not enough valid observations", { detail: "empty-series" });
    /* 只拒未来时间；陈旧度按频率由服务层判（月度序列不能按 16 日口径卡死） */
    const bad = provCheckTimestamp(two.last.timestamp, call.now, null);
    if (bad) throw bad;
    const q = provQuote({
      instrumentId: id,
      name: ins && ins.name ? ins.name.zh : null,
      price: two.last.value,
      change: provRound(two.last.value - two.prev.value, 6),
      changePercent: two.prev.value !== 0 ? provRound((two.last.value - two.prev.value) / two.prev.value * 100, 4) : null,
      open: null,
      high: null,
      low: null,
      previousClose: two.prev.value,
      volume: null,
      providerTimestamp: two.last.timestamp,
    });
    return { quote: q, providerTimestamp: two.last.timestamp, warnings: ["macro-series-observation"].concat(baseWarnings(sid)) };
  }

  /* 宏观历史日线观察序列：open=high=low=close=value、volume null（单利率序列，不冒充市场 OHLC）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const obs = await obsFor(sid, limit, call);
    const rows = [];
    for (const o of obs) {
      if (o.value == null) continue;
      rows.push([o.date, o.value, o.value, o.value, o.value, null]);
    }
    const bars = provBars(rows, (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "fred: empty series", { detail: "empty-series" });
    /* 只拒未来时间；月/季节奏不按 16 日口径卡死（同 quote.latest） */
    const bad = provCheckTimestamp(bars[bars.length - 1].timestamp, call.now, null);
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["macro-observation-series"].concat(baseWarnings(sid)) };
  }

  /* 经济日历（仅带 Key 官方通道）：/fred/releases/dates 取最近 200 条（desc），按 range 窗过滤。
   * FRED 只给日期不给时刻（UTC 零点只表示「该日」），也无重要性评级 → importance 恒 null
   * （minImportance 参数无从过滤，忽略不报错）；keyword 按标题包含过滤。 */
  async function executeCalendar(request, call) {
    const key = credOf(call);
    if (!key) throw mktErr("unconfigured", "fred: release calendar needs api key");
    const body = await fredApiGet("/releases/dates?include_release_dates_with_no_data=true&sort_order=desc&limit=200", "calendar.economic", call);
    if (!Array.isArray(body.release_dates)) fredBodyErr(body, key);
    const nowMs = call.now != null ? call.now : Date.now();
    const day0 = fredDayTs(fredIsoDay(nowMs));
    const range = request.params && request.params.range != null ? String(request.params.range) : "week";
    const winStart = range === "tomorrow" ? day0 + 24 * 3600 * 1000
      : range === "today" ? day0
        : day0 - 7 * 24 * 3600 * 1000;   // week：含过去 7 天（刚发布的也要能看见）
    const winEnd = range === "today" ? day0 + 24 * 3600 * 1000
      : range === "tomorrow" ? day0 + 2 * 24 * 3600 * 1000
        : day0 + 7 * 24 * 3600 * 1000;
    const kw = request.params && request.params.keyword != null ? String(request.params.keyword).trim().toLowerCase() : "";
    const todayIso = fredIsoDay(nowMs);
    const events = [];
    let latest = null;
    for (const r of body.release_dates) {
      if (r == null || typeof r !== "object") continue;
      const d = String(r.date == null ? "" : r.date);
      const ts = fredDayTs(d);
      if (ts == null || ts < winStart || ts >= winEnd) continue;
      const title = r.release_name != null ? String(r.release_name) : null;
      if (kw && !(title != null && title.toLowerCase().indexOf(kw) >= 0)) continue;
      events.push({
        id: "fred:" + provStableHash(d + "|" + title),
        sourceId: "fred",
        scheduledAt: ts,
        timezone: "UTC",
        title,
        importance: null,        // 无评级：不猜
        actual: null,
        forecast: null,
        previous: null,
        unit: null,
        status: d < todayIso ? "released" : "scheduled",   // 日期级判断：昨日及以前视作已发布，当日未知按 scheduled
        affect: null,
        updatedAt: null,
      });
      if (latest == null || ts > latest) latest = ts;
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt);
    return { events, providerTimestamp: latest };
  }

  async function execute(request, call) {
    if (request.capability === "macro.series") return executeSeries(request, call);
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    if (request.capability === "calendar.economic") return executeCalendar(request, call);
    throw mktErr("unsupported", "fred: capability not declared");
  }

  const manifest = {
    id: "fred",
    version: "2026.12",
    authType: "optional_query_key",
    priority: PROV_DEFAULT_PRIORITY.fred,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: PROV_FRED_ATTRIBUTION,
    admission: "APPROVED",                   // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 宏观数据严禁持久化存档
    capabilities: [
      { capability: "macro.series", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "quote.latest", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 2 * 1024 * 1024 } },
    ].concat(withKey
      ? [{ capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024 } }]
      : []),
  };

  return {
    id: "fred",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/10-bls.cjs —— 美国劳工统计局（BLS）官方发布日程源（公开免 key）。
 * 【准入状态 BLOCKED】2026-12-09 主代理实测：bls.ics 对非浏览器客户端返回 HTTP 403（Akamai
 * "Access Denied"；标识型 UA 与 curl 默认 UA 均被拒）。适配器保留为候选实现，准入登记表置
 * BLOCKED、默认配置关闭——绝不靠伪装浏览器 UA 绕过上游访问控制。解除 BLOCKED 需取得上游对
 * 程序化访问的许可或官方机器可读端点，并留存真实 smoke。
 * 端点：GET https://www.bls.gov/schedule/news_release/bls.ics（iCalendar / RFC 5545）。
 * 只有官方「日程表」：没有实际值/预期值/前值，也没有一致预期——actual/forecast/previous
 * 一律 null，warnings 带 "official-schedule-no-consensus"，事件标 scopeNote 表明口径。
 * DTSTART 反解：UTC 结尾 Z 直解；TZID=America/New_York 用 Intl.DateTimeFormat 反解精确
 * UTC epoch ms（EST/EDT 自动跟随 IANA 时区数据，绝不硬编码 -5/-4）；VALUE=DATE 全天事件
 * 取 UTC 零点作日期标记。其它 TZID / 浮动时间不支持 → 丢弃该事件（fail-closed，不猜）。
 * importance 只按 BLS 官方标题明确分类：CPI/就业报告/nonfarm → 5，PPI/JOLTS/实际收入/进出口
 * 物价 → 4，其余官方发布 → 3；标题缺失不猜，仍按官方发布记 3。
 * 免 key 源：401/403 视为反爬（provWrapErr 归 http 瞬败），错误不区分 auth。 */
"use strict";

const PROV_BLS_URL = "https://www.bls.gov/schedule/news_release/bls.ics";
const PROV_BLS_TZ = "America/New_York";
const PROV_BLS_COUNTRY = "美国";
/* BLS 对无人识别的客户端限流：带可识别 UA 的礼貌抓取（403 时按 http 瞬败，不冻结无凭据档）。 */
const PROV_BLS_UA = "raxbox-market-engine/4.0";
const PROV_BLS_IMP5_RE = /consumer price index|\bcpi\b|employment situation|nonfarm/i;
const PROV_BLS_IMP4_RE = /producer price|\bppi\b|jolts|job openings|real earnings|import and export price/i;

let provBlsTzFmt = null;   // 懒建 Intl.DateTimeFormat 缓存（加载期零副作用，同 core/03-time.cjs）

/* NY 时区的墙钟分解（en-US + formatToParts；hour 归 0–23 防旧 ICU 的 24 点表示）。 */
function provBlsParts(ms) {
  if (!provBlsTzFmt) {
    provBlsTzFmt = new Intl.DateTimeFormat("en-US", {
      timeZone: PROV_BLS_TZ, hour12: false,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }
  const out = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0 };
  const parts = provBlsTzFmt.formatToParts(new Date(ms));
  for (const q of parts) {
    if (q.type === "year") out.y = Number(q.value);
    else if (q.type === "month") out.mo = Number(q.value);
    else if (q.type === "day") out.d = Number(q.value);
    else if (q.type === "hour") out.h = Number(q.value) % 24;
    else if (q.type === "minute") out.mi = Number(q.value);
    else if (q.type === "second") out.s = Number(q.value);
  }
  return out;
}

/* 该时刻的 NY 时区偏移（毫秒，东正西负）。秒级对齐，避免亚秒残差。 */
function provBlsZoneOffsetMs(ms) {
  const t = Math.floor((ms == null ? 0 : ms) / 1000) * 1000;
  const p = provBlsParts(t);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - t;
}

/* NY 墙钟时刻 → 精确 UTC epoch ms。先按「当作 UTC」求偏移再回代，偏移不一致（跨 DST 边界）
 * 时用回代后的偏移再解一次即收敛；纽约的 DST 切换发生在 02:00–03:00 本地，午夜不落在跳变缝里。 */
function provBlsNyWallToMs(y, mo, d, h, mi, s) {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = provBlsZoneOffsetMs(naive);
  const t = naive - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : naive - off2;
}

/* 含某时刻的 NY 市场日的本地零点 epoch ms（DST 日按真实日长，不用 86400e3 硬算）。 */
function provBlsDayStartMs(ms) {
  const p = provBlsParts(ms);
  const noon = Date.UTC(p.y, p.mo - 1, p.d, 12);
  const off = provBlsZoneOffsetMs(noon);
  const t = Date.UTC(p.y, p.mo - 1, p.d) - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : Date.UTC(p.y, p.mo - 1, p.d) - off2;
}

/* 从 now 所在 NY 市场日起的 count 个连续零点。步进 +26h 保证跨过任意长度的市场日
 * （DST 致 23–25h）都落到下一个市场日内，再锚到该日零点。 */
function provBlsDayBoundaries(nowMs, count) {
  const out = [provBlsDayStartMs(nowMs)];
  for (let i = 1; i < count; i++) out.push(provBlsDayStartMs(out[i - 1] + 26 * 3600e3));
  return out;
}

/* 重要性映射（只认 BLS 官方标题的明确分类，不加启发式）。 */
function provBlsImportanceOf(title) {
  const s = String(title == null ? "" : title);
  if (PROV_BLS_IMP5_RE.test(s)) return 5;
  if (PROV_BLS_IMP4_RE.test(s)) return 4;
  return 3;
}

/* iCalendar 文本转义还原（TEXT 规则）：\\n 换行、\\, 与 \\; 还原、\\\\ 还原反斜杠。 */
function provIcsUnescape(v) {
  return String(v == null ? "" : v)
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/* DTSTART 属性 → epoch ms；三种受支持形态之外的（其它 TZID、浮动时间）返回 null，不猜。 */
function provBlsParseDtstart(propName, value) {
  const v = String(value == null ? "" : value).trim();
  if (!v) return null;
  let m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(v);
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  let tzid = null;
  let isDate = false;
  const segs = String(propName == null ? "" : propName).split(";");
  for (let k = 1; k < segs.length; k++) {
    const eq = segs[k].indexOf("=");
    if (eq < 0) continue;
    const pk = segs[k].slice(0, eq).trim().toUpperCase();
    const pv = segs[k].slice(eq + 1).trim().replace(/^"|"$/g, "");
    if (pk === "TZID") tzid = pv;
    else if (pk === "VALUE" && pv.toUpperCase() === "DATE") isDate = true;
  }
  if (isDate || /^\d{8}$/.test(v)) {
    const md = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (!md) return null;
    return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]));   // 全天事件：UTC 零点日期标记
  }
  if (tzid != null && tzid.toLowerCase() === PROV_BLS_TZ.toLowerCase()) {
    const mt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(v);
    if (!mt) return null;
    return provBlsNyWallToMs(Number(mt[1]), Number(mt[2]), Number(mt[3]), Number(mt[4]), Number(mt[5]), Number(mt[6]));
  }
  return null;
}

/* 零依赖 iCalendar（RFC 5545）解析器：先展开折行（CRLF/‘n + 空白续行），逐个提取
 * BEGIN:VEVENT … END:VEVENT 块，抽 UID / SUMMARY / DESCRIPTION / DTSTART。
 * 返回 [{ uid, summary, description, dtstart }]；dtstart 为 epoch ms 或 null（不可解/不支持）。 */
function provParseIcsEvents(text) {
  const unfolded = String(text == null ? "" : text).replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT\s*$/i.test(line)) { cur = { uid: null, summary: null, description: null, dtstart: null, dtstartProp: null, dtstartRaw: null }; continue; }
    if (/^END:VEVENT\s*$/i.test(line)) {
      if (cur) {
        cur.dtstart = cur.dtstartRaw != null ? provBlsParseDtstart(cur.dtstartProp, cur.dtstartRaw) : null;
        events.push({ uid: cur.uid, summary: cur.summary, description: cur.description, dtstart: cur.dtstart });
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const name = line.slice(0, i);
    const value = line.slice(i + 1);
    const base = name.split(";")[0].trim().toUpperCase();
    if (base === "UID") cur.uid = value.trim() !== "" ? value.trim() : null;
    else if (base === "SUMMARY") cur.summary = provIcsUnescape(value).trim();
    else if (base === "DESCRIPTION") cur.description = provIcsUnescape(value).trim();
    else if (base === "DTSTART") { cur.dtstartProp = name; cur.dtstartRaw = value; }
  }
  return events;
}

/* ---------- BLS 源适配器（manifest 声明 + execute 统一签名） ---------- */

function mktBlsCreate(instruments) {
  /* 全局能力（instrumentIds: null），不用资产目录；参数仅为注册表统一签名保留。 */
  void instruments;
  const manifest = {
    id: "bls",
    version: "2026.12",
    authType: "none",
    priority: null,
    attribution: "U.S. Bureau of Labor Statistics",
    admission: "BLOCKED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "calendar.economic") throw mktErr("unsupported", "bls: capability not declared");
    const nowMs = call.now != null ? call.now : Date.now();
    let res;
    try {
      res = await call.transport.fetch(PROV_BLS_URL, { method: "GET", headers: { "User-Agent": PROV_BLS_UA }, limitBytes: 1024 * 1024 }, call);
    } catch (e) { throw provWrapErr(e, "bls", "calendar.economic"); }
    const rows = provParseIcsEvents(provDecodeUtf8(res.bytes));
    /* 过滤（core 已按白名单校验参数）：range 按纽约市场日切窗；minImportance 下限；keyword
     * 大小写不敏感匹配 title/country。dtstart 不可解的行没有时间位，直接丢弃（不猜）。 */
    const params = request.params || {};
    let winStart = null;
    let winEnd = null;
    if (params.range === "today" || params.range === "tomorrow" || params.range === "week") {
      const b = provBlsDayBoundaries(nowMs, 8);
      if (params.range === "today") { winStart = b[0]; winEnd = b[1]; }
      else if (params.range === "tomorrow") { winStart = b[1]; winEnd = b[2]; }
      else { winStart = b[0]; winEnd = b[7]; }   // week：今起 7 个市场日
    }
    const minImp = params.minImportance != null ? Number(params.minImportance) : null;
    const kw = params.keyword != null && String(params.keyword).trim() !== "" ? String(params.keyword).trim().toLowerCase() : null;
    const events = [];
    for (const row of rows) {
      if (row.dtstart == null) continue;
      const summary = row.summary != null && row.summary !== "" ? row.summary : null;
      const importance = provBlsImportanceOf(summary);
      if (winStart != null && (row.dtstart < winStart || row.dtstart >= winEnd)) continue;
      if (minImp != null && (importance == null || importance < minImp)) continue;
      if (kw != null) {
        const hay = ((summary == null ? "" : summary) + "\n" + PROV_BLS_COUNTRY).toLowerCase();
        if (hay.indexOf(kw) < 0) continue;
      }
      events.push({
        id: "bls:" + (row.uid != null ? row.uid : provStableHash(row.dtstart + "|" + (summary == null ? "" : summary))),
        sourceId: "bls",
        scheduledAt: row.dtstart,
        timezone: PROV_BLS_TZ,
        country: PROV_BLS_COUNTRY,
        title: summary,
        importance,
        actual: null,
        forecast: null,
        previous: null,
        unit: null,
        status: row.dtstart > nowMs ? "scheduled" : "awaiting",   // 日程源没有实际值：过期未回填按 awaiting
        affect: null,
        updatedAt: null,
        scopeNote: "official-schedule-only",
      });
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { events, providerTimestamp: nowMs, warnings: ["official-schedule-no-consensus"] };
  }

  return {
    id: "bls",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
/* providers/11-global-licensed.cjs —— 官方授权 REST 适配器批次：tickflow / twelvedata / finnhub。
 * 三源同为用户自备 API key 的凭据门控源（authType 非 none）：
 *   - 缺凭据直接 mktErr("unconfigured", "<id>: api key required")，零请求（登记门之外的自证防御）；
 *   - 凭据只存在于请求头（X-API-Key / "Authorization: apikey …" / X-Finnhub-Token），绝不进
 *     URL 查询串，绝不进错误消息（出口再过一层凭据原文清洗，与金十同构，MC-PROV-14）；
 *   - HTTP 401/403 → auth、429 → rate_limit（含 retryAt/retryAfterMs）由传输层铸好，
 *     provLicWrapErr 原样保留——绝不走免 key 源的 provWrapErr（那里 401/403 是反爬、会被吞成 http）；
 *   - 授权条款未取得：cachePolicy 一律按最严（persist/redistribute=false，strictest，同金十）。
 * 各源字段口径（2026-12 离线编写，凭真实账号准入后实测校准，同金十先例）：
 *   - tickflow：中美港历史 K 线与报价；/v1/quotes 缺价时回退 /v1/klines 末两根归一（不重复伪造）；
 *   - twelvedata：全球股票/ETF/外汇/加密；time_series 原生 adjusted 布尔（只有有/无调整两档），
 *     目录 adjust 词汇 none→adjusted=false、forward/backward→adjusted=true（bars.adjustment 记请求值）；
 *   - finnhub：free 档只声明 search/quote/news/fundamental metric/market-status，
 *     premium-only 的 chart.ohlc 与 calendar.economic 绝不声明。
 * TD /quote 的 datetime 是交易所本地时刻串且无时区字段：只有 ISO 带时区或纯日期才解
 * providerTimestamp，裸本地时刻记 null（freshness 由服务层标 unknown），不猜时区。 */
"use strict";

const PROV_TF_URL = "https://api.tickflow.org";
const PROV_TD_URL = "https://api.twelvedata.com";
const PROV_FH_URL = "https://finnhub.io";
const PROV_TF_ADJUSTS = ["none", "forward", "backward"];
const PROV_TD_MS_DAY = 86400e3;

/* 授权源共用错误归一：与 provWrapErr 的唯一差别是 auth / rate_limit 原样上抛（凭据源
 * 401/403 是真认证失败要冻结凭据档，429 要带 retryAt 让调度器按限流冻结）。 */
function provLicWrapErr(e, providerId, capability) {
  if (e instanceof MarketError) {
    if (e.code === "auth" || e.code === "rate_limit") return e;
    if (e.code === "cancelled") return mktErr("cancelled");
    return e;
  }
  return mktErr("network", providerId + " " + capability + " request failed");
}

/* 第二层凭据清洗（源适配器出口）：错误消息里出现凭据原文一律替换为 "[redacted]"（只读时放弃）。 */
function provLicScrubErr(e, key) {
  if (e && key && typeof e.message === "string" && e.message.indexOf(key) >= 0) {
    try { e.message = e.message.split(key).join("[redacted]"); } catch (err) { /* 只读放弃 */ }
  }
  return e;
}

/* 凭据自证：缺凭据零请求。trim 防纯空白串假凭据。 */
function provLicKeyOf(call, providerId) {
  const k = call && call.credential != null ? String(call.credential).trim() : "";
  if (!k) throw mktErr("unconfigured", providerId + ": api key required");
  return k;
}

/* 授权源共用 GET+JSON：headers 由各源注入凭据头；错误统一过 provLicWrapErr + 凭据清洗。 */
async function provLicFetchJson(url, headers, limitBytes, providerId, capability, call, key) {
  let res;
  try {
    res = await call.transport.fetch(url, { method: "GET", headers, limitBytes }, call);
  } catch (e) { throw provLicScrubErr(provLicWrapErr(e, providerId, capability), key); }
  return provLicScrubErr(provParseJson(provDecodeUtf8(res.bytes), providerId + " " + capability + " JSON 解析失败"), key);
}

function provLicStr(v) { return v == null ? null : String(v); }

/* epoch ms → "YYYY-MM-DD"（UTC 日切；日历窗口参数用）。 */
function provLicUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 源时间串/秒或毫秒时间戳 → epoch ms；带 Z/偏移的 ISO 直解，纯日期取 UTC 零点交易日标记；
 * 裸 "YYYY-MM-DD HH:MM(:SS)"（交易所本地时刻、无时区）返回 null 不猜。 */
function provLicInstantMs(v) {
  if (v == null) return null;
  if (typeof v === "number" || /^\d{10,13}$/.test(String(v).trim())) {
    let n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n > 0 && n < 1e12) n *= 1000;   // 秒 → ms
    return Math.floor(n);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  if (/[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/* ---------- tickflow：中/美/港 股票·ETF·指数 行情与 K 线（用户自备 X-API-Key） ----------
 * 契约依据＝官方 OpenAPI（https://api.tickflow.org/openapi.json，TickFlow 行情数据 API 1.0.0，
 * 2026-12-09 取回并存运行现场 s2/wire-samples/docs/tickflow-openapi.json）。此前按猜测形状写的
 * 版本与规范不符（参数名、字段名、行/列式、搜索端点全错），已整体重写：
 *  - GET /v1/quotes?symbols=a,b            → {data:[Quote]}，Quote{symbol,region,last_price,prev_close,open,high,
 *                                            low,volume,amount,timestamp(ms),session?}
 *  - GET /v1/klines?symbol=&period=&count=&adjust= → {data:{timestamp[],open[],high[],low[],close[],volume[],amount[]}}（列式）
 *  - GET /v1/klines/intraday?symbol=&period=&count= → 同列式（最新交易日的分钟 K）
 *  - GET /v1/instruments?symbols=a,b       → {data:[{symbol,exchange,code,region,name?,type?}]}（按代码取元数据，无关键词搜索）
 *  - GET /v1/financials/metrics?symbols=&latest=true → {data:{…}}（MetricsRecord：eps_basic/roe/net_margin/…）
 *  标的代码形态（规范示例）：600000.SH / 000001.SZ / AAPL.US；地区 CN/US/HK，交易所 SH、SZ、BJ、US、HK。
 *  错误体 {code,message}（如 SYMBOL_NOT_FOUND、INVALID_PERIOD），HTTP 401/403 鉴权失败。
 * 上游不给涨跌额/涨跌幅：由 last_price 与 prev_close 相减相除得出（两个字段都是上游真实值）。
 * 无真实 key 不做线上 smoke（不使用用户 Token）：准入记录按「规范已核、线上待校准」登记。 */

const PROV_TF_TF_BATCH_MAX = 32;
const PROV_TF_REGION = Object.create(null);      // exchange → { region, market, currency }
PROV_TF_REGION.SH = { region: "CN", market: "SSE", currency: "CNY" };
PROV_TF_REGION.SZ = { region: "CN", market: "SZSE", currency: "CNY" };
PROV_TF_REGION.BJ = { region: "CN", market: "BSE", currency: "CNY" };
PROV_TF_REGION.US = { region: "US", market: "US", currency: "USD" };
PROV_TF_REGION.HK = { region: "HK", market: "HKEX", currency: "HKD" };
const PROV_TF_TYPES = { stock: "equity", etf: "etf", index: "index" };   // 其余（bond/fund/options/other）不入目录

function provTfExchangeOf(symbol) {
  const s = String(symbol == null ? "" : symbol);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

/* 列式 K 线（CompactKlineData）→ 行数组，按 timestamp 升序；各列长度不一致时以最短列为准，缺值行丢弃。 */
function provTfColumnsToRows(data) {
  if (data == null || typeof data !== "object" || !Array.isArray(data.timestamp)) return null;
  const col = (k) => (Array.isArray(data[k]) ? data[k] : []);
  const n = Math.min(data.timestamp.length, col("open").length, col("high").length, col("low").length, col("close").length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const ts = provNum(data.timestamp[i]);
    const o = provNum(col("open")[i]);
    const h = provNum(col("high")[i]);
    const l = provNum(col("low")[i]);
    const c = provNum(col("close")[i]);
    if (ts == null || o == null || h == null || l == null || c == null) continue;
    rows.push({ timestamp: ts, open: o, high: h, low: l, close: c, volume: provNum(col("volume")[i]) });
  }
  rows.sort((x, y) => x.timestamp - y.timestamp);
  return rows;
}

function mktTickflowCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const idBySymbol = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || typeof ins.providerSymbols.tickflow !== "string") continue;
    const sym = ins.providerSymbols.tickflow;
    if (!provTfExchangeOf(sym) || !mktIsOwn(PROV_TF_REGION, provTfExchangeOf(sym))) continue;   // 只认规范内的交易所后缀
    byId[ins.id] = ins;
    idBySymbol[sym] = ins.id;
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && typeof ins.providerSymbols.tickflow === "string" ? ins.providerSymbols.tickflow : null;
  }

  const manifest = {
    id: "tickflow",
    version: "2026.12",
    authType: "header_api_key",
    priority: 7,
    attribution: "TickFlow",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: ids.slice(), quality: "live", limits: { batchMax: PROV_TF_TF_BATCH_MAX, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.intraday", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 2 * 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "fundamental.snapshot", instrumentIds: ids.slice(), quality: "delayed", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  /* 业务错误体 {code,message}：401/403 由 transport 铸 auth；这里只认 HTTP 200 却带回错误体的情况。 */
  function provTfCheckBiz(body) {
    if (body && typeof body === "object" && !Array.isArray(body) && typeof body.code === "string" && body.data === undefined) {
      const code = body.code.toUpperCase();
      if (code === "UNAUTHORIZED" || code === "FORBIDDEN") throw mktErr("auth", "tickflow: " + code.toLowerCase());
      throw mktErr("unavailable", "tickflow: " + mktScrubText(body.code), { detail: "upstream-error" });
    }
  }

  /* Quote 行 → 规范 Quote。 */
  function provTfQuoteFromRow(o, instrumentId, nowMs) {
    const price = provNum(o.last_price);
    if (price == null) throw mktErr("unavailable", "tickflow quote: no last_price", { detail: "empty-quote" });
    const ts = provNum(o.timestamp);
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const prev = provNum(o.prev_close);
    return provQuote({
      instrumentId,
      name: null,
      price,
      change: prev != null && prev > 0 ? provRound(price - prev, 8) : null,          // 上游无涨跌字段：由真实字段相减
      changePercent: prev != null && prev > 0 ? provRound((price - prev) / prev * 100, 2) : null,
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: prev,
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  async function tfGetJson(pathAndQuery, limitBytes, capability, call, key) {
    return provLicFetchJson(PROV_TF_URL + pathAndQuery, { "x-api-key": key }, limitBytes, "tickflow", capability, call, key);
  }

  async function fetchQuotes(symbols, call, key, capability) {
    const body = await tfGetJson("/v1/quotes?symbols=" + symbols.map(encodeURIComponent).join(","), 512 * 1024, capability, call, key);
    provTfCheckBiz(body);
    if (body == null || typeof body !== "object" || !Array.isArray(body.data)) throw mktErr("parse", "tickflow quotes: unexpected shape");
    return body.data;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "tickflow");
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const rows = await fetchQuotes([sym], call, key, cap);
        const row = rows.find((r) => r && typeof r.symbol === "string" && r.symbol.toUpperCase() === sym.toUpperCase());
        if (!row) throw mktErr("unavailable", "tickflow quote: symbol missing in response", { detail: "empty-quote" });
        const q = provTfQuoteFromRow(row, id, nowMs);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "quote.batch") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > PROV_TF_TF_BATCH_MAX) throw mktErr("invalid_data", "tickflow: batch size out of range");
        const symOf = Object.create(null);
        const symbols = [];
        for (const id of idsIn) {
          const sym = symbolFor(id);
          if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
          symOf[sym.toUpperCase()] = id;
          symbols.push(sym);
        }
        const rows = await fetchQuotes(symbols, call, key, cap);
        const quotes = [];
        let latest = null;
        for (const r of rows) {
          if (!r || typeof r.symbol !== "string") continue;
          const id = mktIsOwn(symOf, r.symbol.toUpperCase());
          if (!id) continue;                                     // 请求子集之外的行不收（validate 也会拒）
          try {
            const q = provTfQuoteFromRow(r, id, nowMs);
            quotes.push(q);
            if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
          } catch (e) {
            if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   // 单行缺价只丢该项
            throw e;
          }
        }
        if (!quotes.length) throw mktErr("unavailable", "tickflow batch: no usable rows", { detail: "empty-series" });
        return { quotes, providerTimestamp: latest };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const params = request.params || {};
        const limit = params.limit != null ? Math.max(1, Math.min(320, Math.floor(Number(params.limit)))) : 120;
        /* 周期取原生 1d/1w/1M（规范 Period 枚举）；周/月线由上游给，不在本地聚合（口径由上游统一）。 */
        const period = params.interval === "1w" || params.interval === "1M" ? params.interval : "1d";
        const adjust = ["none", "forward", "backward"].indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const body = await tfGetJson("/v1/klines?symbol=" + encodeURIComponent(sym) + "&period=" + period + "&count=" + String(limit) + "&adjust=" + adjust, 2 * 1024 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = provTfColumnsToRows(body && typeof body === "object" ? body.data : null);
        if (!rows || !rows.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const bars = provBars(rows, (r) => [new Date(r.timestamp).toISOString().slice(0, 10), r.open, r.high, r.low, r.close, r.volume], 1);
        if (!bars.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const outBars = bars.map((b) => Object.assign({}, b, { adjustment: adjust, interval: period }));   // 根上标周期：周/月线是上游原生给的
        const bad = provCheckOhlcSeries(outBars, nowMs);
        if (bad) throw bad;
        return { bars: outBars, providerTimestamp: outBars[outBars.length - 1].timestamp };
      }
      if (cap === "chart.intraday") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const range = request.params && request.params.range != null ? String(request.params.range) : "1d";
        const spanMs = range === "1h" ? 3600e3 : range === "4h" ? 4 * 3600e3 : 24 * 3600e3;
        const period = range === "1h" ? "1m" : "5m";
        const count = range === "1h" ? 60 : 480;                 // 5m × 一个完整交易日足够覆盖 4h/1d 窗
        const body = await tfGetJson("/v1/klines/intraday?symbol=" + encodeURIComponent(sym) + "&period=" + period + "&count=" + String(count), 2 * 1024 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = provTfColumnsToRows(body && typeof body === "object" ? body.data : null);
        if (!rows || !rows.length) throw mktErr("unavailable", "tickflow intraday: empty", { detail: "empty-series" });
        const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(Number(request.params.points)))) : 240;
        const cutoff = rows[rows.length - 1].timestamp - spanMs;
        const pts = rows.filter((r) => r.timestamp >= cutoff).slice(-want);
        const points = pts.map((r) => provPoint({ timestamp: r.timestamp, price: r.close, volume: r.volume }));
        const bad = provCheckIntradaySeries(points, nowMs, spanMs, null);
        if (bad) throw bad;
        return { points, providerTimestamp: points[points.length - 1].timestamp, warnings: ["minute-bars-close"] };
      }
      if (cap === "instrument.search") {
        /* 规范没有关键词搜索端点：instruments 按代码取元数据。关键词按形态拼出候选代码一次查询：
         *   纯数字 5–6 位 → N.SH / N.SZ / N.BJ；字母数字 1–12 位 → K.US / K.HK。 */
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim().toUpperCase() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };
        let cands = null;
        if (/^\d{5,6}$/.test(kw)) cands = [kw + ".SH", kw + ".SZ", kw + ".BJ"];
        else if (/^[A-Z][A-Z0-9.\-]{0,11}$/.test(kw)) cands = [kw + ".US", kw + ".HK"];
        if (!cands) return { items: [], hasMore: false, providerTimestamp: nowMs };
        const limit = params.limit != null ? Math.max(1, Math.min(50, Math.floor(Number(params.limit)))) : 20;
        const body = await tfGetJson("/v1/instruments?symbols=" + cands.map(encodeURIComponent).join(","), 256 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = body && Array.isArray(body.data) ? body.data : [];
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const tfSym = typeof o.symbol === "string" ? o.symbol : null;
          const ex = tfSym ? provTfExchangeOf(tfSym) : "";
          const meta = mktIsOwn(PROV_TF_REGION, ex);
          const type = typeof o.type === "string" && mktIsOwn(PROV_TF_TYPES, o.type) ? PROV_TF_TYPES[o.type] : null;
          if (!tfSym || !meta || !type) continue;               // 规范外交易所 / 非股票·ETF·指数：不入目录
          items.push({
            symbol: typeof o.code === "string" && o.code !== "" ? o.code : tfSym.slice(0, tfSym.length - ex.length - 1),
            name: o.name == null ? null : String(o.name),
            exchange: meta.market,
            region: meta.region,
            currency: meta.currency,
            instrumentType: type,
            providerSymbol: tfSym,
            providerId: "tickflow",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: false, providerTimestamp: nowMs, matchMode: "code" };
      }
      if (cap === "fundamental.snapshot") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "tickflow: no symbol for instrument");
        const ins = mktIsOwn(byId, id);
        const body = await tfGetJson("/v1/financials/metrics?symbols=" + encodeURIComponent(sym) + "&latest=true", 512 * 1024, cap, call, key);
        provTfCheckBiz(body);
        /* 规范只声明 data 为 object：在其中找第一个含 period_end 的 MetricsRecord（对象或数组内）。 */
        let rec = null;
        const dig = (v, depth) => {
          if (rec || v == null || typeof v !== "object" || depth > 3) return;
          if (!Array.isArray(v) && typeof v.period_end === "string") { rec = v; return; }
          for (const k of Object.keys(v)) dig(v[k], depth + 1);
        };
        dig(body && body.data != null ? body.data : body, 0);
        if (!rec) throw mktErr("unavailable", "tickflow metrics: no record", { detail: "empty-metric" });
        return {
          instrumentId: id,
          asOf: rec.announce_date != null ? String(rec.announce_date) : null,
          periodEnd: String(rec.period_end),
          currency: ins && ins.currency != null ? String(ins.currency) : null,
          source: "tickflow",
          metrics: {
            epsBasic: provNum(rec.eps_basic),
            epsDiluted: provNum(rec.eps_diluted),
            bps: provNum(rec.bps),
            ocfps: provNum(rec.ocfps),
            roe: provNum(rec.roe),
            roeDiluted: provNum(rec.roe_diluted),
            roa: provNum(rec.roa),
            grossMargin: provNum(rec.gross_margin),
            netMargin: provNum(rec.net_margin),
            revenueYoY: provNum(rec.revenue_yoy),
            netIncomeYoY: provNum(rec.net_income_yoy),
            debtToAssetRatio: provNum(rec.debt_to_asset_ratio),
            inventoryTurnover: provNum(rec.inventory_turnover),
            operatingCashToRevenue: provNum(rec.operating_cash_to_revenue),
          },
          warnings: ["period-end-" + String(rec.period_end)],
        };
      }
      throw mktErr("unsupported", "tickflow: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "tickflow", cap), key);
    }
  }

  return {
    id: "tickflow",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}

/* ---------- twelvedata：全球股票/ETF/外汇/加密（用户自备 key，Authorization: apikey 头） ---------- */

function mktTwelveDataCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.twelvedata) { byId[ins.id] = ins; ids.push(ins.id); }
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.twelvedata ? ins.providerSymbols.twelvedata : null;
  }

  const manifest = {
    id: "twelvedata",
    version: "2026.12",
    authType: "header_apikey",
    priority: null,
    attribution: "Twelve Data",
    admission: "BLOCKED",   // 与登记表 01-admission.cjs 一致（未做线上实测，未准入）；准入门只看登记表，这里是防误导的元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 512 * 1024 } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
    ],
  };

  /* 业务错误识别（body.status === "error"）：code 401 → auth、429 → rate_limit（缺省冻结
   * 一档，retryAt 由本地时钟 + rateLimitDefaultMs），其余 → invalid_data。 */
  function provTdCheckBiz(body, nowMs) {
    if (body && typeof body === "object" && body.status === "error") {
      const code = provNum(body.code);
      if (code === 401) throw mktErr("auth", "twelvedata: unauthorized");
      if (code === 429) {
        const e = mktErr("rate_limit", "twelvedata: rate limited");
        e.retryAfterMs = MKT_LIMITS.rateLimitDefaultMs;
        e.retryAt = nowMs + MKT_LIMITS.rateLimitDefaultMs;
        throw e;
      }
      throw mktErr("invalid_data", "twelvedata: " + (body.message != null ? mktScrubText(body.message) : "error"));
    }
  }

  /* symbol_search 行归一：保留 exchange/mic_code/timezone/type/country/currency——同名 ticker
   * 在不同交易所是不同标的，绝不混为一谈；缺 symbol 的行丢弃。 */
  function provTdSearchItems(rows) {
    const items = [];
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const sym = provLicStr(o.symbol);
      if (sym == null || sym === "") continue;
      items.push({
        symbol: sym,
        name: provLicStr(o.instrument_name),
        exchange: provLicStr(o.exchange),
        micCode: provLicStr(o.mic_code),
        exchangeTimezone: provLicStr(o.exchange_timezone),
        instrumentType: provLicStr(o.instrument_type),
        country: provLicStr(o.country),
        currency: provLicStr(o.currency),
        providerId: "twelvedata",
      });
    }
    return items;
  }

  function provTdQuote(id, body, nowMs) {
    const o = body == null ? {} : body;
    const price = provNum(o.close);
    if (price == null) throw mktErr("unavailable", "twelvedata quote: empty", { detail: "empty-quote" });
    const ts = provLicInstantMs(o.datetime);   // 裸本地时刻串不可解 → null（不猜时区）
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    const q = provQuote({
      instrumentId: id,
      name: provLicStr(o.name),
      price,
      change: provNum(o.change),
      changePercent: provNum(o.percent_change),
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: provNum(o.previous_close),
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
    /* is_market_open：契约 Quote 没有这个字段，服务层归一会剥掉；此处保留仅供诊断 */
    q.isMarketOpen = o.is_market_open === true ? true : o.is_market_open === false ? false : null;
    return q;
  }

  function provTdBars(rows, adjust) {
    /* time_series 的 values[] 是降序；provBars 自带升序去重，直接喂即可。 */
    const bars = provBars(rows, (r) => {
      const o = r == null ? {} : r;
      const d = provLicStr(o.datetime);
      return d != null && /^\d{4}-\d{2}-\d{2}/.test(d) ? [d.slice(0, 10), o.open, o.high, o.low, o.close, o.volume] : null;
    }, 1);
    if (!bars.length) throw mktErr("unavailable", "twelvedata time_series: empty", { detail: "empty-series" });
    return adjust === "none" ? bars : bars.map((b) => Object.assign({}, b, { adjustment: adjust }));
  }

  /* 财报日历行 → CalendarEvent：只有交易日（date）与盘前/盘后语义，无精确时刻与确定时区——
   * scheduledAt 取该日 UTC 零点作日期标记，timezone 记 null，不猜。 */
  function provTdEvents(rows, nowMs, s1, s2) {
    const events = [];
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const dateStr = provLicStr(o.date);
      if (dateStr == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
      if (dateStr < s1 || dateStr > s2) continue;
      const ticker = provLicStr(o.ticker) != null ? provLicStr(o.ticker) : provLicStr(o.symbol);
      if (ticker == null || ticker === "") continue;
      const name = provLicStr(o.name);
      const scheduledAt = Date.UTC(Number(dateStr.slice(0, 4)), Number(dateStr.slice(5, 7)) - 1, Number(dateStr.slice(8, 10)));
      const actual = o.eps_actual != null ? String(o.eps_actual) : null;
      events.push({
        id: "twelvedata:" + provStableHash(dateStr + "|" + ticker + "|" + (o.exchange == null ? "" : String(o.exchange))),
        sourceId: "twelvedata",
        scheduledAt,
        timezone: null,
        title: name != null && name !== "" && name !== ticker ? name + " (" + ticker + ")" : ticker,
        importance: null,            // 上游无重要性口径：不猜
        actual,
        forecast: o.eps_estimate != null ? String(o.eps_estimate) : null,
        previous: o.eps_prior != null ? String(o.eps_prior) : null,
        unit: null,
        status: actual != null ? "released" : (scheduledAt > nowMs ? "scheduled" : "awaiting"),
        affect: null,
        updatedAt: null,
      });
    }
    events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return events;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "twelvedata");
    /* 凭据只走 Authorization 头：apikey 进查询串会落进 URL 日志/代理日志（泄密面） */
    const headers = { "Authorization": "apikey " + key };
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword) : "";
        const limit = params.limit != null ? params.limit : 20;
        const url = PROV_TD_URL + "/symbol_search?symbol=" + encodeURIComponent(kw) + "&outputsize=" + String(limit);
        const body = await provLicFetchJson(url, headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.data) ? body.data : [];
        /* symbol_search 无翻页游标：一次 outputsize 到顶，hasMore 恒 false */
        return { items: provTdSearchItems(rows), hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const body = await provLicFetchJson(PROV_TD_URL + "/quote?symbol=" + encodeURIComponent(sym), headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const q = provTdQuote(id, body, nowMs);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const params = request.params || {};
        const limit = params.limit != null ? params.limit : 120;   // core 已校验 1..320
        const adjust = PROV_TF_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        /* 目录 adjust 词汇 → TD 原生 adjusted 布尔：TD 只有有/无调整两档，forward/backward
         * 都走 adjusted=true，bars.adjustment 记录请求口径 */
        const adjusted = adjust === "none" ? "false" : "true";
        const url = PROV_TD_URL + "/time_series?symbol=" + encodeURIComponent(sym) +
          "&interval=1day&outputsize=" + String(limit) + "&adjusted=" + adjusted;
        const body = await provLicFetchJson(url, headers, 512 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.values) ? body.values : [];
        const bars = provTdBars(rows, adjust);
        const bad = provCheckOhlcSeries(bars, nowMs);
        if (bad) throw bad;
        return { bars, providerTimestamp: bars[bars.length - 1].timestamp };
      }
      if (cap === "calendar.economic") {
        const params = request.params || {};
        let s1;
        let s2;
        if (params.range === "tomorrow") { s1 = provLicUtcDate(nowMs + PROV_TD_MS_DAY); s2 = s1; }
        else if (params.range === "week") { s1 = provLicUtcDate(nowMs); s2 = provLicUtcDate(nowMs + 6 * PROV_TD_MS_DAY); }
        else { s1 = provLicUtcDate(nowMs); s2 = s1; }   // today 与缺省
        const url = PROV_TD_URL + "/earnings_calendar?start_date=" + s1 + "&end_date=" + s2;
        const body = await provLicFetchJson(url, headers, 512 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.earnings_calendar) ? body.earnings_calendar : [];
        const events = provTdEvents(rows, nowMs, s1, s2);
        return { events, providerTimestamp: nowMs };
      }
      throw mktErr("unsupported", "twelvedata: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "twelvedata", cap), key);
    }
  }

  return {
    id: "twelvedata",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}

/* ---------- finnhub：美股搜索/报价/新闻/基本面/交易所日历（用户自备 X-Finnhub-Token）----------
 * 契约依据＝官方文档页内嵌的 Swagger 2.0（Finnhub API 1.0.0，2026-12-09 取回，存运行现场
 * s2/wire-samples/docs/finnhub-swagger-extracted.json）：
 *  - GET /quote?symbol=               → {c,d,dp,h,l,o,pc}（现行接口另带 t＝UNIX 秒；规范未列，缺失时时间记 null）
 *  - GET /stock/metric?symbol=&metric=all → {metric:{…},metricType,series,symbol}
 *  - GET /stock/market-status?exchange=US → {exchange,holiday,isOpen,session,t,timezone}（session: pre-market/regular/…）
 *  - GET /stock/market-holiday?exchange=US → {data:[{atDate,eventName,tradingHour?}],exchange,timezone}
 *  - GET /news?category=general | /company-news?symbol=&from=&to= → [{id,datetime(秒),headline,summary,url,category,source,…}]
 *  - GET /search?q=                   → {count,result:[{symbol,displaySymbol,description,type,…}]}
 * 鉴权：X-Finnhub-Token 头（规范：URL token 参数或该请求头；本适配器只走请求头，不进 URL）。
 * free 档边界：premium-only 的 chart.ohlc（candles）与 calendar.economic（经济日历）绝不声明。 */

function mktFinnhubCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const ids = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.finnhub) { byId[ins.id] = ins; ids.push(ins.id); }
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.finnhub ? ins.providerSymbols.finnhub : null;
  }

  const manifest = {
    id: "finnhub",
    version: "2026.12",
    authType: "header_token",
    priority: 8,
    attribution: "Finnhub",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "fundamental.snapshot", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "calendar.trading", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 128 * 1024 } },
      /* premium-only：chart.ohlc（/stock/candle）与 calendar.economic 不声明（free 403） */
    ],
  };

  /* 上游新闻行 → NewsItem（feed 与 search 共用）。 */
  function provFhNewsItem(o, isSearch) {
    const idv = o.id != null ? String(o.id) : "";
    const ts = provNum(o.datetime);
    return {
      id: "finnhub:" + (idv !== "" ? idv : provStableHash((o.datetime == null ? "" : String(o.datetime)) + "|" + (o.headline == null ? "" : String(o.headline)))),
      providerId: "finnhub",
      publishedAt: ts != null && ts > 0 ? Math.floor(ts * 1000) : null,   // 秒 → ms
      title: provLicStr(o.headline),
      summary: provLicStr(o.summary),
      url: provLicStr(o.url),
      importance: null,
      tags: isSearch ? ["search"] : [],
    };
  }

  function provFhLatestTs(items) {
    let latest = null;
    for (const it of items) {
      if (it.publishedAt != null && (latest == null || it.publishedAt > latest)) latest = it.publishedAt;
    }
    return latest;
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "finnhub");
    const headers = { "X-Finnhub-Token": key };
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   // 纯空白不算关键词（否则空查询照常出网）
        if (!kw) throw mktErr("invalid_data", "finnhub search: empty keyword");
        const url = PROV_FH_URL + "/api/v1/search?q=" + encodeURIComponent(kw);
        const body = await provLicFetchJson(url, headers, 256 * 1024, "finnhub", cap, call, key);
        const rows = body && Array.isArray(body.result) ? body.result : [];
        const limit = params.limit != null ? Math.max(1, Math.min(50, Math.floor(Number(params.limit) || 20))) : 20;
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const sym = provLicStr(o.symbol);
          if (sym == null || sym === "") continue;
          items.push({
            symbol: sym,
            name: provLicStr(o.description),
            displaySymbol: provLicStr(o.displaySymbol),
            type: provLicStr(o.type),
            micCode: provLicStr(o.mic),
            figi: provLicStr(o.figi),
            providerId: "finnhub",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: rows.length > limit, providerTimestamp: nowMs };   // 以「上游行数超过单页上限」判还有没有，不把被丢弃的坏行算进去
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "finnhub: no symbol for instrument");
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/quote?symbol=" + encodeURIComponent(sym), headers, 64 * 1024, "finnhub", cap, call, key);
        const o = body == null ? {} : body;
        const price = provNum(o.c);
        const tsSec = provNum(o.t);
        /* 上游约定：c 为 0 表示无数据（退市/无覆盖），按 unavailable 而非伪造报价；t 为 0 同样视为无数据 */
        if (price == null || price === 0 || tsSec === 0) {
          throw mktErr("unavailable", "finnhub quote: no data", { detail: "empty-quote" });
        }
        /* 规范的 Quote 没有 t 字段：现行接口带（UNIX 秒）；缺失则时间记 null（新鲜度 unknown），不拿本地时间冒充 */
        const ts = tsSec != null ? Math.floor(tsSec * 1000) : null;
        const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
        if (bad) throw bad;
        return {
          quotes: [provQuote({
            instrumentId: id,
            name: null,
            price,
            change: provNum(o.d),
            changePercent: provNum(o.dp),
            open: provNum(o.o),
            high: provNum(o.h),
            low: provNum(o.l),
            previousClose: provNum(o.pc),
            volume: null,               // /quote 无成交量字段：null，不用别的字段凑
            providerTimestamp: ts,
          })],
          providerTimestamp: ts,
        };
      }
      if (cap === "news.feed") {
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/news?category=general", headers, 1024 * 1024, "finnhub", cap, call, key);
        const rows = Array.isArray(body) ? body : [];
        const limit = request.params && request.params.limit != null ? request.params.limit : 20;
        const items = [];
        for (const r of rows) {
          items.push(provFhNewsItem(r == null ? {} : r, false));
          if (items.length >= limit) break;
        }
        return { items, cursor: null, hasMore: false, providerTimestamp: provFhLatestTs(items) };
      }
      if (cap === "news.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   // 纯空白不算关键词（否则空查询照常出网）
        if (!kw) throw mktErr("invalid_data", "finnhub search: empty keyword");
        const span = params.range === "24h" ? PROV_TD_MS_DAY : 7 * PROV_TD_MS_DAY;
        const to = provLicUtcDate(nowMs);
        const from = provLicUtcDate(nowMs - span);
        /* 有品种映射走 company-news（from/to 窗口）；无品种对 general news 做有界关键词过滤 */
        const sym = request.instrumentId != null ? symbolFor(request.instrumentId) : null;
        const url = sym != null
          ? PROV_FH_URL + "/api/v1/company-news?symbol=" + encodeURIComponent(sym) + "&from=" + from + "&to=" + to
          : PROV_FH_URL + "/api/v1/news?category=general";
        const body = await provLicFetchJson(url, headers, 1024 * 1024, "finnhub", cap, call, key);
        const rows = Array.isArray(body) ? body : [];
        const needle = kw.toLowerCase();
        const limit = params.limit != null ? params.limit : 20;
        const items = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const hay = (provLicStr(o.headline) == null ? "" : provLicStr(o.headline) + " ") + (provLicStr(o.summary) == null ? "" : provLicStr(o.summary));
          if (hay.toLowerCase().indexOf(needle) < 0) continue;
          items.push(provFhNewsItem(o, true));
          if (items.length >= limit) break;
        }
        return { items, cursor: null, hasMore: false, providerTimestamp: provFhLatestTs(items) };
      }
      if (cap === "fundamental.snapshot") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins || !ins.providerSymbols.finnhub) throw mktErr("unsupported", "finnhub: no symbol for instrument");
        const sym = ins.providerSymbols.finnhub;
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/metric?symbol=" + encodeURIComponent(sym) + "&metric=all", headers, 256 * 1024, "finnhub", cap, call, key);
        const m = body && typeof body.metric === "object" && body.metric ? body.metric : null;
        if (!m) throw mktErr("unavailable", "finnhub metric: empty", { detail: "empty-metric" });
        const pe = provNum(m.peBasicExclExtraTTM);
        return {
          instrumentId: id,
          asOf: nowMs,
          period: "TTM",
          currency: ins.currency != null ? String(ins.currency) : null,
          source: "finnhub",
          metrics: {
            marketCapitalization: provNum(m.marketCapitalization),
            peBasicExclExtraTTM: pe,
            /* 非正 PE 明确口径（peNegative: true），绝不伪造正 PE */
            peNegative: pe != null && pe <= 0 ? true : null,
            pbAnnual: provNum(m.pbAnnual),
            pbQuarterly: provNum(m.pbQuarterly),
            epsTTM: provNum(m.epsTTM),
            dividendYieldIndicatedAnnual: provNum(m.dividendYieldIndicatedAnnual),
            "52WeekHigh": provNum(m["52WeekHigh"]),
            "52WeekLow": provNum(m["52WeekLow"]),
            beta: provNum(m.beta),
          },
        };
      }
      if (cap === "calendar.trading") {
        const exchange = request.params && typeof request.params.exchange === "string" && request.params.exchange
          ? String(request.params.exchange).toUpperCase() : "US";
        const status = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/market-status?exchange=" + encodeURIComponent(exchange), headers, 128 * 1024, "finnhub", cap, call, key);
        const holidays = await provLicFetchJson(PROV_FH_URL + "/api/v1/stock/market-holiday?exchange=" + encodeURIComponent(exchange), headers, 128 * 1024, "finnhub", cap, call, key);
        const st = status == null ? {} : status;
        /* 规范：t＝当前时间戳（UNIX 秒） */
        const serverSec = provNum(st.t);
        const serverMs = serverSec != null && serverSec > 0 ? Math.floor(serverSec * 1000) : null;
        const session = provLicStr(st.session);
        /* 开闭市：规范字段 isOpen（布尔）；缺席不按 session 字符串猜 */
        const isOpen = st.isOpen === true ? true : st.isOpen === false ? false : null;
        /* 规范：{data:[{atDate,eventName,tradingHour?}],exchange,timezone} */
        const rows = Array.isArray(holidays && holidays.data) ? holidays.data : [];
        const days = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const dateStr = provLicStr(o.atDate);
          if (dateStr == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
          days.push({
            name: provLicStr(o.eventName),
            date: dateStr,
            tradingHour: provLicStr(o.tradingHour),          // 半日市/部分休市时上游给出交易时段
          });
        }
        return {
          status: {
            exchange: provLicStr(st.exchange) != null ? provLicStr(st.exchange) : exchange,
            holiday: provLicStr(st.holiday),
            timezone: provLicStr(st.timezone),
            session,
            isOpen,
            serverTime: serverMs,
          },
          holidays: days,
          providerTimestamp: serverMs != null ? serverMs : nowMs,
        };
      }
      throw mktErr("unsupported", "finnhub: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "finnhub", cap), key);
    }
  }

  return {
    id: "finnhub",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/12-builtin-calendar.cjs —— 内置央行会议日程源（零网络）。
 * 金十（上游 MCP-only）退役后，免 key 的官方经济日历缺口由本源兜底：只收录官方页面公布、且逐日核对过的
 * 央行议息日程，不出网、不抓取、不猜。核对记录（2026-12-09，均为官方页面直接取回）：
 *  - FOMC：federalreserve.gov/monetarypolicy/fomccalendars.htm（2026/2027 会议日；决议日＝两日会议第二天；
 *    带 * 的会议配套经济预测摘要 SEP；官方注明「每次会议日期在此前一次会议上确认前均为暂定」）
 *  - ECB：ecb.europa.eu/press/calendars/mgcgc/html/index.en.html（2026/2027 货币政策会议；决议日＝第二天）
 *  日期均已逐日核对；时刻则三家央行页面都没有列：FOMC 声明 14:00 美东、ECB 决议 14:15 / 新闻发布会 14:45
 *  中欧时间为各央行一贯安排，非取自所核对页面 → 这些事件 timeVerified:false（界面须标注「时刻为惯例」）。
 *  - BoE：bankofengland.co.uk/monetary-policy/upcoming-mpc-dates（2026/2027 公布日；官方页未列时刻，
 *    12:00 伦敦为央行惯例公布时间 → timeVerified:false）
 *  - BoJ：boj.or.jp/en/mopo/mpmsche_minu/index.htm（2026/2027 议息会议日及展望报告/意见摘要/纪要公布日；
 *    决议时刻不固定 → 全天事件；意见摘要与纪要 08:50、展望报告全文 14:00 为官方页所列）
 * 日程源没有公布值：actual/forecast/previous 恒 null；到点后 status="awaiting"，绝不伪造公布结果。
 * 覆盖截止日 MKT_BUILTIN_CAL_COVERAGE（含当日）；之外的日期不编造事件。 */
"use strict";

const MKT_BUILTIN_CAL_SOURCE = "builtin-calendar";
const MKT_BUILTIN_CAL_COVERAGE = "2027-12-31";   // 最后一个已收录事件所在日（当地日期）
const MKT_BUILTIN_CAL_MAX_EVENTS = 400;

/* 日程表：at＝[Y, M(1-12), D, hh, mm]，tz 为 IANA 时区；allDay 行 at 只取日期。 */
const MKT_BUILTIN_CAL_ROWS = [
  /* ---- FOMC 利率决议（14:00 America/New_York） ---- */
  { id: "fomc:2026-01-28", at: [2026, 1, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-03-18", at: [2026, 3, 18, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-04-29", at: [2026, 4, 29, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-06-17", at: [2026, 6, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-07-29", at: [2026, 7, 29, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-09-16", at: [2026, 9, 16, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2026-10-28", at: [2026, 10, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议", en: "FOMC Rate Decision", sep: false },
  { id: "fomc:2026-12-09", at: [2026, 12, 9, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（含经济预测摘要）", en: "FOMC Rate Decision (with SEP)", sep: true },
  { id: "fomc:2027-01-27", at: [2027, 1, 27, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-03-17", at: [2027, 3, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-04-28", at: [2027, 4, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-06-09", at: [2027, 6, 9, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-07-28", at: [2027, 7, 28, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-09-15", at: [2027, 9, 15, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-10-27", at: [2027, 10, 27, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },
  { id: "fomc:2027-11-17", at: [2027, 11, 17, 14, 0], tz: "America/New_York", country: "US", currency: "USD", imp: 5, zh: "美联储 FOMC 利率决议（暂定）", en: "FOMC Rate Decision (tentative)", sep: false },

  /* ---- 欧洲央行利率决议（14:15）与新闻发布会（14:45），Europe/Berlin ---- */
  { id: "ecb:2026-12-17", at: [2026, 12, 17, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2026-12-17", at: [2026, 12, 17, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-02-04", at: [2027, 2, 4, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-02-04", at: [2027, 2, 4, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-03-18", at: [2027, 3, 18, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-03-18", at: [2027, 3, 18, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-04-29", at: [2027, 4, 29, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-04-29", at: [2027, 4, 29, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-06-10", at: [2027, 6, 10, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-06-10", at: [2027, 6, 10, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-07-22", at: [2027, 7, 22, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-07-22", at: [2027, 7, 22, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-09-09", at: [2027, 9, 9, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-09-09", at: [2027, 9, 9, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-10-28", at: [2027, 10, 28, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-10-28", at: [2027, 10, 28, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },
  { id: "ecb:2027-12-16", at: [2027, 12, 16, 14, 15], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 5, zh: "欧洲央行利率决议", en: "ECB Rate Decision", note: "official-page-lists-no-time" },
  { id: "ecb-pc:2027-12-16", at: [2027, 12, 16, 14, 45], tz: "Europe/Berlin", country: "EU", currency: "EUR", imp: 4, zh: "欧洲央行行长新闻发布会", en: "ECB Press Conference", note: "official-page-lists-no-time" },

  /* ---- 英国央行 Bank Rate 决议（公布日；时刻为惯例 12:00 伦敦，官方页未列 → timeVerified:false） ---- */
  { id: "boe:2026-12-17", at: [2026, 12, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-02-04", at: [2027, 2, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-03-18", at: [2027, 3, 18, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-04-29", at: [2027, 4, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-06-17", at: [2027, 6, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-07-29", at: [2027, 7, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-09-16", at: [2027, 9, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-11-04", at: [2027, 11, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-12-16", at: [2027, 12, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },

  /* ---- 日本央行议息会议（决议日全天事件，时刻不固定） ---- */
  { id: "boj:2026-12-18", at: [2026, 12, 18, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2026-12-28", at: [2026, 12, 28, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-01-27", at: [2027, 1, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-01-22", at: [2027, 1, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-01-22", at: [2027, 1, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-02-01", at: [2027, 2, 1, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-03-24", at: [2027, 3, 24, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-03-18", at: [2027, 3, 18, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-03-29", at: [2027, 3, 29, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-05-07", at: [2027, 5, 7, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-04-28", at: [2027, 4, 28, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-04-28", at: [2027, 4, 28, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-05-12", at: [2027, 5, 12, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-06-16", at: [2027, 6, 16, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-06-11", at: [2027, 6, 11, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-06-21", at: [2027, 6, 21, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-07-27", at: [2027, 7, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-07-22", at: [2027, 7, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-07-22", at: [2027, 7, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-07-30", at: [2027, 7, 30, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-09-28", at: [2027, 9, 28, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-09-22", at: [2027, 9, 22, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-10-01", at: [2027, 10, 1, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-11-04", at: [2027, 11, 4, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-10-29", at: [2027, 10, 29, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-or:2027-10-29", at: [2027, 10, 29, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 4, zh: "日本央行经济·物价形势展望（展望报告）", en: "BoJ Outlook for Economic Activity and Prices", allDay: true },
  { id: "boj-so:2027-11-09", at: [2027, 11, 9, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
  { id: "boj-min:2027-12-22", at: [2027, 12, 22, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行议息会议纪要", en: "BoJ Minutes" },
  { id: "boj:2027-12-17", at: [2027, 12, 17, 0, 0], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 5, zh: "日本央行议息决议", en: "BoJ Policy Decision", allDay: true },
  { id: "boj-so:2027-12-27", at: [2027, 12, 27, 8, 50], tz: "Asia/Tokyo", country: "JP", currency: "JPY", imp: 3, zh: "日本央行政策委员会意见摘要", en: "BoJ Summary of Opinions" },
];

/* 行 → 事件（加载后一次性物化并冻结；墙钟→epoch 由 mktLocalToEpoch 按 IANA 时区精确换算，DST 自动跟随）。 */
function mktBuiltinCalBuild(nowMs) {
  const out = [];
  const seen = Object.create(null);
  for (const r of MKT_BUILTIN_CAL_ROWS) {
    if (!r || !Array.isArray(r.at) || r.at.length < 3 || typeof r.id !== "string" || seen[r.id]) continue;
    seen[r.id] = true;
    const at = r.allDay
      ? mktLocalToEpoch(r.at[0], r.at[1], r.at[2], 0, 0, r.tz)   // 全天事件：当地零点作日期标记
      : mktLocalToEpoch(r.at[0], r.at[1], r.at[2], r.at[3], r.at[4], r.tz);
    if (at == null) continue;
    out.push({
      id: r.id,
      sourceId: MKT_BUILTIN_CAL_SOURCE,
      scheduledAt: at,
      timezone: r.tz,
      allDay: r.allDay === true,
      timeVerified: !(r.allDay === true || r.timeUnverified === true || r.note === "official-page-lists-no-time" ||
        r.id.indexOf("fomc:") === 0),
      country: r.country,
      currency: r.currency,
      title: r.zh,
      titleEn: r.en,
      importance: r.imp,
      actual: null,
      forecast: null,
      previous: null,
      unit: null,
      status: at > nowMs ? "scheduled" : "awaiting",   // 日程源没有公布值：到点后 awaiting，不伪造
      affect: null,
      updatedAt: null,
      scopeNote: "official-schedule-only",
      tentative: r.zh.indexOf("（暂定）") >= 0 ? true : null,
    });
  }
  out.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

function mktBuiltinCalendarCreate() {
  /* 全局能力（instrumentIds: null），不用资产目录；零网络——execute 不触网。 */
  const manifest = {
    id: MKT_BUILTIN_CAL_SOURCE,
    version: "2026.12",
    authType: "none",
    priority: 1,                                   // 零成本且已核对：日历链首位
    attribution: "Official central bank meeting schedules (Federal Reserve, ECB, BoE, BoJ)",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 0 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "calendar.economic") throw mktErr("unsupported", "builtin-calendar: capability not declared");
    const nowMs = call && typeof call.now === "number" && Number.isFinite(call.now) ? call.now : Date.now();
    const all = mktBuiltinCalBuild(nowMs);
    const params = request.params || {};
    const lo = provNum(params.fromMs);
    const hi = provNum(params.toMs);
    let events = all;
    if (lo != null || hi != null) {
      events = all.filter((e) => (lo == null || e.scheduledAt >= lo) && (hi == null || e.scheduledAt < hi));
    } else {
      events = all.filter((e) => e.scheduledAt >= nowMs - 30 * 24 * 3600e3);   // 无窗口：近 30 天起（范围过滤由服务层做）
    }
    if (events.length > MKT_BUILTIN_CAL_MAX_EVENTS) events = events.slice(0, MKT_BUILTIN_CAL_MAX_EVENTS);
    return {
      events,
      providerTimestamp: nowMs,
      warnings: ["official-schedule-no-values"],
      coverage: { through: MKT_BUILTIN_CAL_COVERAGE, sources: 4 },
    };
  }

  return {
    id: MKT_BUILTIN_CAL_SOURCE,
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
/* providers/13-fed-news.cjs —— 美联储理事会官方新闻稿 RSS（公开免 key）。
 * 端点：GET https://www.federalreserve.gov/feeds/press_all.xml（RSS 2.0，官方为订阅/机器消费提供的源，
 * 2026-12-09 实测 20 条，样本见运行现场 s2/wire-samples/frb-press-rss.body）。
 * 权利：美联储理事会是美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；
 * 保留署名「Federal Reserve Board」，条目只存标题/摘要/链接（内存），不转载正文。
 * 类别取舍：Monetary Policy（importance 5）、Other Announcements、Banking and Consumer Regulatory
 * Policy 进资讯流；Orders on Banking Applications 与 Enforcement Actions（个案审批/处罚）不进。
 * 无游标无翻页（单页即全部）：hasMore 恒 false。文本一律按不可信数据处理（调用方 textContent 渲染）。 */
"use strict";

const PROV_FEDNEWS_URL = "https://www.federalreserve.gov/feeds/press_all.xml";
const PROV_FEDNEWS_BODY_BYTES = 1024 * 1024;
const PROV_FEDNEWS_MAX_ITEMS = 50;
const PROV_FEDNEWS_SOURCE = "fednews";
const PROV_FEDNEWS_SKIP_CATEGORIES = ["Orders on Banking Applications", "Enforcement Actions"];

/* RSS 2.0 字段取值：<tag>text</tag> 或 <tag><![CDATA[text]]></tag>；XML 实体最小还原。 */
function provFedField(block, tag) {
  const m = new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">", "i").exec(block);
  if (!m) return null;
  let v = m[1];
  const c = /^<!\[CDATA\[([\s\S]*)\]\]>$/m.exec(v.trim());
  if (c) v = c[1];
  return v
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .trim();
}

/* RSS 文本 → 条目数组 [{title, link, guid, description, category, pubDateMs}]；解析不了的行丢弃，不猜时间。 */
function provFedParseRss(text) {
  const src = String(text == null ? "" : text).replace(/^\uFEFF/, "");
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(src)) != null) {
    const block = m[1];
    const guid = provFedField(block, "guid");
    const link = provFedField(block, "link");
    const title = provFedField(block, "title");
    const rawDate = provFedField(block, "pubDate");
    const ts = rawDate != null ? Date.parse(rawDate) : NaN;
    if (!title || !link || !Number.isFinite(ts)) continue;
    items.push({
      title,
      link,
      guid: guid || link,
      description: provFedField(block, "description"),
      category: provFedField(block, "category"),
      pubDateMs: Math.floor(ts),
    });
  }
  return items;
}

function mktFedNewsCreate() {
  /* 全局能力（instrumentIds: null），不用资产目录；参数仅为注册表统一签名保留。 */
  const manifest = {
    id: PROV_FEDNEWS_SOURCE,
    version: "2026.12",
    authType: "none",
    priority: 6,
    attribution: "Federal Reserve Board (press releases)",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: PROV_FEDNEWS_BODY_BYTES } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "news.feed") throw mktErr("unsupported", "fednews: capability not declared");
    const nowMs = call && typeof call.now === "number" && Number.isFinite(call.now) ? call.now : Date.now();
    let res;
    try {
      res = await call.transport.fetch(PROV_FEDNEWS_URL, { method: "GET", limitBytes: PROV_FEDNEWS_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, PROV_FEDNEWS_SOURCE, "news.feed"); }
    const parsed = provFedParseRss(provDecodeUtf8(res.bytes));
    if (!parsed.length) throw mktErr("parse", "fednews: rss has no parsable items");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(50, Math.floor(request.params.limit))) : 20;
    const items = [];
    let latest = null;
    for (const it of parsed) {
      if (PROV_FEDNEWS_SKIP_CATEGORIES.indexOf(it.category) >= 0) continue;
      /* 时间守卫：发布时间在未来（超过容忍）或离谱久远 → 丢该条，不伪造 */
      if (it.pubDateMs > nowMs + MKT_LIMITS.futureSkewMs) continue;
      const categorySlug = it.category == null ? null : it.category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      items.push({
        id: PROV_FEDNEWS_SOURCE + ":" + provStableHash(it.guid),
        providerId: PROV_FEDNEWS_SOURCE,
        publishedAt: it.pubDateMs,
        title: it.title,
        summary: it.description && it.description !== it.title ? it.description : null,
        url: it.link,
        importance: it.category === "Monetary Policy" ? 5 : null,   // 只有官方类别明确对应的高影响才评级，其余不猜
        tags: ["official"].concat(categorySlug ? [categorySlug] : []),
      });
      if (latest == null || it.pubDateMs > latest) latest = it.pubDateMs;
      if (items.length >= limit) break;
    }
    if (!items.length) throw mktErr("unavailable", "fednews: no items after filtering", { detail: "empty-feed" });
    return { items, cursor: null, hasMore: false, providerTimestamp: latest, warnings: ["official-press-releases"] };
  }

  return {
    id: PROV_FEDNEWS_SOURCE,
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
/* providers/14-ustreasury.cjs —— 美国财政部「国债票面收益率曲线」适配器（免 Key，V4 宏观观察）。
 * 数据：美国财政部官方「Daily Treasury Par Yield Curve Rates」CSV（home.treasury.gov，CloudFront 分发）。
 * 每个自然年度一个文件，按观察日降序给全年全部期限的票面收益率（单位 %）；同一行各期限是同一观察日
 * （Macro Lens「国债收益率曲线：同观察日、期限一致」靠的就是这一行）。美国联邦政府职务作品，依 17 U.S.C. §105
 * 不受美国版权保护（公有领域）。
 * 一个文件覆盖全部期限：quote.batch 一次请求带全批次；quote.latest / chart.ohlc / macro.series 共用同一份
 * 年度文件（适配器内 60 秒已完成结果备忘，只省重复取同一文件，不跨取消链共享在途请求，不落盘）。
 * 跨年补取：本年度有效行不足 limit 条时再取上一年度，最多 2 个年度文件；仍不足按实际条数返回并标
 * observation-limit-capped（不补造）。
 * 与 FRED 的关系：财政部票面收益率与 FRED 的 DGS 恒定期限序列是同一观测量——2025/2026 两个年度文件与
 * FRED 样本在全部重叠观察日逐值相等（DGS10 45/45、DGS2 233/233、DGS30 233/233；10Y−2Y 同行相减与 T10Y2Y
 * 234/234，样本见运行现场 s2/wire-samples/probe/ust-fred-compare.json），所以两者挂在同一资产上互为来源。
 * 利差资产（"10 Yr-2 Yr"）由同一观察日两列相减、四舍五入到 2 位（FRED 口径），标 derived-spread。
 * 观测值不是价格：收益率单位 %，open=high=low=close=观测值、volume null，绝不冒充债券价格；无 vintage /
 * 修订信息（releaseDate null）。时间戳是观察日的 UTC 零点，只表示日期，不是交易时刻。
 * 宏观数据严禁持久化存档（cachePolicy 双 false）。 */
"use strict";

const PROV_UST_BASE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";
const PROV_UST_BODY_BYTES = 512 * 1024;
const PROV_UST_MEMO_MS = 60 * 1000;
const PROV_UST_MAX_YEARS = 2;
const PROV_UST_CELL_MAX = 64;
const PROV_UST_COLS_MAX = 64;
const PROV_UST_ROWS_MAX = 400;     // 一个年度文件最多 366 个观察日
const PROV_UST_ATTRIBUTION = "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates (public domain, 17 U.S.C. \u00a7105)";
/* 已核对的列名：2025、2026 两个年度文件表头逐字核对（s2/wire-samples/probe/treasury-yield-2025.body /
 * treasury-yield-2026.body）。目录里的 providerSymbols.ustreasury 只能是其中一个列名，或 "列A-列B" 的利差。 */
const PROV_UST_COLUMNS = [
  "1 Mo", "1.5 Month", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr",
];

/* RFC 4180 子集：双引号包裹、"" 转义引号、CRLF/LF 行尾；行数、列数、单元格长度都有上限（畸形输入不放大内存）。 */
function ustParseCsv(text) {
  const s = String(text == null ? "" : text);
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const pushRow = () => {
    if (!(row.length === 1 && row[0] === "")) rows.push(row);
    if (rows.length > PROV_UST_ROWS_MAX) throw mktErr("parse", "ustreasury csv: too many rows");
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      if (row.length > PROV_UST_COLS_MAX) throw mktErr("parse", "ustreasury csv: too many columns");
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);                       // 行尾：最后一格入行
      if (row.length > PROV_UST_COLS_MAX) throw mktErr("parse", "ustreasury csv: too many columns");
      pushRow();
      cell = "";
    } else cell += ch;
    if (cell.length > PROV_UST_CELL_MAX) throw mktErr("parse", "ustreasury csv: oversized cell");
  }
  if (cell !== "" || row.length) {          // 末行无换行符（2025 年度文件实测如此）
    row.push(cell);
    pushRow();
  }
  return rows;
}

/* MM/DD/YYYY → UTC 零点 ms；格式不符/假日期（02/30/2026）→ null，绝不滚日。 */
function ustDayTs(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return new Date(ts).toISOString().slice(0, 10) === m[3] + "-" + m[1] + "-" + m[2] ? ts : null;
}

function ustIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* 收益率单元格：带符号的十进制数（最多 4 位小数）；空、"N/A"、其它文本 → null（不猜）。 */
function ustValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^-?\d{1,3}(\.\d{1,4})?$/.test(s)) return null;
  return Number(s);
}

/* 年度文件 → { rows: 升序 [{date, timestamp, values:{列名: number|null}}] }。表头须含 Date 列与至少一个已核对
 * 期限列；日期坏行、重复日期、未来观察日一律丢弃。 */
function ustParseYear(text, nowMs) {
  const grid = ustParseCsv(text);
  if (grid.length < 2) throw mktErr("parse", "ustreasury csv: empty payload");
  const head = grid[0].map((c) => c.trim());
  const dateCol = head.indexOf("Date");
  if (dateCol < 0) throw mktErr("parse", "ustreasury csv: unexpected header");
  const cols = [];
  for (let i = 0; i < head.length; i++) {
    if (i !== dateCol && PROV_UST_COLUMNS.indexOf(head[i]) >= 0) cols.push({ name: head[i], idx: i });
  }
  if (!cols.length) throw mktErr("parse", "ustreasury csv: no tenor columns");
  const out = [];
  const seen = Object.create(null);
  for (let r = 1; r < grid.length; r++) {
    const cells = grid[r];
    const ts = ustDayTs(cells[dateCol]);
    if (ts == null || ts > nowMs || seen[ts]) continue;
    seen[ts] = true;
    const values = Object.create(null);
    for (const c of cols) values[c.name] = ustValue(cells[c.idx]);
    out.push({ date: ustIsoDay(ts), timestamp: ts, values });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return { rows: out };
}

function mktUstreasuryCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       // instrumentId → { ins, spec }
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.ustreasury) continue;
    const sym = String(ins.providerSymbols.ustreasury);
    const parts = sym.split("-");
    if (parts.length < 1 || parts.length > 2 || parts.length > PROV_UST_COLUMNS.length) continue;
    let ok = true;
    for (const p of parts) if (PROV_UST_COLUMNS.indexOf(p) < 0) ok = false;   // 列名白名单（fail-closed）
    if (!ok) continue;
    byId[ins.id] = { ins, spec: { a: parts[0], b: parts.length === 2 ? parts[1] : null } };
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }
  /* 年度文件已完成结果的短备忘：key = 年份。只用 call.now 判活；适配器实例随登记表重建而重建。 */
  const memo = new Map();

  function entryOf(instrumentId) {
    return mktIsOwn(byId, instrumentId) || null;
  }

  function symbolFor(instrumentId) {
    const e = entryOf(instrumentId);
    return e ? String(e.ins.providerSymbols.ustreasury) : null;
  }

  async function fetchYear(year, call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const key = String(year);
    const hit = memo.get(key);
    if (hit && hit.expiresAt > nowMs) return hit.parsed;
    const url = PROV_UST_BASE + "/" + key + "/all?type=daily_treasury_yield_curve&field_tdr_date_value=" + key + "&page&_format=csv";
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", headers: { Accept: "text/csv,*/*;q=0.8" }, limitBytes: PROV_UST_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, "ustreasury", "macro.series"); }
    const parsed = ustParseYear(provDecodeUtf8(res.bytes), nowMs);
    for (const [k, v] of memo) if (v.expiresAt <= nowMs) memo.delete(k);
    memo.set(key, { expiresAt: nowMs + PROV_UST_MEMO_MS, parsed });
    while (memo.size > PROV_UST_MAX_YEARS + 1) memo.delete(memo.keys().next().value);
    return parsed;
  }

  /* 年度行装载器：按需从当前年度往回取（最多 PROV_UST_MAX_YEARS 个文件），行按观察日升序合并。
   * 当前年度文件取不到（HTTP 错误 / 网络瞬败）且手里一行都没有时退一年再试一次（年初新年度文件尚未
   * 就绪不致整源不可用），并记 skippedYear 供质量警告；上一年度也取不到、或当前年度负载畸形，则如实失败。 */
  function loaderFor(call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const year = new Date(nowMs).getUTCFullYear();
    let rows = [];
    let oldest = year + 1;     // 下一个要取的年度 = oldest − 1
    let skippedYear = null;
    return {
      async ensure(needRows) {
        // 年度预算：[year − MAX_YEARS + 1, year] 共 MAX_YEARS 个文件（MAX_YEARS=2 即今年与去年）
        while (rows.length < needRows && oldest > year - PROV_UST_MAX_YEARS + 1) {
          const y = oldest - 1;
          let file;
          try {
            file = await fetchYear(y, call);
          } catch (e) {
            /* 只有「文件取不到」这一类（HTTP 错误 / 网络瞬败 / 超时）才允许退一年再试；负载畸形（parse）、
             * 取消与其它错误如实抛出——不拿去年的数据掩盖今年的坏响应。 */
            const fetchMiss = e instanceof MarketError && (e.code === "http" || e.code === "network" || e.code === "timeout");
            if (y !== year || skippedYear != null || !fetchMiss) throw e;
            skippedYear = y;
            oldest = y;
            continue;
          }
          /* 合并按观察日去重（已装入的年度在前优先）：不同年度文件正常不重叠，但同一天出现在两个文件里时
           * 观察序列不得出现重复日期（下游 chart.ohlc 会按时间戳去重，macro.series 是原样透传）。 */
          const merged = new Map();
          for (const r of rows) merged.set(r.timestamp, r);
          for (const r of file.rows) if (!merged.has(r.timestamp)) merged.set(r.timestamp, r);
          rows = Array.from(merged.values()).sort((a, b) => a.timestamp - b.timestamp);
          oldest = y;
        }
        return { rows, exhausted: oldest <= year - PROV_UST_MAX_YEARS + 1, skippedYear, year };
      },
    };
  }

  /* 某资产口径的观察值：利差 = 同一观察日两列之差（2 位小数）；任一列缺测 → 该行无值。 */
  function valueOf(row, spec) {
    const a = row.values[spec.a];
    if (spec.b == null) return a == null ? null : a;
    const b = row.values[spec.b];
    if (a == null || b == null) return null;
    return provRound(a - b, 2);
  }

  /* → { obs: 升序且至多 limit 条 [{date, timestamp, value, releaseDate}], capped, skippedYear }
   * 缺测行不占条数：本资产有效观察值不足 limit 时继续往回取年度，取满 2 个年度仍不足 → capped:true。 */
  async function observations(loader, spec, limit) {
    let need = limit;
    for (;;) {
      const st = await loader.ensure(need);
      const obs = [];
      for (const row of st.rows) {
        const v = valueOf(row, spec);
        if (v == null) continue;
        obs.push({ date: row.date, timestamp: row.timestamp, value: v, releaseDate: null });
      }
      /* capped = 年度预算用尽后仍不足 limit（实际条数少于要的条数）；取够了就不算截断 */
      if (obs.length >= limit || st.exhausted) return { obs: obs.slice(-limit), capped: st.exhausted && obs.length < limit, skippedYear: st.skippedYear };
      need = st.rows.length + 1;   // 缺测行占了位：再往回取一个年度
    }
  }

  function baseWarnings(st, spec) {
    const w = ["daily-par-yield"];
    if (spec.b != null) w.push("derived-spread");
    if (st.skippedYear != null) w.push("current-year-unavailable");
    if (st.capped) w.push("observation-limit-capped");
    return w;
  }

  /* 最新两期有效观测：不足两期不成 quote/change。 */
  function latestTwo(obs) {
    if (obs.length < 2) return null;
    return { last: obs[obs.length - 1], prev: obs[obs.length - 2] };
  }

  /* 宏观观察序列：观测值不是价格——price/previousClose 是观测值，change/changePercent 是观测值变化。 */
  function quoteOf(id, e, obs) {
    const two = latestTwo(obs);
    if (!two) return null;
    return provQuote({
      instrumentId: id,
      name: e.ins && e.ins.name ? e.ins.name.zh : null,
      price: two.last.value,
      change: provRound(two.last.value - two.prev.value, 6),
      changePercent: two.prev.value !== 0 ? provRound((two.last.value - two.prev.value) / two.prev.value * 100, 4) : null,
      open: null,
      high: null,
      low: null,
      previousClose: two.prev.value,
      volume: null,
      providerTimestamp: two.last.timestamp,
    });
  }

  async function executeQuote(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, 8);   // 只需最新两期有效观测：多取几期防末期为缺测
    const q = quoteOf(request.instrumentId, e, st.obs);
    if (!q) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    /* 只拒未来时间；陈旧度按频率由服务层判 */
    const bad = provCheckTimestamp(q.providerTimestamp, call.now, null);
    if (bad) throw bad;
    return { quote: q, providerTimestamp: q.providerTimestamp, warnings: ["macro-series-observation"].concat(baseWarnings({ capped: false, skippedYear: st.skippedYear }, e.spec)) };
  }

  /* 批量：一个年度文件覆盖全部期限；某资产有效观测不足两期只丢该项（服务层标 missing）。 */
  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds.slice() : [];
    if (!ids.length || ids.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "ustreasury: batch size out of range");
    const entries = [];
    for (const id of ids) {
      const e = entryOf(id);
      if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
      entries.push(e);
    }
    const loader = loaderFor(call);
    const quotes = [];
    const warnings = ["macro-series-observation", "daily-par-yield"];
    let latest = null;
    let st = null;
    for (const e of entries) {
      st = await observations(loader, e.spec, 8);
      if (e.spec.b != null && warnings.indexOf("derived-spread") < 0) warnings.push("derived-spread");
      const q = quoteOf(e.ins.id, e, st.obs);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (st && st.skippedYear != null && warnings.indexOf("current-year-unavailable") < 0) warnings.push("current-year-unavailable");
    if (!quotes.length) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    if (latest != null) {
      const bad = provCheckTimestamp(latest, call.now, null);
      if (bad) throw bad;
    }
    return { quotes, providerTimestamp: latest, warnings };
  }

  /* 宏观历史日线观察序列：open=high=low=close=观测值、volume null（单利率序列，不冒充市场 OHLC）。 */
  async function executeOhlc(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, limit);
    const bars = provBars(st.obs.map((o) => [o.date, o.value, o.value, o.value, o.value, null]), (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "ustreasury: empty series", { detail: "empty-series" });
    /* 只拒未来时间（观察日序列不按 16 日口径卡死） */
    const bad = provCheckTimestamp(bars[bars.length - 1].timestamp, call.now, null);
    if (bad) throw bad;
    return { bars, providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["macro-observation-series"].concat(baseWarnings(st, e.spec)) };
  }

  async function executeSeries(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(1000, Math.floor(request.params.limit))) : 120;
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, limit);
    const two = latestTwo(st.obs);
    if (!two) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
    const y0 = st.obs[0].date.slice(0, 4);
    const y1 = two.last.date.slice(0, 4);
    return {
      seriesId: String(e.ins.providerSymbols.ustreasury),
      instrumentId: e.ins.id,
      unit: e.ins && e.ins.quoteUnit != null ? e.ins.quoteUnit : null,
      frequency: "daily",
      observations: st.obs,
      latest: two.last.value,
      previous: two.prev.value,
      change: provRound(two.last.value - two.prev.value, 6),
      observationDate: two.last.date,
      yearsCovered: y0 === y1 ? y0 : y0 + "-" + y1,
      warnings: baseWarnings(st, e.spec),
      attribution: PROV_UST_ATTRIBUTION,
      providerTimestamp: two.last.timestamp,
    };
  }

  async function execute(request, call) {
    if (request.capability === "macro.series") return executeSeries(request, call);
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "ustreasury: capability not declared");
  }

  const manifest = {
    id: "ustreasury",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.ustreasury,   // 默认优先级表由主控在 01-admission.cjs 统一集成
    attribution: PROV_UST_ATTRIBUTION,
    admission: "APPROVED",                        // 准入登记（01-admission.cjs）由主控统一集成；此处为 manifest 元数据
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   // 宏观数据严禁持久化存档
    capabilities: [
      { capability: "macro.series", instrumentIds: allIds, quality: "delayed", limits: { maxObservations: 500, maxFiles: PROV_UST_MAX_YEARS, maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "quote.latest", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "delayed", limits: { batchMax: 32, maxBodyBytes: PROV_UST_BODY_BYTES } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "delayed", limits: { maxBars: 320, maxBodyBytes: PROV_UST_BODY_BYTES } },
    ],
  };

  return {
    id: "ustreasury",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* providers/15-hithink.cjs —— 同花顺金融数据（fuyao.aicubes.cn；用户自备 API Key，X-api-key 请求头）。
 * 2026-12-12 随「参考 Financial-API 查缺补漏」接入：此前 A 股个股 / ETF 只有 tickflow 一家声明，且没有任何源能按
 * 名称检索 A 股；本源补上「在线检索任意 A 股 / ETF / 指数（含同花顺板块指数）→ 加为自定义资产 → 报价与带复权日 K」
 * 这条链路，另把 A 股新股日历并入财经日历、A 股栏目快讯并入资讯流。
 * 契约依据＝参考仓库 Hithink-Tech-Org/Financial-API 快照 850d0e7 的 docs/api（接口正文由官方文档源确定性同步）：
 *  - GET /api/meta/tickers/search?q=&asset_type=&limit=      → data:{timestamp,item:[{thscode,ticker,name,exchange,asset_type,currency,list_date,end_date,…}]}
 *  - GET /api/a-share/prices/snapshot?thscodes=a,b           → data:{timestamp,total,item:[{thscode,last_price,price_change,price_change_ratio_pct,
 *                                                                    open_price,high_price,low_price,prev_price,volume,turnover}]}
 *  - GET /api/a-share-index/prices/snapshot?thscodes=a,b     → 同形（必须传 thscodes）
 *  - GET /api/fund/market/snapshot?thscode=a,b               → 同形（参数名是单数 thscode；ETF / LOF）
 *  - GET /api/a-share/prices/historical?thscode=&interval=1d&start=&end=&adjust=   → data:{timestamp,item:[{date_ms,open_price,high_price,
 *                                                                    low_price,close_price,volume,turnover}]}（升序）
 *  - GET /api/a-share-index/prices/historical?thscode=&interval=1d&start=&end=    → 同形；无 adjust（指数无复权语义）
 *  - GET /api/fund/market/historical?thscode=&interval=1d&start=&end=             → 同形；仅 ETF，价格固定前复权
 *  - GET /api/a-share/ipo/calendar-list?market=&status=     → data:{market,status,item:[{thscode,ticker,name,subscription_code,subscription_date,listing_date,issue_price}]}
 *  - GET /api/news/flash/list?tag_id=&seq=                   → data:{items:[{id,seq,title,encoded_url,summary,tags,type,create_time_ms,update_time_ms}]}
 * 信封：HTTP 200 且 code==0 才是业务成功；1xxx 参数 / 2xxx 认证与权限 / 3xxx 标的与数据 / 4001 限流 / 5xxx 服务端。
 * 时间：毫秒 Unix；日期与交易日按 Asia/Shanghai 解释（date_ms 是交易日当地零点，bar 时间戳归一成该日的 UTC 零点）。
 * 口径纪律：
 *  - 快照只有整批一个「数据就绪时间」（data.timestamp＝本批最新上游有效时间），没有逐项时间：逐项都记它；它缺失时记 null
 *    （freshness unknown），不拿本地钟冒充；
 *  - historical 的 adjust 上游缺省是 forward：请求一律显式带 adjust，不复用上游缺省（没指定时取 none，与 tickflow 同口径）；
 *    ETF 历史固定前复权、指数无复权——请求口径兑现不了时 bars.adjustment 记实际口径并带 adjust-forward-only 警告（图例照实显示）；
 *  - 成交量：A 股文档写明是股（目录口径，×1）；ETF 文档没写单位，按示例的量额比推为股（待实测校准）；指数不给——文档字段表
 *    经引用链说「与 A 股快照一致」（即股），但指数示例的量额比隐含的是手（上证综指 321000000 量对 420000000000 额），
 *    两处对不上就不给口径不明的数；
 *  - 端外只有日线：不声明 chart.intraday；周 / 月线多取日线由引擎聚合（时间窗 1805 天，守在 ETF 历史端点 5 个自然年的上限之内）；
 *  - LOF 只有快照没有日线、场外基金只有净值：检索只收 a-share / a-share-index / fund-etf，不把 LOF 冒充 ETF；
 *  - 单次 execute 内串行出网、各跳共用一个请求时限（参考实现按约 5 QPS 给上游设客户端间隔，python/marketdb/providers/rest.py）；
 *    跨 execute 的并发由路由器与调度器决定，未另设客户端间隔。
 * 线上实测（2026-12-12，样本在 wire-samples/probe/hithink-api-*）：无 Key 探测两端点可达（HTTP 200，code 2003 Missing X-api-key）；
 * 用户提供的一枚令牌被数据层拒绝（REST 与 MCP 数据调用均 code 2003 Invalid or revoked API key）——code=0 的数据路径仍未实测，
 * 离线夹具按官方文档示例构造，准入记录标「规范已核、线上待校准」。 */
"use strict";

const PROV_HT_URL = "https://fuyao.aicubes.cn";
const PROV_HT_DAY_MS = 86400e3;
const PROV_HT_FLASH_TAG = 21103;                       // 快讯栏目：A 股（公开六栏目之一）
const PROV_HT_SEARCH_TYPES = "a-share,a-share-index,fund-etf";
const PROV_HT_IPO_MARKETS = ["sh_sz", "bj"];           // 新股日历的市场分组：沪深一组、京市一组
const PROV_HT_IPO_STATUS = ["upcoming", "subscribable", "awaiting_listing"];
const PROV_HT_ADJUSTS = ["none", "forward", "backward"];
/* 单次最多取的日线根数：1050 根 ≈ 4.4 年交易日，对应时间窗 1805 天，守在上游指数 / ETF「近 5 年」之内。 */
const PROV_HT_MAX_DAILY_BARS = 1050;

/* thscode 后缀 → 目录的市场命名空间（ID 第二段）。TI 是同花顺指数／板块：没有对应交易所，市场段记 THS
 * （交易时钟不认识 → 市况如实 unknown），不冒充沪深交易所指数。 */
const PROV_HT_MARKET_OF = Object.create(null);
PROV_HT_MARKET_OF.SH = "SSE";
PROV_HT_MARKET_OF.SZ = "SZSE";
PROV_HT_MARKET_OF.BJ = "BSE";
PROV_HT_MARKET_OF.TI = "THS";

/* 检索结果的 asset_type → 目录资产类型（其余类型没有对应资产类型或没有行情端点：不入目录）。 */
const PROV_HT_TYPE_OF = Object.create(null);
PROV_HT_TYPE_OF["a-share"] = "equity";
PROV_HT_TYPE_OF["a-share-index"] = "index";
PROV_HT_TYPE_OF["fund-etf"] = "etf";

/* 端点族：股票 / 指数 / 场内基金三类资产各有快照与历史端点（字段同形，路径与参数名不同——基金快照的参数名是单数 thscode）。
 * adjust：该族历史端点是否接受 adjust 参数。 */
const PROV_HT_ENDPOINTS = Object.create(null);
PROV_HT_ENDPOINTS.equity = { snapshot: "/api/a-share/prices/snapshot?thscodes=", historical: "/api/a-share/prices/historical", adjust: true };
PROV_HT_ENDPOINTS.etf = { snapshot: "/api/fund/market/snapshot?thscode=", historical: "/api/fund/market/historical", adjust: false };
PROV_HT_ENDPOINTS.index = { snapshot: "/api/a-share-index/prices/snapshot?thscodes=", historical: "/api/a-share-index/prices/historical", adjust: false };

function provHtSuffixOf(thscode) {
  const s = String(thscode == null ? "" : thscode);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

/* 该资产走哪一族端点：只认股票 / ETF / 指数三类（该源没有别的资产类型的端点）。 */
function provHtFamilyOf(ins) {
  return ins && (ins.kind === "equity" || ins.kind === "etf" || ins.kind === "index") ? ins.kind : null;
}

/* date_ms（交易日的 Asia/Shanghai 零点）→ "YYYY-MM-DD"：加 8 小时后取 UTC 日，落在当地 [00:00, 24:00) 内的时刻都归回当天。 */
function provHtShanghaiDate(ms) {
  return ms == null ? null : new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
}

/* 数值参数夹取：非有限数回缺省值。 */
function provHtClamp(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

/* 信封判定（docs/api/README.md「错误处理」）：HTTP 200 且 code==0 才算成功。
 * 2xxx → auth（冻结凭据档，不自动重试）；4001 → rate_limit（缺省冻结一档，retryAt 由本地时钟给）；3xxx → 标的不存在 /
 * 数据未就绪 → unavailable、类型不支持 → unsupported；1xxx → invalid_data（请求形态错，不重试）；5xxx → http（服务端瞬败，
 * 计熔断）；其余 → invalid_data。message 过脱敏器，凭据原文由出口的 provLicScrubErr 再清一层。 */
function provHtUnwrap(body, capability, nowMs) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw mktErr("parse", "hithink " + capability + ": unexpected envelope");
  const code = provNum(body.code);
  if (code == null) throw mktErr("parse", "hithink " + capability + ": envelope without code");
  if (code === 0) {
    if (body.data == null || typeof body.data !== "object") throw mktErr("parse", "hithink " + capability + ": success without data");
    return body.data;
  }
  const note = (c) => mktScrubText(body.message != null ? body.message : "code " + c);
  if (code >= 2000 && code <= 2999) throw mktErr("auth", "hithink: " + note(code));   // 2xxx 全族是认证与权限（表内 2001 / 2003 / 2004；未列的同族码不降成数据错）
  if (code === 4001) {
    const e = mktErr("rate_limit", "hithink: rate limited");
    e.retryAfterMs = MKT_LIMITS.rateLimitDefaultMs;
    e.retryAt = nowMs + MKT_LIMITS.rateLimitDefaultMs;
    throw e;
  }
  if (code === 3001) throw mktErr("unavailable", "hithink: instrument not found", { detail: "not-found" });
  if (code === 3002) throw mktErr("unavailable", "hithink: data not ready", { detail: "not-ready" });
  if (code === 3004) throw mktErr("unsupported", "hithink: instrument type not supported");
  if (code >= 5000 && code <= 5999) throw mktErr("http", "hithink: upstream error " + code, { detail: "upstream-5xxx" });
  throw mktErr("invalid_data", "hithink: " + note(code), { detail: "upstream-" + code });
}

/* 源级状况（取消 / 认证 / 限流 / 本地预算）：不是某一族端点自己的问题，批量里遇到一律整批上抛，不拿半批结果收场。 */
function provHtIsProviderLevel(e) {
  return e instanceof MarketError && (e.code === "cancelled" || e.code === "auth" || e.code === "rate_limit" || e.code === "budget");
}

function mktHithinkCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const knownIds = Object.create(null);   // 目录里已有的资产 id（内置＋已添加的自定义）：在线检索不再给——本地检索已列出，再给会撞「已在目录」
  const knownSymbols = Object.create(null);   // 目录里已登记的同花顺代码（大写）：内置沪深 300 记在 CSI 命名空间，只按 id 比对认不出 000300.SH
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    knownIds[ins.id] = true;
    if (!ins.providerSymbols || typeof ins.providerSymbols.hithink !== "string") continue;
    knownSymbols[ins.providerSymbols.hithink.toUpperCase()] = true;
    if (!provHtFamilyOf(ins) || !mktIsOwn(PROV_HT_MARKET_OF, provHtSuffixOf(ins.providerSymbols.hithink))) continue;   // 只认带市场后缀的股票 / ETF / 指数
    byId[ins.id] = ins;
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && typeof ins.providerSymbols.hithink === "string" ? ins.providerSymbols.hithink : null;
  }

  const manifest = {
    id: "hithink",
    version: "2026.12",
    authType: "header_api_key",
    priority: 9,
    attribution: "同花顺金融数据",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true, volumeUnit: { CN: "股" } },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "quote.batch", instrumentIds: ids.slice(), quality: "live", limits: { batchMax: MKT_LIMITS.batchMax, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: PROV_HT_MAX_DAILY_BARS, maxBodyBytes: 2 * 1024 * 1024 } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      /* 端外没有 A 股分钟级数据：chart.intraday 不声明（详情页分时周期按「无来源」如实禁用）。 */
    ],
  };

  /* 一次 execute 的截止时刻（真实时钟）：路由器给的 call.deadlineMs 已扣掉排队时间，从首次出网起算并按 call 对象记住——
   * 同一次 execute 的多跳串行共用这一份时限，每跳只拿剩余部分（新股日历 6 连发不会拖成 6 个请求时限）。 */
  const deadlineOf = new WeakMap();
  function deadlineAtOf(call) {
    let at = deadlineOf.get(call);
    if (at == null) {
      const dm = call.deadlineMs;
      at = Date.now() + (Number.isFinite(dm) ? Math.min(MKT_LIMITS.requestMs, Math.max(1, dm)) : MKT_LIMITS.requestMs);
      deadlineOf.set(call, at);
    }
    return at;
  }

  async function getJson(pathAndQuery, limitBytes, capability, call, key, nowMs) {
    /* 入参（检索关键词）里混入凭据：出了网就是把凭据写进 URL 查询串——不发这个请求。关键词是编码后拼进 URL 的，
     * 所以除原文还要查编码形态（Key 带保留字符时两者不同）。 */
    const encKey = encodeURIComponent(key);
    if (pathAndQuery.indexOf(key) >= 0 || (encKey !== key && pathAndQuery.indexOf(encKey) >= 0)) {
      throw mktErr("invalid_data", "hithink: request rejected", { detail: "credential-in-input" });
    }
    const left = deadlineAtOf(call) - Date.now();
    if (left <= 0) throw mktErr("timeout", "hithink: query deadline reached");   // 必超时的请求不发，也不占出网预算
    const body = await provLicFetchJson(PROV_HT_URL + pathAndQuery, { "X-api-key": key }, limitBytes, "hithink", capability,
      Object.assign({}, call, { deadlineMs: left }), key);
    return provHtUnwrap(body, capability, nowMs);
  }

  /* 快照行 → 规范 Quote。时间是整批的数据就绪时间（上游没有逐项时间）；0 价不是有效报价（未成交 / 无数据）。 */
  function provHtQuoteFromRow(o, instrumentId, batchTs, withVolume) {
    const row = o == null || typeof o !== "object" ? {} : o;
    const price = provNum(row.last_price);
    if (price == null || price <= 0) throw mktErr("unavailable", "hithink quote: no last_price", { detail: "empty-quote" });
    return provQuote({
      instrumentId,
      name: null,
      price,
      change: provNum(row.price_change),
      changePercent: provNum(row.price_change_ratio_pct),
      open: provNum(row.open_price),
      high: provNum(row.high_price),
      low: provNum(row.low_price),
      previousClose: provNum(row.prev_price),
      volume: withVolume ? provNum(row.volume) : null,
      providerTimestamp: batchTs,
    });
  }

  /* 一族端点取一批代码的快照：按 URL 长度分段（urlMax 512 是传输层硬上限，自定义资产代码最长 48 字符），段间串行。
   * 回 { rows: Map<thscode 大写 → 行>, batchTs }。 */
  async function fetchSnapshot(family, codes, call, key, capability, nowMs) {
    const ep = PROV_HT_ENDPOINTS[family];
    const prefix = PROV_HT_URL + ep.snapshot;
    const chunks = [];
    let cur = [];
    let len = prefix.length;
    for (const c of codes) {
      const add = encodeURIComponent(c).length + (cur.length ? 1 : 0);
      if (cur.length && len + add > MKT_LIMITS.urlMax - 8) { chunks.push(cur); cur = []; len = prefix.length; }
      cur.push(c);
      len += add;
    }
    if (cur.length) chunks.push(cur);
    const rows = Object.create(null);
    let batchTs = null;
    let seenTs = false;
    for (const ch of chunks) {
      const data = await getJson(ep.snapshot + ch.map(encodeURIComponent).join(","), 512 * 1024, capability, call, key, nowMs);
      if (!Array.isArray(data.item)) throw mktErr("parse", "hithink snapshot: unexpected shape");
      /* 整批时间守卫：未来 / 离群过期的时间戳不让任何一行冒充实时 */
      const ts = provNum(data.timestamp);
      const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
      if (bad) throw bad;
      if (ts != null && (!seenTs || ts > batchTs)) { batchTs = ts; seenTs = true; }
      for (const r of data.item) {
        if (!r || typeof r.thscode !== "string" || r.thscode === "") continue;
        const k = r.thscode.toUpperCase();
        if (!mktIsOwn(rows, k)) rows[k] = r;        // 同一代码多行只认第一行，不拼接
      }
    }
    return { rows, batchTs };
  }

  async function execute(request, call) {
    const cap = request.capability;
    const key = provLicKeyOf(call, "hithink");
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
        const sym = ins.providerSymbols.hithink;
        const { rows, batchTs } = await fetchSnapshot(ins.kind, [sym], call, key, cap, nowMs);
        const row = mktIsOwn(rows, sym.toUpperCase());
        if (!row) throw mktErr("unavailable", "hithink quote: symbol missing in response", { detail: "empty-quote" });
        const q = provHtQuoteFromRow(row, id, batchTs, ins.kind !== "index");
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "quote.batch") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "hithink: batch size out of range");
        /* 按端点族分组（路由器按市场分组，同一市场里股票 / ETF / 指数仍可能混在一批） */
        const byFamily = Object.create(null);
        for (const id of idsIn) {
          const ins = mktIsOwn(byId, id);
          if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
          (byFamily[ins.kind] || (byFamily[ins.kind] = [])).push(id);
        }
        const quotes = [];
        let latest = null;
        let firstErr = null;
        for (const family of Object.keys(byFamily)) {
          const famIds = byFamily[family];
          let got = null;
          try {
            got = await fetchSnapshot(family, famIds.map((id) => byId[id].providerSymbols.hithink), call, key, cap, nowMs);
          } catch (e) {
            /* 一族端点失败只让这一族的项落空（路由器逐项回退到下一候选），别族的行照常交付；全族都失败才按失败收场。 */
            if (provHtIsProviderLevel(e)) throw e;
            if (!firstErr) firstErr = e;
            continue;
          }
          for (const id of famIds) {
            const row = mktIsOwn(got.rows, byId[id].providerSymbols.hithink.toUpperCase());
            if (!row) continue;                                    // 上游缺行：只丢该项
            try {
              const q = provHtQuoteFromRow(row, id, got.batchTs, byId[id].kind !== "index");
              quotes.push(q);
              if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
            } catch (e) {
              if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   // 单行缺价只丢该项
              throw e;
            }
          }
        }
        if (!quotes.length) throw firstErr || mktErr("unavailable", "hithink batch: no usable rows", { detail: "empty-series" });
        return { quotes, providerTimestamp: latest };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const ins = mktIsOwn(byId, id);
        if (!ins) throw mktErr("unsupported", "hithink: no symbol for instrument");
        const params = request.params || {};
        const interval = params.interval === "1w" || params.interval === "1M" ? params.interval : "1d";
        const want = provHtClamp(params.limit, 1, 320, 120);
        /* 端外只有日线：周线一周约 5 根、月线约 22 根，按周期放大取数再由引擎聚合（否则 180 根周线聚合出来只剩 36 根）。 */
        const limit = interval === "1w" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 5 + 5)
          : interval === "1M" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 22 + 10) : want;
        const ep = PROV_HT_ENDPOINTS[ins.kind];
        /* 请求口径与实际口径：股票按请求的 adjust（显式带，不复用上游缺省 forward）；ETF 历史固定前复权；指数无复权。 */
        const requested = PROV_HT_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const actual = ep.adjust ? requested : (ins.kind === "etf" ? "forward" : "none");
        /* 时间窗按条数推：A 股一年约 243 个交易日，多给七成余量吸收长假与停牌。 */
        const spanDays = Math.ceil(limit * 1.7) + 20;
        const data = await getJson(ep.historical + "?thscode=" + encodeURIComponent(ins.providerSymbols.hithink) + "&interval=1d" +
          (ep.adjust ? "&adjust=" + requested : "") + "&start=" + String(nowMs - spanDays * PROV_HT_DAY_MS) + "&end=" + String(nowMs),
          2 * 1024 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.item)) throw mktErr("parse", "hithink historical: unexpected shape");
        const withVolume = ins.kind !== "index";
        const bars = provBars(data.item, (r) => {
          const d = r && typeof r === "object" ? provHtShanghaiDate(provNum(r.date_ms)) : null;
          return d ? [d, r.open_price, r.high_price, r.low_price, r.close_price, withVolume ? r.volume : null] : null;
        }, 1).map((b) => Object.assign({}, b, { adjustment: actual }));
        if (!bars.length) throw mktErr("unavailable", "hithink historical: empty", { detail: "empty-series" });
        const outBars = bars.slice(-limit);
        const bad = provCheckOhlcSeries(outBars, nowMs);
        if (bad) throw bad;
        return {
          bars: outBars,
          providerTimestamp: outBars[outBars.length - 1].timestamp,
          warnings: actual === requested ? [] : [ins.kind === "etf" ? "adjust-forward-only" : "adjust-not-applicable"],
        };
      }
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };   // 纯空白不出网
        const limit = provHtClamp(params.limit, 1, 50, 20);
        const q = encodeURIComponent(kw);
        const path = "/api/meta/tickers/search?q=" + q + "&asset_type=" + PROV_HT_SEARCH_TYPES + "&limit=" + String(limit);
        /* 关键词编码后带传输层拒收的编码分隔符（百分号、斜杠等）或整条 URL 超长：不发必被拒的请求，按无匹配收场。 */
        if (/%(?:2f|5c|00|25)/i.test(q) || (PROV_HT_URL + path).length > MKT_LIMITS.urlMax) return { items: [], hasMore: false, providerTimestamp: nowMs };
        const data = await getJson(path, 256 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.item)) throw mktErr("parse", "hithink search: unexpected shape");
        const items = [];
        for (const r of data.item) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const thscode = typeof o.thscode === "string" ? o.thscode : "";
          const suffix = provHtSuffixOf(thscode);
          const ticker = typeof o.ticker === "string" && o.ticker !== "" ? o.ticker : (suffix ? thscode.slice(0, thscode.length - suffix.length - 1) : "");
          const type = mktIsOwn(PROV_HT_TYPE_OF, String(o.asset_type == null ? "" : o.asset_type));
          const market = mktIsOwn(PROV_HT_MARKET_OF, suffix);
          if (!/^[A-Za-z0-9._-]{1,24}$/.test(ticker) || !type || !market) continue;   // 规范外类型 / 后缀：不入目录
          if (o.end_date != null) continue;                     // 已到期（退市）的不给
          /* 目录里已有的（内置或已添加的自定义）：本地检索已列出——按规范 id 或已登记的同花顺代码任一命中即跳过 */
          if (mktIsOwn(knownIds, type + ":" + market + ":" + ticker) || mktIsOwn(knownSymbols, thscode.toUpperCase())) continue;
          items.push({
            symbol: ticker,
            name: o.name == null ? null : String(o.name),
            exchange: market,
            region: "CN",
            currency: typeof o.currency === "string" && /^[A-Z]{3}$/.test(o.currency) ? o.currency : "CNY",   // 币种照上游给（文档字段）；缺了才按人民币
            instrumentType: type,
            providerSymbol: thscode,
            providerId: "hithink",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "calendar.economic") {
        /* 新股日历：沪深、京市两个市场 × 三个发行阶段，各取一次（市场与阶段都是单值必填，并不成更少的请求）；上游只给在途记录，
         * 没有时间窗与可传的分页参数（文档写「分页从 1 开始、实际记录范围以返回值为准」——单次是否全量待实测校准），窗口过滤由服务层做。 */
        const recs = [];
        for (const market of PROV_HT_IPO_MARKETS) {
          for (const status of PROV_HT_IPO_STATUS) {
            const data = await getJson("/api/a-share/ipo/calendar-list?market=" + market + "&status=" + status, 256 * 1024, cap, call, key, nowMs);
            if (!Array.isArray(data.item)) throw mktErr("parse", "hithink ipo: unexpected shape");
            recs.push.apply(recs, data.item);
          }
        }
        /* 同一只新股可能同时出现在多个阶段：按代码合并，字段以信息量最大的一条为准，不拼接两行。 */
        const best = Object.create(null);
        for (const r of recs) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const code = typeof o.ticker === "string" && o.ticker !== "" ? o.ticker : (typeof o.thscode === "string" ? o.thscode : "");
          if (!code) continue;
          const rich = ["name", "subscription_date", "listing_date", "issue_price"].filter((k) => o[k] != null).length;
          const prev = mktIsOwn(best, code);
          if (!prev || rich > prev.rich) best[code] = { rich, o };
        }
        const events = [];
        /* 一条发行记录出两个全天事件：申购日（重要性 2）与上市日（重要性 1）。日期未定（上市日常为 null）的不编。 */
        const push = (kind, rec, dateStr, importance, zh, en) => {
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
          if (!m) return;
          const code = typeof rec.ticker === "string" && rec.ticker !== "" ? rec.ticker : String(rec.thscode);
          const name = rec.name == null ? code : String(rec.name);
          const bj = provHtSuffixOf(rec.thscode) === "BJ";
          const subCode = kind === "sub" && typeof rec.subscription_code === "string" && rec.subscription_code !== "" && rec.subscription_code !== code
            ? rec.subscription_code : null;
          const price = rec.issue_price == null ? null : provRound(rec.issue_price, 2);   // 未定价（null）不补零
          const scheduledAt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 8 * 3600e3;   // 当地零点作日期标记
          events.push({
            id: "hithink-ipo-" + kind + ":" + code,
            sourceId: "hithink",
            scheduledAt,
            timezone: "Asia/Shanghai",
            allDay: true,
            timeVerified: false,                                   // 全天事件：没有精确时刻
            country: "CN",
            currency: "CNY",
            title: zh + "：" + name + "（" + code + (bj ? " · 北交所" : "") + "）" + (subCode ? " · 申购代码 " + subCode : "") + (price != null ? " · 发行价 " + price + " 元" : ""),
            titleEn: en + ": " + name + " (" + code + (bj ? " · BSE" : "") + ")" + (subCode ? " · code " + subCode : "") + (price != null ? " · issue price " + price + " CNY" : ""),
            importance,
            actual: null,
            forecast: null,
            previous: null,
            unit: null,
            status: scheduledAt > nowMs ? "scheduled" : "awaiting",   // 没有公布值：到点后 awaiting，不伪造
            affect: null,
            updatedAt: null,
            scopeNote: "ipo-cn",
          });
        };
        for (const code of Object.keys(best)) {
          const rec = best[code].o;
          push("sub", rec, rec.subscription_date, 2, "新股申购", "IPO subscription");
          push("list", rec, rec.listing_date, 1, "新股上市", "IPO listing");
        }
        events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return { events, providerTimestamp: nowMs, warnings: ["ipo-calendar-cn"] };
      }
      if (cap === "news.feed") {
        /* A 股栏目快讯：首屏 seq=0，翻历史传上一页末条的 seq。上游没有页长参数：多给的按 limit 截断，游标记在
         * 实际交付的末条上（不是上游页末条），续页从它之后接着取；空页＝没有更多历史。 */
        const params = request.params || {};
        if (params.cursor != null && !(typeof params.cursor === "string" && /^\d{1,20}$/.test(params.cursor))) {
          throw mktErr("invalid_data", "hithink flash: bad cursor");   // 不是本源发过的游标：不悄悄回到首屏重发一遍
        }
        const cursor = params.cursor == null ? "0" : params.cursor;
        const limit = provHtClamp(params.limit, 1, 50, 20);
        const data = await getJson("/api/news/flash/list?tag_id=" + String(PROV_HT_FLASH_TAG) + "&seq=" + cursor, 1024 * 1024, cap, call, key, nowMs);
        if (!Array.isArray(data.items)) throw mktErr("parse", "hithink flash: unexpected shape");
        const page = data.items.slice(0, limit);
        const items = [];
        for (const r of page) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const idv = typeof o.id === "string" && o.id !== "" ? o.id : (o.create_time_ms != null && o.title != null ? provStableHash(String(o.create_time_ms) + "|" + String(o.title)) : "");
          if (!idv || typeof o.title !== "string" || o.title === "") continue;
          items.push({
            id: "hithink:" + idv,
            providerId: "hithink",
            publishedAt: provNum(o.create_time_ms),
            title: o.title,
            summary: o.summary == null ? null : String(o.summary),
            url: typeof o.encoded_url === "string" && /^https:\/\//.test(o.encoded_url) ? o.encoded_url : null,
            importance: null,                                     // 上游没有重要性口径：不猜
            tags: Array.isArray(o.tags) ? o.tags.map((t) => (t && typeof t.name === "string" ? t.name : null)).filter((x) => x != null) : [],
          });
        }
        const last = page[page.length - 1];
        const hasMore = page.length > 0 && last != null && typeof last.seq === "string" && /^\d{1,20}$/.test(last.seq);
        return {
          items,
          cursor: hasMore ? String(last.seq) : null,
          hasMore,
          providerTimestamp: items.reduce((m, it) => (it.publishedAt != null && (m == null || it.publishedAt > m) ? it.publishedAt : m), null),
        };
      }
      throw mktErr("unsupported", "hithink: capability not declared");
    } catch (e) {
      throw provLicScrubErr(provLicWrapErr(e, "hithink", cap), key);
    }
  }

  return {
    id: "hithink",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
/* services/00-cache.cjs —— L1 SingleFlight、L2 TTL+LRU（字节记账）、last-good 双桶。
 * 不发请求、不定时清理（过期在读路径惰性淘汰）。
 * L2 三桶上限来自总纲 §6；字节记账按 Buffer.byteLength(JSON.stringify(entry))；
 * L2 + last-good 合计 > 5MB 时先驱 L2（最久未触达），仍超限再驱 last-good——
 * 保底数据比可再取的新鲜缓存更该留（引擎分册 §2.2）。 */
"use strict";

function mktCreateFlights() {
  const inflight = new Map();
  function merge(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
        /* 只清自己：代际 fence 后新请求的合并键不被旧代结算误删（M17g 语义） */
        if (inflight.get(key) === p) inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }
  return {
    merge,
    has(key) { return inflight.has(key); },
    size() { return inflight.size; },
    clear() { inflight.clear(); },
  };
}

function mktCreateCache(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const buckets = { quote: new Map(), intraday: new Map(), ohlc: new Map(), calendar: new Map(), news: new Map(), macro: new Map(), fundamental: new Map() };   // V4：宏观序列与基本面快照各自成桶   // 日 K 独立成桶（2026-12-05）：键含 limit、档位多，不挤占分时
  const lastGood = new Map();   // "capability|instrumentId" → {data, timing, generation, lastTouch, bytes}
  let totalBytes = 0;

  function bucketMax(name) {
    const v = mktIsOwn(MKT_LIMITS.l2Max, name);
    return v == null ? 4 : v;
  }

  function get(bucket, key, ttlMs) {
    const b = buckets[bucket];
    if (!b) return null;
    const e = b.get(key);
    if (!e) return null;
    const t = now();
    if (t - e.fetchedAt >= ttlMs) { b.delete(key); totalBytes -= e.bytes; return null; }   // 惰性淘汰
    e.lastTouch = t;   // LRU：读命中触达
    return e;
  }

  function set(bucket, key, value, fetchedAt) {
    const b = buckets[bucket];
    if (!b) return;
    const old = b.get(key);
    if (old) { totalBytes -= old.bytes; b.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(value)); } catch (e) { bytes = 0; }
    const entry = { key, value, fetchedAt, bytes, lastTouch: now() };
    b.set(key, entry);
    totalBytes += bytes;
    /* 桶内 LRU：驱逐最久未触达（区别旧草案的「最旧 at」） */
    while (b.size > bucketMax(bucket)) {
      let oldestKey = null, oldestTouch = Infinity;
      for (const [k, e] of b) { if (e.lastTouch < oldestTouch) { oldestTouch = e.lastTouch; oldestKey = k; } }
      if (oldestKey == null) break;
      totalBytes -= b.get(oldestKey).bytes;
      b.delete(oldestKey);
    }
    enforceBudget();
  }

  function del(bucket, key) {
    const b = buckets[bucket];
    if (!b) return;
    const e = b.get(key);
    if (e) { totalBytes -= e.bytes; b.delete(key); }
  }

  function getLastGood(key) {
    return lastGood.get(key) || null;
  }

  function setLastGood(key, payload) {
    const old = lastGood.get(key);
    if (old) { totalBytes -= old.bytes; lastGood.delete(key); }
    let bytes = 0;
    try { bytes = Buffer.byteLength(JSON.stringify(payload)); } catch (e) { bytes = 0; }
    lastGood.set(key, { data: payload.data, timing: payload.timing, generation: payload.generation, providerId: payload.providerId || null, lastTouch: now(), bytes });
    totalBytes += bytes;
    enforceBudget();
  }

  function clearLastGoodKey(key) {
    const e = lastGood.get(key);
    if (e) { totalBytes -= e.bytes; lastGood.delete(key); }
  }

  /* 字节记账超限：先淘汰 L2（最久未触达），再淘汰 last-good（最久未触达）。 */
  function enforceBudget() {
    if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) return;
    const l2 = [];
    for (const name of Object.keys(buckets)) {
      for (const [k, e] of buckets[name]) l2.push({ name, k, e });
    }
    l2.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
    for (const item of l2) {
      if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
      totalBytes -= item.e.bytes;
      buckets[item.name].delete(item.k);
    }
    if (totalBytes > MKT_LIMITS.memoryBudgetBytes) {
      const lg = [];
      for (const [k, e] of lastGood) lg.push({ k, e });
      lg.sort((a, b) => a.e.lastTouch - b.e.lastTouch);
      for (const item of lg) {
        if (totalBytes <= MKT_LIMITS.memoryBudgetBytes) break;
        totalBytes -= item.e.bytes;
        lastGood.delete(item.k);
      }
    }
  }

  function clear() {
    for (const name of Object.keys(buckets)) buckets[name].clear();
    lastGood.clear();
    totalBytes = 0;
  }

  return {
    get, set, del,
    getLastGood, setLastGood, clearLastGoodKey,
    clear,
    bytesUsed() { return totalBytes; },
    sizes() {
      const out = {};
      for (const name of Object.keys(buckets)) out[name] = buckets[name].size;
      out.lastGood = lastGood.size;
      return out;
    },
  };
}
/* services/01-breaker.cjs —— 三态熔断（移植 DSA CircuitBreaker，键扩维）。
 * 键 = (providerId, capability, market, credentialProfile)。
 * 状态机：CLOSED --连续 3 次瞬时失败--> OPEN --冷却到期--> 放行单探针 --探针成功(计第 1 次
 * 有效结果)--> PROBING --再 1 次有效结果（稳定期共 2 次）--> CLOSED；探针或 PROBING 任何
 * 失败/超时/取消 --> OPEN（冷却继续按阶梯增长）。
 * 瞬时失败 = timeout/network/http/parse/invalid_data；unsupported/unconfigured/budget/
 * cancelled 不计；auth/quota/rate_limit 走各自冻结。
 * 冷却 60s 起，每次开闸 ×2 上限 30min，加有界抖动 jitter()×0.1×cooldown（测试注入 0 复现）。
 * 半开探针有租期（probeLeaseMs）：gate 放行探针后路由器提前退出又不回写时，超期重新放行探针——
 * 不计失败、不升冷却（那不是数据源的错）；路由器在 gate 之后的提前退出路径另会主动 releaseProbe。
 * auth 冻结到凭据变更；quota 暂停到明确恢复（无自动换日解锁）；rate_limit 冻结到
 * Retry-After（缺省 60s），到期自动回 CLOSED 并清计数。 */
"use strict";

const SVC_TRANSIENT_CODES = ["timeout", "network", "http", "parse", "invalid_data"];

function mktBreakerKey(providerId, capability, market, profile) {
  return providerId + "|" + capability + "|" + (market || "global") + "|" + (profile || "anon");
}

function mktCreateBreaker(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const jitter = opts && typeof opts.jitter === "function" ? opts.jitter : Math.random;
  const states = new Map();

  function st(key) {
    let v = states.get(key);
    if (!v) {
      v = { state: "closed", failures: 0, cooldownMs: 0, openUntil: 0, probe: false, probeAt: 0, stable: 0, freeze: null, freezeUntil: 0 };
      states.set(key, v);
    }
    return v;
  }

  function resetToClosed(v) {
    v.state = "closed"; v.failures = 0; v.stable = 0; v.probe = false; v.probeAt = 0; v.openUntil = 0;
    v.cooldownMs = 0;
  }

  function toOpen(v) {
    v.cooldownMs = v.cooldownMs
      ? Math.min(MKT_LIMITS.breaker.cooldownMaxMs, v.cooldownMs * 2)
      : MKT_LIMITS.breaker.cooldownBaseMs;
    let cd = v.cooldownMs;
    const j = jitter();
    if (j > 0) cd = Math.round(cd * (1 + j * MKT_LIMITS.breaker.jitterFraction));
    v.state = "open";
    v.openUntil = now() + cd;
    v.probe = false;
    v.stable = 0;
    v.failures = 0;
  }

  /* 请求闸门：返回 {allowed:true, probe?} 或 {allowed:false, detail, openUntil?, retryAt?} */
  function gate(key) {
    const v = st(key);
    const t = now();
    if (v.freeze === "auth") return { allowed: false, detail: "auth-frozen" };
    if (v.freeze === "quota") return { allowed: false, detail: "quota-paused" };
    if (v.freeze === "rate") {
      if (t < v.freezeUntil) return { allowed: false, detail: "rate-limit", retryAt: v.freezeUntil };
      v.freeze = null; v.freezeUntil = 0; v.failures = 0;   // 到期自动回 CLOSED 计数清零
    }
    if (v.state === "open") {
      if (t < v.openUntil) return { allowed: false, detail: "circuit-open", openUntil: v.openUntil };
      v.state = "probing"; v.probe = true; v.probeAt = t; v.stable = 0;   // HALF_OPEN 只放行一个探针
      return { allowed: true, probe: true };
    }
    if (v.state === "probing") {
      if (v.probe) {
        /* 探针在途 → 其余请求不并发探测。探针租期：放行后超过 probeLeaseMs 仍没有回写，说明路由器在 gate 与
         * record 之间提前退出且没归还槽位（实测会永久 probeBusy）——按「探针丢失」处理：不计失败、不升冷却，
         * 直接重新放行一个探针。 */
        if (t - v.probeAt < MKT_LIMITS.breaker.probeLeaseMs) return { allowed: false, detail: "circuit-open", probeBusy: true };
        v.probeAt = t; v.stable = 0;
        return { allowed: true, probe: true, probeLost: true };
      }
      /* 探针已成功（稳定期）→ 放行常规请求（其结果计第 2 次有效结果，成功即 CLOSED、失败回 OPEN）。 */
      return { allowed: true };
    }
    return { allowed: true };
  }

  /* 路由器在 gate 放行探针之后、发起之前就退出（凭据缺失 / 预算 / deadline / 取消 / 所有权自证不过）：把探针
   * 槽位还回去——不计失败、不升冷却，回到「冷却已到期的 OPEN」，下一次 gate 重新放行一个探针。 */
  function releaseProbe(key) {
    const v = st(key);
    if (v.state !== "probing" || !v.probe) return false;
    v.state = "open"; v.openUntil = now(); v.probe = false; v.stable = 0;
    return true;
  }

  function recordSuccess(key) {
    const v = st(key);
    if (v.state === "probing") {
      v.stable++;          // 探针成功计第 1 次有效结果
      v.probe = false;     // 稳定期放行常规请求
      if (v.stable >= 2) resetToClosed(v);   // 再 1 次有效结果（共 2 次）→ CLOSED
      return;
    }
    resetToClosed(v);
  }

  function recordFailure(key, code, extra) {
    const v = st(key);
    if (code === "auth") { v.freeze = "auth"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "quota") { v.freeze = "quota"; v.probe = false; v.state = "closed"; v.failures = 0; return; }
    if (code === "rate_limit") {
      const wait = extra && extra.retryAfterMs != null ? Math.max(0, extra.retryAfterMs) : MKT_LIMITS.rateLimitDefaultMs;
      v.freeze = "rate"; v.freezeUntil = now() + wait; v.probe = false;
      return;
    }
    if (SVC_TRANSIENT_CODES.indexOf(code) < 0) return;   // unsupported/unconfigured/budget/cancelled 不计
    if (v.state === "probing") { toOpen(v); return; }    // 稳定期失败 → OPEN（冷却阶梯继续）
    v.failures++;
    if (v.failures >= MKT_LIMITS.breaker.failureThreshold) toOpen(v);
  }

  /* 超时/取消在稳定期的转回 OPEN（DSA record_inconclusive 语义）。 */
  function recordInconclusive(key) {
    const v = st(key);
    if (v.state === "probing") toOpen(v);
  }

  /* 凭据变更 / probe 动作：解除该凭据档的 auth/quota 冻结。 */
  function resumeProfile(profile) {
    const suffix = "|" + (profile || "anon");
    for (const [key, v] of states) {
      if (key.endsWith(suffix) && (v.freeze === "auth" || v.freeze === "quota")) {
        v.freeze = null; v.freezeUntil = 0;
      }
    }
  }

  function clear() { states.clear(); }

  function snapshotFor(key) {
    const v = states.get(key);
    if (!v) return { state: "closed", openUntil: null, halfOpenProbe: false, freeze: null };
    return {
      state: v.freeze === "auth" ? "frozen-auth" : v.freeze === "quota" ? "frozen-quota" : v.freeze === "rate" ? "frozen-rate" : v.state,
      openUntil: v.state === "open" && v.openUntil > now() ? v.openUntil : null,
      halfOpenProbe: v.probe,
      freeze: v.freeze,
    };
  }

  /* 键以 prefix 开头的全部状态快照（只读，不建状态）。熔断键带 market 维之后，健康快照按
   * (providerId, capability) 聚合要跨市场看。 */
  function snapshotsWithPrefix(prefix) {
    const out = [];
    for (const key of states.keys()) if (key.indexOf(prefix) === 0) out.push(snapshotFor(key));
    return out;
  }

  return { gate, recordSuccess, recordFailure, recordInconclusive, releaseProbe, resumeProfile, clear, snapshotFor, snapshotsWithPrefix };
}
/* services/02-budget.cjs —— 本地日预算：按真实出网 HTTP 计（ADR D22，2026-12-06 修订——
 * 每次真实 HTTP 发起前经 charge() 检查+占用，含重定向跳与数据源内部翻页；count() 保留供
 * 快照恢复与测试灌数）。键 = (provider × capability × UTC+8 日)；换日锚点 UTC+8 自然日 0 点
 * （旧实现语义保留；金十真实 reset 规则取得后以准入记录更新）。超限静默让位（budget 错误
 * 不外显为失败）。换凭据不清零；持久化 deps.budgetStore 可选 {load, save}（A 阶段默认内存，
 * 不落盘）。不查询服务端余额。 */
"use strict";

function mktCreateBudget(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const store = opts && opts.budgetStore && typeof opts.budgetStore === "object" ? opts.budgetStore : null;
  const counts = new Map();   // "provider|capability|day" → n
  let globalDay = null;
  let globalCount = 0;
  let loaded = false;

  function bjDayOf(ms) {
    return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 10);
  }

  /* 换日锚点只前进不后退：系统时钟回拨到前一天时继续按已记的那一天计数，否则当日预算会被清零重计。 */
  function day() {
    const d = bjDayOf(now());
    if (globalDay != null && d < globalDay) return globalDay;
    if (d !== globalDay) { globalDay = d; globalCount = 0; prune(d); }
    return d;
  }

  function prune(today) {
    if (counts.size < 256) return;
    for (const k of Array.from(counts.keys())) {
      if (k.slice(k.length - 10) !== today) counts.delete(k);
    }
  }

  /* 金十按工具日额度（报价 50 / 分时 30 / 搜索 30；日历与快讯无可替代能力不设预算）——真实额度未查证，
   * 沿用保守自设硬顶（2026-12-12 解禁后生效）；V4 各源按 MKT_DAILY_BUDGET.perProvider 的保守硬顶（预算按「源 × 能力 × 日」分桶：该源的每个能力
   * 各有一份这个上限，源级日上限＝各能力限额之和，与 core/00-const.cjs 的「每能力」口径一致）；
   * 其余免费源每能力 3000。返回 null 表示该能力不设本地预算。 */
  function limitOf(providerId, capability) {
    if (providerId === "jin10") return mktIsOwn(MKT_DAILY_BUDGET.jin10, capability);
    const per = mktIsOwn(MKT_DAILY_BUDGET, "perProvider");
    const v = per ? mktIsOwn(per, providerId) : undefined;
    return v == null ? MKT_DAILY_BUDGET.freePerCapability : v;
  }

  function hasHeadroom(providerId, capability) {
    const d = day();
    if (globalCount >= MKT_DAILY_BUDGET.global) return false;
    const limit = limitOf(providerId, capability);
    if (limit == null) return true;
    return (counts.get(providerId + "|" + capability + "|" + d) || 0) < limit;
  }

  /* 发起即计：进入候选链的实际请求（含注定失败的）。 */
  function count(providerId, capability) {
    const d = day();
    globalCount++;
    const limit = limitOf(providerId, capability);
    if (limit != null) {
      const k = providerId + "|" + capability + "|" + d;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    persist();
    return { day: d };
  }

  /* 检查+占用同一段同步代码（ADR D22 §2.8）：每次真实 HTTP 发起前调用；
   * 有余量才计数并返回 true，无余量不计数返回 false（该 HTTP 不发起）。
   * 与「先看余量、发起才计数」的两段式不同，这里没有跨 await 的窗口，无并发超发。 */
  function charge(providerId, capability) {
    if (!hasHeadroom(providerId, capability)) return false;
    count(providerId, capability);
    return true;
  }

  function usageOf(providerId) {
    const d = day();
    const out = {};
    let used = 0;
    for (const [k, n] of counts) {
      const parts = k.split("|");
      if (parts[0] === providerId && parts[2] === d) { out[parts[1]] = n; used += n; }
    }
    return { day: d, counts: out, used };
  }

  function totalUsed() {
    day();
    return globalCount;
  }

  function snapshot() {
    const providers = {};
    for (const [k, n] of counts) providers[k] = n;
    return { day: globalDay, global: globalCount, providers };
  }

  function apply(s) {
    if (!s || typeof s !== "object") return;
    if (typeof s.day !== "string" || s.day !== bjDayOf(now())) return;   // 旧日计数直接作废
    globalDay = s.day;
    globalCount = typeof s.global === "number" && Number.isSafeInteger(s.global) && s.global >= 0 ? s.global : 0;
    if (s.providers && typeof s.providers === "object") {
      for (const k of Object.keys(s.providers)) {
        const n = Number(s.providers[k]);
        if (Number.isSafeInteger(n) && n >= 0 && /^[A-Za-z0-9_.:-]+\|[A-Za-z0-9_.:-]+\|\d{4}-\d{2}-\d{2}$/.test(k)) {
          counts.set(k, n);
        }
      }
    }
  }

  function load() {
    if (loaded || !store || typeof store.load !== "function") return;
    loaded = true;
    try {
      const r = store.load();
      if (r && typeof r.then === "function") r.then(apply).catch(() => { /* 持久化失败不阻塞 */ });
      else apply(r);
    } catch (e) { /* 自吞 */ }
  }

  function persist() {
    if (!store || typeof store.save !== "function") return;
    try {
      const r = store.save(snapshot());
      if (r && typeof r.catch === "function") r.catch(() => { /* 自吞 */ });
    } catch (e) { /* 自吞 */ }
  }

  return { limitOf, hasHeadroom, charge, count, usageOf, totalUsed, load, snapshot };
}
/* services/03-scheduler.cjs —— 需求租约、自续约定时器、优先级、并发闸、deadline、降频。
 * - 自续约定时器：所有周期行为在 tick 结算后 setTimeout 续约；没有 per-subscriber
 *   setInterval（D15）；disable()/dispose() 同步清空待触发定时器。
 * - 需求租约：demand.expiresAt 过期即回收；unsubscribe 立即回收；订阅数 ≤64。
 * - 优先级：priority=0（前台）先于 1（后台）；并发闸内交替放行避免后台饥饿。
 * - 并发闸：全局 4、单源 2，覆盖 UI / 手动刷新（MCP 消费方已移除）。
 * - 降频：hidden 暂停；background TTL×4；同一资产连续 3 次刷新 providerTimestamp 无前进
 *   → 间隔 ×2，上限 15min，恢复前进立即还原。
 * - 睡眠恢复：时钟跳变 >60s 后合并到期排程为一次，不补发积压。 */
"use strict";

/* 并发闸（全局 4 / 单源 2）：acquire 返回 Promise<{ok:true} | {ok:false, reason}>；
 * release 唤醒下一个等待者。优先级：前台优先，但每两次放行至少让一次给后台（避免饥饿）。
 * ADR D22（2026-12-06）：
 * - 队列硬上限 MKT_LIMITS.queueMax（64）：满时新请求即时 {ok:false, reason:"queue-full"}，不入队无限等；
 * - waiter 可取消、有绝对到期：携带 deadlineAt 与 AbortSignal，等待期间取消/到点即从队列移除并
 *   即时结算（reason "cancelled" / "deadline"），不得等闸位腾出才结算；
 * - 到期定时器结算后一律清理并 unref，不留挂起句柄。 */
function mktCreateGates(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const globalLimit = MKT_LIMITS.concurrency.global;
  const perProviderLimit = MKT_LIMITS.concurrency.perProvider;
  let globalUsed = 0;
  const perProvider = new Map();
  const waiters = [];
  let lastWakeWasForeground = false;

  /* 从队列移除一个 waiter：清到期定时器与取消监听；返回 false 表示已不在队列（已结算/已放行）。 */
  function dropWaiter(w) {
    const i = waiters.indexOf(w);
    if (i < 0) return false;
    waiters.splice(i, 1);
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.signal && w.onAbort) {
      try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
      w.onAbort = null;
    }
    return true;
  }

  function settleWaiter(w, result) {
    if (!dropWaiter(w)) return;
    try { w.resolve(result); } catch (e) { /* 自吞 */ }
  }

  function pump() {
    while (globalUsed < globalLimit && waiters.length) {
      /* 只考虑「该源还有空位」的等待者；优先级：前台优先，但每两次放行至少让一次给后台。 */
      const eligible = [];
      for (let i = 0; i < waiters.length; i++) {
        if ((perProvider.get(waiters[i].providerId) || 0) < perProviderLimit) eligible.push(i);
      }
      if (!eligible.length) break;
      const hiList = eligible.filter((i) => waiters[i].priority === 0);
      const bgList = eligible.filter((i) => waiters[i].priority === 1);
      let idx;
      if (hiList.length && bgList.length) idx = lastWakeWasForeground ? bgList[0] : hiList[0];
      else if (hiList.length) idx = hiList[0];
      else idx = bgList[0];
      lastWakeWasForeground = waiters[idx].priority === 0;
      const w = waiters.splice(idx, 1)[0];
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      globalUsed++;
      perProvider.set(w.providerId, (perProvider.get(w.providerId) || 0) + 1);
      try { w.resolve({ ok: true }); } catch (e) { /* 自吞 */ }
    }
  }

  function acquire(providerId, priority, waiterOpts) {
    const wo = waiterOpts == null ? {} : waiterOpts;
    return new Promise((resolve) => {
      /* 已取消的 signal：不入队，立即结算。 */
      if (wo.signal && wo.signal.aborted) { resolve({ ok: false, reason: "cancelled" }); return; }
      /* 队列硬上限（ADR D22）：满即拒，不计诊断以外的代价。 */
      if (waiters.length >= MKT_LIMITS.queueMax) { resolve({ ok: false, reason: "queue-full" }); return; }
      const w = { providerId, priority: priority === 1 ? 1 : 0, resolve, signal: wo.signal || null, deadlineAt: wo.deadlineAt != null ? wo.deadlineAt : null, timer: null, onAbort: null };
      waiters.push(w);
      if (wo.signal) {
        w.onAbort = () => settleWaiter(w, { ok: false, reason: "cancelled" });
        wo.signal.addEventListener("abort", w.onAbort, { once: true });
      }
      if (w.deadlineAt != null) {
        /* 绝对到期：到点即从队列移除并结算，不等闸位；结算后定时器清理。 */
        w.timer = setTimeout(() => settleWaiter(w, { ok: false, reason: "deadline" }), Math.max(0, w.deadlineAt - now()));
        if (w.timer && typeof w.timer.unref === "function") w.timer.unref();
      }
      pump();
    });
  }

  function release(providerId) {
    const n = perProvider.get(providerId) || 0;
    if (n > 0) perProvider.set(providerId, n - 1); else perProvider.set(providerId, 0);
    if (globalUsed > 0) globalUsed--;
    pump();
  }

  /* 停用：放行全部等待者（它们过代际检查后自行以 cancelled 收场），不留挂起句柄。 */
  function cancelAll() {
    const list = waiters.splice(0, waiters.length);
    for (const w of list) {
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) { /* 旧宿主 signal */ }
        w.onAbort = null;
      }
      try { w.resolve({ ok: false, reason: "cancelled" }); } catch (e) { /* 自吞 */ }
    }
    lastWakeWasForeground = false;
  }

  /* 单源中止（ADR D24）：移除该源的全部排队 waiter 并按 provider 级取消结算（其它源不动）。
   * reason="provider-cancelled"：路由器把它映射为「该候选跳过换下一候选」——不是管线级取消；
   * 旧实现按 "cancelled" 结算会被当成整批/整链收场（兄弟组孤儿请求、白耗预算）。 */
  function cancelProvider(providerId) {
    for (const w of waiters.slice()) {
      if (w.providerId === providerId) settleWaiter(w, { ok: false, reason: "provider-cancelled" });
    }
  }

  function stats() {
    const providers = {};
    for (const [k, v] of perProvider) if (v > 0) providers[k] = v;
    return { global: globalUsed, providers };
  }
  function waiting() { return waiters.length; }

  return { acquire, release, cancelAll, cancelProvider, stats, waiting };
}

function mktCreateScheduler(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const collectDue = opts && typeof opts.collectDue === "function" ? opts.collectDue : null;
  const intervalFor = opts && typeof opts.intervalFor === "function" ? opts.intervalFor : () => MKT_TTL.chipMs;
  let timer = null;
  let disposed = false;
  let lastTickAt = now();
  const demands = new Map();   // subscriberId → demand
  const nextAt = new Map();    // "capability|instrumentId" → epoch ms（发出后置为将来）
  const stalls = new Map();    // "capability|instrumentId" → {lastTs, missed}

  function setDemands(map) {
    demands.clear();
    for (const [k, v] of map) demands.set(k, v);
    scheduleNext();
  }

  function clearDemands() {
    demands.clear();
    nextAt.clear();
    stalls.clear();
    if (timer) { clearTimeout(timer); timer = null; }
  }

  /* V4：间隔回调签名 intervalFor(capability, id, demand)——同一能力可按标的/需求区分（高频标的走短间隔）。
     降频倍率始终以「该键自己的基础间隔」为底，不会因为换了需求把上限算错。 */
  function stallFactor(capability, missedCount, id, demand) {
    if (missedCount < MKT_LIMITS.backoff.stallThreshold) return 1;
    const doublings = Math.floor(missedCount / MKT_LIMITS.backoff.stallThreshold);
    const base = Math.max(1000, intervalFor(capability, id || undefined, demand));
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs / base, Math.pow(MKT_LIMITS.backoff.factor, doublings));
  }

  function intervalForKey(capability, id, demand) {
    const base = Math.max(1000, intervalFor(capability, id || undefined, demand));
    const s = stalls.get(capability + "|" + id);
    const missed = s ? s.missed : 0;
    return Math.min(MKT_LIMITS.backoff.maxIntervalMs, base * stallFactor(capability, missed, id, demand));
  }

  /* tick：收集到期工作并逐项发出（collectDue 回调 facade）；发出即把 nextAt 推到下一周期，
   * 不等结算——在途由并发闸与 SingleFlight 兜住。睡眠恢复（时钟大步进）天然合并为一次。 */
  function tick() {
    if (disposed) return;
    const t = now();
    const jumped = t - lastTickAt > MKT_LIMITS.sleepJumpMs;   // 合并到期排程，不补发积压
    lastTickAt = t;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!collectDue) return;
    /* 过期租约回收 */
    for (const [sid, d] of demands) {
      if (d.expiresAt != null && d.expiresAt <= t) demands.delete(sid);
    }
    const due = [];
    for (const d of demands.values()) {
      if (disposed) break;
      if (d.visibility === "hidden") continue;               // hidden 暂停采集
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          let at = nextAt.get(key);
          if (at === undefined) at = 0;                      // 新订阅：首个周期立即
          if (at <= t) {
            const interval = intervalForKey(cap, id == null ? "" : id, d) * (d.visibility === "background" ? MKT_TTL.backgroundMultiplier : 1);
            nextAt.set(key, t + interval);
            due.push({ demand: d, capability: cap, instrumentId: id });
          }
        }
      }
    }
    if (due.length) {
      try { collectDue(due); } catch (e) { /* 回调自吞，排程继续 */ }
    }
    scheduleNext();
  }

  function scheduleNext() {
    if (disposed) return;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!demands.size) return;
    const t = now();
    let minAt = Infinity;
    for (const d of demands.values()) {
      if (d.visibility === "hidden") continue;
      if (d.expiresAt != null && d.expiresAt <= t) continue;
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          const at = nextAt.has(key) ? nextAt.get(key) : t;
          if (at < minAt) minAt = at;
        }
      }
    }
    if (!Number.isFinite(minAt)) return;
    const delay = Math.max(1, minAt - t);
    timer = setTimeout(tick, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  /* 结算回填：providerTimestamp 前进 → 立即还原降频；停滞 → 连续计数
   * （每满 3 次后续周期的间隔 ×2，上限 15min，由 intervalForKey 在下次排程时生效）。 */
  function noteResult(capability, instrumentId, providerTimestamp) {
    const key = capability + "|" + (instrumentId == null ? "" : instrumentId);
    const s = stalls.get(key) || { lastTs: null, missed: 0 };
    if (providerTimestamp != null && (s.lastTs == null || providerTimestamp > s.lastTs)) {
      s.lastTs = providerTimestamp;
      s.missed = 0;
    } else {
      s.missed++;
    }
    stalls.set(key, s);
  }

  function dispose() {
    disposed = true;
    clearDemands();
  }

  /* 只读观察面（测试/诊断，非冻结接口）：某键当前的停滞计数与最后时间戳。 */
  function stallOf(capability, instrumentId) {
    const s = stalls.get(capability + "|" + (instrumentId == null ? "" : instrumentId));
    return s ? { lastTs: s.lastTs, missed: s.missed } : null;
  }

  return {
    setDemands, clearDemands, tick, noteResult, stallOf, dispose,
    demandCount() { return demands.size; },
    nextDueAt() {
      const t = now();
      let minAt = Infinity;
      for (const d of demands.values()) {
        if (d.visibility === "hidden") continue;
        if (!Array.isArray(d.capabilities)) continue;
        for (const cap of d.capabilities) {
          const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
          for (const id of ids) {
            const key = cap + "|" + (id == null ? "" : id);
            const at = nextAt.has(key) ? nextAt.get(key) : t;
            if (at < minAt) minAt = at;
          }
        }
      }
      return Number.isFinite(minAt) ? minAt : null;
    },
  };
}
/* services/04-router.cjs —— 路由与回退。
 * 候选链 = registry 中声明了 (capability × 资产) ∧ 已启用 ∧ 未熔断/冻结 ∧ 预算未超 ∧
 * 并发闸有位的源；截断到前 3 个。逐个尝试：成功 → 校验归一 → 返回；瞬时失败 → 记熔断、
 * 试下一候选；budget 静默让位；auth/quota/rate_limit 冻结后下一候选；unconfigured 跳过。
 * fallbackFrom 按顺序记录「尝试过且失败」或「因熔断/预算被跳过」的 providerId（一轮内不重复）。
 * 不绕过熔断/预算/并发；deadline 剩余不足一个最小请求直接 deadline-exhausted，不超发。
 * quote.batch 走 BatchPlanner（ADR D20）：按「声明 batch ∧ 覆盖该资产 ∧ 已启用」把 ids 分组到源，
 * 每组 ≤ 源上限一次批量请求；组间在并发预算内并行，组失败只让该组走下一候选（候选上限 3 按
 * 组独立计），单项缺失只回退该项；输出按输入首次出现顺序逐项。
 * V4：没有任何源为某资产声明 quote.batch（只有单资产报价的源：FRED 宏观序列、Coinbase 现货等）时，
 * 该项按自己的 quote.latest 候选链逐项取（回退链、熔断、预算、并发闸一个不绕），结果归位成同一份
 * 逐项信封——自选的批量刷新因此覆盖全部在册资产，不因源没有批量端点而恒不可用。 */
"use strict";

const SVC_MIN_REQUEST_MS = 500;   // 剩余预算低于该值视为无法完成一个最小请求

function mktCreateRouter(env) {
  const now = env.now;
  const registryGet = env.registryGet;         // () → {providers, routes, instruments}
  const enabledGet = env.enabledGet;           // () → {providerId:true}
  const breaker = env.breaker;
  const budget = env.budget;
  const gates = env.gates;
  const metrics = env.metrics;
  const validate = env.validate;               // (capability, payload, request) → throws invalid_data
  const credentialGet = env.credentialGet;     // (profile) → string|null
  const profileFor = env.profileFor;           // (providerId) → "jin10"|"anon"

  /* 候选链（单资产能力）：声明该 (capability, 资产) ∧ 已启用，截到前 3。 */
  function chainFor(capability, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    /* 诊断探测（service.probe）：链只含指定的那一个源；仍须已启用且声明了该能力。
     * onlyProvider（V4 多源资讯）：同样只含指定的那一个源，但不像 probe 那样绕过熔断 OPEN / quota 暂停。 */
    const order = request.probe
      ? (byId.get(request.probe.providerId) ? [request.probe.providerId] : [])
      : request.onlyProvider
        ? (byId.get(request.onlyProvider) ? [request.onlyProvider] : [])
        : (registry.routes && registry.routes[capability] ? registry.routes[capability] : []);
    const chain = [];
    for (const pid of order) {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true) continue;
      if (!p.declares(capability, request.instrumentId || null)) {
        continue;                              // 未声明的 (capability, 资产) 不路由（不计全源故障）
      }
      chain.push(p);
      if (chain.length >= MKT_LIMITS.candidatesMax) break;   // 候选上限 3
    }
    return chain;
  }

  /* quote.batch 的逐 id 候选链（ADR D20）：声明 batch ∧ 覆盖该资产 ∧ 已启用，候选上限按 id 独立计。 */
  function batchChains(request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    const order = registry.routes && registry.routes["quote.batch"] ? registry.routes["quote.batch"] : [];
    const chains = new Map();
    for (const id of request.instrumentIds || []) {
      const chain = [];
      for (const pid of order) {
        const p = byId.get(pid);
        if (!p || enabled[p.id] !== true) continue;
        if (!p.declares("quote.batch", id)) continue;
        chain.push(p);
        if (chain.length >= MKT_LIMITS.candidatesMax) break;
      }
      chains.set(id, chain);
    }
    return chains;
  }

  /* 一次候选尝试：熔断闸门→凭据→预算余量→deadline→并发闸→执行→校验→熔断记分。
   * attemptReq 是本次尝试的请求形态（单资产或批子集），validate 的资产核对也按它。
   * ADR D24：每个候选发起前记录「实际源 + 实际凭据档」的 epoch 快照（fenceCapture），结算
   * （熔断记分）前校验（fenceValid）——混档候选链逐候选记录，不再把链上多档坍缩成一个键；
   * 旧代成功照常交付调用方但不记熔断成功（stale 标记交给 facade 抑制缓存/事件），旧代失败
   * 不推进熔断。另为本候选建独立中止句柄并按源登记（tagInflight）：applyConfig 禁用单源时
   * 只中止该源的在途，其它源不动。
   * 返回 {state:"ok", payload, profile, token, stale?} | {state:"err", err, skip, stale?}（skip=true
   * 记 fallbackFrom 并换下一候选；provider 级取消——单源禁用放行排队 waiter、候选代际失效——也走
   * 这条：外部码仍 cancelled（16 码表「停用中止」），detail="provider-cancelled" 供链上识别）|
   * {state:"stop", err, skip?}（收口路径分两条：deadline-exhausted 无 skip——单链整链停、批量按该错
   * 收口未结算项；queue-full 带 skip——单链同样整链停，批量按组换下一候选逐项推进，不整批停）|
   * {state:"cancelled", err?}（用户取消 / 停用全线中止 / 所有权自证不过——管线级）。 */
  async function attemptOn(p, request, attemptReq) {
    const profile = profileFor(p.id);
    const token = typeof env.fenceCapture === "function" ? env.fenceCapture(p.id, profile) : null;
    /* 熔断闸门（market 维：批量候选显式带组市场，单资产取资产目录 exchange——D20 逐市场记分） */
    const market = attemptReq.market != null ? attemptReq.market : mktInstrumentMarket(attemptReq.instrument);
    const bkey = mktBreakerKey(p.id, request.capability, market, profile);
    const g = breaker.gate(bkey);
    /* gate 放行的是半开探针、而本候选在发起前就退出时，把探针槽位还回去（不计失败、不升冷却）；
     * 否则该键会一直停在 probeBusy，直到熔断器的探针租期兜底（services/01）。 */
    const dropProbe = () => { if (g.probe) breaker.releaseProbe(bkey); };
    /* 诊断探测绕过熔断 OPEN 与 quota 暂停（这正是它的用途）；auth 冻结与限流冻结不绕过。 */
    const probeBypass = !!request.probe && (g.detail === "circuit-open" || g.detail === "quota-paused");
    if (!g.allowed && !probeBypass) {
      const err = mktErr("unavailable", "provider unavailable", { detail: g.detail || "circuit-open" });
      if (g.retryAt != null) err.retryAt = g.retryAt;
      return { state: "err", err, skip: true };
    }
    /* 凭据（V4 三种模式）：none 不带；required 缺凭据不路由；optional（公开档可用）有则带、没有照常。 */
    const credMode = mktCredentialMode(p.id, p.manifest);
    const cred = credMode !== "none" ? credentialGet(profile) : null;
    if (credMode === "required" && !cred) {
      dropProbe();
      return { state: "err", err: mktErr("unconfigured", "credential missing for " + profile), skip: true };
    }
    /* 预算（先看余量；真实占用在每次 HTTP 发起前的同步临界区内，见 chargeHttp） */
    if (!budget.hasHeadroom(p.id, request.capability)) {
      dropProbe();
      return { state: "err", err: mktErr("budget", "local daily budget reached"), skip: true };
    }
    /* deadline：剩余不足以完成一个最小请求 → 不超发 */
    const remaining = request.deadlineAt - now();
    if (remaining < SVC_MIN_REQUEST_MS) {
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
    }
    /* 并发闸（全局 4 / 单源 2；ADR D22：队列硬上限 64、waiter 可取消、有绝对到期）。
     * 排队中取消/到点即时结算，不等闸位；queue-full 即时拒绝（不入队无限等，计诊断）。 */
    const slot = await gates.acquire(p.id, request.priority, { deadlineAt: request.deadlineAt, signal: request.signal });
    if (!slot.ok) {
      dropProbe();
      if (slot.reason === "queue-full") {
        metrics.counters.queueFull++;
        return { state: "stop", err: mktErr("unavailable", "queue full", { detail: "queue-full" }), skip: true };
      }
      if (slot.reason === "deadline") {
        return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
      }
      if (slot.reason === "provider-cancelled") {
        /* provider 级取消（单源禁用放行排队 waiter，ADR D24）：该候选跳过换下一候选、按项正常
         * 结算，不发请求——不把整链/整批拖成 cancelled（旧实现的兄弟组孤儿请求与白耗预算）。 */
        return { state: "err", err: mktErr("cancelled", "provider cancelled while queued", { detail: "provider-cancelled" }), skip: true };
      }
      return { state: "cancelled" };             // 用户取消 / 停用放行（管线级）
    }
    const afterWait = request.deadlineAt - now();
    if (request.signal && request.signal.aborted) {
      gates.release(p.id);
      dropProbe();
      return { state: "cancelled" };             // 管线级取消（用户/停用全线中止）
    }
    if (token && typeof env.fenceValid === "function" && !env.fenceValid(token)) {
      /* 候选代际在排队/放行间隙失效（单源禁用、换凭据）：provider 级取消——跳过本候选换下一候选，
       * 不发请求；管线级取消（signal 已中止）在上一分支已收场。 */
      gates.release(p.id);
      dropProbe();
      return { state: "err", err: mktErr("cancelled", "provider superseded", { detail: "provider-cancelled" }), skip: true };
    }
    if (afterWait < SVC_MIN_REQUEST_MS) {
      gates.release(p.id);
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }), skip: true };
    }
    /* 本候选的在途中止句柄：链到管线 signal（用户取消/停用全线中止），并按源登记——
     * 单源禁用只中止该源（attemptCtrl 收到 abort 后 execute 按本候选失败收场，管线继续）。 */
    const attemptCtrl = typeof AbortController === "function" ? new AbortController() : null;
    let onPipelineAbort = null;
    if (attemptCtrl) {
      if (request.signal) {
        if (request.signal.aborted) { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } }
        else {
          onPipelineAbort = () => { try { attemptCtrl.abort(); } catch (e) { /* 已毁 */ } };
          request.signal.addEventListener("abort", onPipelineAbort, { once: true });
        }
      }
      if (typeof env.tagInflight === "function") env.tagInflight(p.id, attemptCtrl);
    }
    const settleAttempt = () => {
      if (attemptCtrl && typeof env.untagInflight === "function") env.untagInflight(p.id, attemptCtrl);
      if (onPipelineAbort && request.signal) {
        try { request.signal.removeEventListener("abort", onPipelineAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    /* 游标绑定：news 游标只回给绑定的 provider；绑定缺失（跨源/跨代/跨 feed）一律首屏
     * （契约分册 §3：旧草案把金十游标喂给东财 sortEnd 是真 bug，类型上禁止）。 */
    const cursorBound = !!(request.cursorBinding && request.cursorBinding.providerId === p.id);
    const reqParams = attemptReq.params && attemptReq.params.cursor != null && !cursorBound
      ? Object.assign({}, attemptReq.params, { cursor: null })
      : attemptReq.params;
    /* 所有权自证（架构分册 §5.4）：被取代的旧 owner 不再发请求——按 cancelled 结算（与 fence 同一条出口），
     * 不计预算、不计熔断。 */
    if (typeof env.upstreamAllowed === "function" && !env.upstreamAllowed()) {
      gates.release(p.id);
      dropProbe();
      settleAttempt();
      return { state: "cancelled" };
    }
    /* ADR D22：预算按真实出网 HTTP 计——execute 不再占预算，providerExecutions 单独只进诊断；
     * chargeHttp 在每次真实 HTTP 发起前的同步临界区内检查+占用（transport/02 的 beforeHttp）。 */
    metrics.counters.upstreamRequests++;
    metrics.counters.providerExecutions++;
    const chargeHttp = () => {
      if (!budget.charge(p.id, request.capability)) return false;   // 检查+占用同一段同步代码，无并发超发
      metrics.counters.httpAttempts++;                              // 被拒的 HTTP 没发起，不计
      return true;
    };
    const call = {
      transport: env.transportGet(),
      /* 本候选的 signal：管线中止（用户取消/停用）与单源禁用（abortProviderInflight）都经它中止 execute；
       * 排队等待仍用管线 signal（gates waiter，见上）。 */
      signal: attemptCtrl ? attemptCtrl.signal : (request.signal || null),
      deadlineMs: Math.min(MKT_LIMITS.requestMs, afterWait),
      now: now(),
      credential: cred,
      profile,
      beforeHttp: chargeHttp,
    };
    const t0 = now();
    try {
      let payload = await p.execute({
        capability: attemptReq.capability,
        instrumentId: attemptReq.instrumentId || null,
        instrument: attemptReq.instrument || null,
        instrumentIds: attemptReq.instrumentIds || null,
        params: reqParams || {},
      }, call);
      /* 单资产报价的两种返回形状归一：V4 新适配器给 { quote }，旧批次给 { quotes:[q] }——引擎内统一成后者。 */
      if (attemptReq.capability === "quote.latest" && payload && typeof payload === "object" &&
          !Array.isArray(payload.quotes) && payload.quote && typeof payload.quote === "object") {
        payload = Object.assign({}, payload, { quotes: [payload.quote] });
      }
      metrics.recordLatency(Math.max(0, now() - t0));
      if (validate) validate(attemptReq.capability, payload, attemptReq);   // 漂移 → invalid_data（瞬败）
      gates.release(p.id);
      settleAttempt();
      /* ADR D24：结算前校验快照——旧代成功交付调用方（调用方拿到自己那代的结果，MC-SVC-02），
       * 但不记熔断成功、不写缓存不发事件（stale 标记交给 facade）。 */
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      if (!stale) breaker.recordSuccess(bkey);
      return { state: "ok", payload, profile, token, stale };
    } catch (e) {
      gates.release(p.id);
      settleAttempt();
      const err = e instanceof MarketError ? e : mktErr("network", "provider failed");
      if (err.code === "cancelled" || (request.signal && request.signal.aborted)) {
        breaker.recordInconclusive(bkey);
        /* 管线级取消（用户/停用）→ 整链收场；只有本候选被中止（单源禁用）→ 按本候选失败换下一候选。 */
        if (request.signal && request.signal.aborted) {
          return { state: "cancelled", err: err.code === "cancelled" ? err : mktErr("cancelled") };
        }
        return { state: "err", err, skip: true };
      }
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      /* ADR D21：到达上游的真实 timeout 是瞬时失败，CLOSED 态按瞬败计数（连续 3 次 OPEN）；
       * recordInconclusive 只留给「没到上游」的结算（排队取消、deadline-exhausted、半开态本地取消）。
       * recordFailure 对 probing 态的任何瞬败（含 timeout）转回 OPEN——半开探针超时语义不变（MC-SVC-11）。 */
      if (!stale) breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });   // 旧代失败不推进熔断（D24）
      if (err.code === "rate_limit" && err.retryAt == null && err.retryAfterMs != null) {
        err.retryAt = now() + err.retryAfterMs;   // 结果里的 retryAt 回传（总纲 §7）
      }
      if (!stale && SVC_TRANSIENT_CODES.indexOf(err.code) >= 0) metrics.counters.failures++;
      return { state: "err", err, skip: true, stale };   // stale 上浮：facade 据此抑制旧代失败的系统事件（D24 结算面）
    }
  }

  function chainTail(lastErr, fallbackFrom, cancelled, stale) {
    /* 链尾：budget 静默让位不可用时并入 unavailable（契约分册 §7），detail 保留区分。
     * stale：最后一个失败候选的代际已失效（旧代失败）——facade 据此不发系统事件（D24 结算面）。 */
    let finalErr = lastErr || mktErr("unavailable", "all candidates failed");
    if (finalErr.code === "budget") finalErr = mktErr("unavailable", "local budget exhausted", { detail: "budget" });
    return { ok: false, cancelled, fallbackFrom, error: finalErr, stale: stale === true };
  }

  async function run(request) {
    /* BatchPlanner（ADR D20）：quote.batch 按「声明 ∧ 覆盖」分组拆批，不再要求单源覆盖全部 ids。 */
    if (request.capability === "quote.batch" && !request.probe) return runBatch(request);
    const chain = chainFor(request.capability, request);
    if (!chain.length) {
      return { ok: false, fallbackFrom: [], error: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }) };
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    for (const p of chain) {
      const r = await attemptOn(p, request, {
        capability: request.capability,
        instrumentId: request.instrumentId || null,
        instrument: request.instrument || null,
        instrumentIds: null,
        params: request.params,
      });
      if (r.state === "ok") return { ok: true, payload: r.payload, providerId: p.id, fallbackFrom, fenceToken: r.token, stale: !!r.stale };
      if (r.state === "cancelled") {
        cancelled = true;
        lastErr = r.err || lastErr;
        break;
      }
      if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
      if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
      if (r.state === "stop") break;             // deadline-exhausted / queue-full：整链停
    }
    return chainTail(lastErr, fallbackFrom, cancelled, lastErrStale);
  }

  /* BatchPlanner（ADR D20）：输入 ids（已去重保输入序、≤32）+ 总 deadline。每轮把未结算 ids 按
   * 「各自当前候选」分组（同源同市场一组 ≤ 一次批量请求，熔断键的 market 维随组），组间并行；
   * 组内成功保留、组失败只让该组走下一候选（候选上限 3 按 id 独立计），响应里缺失的单项也只回退
   * 该项。输出按输入首次出现顺序逐项信封数据（facade 组装）；unknown id 由 facade 标 unsupported，
   * 到不了这里。 */
  async function runBatch(request) {
    const ids = request.instrumentIds || [];
    const chains = batchChains(request);
    const cursor = new Map();
    const settled = new Map();                 // id → {item, providerId} | {err, providerId}
    const perFallback = new Map();             // id → [providerId...]（按尝试顺序）
    let pending = [];
    const singles = [];                       // 没有批量候选、但有单资产报价候选的项（V4 逐项回退）
    for (const id of ids) {
      cursor.set(id, 0);
      perFallback.set(id, []);
      if ((chains.get(id) || []).length) pending.push(id);
      else if (chainFor("quote.latest", { instrumentId: id }).length) singles.push(id);
      else settled.set(id, { err: mktErr("unavailable", "no approved provider", { detail: "no-approved-provider" }), providerId: null });
    }
    const fallbackFrom = [];
    let lastErr = null;
    let lastErrStale = false;
    let cancelled = false;
    let stopErr = null;
    let guard = 0;
    /* 单资产回退项与批量组并行发起（共用本请求的 deadline / signal）；每项一条完整的 quote.latest 候选链。
     * 请求形态换成单资产：capability / instrumentId 归位，批量的 instrumentIds 参数不带过去。 */
    const singleRuns = singles.length ? Promise.all(singles.map((id) =>
      run(Object.assign({}, request, { capability: "quote.latest", instrumentId: id, instrumentIds: null, params: {} }))
        .then((r) => ({ id, r }))
        .catch((e) => ({ id, r: { ok: false, cancelled: false, fallbackFrom: [], error: e instanceof MarketError ? e : mktErr("network", "provider failed") } })))) : null;
    while (pending.length && !cancelled && !stopErr && guard++ <= MKT_LIMITS.candidatesMax + 1) {
      /* 按各 id 当前候选分组：同源同市场一组，组内一次批量请求（≤ 该源上限，输入本身 ≤32）。
       * 分组键含 market 维（D20：熔断按 (provider,capability,market,profile) 逐市场记分）——
       * 同源同能力跨市场的资产不并组，否则组级失败/熔断会跨市场牵连。 */
      const groups = new Map();
      for (const id of pending) {
        const p = chains.get(id)[cursor.get(id)];
        const market = mktInstrumentMarket(mktInstrumentOf(id));
        const gk = p.id + "|" + market;
        if (!groups.has(gk)) groups.set(gk, { provider: p, market, ids: [] });
        groups.get(gk).ids.push(id);
      }
      const outcomes = await Promise.all(Array.from(groups.values()).map((grp) =>
        attemptOn(grp.provider, request, {
          capability: "quote.batch",
          instrumentId: null,
          instrument: null,
          instrumentIds: grp.ids,
          market: grp.market,
          params: request.params,
        }).then((r) => ({ grp, r })).catch((e) => ({
          grp,
          r: { state: "err", err: e instanceof MarketError ? e : mktErr("network", "provider failed"), skip: true },
        })),
      ));
      const nextPending = [];
      for (const { grp, r } of outcomes) {
        const p = grp.provider;
        if (r.state === "ok") {
          /* 响应按 id 归位：请求子集之外的多余行已由 validate 拒（asset-mismatch → 整组瞬败）。 */
          const got = new Map();
          const rows = r.payload && Array.isArray(r.payload.quotes) ? r.payload.quotes : [];
          for (const item of rows) {
            if (item && item.instrumentId != null && grp.ids.indexOf(item.instrumentId) >= 0) got.set(item.instrumentId, item);
          }
          for (const id of grp.ids) {
            const item = got.get(id);
            if (item) {
              settled.set(id, { item, providerId: p.id, token: r.token });
            } else {
              /* 单项缺失只回退该项（ADR D20：单项失败不拖垮其它项）。 */
              const fb = perFallback.get(id);
              if (fb.indexOf(p.id) < 0) fb.push(p.id);
              if (fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
              const ci = cursor.get(id);
              if (ci + 1 < chains.get(id).length) { cursor.set(id, ci + 1); nextPending.push(id); }
              else settled.set(id, { err: mktErr("unavailable", "no data"), providerId: p.id });
            }
          }
          continue;
        }
        if (r.state === "cancelled") {
          cancelled = true;
          lastErr = r.err || lastErr;
          break;
        }
        if (r.err) { lastErr = r.err; lastErrStale = r.stale === true; }
        if (r.skip && fallbackFrom.indexOf(p.id) < 0) fallbackFrom.push(p.id);
        for (const id of grp.ids) {
          const fb = perFallback.get(id);
          if (fb.indexOf(p.id) < 0) fb.push(p.id);
          const ci = cursor.get(id);
          if (r.state === "stop" && !r.skip) {   // deadline-exhausted：整批收口，未结算项按该错结算（queue-full 带 skip 走下一候选）
            stopErr = r.err;
          } else if (ci + 1 < chains.get(id).length) {
            cursor.set(id, ci + 1);
            nextPending.push(id);
          } else {
            settled.set(id, { err: r.err || mktErr("unavailable", "all candidates failed"), providerId: p.id });
          }
        }
        if (stopErr) break;
      }
      pending = nextPending;
    }
    if (cancelled) {
      return { ok: false, cancelled: true, fallbackFrom, error: lastErr && lastErr.code === "cancelled" ? lastErr : mktErr("cancelled") };
    }
    for (const id of pending) {                  // stop 退出时的残留（组内未结算项）
      if (!settled.has(id)) settled.set(id, { err: stopErr || mktErr("unavailable", "all candidates failed"), providerId: chains.get(id)[cursor.get(id)] ? chains.get(id)[cursor.get(id)].id : null });
    }
    if (singleRuns) {
      /* 单资产回退项归位：成功的报价行与批量组的行同一形状（assembleBatchItems 统一组装）；该项的回退记录、
       * 取消与错误语义与批量组一致（单项取消 → 整批取消；失败只结算该项）。 */
      const settledSingles = await singleRuns;
      for (const { id, r } of settledSingles) {
        const fb = perFallback.get(id);
        for (const pid of r.fallbackFrom || []) {
          if (fb.indexOf(pid) < 0) fb.push(pid);
          if (fallbackFrom.indexOf(pid) < 0) fallbackFrom.push(pid);
        }
        if (r.ok) {
          const rows = r.payload && Array.isArray(r.payload.quotes) ? r.payload.quotes : [];
          const item = rows.find((x) => x && x.instrumentId === id) || null;
          if (item) settled.set(id, { item, providerId: r.providerId, token: r.fenceToken });
          else settled.set(id, { err: mktErr("unavailable", "no data"), providerId: r.providerId });
        } else {
          if (r.cancelled) cancelled = true;
          if (r.error) { lastErr = r.error; lastErrStale = r.stale === true; }
          settled.set(id, { err: r.error || mktErr("unavailable", "all candidates failed"), providerId: null });
        }
      }
    }
    const items = [];
    let anyOk = false;
    let firstErr = null;
    for (const id of ids) {
      const s = settled.get(id);
      if (!s) break;                             // 不会发生：上面的残留循环保证全覆盖
      /* 成功项也带逐项 fallback（契约分册 §5：尝试过且失败者写入 source.fallbackFrom——回退成功项同样尝试过失败源）。 */
      if (s.item) { anyOk = true; items.push({ instrumentId: id, item: s.item, providerId: s.providerId, fenceToken: s.token, fallback: perFallback.get(id) || [] }); }
      else {
        if (!firstErr) firstErr = s.err;
        items.push({ instrumentId: id, err: s.err, providerId: s.providerId, fallback: perFallback.get(id) || [] });
      }
    }
    if (!anyOk) {
      /* 全部项失败 → 走链尾语义（facade 按 last-good / unavailable 收口）。 */
      return chainTail(lastErr || firstErr || mktErr("unavailable", "all candidates failed"), fallbackFrom, false, lastErrStale);
    }
    return { ok: true, batch: true, items, fallbackFrom };
  }

  /* 指定多个源各跑一次（V4 在线检索扇出 / 日历多源合并）：每个源独立过 attemptOn（熔断/预算/并发闸
   * 一个不绕），并行发起（并发闸全局 4 / 单源 2 仍然兜底），不做候选截断、不做回退；
   * 逐源回 { providerId, ok, payload | error, fenceToken, cancelled? }，顺序 = 入参顺序。
   * 未启用或未声明的源不发起（ok:false，detail=not-active）；管线级取消逐源标 cancelled，不静默吞掉。 */
  async function runProviders(providerIds, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    const uniq = [];
    for (const pid of Array.isArray(providerIds) ? providerIds : []) {
      if (typeof pid !== "string" || uniq.indexOf(pid) >= 0) continue;
      uniq.push(pid);
    }
    return Promise.all(uniq.map(async (pid) => {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true || !p.declares(request.capability, request.instrumentId || null)) {
        return { providerId: pid, ok: false, error: mktErr("unavailable", "provider not active", { detail: "not-active" }) };
      }
      const r = await attemptOn(p, request, {
        capability: request.capability,
        instrumentId: request.instrumentId || null,
        instrument: request.instrumentId ? mktInstrumentOf(request.instrumentId) : null,
        instrumentIds: null,
        params: request.params,
      });
      if (r.state === "ok") return { providerId: pid, ok: true, payload: r.payload, fenceToken: r.token };
      if (r.state === "cancelled") {
        return { providerId: pid, ok: false, cancelled: true, error: r.err || mktErr("cancelled") };
      }
      return { providerId: pid, ok: false, error: r.err || mktErr("unavailable", "candidate failed") };
    }));
  }

  return { run, runProviders, chainFor };
}
/* services/05-facade.cjs —— 服务门面 mktCreateService(deps)（总纲 §4.1 冻结签名）。
 * deps 全部可注入：now / transport / lookupImpl / registry / budgetStore / jitter / log /
 * onEvent（另有 admission/config：登记表归服务所有，按这两项装配，routes 或启用状态变了就重建；
 * 注入了 registry 的夹具不重建）。硬规则：
 * - disable()/dispose() 返回时不留定时器、socket、句柄、在途请求；
 * - 旧 generation 的迟到结果既不写缓存也不发事件；
 * - 凭据撤销只重置对应凭据档的代际，不重置本地预算；
 * - refresh() 绕过 L2 TTL，不绕过熔断/预算/并发。
 * V4.0（2026-12-09）增量规则：
 * - 按页按周期刷新：refresh scope = chip / watchlist / quote / calendar / news / macro；quote 带 period 时只请求
 *   当前周期（日/周/月 K 不发隐藏的分时请求，R08）；周/月 K 由日线在引擎内聚合（mktAggregateOhlc）；
 * - 排程分片：quote.batch 一律按 32 项分片（R09），高频标的与预警规则标的走芯片级间隔；
 * - 日历动态 TTL：缓存写入时按事件临近程度定 TTL（R11）；日历是多源合并（零网络的内置央行日程 + 在册源）；
 * - 逐资产交易状态：每条报价按其交易所挂经验证交易时钟（R12），时钟不认识的交易所 → unknown；
 * - 本地能力零请求：trading.clock（可选上游假日交叉核对）、instrument.search（online=true 才逐源扇出）。 */
"use strict";

function mktCreateService(deps) {
  const d = deps == null ? {} : deps;
  const now = typeof d.now === "function" ? d.now : Date.now;
  const jitter = typeof d.jitter === "function" ? d.jitter : Math.random;
  const log = d.log && typeof d.log === "object" ? d.log : { info() {}, warn() {}, error() {} };
  const onEvent = typeof d.onEvent === "function" ? d.onEvent : null;
  const mktCrypto = require("node:crypto");
  // admission 没传才用受审登记表；传了但不是非空数组 → 一个都不登记（与 mktBuildRegistry 同口径，MC-SVC-54）
  const admissionTable = d.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(d.admission) ? d.admission : []);
  const transportRef = d.transport || null;

  /* ---------- ADR D27（V3.1 E06；2026-12-07 修订）：逐源同意记录第三道门（登记装配的单一执行点） ----------
   * cfg.market_provider_consents 存在（键在）即进入三道门：有记录时 admission 必须等于该源**当前**登记状态
   * 才登记（准入状态变化后旧记录不再联网，fail-closed）；**记录缺失**的 APPROVED 源放行——2026-12-07
   * 维护者决定「已准入的数据源默认开启」，默认启用不经显式开关、没有记录，不能再当未同意挡掉；
   * 显式开关仍照旧写记录。BLOCKED 源缺记录照旧挡（本就被第一道门拦）。
   * cfg 不带 consents 键 → 旧行为（登记 × 启用两道门，旧调用方/测试兼容；生产链 applyConfig 必带）。
   * 登记表归服务所有：两处装配点都传过滤后的准入表。 */
  let consentMap = null;             // null = 调用方没带 consents 键（两道门）；对象 = 三道门生效
  function consentsInto(cfg) {
    if (cfg == null || mktIsOwn(cfg, "market_provider_consents") === undefined) { consentMap = null; return; }
    const c = mktIsOwn(cfg, "market_provider_consents");
    consentMap = c && typeof c === "object" && !Array.isArray(c) ? c : Object.create(null);
  }
  function consentAllows(rec) {
    if (consentMap === null) return true;                       // 两道门（兼容）
    const recCfg = mktIsOwn(consentMap, rec.id);
    if (!recCfg || typeof recCfg !== "object") return rec.admission === "APPROVED";   // 缺记录：已准入源默认开启放行；BLOCKED 照挡
    return recCfg.admission === rec.admission;                  // 有记录：必须与当前登记状态一致（含「曾经 enabled 后被改判」的恢复路径）
  }
  function consentedAdmissionTable() {
    if (consentMap === null) return admissionTable;
    const out = [];
    for (const rec of admissionTable) {
      if (rec && consentAllows(rec)) out.push(rec);
    }
    return out;
  }
  let lastConsentSig = null;         // 各源「记录匹配当前登记状态」的指纹：applyConfig 只改 consent 也触发重建
  function consentSignature() {
    if (consentMap === null) return "-";
    const parts = [];
    for (const rec of admissionTable) parts.push(rec && rec.id ? (consentAllows(rec) ? "1" : "0") : ".");
    return parts.join("");
  }

  let disposed = false;
  let enabled = false;
  let generation = 1;
  const startedAt = now();
  const epochs = new Map();          // credentialProfile → epoch（凭据档代际）
  const sourceEpochs = new Map();    // providerId → epoch（源配置代际：单源禁用 bump，ADR D24）
  const credentials = new Map();     // profile → token string|null
  const enabledSet = Object.create(null);   // providerId → true
  let refreshBaseSeconds = 30;
  let routeOverride = null;
  const initialConfig = d.config == null ? {} : d.config;
  consentsInto(initialConfig);   // 先吸收同意记录：登记表装配就要过第三道门（ADR D27）
  lastConsentSig = consentSignature();
  /* needsCredential 源（金十）的凭据门：登记装配时没有可用凭据就不登记（2026-12-07 用户自备 Token 模式）；
   * setCredential 变更凭据档后按指纹变化重建登记表（见 rebuildRegistry / setCredential）。 */
  function credentialPresent(profile) {
    const v = credentials.has(profile) ? credentials.get(profile) : null;
    return typeof v === "string" && v.length > 0;
  }
  /* 凭据指纹：需凭据源（在场与否决定在不在册）与可选凭据源（coingecko / fred：能力面随凭据变化，
     如 FRED 的日历通道）都计入——这两类源的凭据一变登记表就要重建。 */
  function credentialSignature() {
    const parts = [];
    for (const rec of admissionTable) {
      const tracked = rec && (rec.needsCredential === true || mktIsOwn(MKT_CREDENTIAL_OPTIONAL, rec.id) === true);
      parts.push(tracked ? (credentialPresent(rec.id) ? "1" : "0") : ".");
    }
    return parts.join("");
  }
  let lastCredSig = credentialSignature();
  /* V4 自定义资产（用户经在线检索添加）：构造即登记——owner 失而复得会新建服务实例，登记表必须从配置重建。
     全进程一张表（单 owner）；本实例登记过的，dispose 时清空，避免测试夹具之间串台。 */
  let customOwned = false;
  if (initialConfig && Array.isArray(initialConfig.market_instruments_custom)) {
    mktRegisterCustomInstruments(initialConfig.market_instruments_custom);
    customOwned = true;
  }
  let registry = d.registry || mktBuildRegistry({ config: initialConfig, admission: consentedAdmissionTable(), credentialGet: credentialPresent, instruments: mktAllInstruments() });
  configProvidersInto(initialConfig);

  const cache = mktCreateCache({ now });
  const flights = mktCreateFlights();
  const breaker = mktCreateBreaker({ now, jitter });
  const budget = mktCreateBudget({ now, budgetStore: d.budgetStore });
  const gates = mktCreateGates({ now });
  const metrics = mktCreateMetrics({ now });
  const demands = new Map();         // subscriberId → demand
  // 快讯续页句柄注册表（D17，2026-12-06）：句柄 → {providerId, queryHash, generation, expiresAt, 上游真实游标}。
  // ≤128 条 LRU、单条 TTL 30 分钟（取用时惰性检查）、clearCache/dispose 同步清空；上游 token 只存在这里，不出引擎。
  const newsHandles = new Map();
  let subSeq = 0;
  let probeNotBefore = 0;           // 诊断探测冷却到期时刻（service.probe）

  const SVC_PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "news.search", "macro.series", "fundamental.snapshot"];
  const SVC_PROBE_COOLDOWN_MS = 60 * 1000;
  const SVC_NEWS_HANDLE_MAX = 128;
  const SVC_NEWS_HANDLE_TTL_MS = 30 * 60 * 1000;

  const router = mktCreateRouter({
    now,
    registryGet: () => registry,
    enabledGet: () => enabledSet,
    breaker,
    budget,
    gates,
    metrics,
    validate: validatePayload,
    credentialGet: (profile) => (credentials.has(profile) ? credentials.get(profile) : null),
    profileFor,
    /* ADR D24：逐候选 epoch fence——每个候选发起前记录「实际源 + 实际凭据档」快照，
     * 结算前校验。凭据档代际管换凭据；源配置代际管单源禁用（互不牵连其它源）。 */
    fenceCapture: fenceTokenCapture,
    fenceValid: fenceTokenValid,
    tagInflight(providerId, ctrl) {
      let set = inflightByProvider.get(providerId);
      if (!set) { set = new Set(); inflightByProvider.set(providerId, set); }
      set.add(ctrl);
    },
    untagInflight(providerId, ctrl) {
      const set = inflightByProvider.get(providerId);
      if (set) { set.delete(ctrl); if (!set.size) inflightByProvider.delete(providerId); }
    },
    transportGet: () => transportRef,
    // 引擎注入的所有权自证钩子（架构分册 §5.4）：排程 / 订阅路径发起每一笔上游请求前先问一次
    upstreamAllowed: typeof d.upstreamAllowed === "function" ? d.upstreamAllowed : null,
  });

  function profileFor(providerId) {
    const p = mktIsOwn(MKT_CREDENTIAL_PROFILES, providerId);
    return p || "anon";
  }
  function epochOf(profile) {
    return epochs.has(profile) ? epochs.get(profile) : 0;
  }
  /* ADR D24：逐候选 epoch fence 快照与校验（facade 作用域；router env 与结算路径共用）。
   * credEpoch 管换凭据（setCredential bump），srcEpoch 管单源禁用（applyConfig bump）。 */
  function fenceTokenCapture(providerId, profile) {
    return {
      providerId,
      profile,
      credEpoch: disposed ? -1 : epochOf(profile),
      srcEpoch: disposed ? -1 : (sourceEpochs.get(providerId) || 0),
    };
  }
  function fenceTokenValid(token) {
    if (disposed || !token) return false;
    return token.credEpoch === epochOf(token.profile) && token.srcEpoch === (sourceEpochs.get(token.providerId) || 0);
  }
  function bumpEpoch(profile) {
    epochs.set(profile, (epochs.get(profile) || 0) + 1);
    generation++;
    for (const dm of demands.values()) dm.generation = generation;
  }

  function configProvidersInto(cfg) {
    const providers = cfg && cfg.providers && typeof cfg.providers === "object" ? cfg.providers : {};
    consentsInto(cfg);
    for (const key of Object.keys(enabledSet)) delete enabledSet[key];
    for (const rec of admissionTable) {
      if (!rec || rec.admission !== "APPROVED") continue;
      const c = mktIsOwn(providers, rec.id);
      if (c && c.enabled === true) enabledSet[rec.id] = true;
    }
    if (typeof cfg.refreshBaseSeconds === "number" && Number.isFinite(cfg.refreshBaseSeconds)) {
      refreshBaseSeconds = Math.min(120, Math.max(30, Math.floor(cfg.refreshBaseSeconds)));
    }
    if (cfg.routes && typeof cfg.routes === "object") routeOverride = cfg.routes;
  }


  /* ---------- 事件 ---------- */

  function emitUpdate(evtBase) {
    if (disposed || !onEvent || !enabled) return;
    const evt = {
      type: "update",
      at: now(),
      generation,
      capability: evtBase.capability || null,
      instrumentIds: evtBase.instrumentIds || [],
      providerId: evtBase.providerId || null,
    };
    for (const dm of demands.values()) {
      if (dm.generation !== generation) continue;                    // 旧代需求不投递
      if (Array.isArray(dm.capabilities) && dm.capabilities.indexOf(evt.capability) < 0) continue;
      if (Array.isArray(dm.ids) && dm.ids.length && evt.instrumentIds.length &&
        !evt.instrumentIds.some((id) => dm.ids.indexOf(id) >= 0)) continue;
      try { onEvent(Object.assign({}, evt, { subscriberId: dm.subscriberId })); } catch (e) { /* 回调自吞 */ }
    }
  }

  function emitSystem(type, providerId) {
    if (disposed || !onEvent) return;
    try {
      onEvent({ type, at: now(), generation, providerId: providerId || null, capability: null, instrumentIds: [] });
    } catch (e) { /* 自吞 */ }
  }

  /* ---------- 查询校验与键 ---------- */

  function validateQuery(queryArg) {
    const q = queryArg == null ? {} : queryArg;
    if (!q || typeof q !== "object") return { ok: false, reason: "query-not-object" };
    const capability = q.capability;
    if (typeof capability !== "string" || MKT_CAPABILITIES_STAGE_A.indexOf(capability) < 0) {
      return { ok: false, reason: "unknown-capability" };
    }
    const pv = mktValidateQueryParams(capability, q.params);
    if (!pv.ok) return { ok: false, reason: pv.reason };
    if (capability !== "instrument.search" && capability !== "calendar.economic" &&
      capability !== "news.feed" && capability !== "news.search" && capability !== "quote.batch" &&
      capability !== "trading.clock" && capability !== "calendar.trading" &&
      !q.instrumentId) {
      return { ok: false, reason: "missing:instrumentId" };
    }
    if (capability === "calendar.economic" && (pv.normalized.fromMs != null || pv.normalized.toMs != null)) {
      const lo = pv.normalized.fromMs;
      const hi = pv.normalized.toMs;
      if (lo == null || hi == null || hi <= lo || hi - lo > MKT_LIMITS.calendarWindowMaxMs ||
          lo > now() + 400 * 24 * 3600e3) {
        return { ok: false, reason: "range:calendarWindow" };
      }
    }
    if (q.instrumentId != null && typeof q.instrumentId !== "string") return { ok: false, reason: "type:instrumentId" };
    const requestId = mktValidateRequestId(q.requestId);
    if (requestId == null) return { ok: false, reason: "type:requestId" };
    const qr = q.qualityRequirement == null ? null : String(q.qualityRequirement);
    if (qr != null && qr !== "fresh") return { ok: false, reason: "enum:qualityRequirement" };
    return {
      ok: true,
      query: {
        capability,
        instrumentId: q.instrumentId || null,
        instrumentIds: pv.normalized.instrumentIds || null,
        params: pv.normalized,
        requestId,
        qualityRequirement: qr,
      },
    };
  }

  function cacheKeyOf(capability, q) {
    if (capability === "quote.latest") return { bucket: "quote", key: q.instrumentId, idKey: q.instrumentId };
    if (capability === "quote.batch") {
      const ids = (q.instrumentIds || []).slice().sort();
      return { bucket: "quote", key: "batch|" + ids.join(","), idKey: "batch:" + ids.join(",") };
    }
    if (capability === "chart.intraday") {
      /* ADR D23：键含 range|points——points=60 的请求不得命中 points=480 的缓存（三源都按
       * points 切片，键漏 points 会把 480 点序列当 60 点结果返回且出口无裁剪）。
       * sparkline（改写为 chart.intraday、params 只有 range+buckets）与缺省分时同键共享。 */
      const range = q.params && q.params.range ? q.params.range : "1d";
      const points = q.params && q.params.points != null ? q.params.points : "";
      return { bucket: "intraday", key: q.instrumentId + "|" + range + "|" + points, idKey: q.instrumentId + "|" + range + "|" + points };
    }
    if (capability === "chart.ohlc") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
      /* V4：键含 interval 与 adjust——周线请求不得命中日线缓存（聚合只在出口按请求做）。 */
      const interval = q.params && q.params.interval ? q.params.interval : "1d";
      const adjust = q.params && q.params.adjust ? q.params.adjust : "none";
      return { bucket: "ohlc", key: q.instrumentId + "|" + limit + "|" + interval + "|" + adjust, idKey: q.instrumentId + "|ohlc|" + limit + "|" + interval + "|" + adjust };   // 独立桶：不挤占分时
    }
    if (capability === "macro.series") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
      return { bucket: "macro", key: q.instrumentId + "|" + limit, idKey: q.instrumentId + "|macro|" + limit };
    }
    if (capability === "fundamental.snapshot") {
      return { bucket: "fundamental", key: q.instrumentId, idKey: q.instrumentId + "|fundamental" };
    }
    if (capability === "calendar.trading") {
      const ex = q.params && q.params.exchange ? String(q.params.exchange) : "";
      return { bucket: "calendar", key: "trading|" + ex, idKey: "cal:trading|" + ex };
    }
    if (capability === "calendar.economic") {
      const range = q.params && q.params.range ? q.params.range : "today";
      const kw = q.params && q.params.keyword ? q.params.keyword : "";
      /* minImportance 与 keyword 都是装配时的本地过滤，过滤后的结果才进缓存：键里必须带它，
       * 否则先查「重要性≥3」的把过滤后的子集缓存 6 小时，之后不带过滤的查询命中同一个键。 */
      const imp = q.params && q.params.minImportance != null ? q.params.minImportance : "";
      /* V4：显式时间窗进键——不同窗口的合并结果不得互相命中。 */
      const win = q.params && q.params.fromMs != null ? "|" + q.params.fromMs + "-" + q.params.toMs : "";
      return { bucket: "calendar", key: range + "|" + kw + "|" + imp + win, idKey: "cal:" + range + "|" + kw + "|" + imp + win };
    }
    if (capability === "news.feed" || capability === "news.search") {
      const hash = svcStableHash(capability + "|" + JSON.stringify(q.params || {}));
      /* feedHash 是不含 cursor 的 feed 身份：游标绑定（NewsPage.cursor）只在
       * 同 provider + 同 feed + 同 generation 下可用（契约分册 §3）。 */
      const feedParams = Object.assign({}, q.params || {});
      delete feedParams.cursor;
      const feedHash = svcStableHash(capability + "|" + JSON.stringify(feedParams));
      return { bucket: "news", key: hash, idKey: "news:" + feedHash, queryHash: feedHash };
    }
    return { bucket: "quote", key: String(q.instrumentId || ""), idKey: String(q.instrumentId || "") };
  }

  function ttlMsFor(capability, scenario, visibility) {
    let ttl;
    if (capability === "quote.latest") ttl = scenario === "chip" ? refreshBaseSeconds * 1000 : MKT_TTL.watchlistMs;
    else if (capability === "quote.batch") ttl = MKT_TTL.watchlistMs;
    else if (capability === "chart.intraday") ttl = MKT_TTL.intradayMs;
    else if (capability === "chart.ohlc") ttl = MKT_TTL.ohlcMs;
    else if (capability === "calendar.economic") ttl = MKT_TTL.calendarMs;   // 上限；真实 TTL 在写入时按事件临近动态定（R11）
    else if (capability === "news.feed") ttl = MKT_TTL.newsMs;
    else if (capability === "news.search") ttl = MKT_TTL.newsSearchMs;
    else if (capability === "macro.series") ttl = 6 * 3600 * 1000;            // 宏观序列按日/月/季发布
    else if (capability === "fundamental.snapshot") ttl = 6 * 3600 * 1000;    // 基本面按季度更新
    else if (capability === "calendar.trading") ttl = 6 * 3600 * 1000;
    else ttl = MKT_TTL.watchlistMs;
    if (visibility === "background") ttl *= MKT_TTL.backgroundMultiplier;
    return ttl;
  }

  /* 合并键的凭据档：链上全部同档取该档；混合档按 "anon"（免费源优先路径不受影响）。 */
  function chainProfileOf(capability) {
    const order = registry.routes && registry.routes[capability] ? registry.routes[capability] : [];
    if (!order.length) return "anon";
    let profile = null;
    for (const pid of order) {
      const p = profileFor(pid);
      if (profile == null) profile = p;
      else if (profile !== p) return "anon";
    }
    return profile || "anon";
  }

  /* ---------- 结果组装 ---------- */

  function freshWarningFor(providerTimestamp, fetchedAt, warnings) {
    const fr = mktFreshnessOf(providerTimestamp, fetchedAt);
    if (fr === "delayed" && providerTimestamp != null && fetchedAt - providerTimestamp > MKT_LIMITS.freshness.delayedMs) {
      warnings.push("old-provider-time");
    }
    return fr;
  }

  /* 经验证交易时钟（V4 R12）：每条报价按自己所属交易所取 marketStatus / marketSession。
   * 同一交易所 30 秒内复用快照（逐项重算 Intl 格式化在大批量下是纯浪费）；时钟不认识的交易所 → unknown/未验证。
   * 两维独立：报价 freshness（数据多新）与 marketStatus（交易所开没开）互不推导。 */
  const clockMemo = new Map();
  function marketStateOf(ins, at) {
    const ex = ins && typeof ins.exchange === "string" && ins.exchange ? ins.exchange : null;
    if (!ex) return { status: "unknown", session: null, verified: false, note: null };
    const slot = Math.floor((at == null ? now() : at) / 30000);
    const k = ex + "|" + slot;
    let snap = clockMemo.get(k);
    if (!snap) {
      if (clockMemo.size > 96) clockMemo.clear();
      snap = mktGetTradingClock(ex, at == null ? now() : at);
      clockMemo.set(k, snap);
    }
    const st = snap && typeof snap.status === "string" ? snap.status : "unknown";
    return {
      status: st === "pre" ? "pre-market" : st === "post" ? "post-market" : (st === "open" || st === "break" || st === "closed" ? st : "unknown"),
      session: snap && snap.sessionLabel != null ? String(snap.sessionLabel) : null,
      verified: !!(snap && snap.verified === true),
      note: snap && snap.calendarNote != null ? String(snap.calendarNote) : null,
    };
  }

  function assembleQuote(q, providerQuote, fetchedAt) {
    const ins = mktInstrumentOf(q.instrumentId);
    const warnings = [];
    if (ins && ins.unitUnverified) warnings.push("unit-unverified");
    const ms = marketStateOf(ins, fetchedAt);
    if (ms.note && warnings.indexOf(ms.note) < 0) warnings.push(ms.note);
    const quote = {
      instrumentId: q.instrumentId,
      name: providerQuote.name == null ? (ins ? ins.name.zh : null) : providerQuote.name,
      price: providerQuote.price,
      change: providerQuote.change,
      changePercent: providerQuote.changePercent,
      open: providerQuote.open,
      high: providerQuote.high,
      low: providerQuote.low,
      previousClose: providerQuote.previousClose,
      volume: providerQuote.volume,
      currency: ins ? ins.currency : null,
      quoteUnit: ins ? ins.quoteUnit : null,
    };
    const missing = [];
    for (const f of ["price", "change", "changePercent", "open", "high", "low", "previousClose", "volume"]) {
      if (quote[f] == null) missing.push(f);
    }
    const pt = providerQuote.providerTimestamp;
    return {
      quote,
      status: quote.price == null ? "partial" : "ok",
      missing,
      warnings,
      providerTimestamp: pt,
      freshness: freshWarningFor(pt, fetchedAt, warnings),
      tradingDate: mktTradingDate(ins ? ins.timezone : "UTC", pt != null ? pt : fetchedAt),
      marketStatus: ms.status,
      marketSession: ms.session,
      marketVerified: ms.verified,
    };
  }

  function downsamplePoints(points, buckets) {
    if (!Array.isArray(points) || !points.length || buckets == null || points.length <= buckets) return points.slice();
    const first = points[0].timestamp;
    const last = points[points.length - 1].timestamp;
    const size = Math.max(1, (last - first) / buckets);
    const out = [];
    let bucketIdx = -1;
    let lastPoint = null;
    for (const p of points) {
      let bi = Math.floor((p.timestamp - first) / size);
      if (bi >= buckets) bi = buckets - 1;
      if (bi !== bucketIdx) {
        if (lastPoint != null && bucketIdx >= 0) out.push(lastPoint);   // 每桶取最后一点
        bucketIdx = bi;
      }
      lastPoint = p;
    }
    if (lastPoint != null) out.push(lastPoint);
    return out;
  }

  /* sparkline 是 intraday 的降采样视图（契约分册：同一数据源的 chart.intraday 结果按 buckets 降采样）。
   * 缓存与 last-good 里始终存完整的分时点，降采样只在出口做：降采样后的点一旦写进两者共享的键，
   * 分时图在 TTL 内就会拿到十几二十个点（独立审查 R9-① MAJOR 2）。 */
  function sparkView(buckets, data) {
    if (buckets == null || !data || !Array.isArray(data.points)) return data;
    return { instrumentId: data.instrumentId, range: data.range, buckets, points: downsamplePoints(data.points, buckets) };
  }

  /* quote.batch 逐项信封组装（ADR D20/D23）：输出按输入首次出现顺序；每项独立
   * source/timing/quality/error——freshness 按该项自己的 providerTimestamp 判定，批次信封只
   * 汇总最差状态用于整级展示，消费方要逐项读。未知 id 只该项 unsupported（合法 id 不受影响）。 */
  function assembleBatchItems(q, routed, fetchedAt, unknownIds) {
    const byId = new Map();
    for (const e of routed.items || []) byId.set(e.instrumentId, e);
    const out = [];
    const missing = [];
    const warnings = [];
    const freshnessRank = { live: 3, delayed: 2, stale: 1, unknown: 0 };
    let worstRank = 99;
    let worstFr = "unknown";
    let latest = null;
    for (const id of q.instrumentIds || []) {
      const e = unknownIds.indexOf(id) >= 0 ? null : byId.get(id);
      if (e && e.item) {
        const a = assembleQuote({ instrumentId: id }, e.item, fetchedAt);
        const itemWarnings = a.warnings.slice();
        out.push({
          instrumentId: id,
          quote: a.quote,
          error: null,
          source: { providerId: e.providerId, fallbackFrom: e.fallback || [] },
          timing: { fetchedAt, providerTimestamp: a.providerTimestamp, tradingDate: a.tradingDate },
          quality: {
            status: a.status, freshness: a.freshness,
            marketStatus: a.marketStatus, marketSession: a.marketSession, marketVerified: a.marketVerified,   // 逐项、按该项自己的交易所（R02/R12）
            missingFields: a.missing, warnings: itemWarnings,
          },
        });
        for (const m of a.missing) missing.push(id + "." + m);
        for (const w of itemWarnings) if (warnings.indexOf(w) < 0) warnings.push(w);
        const rank = freshnessRank[a.freshness] != null ? freshnessRank[a.freshness] : 0;
        if (rank < worstRank) { worstRank = rank; worstFr = a.freshness; }
        if (a.providerTimestamp != null && (latest == null || a.providerTimestamp > latest)) latest = a.providerTimestamp;
      } else {
        /* 失败项 / 未登记 id：只该项 unavailable / unsupported，不影响其它合法 id。 */
        const err = e && e.err ? e.err : mktErr(unknownIds.indexOf(id) >= 0 ? "unsupported" : "unavailable", unknownIds.indexOf(id) >= 0 ? "unknown instrument: " + id : "no data");
        out.push({
          instrumentId: id,
          quote: null,
          error: { code: err.code, message: err.message, retryAt: err.retryAt },
          source: { providerId: (e && e.providerId) || null, fallbackFrom: (e && e.fallback) || routed.fallbackFrom || [] },
          timing: { fetchedAt, providerTimestamp: null, tradingDate: null },
          quality: Object.assign(
            { status: "unavailable", freshness: "unknown", missingFields: [], warnings: [] },
            (() => { const m = marketStateOf(mktInstrumentOf(id), fetchedAt); return { marketStatus: m.status, marketSession: m.session, marketVerified: m.verified }; })(),
          ),
        });
        missing.push(id);
      }
    }
    return {
      data: out,
      status: missing.length ? "partial" : "ok",
      missing,
      warnings: [],
      qualityWarnings: warnings,
      providerTimestamp: latest,
      freshness: worstRank === 99 ? "unknown" : worstFr,   // 批次汇总 = 逐项最差（ADR D23）
      tradingDate: null,
    };
  }

  function assemblePayload(q, capability, payload, fetchedAt) {
    if (capability === "quote.latest") {
      const a = assembleQuote(q, payload.quotes[0], fetchedAt);
      return {
        data: a.quote,
        status: a.status,
        missing: a.missing,
        warnings: [],
        qualityWarnings: a.warnings,
        providerTimestamp: a.providerTimestamp,
        freshness: a.freshness,
        tradingDate: a.tradingDate,
        marketStatus: a.marketStatus,
        marketSession: a.marketSession,
        marketVerified: a.marketVerified,
      };
    }
    /* quote.batch 不走这里：逐项信封由 assembleBatchItems 组装（ADR D20/D23）。 */
    if (capability === "chart.intraday") {
      const ins = mktInstrumentOf(q.instrumentId);
      const warnings = [];
      if (ins && ins.unitUnverified) warnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (warnings.indexOf(w) < 0) warnings.push(w);
      const range = q.params && q.params.range ? q.params.range : "1d";
      const pt = payload.providerTimestamp;
      /* P1-01（2026-12-06）：IntradayPoint 的 price 必须是有限数、volume 为 null 或有限数——
       * 非有限 price 的点在引擎出口组装处丢弃（时间升序由校验层保证，丢弃不打乱次序）；
       * 全无合法点的序列已在 validatePayload 按 invalid_data 拒掉，不交付空壳序列冒充成功。 */
      const points = [];
      for (const p of payload.points) {
        if (!p || !Number.isFinite(p.price)) continue;
        points.push({ timestamp: p.timestamp, price: p.price, volume: p.volume == null ? null : (Number.isFinite(p.volume) ? p.volume : null) });
      }
      return {
        data: { instrumentId: q.instrumentId, range, points },
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: warnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, warnings),
        tradingDate: mktTradingDate(ins ? ins.timezone : "UTC", pt != null ? pt : fetchedAt),
      };
    }
    if (capability === "chart.ohlc") {
      const ins = mktInstrumentOf(q.instrumentId);
      const qualityWarnings = [];
      if (ins && ins.unitUnverified) qualityWarnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
      const interval = q.params && q.params.interval === "1w" || q.params && q.params.interval === "1M" ? q.params.interval : "1d";
      const adjustment = payload.bars.length && payload.bars[0].adjustment ? String(payload.bars[0].adjustment) : "none";
      let bars = payload.bars;
      let aggregated = false;
      /* 上游已按目标周期给的（适配器把 interval 标在根上，如 tickflow 原生周/月线）直接采信，不再二次聚合；
         barCount / partial 上游没给就留 null（不知道就说不知道）。 */
      const nativePeriod = interval !== "1d" && bars.length > 0 && bars.every((b) => b && b.interval === interval);
      if (nativePeriod) {
        bars = bars.map((b) => ({
          timestamp: b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
          adjustment: b.adjustment || adjustment, interval, session: b.session || "regular", barCount: null, partial: null,
        }));
      } else if (interval !== "1d") {
        /* 周线按 ISO 周、月线按自然月，由日线聚合（core/05 mktAggregateOhlc）；末根带 partial（周期未走完）。 */
        bars = mktAggregateOhlc(payload.bars, interval, { nowMs: fetchedAt }).map((r) => ({
          timestamp: r.timestamp, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume,
          adjustment: r.adjustment || adjustment, interval, session: "regular", barCount: r.barCount, partial: r.partial,
        }));
        aggregated = true;
        if (aggregated && qualityWarnings.indexOf("aggregated-from-daily") < 0) qualityWarnings.push("aggregated-from-daily");
      }
      void aggregated;
      const last = bars[bars.length - 1];
      return {
        data: { instrumentId: q.instrumentId, interval, adjustment, bars },
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings,
        // 上游时间字段 = 末根交易日的日期（UTC 零点，只表示日期；契约分册 §3：不拿取数时刻冒充）。
        // 能走到这里说明序列没死（提供方的 provCheckOhlcSeries 已按 16 个自然日卡过）→ 恒 live。
        providerTimestamp: last ? last.timestamp : null,
        freshness: "live",
        // 日线 timestamp 是交易日的 UTC 零点；加 12 小时再按市场时区取日，各时区都落回交易日当天
        tradingDate: last ? mktTradingDate(ins ? ins.timezone : "UTC", last.timestamp + 12 * 3600e3) : null,
      };
    }
    if (capability === "calendar.economic") {
      /* range 过滤按 Asia/Shanghai 自然日（金十事件以北京时间为准）；minImportance / keyword 同步过滤。 */
      const t = fetchedAt;
      const dayStart = Math.floor((t + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3;
      const range = q.params && q.params.range ? q.params.range : "today";
      const minImp = q.params && q.params.minImportance != null ? q.params.minImportance : null;
      const kw = q.params && q.params.keyword ? String(q.params.keyword).toLowerCase() : null;
      /* V4：显式时间窗 [fromMs, toMs) 优先于 range（校验层已保证两者同给、to > from、窗口 ≤ 上限）。 */
      const lo = q.params && q.params.fromMs != null ? q.params.fromMs : range === "tomorrow" ? dayStart + 86400e3 : dayStart;
      const hi = q.params && q.params.toMs != null ? q.params.toMs
        : range === "week" ? dayStart + 7 * 86400e3 : range === "tomorrow" ? dayStart + 2 * 86400e3 : dayStart + 86400e3;
      /* 同 id 多行（同一源重复给，或多个源共用一套稳定 id）按信息量取行，不按先到先得：否则路由靠前、
         只给日程的源会把别家带实际值／修订标记的那一行挡掉（预期/实际/修订不混写）。重要性/关键词过滤
         仍逐行生效——留下的行必须自己过筛。 */
      const bestEv = Object.create(null);
      for (const raw of payload.events || []) {
        const e = svcCalendarEvent(raw);
        if (!e || e.scheduledAt < lo || e.scheduledAt >= hi) continue;   // 没有 id/时间的行丢弃
        if (minImp != null && (e.importance == null || e.importance < minImp)) continue;
        if (kw && (e.title || "").toLowerCase().indexOf(kw) < 0 && (e.titleEn || "").toLowerCase().indexOf(kw) < 0) continue;
        const prev = bestEv[e.id];
        if (!prev || svcCalendarBetter(e, prev) > 0) bestEv[e.id] = e;
      }
      const events = Object.keys(bestEv).map((k) => bestEv[k]);
      events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      /* 日历/快讯的「上游时间」即本次上游服务时间：fetch 成功视为 live（合法空也是数据）。 */
      return {
        data: events,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: t,
        freshness: "live",
        tradingDate: null,
      };
    }
    if (capability === "news.feed" || capability === "news.search") {
      /* news.search 的 range（24h / week）是本地过滤：金十的 search_flash 没有时间参数。没有发布时间的条目判断不了，保留。 */
      const windowMs = capability === "news.search" && q.params && q.params.range === "week" ? 7 * 86400e3
        : capability === "news.search" && q.params && q.params.range === "24h" ? 86400e3 : null;
      const allItems = (payload.items || []).filter((it) => windowMs == null || !it || it.publishedAt == null || fetchedAt - it.publishedAt <= windowMs);
      /* limit 兜底（契约分册 §1：limit int[1,50]）：源自己按 limit 取页时这里不触发；源多给了才裁。
       * 裁掉的条目在源游标之前——再拿这个游标续页会跳过它们，所以裁过就按「没有更多」处理（fail-closed）。 */
      const limit = q.params && q.params.limit != null ? q.params.limit : null;
      const trimmed = limit != null && allItems.length > limit;
      const items = trimmed ? allItems.slice(0, limit) : allItems;
      return {
        data: { items, hasMore: trimmed ? false : !!payload.hasMore },
        status: "ok",
        missing: [],
        warnings: trimmed ? ["limit-trimmed"] : [],
        qualityWarnings: [],
        providerTimestamp: payload.providerTimestamp != null ? payload.providerTimestamp : fetchedAt,
        freshness: "live",
        tradingDate: null,
        cursor: trimmed ? null : (payload.cursor != null ? String(payload.cursor) : null),
      };
    }
    /* V4 透传能力：宏观序列 / 基本面快照 / 上游交易日历——数据形状由各适配器定义并经 validatePayload 校验，
       这里只统一信封：warnings 逐条转字符串进质量警告，freshness 按上游时间算。 */
    if (capability === "macro.series" || capability === "fundamental.snapshot" || capability === "calendar.trading") {
      const qualityWarnings = [];
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
      const pt = payload.providerTimestamp != null ? payload.providerTimestamp : null;
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, qualityWarnings),
        tradingDate: null,
      };
    }
    return null;
  }

  /* 日历事件归一（多源合并用）：只保留契约字段；没有字符串 id 或有限时间的行丢弃（不猜时间、不编 id）。 */
  function svcCalendarEvent(raw) {
    const o = raw == null || typeof raw !== "object" ? null : raw;
    if (!o || typeof o.id !== "string" || o.id === "" || o.id.length > 160) return null;
    const ts = mktNum(o.scheduledAt);
    if (ts == null) return null;
    const keep = (k) => (o[k] == null ? null : o[k]);
    const status = o.status == null ? null : String(o.status);
    return {
      id: o.id,
      sourceId: keep("sourceId") == null ? null : String(o.sourceId),
      scheduledAt: Math.floor(ts),
      timezone: keep("timezone") == null ? null : String(o.timezone),
      allDay: o.allDay === true ? true : null,
      timeVerified: o.timeVerified === true ? true : (o.timeVerified === false ? false : null),
      country: keep("country") == null ? null : String(o.country),
      currency: keep("currency") == null ? null : String(o.currency),
      title: keep("title") == null ? null : String(o.title),
      titleEn: keep("titleEn") == null ? null : String(o.titleEn),
      importance: mktNum(o.importance),
      actual: keep("actual") == null ? null : String(o.actual),
      forecast: keep("forecast") == null ? null : String(o.forecast),
      previous: keep("previous") == null ? null : String(o.previous),
      unit: keep("unit") == null ? null : String(o.unit),
      status: ["scheduled", "awaiting", "released", "revised"].indexOf(status) >= 0 ? status : null,
      affect: o.affect === "bullish" || o.affect === "bearish" ? o.affect : null,
      updatedAt: keep("updatedAt") == null ? null : String(o.updatedAt),
      scopeNote: keep("scopeNote") == null ? null : String(o.scopeNote),
      tentative: o.tentative === true ? true : null,
    };
  }

  /* 同 id 取行的比较尺：状态 已修订＞已公布＞等待数据＞待公布（认不出的状态最低）→ 实际/预期/前值齐不齐 →
     updatedAt 新旧（认不出的当未知，低于任何认得出的时间）→ 全同返回 0（调用方留先到的那行，结果稳定）。
     正数 = a 好，负数 = b 好。 */
  const SVC_CAL_STATUS_RANK = { revised: 4, released: 3, awaiting: 2, scheduled: 1 };
  function svcCalendarUpdatedMs(text) {
    if (typeof text !== "string" || text === "") return NaN;
    const ms = /^\d{12,}$/.test(text) ? Number(text) : Date.parse(text);
    return Number.isFinite(ms) ? ms : NaN;
  }
  function svcCalendarBetter(a, b) {
    const ra = [SVC_CAL_STATUS_RANK[a.status] || 0, a.actual != null ? 1 : 0, a.forecast != null ? 1 : 0, a.previous != null ? 1 : 0];
    const rb = [SVC_CAL_STATUS_RANK[b.status] || 0, b.actual != null ? 1 : 0, b.forecast != null ? 1 : 0, b.previous != null ? 1 : 0];
    for (let i = 0; i < ra.length; i++) {
      if (ra[i] !== rb[i]) return ra[i] > rb[i] ? 1 : -1;
    }
    const ua = svcCalendarUpdatedMs(a.updatedAt);
    const ub = svcCalendarUpdatedMs(b.updatedAt);
    if (Number.isNaN(ua) || Number.isNaN(ub)) return Number.isNaN(ua) ? (Number.isNaN(ub) ? 0 : -1) : 1;
    return ua === ub ? 0 : (ua > ub ? 1 : -1);
  }

  /* ---------- 主查询管线 ---------- */

  function validatePayload(capability, payload, request) {
    if (!payload || typeof payload !== "object") throw mktErr("invalid_data", "provider payload missing");
    if (capability === "quote.latest" || capability === "quote.batch") {
      const list = Array.isArray(payload.quotes) ? payload.quotes : null;
      if (!list || !list.length) throw mktErr("invalid_data", "provider returned no quotes");
      for (const item of list) {
        if (!item || item.instrumentId == null) throw mktErr("invalid_data", "quote missing instrumentId");
        if (capability === "quote.latest" && request.instrumentId && item.instrumentId !== request.instrumentId) {
          throw mktErr("invalid_data", "quote asset mismatch", { detail: "asset-mismatch" });
        }
        if (capability === "quote.batch" && (request.instrumentIds || []).indexOf(item.instrumentId) < 0) {
          throw mktErr("invalid_data", "quote asset mismatch", { detail: "asset-mismatch" });
        }
      }
    } else if (capability === "chart.intraday") {
      const pts = Array.isArray(payload.points) ? payload.points : null;
      if (!pts || !pts.length) throw mktErr("invalid_data", "provider returned no points");
      let last = -Infinity;
      let finitePrice = false;
      for (const p of pts) {
        if (!p || p.timestamp == null || p.timestamp <= last) throw mktErr("invalid_data", "points not ascending", { detail: "time-order" });
        if (p.price != null && Number.isFinite(p.price)) finitePrice = true;   // P1-01：全无有限价点的序列按 invalid_data 失败
        last = p.timestamp;
      }
      if (!finitePrice) throw mktErr("invalid_data", "provider returned no finite-price points", { detail: "invalid-point" });
    } else if (capability === "chart.ohlc") {
      const bars = Array.isArray(payload.bars) ? payload.bars : null;
      if (!bars || !bars.length) throw mktErr("invalid_data", "provider returned no bars");
      let last = -Infinity;
      /* 宏观序列是观测值不是价格（利差可为 0 或负）：只要求有限数；价格资产仍要求严格为正。 */
      const observation = !!(request && request.instrument && request.instrument.kind === "macro");
      for (const b of bars) {
        if (!b || b.timestamp == null || b.timestamp <= last) throw mktErr("invalid_data", "bars not ascending", { detail: "time-order" });
        const finite = Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close);
        if (observation ? !finite : !(finite && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)) {
          throw mktErr("invalid_data", "bar prices invalid", { detail: "invalid-ohlc" });
        }
        last = b.timestamp;
      }
    } else if (capability === "calendar.economic") {
      if (!Array.isArray(payload.events)) throw mktErr("invalid_data", "provider returned no events array");
    } else if (capability === "news.feed" || capability === "news.search") {
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "macro.series") {
      if (!Array.isArray(payload.observations) || !payload.observations.length) throw mktErr("invalid_data", "provider returned no observations");
    } else if (capability === "fundamental.snapshot") {
      if (!payload.metrics || typeof payload.metrics !== "object" || Array.isArray(payload.metrics)) throw mktErr("invalid_data", "provider returned no metrics");
    } else if (capability === "calendar.trading") {
      if (!payload.status || typeof payload.status !== "object" || Array.isArray(payload.status)) throw mktErr("invalid_data", "provider returned no market status");
    }
  }

  /* 日历多源合并（V4）：对在册且声明 calendar.economic 的每个源各跑一次（熔断/预算/并发闸照常），
   * 合并全部成功源的事件（逐条归一、按 id 去重在装配层做）；全失败才按链尾语义走 last-good。
   * 代际凭证取 anon 档快照（内置日程零网络、免 key 源同档）；凭据源成功时以同样凭证记当前代。 */
  async function calendarMerge(req) {
    const list = (registry.routes && registry.routes["calendar.economic"]) ? registry.routes["calendar.economic"] : [];
    const runs = await router.runProviders(list, req);
    const events = [];
    const sources = [];
    const tokens = [];
    let lastErr = null;
    let cancelled = false;
    for (const r of runs) {
      if (r.fenceToken) tokens.push(r.fenceToken);
      if (r.cancelled) { cancelled = true; continue; }
      if (r.ok) {
        try { validatePayload("calendar.economic", r.payload, req); }
        catch (e) { lastErr = e; continue; }
        sources.push(r.providerId);
        for (const e of r.payload.events || []) events.push(e);
      } else if (r.error) lastErr = r.error;
    }
    if (cancelled && !sources.length) return { ok: false, cancelled: true, fallbackFrom: list.slice(), error: mktErr("cancelled") };
    if (!sources.length) return { ok: false, fallbackFrom: list.slice(), error: lastErr || mktErr("unavailable", "no calendar source") };
    /* 代际凭证是逐源的（合并结果 = 多源并集）：任一源在途期间凭据/配置换代，整个合并结果按旧代处理（不进缓存）。 */
    return { ok: true, payload: { events, sources }, sources, providerId: sources.length === 1 ? sources[0] : null, fallbackFrom: [], fenceTokens: tokens };
  }

  function errorResult(code, message, extra) {
    const o = extra == null ? {} : extra;
    const err = mktErr(code, message, o.detail != null ? { detail: o.detail } : null);
    if (o.retryAt != null) err.retryAt = o.retryAt;
    return mktMakeResult(null, {
      source: { providerId: o.providerId || null, fallbackFrom: o.fallbackFrom || [] },
      timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: { status: "unavailable", freshness: "unknown" },
      error: { code: err.code, message: err.message, retryAt: err.retryAt },
      generation,
    });
  }

  /* 铸造续页句柄（D17）：≤64 字符、字符集 [0-9A-Za-z._:-]，randomBytes 派生、碰撞重摇；
   * 绑定 {providerId, queryHash, generation, expiresAt, 上游真实游标}，超限按 LRU 挤最老。 */
  function newsHandleMint(providerId, queryHash, upstream) {
    let h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    while (newsHandles.has(h)) h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    newsHandles.set(h, { providerId, queryHash, generation, expiresAt: now() + SVC_NEWS_HANDLE_TTL_MS, upstream: String(upstream) });
    while (newsHandles.size > SVC_NEWS_HANDLE_MAX) newsHandles.delete(newsHandles.keys().next().value);
    return h;
  }
  /* 取用句柄：惰性 TTL、代际更替（含凭据/配置 fence）都判失效；命中即 LRU touch。 */
  function newsHandleResolve(handle) {
    if (typeof handle !== "string" || handle === "") return null;
    const entry = newsHandles.get(handle);
    if (!entry) return null;
    if (now() > entry.expiresAt || entry.generation !== generation) {
      newsHandles.delete(handle);
      return null;
    }
    newsHandles.delete(handle);
    newsHandles.set(handle, entry);
    return entry;
  }

  async function runPipeline(q, capability, ck, sparkBuckets, ctx) {
    /* 快讯续页（D17）：params.cursor 是我们铸造的句柄——有效则换入上游真实游标（只在这里换，不外泄），
     * 并把绑定 provider 交给路由器；陌生/过期/被淘汰/换代的句柄不报错，按首屏重来并在结果里标 reset:true。
     * 路由层对无绑定的 cursor 一律剥掉（跨源不续页）。 */
    let upstreamParams = q.params;
    let newsBoundProvider = null;
    let newsReset = false;
    if (capability === "news.feed" && upstreamParams && typeof upstreamParams.cursor === "string" && upstreamParams.cursor !== "") {
      const entry = newsHandleResolve(upstreamParams.cursor);
      if (entry) {
        newsBoundProvider = entry.providerId;
        upstreamParams = Object.assign({}, upstreamParams, { cursor: entry.upstream });
      } else {
        newsReset = true;
      }
    }
    /* 在途中止句柄：disable()/dispose() 同步中止（硬规则），结算后注销。 */
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) {
      inflightCalls.add(ctrl);
      if (ctx.signal) {
        const onOuterAbort = () => { try { ctrl.abort(); } catch (e) { /* 已毁 */ } };
        if (ctx.signal.aborted) onOuterAbort();
        else ctx.signal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    try {
      /* ADR D20：未登记 id 只该项 unsupported，不整批拒绝——路由只拿目录内的子集，
       * unknownIds 留给组装阶段逐项标注。 */
      const unknownIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => !mktInstrumentOf(id))
        : [];
      const routableIds = capability === "quote.batch"
        ? (q.instrumentIds || []).filter((id) => mktInstrumentOf(id))
        : q.instrumentIds;
      const routerRequest = {
        capability,
        instrumentId: q.instrumentId,
        instrument: q.instrumentId ? mktInstrumentOf(q.instrumentId) : null,
        instrumentIds: routableIds,
        params: upstreamParams,
        priority: ctx.priority,
        signal: ctrl ? ctrl.signal : ctx.signal,
        deadlineAt: ctx.deadlineAt,
        qualityRequirement: q.qualityRequirement,
        cursorBinding: newsBoundProvider ? { providerId: newsBoundProvider } : null,
        probe: q.probe ? { providerId: q.probe } : null,
        /* V4 多源资讯：params.source 指定在册源（游标绑定的源优先——跨源不续页） */
        onlyProvider: newsBoundProvider || (upstreamParams && typeof upstreamParams.source === "string" && upstreamParams.source ? upstreamParams.source : null),
      };
      const routed = capability === "quote.batch" && unknownIds.length && !routableIds.length
        ? { ok: true, batch: true, items: [], fallbackFrom: [] }   // 整批都是未登记 id：全部按 unsupported 交付
        : capability === "calendar.economic" && !q.probe
          ? await calendarMerge(routerRequest)                     // V4：日历是多源合并，不是首源即停的回退链
          : await router.run(routerRequest);

    if (routed.cancelled) {
      const err = routed.error && routed.error.code === "cancelled" ? routed.error : mktErr("cancelled");
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: { code: "cancelled", message: err.message },
        generation,
      });
    }

    if (!routed.ok) {
      const lastCode = routed.error ? routed.error.code : "unavailable";
      /* ADR D24 结算面：事件也属状态写——最后一个失败候选的代际已失效（routed.stale）时，
       * 该失败只归旧调用方，不发系统事件；当前代的失败照常发。 */
      if (lastCode === "quota" && routed.stale !== true) emitSystem("quota", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      if (lastCode === "auth" && routed.stale !== true) emitSystem("auth", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      /* 全部候选失败 → last-good（fresh 要求拒绝回 last-good，回 stale） */
      if (q.qualityRequirement === "fresh") {
        return mktMakeResult(null, {
          source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
          timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
          quality: { status: "unavailable", freshness: "unknown" },
          error: { code: "stale", message: "fresh requested but no fresh data" },
          generation,
        });
      }
      const lg = cache.getLastGood(capability + "|" + ck.idKey);
      if (lg) {
        const failure = {
          code: routed.error ? routed.error.code : "unavailable",
          message: routed.error ? routed.error.message : "all candidates failed",
          retryAt: routed.error && routed.error.retryAt != null ? routed.error.retryAt : null,
        };
        return mktMakeResult(sparkView(sparkBuckets, restampLastGoodBatch(capability, lg.data, failure)), {
          source: { providerId: lg.providerId || null, fallbackFrom: routed.fallbackFrom || [] },
          timing: { fetchedAt: lg.timing.fetchedAt, providerTimestamp: lg.timing.providerTimestamp, tradingDate: lg.timing.tradingDate },
          quality: { status: "partial", freshness: "stale", warnings: ["last-good"] },
          error: failure,
          generation,
        });
      }
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: routed.fallbackFrom || [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: {
          code: routed.error ? routed.error.code : "unavailable",
          message: routed.error ? routed.error.message : "all candidates failed",
          retryAt: routed.error && routed.error.retryAt != null ? routed.error.retryAt : null,
        },
        generation,
      });
    }

    /* 成功：组装 → 写 L2 + last-good（ok/partial 才写 last-good）→ 事件 */
    const fetchedAt = now();
    const assembled = capability === "quote.batch" && routed.batch
      ? assembleBatchItems(q, routed, fetchedAt, unknownIds)
      : assemblePayload(q, capability, routed.payload, fetchedAt);
    const data = assembled.data;   // sparkline 也存完整的点，降采样只在出口（sparkView）
    if (capability === "news.feed") {
      /* D17：句柄进 data（NewsPage.cursor）；回退到别的源、或句柄本就无效（回首屏）→ reset:true。
       * hasMore:false（含裁页）→ cursor:null、不铸造句柄（MC-SVC-48 行为保持）。
       * 交付面恒带句柄（D24 结算面）：hasMore 且上游有游标就铸——句柄是交付给调用方的续页能力，
       * 不是缓存/last-good 状态写；旧代成功只免缓存/last-good/事件，不免交付——hasMore:true 而
       * 无句柄的 stale 页让调用方拿到无法续页的数据（实测 data.cursor === undefined）。 */
      if (newsReset || (newsBoundProvider != null && routed.providerId !== newsBoundProvider)) data.reset = true;
      if (!data.hasMore || assembled.cursor == null) data.cursor = null;
      else data.cursor = newsHandleMint(routed.providerId, ck.queryHash, assembled.cursor);   // 缓存副本携带同一句柄
    }
    const timing = { fetchedAt, providerTimestamp: assembled.providerTimestamp, tradingDate: assembled.tradingDate };
    /* V4 日历动态 TTL（R11）：写入缓存的条目自带按事件临近算出的有效期（远期 6h → 临近 30s 地板），
       读取时以它为准（见 query 的命中判定），不再固定 6 小时。 */
    const entryTtl = capability === "calendar.economic"
      ? mktDynamicCalendarTtlMs(Array.isArray(data) ? data : [], fetchedAt, 30e3)
      : null;
    /* ADR D24：结算前逐一校验候选快照——旧代成功照常交付调用方，但不写缓存/last-good、
     * 不发事件。批量任一成功项的候选代际失效 → 整批判旧代（不做「失效项降级进缓存副本」——
     * stillCurrent=false 时副本不会被读，是死分支）。 */
    let stillCurrent = !disposed;
    if (capability === "quote.batch" && routed.batch) {
      if (routed.items.some((e) => e.item && !fenceTokenValid(e.fenceToken))) stillCurrent = false;
    } else {
      const tokens = Array.isArray(routed.fenceTokens) ? routed.fenceTokens : [routed.fenceToken];
      if (tokens.some((t) => !fenceTokenValid(t))) stillCurrent = false;
    }
    /* 探测成功：解除该凭据档的 auth / quota 冻结——只认当前代的成功（旧代探测成功不解冻新代）。 */
    if (q.probe && routed.ok && fenceTokenValid(routed.fenceToken)) breaker.resumeProfile(profileFor(q.probe));
    if (stillCurrent) {
      // status / missing / freshness 随条目保存：命中时回放入缓存时的值，partial 报价不会在 TTL 内变成 ok；
      // freshness 也不能在命中时拿 mktFreshnessOf 重算——快讯 / 日历 / 日 K 的首次结果不是按那个公式来的（MC-SVC-53）
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness, entryTtl }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
      /* 推送按资产逐个投递（S8 审查 A-F2）：需求过滤是「事件的某个资产 ∈ 需求的 ids」，事件必须带逐个 id。
         旧写法把整批拼成一个逗号串，多资产批量的推送对任何带 ids 的需求都匹配不上，一个都送不到。 */
      emitUpdate({ capability, instrumentIds: Array.isArray(q.instrumentIds) && q.instrumentIds.length ? q.instrumentIds.slice() : (q.instrumentId != null ? [q.instrumentId] : []), providerId: routed.providerId });
    }
    const out = mktMakeResult(sparkView(sparkBuckets, data), {
      source: { providerId: routed.providerId, fallbackFrom: routed.fallbackFrom || [] },
      timing,
      quality: { status: assembled.status, freshness: assembled.freshness, marketStatus: assembled.marketStatus, marketSession: assembled.marketSession, marketVerified: assembled.marketVerified, missingFields: assembled.missing, warnings: assembled.warnings.concat(assembled.qualityWarnings) },
      error: null,
      generation,
    });
    if (capability === "calendar.economic" && Array.isArray(routed.sources)) out.sources = routed.sources.slice();   // 合并了哪些源
    return out;
    } finally {
      if (ctrl) inflightCalls.delete(ctrl);
    }
  }

  /* 本地经验证交易时钟（V4 R12）：指定交易所 → 该所时钟 + 全球四地时钟 + 假日表覆盖范围；
   * 在册源若声明 calendar.trading（凭据门控，默认不在册），取其休市表与内置表交叉核对：
   * 一致 → verified 照旧；不一致 → 时钟按「两边休市日的并集」重算并标 verified:false + calendarNote=source-mismatch
   * （上游更可能知道临时休市；绝不把分歧悄悄抹平）；没比成 → crossCheck.checked=false，不把「没比」说成「一致」。 */
  async function localClock(q) {
    const t = now();
    const exRaw = q.params && q.params.exchange ? String(q.params.exchange).trim() : "";
    const out = { now: t, coverage: Object.assign({}, MKT_HOLIDAY_COVERAGE), global: mktGetGlobalClocks(t), clock: null, crossCheck: null };
    if (exRaw) {
      let snap = mktGetTradingClock(exRaw, t);
      out.clock = snap;
      const list = enabled && registry.routes && registry.routes["calendar.trading"] ? registry.routes["calendar.trading"] : [];
      if (snap.status !== "unknown" && list.length) {
        const ct = await query({ capability: "calendar.trading", params: { exchange: exRaw } }, { scenario: "chip", visibility: "background" });
        if (ct && ct.data && Array.isArray(ct.data.holidays)) {
          const dates = ct.data.holidays.map((h) => (h && typeof h.date === "string" ? h.date : null));
          const xc = mktCrossCheckTradingCalendar(exRaw, dates, t, t + 60 * 24 * 3600e3);
          out.crossCheck = Object.assign({ source: ct.source && ct.source.providerId ? ct.source.providerId : null }, xc);
          if (xc.checked && xc.mismatch && xc.sourceOnly.length) {
            const extra = {};
            for (const d of xc.sourceOnly) extra[d] = "upstream-calendar";
            snap = mktGetTradingClock(exRaw, t, { holidays: extra });
            snap.verified = false;
            snap.calendarNote = "source-mismatch";
            out.clock = snap;
          }
        } else {
          out.crossCheck = { checked: false, mismatch: false, reason: ct && ct.error ? ct.error.code : "no-data" };
        }
      }
    }
    return mktMakeResult(out, {
      source: { providerId: null, fallbackFrom: [] },
      timing: { fetchedAt: t, providerTimestamp: null, tradingDate: null },
      quality: { status: "ok", freshness: "unknown" },
      error: null,
      generation,
    });
  }

  /* finnhub 的 type 文案 → 目录 kind（其余类型不认，不猜）。 */
  function finnhubUsKindOf(type) {
    const t = String(type == null ? "" : type).toLowerCase();
    if (t === "common stock" || t === "reit" || t === "adr") return "equity";
    if (t === "etp" || t === "etf") return "etf";
    if (t === "index") return "index";
    return null;
  }
  const FINNHUB_US_MIC = ["XNYS", "XNAS", "XASE", "ARCX", "BATS", "XBOS", "XCHI", "XNGS", "XNMS"];

  /* 在线检索条目归一：各家结果统一成 { candidateId, symbol, name, exchange, instrumentType, currency, providerSymbol }。
   * candidateId 只在能按确定性规则拼出规范 ID 时给（拼不出留 null，界面不提供「加入自选」）：
   *  - coingecko：币种 id + USD 计价 → crypto:spot:<SYMBOL>USD（USD ≠ USDT）
   *  - tickflow / finnhub：代码 + 交易所地区 → <equity|etf|index>:<市场>:<代码> */
  function svcOnlineItem(providerId, o) {
    if (!o || typeof o !== "object") return null;
    const providerSymbol = o.providerSymbol != null ? String(o.providerSymbol) : (o.symbol != null ? String(o.symbol) : null);
    if (!providerSymbol) return null;
    let name = null;
    if (typeof o.name === "string") name = o.name;
    else if (o.name && typeof o.name === "object") name = o.name.zh != null ? String(o.name.zh) : (o.name.en != null ? String(o.name.en) : null);
    if (o.instrument_name != null && name == null) name = String(o.instrument_name);
    const itype = o.instrumentType != null ? String(o.instrumentType) : (o.kind != null ? String(o.kind) : null);
    let candidateId = null;
    if (providerId === "coingecko") {
      const sym = typeof o.symbol === "string" ? o.symbol.toUpperCase() : "";
      if (/^[A-Z0-9]{1,12}$/.test(sym)) candidateId = "crypto:spot:" + sym + "USD";
    } else if (providerId === "finnhub" && finnhubUsKindOf(o.type) && typeof o.symbol === "string" && /^[A-Z]{1,6}(\.[A-Z])?$/.test(o.symbol) &&
               (o.mic == null || FINNHUB_US_MIC.indexOf(String(o.mic)) >= 0)) {
      // finnhub 搜索结果不带交易所名、只带 MIC 与类型：只有类型落在股票/ETF/指数、MIC 是美国主板市场之一
      // （或没有 MIC 且代码是纯美股形态）才拼 <kind>:US:<代码>；其余（带 .L/.HK 后缀的境外代码）不拼。
      // MIC 集合按规格示例整理，凭据开通后须按实测校准。
      candidateId = finnhubUsKindOf(o.type) + ":US:" + o.symbol;
    } else if (itype && /^(equity|etf|index)$/.test(itype) && typeof o.exchange === "string" && /^[A-Za-z0-9]{1,12}$/.test(o.exchange) &&
               typeof o.symbol === "string" && /^[A-Za-z0-9._-]{1,24}$/.test(o.symbol)) {
      candidateId = itype + ":" + o.exchange + ":" + o.symbol;
    }
    return {
      candidateId,
      symbol: o.symbol != null ? String(o.symbol) : null,
      name,
      exchange: o.exchange != null ? String(o.exchange) : null,
      instrumentType: itype,
      currency: o.currency != null ? String(o.currency) : null,
      providerSymbol,
      providerId,
    };
  }

  async function searchInstruments(q, opts) {
    const limit = q.params.limit != null ? q.params.limit : 20;
    const page = mktSearchInstruments(q.params.keyword, q.params.market, limit, q.params.offset);
    const res = mktMakeResult(page.items, {
      source: { providerId: null, fallbackFrom: [] },
      timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: { status: "ok", freshness: "unknown" },
      error: null,
      generation,
    });
    res.page = { total: page.total, offset: page.offset, limit: page.limit };
    if (q.params.online !== true) return res;
    const kw = String(q.params.keyword == null ? "" : q.params.keyword).trim();
    if (!kw) { res.online = { status: "skipped", reason: "keyword-required", sources: [] }; return res; }
    if (!enabled) { res.online = { status: "unavailable", reason: "disabled", sources: [] }; return res; }
    const list = registry.routes && registry.routes["instrument.search"] ? registry.routes["instrument.search"] : [];
    if (!list.length) { res.online = { status: "unavailable", reason: "no-online-source", sources: [] }; return res; }
    const runs = await router.runProviders(list, {
      capability: "instrument.search",
      instrumentId: null,
      params: { keyword: kw, limit: Math.min(20, limit) },
      priority: opts.priority === 1 ? 1 : 0,
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      qualityRequirement: null,
      cursorBinding: null,
      probe: null,
    });
    const sources = [];
    for (const r of runs) {
      if (!r.ok) { sources.push({ providerId: r.providerId, ok: false, error: r.error ? r.error.code : "unavailable", items: [] }); continue; }
      const rows = Array.isArray(r.payload && r.payload.results) ? r.payload.results : (Array.isArray(r.payload && r.payload.items) ? r.payload.items : []);
      const items = [];
      for (const row of rows) {
        const it = svcOnlineItem(r.providerId, row);
        if (it) items.push(it);
        if (items.length >= 20) break;
      }
      sources.push({ providerId: r.providerId, ok: true, items });
    }
    res.online = { status: "ok", query: kw, sources };
    return res;
  }

  async function query(queryArg, optsArg) {
    const opts = optsArg == null ? {} : optsArg;
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const v = validateQuery(queryArg);
    if (!v.ok) return errorResult("invalid_data", "invalid query: " + v.reason);
    const q = v.query;

    /* 本地能力（零请求）：目录检索（online=true 才并入在册在线源）与经验证交易时钟。 */
    if (q.capability === "instrument.search") return searchInstruments(q, opts);
    if (q.capability === "trading.clock") return localClock(q);
    /* 未登记资产 → unsupported 零请求（fail-closed）。quote.batch 例外（ADR D20）：未知 id
     * 只该项 unsupported，不影响其它合法 id；整批 schema 非法已在参数校验整批拒绝。 */
    if (q.instrumentId && !mktInstrumentOf(q.instrumentId) && q.capability !== "quote.batch") {
      return errorResult("unsupported", "unknown instrument: " + q.instrumentId);
    }

    let capability = q.capability;
    let sparkBuckets = null;
    if (q.capability === "chart.sparkline") {
      capability = "chart.intraday";                       // sparkline 不走路由：同源 intraday 降采样
      sparkBuckets = q.params.buckets != null ? q.params.buckets : 24;
    }

    /* quote.batch 的缓存/合并交付按「本请求」的输入序回映射（Round-2 复审 N1，契约分册 §1：
     * 结果按输入首次出现顺序——存储序只属于首请求者，键稳定靠排序副本，出口逐请求重排）。 */
    const orderBatchToRequest = (data) => {
      if (capability !== "quote.batch" || !Array.isArray(data) || !Array.isArray(q.instrumentIds) || data.length === 0) return data;
      const byId = new Map();
      for (const e of data) if (e && e.instrumentId != null) byId.set(e.instrumentId, e);
      const out = [];
      for (const id of q.instrumentIds) { const e = byId.get(id); if (e) out.push(e); }
      return out.length === data.length ? out : data;   // 形状不符（防御）原样交付
    };
    const ck = cacheKeyOf(capability, q);
    let ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, capability === "calendar.economic" ? MKT_TTL.calendarMs : ttl);
      /* 日历条目按写入时的动态 TTL 判活（R11）：上限 6h 只是读路径的粗筛，真实有效期是 entryTtl。 */
      if (hit && capability === "calendar.economic") {
        const eff = hit.value.entryTtl != null ? hit.value.entryTtl : ttl;
        if (now() - hit.value.timing.fetchedAt >= eff) { cache.del(ck.bucket, ck.key); ttl = eff; }
        else ttl = eff;
      }
      if (hit && !(capability === "calendar.economic" && now() - hit.value.timing.fetchedAt >= (hit.value.entryTtl != null ? hit.value.entryTtl : MKT_TTL.calendarMs))) {
        const hv = hit.value;
        const storedFreshness = hv.freshness != null ? hv.freshness : mktFreshnessOf(hv.timing.providerTimestamp, hv.timing.fetchedAt);
        /* ADR D23：fresh 查询只接受 freshness=live 且未过 live 阈值的命中——delayed/stale/unknown
         * 的缓存视同未命中（走候选链取新，全不满足回 stale/unavailable 语义不变），
         * 不得把过期/延迟缓存标成 fresh 交付。不带 fresh 的查询行为不变。 */
        const freshOk = q.qualityRequirement !== "fresh" ||
          (storedFreshness === "live" && mktFreshnessOf(hv.timing.providerTimestamp, now()) === "live");
        if (freshOk) {
          metrics.counters.cacheHits++;
          const hitData = capability === "quote.batch" ? orderBatchToRequest(hv.data) : sparkView(sparkBuckets, hv.data);
          return mktMakeResult(hitData, {
            source: { providerId: hv.providerId || null, fallbackFrom: [] },
            timing: hv.timing,                        // fetchedAt 保留原始抓取时间
            quality: {
              status: hv.status || "ok",              // 回放入缓存时的状态：partial 报价命中后仍是 partial
              freshness: storedFreshness,
              missingFields: hv.missing,
            },
            error: null,
            generation,
          });
        }
      }
    }

    const profile = chainProfileOf(capability, q);
    /* 合并键用排序后的 ids 副本：规一化去重保序后，同集合不同输入序的批量仍合并（键稳定性，
     * 与 cacheKeyOf 的排序副本同口径；缓存键排序见 cacheKeyOf quote.batch 分支）。 */
    const flightParams = capability === "quote.batch"
      ? Object.assign({}, q.params, { instrumentIds: (q.instrumentIds || []).slice().sort() })
      : q.params;
    const fkey = [epochOf(profile), profile, capability, ck.idKey, JSON.stringify(flightParams), q.qualityRequirement || ""].join("|");
    return flights.merge(fkey, () => runPipeline(q, capability, ck, sparkBuckets, {
      bypassTtl: !!opts.bypassTtl,
      scenario: opts.scenario,
      visibility: opts.visibility || "visible",
      signal: opts.signal || null,
      deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      priority: opts.priority === 1 ? 1 : 0,
    })).then((r) => {
      if (r && capability === "quote.batch") return { ...r, data: orderBatchToRequest(r.data) };
      return r;
    });
  }

  /* ---------- 手动刷新：绕过 L2 TTL，不绕过熔断/预算/并发 ----------
   * D19（2026-12-06）：收完整 spec {scope:"chip"|"watchlist"|"quote", instrumentId?, range?}。
   * V4 增 scope:"quotes"（任意资产集，instrumentIds 由调用方给，lifecycle 已去重截断）。
   * watchlist 的 items 由 lifecycle 转发时以 instrumentIds 携带（服务层不读配置文件）：空 → 零任务、返回 []；
   * quote 必须带 instrumentId（缺 → invalid_data，零请求），同一资产刷 quote.latest + chart.intraday
   * （range 透传、缺省 1d）；chip 刷引擎指定的芯片品种（缺省默认芯片）。
   * instrumentIds 一律入 params——查询顶层会被参数白名单拒绝（自选手动刷新恒 invalid_data 的真因）。 */
  async function refresh(specArg) {
    const spec = specArg != null && typeof specArg === "object" && !Array.isArray(specArg) ? specArg : {};
    const scope = typeof spec.scope === "string" ? spec.scope : "";
    const tasks = [];
    /* V4 周期口径（R08）：period ∈ 1h / 4h / intraday → 分时（range 透传）；1d / 1w / 1M → K 线（不发分时请求）。
       只带 range 的旧调用方保持旧语义（分时）。 */
    const period = typeof spec.period === "string" && spec.period ? spec.period : null;
    const klinePeriod = period === "1d" || period === "1w" || period === "1M";
    if (scope === "chip") {
      const id = typeof spec.instrumentId === "string" && spec.instrumentId ? spec.instrumentId : MKT_DEFAULT_CHIP_INSTRUMENT;
      tasks.push({ capability: "quote.latest", instrumentId: id, params: {} });
    } else if (scope === "watchlist" || scope === "quotes") {
      /* V4：quotes ＝ 任意资产集（市场页可见行等），与配置自选同一分片口径；instrumentIds 由调用方给。 */
      const ids = [];
      const raw = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of raw) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      for (let i = 0; i < ids.length; i += MKT_LIMITS.batchMax) {   // 32 项分片（R09）
        tasks.push({ capability: "quote.batch", params: { instrumentIds: ids.slice(i, i + MKT_LIMITS.batchMax) } });
      }
      if (!ids.length) return [];
    } else if (scope === "quote") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "quote refresh needs instrumentId")];
      }
      const range = period === "1h" || period === "4h" ? period : (typeof spec.range === "string" && spec.range ? spec.range : "1d");
      tasks.push({ capability: "quote.latest", instrumentId: spec.instrumentId, params: {} });
      if (klinePeriod) tasks.push({ capability: "chart.ohlc", instrumentId: spec.instrumentId, params: { limit: 180, interval: period } });
      else tasks.push({ capability: "chart.intraday", instrumentId: spec.instrumentId, params: { range } });
    } else if (scope === "calendar") {
      const p = {};
      if (typeof spec.fromMs === "number" && typeof spec.toMs === "number") { p.fromMs = Math.floor(spec.fromMs); p.toMs = Math.floor(spec.toMs); }
      tasks.push({ capability: "calendar.economic", params: p });
    } else if (scope === "news") {
      tasks.push({ capability: "news.feed", params: typeof spec.source === "string" && spec.source ? { source: spec.source, limit: 20 } : { limit: 20 } });
    } else if (scope === "macro") {
      if (typeof spec.instrumentId !== "string" || !spec.instrumentId) {
        return [errorResult("invalid_data", "macro refresh needs instrumentId")];
      }
      tasks.push({ capability: "macro.series", instrumentId: spec.instrumentId, params: { limit: 120 } });
    } else {
      return [errorResult("invalid_data", "unknown refresh scope")];   // 未知 scope 拒绝（纵深防御：生命周期层也拦，服务层不依赖它）
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
    }
    return results;
  }

  /* ---------- 订阅与调度 ---------- */

  const SVC_SCHEDULABLE = ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "news.search"];

  const scheduler = mktCreateScheduler({
    now,
    intervalFor(capability, id, demand) {
      if (capability === "chart.intraday") return MKT_TTL.intradayMs;
      if (capability === "chart.ohlc") return MKT_TTL.ohlcMs;
      if (capability === "calendar.economic") return MKT_TTL.calendarMs;
      if (capability === "news.feed") return MKT_TTL.newsMs;
      if (capability === "news.search") return MKT_TTL.newsSearchMs;
      /* V4：高频标的（demand.fastIds）走芯片级间隔；其余报价按自选级间隔 */
      if (capability === "quote.batch" && demand && Array.isArray(demand.fastIds) && id != null && demand.fastIds.indexOf(id) >= 0) {
        return refreshBaseSeconds * 1000;
      }
      if (capability === "quote.batch") return MKT_TTL.watchlistMs;
      return refreshBaseSeconds * 1000;
    },
    collectDue(due) {
      /* ADR D28：quote.batch 组装 params.instrumentIds（数组），不是逐 id 的单资产查询——
       * 只发单 instrumentId 会让路由器按「batch 无 ids」整批 unavailable 并被误判停滞降频。
       * 同一需求的批量项在同一拍合并为一次查询；单资产能力保持原样（不伪造 batch）。 */
      const batchBySubscriber = new Map();
      for (const item of due) {
        if (disposed || !enabled) break;
        if (SVC_SCHEDULABLE.indexOf(item.capability) < 0) continue;
        if (item.capability === "quote.batch") {
          let entry = batchBySubscriber.get(item.demand.subscriberId);
          if (!entry) { entry = { item, ids: [] }; batchBySubscriber.set(item.demand.subscriberId, entry); }
          if (item.instrumentId != null && entry.ids.indexOf(item.instrumentId) < 0) entry.ids.push(item.instrumentId);
          continue;
        }
        const capParams = (item.demand.params && item.demand.params[item.capability]) || {};
        const q = {
          capability: item.capability,
          instrumentId: item.instrumentId || undefined,
          params: item.capability === "chart.intraday"
            ? Object.assign({ range: "1d" }, capParams)
            : item.capability === "chart.ohlc" ? Object.assign({ limit: 180, interval: "1d" }, capParams)
              : Object.assign({}, capParams),
          requestId: "sched",
        };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0 })
          .then((r) => {
            scheduler.noteResult(item.capability, item.instrumentId || null, r && r.timing ? r.timing.providerTimestamp : null);
          })
          .catch(() => { /* 查询失败不影响排程 */ });
      }
      for (const entry of batchBySubscriber.values()) {
        const item = entry.item;
        const ids = entry.ids.length ? entry.ids : (Array.isArray(item.demand.ids) ? item.demand.ids.slice() : []);
        if (!ids.length) continue;
        /* 高频标的（demand.fastIds）单独成片并绕过 TTL：否则短间隔会被批量缓存（自选级 TTL）吃掉，高频名存实亡；
           普通标的照旧走缓存。片序：先普通后高频。 */
        const fastSet = Array.isArray(item.demand.fastIds) ? item.demand.fastIds : [];
        const normalIds = [];
        const fastIds = [];
        for (const id of ids) (fastSet.indexOf(id) >= 0 ? fastIds : normalIds).push(id);
        const chunks = [];
        for (let i = 0; i < normalIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: normalIds.slice(i, i + MKT_LIMITS.batchMax), fast: false });
        for (let i = 0; i < fastIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: fastIds.slice(i, i + MKT_LIMITS.batchMax), fast: true });
        for (const ch of chunks) {
        const chunk = ch.ids;   // V4 R09：一律 ≤32 项一片，超过不再 invalid_data
        const q = { capability: "quote.batch", params: { instrumentIds: chunk }, requestId: "sched" };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0, bypassTtl: ch.fast })
          .then((r) => {
            /* ADR D23 停滞按项判定：按 r.data 逐项的 timing.providerTimestamp 回填——批次级
             * 「最新值」会让同批停滞项被前进项重置（missed 永不累积，退避失效）；失败项自身
             * providerTimestamp 为 null 照常记停滞；整批失败（无 data）才逐 id 记 null。 */
            if (r && Array.isArray(r.data)) {
              for (const row of r.data) {
                if (row && row.instrumentId != null) {
                  scheduler.noteResult("quote.batch", row.instrumentId, row.timing && row.timing.providerTimestamp != null ? row.timing.providerTimestamp : null);
                }
              }
              return;
            }
            const ts = r && r.timing ? r.timing.providerTimestamp : null;
            for (const id of chunk) scheduler.noteResult("quote.batch", id, ts);
          })
          .catch(() => { /* 查询失败不影响排程 */ });
        }
      }
    },
  });

  function subscribe(demandArg) {
    if (disposed || !enabled) return null;
    const dm = demandArg == null ? {} : demandArg;
    const visibility = dm.visibility;
    if (visibility !== "visible" && visibility !== "background" && visibility !== "hidden") return null;
    if (!Array.isArray(dm.capabilities) || !dm.capabilities.length) return null;
    /* ADR D28：SVC_SCHEDULABLE 之外的能力（如本地 instrument.search）过滤后接受，不再整体
     * 拒绝——挂载层实发七能力 demand 会被整体拒掉，视图需求从未成功；过滤后为空才 null。 */
    const schedulable = [];
    const filtered = [];
    for (const c of dm.capabilities) {
      if (SVC_SCHEDULABLE.indexOf(c) >= 0) schedulable.push(c);
      else filtered.push(c);
    }
    if (!schedulable.length) return null;
    const ids = dm.ids == null ? [] : dm.ids;
    if (!Array.isArray(ids)) return null;
    for (const id of ids) {
      if (typeof id !== "string" || !mktInstrumentOf(id)) return null;
    }
    if (dm.priority !== 0 && dm.priority !== 1) return null;
    if (dm.expiresAt != null && !(typeof dm.expiresAt === "number" && Number.isFinite(dm.expiresAt))) return null;
    if (demands.size >= MKT_LIMITS.subscriptionsMax) return null;
    /* V4 需求级参数：{ <capability>: {…} }，逐能力过参数白名单（非法项整能力丢弃，不影响其它）。 */
    const params = {};
    if (dm.params && typeof dm.params === "object" && !Array.isArray(dm.params)) {
      for (const c of schedulable) {
        const pv = mktValidateQueryParams(c, dm.params[c]);
        if (pv.ok) params[c] = pv.normalized;
      }
    }
    const fastIds = [];
    if (Array.isArray(dm.fastIds)) {
      for (const x of dm.fastIds) if (typeof x === "string" && ids.indexOf(x) >= 0 && fastIds.indexOf(x) < 0) fastIds.push(x);
    }
    const subscriberId = "s" + (++subSeq);
    const demand = {
      subscriberId,
      generation,
      visibility,
      capabilities: schedulable,
      ids: ids.slice(),
      priority: dm.priority,
      expiresAt: dm.expiresAt == null ? null : dm.expiresAt,
      params,
      fastIds,
    };
    demands.set(subscriberId, demand);
    scheduler.setDemands(demands);
    return {
      subscriberId,
      generation,
      filtered,                                  // 回执注明被过滤的能力（ADR D28）
      unsubscribe() {
        demands.delete(subscriberId);
        scheduler.setDemands(demands);
      },
    };
  }

  function unsubscribe(subscriberId) {
    demands.delete(String(subscriberId == null ? "" : subscriberId));
    scheduler.setDemands(demands);
  }

  /* ---------- 配置 / 凭据 / 生命周期 ---------- */

  function abortAllInflight() {
    for (const c of Array.from(inflightCalls)) {
      try { c.abort(); } catch (e) { /* 已毁 */ }
    }
  }
  const inflightCalls = new Set();
  /* 按源登记的在途候选（ADR D24）：applyConfig 禁用单源时只中止该源的在途并放行其排队 waiter，
   * 其它源不受影响（全量 disable()/dispose() 仍经 abortAllInflight 中止全部）。 */
  const inflightByProvider = new Map();
  function abortProviderInflight(providerId) {
    const set = inflightByProvider.get(providerId);
    if (set) {
      for (const c of Array.from(set)) {
        try { c.abort(); } catch (e) { /* 已毁 */ }
      }
    }
    gates.cancelProvider(providerId);
  }

  function enable() {
    if (disposed || enabled) return;
    enabled = true;
    budget.load();
    scheduler.setDemands(demands);
  }

  function disable() {
    if (disposed || !enabled) return;
    enabled = false;
    generation++;                                   // 代际 fence
    for (const key of Array.from(epochs.keys())) epochs.set(key, epochs.get(key) + 1);
    abortAllInflight();
    gates.cancelAll();
    flights.clear();
    scheduler.clearDemands();                       // 清排程与需求
    demands.clear();                                // 缓存冻结保留（不清 last-good / L2）
  }

  function applyConfig(cfgArg) {
    if (disposed) return;
    const cfg = cfgArg == null ? {} : cfgArg;
    const prevEnabled = Object.assign(Object.create(null), enabledSet);
    const providersCfg = cfg.providers && typeof cfg.providers === "object" ? cfg.providers : null;
    const prevRoutes = routeOverride;
    configProvidersInto({
      providers: providersCfg || currentProvidersConfig(),
      routes: cfg.routes && typeof cfg.routes === "object" ? cfg.routes : routeOverride,
      refreshBaseSeconds: cfg.refreshBaseSeconds,
      market_provider_consents: cfg.market_provider_consents,   // ADR D27：同意记录随配置走（键缺失 = 两道门）
    });
    /* V4 自定义资产：先登记再重建设置 provider 的符号索引（顺序不能反——重建要看到新目录）；有增/删/改就
       清空缓存（被移除标的的旧条目不得再被读到）并强制重建。非法条目按 rejected 计数，不中断其它配置。 */
    let customChanged = false;
    if (cfg.market_instruments_custom !== undefined) {
      const custom = mktRegisterCustomInstruments(Array.isArray(cfg.market_instruments_custom) ? cfg.market_instruments_custom : []);
      customOwned = true;
      customChanged = custom.added > 0 || custom.removed > 0 || custom.updated > 0;
      if (customChanged) { cache.clear(); newsHandles.clear(); }
    }
    rebuildRegistry(prevRoutes, prevEnabled, customChanged);
    /* ADR D24：单源禁用 → 该源配置代际 bump + 中止该源在途与排队（其它源不动）；
     * 不再按凭据档整体 fence（混档链下 bump "anon" 会误伤同档其它源）。
     * auth/quota 冻结的解除仍按凭据档（resumeProfile，引擎分册 §2.4）。 */
    const changedProfiles = new Set();
    for (const rec of admissionTable) {
      if (!rec) continue;
      const before = prevEnabled[rec.id] === true;
      const afterv = enabledSet[rec.id] === true;
      if (before !== afterv && rec.admission === "APPROVED") {
        changedProfiles.add(profileFor(rec.id));
        if (before && !afterv) {
          sourceEpochs.set(rec.id, (sourceEpochs.get(rec.id) || 0) + 1);
          abortProviderInflight(rec.id);
        }
      }
    }
    generation++;
    for (const p of changedProfiles) breaker.resumeProfile(p);
    for (const dm of demands.values()) dm.generation = generation;
    if (enabled) scheduler.setDemands(demands);
    if (cfg.enabled === true) enable();
    else if (cfg.enabled === false) disable();
  }

  function currentProvidersConfig() {
    const out = {};
    for (const rec of admissionTable) {
      if (!rec) continue;
      out[rec.id] = { enabled: enabledSet[rec.id] === true };
    }
    return out;
  }

  /* 登记表随配置即刻重建（此前 routeOverride 只写不读，运行期改 market_routes 要等下次启动才生效）：
   * 登记表是 routes 与「准入 × 启用（× 凭据）」的唯一载体，所以路由顺序、任一源的启用状态或
   * needsCredential 源的凭据在场与否变了都重建。生产链上引擎不注入 registry（10-engine.cjs 的
   * ensureServices 交 config + admission），重建走的就是这里；注入了 registry 的夹具不重建——那是调用方自己的替身。 */
  function rebuildRegistry(prevRoutes, prevEnabled, force) {
    if (d.registry) return;
    const sig = consentSignature();
    const consentChanged = sig !== lastConsentSig;   // consent 门结果变了：登记表必须重建（ADR D27）
    lastConsentSig = sig;
    const credSig = credentialSignature();
    const credChanged = credSig !== lastCredSig;     // needsCredential 源的凭据在场与否变了：同样必须重建
    lastCredSig = credSig;
    if (!force && !consentChanged && !credChanged && routeOverride === prevRoutes) {
      let sameEnabled = true;
      for (const rec of admissionTable) {
        if (rec && (prevEnabled[rec.id] === true) !== (enabledSet[rec.id] === true)) { sameEnabled = false; break; }
      }
      if (sameEnabled) return;
    }
    registry = mktBuildRegistry({ config: { providers: currentProvidersConfig(), routes: routeOverride || {} }, admission: consentedAdmissionTable(), credentialGet: credentialPresent, instruments: mktAllInstruments() });
  }

  function setCredential(profileId, value) {
    if (disposed) return;
    const p = String(profileId == null ? "" : profileId);
    credentials.set(p, value == null ? null : String(value));
    bumpEpoch(p);                    // 只 fence 该凭据档；不重置本地预算
    breaker.resumeProfile(p);        // auth 冻结与 quota 暂停随凭据变更解除
    /* needsCredential 源（金十）凭据在场与否可能翻转：触发登记表重建（启用中的金十没 Token 不在册，
     * 设好 Token 立即入册；清掉 Token 反向出册）。没变化的重建会被 rebuildRegistry 的指纹判等挡掉。 */
    try { rebuildRegistry(routeOverride, Object.assign({}, enabledSet), false); } catch { /* 重建失败保旧表 */ }
    emitSystem("auth", null);
  }

  function dispose() {
    if (disposed) return;
    disable();
    disposed = true;
    scheduler.dispose();
    gates.cancelAll();
    flights.clear();
    cache.clear();                   // dispose 释放全部资源（last-good 一并清除）
    breaker.clear();
    newsHandles.clear();
    if (customOwned) { mktRegisterCustomInstruments([]); customOwned = false; }   // 自定义资产随本实例退场
  }

  /* 清空 L2 缓存与 last-good（诊断页「清空缓存」）：同步、幂等；不动本地日预算、
   * 不动熔断状态、不发任何请求。快讯句柄注册表一并清空（D17：句柄失效 → 消费端回首屏）。 */
  function clearCache() {
    cache.clear();
    newsHandles.clear();
  }

  /* 诊断页「测试连接」：用户显式触发的有界单次探测。只对指定的 (provider, capability)
   * 发一次请求，绕过熔断 OPEN 与 quota 暂停（quota 暂停只有两条恢复路径：凭据变更，
   * 或这里探测成功）；不绕过 auth 冻结、预算、并发闸与 deadline。失败按常规记账。
   * 冷却 60 秒内重复触发回 rate_limit（带 retryAt），不让诊断页变成绕过限流的口子。 */
  async function probe(providerIdArg, capabilityArg) {
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const providerId = String(providerIdArg == null ? "" : providerIdArg);
    const capability = String(capabilityArg == null ? "" : capabilityArg);
    if (SVC_PROBE_CAPABILITIES.indexOf(capability) < 0) return errorResult("unsupported", "capability not probeable", { providerId });
    const p = registry.providers.find((x) => x.id === providerId);
    if (!p) return errorResult("unsupported", "provider not registered", { providerId });
    if (enabledSet[providerId] !== true) return errorResult("disabled", "provider disabled", { providerId });
    let instrumentId = null;
    if (capability === "quote.latest" || capability === "chart.intraday" || capability === "chart.ohlc" ||
        capability === "macro.series" || capability === "fundamental.snapshot") {
      instrumentId = MKT_DEFAULT_WATCHLIST.find((id) => p.declares(capability, id)) ||
        mktAllInstruments().find((ins) => p.declares(capability, ins.id) && ins.custom !== true);
      instrumentId = instrumentId && typeof instrumentId === "object" ? instrumentId.id : instrumentId;
      if (!instrumentId) return errorResult("unsupported", "provider declares no instrument for " + capability, { providerId });
    }
    const t0 = now();
    if (t0 < probeNotBefore) return errorResult("rate_limit", "probe cooling down", { providerId, retryAt: probeNotBefore });
    probeNotBefore = t0 + SVC_PROBE_COOLDOWN_MS;
    const q = {
      capability,
      instrumentId,
      params: capability === "chart.intraday" ? { range: "1d" }
        : capability === "calendar.economic" ? { range: "today" }
          : capability === "chart.ohlc" ? { limit: 30, interval: "1d" }
            : capability === "macro.series" ? { limit: 12 } : {},
      qualityRequirement: null,
      probe: providerId,
    };
    const r = await runPipeline(q, capability, cacheKeyOf(capability, q), null, {
      signal: null,
      deadlineAt: t0 + MKT_LIMITS.queryTotalMs,
      priority: 1,
      visibility: "visible",
    });
    /* 探测只回报这次请求本身：失败不拿 last-good 顶替。 */
    if (r.error) return errorResult(r.error.code, r.error.message, { providerId, retryAt: r.retryAt });
    return r;
  }

  /* ---------- health ---------- */

  function health() {
    const t = now();
    const lat = metrics.percentiles();
    const providers = [];
    for (const p of registry.providers) {
      let worst = "closed";
      let openUntil = null;
      let halfOpenProbe = false;
      /* 熔断键带 market 维（资产的 exchange）：同一能力的全部市场合起来看最差的一个 */
      for (const c of p.manifest.capabilities || []) {
        for (const snap of breaker.snapshotsWithPrefix(p.id + "|" + c.capability + "|")) {
          if (snap.freeze === "auth") worst = "frozen-auth";
          else if (snap.freeze === "quota" && worst !== "frozen-auth") worst = "frozen-quota";
          else if (snap.freeze === "rate" && worst === "closed") worst = "frozen-rate";
          else if (snap.state === "open" && (worst === "closed" || worst === "frozen-rate")) worst = "open";
          else if (snap.state === "probing" && worst === "closed") worst = "half-open";
          if (snap.openUntil != null && (openUntil == null || snap.openUntil > openUntil)) openUntil = snap.openUntil;
          if (snap.halfOpenProbe) halfOpenProbe = true;
        }
      }
      const u = budget.usageOf(p.id);
      /* limit 与 used 同口径（S8 审查 A-F3）：used 是该源各能力当日合计，limit 取各能力限额之和——
         旧写法只取首个能力的单桶值，几个能力都用上时读数就成了 used>limit。任一能力不设预算则不给上限。 */
      let limit = null;
      for (const c of (p.manifest.capabilities || [])) {
        const cl = budget.limitOf(p.id, c.capability);
        if (cl != null) limit = (limit || 0) + cl;   // 只加设了预算的能力：与 used 的计数范围一致
      }
      let admission = "BLOCKED";
      for (const rec of admissionTable) {
        if (rec && rec.id === p.id) { admission = rec.admission; break; }
      }
      providers.push({
        id: p.id,
        admission,
        enabled: enabledSet[p.id] === true,
        consentOk: true,   // 登记即过三道门（ADR D27）；被 consent 拦下的源在下方补条目
        circuit: { state: worst, openUntil, halfOpenProbe },
        budget: { used: u.used, limit, day: u.day },
        usage: { day: u.day, counts: u.counts },
      });
    }
    /* ADR D27 + D32：APPROVED ∧ enabled 但未登记的源——登记表里没有，health 补一条脱敏条目。
     * gateReason 区分拦它的那道门：needsCredential 源缺凭据（金十未设 Token）→ "credential"（用户该做的是
     * 填 Token，重新开关无效）；consent 记录不符 → "consent"（重新开启一次即恢复）。 */
    const registeredIds = Object.create(null);
    for (const p of registry.providers) registeredIds[p.id] = true;
    for (const rec of admissionTable) {
      if (!rec || rec.admission !== "APPROVED" || registeredIds[rec.id]) continue;
      if (enabledSet[rec.id] !== true) continue;
      const u = budget.usageOf(rec.id);
      providers.push({
        id: rec.id,
        admission: rec.admission,
        enabled: true,
        consentOk: false,
        gateReason: rec.needsCredential === true && !credentialPresent(rec.id) ? "credential" : "consent",
        circuit: { state: "closed", openUntil: null, halfOpenProbe: false },
        budget: { used: u.used, limit: null, day: u.day },
        usage: { day: u.day, counts: {} },
      });
    }
    const gs = gates.stats();
    return {
      generation,
      routes: Object.keys(registry.routes || {}).reduce((o, k) => { o[k] = registry.routes[k].slice(); return o; }, {}),
      customInstruments: mktCustomInstruments().length,
      owner: { instanceId: null, startedAt, endpointKind: null },
      uptimeMs: Math.max(0, t - startedAt),
      providers,
      counters: {
        queries: metrics.counters.queries,
        upstreamRequests: metrics.counters.upstreamRequests,
        cacheHits: metrics.counters.cacheHits,
        failures: metrics.counters.failures,
        inflight: gs.global,
        queued: gates.waiting(),
        providerExecutions: metrics.counters.providerExecutions,   // ADR D22：execute 次数，只进诊断
        httpAttempts: metrics.counters.httpAttempts,               // 真实出网 HTTP 次数（预算同口径）
        queueFull: metrics.counters.queueFull,                     // 队列硬上限拒绝次数
      },
      latency: { p50Ms: lat.p50Ms, p95Ms: lat.p95Ms },
      updatedAt: t,
    };
  }

  /* 测试与诊断只读辅助（非冻结接口）。 */
  function __internals() {
    return { cache, flights, breaker, budget, gates, metrics, scheduler, demands, newsHandles, epochs, credentials, enabledSet,
      get registry() { return registry; } };   // applyConfig 的 routes / 启用状态即刻生效（MC-SVC-46）靠它观察
  }

  return {
    enable,
    disable,
    subscribe,
    unsubscribe,
    query,
    refresh,
    health,
    applyConfig,
    setCredential,
    clearCache,
    probe,
    dispose,
    __internals,
  };
}

/* 保底批次的逐项重标（S8 审查 A-F1）：quote.batch 的 last-good 存的是成功当时的逐项信封，质量位是那时的 live。
 * 结果级已标 stale＋last-good，但挂载的行投影、芯片、预警引擎读的都是逐项质量位——不逐项重标，过期价就会被
 * 当实时价评估、当现价显示。契约 §1 硬规则 2（ok＋error ⇒ stale＋last-good）对逐项信封同样成立。
 * 只重标带数据的项；本来就没数据的项（unsupported 等）保留自己的错误与未知质量。不改写入缓存的对象。 */
function restampLastGoodBatch(capability, data, failure) {
  if (capability !== "quote.batch" || !Array.isArray(data)) return data;
  return data.map((env) => {
    if (env == null || typeof env !== "object" || env.quote == null) return env;
    const q = env.quality && typeof env.quality === "object" ? env.quality : {};
    const warnings = (Array.isArray(q.warnings) ? q.warnings : []).concat(["last-good"]);   // last-good 只在成功时写入：逐项警示里不会已有同名项
    return Object.assign({}, env, {
      quality: Object.assign({}, q, { status: "partial", freshness: "stale", warnings }),
      error: failure,
    });
  });
}

/* FNV-1a（services 私有小副本，用于 news queryHash）。 */
function svcStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}
/* services/06-metrics.cjs —— 计数与延迟分位（有界环形样本 256），health() 投影。
 * 零样本 → null（明确「无数据」，不用 0 冒充）；不落盘。 */
"use strict";

function mktCreateMetrics(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const capacity = MKT_LIMITS.latencySamples;
  const ring = new Float64Array(capacity);
  let ringN = 0;
  let ringPos = 0;
  /* ADR D22：providerExecutions = adapter execute 次数（只进诊断）；httpAttempts = 真实出网
   * HTTP 次数（含重定向跳、翻页、协议握手，预算同口径）；queueFull = 队列硬上限拒绝次数。 */
  const counters = { queries: 0, upstreamRequests: 0, cacheHits: 0, failures: 0, inflight: 0, queued: 0, providerExecutions: 0, httpAttempts: 0, queueFull: 0 };

  function recordLatency(ms) {
    ring[ringPos] = ms;
    ringPos = (ringPos + 1) % capacity;
    if (ringN < capacity) ringN++;
  }

  /* 最近值优先：环形覆盖后旧样本自然淘汰。 */
  function percentiles() {
    if (ringN === 0) return { p50Ms: null, p95Ms: null, samples: 0 };
    const arr = [];
    for (let i = 0; i < ringN; i++) arr.push(ring[i]);
    arr.sort((a, b) => a - b);
    return {
      p50Ms: arr[Math.floor((arr.length - 1) * 0.5)],
      p95Ms: arr[Math.floor((arr.length - 1) * 0.95)],
      samples: arr.length,
    };
  }

  return {
    counters,
    recordLatency,
    percentiles,
    updatedAt: now,
  };
}
// ===== gateway/00-wire.cjs · 网关线上协议：常量与纯函数 =====
// 依据：总纲 specs/market-center.md §4.2（帧上限、握手/请求/应答形状、角色权限）、
// 架构分册 specs/market-architecture.md §6（帧与校验、权限矩阵、限流计数）。
// 本片只引用 core 层符号（MKT_PROTOCOL_VERSION / mktErr / mktScrubText / mktIsOwn），
// 不做任何 I/O；由 10-server 与 20-client 消费。拼接作用域内声明，勿在本片启动任何定时器。

var mktGwCrypto = require("node:crypto");

// ---- 协议常量（总纲 §4.2 / §6 预算表，冻结值） ----
var MKT_GW_PROTOCOL_V = 2; // 与 core 的 MKT_PROTOCOL_VERSION 同值；本片独立常量避免跨层读对象（V4.0：2，移除 mcp 角色）
var MKT_GW_HANDSHAKE_MAX_BYTES = 4096;
var MKT_GW_REQUEST_MAX_BYTES = 16384;
var MKT_GW_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
var MKT_GW_MAX_CONNECTIONS = 8;
var MKT_GW_IDLE_CLOSE_MS = 5000;
var MKT_GW_LEASE_MAX_MS = 120000;
var MKT_GW_CLOSE_GRACE_MS = 500;

// 角色：V4.0（NO_MCP）起只有 peer。market MCP 服务与其角色一并移除；旧角色名在握手即被拒（bad_frame）。
var MKT_GW_ROLES = { peer: 1 };
var MKT_GW_ACTIONS = { query: 1, health: 1 };
// 握手失败码（应答 error 字段取值；bad_frame 为快拒分类，同样回给对端便于排查）
var MKT_GW_HANDSHAKE_ERRORS = { unauthorized: 1, bad_version: 1, busy: 1, bad_frame: 1 };

// ---- UTF-8 严格解码（§6.1：失败 → 快拒 bad_frame） ----
var mktGwUtf8Decoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: true }) : null;

function mktGwDecodeUtf8(buf) {
  if (!mktGwUtf8Decoder) return buf.toString("utf8");
  try {
    return mktGwUtf8Decoder.decode(buf);
  } catch (e) {
    throw mktErr("invalid_data", "frame is not valid utf-8");
  }
}

function mktGwIsPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// core 的 mktIsOwn 是「查表取值」（值可能是 false / 0 / null）；判断「有没有这个键」必须用本函数。
// 拿 mktIsOwn 当布尔用，值为 false 的键会被当成不存在——白名单键被跳过、总开关关不掉都出自这里。
function mktGwHasOwn(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
}

// 健康快照的 owner 视图：服务层不知道实例身份，role / owner.instanceId / gateway 诊断块
// （快拒计数，架构分册 §6）由网关应答与 lifecycle 的 health() 共用这一处补齐。
function mktGwOwnerHealthView(snap, instanceId, gatewayStats) {
  if (!mktGwIsPlainObject(snap)) return snap;
  var owner = mktGwIsPlainObject(snap.owner) ? Object.assign({}, snap.owner) : {};
  if (owner.instanceId == null) owner.instanceId = instanceId;
  var out = Object.assign({}, snap, { role: "owner", owner: owner });
  if (gatewayStats) out.gateway = Object.assign({}, gatewayStats);
  return out;
}

// 未知键拒绝（§6.1 字段白名单）
function mktGwCheckKeys(obj, allowed) {
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    if (!mktGwHasOwn(obj, keys[i])) continue;
    if (!mktGwHasOwn(allowed, keys[i])) return false;
  }
  return true;
}

// ---- 握手行解析 ----
// → { ok:true, auth, role, instanceId } | { ok:false, error:"bad_frame"|"bad_version" }
function mktGwParseHandshake(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame" };
  if (!mktGwCheckKeys(obj, { v: 1, auth: 1, role: 1, instanceId: 1 })) return { ok: false, error: "bad_frame" };
  if (obj.v !== MKT_GW_PROTOCOL_V) return { ok: false, error: "bad_version" };
  if (typeof obj.auth !== "string" || obj.auth.length < 16 || obj.auth.length > 512 || !/^[0-9a-f]+$/.test(obj.auth)) {
    return { ok: false, error: "bad_frame" };
  }
  if (!mktIsOwn(MKT_GW_ROLES, obj.role)) return { ok: false, error: "bad_frame" };
  if (typeof obj.instanceId !== "string" || obj.instanceId.length < 1 || obj.instanceId.length > 128) {
    return { ok: false, error: "bad_frame" };
  }
  return { ok: true, auth: obj.auth, role: obj.role, instanceId: obj.instanceId };
}

// 认证材料比对：先比长度再常数时间比较（§6.1 / §5.5）
function mktGwAuthEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  var a = Buffer.from(provided, "utf8");
  var b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return mktGwCrypto.timingSafeEqual(a, b);
}

// ---- 请求行解析（一个连接一次请求；白名单外的动作不存在，§4.2） ----
// → { ok:true, id, generation, action, query?, leaseMs? } | { ok:false, error:"bad_frame", id:"" }
function mktGwParseRequest(line) {
  var obj;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    return { ok: false, error: "bad_frame", id: "" };
  }
  if (!mktGwIsPlainObject(obj)) return { ok: false, error: "bad_frame", id: "" };
  if (!mktGwCheckKeys(obj, { id: 1, generation: 1, action: 1, query: 1, leaseMs: 1 })) {
    return { ok: false, error: "bad_frame", id: typeof obj.id === "string" ? obj.id : "" };
  }
  var id = typeof obj.id === "string" && obj.id.length >= 1 && obj.id.length <= 128 && /^[\x20-\x7e]*$/.test(obj.id) ? obj.id : null;
  if (id == null) return { ok: false, error: "bad_frame", id: "" };
  if (typeof obj.generation !== "number" || !Number.isFinite(obj.generation) || obj.generation < 0 || Math.floor(obj.generation) !== obj.generation) {
    return { ok: false, error: "bad_frame", id: id };
  }
  if (!mktIsOwn(MKT_GW_ACTIONS, obj.action)) return { ok: false, error: "bad_frame", id: id };
  if (obj.action === "query" && !mktGwIsPlainObject(obj.query)) return { ok: false, error: "bad_frame", id: id };
  if (mktGwHasOwn(obj, "leaseMs") && (typeof obj.leaseMs !== "number" || !Number.isFinite(obj.leaseMs) || obj.leaseMs < 0 || obj.leaseMs > MKT_GW_LEASE_MAX_MS)) {
    return { ok: false, error: "bad_frame", id: id };
  }
  var out = { ok: true, id: id, generation: obj.generation, action: obj.action };
  if (obj.action === "query") out.query = obj.query;
  if (mktGwHasOwn(obj, "leaseMs")) out.leaseMs = obj.leaseMs;
  return out;
}

// ---- 角色权限（架构分册 §6.2；V4.0 起仅 peer 一个角色，无按角色裁剪的能力子集） ----
// → null（允许）| { code, message }。query 的 capability 只做形态校验（非空字符串）；能力是否存在、参数是否
// 在白名单内由服务层 validateQuery 判（网关层不持有能力表，避免两处漂移）。未知角色一律拒绝（纵深防御）。
function mktGwCheckPermission(role, action, query) {
  if (role !== "peer") return { code: "unauthorized", message: "unknown role" };
  if (action === "health") return null;
  if (action !== "query" || !mktGwIsPlainObject(query)) return { code: "invalid_data", message: "bad request" };
  if (typeof query.capability !== "string" || query.capability === "" || query.capability.length > 40) {
    return { code: "invalid_data", message: "bad request" };
  }
  return null;
}

// 需求租约：peer 限 0..120000
function mktGwEffectiveLeaseMs(role, leaseMs) {
  if (role !== "peer") return 0;
  var n = Number(leaseMs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
}

// ---- 协议层错误 ----
// unauthorized / bad_version / busy / stale_generation / no_owner / timeout / cancelled 不在
// 总纲 §7 的 16 个 MarketResult 错误码表内，是网关协议层错误；绝不能经 core 的 mktErr 构造
// （mktErr 对表外码抛错）。引擎把它映射进 16 码表（见 10-engine 的 resultFromError）。
function mktGwProtocolError(code, message) {
  var e = new Error(mktScrubText(String(message || code)));
  e.code = String(code);
  e.protocol = true;
  return e;
}

// ---- 应答构造（文本一律经 mktScrubText；认证材料从不进入任何应答字段） ----
function mktGwEncodeLine(value) {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}

function mktGwHandshakeOk(generation, instanceId) {
  return { v: MKT_GW_PROTOCOL_V, ok: true, generation: generation, instanceId: mktScrubText(String(instanceId == null ? "" : instanceId)) };
}

function mktGwHandshakeError(error) {
  var code = mktIsOwn(MKT_GW_HANDSHAKE_ERRORS, error) ? error : "bad_frame";
  return { v: MKT_GW_PROTOCOL_V, ok: false, error: code };
}

function mktGwRequestOk(id, generation, result) {
  return { id: id, generation: generation, result: result };
}

function mktGwRequestError(id, generation, code, message) {
  var msg = mktScrubText(String(message == null ? "" : message));
  if (msg.length > 500) msg = msg.slice(0, 500) + "…";
  return { id: id, generation: generation, error: { code: String(code), message: msg } };
}

function mktGwLineFits(buf) {
  return buf.length <= MKT_GW_RESPONSE_MAX_BYTES;
}
// ===== gateway/10-server.cjs · 网关服务端（UDS；引擎本阶段只在 POSIX 上运行，架构分册 §5.8） =====
// 依据：总纲 §4.2、架构分册 §6.3/§6.4。一个连接只处理一次握手和一次请求，应答后关闭；
// 并发 ≤8（第 9 个立即 busy）、每连接空闲 5s 关、快拒计数、优雅关闭排空在途 ≤500ms。
// 关闭后不留下任何句柄与定时器；本片不做 owner 选举，也不 unlink 端点文件（那是 lifecycle 的职责，
// 见架构分册 §5.4：只有选举六步与失去所有权后的自清理允许动端点文件）。

function mktCreateGateway(deps) {
  var net = require("node:net");
  var service = deps.service;
  var endpoint = String(deps.endpoint || "");
  var log = deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var now = typeof deps.now === "function" ? deps.now : Date.now;
  var authMaterial = deps.auth;
  var token = typeof authMaterial === "string" ? authMaterial : authMaterial && authMaterial.token;
  var ownerInstanceId = deps.instanceId != null ? String(deps.instanceId) : (authMaterial && authMaterial.instanceId) || "";
  // 当前代际：lifecycle 传入 getGeneration()；缺省回退 service 上的只读视图
  var getGeneration =
    typeof deps.getGeneration === "function"
      ? deps.getGeneration
      : function () {
          if (service && typeof service.generation === "function") return service.generation();
          if (service && typeof service.generation === "number") return service.generation;
          return 0;
        };
  // 每次 accept 新连接批前的 owner 自证钩子（架构分册 §5.4）：返回 false → 立即停听
  var onAccept = typeof deps.onAccept === "function" ? deps.onAccept : null;
  // 测试可注入更短空闲窗；生产用冻结值
  var idleMs = Number.isFinite(deps.idleMs) && deps.idleMs > 0 ? Math.floor(deps.idleMs) : MKT_GW_IDLE_CLOSE_MS;

  var server = null;
  var listenState = "idle"; // idle | listening | closed
  var closing = false;
  var closeWaiter = null;
  var sockets = new Set();
  var abandoned = false;
  var stats = {
    accepted: 0,
    connections: 0,
    handshakeOk: 0,
    requests: 0,
    busy: 0,
    unauthorized: 0,
    bad_version: 0,
    bad_frame: 0,
    frame_too_large: 0,
    stale_generation: 0,
    response_too_large: 0,
    idle_closed: 0,
    aborted: 0,
    rejected: 0,
  };

  function touchStats(key) {
    stats[key] = (stats[key] || 0) + 1;
  }

  // ---- 单连接状态机 ----
  function armIdle(conn) {
    if (conn.idleTimer) clearTimeout(conn.idleTimer);
    conn.idleTimer = setTimeout(function () {
      conn.idleTimer = null;
      if (conn.done) return;
      touchStats("idle_closed");
      destroyConn(conn);
    }, idleMs);
    if (typeof conn.idleTimer.unref === "function") conn.idleTimer.unref();
  }

  function clearConnTimers(conn) {
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    if (conn.finTimer) { clearTimeout(conn.finTimer); conn.finTimer = null; }
  }

  function detachConn(conn) {
    clearConnTimers(conn);
    if (sockets.has(conn.socket)) {
      sockets.delete(conn.socket);
      stats.connections = sockets.size;
    }
    if (conn.ac) {
      conn.ac.abort();
      conn.ac = null;
      touchStats("aborted");
    }
    if (closeWaiter && closeWaiter.trySettle) closeWaiter.trySettle(); // 排空后结算关停
  }

  function destroyConn(conn) {
    conn.done = true;
    detachConn(conn);
    try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
  }

  // 快拒：计数 + 可选一行应答 + 立即销毁（§6.3）
  function failFast(conn, kind, replyLine) {
    touchStats(kind);
    touchStats("rejected");
    if (replyLine) {
      try { conn.socket.write(replyLine); } catch (e) { /* destroy 兜底 */ }
    }
    destroyConn(conn);
  }

  function replyAndClose(conn, lineBuf) {
    if (conn.done) return;
    conn.done = true;
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    try { conn.socket.end(lineBuf); } catch (e) { destroyConn(conn); return; }
    // 客户端不读时避免悬挂：有限时窗后强拆（unref，结算即清）
    conn.finTimer = setTimeout(function () {
      conn.finTimer = null;
      try { conn.socket.destroy(); } catch (e) { /* 已关 */ }
    }, idleMs);
    if (typeof conn.finTimer.unref === "function") conn.finTimer.unref();
  }

  function handleHandshake(conn, lineBuf) {
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) { return failFast(conn, "bad_frame"); }
    var hs = mktGwParseHandshake(text);
    if (!hs.ok) {
      if (hs.error === "bad_version") return failFast(conn, "bad_version", mktGwEncodeLine(mktGwHandshakeError("bad_version")));
      return failFast(conn, "bad_frame");
    }
    if (!mktGwAuthEqual(hs.auth, token)) {
      return failFast(conn, "unauthorized", mktGwEncodeLine(mktGwHandshakeError("unauthorized")));
    }
    conn.role = hs.role;
    stats.handshakeOk++;
    conn.phase = "request";
    conn.limit = MKT_GW_REQUEST_MAX_BYTES;
    try { conn.socket.write(mktGwEncodeLine(mktGwHandshakeOk(getGeneration(), ownerInstanceId))); } catch (e) { destroyConn(conn); }
  }

  function sendResult(conn, id, generation, result) {
    var okLine = mktGwEncodeLine(mktGwRequestOk(id, generation, result));
    if (!mktGwLineFits(okLine)) {
      touchStats("response_too_large");
      touchStats("rejected");
      // 应答超 2MB：安全拒绝，回小错误帧（§6.1 应答上限）
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(id, generation, "invalid_data", "response too large")));
    }
    stats.requests++;
    replyAndClose(conn, okLine);
  }

  async function handleRequest(conn, lineBuf) {
    conn.phase = "replying";
    var generation = getGeneration();
    var text;
    try { text = mktGwDecodeUtf8(lineBuf); } catch (e) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError("", generation, "invalid_data", "bad_frame")));
    }
    var req = mktGwParseRequest(text);
    if (!req.ok) {
      return failFast(conn, "bad_frame", mktGwEncodeLine(mktGwRequestError(req.id || "", generation, "invalid_data", "bad_frame")));
    }
    if (req.generation !== generation) {
      touchStats("stale_generation");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, "stale_generation", "generation mismatch")));
    }
    var perm = mktGwCheckPermission(conn.role, req.action, req.query);
    if (perm) {
      touchStats("rejected");
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, perm.code, perm.message)));
    }
    if (req.action === "health") {
      var snap;
      try { snap = await service.health(); } catch (e) {
        return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "health failed")));
      }
      // 与 lifecycle 的 health() 同口径：服务层快照的 generation 是服务自己的计数，对外报选举代际
      return sendResult(conn, req.id, generation, mktGwOwnerHealthView(
        Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), ownerInstanceId, statsSnapshot()));
    }
    // query（配置写 / 凭据写 / 订阅 / 通知动作在协议层不存在，§4.2）
    var leaseMs = mktGwEffectiveLeaseMs(conn.role, req.leaseMs);
    conn.ac = new AbortController();
    var result;
    try {
      result = await service.query(req.query, { leaseMs: leaseMs, signal: conn.ac.signal });
    } catch (e) {
      return replyAndClose(conn, mktGwEncodeLine(mktGwRequestError(req.id, generation, (e && e.code) || "unavailable", (e && e.message) || "query failed")));
    } finally {
      conn.ac = null;
    }
    if (conn.done) return; // 连接已断（结果按在途中止丢弃）
    sendResult(conn, req.id, generation, result);
  }

  function drain(conn) {
    if (conn.done || conn.processing) return;
    var idx = conn.buf.indexOf(0x0a);
    if (idx === -1) {
      if (conn.buf.length > conn.limit) failFast(conn, "frame_too_large");
      return;
    }
    var line = conn.buf.slice(0, idx);
    conn.buf = conn.buf.slice(idx + 1);
    if (line.length > conn.limit) return failFast(conn, "frame_too_large");
    if (conn.phase === "handshake") {
      handleHandshake(conn, line);
    } else if (conn.phase === "request") {
      conn.processing = true;
      Promise.resolve(handleRequest(conn, line)).catch(function (e) {
        log.error(mktScrubText("gateway request handler error: " + ((e && e.message) || e)));
        destroyConn(conn);
      }).then(function () {
        conn.processing = false;
        if (!conn.done && conn.buf.length > 0) drain(conn); // 请求后多余数据在 onData 拦截，此处兜底
      });
    }
  }

  function onData(conn, chunk) {
    if (conn.done) return;
    // 应答期再收到数据 = 违反一次性协议（§4.2）
    if (conn.phase === "replying") return failFast(conn, "bad_frame");
    armIdle(conn);
    conn.buf = conn.buf.length === 0 ? chunk : Buffer.concat([conn.buf, chunk]);
    drain(conn);
  }

  function attach(socket) {
    var conn = { socket: socket, phase: "handshake", buf: Buffer.alloc(0), limit: MKT_GW_HANDSHAKE_MAX_BYTES, idleTimer: null, finTimer: null, ac: null, role: null, done: false, processing: false };
    sockets.add(socket);
    stats.accepted++;
    stats.connections = sockets.size;
    armIdle(conn);
    socket.on("data", function (chunk) { onData(conn, chunk); });
    socket.on("error", function () { destroyConn(conn); });
    socket.on("close", function () { destroyConn(conn); });
  }

  function onConnection(socket) {
    if (closing) { try { socket.destroy(); } catch (e) { /* 已关 */ } return; }
    if (onAccept) {
      var ok = false;
      try { ok = onAccept() !== false; } catch (e) { ok = false; }
      if (!ok) {
        // owner 自证失败：不再收新连接，进入关停序（§5.4）
        try { socket.destroy(); } catch (e2) { /* 已关 */ }
        startClose(MKT_GW_CLOSE_GRACE_MS);
        return;
      }
    }
    if (sockets.size >= MKT_GW_MAX_CONNECTIONS) {
      touchStats("busy");
      touchStats("rejected");
      socket.on("error", function () {});
      try { socket.end(mktGwEncodeLine(mktGwHandshakeError("busy"))); } catch (e) { try { socket.destroy(); } catch (e2) { /* 已关 */ } }
      // busy 应答后立即关闭：FIN 已发，限时兜底强拆（不进 sockets 集合，无空闲定时器）
      var busyTimer = setTimeout(function () { try { socket.destroy(); } catch (e3) { /* 已关 */ } }, 1000);
      if (typeof busyTimer.unref === "function") busyTimer.unref();
      return;
    }
    attach(socket);
  }

  // ---- 生命周期 ----
  function listen() {
    return new Promise(function (resolve, reject) {
      if (listenState === "listening") return resolve();
      if (!server) {
        server = net.createServer(onConnection);
        server.on("error", function (err) {
          log.error(mktScrubText("gateway server error: " + ((err && err.code) || err.message || err)));
        });
      }
      var onErr = function (err) {
        listenState = "idle";
        reject(err);
      };
      server.once("error", onErr);
      server.listen(endpoint, function () {
        server.removeListener("error", onErr);
        listenState = "listening";
        closing = false;
        resolve();
      });
    });
  }

  function destroyAll() {
    var list = Array.from(sockets);
    for (var i = 0; i < list.length; i++) {
      try { list[i].destroy(); } catch (e) { /* 已关 */ }
    }
  }

  // 关停序（§6.4）：停 accept → 等在途应答 ≤grace → 其余 destroy → server.close。
  // 结算条件 = server 句柄已关 且 连接集合已排空（detachConn 里会计数并触发复查），
  // 保证 close() 结算时在途调用已被 abort、'close' 处理已跑完，不留半结算状态。
  function startClose(grace) {
    if (closing && closeWaiter) return closeWaiter.promise;
    closing = true;
    var st = { done: false, serverClosed: false, graceTimer: null };
    var promise = new Promise(function (resolve) {
      st.resolve = resolve;
    });
    closeWaiter = { promise: promise };
    var trySettle = function () {
      if (st.done || !st.serverClosed || sockets.size > 0) return;
      st.done = true;
      if (st.graceTimer) { clearTimeout(st.graceTimer); st.graceTimer = null; }
      closeWaiter = null;
      listenState = "closed";
      st.resolve();
    };
    closeWaiter.trySettle = trySettle;
    if (!server || listenState !== "listening") {
      st.serverClosed = true;
      destroyAll();
      trySettle();
      return promise;
    }
    st.graceTimer = setTimeout(function () { destroyAll(); }, Math.max(0, grace));
    if (typeof st.graceTimer.unref === "function") st.graceTimer.unref();
    try {
      server.close(function () {
        st.serverClosed = true;
        trySettle();
      });
    } catch (e) {
      st.serverClosed = true;
      destroyAll();
      trySettle();
    }
    return promise;
  }

  function close(opts) {
    var grace = opts && Number.isFinite(opts.drainMs) ? Math.max(0, Math.floor(opts.drainMs)) : MKT_GW_CLOSE_GRACE_MS;
    return startClose(grace);
  }

  // 被取代时的退场（架构分册 §5.4）：不调用 server.close()——libuv 会按绑定时的路径名 unlink，删掉继任者
  // 绑在同一路径的 socket。只停止接受连接、拆掉全部连接、unref；监听句柄随进程退出回收（每个网关实例
  // 最多遗留一个）。没在监听的网关照常走关停序。
  function abandon() {
    if (!server || listenState !== "listening") return startClose(0);
    abandoned = true;
    listenState = "abandoned";
    destroyAll();
    try { server.removeAllListeners("connection"); } catch (e) { /* 尽力 */ }
    try { if (typeof server.unref === "function") server.unref(); } catch (e2) { /* 尽力 */ }
    return Promise.resolve();
  }

  function statsSnapshot() {
    var out = {};
    var keys = Object.keys(stats);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = stats[keys[i]];
    out.connections = sockets.size;
    out.listening = listenState === "listening";
    out.abandoned = abandoned;
    return out;
  }

  return {
    listen: listen,
    close: close,
    abandon: abandon,
    stats: statsSnapshot,
    get endpoint() { return endpoint; },
    get listening() { return listenState === "listening"; },
  };
}
// ===== gateway/20-client.cjs · 一次性网关客户端 =====
// 依据：总纲 §4.2（一次性请求：连接 → 握手 → 请求 → 应答 → 关闭）、§4.1b（connectGateway 签名）、
// 架构分册 §5.7（peer 在途请求得 ECONNRESET → 按 no_owner 处理）。
// 失败映射（任务冻结）：no_owner（连接被拒 / 端点不存在 / 提前关闭）、unauthorized、bad_version、
// busy、stale_generation、timeout。服务级错误（result.error）不抛，随应答对象返回给调用方解释。

function connectGateway(endpoint, opts) {
  var net = require("node:net");
  var endpointStr = String(endpoint || "");
  var auth = typeof opts.auth === "string" ? opts.auth : opts.auth && opts.auth.token;
  var role = "peer"; // V4.0（NO_MCP）：网关只有 peer 一个角色；传入的其它角色名一律按 peer
  var instanceId = String((opts && opts.instanceId) || "mkt-gw-client");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 10000;

  var socket = null;
  var closed = false; // 终态：出错或已 close()
  var used = false; // 一次性：首个 request 结算后即关闭
  var helloResult = null;
  var helloPromise = null;
  var deadlineTimer = null;
  var startedAt = Date.now();
  var buf = Buffer.alloc(0);
  var phase = "connecting"; // connecting | handshake | request | done
  var pendingRequest = null;
  var reqCounter = 0;

  function gwFail(code, message) {
    return mktGwProtocolError(code, message || code);
  }

  function clearDeadline() {
    if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
  }

  function armDeadline() {
    clearDeadline();
    var remain = timeoutMs - (Date.now() - startedAt);
    if (remain <= 0) remain = 1;
    deadlineTimer = setTimeout(function () {
      deadlineTimer = null;
      terminate(gwFail("timeout", "gateway deadline exceeded"));
    }, remain);
    if (typeof deadlineTimer.unref === "function") deadlineTimer.unref();
  }

  function terminate(err) {
    if (closed) return;
    closed = true;
    phase = "done";
    clearDeadline();
    if (socket) {
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      try { socket.destroy(); } catch (e) { /* 已关 */ }
      socket = null;
    }
    if (pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      p.reject(err);
    }
    if (pendingHelloReject && !helloResult) {
      var hr = pendingHelloReject;
      pendingHelloReject = null;
      hr(err);
    }
  }

  function mapConnectError(err) {
    // macOS 实测：残留 socket → ECONNREFUSED；普通文件/目录 → ENOTSOCK；不存在 → ENOENT。
    // 这些都是「明确的网关不可达」→ no_owner；ECONNRESET/EPIPE（owner 中途死亡）同族（§5.7）。
    var code = err && err.code;
    return gwFail("no_owner", "gateway endpoint unavailable (" + String(code || "unknown") + ")");
  }

  function parseServerLine(lineStr, kind) {
    var obj;
    try { obj = JSON.parse(lineStr); } catch (e) { return { __bad: true }; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { __bad: true };
    return obj;
  }

  function onData(chunk) {
    if (closed || phase === "done") return;
    buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
    var idx = buf.indexOf(0x0a);
    if (idx === -1) {
      var limit = phase === "handshake" || phase === "connecting" ? MKT_GW_HANDSHAKE_MAX_BYTES : MKT_GW_RESPONSE_MAX_BYTES;
      if (buf.length > limit) terminate(gwFail("no_owner", "gateway sent an oversized frame"));
      return;
    }
    var line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    var text;
    try { text = mktGwDecodeUtf8(line); } catch (e) { return terminate(gwFail("no_owner", "gateway sent a non-utf8 frame")); }
    var msg = parseServerLine(text);
    if (msg.__bad) return terminate(gwFail("no_owner", "gateway sent a malformed frame"));
    if (phase === "handshake") {
      if (msg.ok === true && typeof msg.generation === "number") {
        helloResult = { ok: true, generation: msg.generation, instanceId: typeof msg.instanceId === "string" ? msg.instanceId : "" };
        phase = "request";
        if (pendingHelloResolve) {
          var r = pendingHelloResolve;
          pendingHelloResolve = null;
          r(helloResult);
        }
        return;
      }
      var hsErr = typeof msg.error === "string" && (msg.error === "unauthorized" || msg.error === "bad_version" || msg.error === "busy") ? msg.error : "no_owner";
      return terminate(gwFail(hsErr, "gateway handshake rejected: " + String(msg.error || "unknown")));
    }
    if (phase === "request" && pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      phase = "done";
      if (msg.error && msg.error.code === "stale_generation") {
        var se = gwFail("stale_generation", "owner generation changed");
        p.reject(se);
      } else {
        p.resolve({ id: msg.id, generation: msg.generation, result: mktGwHasOwn(msg, "result") ? msg.result : undefined, error: mktGwHasOwn(msg, "error") ? msg.error : null });
      }
      close();
      return;
    }
    // 未预期的行：忽略（一次性协议不应出现）
  }

  var pendingHelloResolve = null;
  var pendingHelloReject = null;

  function hello() {
    if (helloResult) return Promise.resolve(helloResult);
    if (helloPromise) return helloPromise;
    helloPromise = new Promise(function (resolve, reject) {
      if (typeof auth !== "string" || auth.length === 0) return reject(gwFail("unauthorized", "no auth material"));
      var s;
      try { s = net.connect(endpointStr); } catch (e) { return reject(mapConnectError(e)); }
      socket = s;
      phase = "handshake";
      armDeadline();
      s.on("error", function (err) {
        if (helloResult) return;
        reject(mapConnectError(err));
        terminate(mapConnectError(err));
      });
      s.on("connect", function () {
        try {
          s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: auth, role: role, instanceId: instanceId }));
        } catch (e) {
          reject(mapConnectError(e));
          terminate(mapConnectError(e));
        }
      });
      s.on("data", onData);
      s.on("close", function () {
        if (!helloResult && !closed) {
          var err = gwFail("no_owner", "gateway closed before handshake reply");
          reject(err);
          terminate(err);
        }
      });
      pendingHelloResolve = resolve;
      pendingHelloReject = reject;
    });
    helloPromise.then(function () {}, function () {});
    return helloPromise;
  }

  function request(req) {
    if (used) return Promise.reject(gwFail("cancelled", "one-shot client already used"));
    used = true;
    return hello().then(function (hs) {
      return new Promise(function (resolve, reject) {
        if (closed || !socket) return reject(gwFail("no_owner", "connection closed"));
        var action = req && req.action === "health" ? "health" : "query";
        var line = {
          id: req && typeof req.id === "string" && req.id.length <= 128 ? req.id : "r" + ++reqCounter,
          generation: typeof req.generation === "number" ? req.generation : hs.generation,
          action: action,
        };
        if (action === "query") line.query = req && req.query;
        if (req && Number.isFinite(req.leaseMs)) line.leaseMs = req.leaseMs;
        pendingRequest = { resolve: resolve, reject: reject };
        armDeadline();
        try { socket.write(mktGwEncodeLine(line)); } catch (e) {
          pendingRequest = null;
          reject(mapConnectError(e));
          close();
        }
      });
    });
  }

  function close() {
    if (closed) return;
    if (pendingRequest) {
      var p = pendingRequest;
      pendingRequest = null;
      phase = "done";
      p.reject(gwFail("cancelled", "client closed before reply"));
    }
    terminate(gwFail("cancelled", "client closed"));
  }

  return {
    hello: hello,
    request: request,
    close: close,
    get closed() { return closed; },
  };
}
// ===== lifecycle/00-owner.cjs · owner 选举、描述符与认证材料 =====
// 依据：架构分册 specs/market-architecture.md §5（选举算法、§5.2.5 stale 清理六步、§5.3 前置条件、§5.4 自证与失去、
// §5.8 Windows 本阶段不启用引擎——本片的选举、自证与退场全部以「端点是一个 socket 文件」为前提，只在 POSIX 上运行）。
// 总纲 §5.3「禁止删除仍存活 owner 的 socket」。
// macOS 实测（2026-12-04，Node 26 / darwin 27）：connect 到普通文件/目录 → ENOTSOCK；
// 不存在路径 → ENOENT；SIGKILL 残留 socket → ECONNREFUSED（且干净 close 会自动摘文件）。
// 因此 POSIX 的「明确的无监听」判定码 = ECONNREFUSED | ENOENT | ENOTSOCK（ENOTSOCK 是规格
// 之外补充的，普通文件永远不会是监听者；已列入最终回复待主 Agent 确认）。

var mktFs = require("node:fs");
var mktPath = require("node:path");
var mktCrypto = require("node:crypto");

var MKT_DIR_MODE = 0o700;
var MKT_FILE_MODE = 0o600;
var MKT_OWNER_DESCRIPTOR = "owner.json";
var MKT_GENERATION_FLOOR = "generation-floor.json";   // 代际地板（S8 第二轮）：描述符链断时同目录代际仍只升不降
var MKT_AUTH_FILE = "auth";
var MKT_ENDPOINT_FILE = "gw.sock";
var MKT_ENDPOINT_SHORT_FILE = "m.s"; // §3.8 超长回退：端点仍在本目录，文件名省 4 字节
var MKT_SHORT_DIR_PREFIX = "zm-"; // §3.8 短目录回退：<回退根>/zm-<uid>-<sha256(dataPath)[0:12]>/（见 mktResolveMarketDir）
var MKT_STALE_MARKER_PREFIX = ".stale.";
var MKT_PLACEHOLDER_MARK = "retire"; // 监听退场占位目录里的标记文件（内容是本进程 pid）
var MKT_ELECTION_ROUNDS = 4;
var MKT_ELECTION_BACKOFF_MS = [250, 500, 1000];
var MKT_PROBE_DEFAULT_TIMEOUT_MS = 1500;

function mktIsWindows() {
  return process.platform === "win32";
}

// 「明确的无监听」判定（§5.2.3/§5.2.5 第 2 步）
var MKT_CLEAR_NO_LISTENER_CODES = { ECONNREFUSED: 1, ENOENT: 1, ENOTSOCK: 1 };

function mktIsClearNoListenerCode(code) {
  return mktIsOwn(MKT_CLEAR_NO_LISTENER_CODES, String(code));
}

function mktMarketDirOf(dataPath) {
  return mktPath.join(String(dataPath || ""), "market");
}

// POSIX socket 路径按字节计（UTF-8，不含结尾 NUL）的上限：macOS 取 103、Linux sun_path 108 取 107——保守值，
// 带 NUL 结尾、任何本机工具都连得上（macOS 上 Node 可到 104，那是靠不结尾的写法）。市场 MCP 已删除，这个上限
// 不再是为它保留的，只是没有放宽的理由；网关 bind/connect 同走此限。
function mktSocketPathMaxBytes() {
  return process.platform === "darwin" ? 103 : 107;
}

// 单个目录里的端点路径判定（架构分册 §3.8）。POSIX = <dir>/gw.sock，放不下改 <dir>/m.s，仍放不下则 fits:false。
// 用哪个目录由 mktResolveMarketDir 决定（数据目录放不下时回退短目录）；两边都放不下才是 endpoint-too-long。
// → { fits:true, endpoint } | { fits:false, endpoint:"" }
function mktEndpointForDir(dir) {
  var full = mktPath.join(dir, MKT_ENDPOINT_FILE);
  if (Buffer.byteLength(full) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: full };
  var short = mktPath.join(dir, MKT_ENDPOINT_SHORT_FILE);
  if (Buffer.byteLength(short) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: short };
  return { fits: false, endpoint: "" };
}

// ---- 目录可信校验（工作包 ENGINE 分册：POSIX 短 socket 放在当前用户 0700 私有目录，验证 owner、mode、symlink）----
// auth 与 owner.json 都写在这个目录里，所以整条路径都要可信：从根逐级看到目录本身，每一级必须是目录、属主是 root 或本人、
// 不被 group/other 改写——唯一例外是 root 所有＋sticky 的公共目录（/tmp、/var/folders 这一类，谁都不能换别人的条目）。
// 祖先里的符号链接只认 root / 本人的，链接目标再过一遍；目录本身必须是真目录（lstat 不跟随：链接能把 socket 目录指到别处）。
// 当前进程的 uid；没有 getuid 的平台为 null（那里的引擎不启动；判空 = 不看属主，只看权限位）
function mktSelfUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

// 单级祖先目录的可信判定。statLike = lstat/stat 结果（不含「是不是符号链接」，那一步调用方先看）。
// → null 可信 | "not_a_directory" | "owner"（属主既不是 root 也不是本人）| "writable"（group/other 可写，且不是 root＋sticky）
function mktDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  if (uid != null && statLike.uid !== 0 && statLike.uid !== uid) return "owner";
  if (((statLike.mode & 0o022) !== 0) && !(statLike.uid === 0 && (statLike.mode & 0o1000) !== 0)) return "writable";
  return null;
}

// 末级目录（放 auth 的那一级）的判定：必须是真目录（lstat 结果——符号链接落 not_a_directory），且是本人所有。
// → null 可信 | "not_a_directory" | "dir_owner"
function mktFinalDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  if (uid != null && statLike.uid !== uid) return "dir_owner";
  return null;
}

// 整条路径的逐级校验。stopAtMissing = true 时走到第一个不存在的分量就停（建目录之前先查：来路不明的目录下面连目录都不建）。
// → { ok:true } | { ok:false, reason }；reason 取 not_a_directory | dir_ancestor（某级祖先不可信）| dir_owner（目录本身不是本人的）
function mktDirTrust(dir, uid, stopAtMissing) {
  var parts = mktPath.resolve(String(dir)).split("/");
  var last = -1;
  for (var i = 0; i < parts.length; i++) if (parts[i]) last = i;
  var cur = "";
  for (var j = 0; j <= last; j++) {
    if (!parts[j]) continue;
    cur += "/" + parts[j];
    var st;
    try {
      st = mktFs.lstatSync(cur);
    } catch (e) {
      if (stopAtMissing && e && e.code === "ENOENT") return { ok: true };
      return { ok: false, reason: "not_a_directory" };
    }
    if (j === last) {
      var own = mktFinalDirTrustOf(st, uid);
      return own ? { ok: false, reason: own } : { ok: true };
    }
    if (st.isSymbolicLink()) {
      if (uid != null && st.uid !== 0 && st.uid !== uid) return { ok: false, reason: "dir_ancestor" };
      var target = null;
      try { target = mktFs.statSync(cur); } catch (e2) { /* 断链：下面按不是目录处理 */ }
      var linkBad = target ? mktDirTrustOf(target, uid) : "not_a_directory";
      if (linkBad) return { ok: false, reason: linkBad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
      continue;
    }
    var bad = mktDirTrustOf(st, uid);
    if (bad) return { ok: false, reason: bad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
  }
  return { ok: true };
}

// 目录就绪 = 建出来（递归、0700）＋整条路径可信＋权限位恰好 0700（不符 chmod 一次，失败即禁用）。
// 任何一步不满足都不启用网关（fail-closed）：不改别人的目录、不在来路不明的目录里写 auth / owner.json。
// opts.uid 仅供用例注入（验证「目录属主不是本人」的分支——测试进程没法 chown）；生产不传，取当前进程的 uid。
// → { ok:true } | { ok:false, reason }；reason 另有 mkdir/chmod 的 errno（EACCES 等）或 dir_mode
function mktPrepareMarketDir(dir, opts) {
  var uid = opts && opts.uid != null ? opts.uid : mktSelfUid();
  try {
    var pre = mktDirTrust(dir, uid, true);
    if (!pre.ok) return pre;
    mktFs.mkdirSync(dir, { recursive: true, mode: MKT_DIR_MODE });
    var trust = mktDirTrust(dir, uid, false);
    if (!trust.ok) return trust;
    var st = mktFs.lstatSync(dir);
    if ((st.mode & 0o777) !== MKT_DIR_MODE) {
      try { mktFs.chmodSync(dir, MKT_DIR_MODE); } catch (e) { return { ok: false, reason: "dir_mode" }; }
    }
    return { ok: true };
  } catch (e2) {
    return { ok: false, reason: (e2 && e2.code) || "mkdir_failed" };
  }
}

// ---- 端点目录判定（架构分册 §3.8；V4 增补短目录回退，工作包 R13「长路径阻塞 → 短路径候选」）----
//   1. <dataPath>/market 放得下（gw.sock，其次 m.s）→ 用它：与旧版同一目录，混跑的旧实例找得到同一份描述符；
//   2. 放不下 → 回退到 <回退根>/zm-<uid>-<sha256(dataPath)[0:12]>/：同一 dataPath 的各实例算出同一路径（靠它找到同一份
//      描述符），不同用户、不同 dataPath 互不相干。回退根缺省是系统临时目录（macOS 上是本人专用的 0700 目录；Linux 上
//      通常是个公共目录，回退目录自身 0700、名字带 uid）。此前走到这里直接不启用——主目录稍长的用户整个行情模块不可用；
//   3. 仍放不下 → fits:false：调用方不启用网关、不建目录、不写文件（endpoint-too-long），不回退 loopback、不写半截路径。
// 纯路径计算，不落盘（建目录与可信校验在 mktPrepareMarketDir）。shortRoot 缺省 = 系统临时目录；测试可注入，传 null 关闭回退。
// → { fits:true, dir, endpoint, kind } | { fits:false, dir:"", endpoint:"", kind:"" }
//   kind：data（<dataPath>/market/gw.sock）| data-short-name（<dataPath>/market/m.s）| short-dir（短目录回退）
function mktShortRootDefault() {
  return mktPath.resolve(require("node:os").tmpdir());
}

function mktShortDirName(dataPath) {
  var uid = mktSelfUid();
  var h = mktCrypto.createHash("sha256").update(mktPath.resolve(String(dataPath)), "utf8").digest("hex").slice(0, 12);
  return MKT_SHORT_DIR_PREFIX + (uid == null ? "" : String(uid) + "-") + h;
}

function mktResolveMarketDir(dataPath, shortRoot) {
  var primary = mktMarketDirOf(dataPath);
  var p = mktEndpointForDir(primary);
  if (p.fits) return { fits: true, dir: primary, endpoint: p.endpoint, kind: mktPath.basename(p.endpoint) === MKT_ENDPOINT_FILE ? "data" : "data-short-name" };
  var root = shortRoot === undefined ? mktShortRootDefault() : shortRoot;
  if (root == null || root === "") return { fits: false, dir: "", endpoint: "", kind: "" };
  var alt = mktPath.join(mktPath.resolve(String(root)), mktShortDirName(dataPath));
  var a = mktEndpointForDir(alt);
  if (!a.fits) return { fits: false, dir: "", endpoint: "", kind: "" };
  return { fits: true, dir: alt, endpoint: a.endpoint, kind: "short-dir" };
}

// 原子写（tmp + rename；Windows 上 rename 目标存在会失败，按 extension-main.cjs 先例重试）
function mktAtomicWriteFileSync(filePath, text, mode) {
  var tmp = filePath + ".tmp-" + mktCrypto.randomBytes(6).toString("hex");
  mktFs.writeFileSync(tmp, text, { mode: mode });
  for (var i = 0; i < 3; i++) {
    try {
      mktFs.renameSync(tmp, filePath);
      try { mktFs.chmodSync(filePath, mode); } catch (e2) { /* umask 已保证 */ }
      return;
    } catch (e) {
      if (!mktIsWindows()) {
        try { mktFs.unlinkSync(tmp); } catch (e3) { /* 尽力 */ }
        throw e;
      }
      try { mktFs.unlinkSync(filePath); } catch (e4) { /* 尽力 */ }
    }
  }
  try { mktFs.unlinkSync(tmp); } catch (e5) { /* 尽力 */ }
  throw mktErr("unavailable", "atomic write failed: " + mktPath.basename(filePath));
}

function mktWriteDescriptorSync(dir, desc) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), JSON.stringify(desc) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 描述符损坏 / 无法解析 → 视同不存在（§5.7）
function mktReadDescriptor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

// 代际地板：确认 ownership 成功后写、confirm 时读。损坏 / 缺失按 0（与描述符缺失同口径）；写失败尽力而为——
// 地板丢了最多退回「描述符链」口径，不阻塞确认（S8 第二轮：视图水位线锁死的引擎根因）
function mktReadGenerationFloor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_GENERATION_FLOOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.v !== 1) return 0;
    return typeof parsed.floor === "number" && parsed.floor >= 0 ? Math.floor(parsed.floor) : 0;
  } catch (e) {
    return 0;
  }
}

function mktWriteGenerationFloor(dir, floor) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_GENERATION_FLOOR), JSON.stringify({ v: 1, floor: floor }) + "\n", MKT_FILE_MODE);
  } catch (e) { /* 尽力 */ }
}

function mktWriteAuthFileSync(dir, token) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_AUTH_FILE), String(token) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}

// 认证材料：randomBytes(32) 十六进制（§5.1）；peer 同读此文件（§7.2；MCP 服务已移除）
function mktReadAuthFile(dir) {
  try {
    var t = String(mktFs.readFileSync(mktPath.join(dir, MKT_AUTH_FILE), "utf8")).trim();
    return /^[0-9a-f]{32,256}$/.test(t) ? t : null;
  } catch (e) {
    return null;
  }
}

function mktGenToken() {
  return mktCrypto.randomBytes(32).toString("hex");
}

// inode 自守 / 自证（§5.3.3、§5.4）；ENOENT → null
function mktEndpointIno(endpoint) {
  try {
    return mktFs.statSync(endpoint).ino;
  } catch (e) {
    return null;
  }
}

// ---- 监听退场（§5.4 保证链）----
// Node 的 server.close() 会让 libuv 按「绑定时的路径名」unlink 文件且不看 inode（2026-12-04 实测：继任者绑在
// 同一路径后，旧 owner 一 close 就把继任者的 socket 删了）。所以 close 之前先按 inode 判定端点归属：自己的名字
// 改名挪走再删，并用一个非空目录占住路径（bind → EADDRINUSE；候选者的自愈只认空目录或已死进程留下的占位，
// 动不了活的）。本进程 pid 写在占位目录的标记文件里，供后来的选举判断占位是不是死进程留下的。
function mktPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

// 占位目录残留自愈（选举前调用）。→ "none"（路径上没有目录）| "healed"（已清掉）| "blocked"（活着的退场序列
// 或别的东西：不动）。只可能是上次进程在「建占位 → close → 删占位」之间退出才会留下：空目录直接删；只剩标记
// 文件且标记里的进程已不在 → 删；其它一律不动。
function mktPlaceholderHeal(endpoint) {
  var st;
  try {
    st = mktFs.lstatSync(endpoint);
  } catch (e) {
    return "none";
  }
  if (!st.isDirectory()) return "none";
  var marker = mktPath.join(endpoint, MKT_PLACEHOLDER_MARK);
  try {
    var names = mktFs.readdirSync(endpoint);
    if (names.length === 0) {
      mktFs.rmdirSync(endpoint);
      return "healed";
    }
    if (names.length === 1 && names[0] === MKT_PLACEHOLDER_MARK) {
      var pid = parseInt(String(mktFs.readFileSync(marker, "utf8")).trim(), 10);
      if (Number.isFinite(pid) && pid > 0 && !mktPidAlive(pid)) {
        mktFs.unlinkSync(marker);
        mktFs.rmdirSync(endpoint);
        return "healed";
      }
    }
  } catch (e2) { /* 读不了 / 删不掉：按 blocked 处理 */ }
  return "blocked";
}

function mktPlaceholderRemove(endpoint) {
  try { mktFs.unlinkSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK)); } catch (e) { /* 尽力 */ }
  try { mktFs.rmdirSync(endpoint); } catch (e2) { /* 尽力；留给 mktPlaceholderHeal */ }
}

// 监听退场的唯一执行点。ino = listen 成功后记下的 inode。→
//   "deposed" — 路径已是别人的：调用方绝不 close（只拆连接、unref，句柄随进程退出回收）
//   "skipped"  — 无法安全退场（改名 / 建占位失败）：按 deposed 处理
//   "retired"  — 自己的名字已挪走并删除、占位目录已就位：调用方 close 后立即 mktPlaceholderRemove
function mktRetireEndpoint(endpoint, ino) {
  if (ino == null) return "skipped";
  var inoNow = mktEndpointIno(endpoint);
  if (inoNow != null && inoNow !== ino) return "deposed";
  if (inoNow != null) {
    var retire = endpoint + MKT_STALE_MARKER_PREFIX + "retire-" + mktCrypto.randomBytes(6).toString("hex");
    try {
      mktFs.renameSync(endpoint, retire);
    } catch (e) {
      return "skipped";
    }
    var moved = mktEndpointIno(retire);
    if (moved != null && moved !== ino) {
      // stat 与 rename 之间被别人换了文件：把它的名字还回去，自己按被取代处理
      try { mktFs.renameSync(retire, endpoint); } catch (e2) { /* 尽力还原 */ }
      return "deposed";
    }
    try { mktFs.unlinkSync(retire); } catch (e3) { /* 已被并发的 .stale.* 清理删掉 */ }
  }
  try {
    mktFs.mkdirSync(endpoint, { mode: MKT_DIR_MODE });
    mktFs.writeFileSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK), String(process.pid) + "\n", { mode: MKT_FILE_MODE });
  } catch (e4) {
    mktPlaceholderRemove(endpoint);
    return "skipped";
  }
  return "retired";
}

// 探测一个端点上是否有存活 owner（connect + 完整握手）。结果：
//   { alive:true, reply } | { alive:false, code }（code 是 errno 或 TIMEOUT / BAD_REPLY / unauthorized 等）
function mktProbeOwner(endpoint, opts) {
  var net = require("node:net");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  return new Promise(function (resolve) {
    var s;
    try {
      s = net.connect(String(endpoint));
    } catch (e) {
      return resolve({ alive: false, code: (e && e.code) || "ERROR" });
    }
    var settled = false;
    var timer = setTimeout(function () {
      done({ alive: false, code: "TIMEOUT" });
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    var buf = Buffer.alloc(0);
    function done(r) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.removeAllListeners("data");
      s.removeAllListeners("error");
      s.removeAllListeners("close");
      try { s.destroy(); } catch (e) { /* 已关 */ }
      resolve(r);
    }
    s.on("error", function (e) {
      done({ alive: false, code: (e && e.code) || "ERROR" });
    });
    s.on("connect", function () {
      try {
        s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: (opts && opts.token) || "", role: "peer", instanceId: (opts && opts.instanceId) || "probe" }));
      } catch (e2) {
        done({ alive: false, code: "EPIPE" });
      }
    });
    s.on("data", function (chunk) {
      if (settled) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      var idx = buf.indexOf(0x0a);
      if (idx === -1) {
        if (buf.length > MKT_GW_HANDSHAKE_MAX_BYTES) done({ alive: false, code: "BAD_REPLY" });
        return;
      }
      var reply;
      try {
        reply = JSON.parse(mktGwDecodeUtf8(buf.slice(0, idx)));
      } catch (e3) {
        return done({ alive: false, code: "BAD_REPLY" });
      }
      if (reply && reply.ok === true) done({ alive: true, reply: reply });
      else done({ alive: false, code: (reply && reply.error) || "BAD_REPLY" });
    });
  });
}

// §5.2.5 stale 清理六步（POSIX 唯一允许改动端点文件的路径）。返回：
//   { outcome:"cleaned", marker } — 可以立即重试 listen；marker 是本次改名文件（确认 owner 后删除；
//     ino 不一致时 marker 为 null —— 移走的可能是活监听者的文件，绝不能删，§5.2.5 第 4 步）
//   { outcome:"skip" } — 本轮放弃，回到探测循环
//   { outcome:"blocked", marker:null } — 路径上不是 socket：不动它，本次选举以 endpoint_blocked 结束
async function mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs) {
  // 0) 占位目录残留（§5.4 监听退场在删占位前退出）：空目录或标记进程已不在 → 清掉；活着的退场序列 → 不动
  if (mktPlaceholderHeal(endpoint) === "healed") return { outcome: "cleaned", marker: null };
  // 1) lstat 记 inode（不跟随符号链接）；文件已不存在 → 直接去 listen；不是 socket（含活着的占位目录、
  //    普通文件、非空目录）→ 不归我们动：blocked
  var inoX = null;
  var st1;
  try {
    st1 = mktFs.lstatSync(endpoint);
  } catch (e) {
    if (e && e.code === "ENOENT") return { outcome: "cleaned", marker: null };
    return { outcome: "skip", marker: null };
  }
  if (!st1.isSocket()) return { outcome: "blocked", marker: null };
  inoX = st1.ino;
  // 2) connect 探测，必须是明确的无监听；其它错误码一律按「未知」处理，不动文件
  var probe = await mktProbeOwner(endpoint, { timeoutMs: probeTimeoutMs });
  if (probe.alive || !mktIsClearNoListenerCode(probe.code)) return { outcome: "skip", marker: null };
  // 3) rename 改名（原子）
  var marker = endpoint + MKT_STALE_MARKER_PREFIX + instanceId;
  try {
    mktFs.renameSync(endpoint, marker);
  } catch (e2) {
    return { outcome: "skip", marker: null };
  }
  // 4) stat 改名后的文件核对 inode；三种情况都继续（§5.2.5 第 4 步）
  try {
    var st2 = mktFs.statSync(marker);
    if (st2.ino !== inoX) return { outcome: "cleaned", marker: null, note: "moved_a_live_listeners_file" };
  } catch (e3) {
    // ENOENT → 已被别的参选者处理
  }
  return { outcome: "cleaned", marker: marker };
}

// 确认成为 owner 后清理 .stale.* 残留（§5.2.5 第 6 步：它们永远不会是存活 owner 的端点）
function mktCleanupStaleMarkers(dir, ownMarker) {
  try {
    if (ownMarker) {
      try { mktFs.unlinkSync(ownMarker); } catch (e) { /* 尽力 */ }
    }
    var names = mktFs.readdirSync(dir);
    for (var i = 0; i < names.length; i++) {
      if (names[i].indexOf(MKT_STALE_MARKER_PREFIX) !== 0) continue;
      var full = mktPath.join(dir, names[i]);
      if (full === ownMarker) continue;
      try { mktFs.unlinkSync(full); } catch (e2) { /* 尽力 */ }
    }
  } catch (e3) { /* 尽力 */ }
}

// §5.3 成为 owner 的前置条件。ctx = { dir, endpoint, instanceId, token, generationBase, now }
async function mktConfirmOwnership(ctx) {
  var ino = mktEndpointIno(ctx.endpoint); // listen 后立即记录（前置条件 3 的基准）
  if (ino == null) return { ok: false, reason: "endpoint_vanished" };
  var prev = ctx.generationBase;
  var floor = mktReadGenerationFloor(ctx.dir);
  var generation = Math.max(prev && typeof prev.generation === "number" && prev.generation >= 0 ? Math.floor(prev.generation) : 0, floor) + 1;
  var written = mktWriteDescriptorSync(
    ctx.dir,
    { v: 1, protocolVersion: MKT_PROTOCOL_VERSION, instanceId: ctx.instanceId, generation: generation, endpoint: ctx.endpoint, startedAt: Math.floor(ctx.now() / 1000), state: "owner" }
  );
  if (!written) return { ok: false, reason: "descriptor_write_failed" };
  var back = mktReadDescriptor(ctx.dir); // 前置条件 2：回读 instanceId === 自己
  if (!back || back.instanceId !== ctx.instanceId) return { ok: false, reason: "descriptor_readback_failed" };
  if (mktEndpointIno(ctx.endpoint) !== ino) return { ok: false, reason: "endpoint_replaced" }; // 前置条件 3：inode 自守
  if (!mktWriteAuthFileSync(ctx.dir, ctx.token)) return { ok: false, reason: "auth_write_failed" }; // 前置条件 5
  mktWriteGenerationFloor(ctx.dir, generation);   // 全部前置条件过了才落地板：失败的确认不抬
  return { ok: true, generation: generation, ino: ino };
}

// ---- 选举主流程（§5.2）。opts = { dir, endpoint, instanceId, token, bind, release, log, now, probeTimeoutMs, cancelled }
// cancelled(): 调用方的作废谓词——真则尽快以 ELECTION_CANCELLED 收尾：不再探测、不再参选、不再发起端点清理
//   （清理六步内部不再插入检查：第 4 步的 inode 核对保证移走活监听者的文件时不会删它，见 §5.2.5）
// bind(): () => Promise<{ ok:true } | { ok:false, code }> —— 由引擎提供（装配网关并 listen）
// release(): () => void —— bind 成功后确认失败时的回滚（引擎关网关）
// → { role:"owner", endpoint, generation, ino, token } | { role:"peer", endpoint, generation, instanceId }
//   | { role:"none", reason }
async function mktElectOwner(opts) {
  var dir = opts.dir;
  var endpoint = opts.endpoint;
  var instanceId = opts.instanceId;
  var token = opts.token;
  var bind = opts.bind;
  var release = opts.release || function () {};
  var now = typeof opts.now === "function" ? opts.now : Date.now;
  var probeTimeoutMs = Number.isFinite(opts.probeTimeoutMs) && opts.probeTimeoutMs > 0 ? opts.probeTimeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  var cancelled = typeof opts.cancelled === "function" ? opts.cancelled : null;

  async function tryConfirm(generationBase) {
    var confirmed = await mktConfirmOwnership({ dir: dir, endpoint: endpoint, instanceId: instanceId, token: token, generationBase: generationBase, now: now });
    if (confirmed.ok) return { role: "owner", endpoint: endpoint, generation: confirmed.generation, ino: confirmed.ino, token: token };
    release(); // 确认失败必须释放已占住的监听（描述符指向的不是我们时绝不能留下假 owner）
    if (confirmed.reason === "endpoint_replaced" || confirmed.reason === "endpoint_vanished") return null; // 回到探测循环
    return { role: "none", reason: confirmed.reason };
  }

  for (var round = 0; round < MKT_ELECTION_ROUNDS; round++) {
    if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 每轮开头：在途期间被作废就不动文件、不参选
    if (round > 0) await mktDelay(MKT_ELECTION_BACKOFF_MS[Math.min(round - 1, MKT_ELECTION_BACKOFF_MS.length - 1)]);
    // 2. 读描述符并探测现存 owner
    var desc = mktReadDescriptor(dir);
    if (desc && desc.state === "owner" && typeof desc.endpoint === "string" && desc.endpoint) {
      var probe = await mktProbeOwner(desc.endpoint, { token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs });
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 探测返回后再核：作废后不去清理端点
      if (probe.alive) {
        if (probe.reply && probe.reply.instanceId === desc.instanceId) {
          return { role: "peer", endpoint: desc.endpoint, generation: Number(probe.reply.generation) || 0, instanceId: desc.instanceId };
        }
        continue; // 端点被未知身份占用：不动任何文件，退避重探
      }
      if (!mktIsClearNoListenerCode(probe.code)) continue; // 未知错误：不动文件
    }
    // 4. 参选
    var bindRes = await bind();
    if (bindRes.ok) {
      var owned = await tryConfirm(desc);
      if (owned) return owned;
      continue;
    }
    var code = bindRes.code;
    if (code === "ELECTION_CANCELLED") return { role: "none", reason: code }; // 调用方已作废本次选举：立即收尾，不再清理端点或重试
    if (code === "EADDRINUSE" || code === "EEXIST") {
      // macOS 实测：活 socket 路径通常报 EADDRINUSE，但三方并发参选的竞争窗口里也观察到 EEXIST；
      // 两者同义「路径被占」，是否 stale 交给六步里的 connect 探测判定（§5.2.4/§5.2.5）
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; // 作废后不发起端点清理
      // 5. stale 清理六步（唯一允许动端点文件的路径）
      var cleaned = await mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs);
      if (cleaned.outcome === "blocked") return { role: "none", reason: "endpoint_blocked" };
      if (cleaned.outcome !== "cleaned") continue; // 回到第 2 步
      var bindRes2 = await bind(); // 5.5 立即重试 listen
      if (bindRes2.ok) {
        var owned2 = await tryConfirm(desc);
        if (owned2 && owned2.role === "owner") {
          mktCleanupStaleMarkers(dir, cleaned.marker); // 5.6
          return owned2;
        }
        if (owned2 === null) continue;
        return owned2; // { role:"none", reason }
      }
      continue; // 竞争败者，回到第 2 步
    }
    return { role: "none", reason: code || "listen_failed" };
  }
  return { role: "none", reason: "election_exhausted" };
}

// 停用 / 失去所有权后的描述符收尾：state:"released"（§5.4、§7.3 第 5 步）
function mktReleaseDescriptorSync(dir, generation) {
  var prev = mktReadDescriptor(dir);
  mktWriteDescriptorSync(dir, {
    v: 1,
    protocolVersion: MKT_PROTOCOL_VERSION,
    instanceId: (prev && prev.instanceId) || "",
    generation: typeof generation === "number" ? generation : (prev && prev.generation) || 0,
    endpoint: (prev && prev.endpoint) || "",
    startedAt: (prev && prev.startedAt) || 0,
    state: "released",
  });
}

// 停用 / 失去所有权后的描述符收尾，只在描述符仍是自己的时候做（state 仍是 owner 且 instanceId 相符）：
// 被取代时它已经是继任者的描述符，覆盖成 released 会让后来者跳过探测、又因端点被占而选举耗尽（级联）。
function mktReleaseDescriptorIfOwn(dir, instanceId, generation) {
  var prev = mktReadDescriptor(dir);
  if (!prev || prev.state !== "owner" || prev.instanceId !== instanceId) return false;
  mktReleaseDescriptorSync(dir, generation);
  return true;
}

function mktDelay(ms) {
  return new Promise(function (resolve) {
    var t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}
// ===== lifecycle/10-engine.cjs · 引擎装配与生命周期（总纲 §4.1b） =====
// owner 时在内部按跨层符号表装配 transport/service 并挂网关（登记表归服务所有，引擎只交配置与准入表）；peer 时经 connectGateway
// 只读代理（query/health + 需求租约，无推送，架构分册 §7.5）；owner 自证（§5.4：30s 周期 +
// 每次发起新一批上游请求前 + 每次 accept 新连接批）；失去所有权后的同步停止序（§5.4）。
// 本片只引用跨层符号表名字与 00-owner 的内部符号；不读环境变量；日志一律经清洗。

function mktCreateLifecycle(deps) {
  var mktCrypto = require("node:crypto");
  var dataPath = String((deps && deps.dataPath) || "");
  var now = deps && typeof deps.now === "function" ? deps.now : Date.now;
  var log = deps && deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var budgetStore = deps && deps.budgetStore;
  // 测试可注入更短的探测/自证周期；生产用架构分册 §8.3 的冻结值
  var intervals = (deps && deps.intervals) || {};
  var peerProbeMs = Number.isFinite(intervals.peerProbeMs) && intervals.peerProbeMs > 0 ? intervals.peerProbeMs : 5000;
  var ownerVerifyMs = Number.isFinite(intervals.ownerVerifyMs) && intervals.ownerVerifyMs > 0 ? intervals.ownerVerifyMs : 30000;

  var disposed = false;
  // market_watchlist / market_chip_instrument：挂载层经 applyConfig 下发的自选与芯片配置；
  // 引擎在手动刷新转发时解析（D19），服务层不读配置文件
  /* V4（2026-12-09）：market_instruments_custom = 用户经在线检索添加的自定义资产（只含标识符与显示名，不含行情），
     逐条形态校验在 core/04；引擎只负责收数组并透传。v669/ADR D34：MCP 第二道门移除，mcpEnabled 不再存在。 */
  var cfg = { enabled: false, providers: {}, routes: {}, refreshBaseSeconds: 30, market_watchlist: { items: [] }, market_chip_instrument: null, market_instruments_custom: [] };
  var diag = { invalidConfigKeys: 0 };
  var instanceId = mktCrypto.randomUUID();
  var generation = 0;
  var state = { role: "none", enabled: false, generation: 0, status: "disabled", reason: "default_off" };
  var service = null;
  var gateway = null;
  var transport = null;
  var ownerInfo = null; // { endpoint, ino, token }
  var peerInfo = null; // { endpoint, generation, instanceId }
  var activating = null;
  var electionEpoch = 0; // 选举代次：停用 / 关总开关 / dispose 时 +1，让在途选举作废（不落「模块已关却还在当 owner」的僵尸）
  var wanted = false;    // 调用方当前是否仍要引擎运行（activate 置真、deactivate / 关总开关置假）：作废的在途选举收尾后据此决定是否重新参选
  var pendingToken = null;
  // 凭据备忘录：profileId → 最近一次 setCredential 的值。owner 未就位期间暂存，新 service 实例创建时逐档补投。
  // V4 起升格为 Map（原单槽）：需凭据的源已不止一个（tickflow / finnhub 各自一档），单槽下重建补投会丢非最后档。
  var credentialMemo = new Map();
  var peerMisses = 0;
  var eventSubs = new Set();
  var timers = new Map();
  // 端点目录回退用的根目录（00-owner mktResolveMarketDir 第 2 步）：缺省由 00-owner 取系统临时目录；测试可注入，传 null 关闭回退
  var shortRoot = deps && Object.prototype.hasOwnProperty.call(deps, "shortRoot") ? deps.shortRoot : undefined;
  // 本次运行实际使用的 market 目录（startEngine 每次重算；数据目录放不下时是短目录，00-owner mktResolveMarketDir）。
  // 解析成功之前 / 失败之后为 null：marketDir() 那时退回 <dataPath>/market，只读用途拿它没有副作用。
  // dirReason = 最近一次目录没准备好的原因码（not_a_directory / dir_ancestor / dir_owner / dir_mode / errno），仅诊断用。
  var dirResolved = null;
  var dirReason = "";

  function marketDir() {
    return dirResolved ? dirResolved.dir : mktMarketDirOf(dataPath);
  }
  function endpointPath() {
    return mktEndpointForDir(marketDir()).endpoint;
  }

  // ---- 定时器（全部 unref、按名登记，状态退出即清，架构分册 §8.3） ----
  function armTimer(name, ms, fn) {
    clearTimer(name);
    var t = setTimeout(function () {
      timers.delete(name);
      fn();
    }, ms);
    if (typeof t.unref === "function") t.unref();
    timers.set(name, t);
  }
  function clearTimer(name) {
    var t = timers.get(name);
    if (t) {
      clearTimeout(t);
      timers.delete(name);
    }
  }
  function clearAllTimers() {
    var list = Array.from(timers.values());
    for (var i = 0; i < list.length; i++) clearTimeout(list[i]);
    timers.clear();
  }

  function setState(role, status, reason) {
    state = { role: role, enabled: cfg.enabled, generation: generation, status: status, reason: reason || "" };
  }

  // 引擎结果里的错误必须落总纲 §7 的 16 码表；网关协议层错误映射为 unavailable 并以 detail 保留原码
  var MKT_PROTOCOL_ONLY_CODES = { unauthorized: 1, bad_version: 1, busy: 1, stale_generation: 1 };
  function resultFromError(err) {
    var src = err && typeof err === "object" ? err : mktErr("unavailable", String(err));
    if (src.code && mktIsOwn(MKT_PROTOCOL_ONLY_CODES, src.code)) {
      return {
        data: null,
        error: { code: "unavailable", message: mktScrubText(String(src.message || src.code)), detail: src.code },
        quality: { status: "unavailable", freshness: "unknown" },
      };
    }
    var e = mktScrubErr(src);
    return { data: null, error: { code: e.code, message: e.message }, quality: { status: "unavailable", freshness: "unknown" } };
  }

  // ---- 事件出口（总纲 §4.1 硬规则：旧代际丢弃；引擎分册 §2.9）----
  // 服务层有自己的代际计数（enable / applyConfig / 凭据档 fence 时自增），与选举代际不是同一个数：拿
  // evt.generation 和选举代际比较，会把真实服务的事件全部丢掉（真机实证）。是否「旧代」按发出事件的服务实例
  // 判定（fence / 失去所有权后 service 置空或换成新实例）；对外的 generation 一律改写为选举代际，
  // 与 state()、描述符、网关握手是同一个数。
  function deliverEvent(evt) {
    if (!evt || typeof evt !== "object") return;
    var out = Object.assign({}, evt, { generation: generation });
    var subs = Array.from(eventSubs);
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](out); } catch (e) { /* 订阅者异常不外溢 */ }
    }
  }

  function ensureServices() {
    if (service) return;
    transport = mktCreateTransport({});
    // 登记表由服务按当前配置与准入表自己装配、自己重建（MC-LC-29 / MC-SVC-46）：此前引擎先建登记表再注入，
    // 服务拿不到配置、不知道哪些源启用，候选链恒为空；运行期改路由或启用状态也到不了登记表
    var fresh = mktCreateService({ now: now, transport: transport, config: cfg, admission: MARKET_PROVIDER_ADMISSION, budgetStore: budgetStore, log: log,
      // 服务层排程 / 订阅路径发起每一笔上游请求前的自证（§5.4）：还没确认 owner 或已被取代 → 不放行（路由器按
      // cancelled 结算，不计预算与熔断）；已被取代就地排一次同步停止序
      upstreamAllowed: function () {
        if (state.role !== "owner" || !ownerInfo) return false;
        if (verifyOwnershipSync()) return true;
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      },
      onEvent: function (evt) { if (service === fresh) deliverEvent(evt); } });
    service = fresh;
    try { service.enable(); } catch (e) { /* 服务自身降级 */ }
    credentialMemo.forEach(function (value, id) {   // 新实例逐档补投（setCredential 在 owner 未就位期间落的 memo）
      try { service.setCredential(id, value); } catch (e) { /* 吞错：登记门按缺凭据降级 */ }
    });
  }

  // ---- owner 自证（§5.4）----
  function verifyOwnershipSync() {
    if (!ownerInfo) return false;
    return mktEndpointIno(ownerInfo.endpoint) === ownerInfo.ino; // 只在 POSIX 上会成为 owner（Windows 本阶段不启用，§5.8）
  }

  function ownershipLoss(reason) {
    if (disposed || state.role !== "owner") return;
    generation++; // fence：旧代际的迟到结果与事件一律丢弃
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 同步停止序里的吞错 */ }
    var info = ownerInfo;
    ownerInfo = null;
    peerInfo = null;
    var gw = gateway;
    gateway = null;
    service = null;
    transport = null;
    if (gw) {
      // 被取代：绝不能 close（libuv 会按路径删掉继任者的 socket）→ shutdownGateway 走 abandon
      shutdownGateway(gw, MKT_GW_CLOSE_GRACE_MS).then(function () {
        mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // 描述符已是继任者的就不动
      });
    } else if (info) {
      mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation);
    }
    setState("none", "idle", reason);
    startRejoinLoop(); // §5.4：状态回 none，随后按 §5.2.6 转 peer
  }

  // 已绑定网关的退场唯一入口（§5.4 保证链）。gw.__ino 是 listen 成功时记下的 inode：
  //   路径已是别人的 → 绝不 close → abandon；
  //   路径仍是自己的 → mktRetireEndpoint 改名挪位 + 占位目录就位 → close（unlink 落在目录上）→ 立即删占位
  //     （unlink 在 close() 内同步发生，实测）。
  function shutdownGateway(gw, drainMs) {
    if (!gw) return Promise.resolve();
    var verdict = mktRetireEndpoint(gw.__endpoint, gw.__ino);
    if (verdict === "deposed" || verdict === "skipped") {
      try { return gw.abandon(); } catch (e) { return Promise.resolve(); }
    }
    var p;
    try { p = gw.close({ drainMs: drainMs }); } catch (e2) { p = null; }
    if (verdict === "retired") mktPlaceholderRemove(gw.__endpoint);
    return p || Promise.resolve();
  }

  // 失去所有权后的回归（§5.4「随后按 §5.2.6 转 peer」）：每个 peer 探测周期重走一次选举——继任者已写好
  // 描述符就以 peer 身份加入，没人接管就自己重新参选。模块关闭 / deactivate 即清。
  function startRejoinLoop() {
    // 回归链直接调 startEngine()、不经过 activate()，所以必须自己看 wanted：deactivate() 不改 cfg.enabled，
    // 少了这道判断，停用后在途选举作废收尾，控制权回到下面的 .then()，下一拍又排一次回归、重新落账 owner。
    if (disposed || !wanted) return;
    armTimer("rejoin", peerProbeMs, function () {
      if (disposed || !wanted || !cfg.enabled || state.role !== "none") return;
      startEngine().catch(function (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "rejoin_failed")));
      }).then(function () {
        if (!disposed && wanted && cfg.enabled && state.role === "none") startRejoinLoop();
      });
    });
  }

  function scheduleOwnershipLoss(reason) {
    // 从网关 accept 钩子里触发：推到下一拍，避免在连接回调内重入关停
    setImmediate(function () { ownershipLoss(reason); });
  }

  function gatewayAcceptGate() {
    // 选举 bind 进行中（state 尚为 starting、ownerInfo 未确立）：没有自证基准，必须放行——
    // 其它实例的探测握手正是这个时候打进来的，若在这里关听会让 winner 拿着一个已关闭的网关。
    if (state.role === "owner" && ownerInfo) {
      if (!verifyOwnershipSync()) {
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      }
    }
    return true;
  }

  function startOwnerVerifyTimer() {
    armTimer("ownerVerify", ownerVerifyMs, function () {
      if (state.role !== "owner") return;
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return;
      }
      startOwnerVerifyTimer();
    });
  }

  // ---- peer 探测循环（§5.2.6：连续 2 次明确无监听 → 回参选） ----
  function startPeerProbe() {
    armTimer("peerProbe", peerProbeMs, function () {
      if (disposed || state.role !== "peer" || !peerInfo) return;
      mktProbeOwner(peerInfo.endpoint, { token: mktReadAuthFile(marketDir()), instanceId: instanceId, timeoutMs: 1200 }).then(function (probe) {
        if (disposed || state.role !== "peer") return;
        if (probe.alive) {
          peerMisses = 0;
          if (probe.reply && typeof probe.reply.generation === "number") {
            peerInfo.generation = probe.reply.generation;
            generation = probe.reply.generation;
            setState("peer", "active", "");
          }
          startPeerProbe();
          return;
        }
        if (mktIsClearNoListenerCode(probe.code)) {
          peerMisses++;
          if (peerMisses >= 2) {
            peerMisses = 0;
            peerInfo = null;
            setState("none", "starting", "owner_lost");
            startEngine().catch(function (e) {
              setState("none", "failed", mktScrubText(String((e && e.code) || "reelection_failed")));
            });
            return;
          }
        }
        startPeerProbe();
      });
    });
  }

  // ---- 选举与装配 ----
  function bindGateway(epoch) {
    // 每次参选 bind 都用新网关实例：失败的 listen（如 EADDRINUSE）会留下不可复用的 server 句柄
    return new Promise(function (resolve) {
      // 选举已作废（在途时被停用 / 关总开关 / dispose）：不装配、不占端口，立即回报，选举主流程据此收尾
      if (epoch !== electionEpoch) { resolve({ ok: false, code: "ELECTION_CANCELLED" }); return; }
      ensureServices();
      var fresh = mktCreateGateway({
        service: service,
        auth: pendingToken,
        endpoint: endpointPath(),
        log: log,
        now: now,
        instanceId: instanceId,
        getGeneration: function () { return generation; },
        onAccept: gatewayAcceptGate,
      });
      fresh.__endpoint = endpointPath();
      fresh.__ino = null;
      fresh.listen().then(
        function () {
          fresh.__ino = mktEndpointIno(fresh.__endpoint);
          if (epoch !== electionEpoch) { // listen 成功的同一拍里选举已被作废：按退场流程收掉刚占的端口
            shutdownGateway(fresh, 0);
            resolve({ ok: false, code: "ELECTION_CANCELLED" });
            return;
          }
          var old = gateway;
          gateway = fresh;
          if (old && old !== fresh) shutdownGateway(old, 0);
          resolve({ ok: true });
        },
        function (err) {
          try { fresh.close({ drainMs: 0 }); } catch (e2) { /* 尽力 */ }
          resolve({ ok: false, code: (err && err.code) || "listen_failed" });
        }
      );
    });
  }

  function releaseGatewayBind() {
    var gw = gateway;
    gateway = null;
    shutdownGateway(gw, 0);
  }

  async function startEngine() {
    // Windows 本阶段不启用引擎（架构分册 §5.8）：与端点预算判定同样的零足迹——不建目录、不参选、不监听、不写任何文件
    if (mktIsWindows()) {
      setState("none", "failed", "platform-unsupported");
      log.warn(mktScrubText("market engine: not supported on this platform (platform-unsupported), gateway not started"));
      return;
    }
    // 端点路径预算（架构分册 §3.8）：数据目录放不下先回退短目录（V4），两边都放不下才不启用网关——不建目录、不参选、
    // 不写任何文件。判定在 mktPrepareMarketDir 之前，留不下空的目录；日志不带路径。
    var resolved = mktResolveMarketDir(dataPath, shortRoot);
    dirResolved = null;
    dirReason = "";
    if (!resolved.fits) {
      setState("none", "failed", "endpoint-too-long");
      log.warn(mktScrubText("market engine: endpoint path too long (endpoint-too-long), gateway not started"));
      return;
    }
    var dir = resolved.dir;
    var prep = mktPrepareMarketDir(dir);
    if (!prep.ok) {
      // 目录不可用（不是目录 / 本人不可写）或不可信（属主、上级目录权限不符——00-owner 目录可信校验）：fail-closed
      dirReason = String(prep.reason || "unconfigured");
      log.warn(mktScrubText("market engine: market directory not usable (" + dirReason + "), gateway not started"));
      setState("none", "failed", "unconfigured");
      return;
    }
    dirResolved = resolved;
    var epoch = electionEpoch;
    pendingToken = mktGenToken(); // owner 换代即换 token（§5.5）
    var election = await mktElectOwner({
      dir: dir,
      endpoint: endpointPath(),
      instanceId: instanceId,
      token: pendingToken,
      bind: function () { return bindGateway(epoch); },
      release: releaseGatewayBind,
      log: log,
      now: now,
      cancelled: function () { return disposed || epoch !== electionEpoch; }, // 选举主流程每轮开头与探测返回后各问一次
    });
    if (epoch !== electionEpoch) {
      // 选举在途时被停用 / 关总开关 / dispose：统一走 §5.4 的退场流程——没落账时 fence 只是把 bind 入口已经建好的
      // 服务实例停掉；确认流程若已落账（监听 + owner 描述符），顺带收掉监听并把自己的描述符写成 released，不留
      // 僵尸 owner。角色与启停状态保持调用方停用时留下的样子（没落账时 reason 也保持）；调用方此刻仍要引擎
      // 运行（停用后立刻又 activate，复用的正是这次在途启动）则按新代次重新参选
      var landed = election.role === "owner";
      if (landed) {
        ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
        generation = election.generation;
        log.info(mktScrubText("market engine: election cancelled after confirm, released"));
      }
      fence(landed ? "election_cancelled" : (state.reason || "election_cancelled"));
      if (disposed || !wanted) return;
      return startEngine();
    }
    if (disposed) return;
    if (election.role === "owner") {
      ownerInfo = { endpoint: election.endpoint, ino: election.ino, token: election.token };
      generation = election.generation;
      setState("owner", "active", "");
      startOwnerVerifyTimer();
      log.info(mktScrubText("market engine: owner at gen " + generation));
    } else if (election.role === "peer") {
      peerInfo = { endpoint: election.endpoint, generation: election.generation, instanceId: election.instanceId };
      generation = election.generation;
      peerMisses = 0;
      setState("peer", "active", "");
      startPeerProbe();
      log.info(mktScrubText("market engine: peer of gen " + generation));
    } else {
      gateway = null;
      setState("none", "failed", mktScrubText(String(election.reason || "election_failed")));
    }
  }

  // ---- 对外 API（总纲 §4.1b） ----
  async function activate() {
    if (disposed) return state;
    if (state.role === "owner" || state.role === "peer") return state;
    wanted = true;
    if (activating) return activating; // 复用在途启动；它在途期间被停用过的话，引擎会在收尾后按新代次重新参选
    activating = (async function () {
      try {
        if (!cfg.enabled) {
          setState("none", "disabled", "disabled_by_config");
          return state;
        }
        setState("none", "starting", "");
        await startEngine();
      } catch (e) {
        setState("none", "failed", mktScrubText(String((e && e.code) || "activate_failed")));
        log.warn(mktScrubText("market activate failed: " + ((e && e.message) || e)));
      } finally {
        activating = null;
      }
      return state;
    })();
    return activating;
  }

  // 同步 fence（§7.3）：≤300ms、幂等、不等待网络回包
  function fence(reason) {
    generation++;
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) { /* 吞错 */ }
    var info = ownerInfo;
    var gw = gateway;
    ownerInfo = null;
    peerInfo = null;
    service = null;
    gateway = null;
    transport = null;
    shutdownGateway(gw, 0); // 监听退场（§5.4 保证链；角色尚未自证失败但实际已被取代时走 abandon）
    if (info) mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); // ≤50ms 同步原子写；只动自己的描述符
    setState("none", cfg.enabled ? "idle" : "disabled", reason);
  }

  function deactivate() {
    if (disposed) return state;
    wanted = false;
    electionEpoch++; // 作废在途选举
    if (state.role === "none" && !service && !gateway && !ownerInfo && timers.size === 0) {
      setState("none", cfg.enabled ? "idle" : "disabled", "deactivated"); // 幂等
      return state;
    }
    fence("deactivated");
    return state;
  }

  function dispose() {
    if (disposed) return;
    deactivate();
    eventSubs.clear();
    disposed = true;
  }

  function applyConfig(patch) {
    if (disposed || !patch || typeof patch !== "object") return;
    var next = { enabled: cfg.enabled, providers: cfg.providers, routes: cfg.routes, refreshBaseSeconds: cfg.refreshBaseSeconds,
      market_watchlist: cfg.market_watchlist, market_chip_instrument: cfg.market_chip_instrument,
      market_instruments_custom: cfg.market_instruments_custom };
    if (mktGwHasOwn(cfg, "market_provider_consents")) next.market_provider_consents = cfg.market_provider_consents; // 从未下发过 = 键不存在 = 两道门（D27 兼容语义）
    if (mktGwHasOwn(patch, "enabled")) {
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      else { next.enabled = false; diag.invalidConfigKeys++; } // 总开关非法按关闭（总纲 §4.4）
    }
    if (mktGwHasOwn(patch, "providers")) {
      if (patch.providers && typeof patch.providers === "object" && !Array.isArray(patch.providers)) next.providers = patch.providers;
      else { next.providers = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "routes")) {
      if (patch.routes && typeof patch.routes === "object" && !Array.isArray(patch.routes)) next.routes = patch.routes;
      else { next.routes = {}; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "refreshBaseSeconds")) {
      var n = Number(patch.refreshBaseSeconds);
      if (Number.isFinite(n)) next.refreshBaseSeconds = Math.min(120, Math.max(30, n)); // clamp 30..120（§3.6）
      else { next.refreshBaseSeconds = 30; diag.invalidConfigKeys++; }
    }
    // 手动刷新的自选与芯片（D19）：只取 items 里的非空字符串并去重、截到自选上限；非法形态按空表记账。
    // 上限 200 与 core 的 watchlistMax 一致（V4；gateway/lifecycle 桩拼接作用域没有 core 限额表，这里用字面量）
    if (mktGwHasOwn(patch, "market_watchlist")) {
      var wl = patch.market_watchlist;
      var rawItems = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : null;
      if (rawItems) {
        var items = [];
        for (var wi = 0; wi < rawItems.length && items.length < 200; wi++) {
          if (typeof rawItems[wi] === "string" && rawItems[wi] && items.indexOf(rawItems[wi]) < 0) items.push(rawItems[wi]);
        }
        next.market_watchlist = { items: items };
      } else { next.market_watchlist = { items: [] }; diag.invalidConfigKeys++; }
    }
    if (mktGwHasOwn(patch, "market_chip_instrument")) {
      if (typeof patch.market_chip_instrument === "string" && patch.market_chip_instrument) next.market_chip_instrument = patch.market_chip_instrument;
      else { next.market_chip_instrument = null; diag.invalidConfigKeys++; }
    }
    // V4 自定义资产：只收数组（逐条形态/撞名/上限校验在 core/04，服务层登记）；非数组按空表记账——
    // 传了非法形态等于「清空自定义资产」，而不是悄悄沿用旧表（调用方明确下了这个键）。
    if (mktGwHasOwn(patch, "market_instruments_custom")) {
      if (Array.isArray(patch.market_instruments_custom)) next.market_instruments_custom = patch.market_instruments_custom.slice();
      else { next.market_instruments_custom = []; diag.invalidConfigKeys++; }
    }
    // 逐源同意记录（D27/E06）：第三道门的输入。对象形态 {源id:{admission,at}}；非法形态整键记账丢弃（保持旧值）。
    if (mktGwHasOwn(patch, "market_provider_consents")) {
      var cs = patch.market_provider_consents;
      if (cs && typeof cs === "object" && !Array.isArray(cs)) {
        var consents = {};
        for (var ck in cs) {
          if (!mktGwHasOwn(cs, ck)) continue;
          var cv = cs[ck];
          if (cv && typeof cv === "object" && !Array.isArray(cv) && typeof cv.admission === "string" && cv.admission) {
            consents[ck] = { admission: cv.admission, at: typeof cv.at === "number" && Number.isFinite(cv.at) ? cv.at : 0 };
          }
        }
        next.market_provider_consents = consents;
      } else { diag.invalidConfigKeys++; } // 非法形态：保持旧值（next 初始化已带 cfg 旧值）
    }
    var wasEnabled = cfg.enabled;
    cfg = next;
    // 服务在（含选举中已装配、尚未自证为 owner）就交配置：服务是配置的唯一消费者，漏交一次它就停在旧配置上
    if (service) {
      try { service.applyConfig(cfg); } catch (e) { /* 服务侧降级 */ }
    }
    if (wasEnabled && !cfg.enabled) {
      wanted = false;
      electionEpoch++; // 作废在途选举
      if (state.role === "owner" || state.role === "peer") {
        fence("config_disabled");
        return;
      }
    }
    if (!cfg.enabled) setState("none", "disabled", "disabled_by_config");
    else if (state.role === "none" && state.status === "disabled") setState("none", "idle", "");
  }

  // ---- peer 代理（架构分册 §7.5）：一次性请求 + 短需求租约，无推送 ----
  function clampLease(ms) {
    var n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
  }

  async function proxyRequest(body) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var auth = mktReadAuthFile(marketDir());
      if (!auth || !peerInfo) return null;
      var client;
      try {
        client = connectGateway(peerInfo.endpoint, { auth: auth, role: "peer", instanceId: instanceId, timeoutMs: 5000 });
      } catch (e) {
        return { error: resultFromError(e).error };
      }
      try {
        var reply = await client.request(body);
        return reply;
      } catch (e2) {
        if (e2 && e2.code === "stale_generation") continue; // 重读描述符重握手（§7.5）
        return { error: resultFromError(e2).error };
      } finally {
        try { client.close(); } catch (e3) { /* 尽力 */ }
      }
    }
    return { error: { code: "unavailable", message: "owner generation changed" } };
  }

  async function proxyQuery(query, opts) {
    var reply = await proxyRequest({ action: "query", query: query, leaseMs: clampLease(opts && opts.leaseMs) });
    if (!reply) return resultFromError(mktErr("no_owner", "no owner"));
    if (reply.error) return { data: null, error: reply.error, quality: { status: "unavailable", freshness: "unknown" } };
    return reply.result;
  }

  async function proxyHealth() {
    var reply = await proxyRequest({ action: "health" });
    if (!reply || reply.error) return { role: "peer", error: (reply && reply.error) || { code: "no_owner", message: "owner absent" } };
    var snap = reply.result && typeof reply.result === "object" ? reply.result : {};
    return Object.assign({}, snap, { role: "peer" });
  }

  async function query(q, opts) {
    if (disposed) return resultFromError(mktErr("disabled", "engine disposed"));
    if (!cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        return await service.query(q, { signal: opts && opts.signal, leaseMs: opts && opts.leaseMs });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") return proxyQuery(q, opts);
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // 手动刷新（D19 完整 spec 透传）：owner 走 service.refresh({scope, instrumentId?, range?, instrumentIds?})——
  // watchlist 的 items 由引擎解析 cfg.market_watchlist 携带（服务层不读配置文件）、chip 由引擎解析
  // cfg.market_chip_instrument；peer 同语义降级为对应能力的代理查询（instrumentIds 一律进 params）。
  // V4 按页按周期：scope 增 calendar / news / macro / quotes；quote 带 period（1d/1w/1M → 日 K + 聚合，不发分时；R08）。
  // quotes ＝ 任意资产集（市场页当前可见行，不是配置自选）：instrumentIds 由调用方给、引擎去重截 200 后按 32 分片，
  // 缺省空表零任务。
  // 只收非空字符串并去重。缺省读配置自选 cfg.market_watchlist；给了 spec.items 就读这份任意资产集（quotes 用）。
  function watchItemsOf(spec) {
    var src = spec && typeof spec === "object" && Array.isArray(spec.items) ? spec.items : null;
    var wl = src || cfg.market_watchlist;
    var items = wl && typeof wl === "object" && !Array.isArray(wl) && Array.isArray(wl.items) ? wl.items : (src || []);
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (typeof items[i] === "string" && items[i] && out.indexOf(items[i]) < 0) out.push(items[i]);
    }
    return out;
  }
  function chipInstrumentOf() {
    // 缺省芯片优先取 core 的 MKT_DEFAULT_CHIP_INSTRUMENT（真实拼接作用域有 core 层）；
    // gateway/lifecycle 桩拼接作用域没有 core 符号，落回同一字面量（改目录时与 core/04 同步）
    return (typeof cfg.market_chip_instrument === "string" && cfg.market_chip_instrument) ||
      (typeof MKT_DEFAULT_CHIP_INSTRUMENT === "string" && MKT_DEFAULT_CHIP_INSTRUMENT) ||
      "commodity:spot:XAUUSD";
  }

  async function refresh(spec) {
    var s = spec && typeof spec === "object" && !Array.isArray(spec) ? spec : {};
    var scope = typeof s.scope === "string" ? s.scope : "chip";
    if (disposed || !cfg.enabled) return [resultFromError(mktErr("disabled", "market disabled"))];
    if (scope !== "chip" && scope !== "watchlist" && scope !== "quotes" && scope !== "quote" &&
        scope !== "calendar" && scope !== "news" && scope !== "macro") {
      return [resultFromError(mktErr("invalid_data", "unknown refresh scope"))];
    }
    var quoteIds = null;
    if (scope === "quotes") {
      // 任意资产集：只收非空字符串、去重、截到自选上限 200（与 applyConfig 同口径）；空集零任务
      // （不落成「刷新配置自选」——那是 watchlist 的语义）。不改调用方传入的 spec 对象。
      quoteIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] }).slice(0, 200);
    }
    if (scope === "macro" && !(typeof s.instrumentId === "string" && s.instrumentId)) {
      return [resultFromError(mktErr("invalid_data", "macro refresh needs instrumentId"))];
    }
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return [resultFromError(mktErr("no_owner", "ownership lost"))];
      }
      var fwd = { scope: scope };
      if (typeof s.instrumentId === "string" && s.instrumentId) fwd.instrumentId = s.instrumentId;
      if (typeof s.range === "string" && s.range) fwd.range = s.range;
      if (scope === "watchlist") fwd.instrumentIds = watchItemsOf();
      if (scope === "quotes") fwd.instrumentIds = quoteIds;   // V4：市场页可见行等任意资产集（≤200，服务层按 32 分片）
      if (scope === "chip" && !fwd.instrumentId) fwd.instrumentId = chipInstrumentOf();
      if (typeof s.period === "string" && s.period) fwd.period = s.period;
      if (typeof s.fromMs === "number" && Number.isFinite(s.fromMs)) fwd.fromMs = s.fromMs;
      if (typeof s.toMs === "number" && Number.isFinite(s.toMs)) fwd.toMs = s.toMs;
      if (typeof s.source === "string" && s.source) fwd.source = s.source;
      try {
        var out = await service.refresh(fwd);
        return Array.isArray(out) ? out : [out];
      } catch (e) {
        return [resultFromError(e)];
      }
    }
    if (state.role === "peer") {
      if (scope === "watchlist" || scope === "quotes") {
        var items = scope === "quotes" ? quoteIds : watchItemsOf();
        var out = [];
        for (var wi = 0; wi < items.length; wi += 32) {   // 32 项分片（R09）：owner 侧超 32 整批 invalid_data
          out.push(await proxyQuery({ capability: "quote.batch", params: { instrumentIds: items.slice(wi, wi + 32) } }, { leaseMs: 0 }));
        }
        return out;
      }
      if (scope === "quote") {
        if (typeof s.instrumentId !== "string" || !s.instrumentId) {
          return [resultFromError(mktErr("invalid_data", "quote refresh needs instrumentId"))];
        }
        var period = typeof s.period === "string" && s.period ? s.period : null;
        var kline = period === "1d" || period === "1w" || period === "1M";
        var range = period === "1h" || period === "4h" ? period : (typeof s.range === "string" && s.range ? s.range : "1d");
        return [
          await proxyQuery({ capability: "quote.latest", instrumentId: s.instrumentId, params: {} }, { leaseMs: 0 }),
          kline
            ? await proxyQuery({ capability: "chart.ohlc", instrumentId: s.instrumentId, params: { limit: 180, interval: period } }, { leaseMs: 0 })
            : await proxyQuery({ capability: "chart.intraday", instrumentId: s.instrumentId, params: { range: range } }, { leaseMs: 0 }),
        ];
      }
      if (scope === "calendar") {
        var cp = {};
        if (typeof s.fromMs === "number" && typeof s.toMs === "number") { cp.fromMs = Math.floor(s.fromMs); cp.toMs = Math.floor(s.toMs); }
        return [await proxyQuery({ capability: "calendar.economic", params: cp }, { leaseMs: 0 })];
      }
      if (scope === "news") {
        return [await proxyQuery({ capability: "news.feed", params: typeof s.source === "string" && s.source ? { source: s.source, limit: 20 } : { limit: 20 } }, { leaseMs: 0 })];
      }
      if (scope === "macro") {
        return [await proxyQuery({ capability: "macro.series", instrumentId: s.instrumentId, params: { limit: 120 } }, { leaseMs: 0 })];
      }
      var chip = (typeof s.instrumentId === "string" && s.instrumentId) || chipInstrumentOf();
      return [await proxyQuery({ capability: "quote.latest", instrumentId: chip, params: {} }, { leaseMs: 0 })];
    }
    return [resultFromError(mktErr("no_owner", "no owner"))];
  }

  // 诊断页「测试连接」：owner → service.probe（只打指定的源；绕过熔断 OPEN 与 quota 暂停，
  // 是 quota 暂停的第二条恢复路径，见 services/05）。网关协议没有 probe 动作：peer 按普通
  // query 代理到 owner（无绕过，只作连通性诊断）。
  async function probe(providerId, capability) {
    var cap = String(capability || "");
    if (disposed || !cfg.enabled) return resultFromError(mktErr("disabled", "market disabled"));
    if (state.role === "owner") {
      if (!verifyOwnershipSync()) {
        ownershipLoss("endpoint_replaced");
        return resultFromError(mktErr("no_owner", "ownership lost"));
      }
      try {
        if (typeof service.probe === "function") return await service.probe(String(providerId || ""), cap);
        return await service.query({ capability: cap }, { leaseMs: 0 });
      } catch (e) {
        return resultFromError(e);
      }
    }
    if (state.role === "peer") {
      var q = { capability: cap };
      if (cap === "quote.latest" || cap === "chart.intraday" || cap === "chart.ohlc") {
        q.instrumentId = MKT_DEFAULT_CHIP_INSTRUMENT;
        if (cap === "chart.intraday") q.params = { range: "1d" };
        else if (cap === "chart.ohlc") q.params = { limit: 30, interval: "1d" };
      } else if (cap === "macro.series") {
        q.instrumentId = "macro:US:DGS10";
        q.params = { limit: 12 };
      }
      return proxyQuery(q, { leaseMs: 0 });
    }
    return resultFromError(mktErr("no_owner", "no owner"));
  }

  // owner 的健康快照：与网关应答同一视图（role / owner.instanceId / gateway 诊断块）
  function ownerHealthView(snap) {
    var stats = null;
    try { stats = gateway ? gateway.stats() : null; } catch (e) { stats = null; }
    // 服务层快照里的 generation 是服务自己的计数；对外的健康快照一律报选举代际（与描述符、握手同一个数）
    return mktGwOwnerHealthView(
      Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), instanceId, stats);
  }

  function health() {
    if (state.role === "owner" && service) {
      try {
        var snap = service.health();
        return Promise.resolve(snap).then(ownerHealthView, function (e) { return Object.assign(resultFromError(e), { role: "owner" }); });
      } catch (e) {
        return Promise.resolve(Object.assign(resultFromError(e), { role: "owner" }));
      }
    }
    if (state.role === "peer") return proxyHealth();
    return Promise.resolve({ role: "none", status: state.status, reason: state.reason, generation: generation });
  }

  function subscribe(demand) {
    if (state.role !== "owner" || !service) return null; // peer 无推送（§7.5）
    try { return service.subscribe(demand); } catch (e) { return null; }
  }

  function unsubscribe(subscriberId) {
    if (state.role !== "owner" || !service) return;
    try { service.unsubscribe(subscriberId); } catch (e) { /* 吞错 */ }
  }

  function setCredential(profileId, value) {
    // 凭据备忘录（2026-12-07 修复）：挂载层 boot 是「先 setCredential 再 activate」的顺序，owner 未就位时
    // 直接丢会让 needsCredential 源（金十）整个不在册（日历恒 no approved provider，状态文件 credentialSet
    // 还照写 true 掩盖）。记下最近一次值，owner 侧每个新 service 实例创建时补投——owner 失而复得重建
    // service 的路径同样靠它。凭据不出本进程、不落盘，peer 仍不外发。
    credentialMemo.set(profileId == null ? "" : String(profileId), value == null ? null : value);   // 逐档暂存（V4 多档）
    // 直投门只看 service 在不在（bindGateway 先建 service 后落账 owner 的窗口内来的新值也要进本次实例，
    // 否则挂载侧 pushedCredential 同值短路会把它丢到下次重建才生效）；凭据不出本进程：peer 不外发，
    // bind 后竞选失败的残留实例同样只进本地（上游请求仍被 upstreamAllowed 挡住）。
    if (!service) return;
    try { service.setCredential(profileId, value); } catch (e) { /* 吞错 */ }
  }

  // 清空 L2 缓存与 last-good：同步、幂等；不动本地日预算计数、不动熔断状态、不发任何请求。
  // peer / none / disposed：no-op（网关协议层没有这个动作，只影响本进程 owner 的服务）。
  function clearCache() {
    if (disposed) return;
    if (state.role === "owner" && service && typeof service.clearCache === "function") {
      try { service.clearCache(); } catch (e) { /* 吞错 */ }
    }
  }

  function onEvent(cb) {
    if (typeof cb !== "function" || disposed) return function () {};
    eventSubs.add(cb);
    return function () { eventSubs.delete(cb); };
  }

  return {
    activate: activate,
    deactivate: deactivate,
    dispose: dispose,
    state: function () { return { role: state.role, enabled: state.enabled, generation: generation, status: state.status, reason: state.reason }; },
    applyConfig: applyConfig,
    query: query,
    refresh: refresh,
    probe: probe,
    subscribe: subscribe,
    unsubscribe: unsubscribe,
    health: health,
    setCredential: setCredential,
    clearCache: clearCache,
    onEvent: onEvent,
    // 诊断只读视图（视图 diagnostics 分节用；非 §4.1b 冻结面）。dirKind / dirReason 见文件头 dirResolved 注释
    __diag: function () {
      return { instanceId: instanceId, diag: diag, timers: timers.size, endpoint: dataPath ? endpointPath() : "",
        dirKind: dirResolved ? dirResolved.kind : "", dirReason: dirReason };
    },
  };
}
// ===== lifecycle/20-cli.cjs · 命令行自检与健康查询（引擎分册 §3） =====
// 只有离线 --selftest 与经网关的 --health 两个入口；不读任何环境变量（D14）。
// 退出码：--selftest 0 通过 / 2 失败；--health 0 正常 / 3 网关不可达 / 4 认证失败 / 5 代际不符。
// 命令行逻辑收在 mktRunCli 内，可在注入桩的情况下测试；仅 require.main === module 时真正运行。

function mktCliSilentLog() {
  return { info: function () {}, warn: function () {}, error: function () {} };
}

function mktCliFlagValue(args, flag) {
  var idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return String(args[idx + 1]);
}

var MKT_ERROR_CODE_EXPECTED = [
  "disabled", "no_owner", "unconfigured", "unsupported", "auth", "quota", "rate_limit",
  "timeout", "network", "http", "parse", "invalid_data", "stale", "budget", "cancelled", "unavailable",
];

// 离线自检（零联网、零写盘）：→ Promise<0|2>
async function mktCliSelftest() {
  await null; // 拼接作用域里 90-exports 的 VERSION 在本片之后赋值；让过模块体再自检
  var results = [];
  function check(name, ok) {
    results.push({ name: name, ok: !!ok });
  }
  check("symbol_mktErr", typeof mktErr === "function");
  check("symbol_mktScrubText", typeof mktScrubText === "function");
  check("symbol_mktScrubErr", typeof mktScrubErr === "function");
  check("symbol_mktIsOwn", typeof mktIsOwn === "function");
  check("symbol_mktCreateService", typeof mktCreateService === "function");
  check("symbol_mktBuildRegistry", typeof mktBuildRegistry === "function");
  check("symbol_mktCreateTransport", typeof mktCreateTransport === "function");
  check("symbol_mktCreateGateway", typeof mktCreateGateway === "function");
  check("symbol_connectGateway", typeof connectGateway === "function");
  check("symbol_mktCreateLifecycle", typeof mktCreateLifecycle === "function");
  // V4：协议 1 → 2（NO_MCP）。同时核对网关片与核心常量是同一个数——两处各写各的，升级时漏一处自检也该红。
  check("protocol_version", MKT_PROTOCOL_VERSION === 2 && MKT_GW_PROTOCOL_V === MKT_PROTOCOL_VERSION);
  check("version", typeof VERSION === "string" && VERSION.length > 0);
  check(
    "provider_admission_snapshot",
    Array.isArray(PROVIDER_ADMISSION) && PROVIDER_ADMISSION.length > 0 && Object.isFrozen(PROVIDER_ADMISSION)
      && PROVIDER_ADMISSION.every(function (rec) { return Object.isFrozen(rec); })
  );
  var errorCodeCount = Array.isArray(MKT_ERRORS) ? MKT_ERRORS.length : Object.keys(MKT_ERRORS).length;
  var allCodes = true;
  for (var i = 0; i < MKT_ERROR_CODE_EXPECTED.length; i++) {
    if ((Array.isArray(MKT_ERRORS) ? MKT_ERRORS : Object.keys(MKT_ERRORS)).indexOf(MKT_ERROR_CODE_EXPECTED[i]) < 0) allCodes = false;
  }
  check("error_code_table_complete", allCodes && errorCodeCount === 16);

  // 准入 × 启用 fail-closed（D08）：配置里没有显式启用的源 → 登记源数为 0、任一查询返回 unavailable、传输层零调用
  // （用空配置装配真实登记表：已准入的源没被用户启用也不登记）
  var transportCalls = 0;
  var baseTransport = mktCreateTransport({});
  var countingTransport = function (url, opts, call) {
    transportCalls++;
    return baseTransport(url, opts, call);
  };
  var admission = typeof MARKET_PROVIDER_ADMISSION === "undefined" ? null : MARKET_PROVIDER_ADMISSION;
  var reg = mktBuildRegistry({ config: {}, admission: admission });
  check("admission_fail_closed_registry_empty", Array.isArray(reg.providers) && reg.providers.length === 0);
  var svc = mktCreateService({ now: Date.now, transport: countingTransport, registry: reg, log: mktCliSilentLog(), onEvent: function () {} });
  var queryRes = null;
  try {
    svc.enable(); // 模块启用后仍须 fail-closed（未启用时回 disabled，验不到准入）
    queryRes = await svc.query({ capability: "quote.latest", instrumentId: "commodity:spot:XAUUSD" });
    svc.disable();
  } catch (e) {
    queryRes = null;
  }
  check("query_unavailable_without_registered_provider", !!(queryRes && queryRes.error && queryRes.error.code === "unavailable"));
  check("zero_transport_calls_without_registered_provider", transportCalls === 0);

  var failed = [];
  for (var j = 0; j < results.length; j++) {
    if (!results[j].ok) failed.push(results[j].name);
  }
  if (failed.length > 0) {
    try { process.stderr.write(mktScrubText("selftest failed: " + failed.join(",")) + "\n"); } catch (e2) { /* 尽力 */ }
    return 2;
  }
  return 0;
}

// 机器协议的 JSON 输出不进 mktScrubText：那是日志行脱敏（截到 200 字符、遮盖长 hex），
// 套在 JSON 上会把输出截成坏 JSON。JSON.stringify 自身已转义 C0 控制字符；这里只兜掉
// DEL / C1 控制字符与行分隔符（替换成空格不会破坏 JSON），不截断、不改任何数值。
function mktCliJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, " ");
}

// --health --dir <market 目录>（任务冻结形状）：读 owner.json 与 auth，以 peer 角色连网关发 health。
// 同时接受 --socket <端点路径>（引擎分册 §3 的形状）：端点直接给定，auth 与描述符取其所在目录。
async function mktCliHealth(args, io) {
  var dir = mktCliFlagValue(args, "--dir");
  var socketOverride = mktCliFlagValue(args, "--socket");
  if (!dir && socketOverride) dir = mktPath.dirname(socketOverride);
  if (!dir) {
    io.err(mktCliJson({ error: { code: "invalid_data", message: "missing --dir <market-dir> (or --socket <endpoint>)" } }));
    return 2;
  }
  var desc = mktReadDescriptor(dir);
  var token = mktReadAuthFile(dir);
  var endpoint = socketOverride || (desc && desc.endpoint);
  if (!endpoint || !token) {
    io.err(mktCliJson({ error: { code: "no_owner", message: "no owner descriptor or auth material" } }));
    return 3;
  }
  var client;
  try {
    client = connectGateway(endpoint, { auth: token, role: "peer", instanceId: "market-health-cli", timeoutMs: 5000 });
  } catch (e) {
    io.err(mktCliJson({ error: { code: (e && e.code) || "no_owner" } }));
    return 3;
  }
  try {
    var reply = await client.request({ id: "health", generation: desc && typeof desc.generation === "number" ? desc.generation : 0, action: "health" });
    if (reply && reply.error) {
      var code0 = reply.error.code || "unavailable";
      io.err(mktCliJson({ error: { code: code0 } }));
      return code0 === "stale_generation" ? 5 : 3;
    }
    io.out(mktCliJson(reply && mktGwHasOwn(reply, "result") ? reply.result : reply));
    return 0;
  } catch (e) {
    var code = (e && e.code) || "no_owner";
    io.err(mktCliJson({ error: { code: code } }));
    if (code === "unauthorized") return 4;
    if (code === "stale_generation") return 5;
    return 3; // no_owner / timeout / busy / bad_version 等：网关不可达族
  } finally {
    try { client.close(); } catch (e2) { /* 尽力 */ }
  }
}

// → Promise<exitCode>；io = { out(str), err(str) }（缺省接 process.stdout/stderr）
function mktRunCli(argv, io) {
  var out = io && typeof io.out === "function" ? io.out : function (s) { try { process.stdout.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var err = io && typeof io.err === "function" ? io.err : function (s) { try { process.stderr.write(s + "\n"); } catch (e) { /* 尽力 */ } };
  var consoleIo = { out: out, err: err };
  var args = Array.isArray(argv) ? argv : [];
  if (args[0] === "--selftest") {
    return mktCliSelftest().then(function (code) {
      if (code === 0) out("selftest ok");
      return code;
    });
  }
  if (args[0] === "--health") return mktCliHealth(args.slice(1), consoleIo);
  err("usage: market-engine.cjs --selftest | --health --dir <market-dir>");
  return Promise.resolve(2);
}

if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  mktRunCli(typeof process !== "undefined" ? process.argv.slice(2) : []).then(
    function (code) {
      if (typeof process !== "undefined") process.exitCode = Number(code) || 0;
    },
    function (e) {
      if (typeof process !== "undefined") {
        try { process.stderr.write(mktScrubText(String((e && e.message) || e)) + "\n"); } catch (e2) { /* 尽力 */ }
        process.exitCode = 2;
      }
    }
  );
}
// ===== lifecycle/90-exports.cjs · 引擎对外导出（总纲 §4.1b，最后一片） =====
// 挂载模块与命令行只用这一层；加载期零副作用（上面所有分片只声明，不监听、不定时、不联网）。
// PROVIDER_ADMISSION 是准入登记表的只读快照（数组形状，与 providers 层的登记表一致）：
// 挂载层在模块关闭（不启动引擎）时也要能读准入状态给设置页显示；数组和每一项都冻结。
// V4.0：core 是纯函数与常量的只读面（指标库 / 交易时钟 / 预警状态机 / 资产目录）——挂载层做逐资产投影、
// 图表指标、预警判定与本地检索时与引擎用同一份实现，不在挂载层另抄一套。

var VERSION = "4.0.0";

function mktFreezeAdmissionSnapshot(src) {
  var list = Array.isArray(src) ? src
    : (src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : []);
  return Object.freeze(list.map(function (rec) {
    return Object.freeze(Object.assign({}, rec));
  }));
}

/* 可选导出：符号不在当前拼接作用域（gateway/lifecycle 桩作用域单测没有 core/providers 层）时回落，
 * 不让加载期抛 ReferenceError——生产整包里这些符号都在，回落分支不会走到。 */
function mktExportOpt(fn, fallback) {
  try { return fn(); } catch (e) { return fallback; }
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);

/* V4：登记表描述（挂载层「目录可用 ≠ 报价可用」「周期可达性」的唯一口径来源）。
 * 按调用方给的门（启用表 / 凭据在场表 / 同意记录 / 同意过滤后的准入表）临时装配一份登记表，回报
 * { routes, providers:[{id, capabilities:[…], priority, attribution}], coverage: { <instrumentId>: { <capability>: [providerId…] } } }。
 * 适配器构造零 I/O（memo / 表都在实例内，真正取数才发请求）；coverage 只列内置＋自定义目录里的资产。
 * gates.consents 给了对象就按第三道门过滤准入表（与 facade 的 consentAllows 同规则：有记录时 admission 必须等于
 * 该源当前登记状态，缺记录的 APPROVED 源放行、BLOCKED 照挡）；给了 gates.admission 就以它为准、不再过滤。
 * 与运行中的 owner 登记表是否一致取决于调用方给的门是否与引擎配置同刻——挂载层在配置/凭据变更时重取。 */
function mktDescribeRegistry(gates) {
  var g = gates && typeof gates === "object" ? gates : {};
  var instruments = mktAllInstruments();
  var admission = Array.isArray(g.admission) ? g.admission : MARKET_PROVIDER_ADMISSION;
  if (!Array.isArray(g.admission) && g.consents && typeof g.consents === "object" && !Array.isArray(g.consents)) {
    var kept = [];
    for (var ci = 0; ci < admission.length; ci++) {
      var crec = admission[ci];
      if (!crec) continue;
      var cown = Object.prototype.hasOwnProperty.call(g.consents, crec.id);
      var allowed = !cown || !g.consents[crec.id] || typeof g.consents[crec.id] !== "object"
        ? crec.admission === "APPROVED" : g.consents[crec.id].admission === crec.admission;
      if (allowed) kept.push(crec);
    }
    admission = kept;
  }
  var reg = mktBuildRegistry({
    config: { providers: g.providers && typeof g.providers === "object" ? g.providers : {}, routes: {} },
    admission: admission,
    credentialGet: function (pid) { return !!(g.credentials && g.credentials[pid] === true); },
    instruments: instruments,
  });
  var providers = [];
  for (var i = 0; i < reg.providers.length; i++) {
    var p = reg.providers[i];
    var caps = [];
    var listed = (p.manifest && Array.isArray(p.manifest.capabilities)) ? p.manifest.capabilities : [];
    for (var j = 0; j < listed.length; j++) if (caps.indexOf(listed[j].capability) < 0) caps.push(listed[j].capability);
    providers.push({
      id: p.id, capabilities: caps, priority: p.priority,
      attribution: p.manifest && p.manifest.attribution != null ? String(p.manifest.attribution) : null,
    });
  }
  var coverage = Object.create(null);
  for (var k = 0; k < instruments.length; k++) {
    var ins = instruments[k];
    var row = Object.create(null);
    for (var m = 0; m < reg.providers.length; m++) {
      var ad = reg.providers[m];
      var declared = ad.manifest && Array.isArray(ad.manifest.capabilities) ? ad.manifest.capabilities : [];
      for (var n = 0; n < declared.length; n++) {
        var capName = declared[n].capability;
        try { if (!ad.declares(capName, ins.id)) continue; } catch (e) { continue; }
        (row[capName] || (row[capName] = [])).push(ad.id);
      }
    }
    coverage[ins.id] = row;
  }
  var routes = {};
  var rk = Object.keys(reg.routes || {});
  for (var r = 0; r < rk.length; r++) routes[rk[r]] = (reg.routes[rk[r]] || []).slice();
  return { routes: routes, providers: providers, coverage: coverage };
}

module.exports = Object.freeze({
  VERSION: VERSION,
  PROTOCOL_VERSION: MKT_PROTOCOL_VERSION,
  PROVIDER_ADMISSION: PROVIDER_ADMISSION,
  // V4：providerId → 默认是否启用（免 key 且接口实测通过的源默认开；需凭据/未实测的默认关）
  PROVIDER_DEFAULTS: mktExportOpt(function () { return Object.freeze(Object.assign({}, MKT_PROVIDER_DEFAULTS)); }, Object.freeze({})),
  CAPABILITIES: mktExportOpt(function () { return Object.freeze(MKT_CAPABILITIES.slice()); }, Object.freeze([])),
  LOCAL_CAPABILITIES: mktExportOpt(function () { return Object.freeze(MKT_LOCAL_CAPABILITIES.slice()); }, Object.freeze([])),
  LIMITS: mktExportOpt(function () {
    return Object.freeze({
      batchMax: MKT_LIMITS.batchMax,
      chartBarsMax: MKT_LIMITS.chartBarsMax,
      watchlistMax: MKT_LIMITS.watchlistMax,
      watchGroupsMax: MKT_LIMITS.watchGroupsMax,
      customInstrumentsMax: MKT_LIMITS.customInstrumentsMax,
      searchPageMax: MKT_LIMITS.searchPageMax,
      calendarWindowMaxMs: MKT_LIMITS.calendarWindowMaxMs,
      quoteUnitsMax: MKT_LIMITS.l2Max && MKT_LIMITS.l2Max.quote,
      subscriptionsMax: MKT_LIMITS.subscriptionsMax,
    });
  }, Object.freeze({})),
  TTL: mktExportOpt(function () { return Object.freeze(Object.assign({}, MKT_TTL)); }, Object.freeze({})),
  DEFAULT_WATCHLIST: mktExportOpt(function () { return Object.freeze(MKT_DEFAULT_WATCHLIST.slice()); }, Object.freeze([])),
  DEFAULT_CHIP_INSTRUMENT: mktExportOpt(function () { return MKT_DEFAULT_CHIP_INSTRUMENT; }, "commodity:spot:XAUUSD"),
  createMarketLifecycle: mktCreateLifecycle,
  connectGateway: connectGateway,
  // V4：登记表描述（按门装配；挂载层据此算 quotable / 周期可达性，不另抄覆盖镜像表）。
  // 桩作用域没有 core/providers 层（没有 mktAllInstruments / mktBuildRegistry）→ 回落 null，不出一个一调就抛的半成品。
  describeRegistry: mktExportOpt(function () {
    return typeof mktAllInstruments === "function" && typeof mktBuildRegistry === "function" ? mktDescribeRegistry : null;
  }, null),
  // V4 纯函数与常量的只读面（指标库 / 交易时钟 / 预警状态机 / 资产目录）：挂载层做逐资产投影、图表指标、
  // 预警判定与本地检索时与引擎用同一份实现，不在挂载层另抄一套。
  core: mktExportOpt(function () {
    return Object.freeze({
      indicators: Object.freeze({
        aggregateOhlc: mktAggregateOhlc,
        sma: mktCalcSMA,
        ema: mktCalcEMA,
        boll: mktCalcBOLL,
        macd: mktCalcMACD,
        rsi: mktCalcRSI,
        kdj: mktCalcKDJ,
        rangeStats: mktRangeStats,
        compareSeries: mktCompareSeries,
      }),
      clock: Object.freeze({
        get: mktGetTradingClock,
        global: mktGetGlobalClocks,
        crossCheckCalendar: mktCrossCheckTradingCalendar,
        holidaysBetween: mktBuiltinHolidaysBetween,
        dynamicCalendarTtlMs: mktDynamicCalendarTtlMs,
        coverage: Object.freeze(Object.assign({}, MKT_HOLIDAY_COVERAGE)),
      }),
      alerts: Object.freeze({ createEngine: mktCreateAlertEngine }),
      instruments: Object.freeze({
        all: mktAllInstruments,
        of: mktInstrumentOf,
        search: mktSearchInstruments,
        registerCustom: mktRegisterCustomInstruments,
        custom: mktCustomInstruments,
      }),
    });
  }, null),
});
