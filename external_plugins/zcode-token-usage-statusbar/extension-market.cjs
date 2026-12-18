"use strict";
/* 市场行情中心 V4 · 扩展挂载模块（默认关闭；数据源能不能用以准入登记表为准）。
 * 职责：视图 market 的注册与视图桥（market_snapshot 11 分节 + market_action 动作白名单 + 1 资源）、open-market 命令、
 * sidePane.launcher 插槽可见性与芯片载荷（芯片不走 composer.status 插槽——载荷随状态文件下发、浮层自绘）、
 * 运行目录 market-v4-config.json 的读写与监听（D07′：唯一事实源，不碰宿主 userConfig）、
 * market-v4-status.json 状态文件、按数据源分桶的凭据接缝（落 <dataPath>/market-v4/credentials.json，0600，
 * 一切出口只出 credentialSet 布尔）、采集需求（按视图实例登记、有界租约、30 秒无续报降后台）、
 * 预警引擎接线（唯一已验证投递通道＝芯片临时接管）、行情引擎 market-engine.cjs 的惰性加载与生命周期。
 * 唯一接口依据：specs/market-v4-bridge-contract.md（契约 A 桥、契约 B 文件命名空间）。
 * V3 文件（market-config.json / market-status.json / <dataPath>/market/credential.json 等）留在原处：不读、不写、不删。
 * 失败边界：任何异常吞在本模块内 →「模块禁用 + 原因」，activate()/deactivate() 绝不向外抛
 * （总纲 §5.2）；激活零外网、零引擎 require（分册 §7.2 步骤 6），引擎启动在激活事务之外异步进行。
 * 凭据纪律：token 只存在本模块内存与凭据文件，不进配置、状态文件、日志、投影、错误与诊断导出。 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");

/* ---------- 常量 ---------- */
const MARKET_STATE_URI = "ui://market/state";
const CHIP_ITEM_ID = "market-chip";
const LAUNCHER_ITEM_ID = "market";
const CHIP_TEXT_MAX = 40;          // 芯片文案上限（UTF-16 单元）
const CHIP_TIP_MAX = 200;
const CHIP_TAKEOVER_MS = 10000;    // 预警临时接管芯片的时长
const PROJECTION_MAX_BYTES = 512 * 1024;   // 视图投影上限
const WATCHLIST_MAX = 200;         // 自选上限（契约 B；批量仍按 32 分片）
const HIGH_FREQ_MAX = 12;
const GROUPS_MAX = 24;
const ALERT_RULES_MAX = 50;
const ALERT_NOTIFY_PER_MIN = 5;
const BOOKMARKS_MAX = 200;
const CUSTOM_INSTRUMENTS_MAX = 100;
const MARKET_CONFIG_VERSION = 4;
const SCHEMA_CONFIG = "raxbox.market.config/4";
const SCHEMA_STATUS = "raxbox.market.status/4";
const SCHEMA_SNAPSHOT = "raxbox.market.snapshot/4";
const MARKET_CONFIG_FILE = "market-v4-config.json";
const MARKET_STATUS_FILE = "market-v4-status.json";
const MARKET_LOCK_FILE = "market-v4-config.json.lock";
/* ⚙ 面板凭据写路径（契约 B）：面板 → 主进程 market-credential-write → 本请求文件（0600，原子写）→
 * 本挂载模块消费（凭据落盘事务仍全部在扩展侧）→ ack 文件回执 → 主进程有界等待后回面板。
 * Token 只在请求文件里短暂存在（消费即删），不进配置、状态、日志。 */
const MARKET_CRED_REQ_FILE = "market-v4-credential-request.json";
const MARKET_CRED_ACK_FILE = "market-v4-credential-ack.json";
const MARKET_CRED_REQ_TTL_MS = 10 * 60 * 1000;   // 请求文件 TTL：超龄按过期丢弃，明文 Token 不无限期滞留、不迟到生效
const MARKET_CRED_DIR = "market-v4";             // <dataPath>/market-v4/credentials.json
const MARKET_CRED_FILE = "credentials.json";
/* Token 形状门：长度 8..CRED_TOKEN_MAX，且首尾空白去掉后只含可见 ASCII（0x21–0x7E，无空格）——视图 credential.set、面板凭据
 * 请求文件、主进程域 market-credential-write、两处界面同一口径。
 * 2026-12-13 上限从 256 放宽到 4096：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930），旧上限让「保存」一直灰着。
 * 同日补字符门：凭据要放进 HTTP 请求头，中文、全角、空格、换行发不出去——真机现场贴进去的是一段中文备注，长度门放行、
 * 落盘成功，之后每次请求都在引擎内部被拒，界面只看到含糊的「网络异常」。 */
const CRED_TOKEN_MIN = 8;
const CRED_TOKEN_MAX = 4096;
const CRED_TOKEN_RE = /^[\x21-\x7e]+$/;
/* 合法 → 返回去掉首尾空白后、可落盘的 Token；不合法 → null（非字符串同样 null）。 */
function credTokenNorm(token) {
  const t = typeof token === "string" ? token.trim() : "";
  return t.length >= CRED_TOKEN_MIN && t.length <= CRED_TOKEN_MAX && CRED_TOKEN_RE.test(t) ? t : null;
}
const MARKET_STATUS_THROTTLE_MS = 1000;   // 状态文件节流下限（≥1 秒）
const CONFIG_POLL_MS = 10000;             // 配置文件轮询兜底周期
/* detail=标准文案追加当日高低（放不下自动回落标准）；rotate=轮播已关注资产；
 * multi=自选前 3 只静态拼接（LK-12：自选 <2 时归一按 detail 生效，无轮播定时器）。
 * LF-106 等价核验（2026-12-16）：宿主 window.zcode 契约（specs §0）没有插件快捷键注册 API——
 * grep 宿主能力面无 keybinding/registerAccelerator 类通道，「快捷键快速隐藏状态条」的等价实现＝
 * chip mode "hidden" 一键切换（设置页 chipModes 已有该项，本数组即其来源），不新增任何代码。 */
const CHIP_MODES = ["fixed", "compact", "detail", "rotate", "multi", "hidden"];
const CHIP_ROTATE_MS = 10000;         // 轮播：每个已关注资产停留 10 秒（与预警接管同一量级；只有轮播档才有这个定时器）
const CHIP_ROTATE_WINDOW = 32;        // 轮播保温窗口：同时保持热的资产数上限（＝引擎单批分片上限；大自选不整表常热）
const CHIP_ROTATE_STRIDE = 16;        // 每前进 16 步才把窗口往后挪一次（需求按签名去重，换台不重订）
const COLOR_MODES = ["cn", "intl", "neutral"];   // neutral＝中性低干扰（LF-103；视图 data-colormode="neutral" 只符号不着色）
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;   // instrumentId 形状（≤128）
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const GROUP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const GROUP_RESERVED = ["all", "__proto__", "constructor", "prototype"];
const GROUP_NAME_RE = /^[\p{Script=Han}A-Za-z0-9 _-]{1,18}$/u;
const HM_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
/* 引擎 13 个能力（src/market/core/00-const.cjs 同表镜像）：market_routes 的能力名白名单、probe 的能力白名单。 */
const CAPABILITY_NAMES = ["instrument.search", "quote.latest", "quote.batch", "chart.intraday", "chart.sparkline",
  "calendar.economic", "news.feed", "news.search", "chart.ohlc", "macro.series", "fundamental.snapshot",
  "calendar.trading", "trading.clock",
  /* LeekFund 线（契约 §2，2026-12-16）：能力名镜像随引擎扩到 26；贯通前无 provider 声明 → fail-closed。 */
  "fund.search", "fund.nav.latest", "fund.nav.history", "fund.estimate",
  "fund.ranking", "fund.profile", "fund.holdings",
  "sector.list", "sector.members", "sector.flow",
  "market.breadth", "instrument.flow", "disclosure.list"];
const SNAPSHOT_SECTIONS = ["market", "watch", "detail", "sparks", "rail", "calendar", "news", "alerts", "macro", "settings", "diagnostics",
  /* LeekFund 线（契约 §3，LK-07，2026-12-16）：M1 接 funds / fundDetail / dataCenter；
   * M2 接 portfolio（本地账本域，不触引擎查询）；A7 接 sectors / sectorDetail（板块域，源 sina-boards）。
   * heatmap 仍不接（视图未就绪）。 */
  "funds", "fundDetail", "dataCenter", "portfolio", "sectors", "sectorDetail"];
const SECTION_ALIASES = { overview: "market", watchlist: "watch", quotes: "detail" };   // 旧分节名 → 规范名
const PERIODS = ["intraday", "1d", "1w", "1M"];                 // 周期条
const ALL_PERIODS = ["intraday", "1h", "4h", "1d", "1w", "1M", "obs"];
const INTRADAY_RANGES = ["1h", "4h", "1d"];
const KLINE_PERIODS = ["1d", "1w", "1M"];
const INDICATOR_NAMES = ["ma", "ema", "boll", "macd", "rsi", "kdj"];
const ALERT_TYPES = ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low",
  "calendar_before", "trading_clock"];
const REFRESH_SCOPES = ["market", "watch", "detail", "calendar", "news", "rail", "macro",
  "funds", "dataCenter", "sectors"];   // LeekFund 线（契约 §4 refresh 扩 scope；A7 +sectors）；dataCenter 带 list 参数校验
/* disclosure.list 子列表冻结枚举（契约 §2；引擎 core/00 与 services/09 同表镜像）。 */
const DC_LISTS = ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"];
/* 场外基金身份 = fund:CN:<6位数字>（契约 LK-02/LK-04 冻结形态；与引擎 core/08 MKT_FUND_ID_RE 同表镜像）。 */
const FUND_ID_RE = /^fund:CN:[0-9]{6}$/;
/* 板块身份 = sector:SINA:<nodeId>（A7；引擎 services/08 SVC_SEC_ID_RE 同表镜像；taxonomy 唯一在册 SINA）。 */
const SECTOR_ID_RE = /^sector:SINA:[A-Za-z0-9._-]{1,32}$/;
/* funds 分节排序枚举（契约 §3 funds 行）；estimate_* / amount_desc / profit_desc 的排序键本期缺席
 * （估值源 BLOCKED、账本未接线），按「null 排末」退化为自选存储序。 */
const FUNDS_SORTS = ["manual", "nav_date", "estimate_change_desc", "estimate_change_asc", "amount_desc", "profit_desc", "name"];
/* fundDetail 的 NAV 历史窗枚举（契约 §3 range?≤3年；A7 起 fund.nav.history 准入，映射 from/to 调引擎）。 */
const FUND_NAV_RANGES = ["1m", "3m", "6m", "1y", "2y", "3y"];
/* range → 历史窗天数（A7：fundDetail history 块的 from/to 换算；3y=1095 天 ≤ 服务层 3 年裁决线）。 */
const FUND_NAV_RANGE_DAYS = { "1m": 30, "3m": 91, "6m": 182, "1y": 365, "2y": 730, "3y": 1095 };
/* sectors 分节排序枚举（契约 §3；flow_desc 无在册流数据源不接）；引擎 sector.list 参数无 sort——
 * 排序在投影层做（对全量 ≤100 行排序后再 offset/limit 切片）。 */
const SECTORS_SORTS = ["default", "change_desc"];
const FUND_DETAIL_TABS = ["overview", "holdings", "profile"];
const PROBE_CAPABILITIES = ["quote.latest", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed",
  "news.search", "macro.series", "fundamental.snapshot"];
const PROBE_COOLDOWN_MS = 60000;   // probe 用户显式冷却：冷却内 rate_limit
const VIEW_REPORT_STALE_MS = 32000;   // 续报周期 30 秒＋2 秒抖动余量：超过即视为无续报，需求降后台
const SPARK_TTL_MS = 5 * 60 * 1000;   // 迷你趋势取数节流（契约 §3.4）
const SPARK_FETCH_PER_CALL = 8;       // 单次 sparks 分节最多取数的资产数，其余回 skipped
const IMPORT_TOKEN_TTL_MS = 5 * 60 * 1000;
/* LeekFund 账本域（契约 LK-09/§4/§5，M2）：<dataPath>/market-v4/portfolio-v1.json 本地账本。
 * 写路径唯一＝挂载动作；schema raxbox.market.portfolio/1 的裁决器在引擎 core/10-ledger（经 90-exports
 * core.ledger 用同一份实现，不另抄）。账本文件与 config 同目录同风格（不追 0600），但与凭据互斥：
 * 账本文件、投影、日志、诊断一律无凭据。 */
const MARKET_PORTFOLIO_DIR = "market-v4";
const MARKET_PORTFOLIO_FILE = "portfolio-v1.json";
const MARKET_PORTFOLIO_LOCK = "portfolio-v1.json.lock";
const MARKET_PORTFOLIO_BAK = "portfolio-v1.json.bak";
const PORTFOLIO_TOKEN_TTL_MS = 5 * 60 * 1000;        // 预览令牌 TTL（契约 §4：5 分钟）
const PORTFOLIO_IMPORT_MAX_BYTES = 256 * 1024;       // 导入文本上限（契约 §4）
const PORTFOLIO_TX_MAX = 10000;                      // 单组合流水上限（契约 §5；引擎回放同判）
const PORTFOLIO_NAME_RE = /^[\p{Script=Han}A-Za-z0-9 _-]{1,24}$/u;   // 组合名（同组名校验风格，1–24）
/* 账本 CSV 列映射（表头 → 交易字段；契约 §5：列序不猜，按表头名取列）。 */
const PORTFOLIO_CSV_FIELDS = ["id", "portfolioId", "instrumentId", "type", "status", "tradeDate", "effectiveDate",
  "confirmedAt", "quantityDecimal", "unitPriceDecimal", "grossDecimal", "feeDecimal", "currency",
  "fxRateDecimal", "fxDate", "fxSource", "note", "externalId", "supersedesId", "createdAt"];
const CALENDAR_MAX_DAYS = 62;
const DAY_MS = 24 * 3600 * 1000;
/* 资讯外链白名单：只有 https 且主机在表内的 url 才以 safeUrl 下发（其余条目只出文本、不出链接）。 */
const SAFE_URL_HOSTS = ["www.federalreserve.gov", "federalreserve.gov", "news.10jqka.com.cn"];   /* 同花顺快讯的 encoded_url（官方文档示例主机） */
const OFFICIAL_NEWS_PROVIDERS = ["fednews"];

/* 准入登记镜像（模块关闭时不 require 引擎，设置页与状态文件靠这份镜像；引擎已加载后以引擎导出为准）。
 * 与 market-engine.cjs 导出的 PROVIDER_ADMISSION / PROVIDER_DEFAULTS 同源，一致性由挂载用例锁定。
 * 列：id、准入、凭据模式（none｜optional｜required）、缺省是否启用、中文名、英文名。
 * 显示名与浮层 05 分片的 ZU_MKT_SOURCES 同文（同一个源在 ⚙ 面板与工作区里叫同一个名字）。 */
const PROVIDER_MIRROR = Object.freeze([
  ["sina", "APPROVED", "none", true, "新浪财经", "Sina Finance"],
  ["tencent", "APPROVED", "none", true, "腾讯财经", "Tencent Quotes"],
  ["eastmoney", "APPROVED", "none", true, "东方财富", "Eastmoney"],
  ["coingecko", "APPROVED", "optional", true, "CoinGecko", "CoinGecko"],
  ["coinbase", "APPROVED", "none", true, "Coinbase", "Coinbase"],
  ["frankfurter", "APPROVED", "none", true, "Frankfurter 汇率", "Frankfurter FX"],
  ["ustreasury", "APPROVED", "none", true, "美国财政部", "U.S. Treasury"],
  ["fred", "APPROVED", "optional", true, "圣路易斯联储 FRED", "FRED (St. Louis Fed)"],
  ["fednews", "APPROVED", "none", true, "美联储新闻稿", "Fed Press"],
  ["builtin-calendar", "APPROVED", "none", true, "内置央行日程", "Builtin central-bank calendar"],
  ["tickflow", "APPROVED", "required", false, "TickFlow", "TickFlow"],
  ["finnhub", "APPROVED", "required", false, "Finnhub", "Finnhub"],
  ["jin10", "APPROVED", "required", false, "金十数据", "Jin10"],   /* 2026-12-12 解禁：需 Token、默认关 */
  ["hithink", "APPROVED", "required", false, "同花顺金融数据", "Hithink Finance Data"],   /* 2026-12-12 接入：需 API Key、默认关 */
  ["tiantian", "APPROVED", "none", true, "天天基金", "Tiantian Fund"],   /* 2026-12-16 LeekFund 线：免 key；同日维护者决定默认开 */
  ["sina-boards", "APPROVED", "none", true, "新浪板块", "Sina Boards"],   /* 2026-12-16 P2 探测波：冒烟 PASS、host 无 robots；同日维护者决定默认开 */
  ["eastmoney-data", "APPROVED", "none", true, "东财数据中心", "Eastmoney Data"],   /* 2026-12-16 LeekFund 线：免 key；同日维护者决定默认开 */
  ["eastmoney-emdatah5", "APPROVED", "none", true, "东财牛熊风向标", "Eastmoney Bull-Bear"],   /* 2026-12-16 加固轮 P3：冒烟 PASS、host 无 robots（404）；同日维护者决定默认开 */
].map((row) => Object.freeze({ id: row[0], admission: row[1], credentialMode: row[2], defaultEnabled: row[3], zh: row[4], en: row[5] })));
const PROVIDER_IDS = Object.freeze(PROVIDER_MIRROR.map((p) => p.id));
const MIRROR_BY_ID = Object.create(null);
for (const p of PROVIDER_MIRROR) MIRROR_BY_ID[p.id] = p;

/* 首次启动（配置文件里没有 market_watchlist 键）的精选自选：8 项、高频黄金、三个内置组。
 * 键存在但结构非法 → 空自选（绝不静默换成预设覆盖用户数据）。与主进程域的同名预设逐项一致。 */
const PRESET_WATCHLIST = Object.freeze({
  items: Object.freeze(["commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI",
    "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10"]),
  highFreq: Object.freeze(["commodity:spot:XAUUSD"]),
  groups: Object.freeze([
    Object.freeze({ id: "indices", name: "指数", builtin: true }),
    Object.freeze({ id: "metals", name: "贵金属", builtin: true }),
    Object.freeze({ id: "crypto", name: "加密", builtin: true }),
  ]),
  memberships: Object.freeze({
    indices: Object.freeze(["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX"]),
    metals: Object.freeze(["commodity:spot:XAUUSD", "commodity:spot:XAGUSD"]),
    crypto: Object.freeze(["crypto:spot:BTCUSD"]),
  }),
});
/* 内置组的双语名（视图按 id 出名；用户改名后以 name 为准）。 */
const BUILTIN_GROUP_NAMES = Object.freeze({ indices: Object.freeze(["指数", "Indices"]), metals: Object.freeze(["贵金属", "Metals"]), crypto: Object.freeze(["加密", "Crypto"]) });

/* 市场页缺省序的精选置顶（契约 §3.1）；其余按目录序。 */
const FEATURED_IDS = Object.freeze([
  "commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001", "index:HKEX:HSI", "index:US:SPX", "index:US:NDX",
  "futures:NYMEX:CL:continuous", "fx:USD:JPY", "equity:US:NVDA", "equity:HKEX:0700", "etf:SSE:510300",
  "crypto:spot:BTCUSD", "crypto:spot:ETHUSD", "macro:US:DGS10", "macro:US:DTWEXBGS",
]);
const GROUP_ORDER = Object.freeze(["index", "equity", "etf", "sector", "commodity", "futures", "fx", "crypto", "macro"]);
/* 国债收益率曲线期限（契约 §3.9）：财政部 1.5 Month 列未登记资产，不入曲线。 */
const CURVE_TENORS = Object.freeze([
  ["1M", 1, "macro:US:UST1M"], ["2M", 2, "macro:US:UST2M"], ["3M", 3, "macro:US:UST3M"], ["6M", 6, "macro:US:UST6M"],
  ["1Y", 12, "macro:US:UST1Y"], ["2Y", 24, "macro:US:DGS2"], ["3Y", 36, "macro:US:UST3Y"], ["5Y", 60, "macro:US:UST5Y"],
  ["7Y", 84, "macro:US:UST7Y"], ["10Y", 120, "macro:US:DGS10"], ["20Y", 240, "macro:US:UST20Y"], ["30Y", 360, "macro:US:DGS30"],
]);

/* 芯片 / 预警接管的显示名投影（展示层摘录；短名 ≤4 汉字）。未列出的品种取目录名，不猜短名。 */
const ASSET_LABELS = {
  "commodity:spot:XAUUSD": { zh: "现货黄金", short: "金", symbol: "XAUUSD", decimals: 2 },   // v671 芯片短名对齐参考样式（金 3,669.70 ▲0.25%）；银/铂/钯随批单字
  "commodity:spot:XAGUSD": { zh: "现货白银", short: "银", symbol: "XAGUSD", decimals: 2 },
  "commodity:spot:XPTUSD": { zh: "现货铂金", short: "铂", symbol: "XPTUSD", decimals: 2 },
  "commodity:spot:XPDUSD": { zh: "现货钯金", short: "钯", symbol: "XPDUSD", decimals: 2 },
  "futures:NYMEX:CL:continuous": { zh: "WTI原油", short: "原油", symbol: "CL", decimals: 2 },
  "futures:ICE:BRN:continuous": { zh: "布伦特原油", short: "布油", symbol: "BRN", decimals: 2 },
  "futures:NYMEX:NG:continuous": { zh: "天然气", short: "气", symbol: "NG", decimals: 3 },
  "futures:COMEX:HG:continuous": { zh: "美铜", short: "美铜", symbol: "HG", decimals: 2 },
  "fx:USD:JPY": { zh: "美元/日元", short: "美日", symbol: "USDJPY", decimals: 2 },
  "fx:USD:CNH": { zh: "美元/离岸人民币", short: "美离", symbol: "USDCNH", decimals: 4 },
  "fx:EUR:USD": { zh: "欧元/美元", short: "欧美", symbol: "EURUSD", decimals: 4 },
  "index:SSE:000001": { zh: "上证指数", short: "上证", symbol: "SH000001", decimals: 2 },
  "index:SZSE:399001": { zh: "深证成指", short: "深成", symbol: "SZ399001", decimals: 2 },
  "index:SZSE:399006": { zh: "创业板指", short: "创指", symbol: "SZ399006", decimals: 2 },
  "index:CSI:000300": { zh: "沪深300", short: "沪深", symbol: "CSI000300", decimals: 2 },
  "index:HKEX:HSI": { zh: "恒生指数", short: "恒指", symbol: "HSI", decimals: 2 },
  "index:HKEX:HSTECH": { zh: "恒生科技", short: "恒科", symbol: "HSTECH", decimals: 2 },
  "index:HKEX:HSCEI": { zh: "国企指数", short: "国企", symbol: "HSCEI", decimals: 2 },
  "index:CSI:000905": { zh: "中证500", short: "中证", symbol: "CSI000905", decimals: 2 },
  "index:SSE:000688": { zh: "科创50", short: "科创", symbol: "SH000688", decimals: 2 },
  "index:JP:N225": { zh: "日经225", short: "日经", symbol: "N225", decimals: 2 },
  "index:US:DJI": { zh: "道琼斯", short: "道指", symbol: "DJI", decimals: 2 },
  "index:US:SPX": { zh: "标普500", short: "标普", symbol: "SPX", decimals: 2 },
  "index:US:NDX": { zh: "纳斯达克100", short: "纳指", symbol: "NDX", decimals: 2 },
  "crypto:spot:BTCUSD": { zh: "比特币", short: "比特币", symbol: "BTCUSD", decimals: 0 },
  "crypto:spot:ETHUSD": { zh: "以太坊", short: "以太坊", symbol: "ETHUSD", decimals: 2 },
};
function assetLabel(instrumentId, ins) {
  const hit = ASSET_LABELS[instrumentId];
  if (hit) return hit;
  const symbol = (ins && typeof ins.symbol === "string" && ins.symbol) || String(instrumentId || "").split(":").pop() || "";
  const zh = ins && ins.name && typeof ins.name.zh ? String(ins.name.zh) : symbol;
  const decimals = ins && Number.isInteger(ins.precision) ? Math.min(Math.max(ins.precision, 0), 4) : 2;
  return { zh, short: zh.slice(0, 4), symbol: symbol.slice(0, 6), decimals };
}

function defaultRuntimeDir() {
  return process.env.ZUSAGE_PLUGIN_RUNTIME || path.join(os.homedir(), ".zcode", "zcode-token-usage-statusbar");
}
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/* 引擎对运行环境的结论（本进程内不会变，重试只会得到同一结果）——不是启动故障：不记 engine_start_failed、
 * 不打 error 日志，落下之后其余触发源也不再重走启动。endpoint-too-long＝数据目录与短目录回退都放不下端点（§3.8 第 3 步）；
 * platform-unsupported＝旧引擎产物的平台门（2026-12-15 起引擎在 win32 上同样运行、不再给出这个原因，留着是为配旧产物时
 * 不把它当故障）。其余失败原因（目录不可用 / 选举耗尽 / listen 失败…）可能随环境变化，照常每次触发都重试并计数。 */
const ENGINE_VERDICT_REASONS = Object.freeze({ "platform-unsupported": true, "endpoint-too-long": true });

/* 同目录临时文件 + rename 原子替换。写出与 rename 任一失败都清掉自己那份临时文件再原样抛（与主进程域
 * zuMarketWriteAtomic 同款）：写入失败的半片（磁盘满）和 rename 被拒（Windows 只读属性、杀软 / 索引器
 * 瞬时占用）都不留在运行目录里。 */
function atomicWriteText(dir, name, text) {
  const dst = path.join(dir, name);
  const tmp = path.join(dir, "." + name + ".tmp." + process.pid + "." + Date.now());
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, dst);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

/* ---------- 配置锁（契约 B；与主进程域的行为由 tests/helpers/market-config-lock-contract.cjs 的同一组用例描述）----------
 * 独占创建（wx）、内容 JSON {pid, token, createdAt}（token=8 字节随机 hex）、不可重入；取不到回 busy，fn 抛错也放锁。
 * 残留回收要证明无活动持有者：mtime 超 staleMs **且**（锁内 pid 已死——ESRCH 算死、EPERM 算活；或租约超
 * leaseMs——有 createdAt 按 createdAt 算，旧格式退回 mtime 年龄）才删除重试；pid 活且租约未超 → 继续等
 * （慢事务不被活持有者抢）；删除前仍双 stat 核 inode。释放只删自己的锁：读回 token 与自己一致才 unlink。 */
function marketPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return Boolean(e && e.code === "EPERM"); }
}
function readMarketLockOwner(lockPath) {
  let v;
  try { v = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch { return null; }
  if (typeof v === "number") return { pid: v };   // 旧格式：内容恰是 pid 十进制文本
  return v && typeof v === "object" ? { pid: v.pid, token: v.token, createdAt: v.createdAt } : null;
}
async function withMarketConfigLock(dir, fn, opts) {
  return withMarketFileLock(dir, MARKET_LOCK_FILE, fn, opts);
}
/* 锁协议（与 config 锁同一组行为，LK-09：portfolio-v1.json.lock 复用）：独占创建（wx）、内容
 * JSON {pid, token, createdAt}、不可重入；取不到回 busy；残留回收要证明无活动持有者
 * （mtime 超 staleMs 且 pid 已死或租约超 leaseMs）＋删除前双 stat 核 inode；释放只删自己的锁。 */
async function withMarketFileLock(dir, lockFile, fn, opts) {
  const o = opts || {};
  const waitMs = o.waitMs === undefined ? 2000 : o.waitMs;
  const staleMs = o.staleMs === undefined ? 10000 : o.staleMs;
  const leaseMs = o.leaseMs === undefined ? 60000 : o.leaseMs;
  const retryMs = o.retryMs === undefined ? 25 : o.retryMs;
  const lockPath = path.join(dir, lockFile);
  fs.mkdirSync(dir, { recursive: true });   // 运行目录可能还没建（全新安装）：与主进程侧同口径
  const deadline = Date.now() + waitMs;
  const token = randomBytes(8).toString("hex");
  let fd = null;
  for (;;) {
    try {
      fd = fs.openSync(lockPath, "wx");
      break;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;   // 目录不存在等真实错误原样抛
      try {
        const st = fs.statSync(lockPath);
        const age = Date.now() - st.mtimeMs;
        if (age > staleMs) {
          const owner = readMarketLockOwner(lockPath);
          const pid = owner && Number.isSafeInteger(owner.pid) ? owner.pid : null;
          const holderDead = pid !== null && !marketPidAlive(pid);
          const leaseAge = owner && Number.isFinite(owner.createdAt) ? Date.now() - owner.createdAt : age;
          if (holderDead || leaseAge > leaseMs) {
            /* stat 与 unlink 之间可能被别的写入方换新，删之前按 inode 再核一次，不删别人的新锁 */
            try { const st2 = fs.statSync(lockPath); if (st2.ino === st.ino && st2.dev === st.dev) fs.unlinkSync(lockPath); } catch { /* 对方刚删或换新：继续重试 */ }
          }
        }
      } catch { /* 锁刚被删：继续重试 */ }
      if (Date.now() >= deadline) return { ok: false, error: { code: "busy" } };
      await sleepMs(retryMs);
    }
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), "utf8");
  } catch (e) {
    /* 建好了却写不进（ENOSPC 等）：先关句柄再撤掉自己刚 wx 建出的这把再原样抛——0 字节空锁
     * 读不出 pid 与租约，残留要等满 leaseMs 才能回收，期间所有写入方全 busy（镜像主进程侧的 catch-unlink）。 */
    try { fs.closeSync(fd); } catch { /* ignore */ }   // 先关再删：Windows 上打开的句柄会挡删除
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    throw e;
  }
  try {
    return { ok: true, value: await fn() };
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }   // 先关再删：Windows 上打开的句柄会挡删除
    try {
      const owner = readMarketLockOwner(lockPath);
      if (owner && owner.token === token) fs.unlinkSync(lockPath);   // 只放自己的锁：token 不一致说明锁已易主
    } catch { /* 外部已删：放锁不抛 */ }
  }
}

/* 读出原始文件：{ raw, exists, corrupt }。raw 是解析出的 JSON 值（非对象也算），读不到为 null；
 * corrupt 只指「文件存在但 JSON 解析失败」。 */
function readRawMarketConfigFile(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, MARKET_CONFIG_FILE), "utf8");
  } catch {
    return { raw: null, exists: false, corrupt: false };
  }
  try {
    return { raw: JSON.parse(text.replace(/^\uFEFF/, "")), exists: true, corrupt: false };   // 与主进程域同款：先去掉开头的 U+FEFF
  } catch {
    return { raw: null, exists: true, corrupt: true };
  }
}

/* 键序无关的序列化，只用于「配置内容变没变」的比较：写回的配置是「文件原有键序在前、归一键在后」，
 * 重读归一的结果键序固定——直接比字符串会把每次写后的监听重读都当成内容变了，重复应用一遍。 */
function stableKeyStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableKeyStringify).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stableKeyStringify(v[k])).join(",") + "}";
}

/* ---------- 配置归一（纯函数，导出供测试与跨层用例；契约 B §8.1）----------
 * 与主进程域 zuMarketNormalizeConfig 同口径（由 tests/market-settings-roundtrip.test.cjs 对撞）：
 * version 不是 4 → 整份默认；单键非法只回该键默认并记诊断，其余键不受影响；未知顶层键不回显（写入方写回时保留）。
 * 凭据不在这张表里：token 落独立凭据文件，任何文件不得出现 token。 */
function normalizeWatchlistValue(v, missing, diag) {
  if (missing) {
    return { version: 4, revision: 0, items: PRESET_WATCHLIST.items.slice(), highFreq: PRESET_WATCHLIST.highFreq.slice(),
      groups: PRESET_WATCHLIST.groups.map((g) => Object.assign({}, g)),
      memberships: Object.keys(PRESET_WATCHLIST.memberships).reduce((o, k) => { o[k] = PRESET_WATCHLIST.memberships[k].slice(); return o; }, {}) };
  }
  const empty = () => ({ version: 4, revision: 0, items: [], highFreq: [], groups: [], memberships: {} });
  if (!isPlainObject(v)) { diag("market_watchlist", "shape"); return empty(); }   // 键在但结构非法：空自选，绝不换成预设
  const items = [];
  const inItems = Object.create(null);
  if (Array.isArray(v.items)) {
    for (const it of v.items) {
      if (typeof it !== "string" || !ID_RE.test(it) || inItems[it]) continue;
      inItems[it] = true;
      items.push(it);
      if (items.length >= WATCHLIST_MAX) { diag("market_watchlist", "truncated-items"); break; }
    }
  } else if (v.items !== undefined && v.items !== null) diag("market_watchlist", "items");
  const highFreq = [];
  if (Array.isArray(v.highFreq)) {
    for (const it of v.highFreq) {
      if (typeof it !== "string" || !inItems[it] || highFreq.indexOf(it) >= 0) continue;   // 悬空的高频标记（不在自选里）丢弃
      highFreq.push(it);
      if (highFreq.length >= HIGH_FREQ_MAX) { diag("market_watchlist", "truncated-highFreq"); break; }
    }
  } else if (v.highFreq !== undefined && v.highFreq !== null) diag("market_watchlist", "highFreq");
  const groups = [];
  const groupIds = Object.create(null);
  if (Array.isArray(v.groups)) {
    for (const g of v.groups) {
      if (!isPlainObject(g)) continue;
      const gid = typeof g.id === "string" ? g.id : "";
      if (!GROUP_ID_RE.test(gid) || GROUP_RESERVED.indexOf(gid) >= 0 || groupIds[gid]) continue;
      const name = typeof g.name === "string" ? g.name.trim() : "";
      if (!name || name.length > 32) continue;
      const out = { id: gid, name };
      if (g.builtin === true) out.builtin = true;
      groups.push(out);
      groupIds[gid] = true;
      if (groups.length >= GROUPS_MAX) { diag("market_watchlist", "truncated-groups"); break; }
    }
  } else if (v.groups !== undefined && v.groups !== null) diag("market_watchlist", "groups");
  const memberships = {};
  if (isPlainObject(v.memberships)) {
    for (const gid of Object.keys(v.memberships)) {
      if (!groupIds[gid]) continue;   // 悬空的 memberships（组不存在）丢弃
      const arr = v.memberships[gid];
      const members = [];
      if (Array.isArray(arr)) {
        for (const it of arr) {
          if (typeof it !== "string" || !inItems[it] || members.indexOf(it) >= 0) continue;
          members.push(it);
        }
      }
      memberships[gid] = members;
    }
  }
  let revision = 0;
  if (v.revision !== undefined && v.revision !== null) {
    if (Number.isSafeInteger(v.revision) && v.revision >= 0) revision = v.revision;
    else diag("market_watchlist", "revision");
  }
  return { version: 4, revision, items, highFreq, groups, memberships };
}

function normalizeMarketConfig(values) {
  const raw = isPlainObject(values) ? values : {};
  const diagnostics = [];
  const diag = (key, issue) => { diagnostics.push({ key, issue }); };

  // 单键非法回默认并记诊断；market_enabled 非法按关闭（false 即默认），另记一条「按关闭处理」
  const boolKey = (key, dflt) => {
    const v = raw[key];
    if (v === undefined || v === null || v === "") return dflt;
    if (typeof v === "boolean") return v;
    diag(key, "type");
    return dflt;
  };
  let enabled = boolKey("market_enabled", false);
  if (raw.market_enabled !== undefined && raw.market_enabled !== null && raw.market_enabled !== "" && typeof raw.market_enabled !== "boolean") {
    diag("market_enabled", "treated-as-disabled");
  }

  const chipInstrument = (() => {
    const v = raw.market_chip_instrument;
    if (v === undefined || v === null || v === "") return "commodity:spot:XAUUSD";
    if (typeof v === "string" && ID_RE.test(v)) return v;
    diag("market_chip_instrument", "value");
    return "commodity:spot:XAUUSD";
  })();

  // 自选先归一（契约 §6：multi 的 <2 回退按归一后的 items 判，与主进程域镜像同口径）
  const watchlist = normalizeWatchlistValue(raw.market_watchlist, !hasOwn(raw, "market_watchlist"), diag);

  // 枚举 string：fixed/compact/detail/rotate/multi/hidden；events 是 V3 的已知降级档 → fixed 并记诊断；其余非法 → 缺省
  const chipMode = (() => {
    const v = raw.market_chip_mode;
    if (v === undefined || v === null || v === "") return "detail";
    if (typeof v !== "string") { diag("market_chip_mode", "type"); return "detail"; }
    if (CHIP_MODES.indexOf(v) >= 0) {
      // 契约 §6：multi 在自选 <2 时按 detail 生效（诊断计数；自选回增后需在设置页重选 multi）
      if (v === "multi" && watchlist.items.length < 2) { diag("market_chip_mode", "multi-fallback-detail"); return "detail"; }
      return v;
    }
    if (v === "events") { diag("market_chip_mode", "downgraded-fixed"); return "fixed"; }
    diag("market_chip_mode", "value");
    return "detail";
  })();

  // LF-101：chip 文案模板（string ≤120，缺省空=内置文案）。非 string / 超长 → 缺省空＋诊断；内容合法性（占位符白名单）在渲染时收口。
  const chipTemplate = (() => {
    const v = raw.market_chip_template;
    if (v === undefined || v === null || v === "") return "";
    if (typeof v !== "string") { diag("market_chip_template", "type"); return ""; }
    if (v.length > 120) { diag("market_chip_template", "length"); return ""; }
    return v;
  })();

  const privacyMode = boolKey("market_privacy_mode", false);   // 契约 §6：非法按 false；写路径＝portfolio.privacy.set 动作 / 主进程域
  // LF-104：chip 盈亏摘要开关（bool 缺省 false）。true+privacy on → 按 false 生效＋诊断（隐私门控 opt-in）。
  const portfolioSummary = (() => {
    const v = boolKey("market_chip_portfolio_summary", false);
    if (v === true && privacyMode === true) { diag("market_chip_portfolio_summary", "privacy-locked"); return false; }
    return v;
  })();

  const colorMode = (() => {
    const v = raw.market_color_mode;
    if (v === undefined || v === null || v === "") return "cn";
    if (typeof v === "string" && COLOR_MODES.indexOf(v) >= 0) return v;
    diag("market_color_mode", "value");
    return "cn";
  })();

  // 数值：范围钳 [30,120]
  const refreshBase = (() => {
    const v = raw.market_refresh_base_seconds;
    if (v === undefined || v === null || v === "") return 30;
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) { diag("market_refresh_base_seconds", "type"); return 30; }
    if (n < 30 || n > 120) { diag("market_refresh_base_seconds", "clamped"); return Math.min(120, Math.max(30, n)); }
    return n;
  })();

  // 数据源启用表：只认 15 条登记内的 id；缺失的 id 取缺省（免 key 且实测通过的源开，需凭据与 BLOCKED 的关）
  const providers = (() => {
    const out = {};
    for (const id of PROVIDER_IDS) out[id] = { enabled: MIRROR_BY_ID[id].defaultEnabled === true };
    const v = raw.market_providers;
    if (v === undefined || v === null || v === "") return out;
    if (!isPlainObject(v)) { diag("market_providers", "type"); return out; }
    for (const id of PROVIDER_IDS) {
      if (isPlainObject(v[id]) && typeof v[id].enabled === "boolean") out[id].enabled = v[id].enabled;
    }
    return out;
  })();

  // 逐源同意记录（ADR D27）：{源id:{admission,at}}，只记录「用户在哪个准入状态下显式开启了该源」；由写入方在启用源的
  // 同一次写事务里维护，页面不能直写。只认登记内 id；非法项忽略并记诊断。
  const consents = (() => {
    const out = {};
    const v = raw.market_provider_consents;
    if (v === undefined || v === null || v === "") return out;
    if (!isPlainObject(v)) { diag("market_provider_consents", "type"); return out; }
    for (const id of Object.keys(v)) {
      if (PROVIDER_IDS.indexOf(id) < 0) continue;   // 未知源忽略（与 providers 同口径）
      const rec = v[id];
      const ok = isPlainObject(rec) && typeof rec.admission === "string" && rec.admission.length >= 1 && rec.admission.length <= 16
        && typeof rec.at === "number" && Number.isFinite(rec.at) && rec.at > 0;
      if (!ok) { diag("market_provider_consents", "value:" + id); continue; }
      out[id] = { admission: rec.admission, at: rec.at };
    }
    return out;
  })();

  // 路由覆盖：能力名须在引擎 13 个能力内、数组 ≤8 个字符串；其余（未知能力键 / 形状不符的那一项）忽略
  const routes = (() => {
    const out = {};
    const v = raw.market_routes;
    if (v === undefined || v === null || v === "") return out;
    if (!isPlainObject(v)) { diag("market_routes", "type"); return out; }
    for (const cap of Object.keys(v)) {
      if (CAPABILITY_NAMES.indexOf(cap) < 0) continue;
      const arr = v[cap];
      if (!Array.isArray(arr) || arr.length > 8 || arr.some((x) => typeof x !== "string")) {
        diag("market_routes", "value:" + cap);   // 非数组，或数组里有非字符串：该能力键整键忽略（契约 §8.1），不猜测意图
        continue;
      }
      out[cap] = arr.slice();
    }
    return out;
  })();

  // 自定义资产：数组 ≤100，元素为对象（逐条形态由引擎 mktRegisterCustomInstruments 在应用时裁决，非法条目丢弃并计数）
  const customInstruments = (() => {
    const v = raw.market_instruments_custom;
    if (v === undefined || v === null || v === "") return [];
    if (!Array.isArray(v)) { diag("market_instruments_custom", "type"); return []; }
    const out = v.filter((x) => isPlainObject(x)).slice(0, CUSTOM_INSTRUMENTS_MAX);
    if (out.length !== v.length) diag("market_instruments_custom", "dropped");
    return out;
  })();

  // 预警设置与规则：规则逐条形态由预警引擎 normRule 在应用时裁决
  const alerts = (() => {
    const dflt = { enabled: false, quietStart: "23:00", quietEnd: "06:00", defaultCooldownMin: 15, petNotifyEnabled: false, rules: [] };
    const v = raw.market_alerts;
    if (v === undefined || v === null || v === "") return dflt;
    if (!isPlainObject(v)) { diag("market_alerts", "type"); return dflt; }
    const hm = (key, dfltHm) => (typeof v[key] === "string" && HM_RE.test(v[key]) ? v[key] : dfltHm);
    let cooldown = 15;
    if (v.defaultCooldownMin !== undefined && v.defaultCooldownMin !== null) {
      if (Number.isSafeInteger(v.defaultCooldownMin) && v.defaultCooldownMin >= 1 && v.defaultCooldownMin <= 1440) cooldown = v.defaultCooldownMin;
      else diag("market_alerts", "defaultCooldownMin");
    }
    const rules = Array.isArray(v.rules) ? v.rules.filter((r) => isPlainObject(r)).slice(0, ALERT_RULES_MAX) : [];
    if (Array.isArray(v.rules) && rules.length !== v.rules.length) diag("market_alerts", "rules");
    if (v.petNotifyEnabled === true) diag("market_alerts", "petNotify-ignored");   // 通道未接通：不保留「开了却不生效」的状态
    return { enabled: v.enabled === true, quietStart: hm("quietStart", "23:00"), quietEnd: hm("quietEnd", "06:00"),
      defaultCooldownMin: cooldown, petNotifyEnabled: false, rules };
  })();

  // 书签：只存标识符与链接（不持久化正文）；非法项忽略
  const bookmarks = (() => {
    const dflt = { news: [], events: [] };
    const v = raw.market_bookmarks;
    if (v === undefined || v === null || v === "") return dflt;
    if (!isPlainObject(v)) { diag("market_bookmarks", "type"); return dflt; }
    const news = [];
    if (Array.isArray(v.news)) {
      for (const b of v.news) {
        if (!isPlainObject(b) || typeof b.id !== "string" || !b.id || b.id.length > 160 || typeof b.providerId !== "string" || !PROVIDER_ID_RE.test(b.providerId)) continue;
        const row = { id: b.id, providerId: b.providerId, at: typeof b.at === "number" && Number.isFinite(b.at) ? b.at : 0 };
        if (typeof b.url === "string" && b.url.length <= 512) row.url = b.url;
        news.push(row);
        if (news.length >= BOOKMARKS_MAX) break;
      }
    }
    const events = [];
    if (Array.isArray(v.events)) {
      for (const b of v.events) {
        if (!isPlainObject(b) || typeof b.id !== "string" || !b.id || b.id.length > 160) continue;
        events.push({ id: b.id, at: typeof b.at === "number" && Number.isFinite(b.at) ? b.at : 0 });
        if (events.length >= BOOKMARKS_MAX) break;
      }
    }
    return { news, events };
  })();

  // 组合域导航键（契约 §6，M2）：enabled＝存在组合自动派生（挂载在 create/remove 后维护），
  // 外部写不开放——非法形态整键按默认，不记诊断噪音（与「未知键保留」通道兼容：归一结果不含它时写入方保留原键）。
  const portfolioKey = (() => {
    const v = raw.market_portfolio;
    if (v === undefined || v === null || v === "") return { enabled: false, lastPortfolioId: null };
    if (!isPlainObject(v)) { diag("market_portfolio", "type"); return { enabled: false, lastPortfolioId: null }; }
    return {
      enabled: v.enabled === true,
      lastPortfolioId: typeof v.lastPortfolioId === "string" && v.lastPortfolioId ? v.lastPortfolioId : null,
    };
  })();

  return {
    cfg: {
      schema: SCHEMA_CONFIG,
      version: MARKET_CONFIG_VERSION,
      market_enabled: enabled,
      market_nav_enabled: boolKey("market_nav_enabled", true),
      market_chip_enabled: boolKey("market_chip_enabled", true),
      market_chip_instrument: chipInstrument,
      market_chip_mode: chipMode,
      market_chip_template: chipTemplate,
      market_chip_portfolio_summary: portfolioSummary,
      market_color_mode: colorMode,
      market_privacy_mode: privacyMode,   // 契约 §6：非法按 false；写路径＝portfolio.privacy.set 动作 / 主进程域（M1 只读）
      market_refresh_base_seconds: refreshBase,
      market_providers: providers,
      market_provider_consents: consents,
      market_routes: routes,
      market_instruments_custom: customInstruments,
      market_watchlist: watchlist,
      market_alerts: alerts,
      market_bookmarks: bookmarks,
      market_portfolio: portfolioKey,
    },
    diagnostics,
  };
}

/* 文件原始值 → 归一化配置。文件缺失 / 非对象 / version 不是 4 → 整份默认 + 诊断；否则逐键归一。 */
function marketConfigFromRaw(raw) {
  const dflt = normalizeMarketConfig({}).cfg;
  if (!isPlainObject(raw)) return { cfg: dflt, diagnostics: [] };
  if (raw.version !== MARKET_CONFIG_VERSION) return { cfg: dflt, diagnostics: [{ key: "version", issue: "unsupported" }] };
  return normalizeMarketConfig(raw);
}

/* 导出面（跨层用例用）：config 是归一化后的完整配置对象（原生类型）。 */
function readMarketConfigFile(dir) {
  const file = readRawMarketConfigFile(dir);
  const norm = marketConfigFromRaw(file.corrupt ? null : file.raw);
  return { config: norm.cfg, exists: file.exists, corrupt: file.corrupt, diagnostics: norm.diagnostics };
}

/* 坏文件改名留证：目标名已占用就往后挪 1 毫秒（rename 会静默覆盖，同一毫秒的两份留证不能丢掉前一份）。 */
function renameCorruptConfig(dir) {
  let ts = Date.now();
  while (fs.existsSync(path.join(dir, MARKET_CONFIG_FILE + ".corrupt-" + ts))) ts += 1;
  fs.renameSync(path.join(dir, MARKET_CONFIG_FILE), path.join(dir, MARKET_CONFIG_FILE + ".corrupt-" + ts));
}
/* 锁内「读 → mutator 原地改 → 归一 → 原子写」；fn 抛错原样抛出（锁照放）。发现坏文件先改名留证再写
 * （不许默默覆盖）。文件里本版本不认识的顶层键原样保留（与主进程域同口径）。 */
async function writeMarketConfigFile(dir, mutator) {
  const r = await withMarketConfigLock(dir, () => {
    const file = readRawMarketConfigFile(dir);
    const cur = marketConfigFromRaw(file.corrupt ? null : file.raw).cfg;
    mutator(cur);
    // 归一化兜一道：mutator 塞进的值转回归一形态、version/schema 由本函数补回。用展开拷原始对象：__proto__ 只会落成自有数据键
    const rawOk = !file.corrupt && isPlainObject(file.raw) && file.raw.version === MARKET_CONFIG_VERSION;
    const next = Object.assign(rawOk ? { ...file.raw } : {}, normalizeMarketConfig(cur).cfg);
    if (file.corrupt) {
      try { renameCorruptConfig(dir); } catch { /* 改不了名也要写 */ }
    }
    atomicWriteText(dir, MARKET_CONFIG_FILE, JSON.stringify(next));
    return next;
  });
  return r.ok ? { ok: true, config: r.value } : r;
}

/* 权限判定的平台分支（纯函数，导出供两分支直测）：Node 的 win32 chmod 只影响写位、可写文件
 * st.mode ≈ 0o666，「(mode & 0o777) === 0o600」在 Windows 恒不成立 → 曾让凭据写入在 Windows 必败。
 * POSIX 保持 0600 相等断言；win32 只要求写位（视为可读），0600 的创建意图仍在写路径保留。 */
const CRED_WIN = process.platform === "win32";
function credentialModeOk(mode, isWin) {
  if (typeof mode !== "number") return false;
  return isWin ? (mode & 0o200) !== 0 : (mode & 0o777) === 0o600;
}

/* ---------- 芯片文案（纯函数） ---------- */
function formatPrice(value, decimals) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  let s = Number(value).toFixed(decimals);
  if (s.length > 12) {
    // 超 12 字符按 K/M 缩写，整数位从长数字换成短单位
    const abs = Math.abs(Number(value));
    if (abs >= 1e9) s = (Number(value) / 1e9).toFixed(2) + "B";
    else if (abs >= 1e6) s = (Number(value) / 1e6).toFixed(2) + "M";
    else if (abs >= 1e3) s = (Number(value) / 1e3).toFixed(2) + "K";
  }
  // 千分位（只处理整数部分；缩写后缀字母不分组）
  const m = s.match(/^(-?)(\d+)(\..*)?$/);
  if (m) {
    const grouped = m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    s = m[1] + grouped + (m[3] || "");
  }
  return s;
}
function formatPct(changePercent) {
  if (changePercent === null || changePercent === undefined || !Number.isFinite(Number(changePercent))) return "";
  const v = Number(changePercent);
  const sign = v > 0 ? "+" : "";
  const s = sign + v.toFixed(2) + "%";
  return s.length > 7 ? sign + v.toFixed(1) + "%" : s;   // 涨跌段固定 ≤7 单元（含正负号与 %）
}

/* LF-104：盈亏摘要前缀文案（纯函数，导出供测试）——「资产 ¥x.x x.x%」。
 * money/realized 为基准币（CNY）十进制串：资产＝持仓成本合计（市值口径未冻结，不造估值）；
 * 百分比＝已实现盈亏÷成本，仅在 money>0 且 realized 可解析时出现（一位小数、带符号）。
 * money 非法/负 → null（前缀整体缺席，不冒充 0）。 */
function chipPortfolioPrefixText(money, realized, zh) {
  if (money == null || money === "") return null;   // null/缺值不冒充 0（Number(null)=0 陷阱）
  const costN = typeof money === "number" ? money : Number(money);
  if (!Number.isFinite(costN) || costN < 0) return null;
  let pct = "";
  if (costN > 0 && typeof realized === "string" && realized !== "") {
    const rN = Number(realized);
    if (Number.isFinite(rN)) {
      const v = (rN / costN) * 100;
      pct = " " + (v > 0 ? "+" : "") + v.toFixed(1) + "%";
    }
  }
  return (zh ? "资产 " : "Assets ") + "¥" + formatPrice(costN, 1) + pct;
}

/* LF-101：chip 模板占位符白名单——只有这六个名字会被替换为纯文本值；其余 {...} 片段整段删除（不执行、不显示）。
 * 模板只产纯文本，绝无求值路径；渲染结果仍走 40 上限截断与 takeover 优先级（takeover 是整条载荷替换，本函数不管）。 */
const CHIP_TEMPLATE_FIELDS = Object.freeze(["name", "code", "symbol", "price", "change", "changePercent"]);
function renderChipTemplate(tpl, fields) {
  if (typeof tpl !== "string" || !tpl || !fields) return null;
  return tpl.replace(/\{[^{}]*\}/g, (m) => {
    const k = m.slice(1, -1);
    return CHIP_TEMPLATE_FIELDS.indexOf(k) >= 0 && fields[k] != null ? String(fields[k]) : "";
  });
}
/* 模板字段值（纯文本）：name=目录中文名（缺失回退 symbol；模板作者要短名用 {symbol}）；code=资产 id 末段；
 * change 缺失为「—」；changePercent 缺失为空串。 */
function chipTemplateFields(instrumentId, label, q, zh) {
  const price = q ? q.price : null;
  return {
    name: label.zh || label.symbol,
    code: String(instrumentId || "").split(":").pop() || "",
    symbol: label.symbol,
    price: formatPrice(price, label.decimals),
    change: q && q.change !== null && q.change !== undefined ? formatPrice(q.change, label.decimals) : "—",
    changePercent: formatPct(q ? q.changePercent : null),
  };
}

/* multi 档（LK-12）：自选前 3 只静态拼接——「名 价 ▲x.x% · 名 价 ▼x.x% · 名 价」（涨跌箭头仅在涨跌可得且非零时出现，
 * 平盘/缺失只有名 价）；tooltip＝逐行完整 3 只＋「+N 更多」（N=自选数−3，N>0 才有）。rows 由调用方按自选序备好
 * （highFreq 优先），本函数零定时器（multi 是静态拼接，不新增任何轮询）。模板（LF-101）对每只独立渲染后仍以
 * 「 · 」拼接；盈亏摘要前缀（LF-104）同样生效；40/200 上限截断照旧。 */
function buildChipMultiText(opts, zh) {
  const rows = Array.isArray(opts.rows) ? opts.rows : [];
  const tpl = typeof opts.template === "string" ? opts.template : "";
  const prefix = typeof opts.prefix === "string" ? opts.prefix : "";
  const parts = [];
  const tipLines = [];
  for (const row of rows) {
    if (!row || typeof row.instrumentId !== "string" || !row.instrumentId) continue;
    const label = row.label || assetLabel(row.instrumentId, null);
    const result = row.result || null;
    const q = result && result.data && typeof result.data === "object" ? result.data : null;
    const rowStale = Boolean(result && result.error);
    const staleMark = rowStale ? (zh ? " (旧)" : " (old)") : "";
    const p = formatPrice(q ? q.price : null, label.decimals);
    const pctv = q && q.changePercent !== null && q.changePercent !== undefined && Number.isFinite(Number(q.changePercent)) ? Number(q.changePercent) : null;
    const pctTip = pctv != null ? " " + formatPct(pctv) : "";
    const rendered = tpl ? renderChipTemplate(tpl, chipTemplateFields(row.instrumentId, label, q, zh)) : null;
    if (rendered != null && rendered.trim()) parts.push(rendered + staleMark);
    else {
      const name = zh ? label.short.slice(0, 4) : label.symbol.slice(0, 6);
      const arrow = pctv == null || pctv === 0 ? "" : " " + (pctv > 0 ? "▲" : "▼") + Math.abs(pctv).toFixed(1) + "%";
      parts.push(`${name} ${p}${arrow}${staleMark}`);
    }
    tipLines.push(`${label.zh} ${p}${pctTip}${staleMark}`);
  }
  let text = parts.join(" · ");
  if (prefix && text) text = prefix + " " + text;
  if (text.length > CHIP_TEXT_MAX) text = text.slice(0, CHIP_TEXT_MAX);   // 40 上限照旧
  const more = (Number.isInteger(opts.watchCount) && opts.watchCount >= 0 ? opts.watchCount : rows.length) - 3;   // N=自选数−3
  if (more > 0) tipLines.push(zh ? `+${more} 更多` : `+${more} more`);
  let tooltip = tipLines.join("\n");
  if (tooltip.length > CHIP_TIP_MAX) tooltip = tooltip.slice(0, CHIP_TIP_MAX);
  return { text, tooltip };
}

/* 芯片 text/tooltip（text ≤40、tooltip ≤200，超限逐级裁剪后强制截断）。
 * quote = quote.latest 形态的结果 {data, source, timing, quality, error}；error 变体在无数据且 error 非空时生效。
 * label＝{zh, short, symbol, decimals}（assetLabel 的产物；调用方给，纯函数自己不查目录）。
 * multi 档走 buildChipMultiText（rows 由调用方备好）；template（LF-101）非空时整体替换内置文案；
 * prefix（LF-104 盈亏摘要）非空时前缀拼接——两者都发生在 40 截断之前，不会超限。 */
function buildChipText(opts) {
  const { mode, locale, instrumentId, result, stale } = opts || {};
  if (mode === "hidden") return null;
  const zh = locale !== "en-US";
  if (mode === "multi") return buildChipMultiText(opts, zh);
  const label = opts.label || assetLabel(instrumentId, null);
  const q = result && result.data && typeof result.data === "object" ? result.data : null;
  const price = q ? q.price : null;
  const err = result && result.error ? result.error : null;
  const staleMark = stale ? (zh ? " (旧)" : " (old)") : "";   // 旧价标记独立于档位：离线回退的最近一次好报价不能看起来像实价
  let text;
  if (price === null || price === undefined) {
    // 错误变体：{名称≤4} {短语≤8}；细节进 tooltip
    const phrase = err ? (zh ? "无可用数据源" : "no source") : (zh ? "暂无数据" : "no data");
    text = zh ? `${label.short} ${phrase}` : `${label.symbol} ${phrase}`;
  } else {
    const p = formatPrice(price, label.decimals);
    if (mode === "compact") {
      text = `${label.symbol} ${p}${staleMark}`;
    } else {
      const pct = formatPct(q.changePercent);
      const name = zh ? label.short.slice(0, 4) : label.symbol.slice(0, 6);
      text = `${name} ${p}${pct ? " " + pct : ""}${staleMark}`;
      /* detail 档：标准文案追加当日高低；40 字符预算放不下（长名称/长价格）就整体回落标准段——
       * 不做中间态截断（截出来的「低3,63」比没有更难看，裁剪顺序在 detail 档改为整段取舍） */
      if (mode === "detail" && !staleMark) {
        const hi = q.high === null || q.high === undefined ? "" : formatPrice(q.high, label.decimals);
        const lo = q.low === null || q.low === undefined ? "" : formatPrice(q.low, label.decimals);
        if (hi && lo) {
          const range = zh ? ` 高${hi} 低${lo}` : ` H${hi} L${lo}`;
          if ((text + range).length <= CHIP_TEXT_MAX) text += range;
        }
      }
    }
  }
  /* LF-101：模板非空 → 整体替换内置文案（白名单占位符渲染、非白名单 {...} 删除；渲染后为空回落内置文案）。 */
  const tpl = typeof opts.template === "string" ? opts.template : "";
  if (tpl) {
    const rendered = renderChipTemplate(tpl, chipTemplateFields(instrumentId, label, q, zh));
    if (rendered != null && rendered.trim()) text = rendered + staleMark;
  }
  const prefix = typeof opts.prefix === "string" ? opts.prefix : "";   // LF-104：盈亏摘要前缀（multi/detail 生效，调用方决定）
  if (prefix && text) text = prefix + " " + text;
  if (text.length > CHIP_TEXT_MAX) text = text.slice(0, CHIP_TEXT_MAX);   // 最后强制截断

  // tooltip 三行；错误态行 3 换脱敏错误码
  const timeStr = (() => {
    try {
      const t = result && result.timing && (result.timing.providerTimestamp || result.timing.fetchedAt);
      return t ? new Date(t).toLocaleTimeString("en-GB", { hour12: false }) : "";
    } catch { return ""; }
  })();
  const srcId = (result && result.source && result.source.providerId) || "—";
  const line1 = zh ? `${label.zh}（${srcId}） ${timeStr}`.trim() : `${label.zh} (${srcId}) ${timeStr}`.trim();
  const open = q ? q.open : null, high = q ? q.high : null, low = q ? q.low : null, prev = q ? q.previousClose : null;
  let line2 = "";
  if (open !== null || high !== null || low !== null) {
    const parts = [];
    if (zh) {
      if (open !== null) parts.push(`开 ${formatPrice(open, label.decimals)}`);
      if (high !== null) parts.push(`高 ${formatPrice(high, label.decimals)}`);
      if (low !== null) parts.push(`低 ${formatPrice(low, label.decimals)}`);
    } else {
      if (open !== null) parts.push(`O ${formatPrice(open, label.decimals)}`);
      if (high !== null) parts.push(`H ${formatPrice(high, label.decimals)}`);
      if (low !== null) parts.push(`L ${formatPrice(low, label.decimals)}`);
    }
    line2 = parts.join(" · ");
  }
  const quality = (result && result.quality && result.quality.status) || "unknown";
  const freshness = (result && result.quality && result.quality.freshness) || "unknown";
  let line3;
  if (err) {
    line3 = zh ? `错误 ${err.code || "unavailable"}` : `error ${err.code || "unavailable"}`;
  } else {
    line3 = zh ? `昨收 ${formatPrice(prev, label.decimals)} · 质量 ${quality} · 新鲜度 ${freshness}`
      : `Prev ${formatPrice(prev, label.decimals)} · quality ${quality} · freshness ${freshness}`;
    if (stale) line3 += zh ? " · 已过期" : " · stale";
  }
  let tooltip = line2 ? `${line1}\n${line2}\n${line3}` : `${line1}\n${line3}`;
  if (tooltip.length > CHIP_TIP_MAX && line2) tooltip = `${line1}\n${line3}`;   // 超 200 先去行 2
  if (tooltip.length > CHIP_TIP_MAX) tooltip = tooltip.slice(0, CHIP_TIP_MAX);
  return { text, tooltip };
}

/* ---------- market_snapshot 入参校验（契约 §1 第 7 条，纯函数）----------
 * 返回 null（合法）或第一个不合法的参数名（调用方包成 {code:"invalid-input", detail}）。未知字段一律拒绝。
 * 校验全同步完成：非法不触引擎。 */
const SNAPSHOT_PARAMS = Object.freeze({
  market: ["category", "keyword", "sort", "offset", "limit"],
  watch: ["group", "keyword", "sort", "offset", "limit"],
  detail: ["instrumentId", "period", "range", "ohlc", "limit", "indicators", "compare"],
  sparks: ["instrumentIds", "buckets"],
  rail: [],
  calendar: ["fromMs", "toMs", "minImportance"],
  news: ["cursors", "limit", "search"],
  alerts: [],
  macro: ["scope"],
  settings: [],
  diagnostics: [],
  /* LeekFund 线（契约 §3，2026-12-16）：三分节入参白名单，逐字段按契约表。 */
  funds: ["group", "keyword", "sort", "offset", "limit"],
  fundDetail: ["instrumentId", "range", "tab"],
  dataCenter: ["list", "date", "instrumentId", "offset", "limit"],
  portfolio: [],   /* M2（契约 §3）：无入参——全量组合列表随帧 */
  /* A7（契约 §3）：板块两分节。taxonomy 不设（唯一在册 SINA，写死）；sort 引擎参数面没有，投影层排序。 */
  sectors: ["type", "sort", "offset", "limit"],
  sectorDetail: ["instrumentId", "offset", "limit"],
});
/* "YYYY-MM-DD" 严格校验＋日历核验（2026-02-30 这类假日期拒绝；与引擎 core/08 mktFundDateOf 同口径）。 */
function isoDateStr(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? "" : v));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}` ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function validateSnapshotInput(section, params) {
  const canon = SECTION_ALIASES[section] || section;
  if (!SNAPSHOT_SECTIONS.includes(canon)) return "section";
  const p = params === undefined || params === null ? {} : params;
  if (!isPlainObject(p)) return "params";
  for (const k of Object.keys(p)) if (SNAPSHOT_PARAMS[canon].indexOf(k) < 0) return k;
  const int = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
  const str = (v, max) => typeof v === "string" && v.length <= max;
  const oneOf = (v, list) => typeof v === "string" && list.indexOf(v) >= 0;
  switch (canon) {
    case "market":
      if (p.category !== undefined && !str(p.category, 16)) return "category";
      if (p.keyword !== undefined && !str(p.keyword, 64)) return "keyword";
      if (p.sort !== undefined && !oneOf(p.sort, ["default", "change_desc", "change_asc"])) return "sort";
      if (p.offset !== undefined && !int(p.offset, 0, 1000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 50)) return "limit";
      break;
    case "watch":
      if (p.group !== undefined && !(p.group === "all" || str(p.group, 32))) return "group";
      if (p.keyword !== undefined && !str(p.keyword, 64)) return "keyword";
      if (p.sort !== undefined && !oneOf(p.sort, ["manual", "change_desc", "change_asc", "name"])) return "sort";
      if (p.offset !== undefined && !int(p.offset, 0, 1000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 50)) return "limit";
      break;
    case "detail":
      if (typeof p.instrumentId !== "string" || !ID_RE.test(p.instrumentId)) return "instrumentId";
      if (p.period !== undefined && !oneOf(p.period, ALL_PERIODS)) return "period";
      if (p.range !== undefined && !oneOf(p.range, INTRADAY_RANGES)) return "range";
      if (p.ohlc !== undefined && typeof p.ohlc !== "boolean") return "ohlc";
      if (p.limit !== undefined && !int(p.limit, 1, 1000)) return "limit";
      if (p.indicators !== undefined && (!Array.isArray(p.indicators) || p.indicators.length > 6
        || p.indicators.some((x) => typeof x !== "string" || INDICATOR_NAMES.indexOf(x) < 0))) return "indicators";
      if (p.compare !== undefined && (typeof p.compare !== "string" || !ID_RE.test(p.compare))) return "compare";
      break;
    case "sparks":
      if (!Array.isArray(p.instrumentIds) || p.instrumentIds.length < 1 || p.instrumentIds.length > 16
        || p.instrumentIds.some((x) => typeof x !== "string" || !ID_RE.test(x))) return "instrumentIds";
      if (p.buckets !== undefined && !int(p.buckets, 12, 60)) return "buckets";
      break;
    case "calendar": {
      const hasFrom = p.fromMs !== undefined, hasTo = p.toMs !== undefined;
      if (hasFrom !== hasTo) return hasFrom ? "toMs" : "fromMs";
      if (hasFrom && (!int(p.fromMs, 0, 4102444800000) || !int(p.toMs, 1, 4102444800000)
        || p.toMs - p.fromMs <= 0 || p.toMs - p.fromMs > CALENDAR_MAX_DAYS * DAY_MS)) return "fromMs";
      if (p.minImportance !== undefined && !int(p.minImportance, 1, 5)) return "minImportance";
      break;
    }
    case "news":
      if (p.cursors !== undefined) {
        if (!isPlainObject(p.cursors)) return "cursors";
        for (const k of Object.keys(p.cursors)) {
          if (!PROVIDER_ID_RE.test(k) || typeof p.cursors[k] !== "string" || p.cursors[k].length > 64) return "cursors";
        }
      }
      if (p.limit !== undefined && !int(p.limit, 1, 50)) return "limit";
      if (p.search !== undefined) {
        const s = p.search;
        if (!isPlainObject(s) || Object.keys(s).some((k) => k !== "keyword" && k !== "cursor")) return "search";
        if (typeof s.keyword !== "string" || s.keyword.length < 1 || s.keyword.length > 32) return "search.keyword";   // 上限＝引擎 news.search 契约（32）
        if (s.cursor !== undefined && (typeof s.cursor !== "string" || s.cursor.length > 64)) return "search.cursor";
      }
      break;
    case "macro":
      if (p.scope !== "curve") return "scope";
      break;
    case "funds":
      if (p.group !== undefined && !(p.group === "all" || str(p.group, 32))) return "group";
      if (p.keyword !== undefined && !str(p.keyword, 64)) return "keyword";
      if (p.sort !== undefined && !oneOf(p.sort, FUNDS_SORTS)) return "sort";
      if (p.offset !== undefined && !int(p.offset, 0, 1000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 100)) return "limit";   // R1-A09 C4：上限冻结 100（512KB 投影安全余量 4×）
      break;
    case "fundDetail":
      if (typeof p.instrumentId !== "string" || !FUND_ID_RE.test(p.instrumentId)) return "instrumentId";   // 场外基金身份 = fund:CN:<6位数字>（LK-02）
      if (p.range !== undefined && !oneOf(p.range, FUND_NAV_RANGES)) return "range";
      if (p.tab !== undefined && !oneOf(p.tab, FUND_DETAIL_TABS)) return "tab";
      break;
    case "dataCenter":
      if (typeof p.list !== "string" || DC_LISTS.indexOf(p.list) < 0) return "list";   // 未知 list → invalid-input, detail:list（契约 §11）
      if (p.date !== undefined && !isoDateStr(p.date)) return "date";
      if (p.instrumentId !== undefined && (typeof p.instrumentId !== "string" || !ID_RE.test(p.instrumentId))) return "instrumentId";
      if (p.offset !== undefined && !int(p.offset, 0, 10000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 50)) return "limit";
      break;
    case "sectors":
      /* A7：type 缺省 industry；sort 只有 default/change_desc（flow_desc 无流数据源，拒绝不冒充）。 */
      if (p.type !== undefined && !oneOf(p.type, ["industry", "concept", "region"])) return "type";
      if (p.sort !== undefined && !oneOf(p.sort, SECTORS_SORTS)) return "sort";
      if (p.offset !== undefined && !int(p.offset, 0, 1000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 100)) return "limit";
      break;
    case "sectorDetail":
      /* A7：instrumentId 必填且为 sector:SINA:<nodeId> 形态（与引擎 services/08 同表镜像）。 */
      if (typeof p.instrumentId !== "string" || !SECTOR_ID_RE.test(p.instrumentId)) return "instrumentId";
      if (p.offset !== undefined && !int(p.offset, 0, 10000)) return "offset";
      if (p.limit !== undefined && !int(p.limit, 1, 100)) return "limit";
      break;
    default:
      break;
  }
  return null;
}

/* chart.intraday / chart.sparkline 的 MarketResult.data 本就是 {instrumentId, range, points} 对象。
 * 这里解包并逐点校验：timestamp 正有限数、price 有限数（volume 有限数或缺省/null）；
 * 非法点丢弃，全非法视为无图表（返回 null，不交付空壳序列冒充成功）。 */
function unwrapChartResult(chartData) {
  if (!chartData || typeof chartData !== "object" || Array.isArray(chartData)) return null;
  const raw = Array.isArray(chartData.points) ? chartData.points : [];
  const points = [];
  for (const p of raw) {
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const ts = p.timestamp;
    const price = p.price;
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) continue;
    if (typeof price !== "number" || !Number.isFinite(price)) continue;
    const vol = p.volume;
    points.push({ timestamp: ts, price, volume: typeof vol === "number" && Number.isFinite(vol) ? vol : null });
  }
  if (!points.length) return null;
  return {
    instrumentId: typeof chartData.instrumentId === "string" ? chartData.instrumentId : "",
    range: typeof chartData.range === "string" ? chartData.range : "",
    points,
  };
}
/* chart.ohlc 的 MarketResult.data（{instrumentId, interval, adjustment, bars}）→ 页面 bars。
 * 逐行防御式校验：timestamp 正有限数、开高低收有限数；成交量有限数或 null（缺失不伪造 0）。
 * 非法行丢弃，全非法视为无 K 线（不交付空壳冒充成功）。 */
function unwrapOhlcBars(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const raw = Array.isArray(data.bars) ? data.bars : [];
  const bars = [];
  for (const b of raw) {
    if (!b || typeof b !== "object" || Array.isArray(b)) continue;
    const ts = b.timestamp;
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) continue;
    const o = b.open, h = b.high, l = b.low, c = b.close;
    if (![o, h, l, c].every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    const vol = b.volume;
    bars.push({ timestamp: ts, open: o, high: h, low: l, close: c,
      volume: typeof vol === "number" && Number.isFinite(vol) ? vol : null,
      partial: b.partial === true,
      barCount: Number.isSafeInteger(b.barCount) && b.barCount >= 1 ? b.barCount : null });
  }
  return bars;
}

/* 资讯外链：仅 https、无凭据段、主机在白名单、长度 ≤512 → 原样；其余 null（视图只出文本）。 */
function safeNewsUrl(url) {
  if (typeof url !== "string" || url.length > 512) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  return SAFE_URL_HOSTS.indexOf(u.hostname.toLowerCase()) >= 0 ? url : null;
}

/* 在线检索块归一成桥契约形状（契约 §4 search.instruments）。引擎给的是 online.sources[].items[]（逐源分组、
 * 条目只有单数 providerSymbol）；视图按 online.items[] 渲染、并把条目的 providerSymbols 对象原样回传给
 * instrument.custom.add——2026-12-12 实测：挂载此前原样透传引擎形状，视图读不到 items，在线候选从不渲染
 * （视图用例的夹具是另一种形状，所以一直是绿的）。这里摊平并补 providerSymbols；多个源给出同一 candidateId
 * 时并成一行、providerSymbols 合并（否则第二行的「添加」必撞「已在目录」）。引擎没给在线块时为 null。 */
function onlineBlock(res) {
  const on = res && res.online;
  if (!isPlainObject(on)) return null;
  const out = { status: typeof on.status === "string" ? on.status : "unavailable", items: [] };
  // query 是调用方给过的关键词（入口已限 64 字）、reason 是引擎的短码：都只放行原样形态，其余不往视图带
  if (typeof on.query === "string" && on.query.length <= 64) out.query = on.query;
  if (typeof on.reason === "string" && /^[a-z0-9_-]{1,32}$/.test(on.reason)) out.reason = on.reason;
  const sources = [];
  const byCandidate = new Map();
  for (const src of Array.isArray(on.sources) ? on.sources : []) {
    const pid = src && typeof src.providerId === "string" && /^[a-z0-9-]{1,24}$/.test(src.providerId) ? src.providerId : null;
    const items = src && Array.isArray(src.items) ? src.items : [];
    // 源概要只带引擎给的错误短码（r.error.code）：不带任何自由文本，凭据或上游原文不经这里外泄
    sources.push({ providerId: pid, ok: !!(src && src.ok === true), error: src && typeof src.error === "string" && /^[a-z_]{1,32}$/.test(src.error) ? src.error : null });
    for (const it of items) {
      if (!pid || !isPlainObject(it) || it.providerId !== pid || typeof it.providerSymbol !== "string" || it.providerSymbol === "") continue;
      const merged = Object.assign({}, it, { providerSymbols: {} });   // 浅拷贝：不改引擎结果对象
      merged.providerSymbols[pid] = it.providerSymbol;
      const key = typeof it.candidateId === "string" && it.candidateId !== "" ? it.candidateId : null;
      const prev = key ? byCandidate.get(key) : null;
      if (prev) {
        prev.providerSymbols[pid] = it.providerSymbol;   // 只合并符号；名称等取先到的那家
      } else {
        if (key) byCandidate.set(key, merged);
        out.items.push(merged);
      }
    }
  }
  out.sources = sources;
  return out;
}

/* ---------- 挂载模块 ---------- */
function createMarketMount(ctx, deps) {
  deps = deps || {};
  const dataPath = ctx.extension && ctx.extension.dataPath ? ctx.extension.dataPath : "";
  // 运行目录沿用 extension-main.cjs 顶层同一条 env 接缝；deps.runtimeDir 供测试注入隔离目录
  const runtimeDir = deps.runtimeDir || defaultRuntimeDir();
  // 视图需求租约：expiresAt = now+60s，30s 续约一拍；deps 注入只供测试缩短周期
  const viewLeaseMs = Number.isFinite(deps.viewLeaseMs) && deps.viewLeaseMs > 0 ? deps.viewLeaseMs : 60000;
  const viewRenewMs = Number.isFinite(deps.viewRenewMs) && deps.viewRenewMs > 0 ? deps.viewRenewMs : 30000;
  const chipRotateMs = Number.isFinite(deps.chipRotateMs) && deps.chipRotateMs >= 50 ? deps.chipRotateMs : CHIP_ROTATE_MS;
  // 预警临时接管芯片的时长（真机 10 秒）；同样只供测试缩短
  const takeoverMs = Number.isSafeInteger(deps.takeoverMs) && deps.takeoverMs > 0 ? deps.takeoverMs : CHIP_TAKEOVER_MS;
  const configPath = path.join(runtimeDir, MARKET_CONFIG_FILE);
  const statusPath = path.join(runtimeDir, MARKET_STATUS_FILE);
  const credPath = dataPath ? path.join(dataPath, MARKET_CRED_DIR, MARKET_CRED_FILE) : "";
  let locale = "zh-CN";
  const credentials = new Map();        // providerId → token 原值；只在内存，只交给 L.setCredential
  const pushedCredentials = new Map();  // 最近下发给引擎的各档凭据（换值才重发）
  let cfg = normalizeMarketConfig({}).cfg;
  let cfgFile = { exists: false, corrupt: false };   // 最近一次读盘的文件状态
  let cfgDiag = [];                                   // 最近一次读盘的归一诊断
  let appliedCfgKey = "";            // 最近应用的配置指纹：内容没变（含 watcher 重放事件）不重复应用
  let mountGen = 0;                  // 配置修订号：每次配置应用 +1（视图防乱序的 configRevision）
  let deactivated = false;
  let lastProbeAt = 0;
  /* 共享事件源：经 extension-main.cjs 激活时由宿主注入，把它既有的 ext-open-request.json 目录监听与 10 秒轮询
   * 转发进来——扩展宿主全程只有一个周期定时器与一个 fs.watch 句柄，本模块不再自建。自建监听 + 轮询只保留为
   * 「单独创建挂载、没有共享事件源」（跨层回归用例直起本模块）时的回退，Windows 漏事件仍靠轮询兜底。 */
  const sharedRuntimeEvents = typeof deps.onRuntimeDirEvent === "function" ? deps.onRuntimeDirEvent : null;
  /* Zero-Patch（纯原生模式）判定沿 extension-main.cjs writeExtStatus 的既有口径：运行目录里有没有主桥
   * inject-main.cjs。仅在经宿主激活（有共享事件源）时判定；桥不在位时状态文件没有消费者——模块不写
   * 状态文件、不建配置监听、不参与轮询，用户在行情视图设置页改设置时写配置文件是唯一会出现的文件
   * （写路径自己应用，不等文件事件）。桥在位 → 照规格写状态并监听配置。 */
  const zeroPatch = !!sharedRuntimeEvents && !hasHostBridge();
  let unsubscribeRuntimeEvents = null;   // 共享事件源的退订函数（deactivate 时调用）
  let configWatcher = null;        // 目录级 fs.watch（原子替换是 rename，不能盯文件本身）；仅回退路径自建
  let configPollTimer = null;      // 10 秒轮询兜底（Windows 漏事件靠它追平）；仅回退路径自建
  let configDebounceTimer = null;  // watcher 事件 30ms 合并
  let lastConfigMtime = -1;        // 轮询比对用 mtime（内容比对在 reload 里做）
  let lastWatcherErrorPollAt = 0;
  let statusLastWriteAt = 0;
  let statusTimer = null;          // 节流的尾随写（距上次 ≥1 秒）
  const diagCounts = {};
  const diag = (key) => { diagCounts[key] = (diagCounts[key] || 0) + 1; };

  // 出口脱敏：日志与错误文本里的 token 原文一律替换
  const scrub = (s) => {
    if (typeof s !== "string") return s;
    let out = s;
    for (const v of credentials.values()) if (v && out.includes(v)) out = out.split(v).join("[redacted]");
    return out;
  };
  const logScrubbed = (level, ...parts) => {
    try { ctx.log[level](...parts.map((p) => (typeof p === "string" ? scrub(p) : p))); } catch { /* ignore */ }
  };

  const disposables = [];
  const views = new Map();          // view.id → 需求登记（多窗口各自一份；onDidClose 回收）
  const NO_COVERAGE = Object.freeze({});

  /* ---- 登记镜像（引擎未加载时的口径；加载后以引擎导出为准） ---- */
  function admissionRec(id) {
    const list = engine.loaded && engine.mod && Array.isArray(engine.mod.PROVIDER_ADMISSION) ? engine.mod.PROVIDER_ADMISSION : null;
    if (list) {
      const hit = list.find((e) => e && e.id === id);
      if (hit) return { id, admission: hit.admission === "APPROVED" ? "APPROVED" : "BLOCKED", needsCredential: hit.needsCredential === true };
    }
    const m = MIRROR_BY_ID[id];
    return m ? { id, admission: m.admission, needsCredential: m.credentialMode === "required" } : null;
  }
  const admissionOf = (id) => { const r = admissionRec(id); return r ? r.admission : "BLOCKED"; };
  const credentialModeOf = (id) => (MIRROR_BY_ID[id] ? MIRROR_BY_ID[id].credentialMode : "none");
  const providerName = (id) => {
    const m = MIRROR_BY_ID[id];
    if (!m) return id;
    return locale !== "en-US" ? m.zh : m.en;
  };
  function sourceNames() {
    const out = {};
    for (const id of PROVIDER_IDS) out[id] = providerName(id);
    return out;
  }

  /* ---- 引擎接缝（总纲 §4.1b）：有 deps.marketEngine / deps.loadEngine 用它；否则惰性 require，
   * 文件缺失 / 坏掉 → failed + load_failed，其它功能不受影响。模块关闭时不走到这里。 ---- */
  const engine = { L: null, mod: null, loaded: false, failed: false, reason: "", active: false, unsub: null,
    role: "none", status: "", statusReason: "", generation: 0, startTriggers: new Set(), reqSeq: 0,
    hotDemand: null, hotKey: "", hotTimer: null, notifyTimer: null, notifyPending: false, leaseTimer: null, pullTimer: null,
    startFailed: false };
  function ensureEngine() {
    if (engine.L) return engine.L;
    if (engine.failed) return null;
    try {
      const mod = typeof deps.loadEngine === "function" ? deps.loadEngine() : (deps.marketEngine || require("./market-engine.cjs"));
      // deps.shortRoot：端点目录回退根的测试注入（缺省由引擎取系统临时目录）；生产不传
      const L = mod.createMarketLifecycle(Object.assign({
        dataPath,
        log: { info: (...a) => logScrubbed("info", ...a), warn: (...a) => logScrubbed("warn", ...a), error: (...a) => logScrubbed("error", ...a) },
      }, deps.shortRoot === undefined ? {} : { shortRoot: deps.shortRoot }));
      engine.L = L;
      engine.mod = mod;
      engine.loaded = true;
      ensureAlertEngine();
      return L;
    } catch (e) {
      engine.failed = true;
      engine.reason = "load_failed";
      diag("engine_load_failed");
      writeStatusFile(false);   // 面板显示「不可用」
      logScrubbed("warn", "market engine unavailable:", e && e.message ? scrub(e.message) : "load_failed");   // 出口脱敏：只记消息文本
      return null;
    }
  }
  function engineConfig() {
    return {
      enabled: cfg.market_enabled,
      providers: cfg.market_providers,
      routes: cfg.market_routes,
      refreshBaseSeconds: cfg.market_refresh_base_seconds,
      // 自选与芯片品种随完整配置下发——服务层不读配置文件，手动刷新与排程靠它携带
      market_watchlist: { items: cfg.market_watchlist.items.slice() },
      market_chip_instrument: cfg.market_chip_instrument,
      // 同意记录随补丁下发——引擎登记装配的第三道门按它判「记录存在且 admission 匹配当前登记状态」
      market_provider_consents: cfg.market_provider_consents,
      market_instruments_custom: cfg.market_instruments_custom,
    };
  }
  function coreOf() {
    const m = engine.loaded ? engine.mod : null;
    return m && m.core && typeof m.core === "object" ? m.core : null;
  }
  function instrumentOf(id) {
    const c = coreOf();
    if (!c || !c.instruments || typeof c.instruments.of !== "function") return null;
    try { const ins = c.instruments.of(id); return ins && typeof ins === "object" ? ins : null; } catch { return null; }
  }
  const nameOf = (ins, id) => ({
    zh: ins && ins.name && typeof ins.name.zh === "string" && ins.name.zh ? String(ins.name.zh) : String(id || "").split(":").pop(),
    en: ins && ins.name && typeof ins.name.en === "string" && ins.name.en ? String(ins.name.en) : String(id || "").split(":").pop(),
  });

  /* ---- 登记表描述（「目录可用 ≠ 报价可用」「周期可达性」的唯一口径来源）：按当前三道门装配，
   * 逐资产逐能力列出在册的源。门（启用 / 凭据 / 同意）任一变化即重取；引擎未加载 → null（无法判定）。 ---- */
  let regCache = null;          // { sig, reg }
  let manifestCapsCache = null; // { pid: { capabilities:[…], attribution } }：能力清单只看登记表本身，不随门变
  function registryNow() {
    const mod = engine.loaded ? engine.mod : null;
    const fn = mod && typeof mod.describeRegistry === "function" ? mod.describeRegistry : null;
    if (!fn) return null;
    const providers = {};
    const creds = {};
    const consents = {};
    for (const id of PROVIDER_IDS) {
      if (admissionOf(id) === "APPROVED" && cfg.market_providers[id] && cfg.market_providers[id].enabled === true) providers[id] = { enabled: true };
      if (credentials.get(id)) creds[id] = true;
    }
    for (const id of Object.keys(cfg.market_provider_consents)) consents[id] = cfg.market_provider_consents[id];
    const sig = stableKeyStringify({ p: providers, c: creds, a: consents });
    if (regCache && regCache.sig === sig) return regCache.reg;
    let reg = null;
    try { reg = fn({ providers, credentials: creds, consents }); } catch { reg = null; }
    regCache = reg ? { sig, reg } : null;
    return reg;
  }
  function manifestCapsNow() {
    if (manifestCapsCache || !engine.loaded) return manifestCapsCache;
    const mod = engine.mod;
    if (!mod || typeof mod.describeRegistry !== "function") return null;
    const all = {};
    const creds = {};
    for (const id of PROVIDER_IDS) if (admissionOf(id) === "APPROVED") { all[id] = { enabled: true }; creds[id] = true; }
    try {
      const r = mod.describeRegistry({ providers: all, credentials: creds, consents: {} });
      const out = {};
      for (const p of r.providers || []) out[p.id] = { capabilities: (p.capabilities || []).slice(), attribution: p.attribution == null ? null : String(p.attribution) };
      manifestCapsCache = out;
    } catch { manifestCapsCache = null; }
    return manifestCapsCache;
  }
  const capabilitiesOf = (id) => {
    const m = manifestCapsNow();
    return m && m[id] && Array.isArray(m[id].capabilities) ? m[id].capabilities : [];
  };
  /* 某资产的在册覆盖（{能力:[源…]}）；登记表不可用 → null（无法判定）。 */
  function coverageOf(id) {
    const r = registryNow();
    if (!r || !r.coverage) return null;
    return hasOwn(r.coverage, id) && r.coverage[id] && typeof r.coverage[id] === "object" ? r.coverage[id] : NO_COVERAGE;
  }
  const listLen = (v) => (Array.isArray(v) ? v.length : 0);
  /* 当前配置下存在已登记数据源可报价（quote.latest 或 quote.batch 任一有源）；无法判定时按可报价处理（不替引擎下结论）。 */
  function quotableOf(id) {
    const cov = coverageOf(id);
    if (cov === null) return true;
    return listLen(cov["quote.latest"]) > 0 || listLen(cov["quote.batch"]) > 0;
  }
  /* 周期可达性：登记表 × 门的静态结论；无法判定 → null。 */
  function periodsOf(ins) {
    if (!ins) return null;
    const cov = coverageOf(ins.id);
    if (cov === null) return null;
    if (ins.kind === "macro") {
      const obs = listLen(cov["macro.series"]) > 0;
      return [{ id: "obs", available: obs, reason: obs ? null : "no-source" }]
        .concat(PERIODS.map((id) => ({ id, available: false, reason: "macro-observation-series" })));
    }
    const line = listLen(cov["chart.intraday"]) > 0;
    const kline = listLen(cov["chart.ohlc"]) > 0;
    return [
      { id: "intraday", available: line, reason: line ? null : "no-intraday-source" },
      { id: "1d", available: kline, reason: kline ? null : "no-ohlc-source" },
      { id: "1w", available: kline, reason: kline ? null : "no-ohlc-source" },   // 周/月线由日线聚合，可达性同日线
      { id: "1M", available: kline, reason: kline ? null : "no-ohlc-source" },
    ];
  }
  /* 源的门结论：registered＝在册；gateReason＝拦它的那道门（admission / disabled / consent / credential）。 */
  function providerGate(id) {
    const admission = admissionOf(id);
    const enabled = !!(cfg.market_providers[id] && cfg.market_providers[id].enabled === true);
    if (admission !== "APPROVED") return { registered: false, gateReason: "admission" };
    if (!enabled) return { registered: false, gateReason: "disabled" };
    const cons = cfg.market_provider_consents[id];
    if (isPlainObject(cons) && cons.admission !== admission) return { registered: false, gateReason: "consent" };
    const mode = credentialModeOf(id);
    const hasCred = !!credentials.get(id);
    if (mode === "required" && !hasCred) return { registered: false, gateReason: "credential" };
    const reg = registryNow();
    const registered = reg ? (reg.providers || []).some((p) => p && p.id === id) : true;
    return { registered, gateReason: registered ? null : "credential" };
  }

  /* ---- 目录（引擎未加载或替身引擎没有 core 时走本地检索查询回退；有 core 时零请求） ---- */
  let catalogCache = null;   // { at, list }
  /* 目录行的统一形状：引擎 core 的目录项（键 id）＋ providerIds（目录里登记了该资产的源）。检索回退的行也归一到它。 */
  const catalogRowOf = (ins) => Object.assign({}, ins, { providerIds: Object.keys((ins && ins.providerSymbols) || {}) });
  async function loadCatalog() {
    const c = coreOf();
    if (c && c.instruments && typeof c.instruments.all === "function") {
      try { return c.instruments.all().map(catalogRowOf); } catch { return []; }   // 零请求
    }
    if (catalogCache && Date.now() - catalogCache.at < 60000) return catalogCache.list;
    const out = [];
    let offset = 0;
    for (;;) {
      const res = await queryEngine({ capability: "instrument.search", params: { limit: 50, offset } });
      const page = res && Array.isArray(res.data) ? res.data : [];
      for (const x of page) {
        if (!x || typeof x.instrumentId !== "string") continue;
        out.push({ id: x.instrumentId, symbol: x.symbol, name: x.name, exchange: x.exchange, currency: x.currency, quoteUnit: x.quoteUnit,
          kind: x.kind, group: x.group, region: x.region, custom: x.custom === true,
          providerIds: Array.isArray(x.providerIds) ? x.providerIds.slice() : [] });   // 统一成目录行形状（键 id）
      }
      const total = res && res.page && Number.isSafeInteger(res.page.total) ? res.page.total : page.length;
      offset += page.length;
      if (!page.length || offset >= total || offset > 1000) break;
    }
    catalogCache = { at: Date.now(), list: out };
    return out;
  }

  /* ---- 凭据文件 <dataPath>/market-v4/credentials.json（0600，按 providerId 分桶，只由本模块读写）。
   * 一切出口只出 credentialSet 布尔；token 不进配置、状态文件、日志、投影与诊断。
   * 写：同目录 0600 临时文件（"wx" 独占创建，EEXIST 换名重试——不跟随同名 symlink）+ rename 原子替换；
   * 写前 lstat 校验（目录与已存在的凭据文件：本用户所有、普通目录/文件、非 symlink，已存在文件权限按
   * credentialModeOk 判定——POSIX 0600 相等、win32 只看写位，弱权限存量按「先删旧再原子写」重建）；
   * 写后 chmod 钉 0600（失败删已写文件回 credential-store-failed）+ 回读校验（mode 同上 + 字节数）；
   * 清场删除失败不静默：诊断计数 credential_cleanup_failed + 回执 detail=cleanup-unlink-failed；
   * 读：同校验——链接 / 非普通文件 / 非本用户 / 弱权限按未设置处理并记诊断，不读内容。 ---- */
  function credUidOk(st) {
    return typeof process.getuid !== "function" || st.uid === process.getuid();
  }
  function credLstatSafe(p) {
    try { return fs.lstatSync(p); } catch { return null; }
  }
  /* 凭据目录三态：ok（真目录、非链接、本人所有）| missing（还不存在——从没存过凭据的安装就是常态，里面不可能有凭据文件）|
   * unsafe（链接 / 非目录 / 非本用户 / 查不动）。此前 lstat 取不到一律按不安全，全新安装首次激活必落一条
   * 「凭据目录不安全」诊断计数，诊断页上看着像权限事故。只有 ENOENT 算 missing：其余取不到仍是 unsafe（fail-closed）。 */
  function credentialDirState() {
    let st;
    try { st = fs.lstatSync(path.dirname(credPath)); } catch (e) { return e && e.code === "ENOENT" ? "missing" : "unsafe"; }
    if (!st.isDirectory() || st.isSymbolicLink() || !credUidOk(st)) return "unsafe";
    return "ok";
  }
  /* 已存在凭据文件的 lstat 校验：null=安全；"hard"=链接/非普通文件/非本用户（拒写不删）；"weak"=权限放宽（先删旧重建） */
  function credentialFileState(st) {
    if (st.isSymbolicLink() || !st.isFile() || !credUidOk(st)) return "hard";
    return credentialModeOk(st.mode, CRED_WIN) ? null : "weak";
  }
  /* 可落盘的凭据档：只在登记内、凭据模式非 none 的源上有值。 */
  const credStorable = (pid) => PROVIDER_IDS.indexOf(pid) >= 0 && credentialModeOf(pid) !== "none";
  function loadCredentialsFromDisk() {
    if (!credPath) return;
    if (credentialDirState() === "unsafe") { diag("credential_unsafe_dir"); return; }   // missing：下面按未设置走
    const st = credLstatSafe(credPath);
    if (!st) return;   // 不存在：未设置
    if (credentialFileState(st)) { diag("credential_unsafe_file"); return; }
    try {
      const o = JSON.parse(fs.readFileSync(credPath, "utf8"));
      const p = o && o.version === MARKET_CONFIG_VERSION ? o.providers : null;
      if (!isPlainObject(p)) { diag("credential_format"); return; }
      for (const pid of Object.keys(p)) {
        if (!credStorable(pid) || typeof p[pid] !== "string" || !p[pid]) continue;
        credentials.set(pid, p[pid]);
      }
    } catch (e) {
      if (e && e.code !== "ENOENT") diag("credential_read_failed");
    }
  }
  function credentialStoreError(diagKey, cleanupFailed, detail) {
    if (diagKey) diag(diagKey);
    if (cleanupFailed) diag("credential_cleanup_failed");   // 清场删除失败：明文可能残留，诊断计数可见
    const e = new Error("credential-store-failed");
    e.code = "credential-store-failed";
    // 回执 detail 细分原因（credential.set 透传；视图据此把「为什么存不了」说清楚）：
    // unsafe-dir（凭据目录是链接 / 非本用户 / 非目录）· unsafe-file（凭据文件是链接 / 非普通文件 / 非本用户）· cleanup-unlink-failed
    if (cleanupFailed) e.detail = "cleanup-unlink-failed";
    else if (detail) e.detail = detail;
    return e;
  }
  /* 清场删除：删不掉不抛（不破坏主流程），由调用方带 cleanupFailed 标记把残留亮出来 */
  function unlinkQuietly(p) {
    try { fs.unlinkSync(p); return true; } catch { return false; }
  }
  function writeCredentialsToDisk(map) {
    if (!credPath) throw credentialStoreError(null);
    const dir = path.dirname(credPath);
    try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { throw credentialStoreError("credential_store_failed"); }
    if (credentialDirState() !== "ok") throw credentialStoreError("credential_unsafe_dir", false, "unsafe-dir");   // 建完仍不是 ok（链接 / 被换成非目录 / 又没了）：拒写
    const st = credLstatSafe(credPath);
    if (st) {
      const state = credentialFileState(st);
      if (state === "hard") throw credentialStoreError("credential_unsafe_file", false, "unsafe-file");   // symlink/非普通文件/非本用户：拒写不删
      try { fs.unlinkSync(credPath); } catch { throw credentialStoreError("credential_store_failed"); }   // 弱权限存量：先删旧再原子写
    }
    const providers = {};
    for (const [pid, tok] of map) if (tok && credStorable(pid)) providers[pid] = tok;
    const text = JSON.stringify({ version: MARKET_CONFIG_VERSION, providers });
    /* 临时文件独占创建（"wx" + 0600）：writeFileSync 会跟随同名符号链接，可预测的 tmp 名被预置 symlink
     * 就能把明文写进别的文件；EEXIST 换名有界重试。 */
    let tmpFd = null, tmp = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = path.join(dir, ".credentials.tmp." + process.pid + "." + Date.now() + (attempt ? "-" + attempt : ""));
      try {
        tmpFd = fs.openSync(candidate, "wx", 0o600);
        tmp = candidate;
        break;
      } catch (e) {
        if (e && e.code === "EEXIST") continue;   // 同名文件/链接已占：换名重试（独占创建绝不穿透）
        throw credentialStoreError("credential_store_failed");
      }
    }
    if (tmpFd === null) throw credentialStoreError("credential_store_failed");
    try {
      fs.writeFileSync(tmpFd, text, "utf8");
    } finally {
      try { fs.closeSync(tmpFd); } catch { /* ignore */ }
    }
    try {
      fs.renameSync(tmp, credPath);
    } catch (e) {
      const gone = unlinkQuietly(tmp);
      throw credentialStoreError("credential_store_failed", !gone);
    }
    try {
      fs.chmodSync(credPath, 0o600);   // 钉 0600：失败即删已写文件（fail-closed，不留明文）
    } catch (e) {
      const gone = unlinkQuietly(credPath);
      throw credentialStoreError("credential_store_failed", !gone);
    }
    const after = credLstatSafe(credPath);
    if (!after || !credentialModeOk(after.mode, CRED_WIN) || after.size !== Buffer.byteLength(text, "utf8")) {
      const gone = unlinkQuietly(credPath);
      throw credentialStoreError("credential_store_failed", !gone);
    }
  }
  function syncCredentialsToEngine() {
    const touched = new Set([...credentials.keys(), ...pushedCredentials.keys()]);
    for (const pid of PROVIDER_IDS) if (credentialModeOf(pid) !== "none") touched.add(pid);
    for (const pid of touched) {
      const value = credentials.get(pid) || null;
      const prev = pushedCredentials.has(pid) ? pushedCredentials.get(pid) : undefined;
      if (prev === value || (prev === undefined && value === null)) continue;   // 同值不重复下发；从来没有过凭据的档不必推一次 null
      pushedCredentials.set(pid, value);
      if (engine.L && typeof engine.L.setCredential === "function") {
        try { engine.L.setCredential(pid, value); } catch { /* ignore */ }
      }
    }
  }
  /* 凭据事务（视图 credential.set / 面板请求文件共用）：先落盘、成功才提交内存与引擎——
   * 落盘失败时内存保留原值（既有凭据不因一次失败被清空，新值不降级为「仅内存」）。 */
  function setCredentialValue(pid, token) {
    const next = new Map(credentials);
    if (token) next.set(pid, token); else next.delete(pid);
    if (!next.size) {
      // 最后一档清空：删文件（删不掉按落盘失败）
      try { if (credPath) fs.unlinkSync(credPath); } catch (e) { if (e && e.code !== "ENOENT") throw e; }
    } else {
      writeCredentialsToDisk(next);
    }
    if (token) credentials.set(pid, token); else credentials.delete(pid);
    syncCredentialsToEngine();
  }

  /* ================= LeekFund 账本域（契约 LK-09 / §4 / §5，M2） =================
   * 存储：<dataPath>/market-v4/portfolio-v1.json（raxbox.market.portfolio/1）。归一 / 回放 / 估值 /
   * 导入预览一律经引擎 core/10-ledger 的导出面（90-exports core.ledger）——挂载不另抄实现。
   * 写路径唯一＝挂载动作：锁（portfolio-v1.json.lock，复用 config 锁协议）→ 读盘归一 → CAS
   * （expectedRevision）→ mutator → 整份回放校验 → 原子写（wx 临时文件＋fsync＋rename＋读回校验）。
   * 损坏（JSON 解析失败 / schema 不符 / 回放不过）→ 只读隔离：不自动重建、绝不覆盖；.corrupt-<ts>
   * 拷贝留证（每进程一次尽力而为，原件不动）；写动作回 {code:"corrupt"}。删除组合前落 .bak 单份（覆盖式）。
   * 账本文件与凭据互斥：本域任何出口（投影 / 回执 / 日志 / 诊断）不出现凭据；金额只进投影合法位与动作回执。 */

  function portfolioDir() {
    return path.join(dataPath, MARKET_PORTFOLIO_DIR);
  }
  /* 引擎 core/10-ledger 的函数面（引擎模块装载即可用，不要求 owner）：装载失败 → null（load_failed）。 */
  function ledgerApiOf() {
    ensureEngine();
    const core = coreOf();
    return core && core.ledger && typeof core.ledger.normalizeDoc === "function" ? core.ledger : null;
  }
  const ledgerLoadFailed = () => ({ ok: false, error: { code: "load_failed", message: "market-engine.cjs missing or broken" } });
  function portfolioBasesOf(doc) {
    const bases = Object.create(null);
    for (const p of doc.portfolios || []) bases[p.id] = p.baseCurrency;
    return bases;
  }
  /* 读账本：{state:"absent"|"ok"|"corrupt", doc, reason}。corrupt 时尽力留证（.corrupt-<ts> 拷贝，
   * 每进程每份损坏内容一次），原件绝不动（只读隔离）。 */
  let ledgerCorruptSeen = "";
  let ledgerTmpSwept = false;
  /* 加固 R2-P2-4：kill -9 残留的 .tmp 重启首读清扫。
   * 只清「本族前缀且已陈旧」的件：读路径（ledgerReplayShared）不持锁，别进程可能正在写自己的 .tmp——
   * 无条件清会把它写了一半的临时件删掉，让那次写入在 rename 时 ENOENT 失败（自审 R3-P2-1）。
   * 写入是毫秒级，超过 5 分钟的 .tmp 必是残留。 */
  const LEDGER_TMP_STALE_MS = 5 * 60 * 1000;
  function sweepLedgerTmp(dir) {
    if (ledgerTmpSwept) return;
    ledgerTmpSwept = true;
    try {
      const now = Date.now();
      for (const name of fs.readdirSync(dir)) {
        if (name.indexOf(".portfolio-v1.tmp.") !== 0 && name.indexOf(".portfolio-v1.bak.tmp.") !== 0) continue;
        const target = path.join(dir, name);
        try {
          const st = fs.statSync(target);
          if (now - st.mtimeMs < LEDGER_TMP_STALE_MS) continue;   // 可能是别进程在写的临时件：不动
          fs.unlinkSync(target);
        } catch { /* ignore：读不到/删不掉都不拦读盘 */ }
      }
    } catch { /* 目录不存在等：首次写时会建 */ }
  }
  function loadLedgerState() {
    const la = ledgerApiOf();
    if (!la) return { state: "absent", doc: null, reason: "" };
    sweepLedgerTmp(portfolioDir());
    let text = null;
    try {
      const st = fs.statSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE));
      if (st.size > (la.docBytesMax || 1024 * 1024)) {   // 加固 R2-P1-2：契约 §5 文件 ≤1MB 落地（死常量激活）
        diag("ledger_too_large");
        return ledgerCorruptMark(null, "too-large");
      }
      text = fs.readFileSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE), "utf8");
    } catch (e) {
      if (e && e.code === "ENOENT") return { state: "absent", doc: null, reason: "" };
      diag("ledger_read_failed");
      return { state: "corrupt", doc: null, reason: "read-" + (e && e.code ? e.code : "io") };   // 加固 P2-5：权限错不伪装成数据损坏
    }
    let raw;
    try { raw = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { raw = undefined; }
    if (!isPlainObject(raw)) return ledgerCorruptMark(text, "json");
    const norm = la.normalizeDoc(raw, null);
    if (!norm.ok) return ledgerCorruptMark(text, norm.reason || "schema");
    return { state: "ok", doc: norm.doc, reason: "" };
  }
  function ledgerCorruptMark(text, reason) {
    const sig = String(reason) + ":" + String(text == null ? "" : text.length);
    if (ledgerCorruptSeen !== sig) {
      ledgerCorruptSeen = sig;
      try {
        fs.mkdirSync(portfolioDir(), { recursive: true });
        let ts = Date.now();
        while (fs.existsSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE + ".corrupt-" + ts))) ts += 1;
        const evidence = text != null ? text : JSON.stringify({ corruptEvidence: true, reason: String(reason), at: Date.now() });
        fs.writeFileSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE + ".corrupt-" + ts), evidence, "utf8");   // 留证（读不到字节时给证据存根，不写字面量 null）
      } catch { /* 留证失败不阻塞隔离判定 */ }
      diag("ledger_corrupt");
    }
    return { state: "corrupt", doc: null, reason: String(reason) };
  }
  /* LF-104：账本回放共享——portfolio 分节与 chip 盈亏摘要前缀同源复用一次 读文件+replay（快照节流窗
   * MARKET_STATUS_THROTTLE_MS 内共享，不重复 replay）。缓存键＝文件 mtime+size 指纹：文件没变才算命中，
   * 写路径（mutateLedger）落盘后指纹变化自然失效。损坏 / 读取失败不缓存（loadLedgerState 的留证逻辑照走）。 */
  let ledgerReplayCache = null;
  function ledgerReplayShared() {
    const la = ledgerApiOf();
    if (!la) return { la: null, loaded: { state: "absent", doc: null, reason: "" }, rp: null };
    let sig = "absent";
    try { const st = fs.statSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE)); sig = st.mtimeMs + ":" + st.size; } catch { /* 缺席 */ }
    const nowMs = Date.now();
    /* 加固 A7-P2-2：去掉 1s 时间窗——sig（mtimeMs+size）不变即整份复用（10k 流水 22.6ms→0.002ms）；
     * 同尺寸同粒度重写的陈旧窗口由写入侧单写者纪律＋revision CAS 兜底（自愈）。 */
    if (ledgerReplayCache && ledgerReplayCache.sig === sig && ledgerReplayCache.la === la) return ledgerReplayCache;
    const loaded = loadLedgerState();
    let rp = null;
    if (loaded.state === "ok" && loaded.doc && loaded.doc.portfolios.length) {
      rp = la.replay(loaded.doc.transactions, { bases: portfolioBasesOf(loaded.doc) });   // rp.ok 可能 false：调用方各自如实降级
    }
    ledgerReplayCache = { la, sig, at: nowMs, loaded, rp };
    return ledgerReplayCache;
  }
  /* 原子写（契约 §5：临时文件(wx) → fsync → rename → 读回校验；rename 失败删临时、原文件不动）。 */
  function writeLedgerFile(dir, doc) {
    const text = JSON.stringify(doc);
    const dst = path.join(dir, MARKET_PORTFOLIO_FILE);
    let tmp = null;
    let fd = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = path.join(dir, ".portfolio-v1.tmp." + process.pid + "." + Date.now() + (attempt ? "-" + attempt : ""));
      try { fd = fs.openSync(candidate, "wx"); tmp = candidate; break; }
      catch (e) { if (e && e.code === "EEXIST") continue; throw e; }
    }
    if (tmp === null) { const e = new Error("ledger-write-failed"); e.marketLedgerWrite = true; throw e; }
    try {
      fs.writeFileSync(fd, text, "utf8");
      try { fs.fsyncSync(fd); } catch { /* 平台不支持 fsync：rename 前尽力 */ }
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }   // 加固 P2-2：写/fsync 失败同样清临时（ENOSPC 反复时不留 .tmp 碎片）
      e.marketLedgerWrite = true;
      throw e;
    } finally {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    /* 加固 P2-3：rename 前把当前上一代滚动进 .bak（此前只在 remove 时写——最后一次 remove 之后的
     * 流水损坏时 .bak 过期）。内容来自本次锁内已读到的原文件字节，读回校验失败的那次不会污染 .bak。 */
    const bak = path.join(dir, MARKET_PORTFOLIO_BAK);
    try {
      const prev = fs.readFileSync(dst, "utf8");
      let btmp = null;
      for (let attempt = 0; attempt < 3 && btmp === null; attempt++) {
        const candidate = path.join(dir, ".portfolio-v1.bak.tmp." + process.pid + "." + Date.now() + (attempt ? "-" + attempt : ""));
        try { fs.closeSync(fs.openSync(candidate, "wx")); btmp = candidate; } catch (e2) { if (e2 && e2.code === "EEXIST") continue; break; }
      }
      if (btmp !== null) {
        try {
          fs.writeFileSync(btmp, prev, "utf8");
          fs.renameSync(btmp, bak);
        } catch { try { fs.unlinkSync(btmp); } catch { /* ignore */ } }   // .bak 滚动失败不拦写主（主写入仍原子）
      }
    } catch { /* 原文件此刻读不到（首写）：无上一代可滚，.bak 保持原样 */ }
    try {
      fs.renameSync(tmp, dst);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      e.marketLedgerWrite = true;
      throw e;
    }
    let back = null;
    try { back = fs.readFileSync(dst, "utf8"); } catch { back = null; }
    if (back !== text) { const e = new Error("ledger-write-verify"); e.marketLedgerWrite = true; throw e; }
  }
  /* 账本统一写面：锁内 读 → 归一 → CAS → mutator(doc) → 整份回放校验 → 原子写。
   * expectedRevision 非 undefined：与文件当前 revision 不一致 → {ok:false, conflict, revision}（不落盘）。
   * mutator 抛哨兵：marketLedgerMax / marketLedgerDup / marketLedgerMissing → 结构化回执；
   * mutator 返回 false＝无事可做（不写盘、不动 revision）。 */
  async function mutateLedger(expectedRevision, mutator, opts) {
    const la = ledgerApiOf();
    if (!la) return ledgerLoadFailed();
    const dir = portfolioDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 目录建不出：写路径会如实失败 */ }
    let r;
    try {
      r = await withMarketFileLock(dir, MARKET_PORTFOLIO_LOCK, () => {
        const loaded = loadLedgerState();
        if (loaded.state === "corrupt") { const e = new Error("ledger corrupt"); e.marketLedgerCorrupt = loaded.reason; throw e; }
        const doc = loaded.state === "ok" ? loaded.doc
          : { schema: la.schemaId, version: la.schemaVersion, revision: 0, portfolios: [], transactions: [] };
        const curRev = doc.revision;
        if (expectedRevision !== undefined && curRev !== expectedRevision) {
          const e = new Error("ledger revision conflict");
          e.marketLedgerConflict = { revision: curRev };
          throw e;
        }
        if (mutator(doc, la) !== false) {
          doc.revision = curRev + 1;
          /* 事务性：mutator 产生的整份交易全量重放必须全绿，否则整份拒写（不产生半笔状态）。 */
          const rp = la.replay(doc.transactions, { bases: portfolioBasesOf(doc) });
          if (!rp.ok) { const e = new Error("ledger replay failed"); e.marketLedgerReplay = rp; throw e; }
          writeLedgerFile(dir, doc);
        }
        return doc;
      }, opts);
    } catch (e) {
      if (e && e.marketLedgerConflict) return { ok: false, conflict: true, revision: e.marketLedgerConflict.revision, error: { code: "conflict" } };
      if (e && e.marketLedgerCorrupt) return { ok: false, error: { code: "corrupt", detail: e.marketLedgerCorrupt } };
      if (e && e.marketLedgerMax) return { ok: false, error: { code: "invalid-input", detail: "portfolios-max" } };
      if (e && e.marketLedgerDup) return { ok: false, error: { code: "invalid-input", detail: "name" } };
      if (e && e.marketLedgerMissing) return { ok: false, error: { code: "invalid-input", detail: "portfolioId" } };
      if (e && e.marketLedgerReplay) {
        const rp = e.marketLedgerReplay;
        const code = rp.code === "invalid_data" ? "invalid-input" : rp.code;
        return { ok: false, error: { code, ...(rp.detail ? { detail: rp.detail } : {}), ...(rp.txId ? { txId: rp.txId } : {}) } };
      }
      diag("ledger_write_failed");
      return { ok: false, error: { code: "ledger-write-failed" } };
    }
    if (!r.ok) return { ok: false, error: r.error };   // 锁 busy 等
    return { ok: true, doc: r.value };
  }
  /* 预览令牌（契约 §4：单槽、绑组合+revision、TTL 5 分钟、一次性）。
   * R1-A09 C3：token 存于执行 preview 的这个挂载进程内存——跨窗口 / 跨进程 confirm 必然
   * token-expired 且不落盘，属预期行为不是缺陷（§11 有对应反例）。 */
  let ledgerToken = null;
  function ledgerTokenPut(kind, portfolioId, revision, payload) {
    const token = "led" + randomBytes(12).toString("hex");
    ledgerToken = { token, kind, at: Date.now(), portfolioId, revision, payload };
    return token;
  }
  function ledgerTokenTake(kind, token) {
    const t = ledgerToken;
    if (!t || t.kind !== kind || t.token !== token) return null;
    if (Date.now() - t.at > PORTFOLIO_TOKEN_TTL_MS) { ledgerToken = null; return null; }
    ledgerToken = null;   // 一次性：先取走（并发重放只成功一次）
    return t;
  }
  function ledgerTokenGiveBack(t) { if (ledgerToken === null) ledgerToken = t; }   // 期间有新预览占槽就不覆盖
  const ledgerIdOk = (v) => typeof v === "string" && /^[0-9A-Za-z._-]{1,64}$/.test(v);
  const mapLedgerErr = (v) => {
    const code = v.code === "invalid_data" ? "invalid-input" : v.code;
    return { ok: false, error: { code, ...(v.detail ? { detail: v.detail } : {}) } };
  };

  /* ---- 面板凭据请求文件消费：⚙ 面板 → 主进程写 market-v4-credential-request.json（0600）→ 这里消费（校验 /
   * 落盘事务 / 引擎下发全部复用视图 credential.set|clear 同一条内部路径）→ 先强制落一拍状态文件（面板拿到 ack 时
   * credentialSet 已是新值）→ 写 ack → 删请求。按 id 去重（watcher 补发与轮询空拍都会重放同一文件）。
   * 三类非净化处理：损坏/缺 id（内容不可信）→ 直接删、无回执；合法形状但 ts 超 TTL → 回 expired、不动凭据
   * （宿主长时间停机时滞留的明文 Token 到点即弃，不会「面板报失败、事后静默生效」）；合法 id 但形状非法 → 回 invalid-input。
   * 出口只经状态文件 credentialSet 布尔与 ack 的 ok/error 码，原文不进任何日志与投影。 ---- */
  let lastCredReqId = null;
  function processCredentialRequestFile() {
    if (deactivated || zeroPatch) return;
    const reqPath = path.join(runtimeDir, MARKET_CRED_REQ_FILE);
    let raw = null;
    try { raw = fs.readFileSync(reqPath, "utf8"); } catch { return; }   // 无文件：静默
    let req = null;
    try { req = JSON.parse(raw); } catch { /* 损坏 */ }
    if (!isPlainObject(req) || typeof req.id !== "string" || !req.id) {
      try { fs.unlinkSync(reqPath); } catch { /* ignore */ }   // 损坏/缺 id：内容不可信，直接删（无 id 可回执）
      return;
    }
    if (req.id === lastCredReqId) {
      /* 同一请求又被读到＝上次消费后的删除没成功（文件被杀软／索引器占用等）：补删一次，明文 Token 不滞留运行目录；
         仍不重复执行（凭据、ack 都不动）。 */
      try { fs.unlinkSync(reqPath); } catch { /* 下次轮询再试 */ }
      return;
    }
    lastCredReqId = req.id;
    const pid = typeof req.providerId === "string" && PROVIDER_ID_RE.test(req.providerId) ? req.providerId : "";
    const storable = !!pid && credStorable(pid) && admissionOf(pid) === "APPROVED" && !!credPath;
    const token = credTokenNorm(req.token);   // set 的 Token：形状合法 → 去掉首尾空白后可落盘的值；否则 null
    const shapedSet = req.action === "set" && storable && token !== null;
    const shapedClear = req.action === "clear" && !!pid && credStorable(pid) && !!credPath;
    // 主进程写的请求恒带 ts；缺/超龄都按过期（fail-closed，防伪造滞留生效）
    const expired = !(typeof req.ts === "number" && Number.isFinite(req.ts)) || (Date.now() - req.ts > MARKET_CRED_REQ_TTL_MS);
    let outcome;
    if (!shapedSet && !shapedClear) {
      diag("credential_request_invalid");
      outcome = { id: req.id, ok: false, error: "invalid-input" };
    } else if (expired) {
      diag("credential_request_expired");
      outcome = { id: req.id, ok: false, error: "expired" };
    } else {
      try {
        setCredentialValue(pid, shapedSet ? token : null);
        outcome = { id: req.id, ok: true };
      } catch (e) {
        outcome = { id: req.id, ok: false, error: (e && e.code) || "credential-store-failed" };
      }
      regCache = null;   // 凭据门变了：登记表描述按新门重取；在册 / 可报价集合随之变——需求按新门重订
      void startEngineIfNeeded("credential").then(() => { subscribeHot(); resubscribeAllViews(); void pullBackground(); });
      scheduleNotify();
    }
    writeStatusFile(true);   // 先强制落一拍状态文件：ack 到面板时 credentialSet 已是新值，不靠节流尾随写自愈
    try { atomicWriteText(runtimeDir, MARKET_CRED_ACK_FILE, JSON.stringify(outcome)); } catch { /* ack 写失败：主进程按超时报 */ }
    try { fs.unlinkSync(reqPath); } catch { /* ignore */ }
  }

  /* ---- 配置应用（唯一入口）：插槽可见性 → 引擎启动 / 软停 → 需求重订 → 通知 + 状态文件。
   * 视图动作的锁内写盘与文件监听两条路都汇到这里；appliedCfgKey 让监听路径对同内容去重。 ---- */
  function applyConfigObject(next) {
    if (deactivated) return;   // 停用后仍在途的视图动作回执：不再应用，也不排状态文件的尾随写
    const prev = cfg;
    cfg = next;
    appliedCfgKey = stableKeyStringify(next);
    mountGen += 1;
    regCache = null;                 // 门与自定义资产都可能变：登记表描述按新配置重取（签名缓存只在两次应用之间有效）
    relevantKeys = null;             // 「相关资讯」的匹配键随自选 / 自定义资产重建（资讯分节懒重建，零请求）
    if (stableKeyStringify(prev.market_instruments_custom) !== stableKeyStringify(cfg.market_instruments_custom)) catalogCache = null;
    syncAlertEngine(false);
    applySlotVisibility();
    if (cfg.market_enabled && !engine.failed) void startEngineIfNeeded("config");
    if (!cfg.market_enabled && (engine.active || engine.loaded)) stopEngineSoft();
    if (engine.active) {
      const watchChanged = stableKeyStringify(prev.market_watchlist.items) !== stableKeyStringify(cfg.market_watchlist.items);
      if (prev.market_chip_instrument !== cfg.market_chip_instrument || prev.market_chip_mode !== cfg.market_chip_mode
        || prev.market_chip_template !== cfg.market_chip_template || prev.market_chip_portfolio_summary !== cfg.market_chip_portfolio_summary
        || prev.market_privacy_mode !== cfg.market_privacy_mode
        || ((rotateLive() || multiLive()) && watchChanged)) void pullBackground();   // 换品种 / 换档 / 模板 / 盈亏摘要 / 隐私 / 自选变了：立即按当前上台资产出文案（旧文案不再落盘）
      subscribeHot();          // 以下三步按需求签名去重：集合没变不重订、不重排
      resubscribeAllViews();
      scheduleHotTimer();
      if (rotateLive()) ensureRotateTimer();   // 进轮播档：起表（已在跑则不动）
      else stopRotateTimer();                  // 出轮播档：停表（非轮播档零成本）
    }
    scheduleNotify();
    writeStatusFile(false);
  }
  /* 动作写配置：锁内改文件 → 本进程立即应用（不等文件事件）；取不到锁回 busy。 */
  async function updateConfigFromAction(mutator) {
    let r;
    try {
      r = await writeMarketConfigFile(runtimeDir, mutator);
    } catch (e) {
      if (e && e.marketRevisionConflict) throw e;   // CAS 冲突哨兵：由调用方转结构化回执，不吞成写失败
      // 锁与原子写的真错误（目录缺失、EACCES、ENOSPC）：包成结构化错误回给视图，不把异常抛进动作处理器
      diag("config_write_failed");
      return { ok: false, error: { code: "config_write_failed" } };
    }
    if (r.ok) applyConfigObject(normalizeMarketConfig(r.config).cfg);
    return r;
  }
  /* 激活时的初始读盘：文件不存在 / 解析失败 / version 不符都按默认（读方不删键、不改名——改名留证是写入方的事）。 */
  function loadConfigFromDisk() {
    const file = readRawMarketConfigFile(runtimeDir);
    const norm = marketConfigFromRaw(file.corrupt ? null : file.raw);
    cfgFile = { exists: file.exists, corrupt: file.corrupt };
    cfgDiag = norm.diagnostics.slice();
    if (file.corrupt) diag("config_corrupt");
    return norm.cfg;
  }
  /* 激活时的初始装载：只设 cfg + 插槽可见性 + 状态文件首写，不触发引擎——引擎启动交给激活事务末尾的
   * boot 触发器（避免与 boot 并发把 L.activate() 调两次）；文件变化才走 applyConfigObject。 */
  function loadInitialConfig() {
    cfg = loadConfigFromDisk();
    appliedCfgKey = stableKeyStringify(cfg);
    mountGen += 1;
    syncAlertEngine(false);
    applySlotVisibility();
    writeStatusFile(false);
  }

  /* ---- 配置文件监听：目录级 fs.watch + 10 秒轮询兜底，照 ext-open-request.json 的既有模式。
   * macOS 的 fs.watch 会把建监听前刚落盘的写入补发给新 watcher：appliedCfgKey 按内容比对，重放同内容不重复应用。
   * 文件读不到（原子替换瞬间 / 外部删除）等下一拍，不按默认误应用。 ---- */
  function reloadConfigFromDisk() {
    if (deactivated) return;
    try {
      const file = readRawMarketConfigFile(runtimeDir);
      if (!file.exists) return;
      const norm = marketConfigFromRaw(file.corrupt ? null : file.raw);
      if (stableKeyStringify(norm.cfg) === appliedCfgKey) return;   // 内容没变（含重放事件；键序不同不算变）
      cfgFile = { exists: true, corrupt: file.corrupt };
      cfgDiag = norm.diagnostics.slice();
      if (file.corrupt) diag("config_corrupt");
      applyConfigObject(norm.cfg);
    } catch (e) {
      diag("config_reload_failed");
    }
  }
  function scheduleConfigReload() {
    if (configDebounceTimer) clearTimeout(configDebounceTimer);
    configDebounceTimer = setTimeout(() => {
      configDebounceTimer = null;
      reloadConfigFromDisk();
    }, 30);
    if (typeof configDebounceTimer.unref === "function") configDebounceTimer.unref();
  }
  /* Zero-Patch 判定：与 extension-main.cjs writeExtStatus 同款，看运行目录里有没有主桥。 */
  function hasHostBridge() {
    try { return fs.existsSync(path.join(runtimeDir, "inject-main.cjs")); } catch { return false; }
  }
  /* 共享事件源回调：watcher 事件带 filename（有的平台给 null，按配置文件处理以防漏），宿主轮询拍以
   * 空 filename 调用——轮询是兜底，Windows 漏事件靠它追平。应用按内容比对，重放不重复。 */
  function onSharedRuntimeEvent(filename) {
    if (deactivated) return;
    if (!filename || filename === MARKET_CONFIG_FILE) scheduleConfigReload();
    if (!filename || filename === MARKET_CRED_REQ_FILE) processCredentialRequestFile();   // 面板凭据请求：随共享监听即时消费；空 filename（轮询空拍）也查一遍
  }
  function ensureConfigWatcher() {
    if (configWatcher || deactivated || zeroPatch || sharedRuntimeEvents) return;   // Zero-Patch 零足迹；有共享事件源时监听由宿主持有
    try {
      fs.mkdirSync(runtimeDir, { recursive: true });
      const w = fs.watch(runtimeDir, (_eventType, filename) => {
        if (!filename || filename === MARKET_CONFIG_FILE) scheduleConfigReload();
        if (!filename || filename === MARKET_CRED_REQ_FILE) processCredentialRequestFile();
      });
      w.on("error", () => {
        // 报 error 后 watcher 不再派发事件：关掉，留给轮询重建（防 error → 重建 → error 忙循环）
        if (configWatcher === w) configWatcher = null;
        try { w.close(); } catch { /* ignore */ }
        if (Date.now() - lastWatcherErrorPollAt >= CONFIG_POLL_MS) {
          lastWatcherErrorPollAt = Date.now();
          pollConfigFile();
        }
      });
      configWatcher = w;
    } catch { /* 目录暂不可用：轮询时再试 */ }
  }
  function pollConfigFile() {
    if (deactivated) return;
    ensureConfigWatcher();
    processCredentialRequestFile();   // 轮询拍兜底（Windows 漏事件 / watch 建立前落盘的请求）
    fs.stat(configPath, (err, st) => {
      if (deactivated) return;
      const mtime = err || !st ? -1 : st.mtimeMs;
      if (mtime === lastConfigMtime) return;
      lastConfigMtime = mtime;
      scheduleConfigReload();
    });
  }
  function stopConfigWatch() {
    if (configDebounceTimer) { clearTimeout(configDebounceTimer); configDebounceTimer = null; }
    if (configPollTimer) { clearInterval(configPollTimer); configPollTimer = null; }
    if (configWatcher) { try { configWatcher.close(); } catch { /* ignore */ } configWatcher = null; }
    if (unsubscribeRuntimeEvents) { try { unsubscribeRuntimeEvents(); } catch { /* ignore */ } unsubscribeRuntimeEvents = null; }
  }

  /* ---- 状态文件 market-v4-status.json（契约 B）：原子写、节流 ≥1 秒、不含凭据（只出 credentialSet 布尔）。
   * 关闭模块也写一次（面板才能显示「已关闭」而不是「扩展未运行」）；写失败只记诊断计数。 ---- */
  function moduleState() {
    // 契约 §1 的四个状态：disabled（模块关）· loading（已启用、引擎未就绪）· active · unsupported（引擎文件缺失 / 起不来）
    if (!cfg.market_enabled) return { module: "disabled", reason: "" };
    if (engine.failed) return { module: "unsupported", reason: engine.reason || "load_failed" };
    if (engine.active) return { module: "active", reason: "" };
    if (engine.startFailed) return { module: "unsupported", reason: engine.statusReason || "activate_failed" };
    return { module: "loading", reason: engine.loaded ? (engine.statusReason || engine.status || "starting") : "not_started" };
  }
  function engineBrief() {
    return { role: engine.role, status: engine.status || "", reason: engine.statusReason || "" };
  }
  /* 「行情芯片资产」的可选品种：两处设置界面共用这一条来源（浮层面板读状态文件的 chipChoices，行情视图设置页读
   * settings 快照的 chipChoices）——自选顺序＋当前芯片品种（去重；自选为空时只有当前品种）。名字取目录的双语名，
   * 目录里没有（引擎未加载 / 已移除的自定义资产）回落 id 尾段——如实显示，不造名。 */
  function chipChoiceRows() {
    const ids = cfg.market_watchlist.items.slice();
    if (cfg.market_chip_instrument && ids.indexOf(cfg.market_chip_instrument) < 0) ids.unshift(cfg.market_chip_instrument);
    return ids.map((id) => {
      const ins = instrumentOf(id);
      return { id, name: nameOf(ins, id), symbol: ins && typeof ins.symbol === "string" && ins.symbol !== "" ? ins.symbol : null };
    });
  }
  function buildStatusFile() {
    const st = moduleState();
    const credentialSet = {};
    for (const id of PROVIDER_IDS) if (credentialModeOf(id) !== "none") credentialSet[id] = !!credentials.get(id);
    return {
      schema: SCHEMA_STATUS,
      version: MARKET_CONFIG_VERSION,
      updatedAt: Date.now(),
      pid: process.pid,
      generation: mountGen,
      configRevision: mountGen,
      module: { enabled: cfg.market_enabled, state: st.module, reason: st.reason },
      engine: Object.assign(engineBrief(), { generation: engine.generation }),
      platform: process.platform,
      providers: PROVIDER_IDS.map((id) => {
        const gate = providerGate(id);
        return { id, admission: admissionOf(id), enabled: !!(cfg.market_providers[id] && cfg.market_providers[id].enabled === true),
          ...(credentialModeOf(id) !== "none" ? { credentialSet: !!credentials.get(id) } : {}),
          registered: gate.registered, gateReason: gate.gateReason };
      }),
      credentialSet,
      chip: chipBrief(),
      /* 面板「行情芯片资产」下拉的选项（v800 设置对齐）：与 settings 快照的 chipChoices 同一条来源（chipChoiceRows），
       * 这里只给面板语言的名字。 */
      chipChoices: chipChoiceRows().map((r) => ({ id: r.id, name: locale === "en-US" ? r.name.en : r.name.zh })),
      limits: { watchlistMax: WATCHLIST_MAX, highFreqMax: HIGH_FREQ_MAX },
    };
  }
  function writeStatusFile(force) {
    if (zeroPatch || deactivated) return false;   // Zero-Patch 零足迹（也不排尾随写定时器）；停用后不再写（状态文件已删，不补回来）
    const now = Date.now();
    if (!force && now - statusLastWriteAt < MARKET_STATUS_THROTTLE_MS) {
      if (!statusTimer) {   // 节流窗口内的尾随写：窗口走完补一拍，落最终状态
        statusTimer = setTimeout(() => { statusTimer = null; writeStatusFile(true); }, MARKET_STATUS_THROTTLE_MS - (now - statusLastWriteAt));
        if (typeof statusTimer.unref === "function") statusTimer.unref();
      }
      return false;   // 这一拍没写（尾随写会补）：要「此刻已落盘」的调用方按未写计
    }
    statusLastWriteAt = Date.now();
    syncEngineState();
    try { atomicWriteText(runtimeDir, MARKET_STATUS_FILE, JSON.stringify(buildStatusFile())); } catch { diag("status_write_failed"); return false; }
    return true;   // 芯片通道的投递凭证：状态文件确已落盘（浮层读的就是它）
  }

  /* ---- 芯片：文案随状态文件下发（不走宿主插槽：宿主 Radix tooltip 遇滚动即收，浮层自绘悬停卡）。
   * 数据来源两条：引擎推送事件后的回读（pullBackground）与兜底定时拉取。 ---- */
  let lastChipBuilt = null;      // 最近一次芯片文案（同内容不重写状态文件，tick 之间零写放大）
  let lastChipBuiltId = null;    // 上面那份文案属于哪个资产：换品种 / 换台后，旧资产的文案不得再落进状态文件
  let chipTakeover = null;       // 预警临时接管 { text, tooltip, until }
  let takeoverTimer = null;
  const chipLive = () => cfg.market_enabled && cfg.market_chip_enabled && cfg.market_chip_mode !== "hidden";
  /* 轮播档（rotate）：芯片按已关注资产（自选顺序）轮流显示，每个停留 chipRotateMs；自选为空时只显示芯片品种。
   * 只有轮播档才有这个定时器（其余档零成本）；预警接管期间不换台；常热集合只保温当前窗口，大自选不整表常热。 */
  let chipRotateIdx = 0;
  let chipRotateTimer = null;
  const rotateLive = () => chipLive() && cfg.market_chip_mode === "rotate";
  /* multi 档（LK-12）：上台集合＝自选顺序（highFreq 优先）前 3 只，静态拼接、零定时器。
   * 归一已保证 multi 生效时自选 ≥2；自选恰为 2 就显示 2 只（不用芯片品种补位——不显用户没选的资产）。 */
  const multiLive = () => chipLive() && cfg.market_chip_mode === "multi";
  function multiPool() {
    const items = uniqueIds(cfg.market_watchlist.items.slice());
    const hf = cfg.market_watchlist.highFreq.filter((id) => items.indexOf(id) >= 0);
    return hf.concat(items.filter((id) => hf.indexOf(id) < 0)).slice(0, 3);
  }
  function rotatePool() {
    const items = uniqueIds(cfg.market_watchlist.items.slice());
    if (items.length) return items;
    return schedulableId(cfg.market_chip_instrument) ? [cfg.market_chip_instrument] : [];
  }
  function rotateWindowIds() {
    const pool = rotatePool();
    const start = Math.floor(chipRotateIdx / CHIP_ROTATE_STRIDE) * CHIP_ROTATE_STRIDE;
    return pool.slice(start, start + CHIP_ROTATE_WINDOW);
  }
  const chipDisplayId = () => (rotateLive() ? (rotatePool()[chipRotateIdx] || cfg.market_chip_instrument) : cfg.market_chip_instrument);
  function stopRotateTimer() {
    if (chipRotateTimer) { clearTimeout(chipRotateTimer); chipRotateTimer = null; }
  }
  function ensureRotateTimer() {
    if (chipRotateTimer) return;
    if (!rotateLive() || deactivated || !engine.active) return;
    chipRotateTimer = setTimeout(() => { chipRotateTimer = null; void rotateChipStep(); }, chipRotateMs);
    if (typeof chipRotateTimer.unref === "function") chipRotateTimer.unref();
  }
  async function rotateChipStep() {
    if (!rotateLive() || deactivated || !engine.active) return;
    if (chipTakeover) { ensureRotateTimer(); return; }   // 接管期间不换台：到期后的下一拍再轮
    const pool = rotatePool();
    const cur = pool.indexOf(chipDisplayId());
    chipRotateIdx = pool.length ? (cur < 0 ? 0 : (cur + 1) % pool.length) : 0;
    subscribeHot();                                    // 窗口可能要后移（按签名去重：没变不重订）
    // 旧台的文案由 chipBrief 按资产归属挡掉：换台途中状态文件不会闪一下空
    try { await pullBackground(); } catch { /* ignore */ }
    ensureRotateTimer();
  }
  function chipResultOf(env) {
    return { data: env && env.quote ? env.quote : null, source: env && env.source, timing: env && env.timing,
      quality: env && env.quality, error: env && env.error ? env.error : null };
  }
  function updateChipFromResult(result) {
    if (!result) return;
    if (chipTakeover) return;   // 接管期间不改文案（到期由定时器放回）
    const stale = Boolean(result.error);
    const id = chipDisplayId();
    const mode = rotateLive() ? "fixed" : cfg.market_chip_mode;   // 轮播档每台用标准文案
    const built = buildChipText({ mode, locale, instrumentId: id, result, stale,
      label: assetLabel(id, instrumentOf(id)),
      template: cfg.market_chip_template,
      prefix: mode === "detail" ? chipPortfolioPrefix() : null });   // LF-104 前缀只在 multi/detail 生效（契约口径）
    /* hidden 档 buildChipText 回 null：清载荷落盘一次即止 */
    if (!built) {
      if (lastChipBuilt) { lastChipBuilt = null; writeStatusFile(false); }
      return;
    }
    /* 同内容不重写状态文件（tick 之间价格/时间未变时零写放大） */
    if (lastChipBuiltId === id && lastChipBuilt && lastChipBuilt.text === built.text && lastChipBuilt.tooltip === built.tooltip) return;
    lastChipBuilt = built;
    lastChipBuiltId = id;
    writeStatusFile(false);
  }
  /* multi 档（LK-12）：一次拍齐上台 3 只的报价（常热集合已含 multiPool），静态拼接落盘；无轮播定时器。 */
  function updateChipMulti(envs) {
    if (chipTakeover) return;
    const rows = multiPool().map((id) => {
      let env = envs.get(id);
      if (env && env.quote == null && env.error && errOf(env.error).code !== "cancelled") env = lastGoodQuoteOf(id, errOf(env.error)) || env;
      return { instrumentId: id, label: assetLabel(id, instrumentOf(id)), result: chipResultOf(env) };
    });
    if (!rows.length) return;
    const built = buildChipText({ mode: "multi", locale, rows, template: cfg.market_chip_template,
      prefix: chipPortfolioPrefix(), watchCount: uniqueIds(cfg.market_watchlist.items.slice()).length });
    if (lastChipBuiltId === "multi" && lastChipBuilt && lastChipBuilt.text === built.text && lastChipBuilt.tooltip === built.tooltip) return;
    lastChipBuilt = built;
    lastChipBuiltId = "multi";
    writeStatusFile(false);
  }
  function chipBrief() {
    if (!chipLive()) return null;
    const t = chipTakeover;
    const briefId = multiLive() ? "multi" : chipDisplayId();   // multi 档的归属键是档位不是单资产
    const mine = lastChipBuilt && lastChipBuiltId === briefId ? lastChipBuilt : null;   // 不是当前上台资产/档位的文案不出
    return {
      text: t ? t.text : (mine ? mine.text : null),
      tooltip: t ? t.tooltip : (mine ? mine.tooltip : null),
      mode: cfg.market_chip_mode, enabled: true, at: t ? t.at : Date.now(), takeover: !!t,
    };
  }
  /* LF-104：chip 盈亏摘要前缀（「资产 ¥x.x x.x%」）。双门：opt-in（配置 true）且隐私关（privacy on 时归一已按
   * false 生效，这里纵深防御再判一次）；无组合 / 账本缺席 / 损坏 / 回放失败 / 无一组合可计入 → null（前缀缺席）。
   * 数值与 portfolio 分节同源（ledgerReplayShared 复用同一次 replay，节流窗内不重复回放）：
   * 资产＝CNY 基准组合的持仓成本合计（市值口径未冻结，不造估值）；百分比＝已实现盈亏（realizedBase）÷成本
   * （成本为 0 时百分比缺席）。逐组合缺成本基 / 缺基准币已实现的整组不计入（不混币种、不做汇率换算）。 */
  function chipPortfolioPrefix() {
    if (cfg.market_chip_portfolio_summary !== true || cfg.market_privacy_mode === true) return null;
    const la = ledgerApiOf();
    if (!la || typeof la.add !== "function") return null;
    const shared = ledgerReplayShared();
    const loaded = shared.loaded;
    const rp = shared.rp;
    if (loaded.state !== "ok" || !loaded.doc || !loaded.doc.portfolios.length || !rp || !rp.ok) return null;
    let cost = null;
    let realized = null;
    for (const p of loaded.doc.portfolios) {
      if (!p || p.baseCurrency !== "CNY") continue;
      const st = rp.totals ? rp.totals[p.id] : null;
      if (!st) continue;
      const open = rp.positions.filter((pos) => pos.portfolioId === p.id && (pos.qty > 0n || pos.cost !== 0n));
      let c = "0";
      let cOk = true;
      for (const pos of open) {
        if (pos.costBase == null) { cOk = false; break; }
        c = la.add(c, pos.costBase);
      }
      if (!cOk) continue;
      const r = st.realizedBase != null ? st.realizedBase : null;
      if (r == null) continue;
      cost = la.add(cost == null ? "0" : cost, c);
      realized = la.add(realized == null ? "0" : realized, r);
    }
    if (cost == null) return null;
    return chipPortfolioPrefixText(cost, realized, locale !== "en-US");
  }
  /* 预警投递：芯片临时接管（唯一已验证通道）。文案中性、不带涨跌着色（浮层按 takeover 照显）。
     文案从结构化字段拼：规则有标题用标题，没有标题按类型给一句可读的条件说明——不用引擎的 message 串
     （那是「标题 @资产 id」的日志形态，直接给用户看会重复标题并露出内部 id）。 */
  const ALERT_HEADLINE = {
    price_cross_up: ["上穿 {t}", "crossed above {t}"],
    price_cross_down: ["下穿 {t}", "crossed below {t}"],
    pct_change: ["涨跌幅达 {t}%", "{t}% move"],
    short_volatility: ["短线波动加剧", "volatility spike"],
    period_high_low: ["突破近期高／低点 {t}", "broke recent high/low {t}"],
    calendar_before: ["事件 {t} 分钟后开始", "event in {t} min"],
    trading_clock: ["交易时点临近（{t} 分钟）", "session boundary in {t} min"],
  };
  const calendarTitleById = new Map();   // 最近一次日历取回的事件标题（预警接管文案用；事件 id → 标题）
  function alertHeadline(p) {
    const t = p && typeof p.title === "string" && p.title.trim() ? p.title.trim() : "";
    if (t) return t;
    const row = p ? ALERT_HEADLINE[p.type] : null;
    return row ? row[locale !== "en-US" ? 0 : 1].replace("{t}", String(p.threshold != null ? p.threshold : "")) : String((p && p.type) || "预警");
  }
  function deliverAlert(payload) {
    if (!chipLive() || deactivated) return false;   // 无真实通道不投递：预警引擎记 failed
    const p = payload && typeof payload === "object" ? payload : {};
    const priceType = PRICE_ALERT_TYPES.indexOf(p.type) >= 0;
    const id = priceType ? p.instrumentId : null;
    const label = id ? assetLabel(id, instrumentOf(id)) : null;
    const subject = label ? (label.zh || label.symbol)
      : (p.type === "calendar_before" ? (calendarTitleById.get(p.eventId) || String(p.eventId || "")) : String(p.exchange || ""));
    const priceText = label && p.price != null ? formatPrice(p.price, label.decimals) : "";
    const text = ("⚠ " + ((label && (label.short || label.symbol)) || subject || "预警") + (priceText ? " " + priceText : "")).slice(0, CHIP_TEXT_MAX);
    const d = new Date();
    const hm = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    const tooltip = [alertHeadline(p), subject, priceText, hm].filter(Boolean).join(" · ").slice(0, CHIP_TIP_MAX);
    chipTakeover = { text, tooltip, at: Date.now(), until: Date.now() + takeoverMs };
    if (takeoverTimer) clearTimeout(takeoverTimer);
    takeoverTimer = setTimeout(() => {
      takeoverTimer = null;
      chipTakeover = null;
      writeStatusFile(true);   // 接管到期：放回常规芯片文案（强制写，不吃节流）
    }, takeoverMs);
    if (typeof takeoverTimer.unref === "function") takeoverTimer.unref();
    const written = writeStatusFile(true);   // 强制写：预警接管是高优先级载荷，不吃 1 秒节流（节流会让接管晚到、短接管甚至整段落空）
    scheduleNotify();
    return written;   // 如实回执：状态文件没写进去＝没交到芯片通道（引擎按失败处理，不记 notified）
  }

  /* ---- 预警引擎（core/07 纯函数状态机）：本模块只做接线——规则落配置文件的 market_alerts，
   * 样本来自每次报价回读，投递走芯片临时接管（唯一已验证通道；通道不可用时规则照常评估、只记历史）。 ---- */
  let alertEngine = null;
  let alertQuietKey = "";
  let alertEnabled = null;
  const PRICE_ALERT_TYPES = ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low"];
  const alertsArmed = () => cfg.market_enabled && cfg.market_alerts.enabled === true;
  const liveRules = (types) => cfg.market_alerts.rules.filter((r) => isPlainObject(r) && types.indexOf(r.type) >= 0 && r.enabled !== false);
  function ensureAlertEngine() {
    if (alertEngine) return alertEngine;
    const c = coreOf();
    if (!c || !c.alerts || typeof c.alerts.createEngine !== "function") return null;
    alertEngine = c.alerts.createEngine({ maxRules: ALERT_RULES_MAX, maxNotifyPerMin: ALERT_NOTIFY_PER_MIN, deliver: deliverAlert });
    syncAlertEngine(true);
    return alertEngine;
  }
  /* 规则同步（增量）。引擎没有「改规则」接口，setRules 会把全部规则重置回 ARMING——所以只动真变了的那一条：
   * 新增 → addRule；持久化字段变了 → 换新（删＋加，新修订＝新去重键）；只有启用位变了 → toggle（重置基线）；
   * 配置没变的规则一律以引擎状态为准（一次性规则触发后引擎自己转的 DISABLED 不被改回）。 */
  let alertSynced = new Map();        // id → { key：持久化字段指纹（不含启用位）, enabled }
  let alertDefaultCooldown = null;    // 上次同步时的缺省冷却（分钟）：改了要换新没显式设冷却的规则
  const configAlertRules = () => cfg.market_alerts.rules.filter((r) => isPlainObject(r) && typeof r.id === "string" && r.id);
  const ruleKey = (r) => stableKeyStringify([r.type, r.instrumentId, r.eventId, r.exchange, r.threshold, r.direction, r.oneShot,
    r.cooldownMin, r.requireMarketOpen, r.windowSamples, r.title, r.revision]);
  /* 冷却缺省值是引擎的构造参数、运行期改不了：把「未显式设冷却」的规则按当前缺省值物化成 cooldownMs 再交给引擎。 */
  const materializeRule = (r) => Object.assign({}, r, { cooldownMs: Number.isSafeInteger(r.cooldownMin) && r.cooldownMin >= 0
    ? r.cooldownMin * 60000 : cfg.market_alerts.defaultCooldownMin * 60000 });
  function syncAlertEngine(force) {
    const a = alertEngine;
    if (!a) return;
    const al = cfg.market_alerts;
    const quietKey = al.quietStart + "|" + al.quietEnd;
    const enabled = alertsArmed();
    if (force || quietKey !== alertQuietKey) { a.setQuietHours(al.quietStart, al.quietEnd); alertQuietKey = quietKey; }
    const list = configAlertRules();
    const cooldownChanged = alertDefaultCooldown !== null && alertDefaultCooldown !== al.defaultCooldownMin;
    if (force || cooldownChanged) {
      /* 全量重建也不复活「引擎已停用、停用态还没落盘」的一次性规则（S8 审查 C-F5）：与增量路径同一口径——
         配置没变的规则以引擎状态为准。只认同 id 同修订：重新启用会抬修订，那是要重新布防的。 */
      const engNow = new Map(a.getRules().map((r) => [r.id, r]));
      a.setRules(list.map((r) => {
        const m = materializeRule(r);
        const cur = engNow.get(r.id);
        if (cur && cur.revision === m.revision && cur.enabled === false) m.enabled = false;
        return m;
      }));
      alertSynced = new Map(list.map((r) => [r.id, { key: ruleKey(r), enabled: r.enabled !== false }]));
    } else {
      const eng = new Map(a.getRules().map((r) => [r.id, r]));
      const seen = new Set();
      for (const r of list) {
        seen.add(r.id);
        const key = ruleKey(r);
        const on = r.enabled !== false;
        const prev = alertSynced.get(r.id);
        if (!prev || !eng.has(r.id) || prev.key !== key) {
          if (eng.has(r.id)) a.removeRule(r.id);
          a.addRule(materializeRule(r));   // 引擎拒收的（形态不合法）不在这里另记：alertRuleViews 按「同步过、引擎里没有」如实标无效
          alertSynced.set(r.id, { key, enabled: on });
        } else if (prev.enabled !== on) {
          a.toggleRule(r.id, on);
          alertSynced.set(r.id, { key, enabled: on });
        }
      }
      for (const id of Array.from(alertSynced.keys())) {
        if (seen.has(id)) continue;
        a.removeRule(id);
        alertSynced.delete(id);
      }
    }
    alertDefaultCooldown = al.defaultCooldownMin;
    if (force || enabled !== alertEnabled) { a.setEnabled(enabled); alertEnabled = enabled; }
  }
  /* 规则的对外形状：持久化字段（配置文件）＋运行态（预警引擎）。引擎不在时运行态按配置推（启用＝ARMING）；
   * 引擎在、却没收下这条规则（配置里形态不合法）＝INVALID：如实说它布不了防，不按「已启用」推成 ARMING。 */
  function alertRuleViews() {
    const runtime = alertEngine ? new Map(alertEngine.getRules().map((r) => [r.id, r])) : new Map();
    /* 引擎在、这条规则同步过、引擎里却没有它 ＝ 形态不合法被拒收（S8 审查 C-F7；不另记集合，免得滞留）。
     * 调用点只在引擎里查不到这条规则时问它，所以这里不必再查引擎；预警核心不在时 alertSynced 是空表，
     * 「按配置推」的规则不会被误标成无效。 */
    const rejected = (id) => alertSynced.has(id);
    return cfg.market_alerts.rules.map((raw) => {
      const rt = runtime.get(raw.id) || null;
      const cooldownMin = Number.isSafeInteger(raw.cooldownMin) && raw.cooldownMin >= 0 ? raw.cooldownMin : cfg.market_alerts.defaultCooldownMin;
      return {
        id: raw.id, revision: rt ? rt.revision : (Number.isSafeInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1),
        type: raw.type, instrumentId: raw.instrumentId != null ? raw.instrumentId : null, eventId: raw.eventId != null ? raw.eventId : null,
        exchange: raw.exchange != null ? raw.exchange : null, threshold: raw.threshold != null ? raw.threshold : null,
        direction: raw.direction != null ? raw.direction : null, oneShot: raw.oneShot === true,
        cooldownMs: rt ? rt.cooldownMs : cooldownMin * 60000, enabled: rt ? rt.enabled : raw.enabled !== false,
        requireMarketOpen: raw.requireMarketOpen === true, windowSamples: rt ? rt.windowSamples : 20,
        title: raw.title != null ? String(raw.title) : raw.type,
        state: rt ? rt.state : (rejected(raw.id) ? "INVALID" : (alertsArmed() && raw.enabled !== false ? "ARMING" : "DISABLED")),
      };
    });
  }
  /* complete＝这批信封覆盖了全部常热资产（后台回读）。为 true 时，本轮没拿到有效报价的规则资产喂一个空价样本：
   * 引擎把这些规则退回 ARMING——恢复后的首个 fresh 样本只重新建基线，不拿断网前的价格当 prev 去比（不补发断网期间的穿越）。
   * 单资产回读（详情页的保底报价）不带 complete：不能把「这一批里没有」当成断口。 */
  function feedAlerts(envs, complete) {
    const a = alertEngine;
    if (!a || !alertsArmed()) return;
    const quoted = new Set();
    for (const [id, env] of envs) {
      if (!env || !env.quote || env.quote.price == null) continue;
      quoted.add(id);
      const ins = instrumentOf(id);
      a.evaluateQuote({ instrumentId: id, price: env.quote.price, quality: env.quality ? env.quality.freshness : null,
        source: env.source ? env.source.providerId : null, unit: env.quote.quoteUnit != null ? env.quote.quoteUnit : (ins ? ins.quoteUnit : null),
        adjustment: null, marketStatus: env.quality ? env.quality.marketStatus : null, generation: engine.generation });
    }
    if (complete) {
      for (const r of liveRules(PRICE_ALERT_TYPES)) {
        if (quoted.has(r.instrumentId)) continue;
        a.evaluateQuote({ instrumentId: r.instrumentId, price: null, quality: "unknown", generation: engine.generation });
      }
    }
    persistOneShotFired();
  }
  /* 一次性规则送达后引擎自己转 DISABLED（没送达的不作废，见预警状态机）：把这份停用态落回配置——否则下一次规则重载
   * （改设置 / 重启）会把它重新布防。只看「配置里仍启用、引擎里已停用」的一次性规则。 */
  function persistOneShotFired() {
    const a = alertEngine;
    if (!a || deactivated) return;
    const off = new Set(a.getRules().filter((r) => r.oneShot === true && r.enabled === false).map((r) => r.id));
    if (!off.size) return;
    const fired = cfg.market_alerts.rules.filter((raw) => raw && raw.oneShot === true && raw.enabled !== false && off.has(raw.id)).map((raw) => raw.id);
    if (!fired.length) return;
    void updateConfigFromAction((c) => {
      /* 锁内复核引擎现值：快照与落盘之间用户若已把这条规则重新启用（引擎已重新布防），这里不得把它改回停用 */
      const live = new Map(a.getRules().map((x) => [x.id, x]));
      for (const id of fired) {
        const r = c.market_alerts.rules.find((x) => x && x.id === id);
        const now = live.get(id);
        if (r && r.enabled !== false && (!now || now.enabled === false)) r.enabled = false;
      }
    }).catch(() => { /* ignore */ });
  }
  async function evaluateCalendarAlerts() {
    if (!alertEngine || !alertsArmed() || !liveRules(["calendar_before"]).length) return;
    const w = defaultCalendarWindow(7);
    const res = await queryEngine({ capability: "calendar.economic", params: { fromMs: w.fromMs, toMs: w.toMs } });
    if (res && Array.isArray(res.data)) {
      rememberCalendarTitles(res.data);   // 提前提醒触发时，接管文案用得上事件标题
      alertEngine.evaluateCalendar(res.data);
    }
  }
  /* 记下事件标题（id → 标题），供预警接管文案把事件 id 说成人话；只留最近一批（≤500） */
  function rememberCalendarTitles(events) {
    calendarTitleById.clear();
    for (const e of events.slice(0, 500)) {
      if (!e || typeof e.id !== "string" || !e.id) continue;
      const t = locale === "en-US" && typeof e.titleEn === "string" && e.titleEn ? e.titleEn : e.title;
      if (typeof t === "string" && t) calendarTitleById.set(e.id, t.slice(0, 60));
    }
  }
  function evaluateClockAlerts() {
    const rules = alertEngine && alertsArmed() ? liveRules(["trading_clock"]) : [];
    if (!rules.length) return;
    const c = coreOf();
    if (!c || !c.clock || typeof c.clock.get !== "function") return;
    for (const r of rules) {
      if (typeof r.exchange !== "string" || !r.exchange) continue;
      try { alertEngine.evaluateClock(c.clock.get(String(r.exchange).slice(0, 12), Date.now())); } catch { /* ignore */ }
    }
  }

  /* ---- 采集需求（契约 §6）：按视图实例登记；另有「常热」订阅管芯片与预警。 ----
   * 引擎排程按「需求里的能力 × 资产」逐项展开（quote.batch 按订阅合并成一次批量），所以视图需求按能力族拆开登记：
   * 报价一份（可见行 ∪ 高频 ∪ 芯片品种 ∪ 详情资产）、图表一份（只带当前详情的资产）、日历与资讯各一份（不带资产）。
   * 合成一份会让日历 / 资讯按行数重复排程、图表按行数逐个取数。各份按签名去重：集合没变不重订（续约拍强制换新租约）。 ---- */
  /* 引擎只接受目录内资产：有 core 时本地判定；没有 core（替身引擎）无从判定，原样交给引擎裁决。 */
  const schedulableId = (id) => (coreOf() ? !!instrumentOf(id) : typeof id === "string" && !!id && ID_RE.test(id));
  const uniqueIds = (list) => list.filter((id, i) => typeof id === "string" && !!id && list.indexOf(id) === i && schedulableId(id));
  /* 常热集合：芯片品种、启用中预警规则的资产；有视图打开时再加自选高频（视图隐藏 / 降后台期间也保持热）。 */
  function hotIds() {
    const ids = [];
    if (chipLive()) ids.push(...(rotateLive() ? rotateWindowIds() : multiLive() ? multiPool() : [cfg.market_chip_instrument]));   // 轮播/多只档：保温上台窗口
    for (const r of liveRules(PRICE_ALERT_TYPES)) ids.push(r.instrumentId);
    if (views.size) ids.push(...cfg.market_watchlist.highFreq);
    return uniqueIds(ids);
  }
  /* 后台集合（视图降后台时的需求）：芯片品种 ∪ 高频 ∪ 启用中预警规则的资产。 */
  function backgroundIds() {
    const ids = [];
    if (chipLive()) ids.push(...(rotateLive() ? rotateWindowIds() : multiLive() ? multiPool() : [cfg.market_chip_instrument]));
    for (const id of cfg.market_watchlist.highFreq) ids.push(id);
    for (const r of liveRules(PRICE_ALERT_TYPES)) ids.push(r.instrumentId);
    return uniqueIds(ids);
  }
  function subscribeHot() {
    if (!engine.active || !engine.L || typeof engine.L.subscribe !== "function") return;
    const ids = cfg.market_enabled ? hotIds() : [];
    // 轮播档不把当前台标成快轮：否则每次换台快轮集合都变＝每 10 秒重订一次
    const fastIds = ids.filter((id) => (!rotateLive() && id === cfg.market_chip_instrument) || cfg.market_watchlist.highFreq.indexOf(id) >= 0);
    const key = engine.role + "|" + engine.generation + "|" + stableKeyStringify([ids, fastIds]);
    if (engine.hotDemand && engine.hotKey === key) return;   // 集合没变不重订（配置变更 / 启动收尾会反复到这里）
    try { if (engine.hotDemand) engine.hotDemand.unsubscribe(); } catch { /* ignore */ }
    engine.hotDemand = null;
    engine.hotKey = key;
    if (!ids.length) return;
    try {
      engine.hotDemand = engine.L.subscribe({ visibility: "visible", capabilities: ["quote.batch"], ids, priority: 0, expiresAt: null, fastIds });
      if (!engine.hotDemand) engine.hotKey = "";   // 被引擎拒收（peer 无推送 / 资产不在引擎目录）：下次调用再试，不把空手当已登记
    } catch { diag("hot_subscribe_failed"); engine.hotKey = ""; }
  }
  /* 视图的需求清单（按能力族拆分，见上）。可见＝视图上报 visible 且 32 秒内有续报；否则降后台（只要报价）。 */
  function viewDemandSpecs(vs) {
    const visible = vs.visible && Date.now() - vs.reportedAt <= VIEW_REPORT_STALE_MS;
    const highFreq = cfg.market_watchlist.highFreq;
    if (!visible) {
      const bg = uniqueIds(backgroundIds());
      return [{ kind: "quote", visibility: "background", capabilities: ["quote.batch"], ids: bg, params: {},
        fastIds: highFreq.filter((id) => bg.indexOf(id) >= 0), expiresAt: null }];
    }
    const lease = Date.now() + viewLeaseMs;   // 有界租约：到期由续约定时器重订
    const wanted = vs.rows.slice();
    for (const id of highFreq) if (wanted.indexOf(id) < 0) wanted.push(id);
    if (chipLive()) wanted.push(...(rotateLive() ? rotateWindowIds() : [cfg.market_chip_instrument]));
    const d = vs.detail;
    const ins = d && typeof d.instrumentId === "string" ? instrumentOf(d.instrumentId) : null;
    const period = d && ALL_PERIODS.indexOf(d.period) >= 0 ? d.period : "intraday";
    if (ins && ins.kind !== "macro") wanted.push(ins.id);
    const ids = uniqueIds(wanted);
    const fastIds = highFreq.filter((id) => ids.indexOf(id) >= 0);
    const specs = [{ kind: "quote", visibility: "visible", capabilities: ["quote.batch"], ids, params: {}, fastIds, expiresAt: lease }];
    /* 只订引擎可排程的能力：周/月 K 走 chart.ohlc（按当前周期）；宏观观测序列不在可排程表里，详情快照按需取。
       资产在目录里但当前门下没有该周期的源（目录可用 ≠ 图表可用）时不登记——登记了引擎也无从排程 */
    if (ins && ins.kind !== "macro") {
      const kline = KLINE_PERIODS.indexOf(period) >= 0;
      const cov = coverageOf(ins.id);
      if (!cov || listLen(cov[kline ? "chart.ohlc" : "chart.intraday"]) > 0) {
        specs.push(kline
          ? { kind: "chart", visibility: "visible", capabilities: ["chart.ohlc"], ids: [ins.id], params: { "chart.ohlc": { limit: 180, interval: period } }, fastIds: [], expiresAt: lease }
          : { kind: "chart", visibility: "visible", capabilities: ["chart.intraday"], ids: [ins.id], params: { "chart.intraday": { range: period === "intraday" ? "1d" : period } }, fastIds: [], expiresAt: lease });
      }
    }
    if (vs.page === "calendar") {
      const w = vs.calendar && Number.isSafeInteger(vs.calendar.fromMs) && Number.isSafeInteger(vs.calendar.toMs) ? vs.calendar : defaultCalendarWindow(7);
      specs.push({ kind: "calendar", visibility: "visible", capabilities: ["calendar.economic"], ids: [], params: { "calendar.economic": { fromMs: w.fromMs, toMs: w.toMs } }, fastIds: [], expiresAt: lease });
    }
    if (vs.page === "news" || vs.news === true) {
      specs.push({ kind: "news", visibility: "visible", capabilities: ["news.feed"], ids: [], params: { "news.feed": { limit: 20 } }, fastIds: [], expiresAt: lease });
    }
    /* LeekFund 需求族（契约 §7，2026-12-16）：基金页可见 → fund.nav.latest（披露 TTL）；数据中心可见 →
     * disclosure.list（带当前 list）。引擎可排程表尚未含这两能力时 subscribe 过滤后拒收（diag 计数，
     * 下次调用再试）——与既有「镜像被拒」同机制；隐藏即停由 specs 重建自然摘除。 */
    if (vs.funds === true) {
      const fundIds = uniqueIds((vs.rows || []).filter((id) => FUND_ID_RE.test(id))).slice(0, 32);
      if (fundIds.length) {
        specs.push({ kind: "funds", visibility: "visible", capabilities: ["fund.nav.latest"], ids: fundIds,
          params: { "fund.nav.latest": { instrumentIds: fundIds } }, fastIds: [], expiresAt: lease });
      }
    }
    if (vs.dc && typeof vs.dc.list === "string") {
      specs.push({ kind: "dc", visibility: "visible", capabilities: ["disclosure.list"], ids: [],
        params: { "disclosure.list": { list: vs.dc.list } }, fastIds: [], expiresAt: lease });
    }
    return specs;
  }
  function resubscribeView(vs, force) {
    if (!engine.active || !engine.L || typeof engine.L.subscribe !== "function") return;
    ensureLeaseTimer();   // 引擎活跃且有视图存续：续约拍常驻（视图还没上报时按后台需求登记）
    const specs = viewDemandSpecs(vs);
    // 签名不含 expiresAt：续约＝同集合换新租约（force）
    const key = engine.role + "|" + engine.generation + "|" + stableKeyStringify(specs.map((s) => [s.kind, s.visibility, s.capabilities, s.ids, s.params, s.fastIds]));
    vs.mode = specs[0].visibility;
    const subs = vs.subs || new Map();
    if (!force && vs.key === key && specs.every((s) => subs.has(s.kind))) return;   // 需求没变且各份都在：不重订
    const next = new Map();
    for (const s of specs) {
      const old = subs.get(s.kind) || null;
      const keep = !force && vs.key === key && old ? old : null;   // 同集合：只补上次被拒的那一份，不动在册的
      if (keep) { next.set(s.kind, keep); continue; }
      if (old) { try { old.unsubscribe(); } catch { /* ignore */ } }
      try {
        const sub = engine.L.subscribe({ visibility: s.visibility, capabilities: s.capabilities, ids: s.ids, priority: 0,
          expiresAt: s.expiresAt, params: s.params, fastIds: s.fastIds });
        if (sub) next.set(s.kind, sub);
        else diag("view_subscribe_rejected");   // 镜像与引擎可排程表漂移 / 资产不在引擎目录：记诊断，下次调用再补
      } catch { diag("view_subscribe_failed"); }
    }
    for (const [kind, sub] of subs) if (!next.has(kind)) { try { sub.unsubscribe(); } catch { /* ignore */ } }
    vs.subs = next;
    vs.key = key;
    ensureLeaseTimer();   // 有视图需求在册就必须续约：租约到期引擎即回收，没人续＝视图静默断流
  }
  function resubscribeAllViews() {
    for (const vs of views.values()) resubscribeView(vs, false);
  }
  /* 续约拍（30 秒）：按新租约重订（引擎需求表以 expiresAt 回收、无独立 renew 通道）；超 32 秒无续报的视图在这一拍降后台——
   * 图表、资讯、日历停采。 */
  function ensureLeaseTimer() {
    if (engine.leaseTimer) return;
    if (!engine.active || deactivated || !views.size) return;
    engine.leaseTimer = setInterval(() => {
      if (deactivated || !engine.active) return;
      // 可见视图（带租约的需求）强制换新租约；后台视图没有租约，集合没变就不动它
      for (const vs of views.values()) resubscribeView(vs, vs.mode === "visible");
    }, viewRenewMs);
    if (typeof engine.leaseTimer.unref === "function") engine.leaseTimer.unref();
  }
  function releaseAllDemands() {
    try { if (engine.hotDemand && typeof engine.hotDemand.unsubscribe === "function") engine.hotDemand.unsubscribe(); } catch { /* ignore */ }
    engine.hotDemand = null;
    engine.hotKey = "";
    for (const vs of views.values()) {
      for (const sub of vs.subs ? vs.subs.values() : []) { try { if (sub && typeof sub.unsubscribe === "function") sub.unsubscribe(); } catch { /* ignore */ } }
      vs.subs = new Map();
      vs.key = "";
      vs.mode = "background";
    }
    if (engine.leaseTimer) { clearInterval(engine.leaseTimer); engine.leaseTimer = null; }
    if (engine.hotTimer) { clearTimeout(engine.hotTimer); engine.hotTimer = null; }
    if (engine.pullTimer) { clearTimeout(engine.pullTimer); engine.pullTimer = null; }
  }

  /* ---- 后台回读：常热集合的报价回读（命中引擎缓存）→ 喂芯片与预警。触发：推送事件（去抖）、兜底定时、配置变更。 ---- */
  function scheduleBackgroundPull(delayMs) {
    if (engine.pullTimer) clearTimeout(engine.pullTimer);
    engine.pullTimer = setTimeout(() => { engine.pullTimer = null; void pullBackground(); }, delayMs);
    if (typeof engine.pullTimer.unref === "function") engine.pullTimer.unref();
  }
  async function pullBackground() {
    if (!engine.active || !engine.L || deactivated) return;
    if (syncEngineRole()) { subscribeHot(); resubscribeAllViews(); }   // 回读是持续运行的对账点：owner 失而复得后按新代际重订
    const ids = hotIds();
    if (ids.length) {
      const envs = await fetchQuoteRows(ids);
      const chipId = chipDisplayId();
      let chipEnv = envs.get(chipId);
      if (chipEnv && chipEnv.quote == null && chipEnv.error && errOf(chipEnv.error).code !== "cancelled") {
        chipEnv = lastGoodQuoteOf(chipId, errOf(chipEnv.error)) || chipEnv;
      }
      if (multiLive()) updateChipMulti(envs);
      else if (chipLive() && chipEnv) updateChipFromResult(chipResultOf(chipEnv));
      feedAlerts(envs, true);
    }
    if (alertsArmed()) { await evaluateCalendarAlerts(); evaluateClockAlerts(); }
    persistOneShotFired();
  }
  /* 兜底定时（刷新间隔）：peer 无推送、或推送丢失时芯片与预警仍有节奏；owner 下多半命中缓存。 */
  function scheduleHotTimer() {
    if (engine.hotTimer) { clearTimeout(engine.hotTimer); engine.hotTimer = null; }
    if (!engine.active || deactivated || !cfg.market_enabled) return;
    engine.hotTimer = setTimeout(() => {
      engine.hotTimer = null;
      void pullBackground().catch(() => { /* ignore */ }).then(() => scheduleHotTimer());
    }, cfg.market_refresh_base_seconds * 1000);
    if (typeof engine.hotTimer.unref === "function") engine.hotTimer.unref();
  }
  function attachEngineEvents(L) {
    if (engine.unsub || typeof L.onEvent !== "function") return;
    engine.unsub = L.onEvent((evt) => {
      try {
        if (!evt || typeof evt !== "object") return;
        if (evt.type === "update") {
          if (evt.capability === "quote.batch") scheduleBackgroundPull(300);   // 推送只带资产 id：回读缓存喂芯片与预警
          scheduleNotify();
        } else if (evt.type === "quota" || evt.type === "auth") {
          scheduleNotify();
        }
      } catch { /* ignore */ }
    });
  }
  /* 引擎角色 / 状态对账。owner 失而复得（多窗口竞争、纯引擎内部的回归）之后是一个新的服务实例，旧的
   * 订阅已随 fence 失效：代际或角色变了就按新代际重订，否则 owner 推送会退化成定时轮询。
   * 返回 true = 代际 / 角色刚变过。 */
  function syncEngineState() {
    if (!engine.active || !engine.L || typeof engine.L.state !== "function") return false;
    let st = null;
    try { st = engine.L.state(); } catch { return false; }
    if (!st) return false;
    const changed = st.generation !== engine.generation || st.role !== engine.role;
    engine.generation = Number.isFinite(st.generation) ? st.generation : engine.generation;
    engine.role = st.role || "none";
    engine.status = st.status || "";
    engine.statusReason = st.reason || "";
    return changed;
  }
  function syncEngineRole() {
    const changed = syncEngineState();
    if (changed) {
      quoteLastGood.clear();   // 新引擎实例＝新 last-good：旧代的报价不再顶上
      if (alertEngine) alertEngine.onGenerationChange(engine.generation);   // 代际变更：全部规则退回 ARMING 重建基线
      writeStatusFile(false);   // 状态文件里的引擎角色跟上
      scheduleNotify();
    }
    return changed;
  }

  /* ---- 引擎启动（异步，不占激活预算）。触发器：view / boot / config / credential。
   * 已活跃时只重下发配置；需求与定时器由 applyConfigObject 按签名去重维护，这里不重复登记。 ---- */
  async function startEngineIfNeeded(trigger) {
    if (!cfg.market_enabled || deactivated) return;
    engine.startTriggers.add(trigger);
    if (engine.failed) return;
    const L = ensureEngine();
    if (!L) return;
    // 环境结论（ENGINE_VERDICT_REASONS）已落：其余触发源不再重走启动。此前扩展加载 / 打开行情页 / 改设置 / 存凭据
    // 每来一个都重走一遍必败的 activate，各记一次 engine_start_failed、各打一条 error 日志，诊断页上「引擎启动失败 ×N」
    // 看着像 N 次真故障。总开关关再开（stopEngineSoft 清掉原因）之后照常重新问引擎。
    if (engine.startFailed && hasOwn(ENGINE_VERDICT_REASONS, engine.statusReason)) return;
    writeStatusFile(false);   // 已加载未活跃：面板显示「启动中」
    engine.startFailed = false;
    try {
      if (!engine.active) {
        syncCredentialsToEngine();   // 先凭据再激活：需凭据的源在登记装配时就要看到凭据
        if (typeof L.applyConfig === "function") L.applyConfig(engineConfig());
        if (typeof L.activate === "function") await L.activate();
        if (deactivated) {   // 启动在途时被停用：那时 engine.active 还是 false，deactivate() 没停到这次激活——在这里收尾
          try { if (typeof L.deactivate === "function") L.deactivate(); } catch { diag("engine_deactivate_failed"); }
          return;
        }
        // 起不来（平台不支持 / 端点不可用…）如实报：不进运行态，数据分节回 no_owner＋原因。
        // 先直接读一次状态判定（syncEngineState 只在运行态下对账，这时还不能用）
        let st0 = null;
        try { st0 = typeof L.state === "function" ? L.state() : null; } catch { st0 = null; }
        if (st0 && (st0.status === "failed" || st0.status === "disabled")) throw new Error("engine " + st0.status + ": " + (st0.reason || ""));
        engine.active = true;
        syncEngineState();
        attachEngineEvents(L);
        if (alertEngine) alertEngine.onGenerationChange(engine.generation);
        subscribeHot();
        resubscribeAllViews();
        scheduleHotTimer();
        ensureRotateTimer();   // 轮播档：引擎活跃后起表
        void pullBackground();
        evaluateClockAlerts();
      } else if (typeof L.applyConfig === "function") {
        L.applyConfig(engineConfig());
      }
      writeStatusFile(false);   // 引擎转活跃：面板的「未启动 / 启动中」要变成「运行中」（节流 ≥1 秒，尾随写落最终态）
    } catch (e) {
      if (deactivated) { engine.active = false; return; }   // 停用后才结算的启动：不算「起不来」，也不写状态文件
      try {
        if (typeof L.state === "function") { const st = L.state(); engine.status = st.status || "failed"; engine.statusReason = st.reason || "activate_failed"; }
      } catch { /* ignore */ }
      if (!engine.statusReason) engine.statusReason = "activate_failed";
      engine.startFailed = true;
      engine.active = false;
      if (hasOwn(ENGINE_VERDICT_REASONS, engine.statusReason)) {
        // 环境结论：引擎自己已打日志说明原因（平台门 / 端点预算），这里不记启动失败计数、不打 error——不是故障
        writeStatusFile(false);
        return;
      }
      diag("engine_start_failed");
      logScrubbed("error", "market engine start failed:", e && e.message ? scrub(e.message) : "unknown");
      writeStatusFile(false);
    }
  }
  function stopEngineSoft() {
    // 总开关关闭 / 停用：同步 fence。引擎 deactivate 幂等；不 dispose 模块引用（重新启用可复用）。
    releaseAllDemands();
    engine.role = "none";
    engine.status = "";
    engine.statusReason = "";
    if (engine.active && engine.L && typeof engine.L.deactivate === "function") {
      try { engine.L.deactivate(); } catch (e) { diag("engine_deactivate_failed"); }
    }
    engine.active = false;
    lastChipBuilt = null;   // 芯片退回隐藏：载荷随状态文件清空，浮层自绘摘除
    chipTakeover = null;
    if (takeoverTimer) { clearTimeout(takeoverTimer); takeoverTimer = null; }
    stopRotateTimer();
    writeStatusFile(false);
  }

  /* ---- 通知合并（单飞）：引擎事件 / 配置变更后 30ms 内的所有事件合并成一次 view.notify ---- */
  function scheduleNotify() {
    if (engine.notifyPending) return;
    engine.notifyPending = true;
    engine.notifyTimer = setTimeout(() => {
      engine.notifyTimer = null;
      engine.notifyPending = false;
      for (const vs of views.values()) {
        try { vs.view.notify(MARKET_STATE_URI); } catch { /* ignore */ }
      }
    }, 30);
    if (typeof engine.notifyTimer.unref === "function") engine.notifyTimer.unref();
  }

  /* ---- 插槽可见性（模块关 → launcher 条目 visible:false；芯片条目已不走插槽——清单声明保留作回退位） ---- */
  function applySlotVisibility() {
    try {
      ctx.slots.update(LAUNCHER_ITEM_ID,
        { visible: cfg.market_enabled && cfg.market_nav_enabled ? null : false }, "app");
    } catch (e) { diag("slot_update_failed"); }
  }

  function nextReqId(prefix) {
    engine.reqSeq += 1;
    const id = `${prefix}-${Date.now().toString(36)}-${engine.reqSeq}`;
    return id.length > 64 ? id.slice(0, 64) : id;
  }

  /* ---- 引擎查询与信封小件 ---- */
  /* 数据分节的前置门：null＝可查；否则是错误对象。模块关闭 → disabled；引擎文件加载失败 → load_failed；
   * 模块已启用但引擎还没就绪（未启动 / 选举进行中 / 刚被取代 / 已软停 / 起不来）→ no_owner＋原因。 */
  function absentGate() {
    if (!cfg.market_enabled) return { code: "disabled" };
    if (engine.failed) return { code: "load_failed", message: "market-engine.cjs missing or broken" };
    if (engine.startFailed) return { code: "no_owner", detail: engine.statusReason || "activate_failed" };
    if (!engine.active || !engine.L || typeof engine.L.query !== "function") {
      return { code: "no_owner", detail: engine.loaded ? (engine.statusReason || engine.status || "starting") : "not-started" };
    }
    return null;
  }
  async function queryEngine(query) {
    const L = engine.active ? engine.L : null;
    if (!L || typeof L.query !== "function") {
      const err = absentGate() || { code: "unavailable" };
      return { data: null, source: { providerId: null, fallbackFrom: [] }, timing: { fetchedAt: Date.now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" }, generation: engine.generation, error: err };
    }
    try {
      return await L.query(Object.assign({ requestId: nextReqId("snap") }, query));
    } catch (e) {
      return { data: null, source: { providerId: null, fallbackFrom: [] }, timing: { fetchedAt: Date.now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" }, generation: engine.generation, error: { code: e && e.code ? e.code : "unavailable" } };
    }
  }
  const errOf = (e) => (isPlainObject(e) ? Object.assign({ code: String(e.code || "unavailable"),
    message: e.message == null ? "" : scrub(String(e.message)), retryAt: Number.isFinite(e.retryAt) ? e.retryAt : null },
    e.detail != null ? { detail: scrub(String(e.detail)) } : {}) : null);
  const srcOf = (s) => (isPlainObject(s) ? { providerId: s.providerId == null ? null : String(s.providerId),
    fallbackFrom: Array.isArray(s.fallbackFrom) ? s.fallbackFrom.map(String) : [] } : { providerId: null, fallbackFrom: [] });
  const timingOf = (t) => (isPlainObject(t) ? { fetchedAt: Number.isFinite(t.fetchedAt) ? t.fetchedAt : null,
    providerTimestamp: Number.isFinite(t.providerTimestamp) ? t.providerTimestamp : null,
    tradingDate: t.tradingDate == null ? null : String(t.tradingDate) } : { fetchedAt: Date.now(), providerTimestamp: null, tradingDate: null });
  const blockOf = (res) => {
    const r = res || {};
    return { data: r.data === undefined ? null : r.data, error: errOf(r.error), source: srcOf(r.source), timing: timingOf(r.timing), quality: r.quality || null };
  };
  function envelope(section, params, extra) {
    const ms = moduleState();
    const body = Object.assign({ schema: SCHEMA_SNAPSHOT, section, ok: false, data: null, error: null, source: null, timing: null, quality: null }, extra || {});
    if (body.data === undefined) body.data = null;
    body.ok = body.data !== null;
    body.meta = {
      schemaVersion: MARKET_CONFIG_VERSION,
      generation: engine.generation,          // 引擎选举代际
      configRevision: mountGen,               // 配置修订号：每次配置应用 +1（视图防乱序）
      queryKey: section + "|" + stableKeyStringify(params || {}) + "|r" + mountGen,
      locale, at: Date.now(),
      module: { enabled: cfg.market_enabled, state: ms.module, reason: ms.reason || "" },
      engine: engineBrief(),
      sourceNames: sourceNames(),
    };
    return capProjection(body);
  }
  const failEnvelope = (section, params, error) => envelope(section, params, { data: null, error });
  /* 极端兜底（≤512KB）：对可裁的大数组逐段减半；单条就超限则退成显式的「本节不可用」——
   * 不截 JSON 文本（在任意位置截断必然解析失败，整节都会变 unavailable）。 */
  const TRIM_PATHS = [["data", "items"], ["data", "events"], ["data", "related"], ["data", "chart", "points"], ["data", "chart", "bars"],
    ["data", "compare", "points"], ["data", "curve", "data", "points"], ["data", "curve", "data", "previousPoints"]];
  function capProjection(obj) {
    let s;
    try { s = JSON.stringify(obj); } catch { s = "{}"; }
    const bytes = () => Buffer.byteLength(s, "utf8");   // 上限是字节：中文一个字 3 字节，按字符串长度比会超限
    if (bytes() <= PROJECTION_MAX_BYTES) return obj;
    const trimmed = JSON.parse(s);
    const streamItems = () => ((trimmed.data && Array.isArray(trimmed.data.streams)) ? trimmed.data.streams : []).map((st) => ["data", "streams", trimmed.data.streams.indexOf(st), "items"]);
    for (let round = 0; round < 24; round++) {
      const candidates = TRIM_PATHS.concat(streamItems()).map((p) => ({ p, arr: p.reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), trimmed) }));
      const hit = candidates.filter((c) => Array.isArray(c.arr) && c.arr.length >= 2)
        .sort((a, b) => JSON.stringify(b.arr).length - JSON.stringify(a.arr).length)[0];
      if (!hit) break;   // 没有可裁的数组（单条就超限，或超限的不是这几段）
      const parent = hit.p.slice(0, -1).reduce((o, k) => o[k], trimmed);
      parent[hit.p[hit.p.length - 1]] = hit.arr.slice(0, Math.ceil(hit.arr.length / 2));   // 每段至少留 1 条：不把「有数据」伪装成「没有」
      s = JSON.stringify(trimmed);
      if (bytes() <= PROJECTION_MAX_BYTES) return trimmed;
    }
    return Object.assign(failEnvelope(obj.section, {}, { code: "unavailable", message: "projection too large" }),
      { meta: Object.assign({}, obj.meta, { queryKey: obj.meta && obj.meta.queryKey ? obj.meta.queryKey : obj.section }) });
  }
  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  /* ---- 报价回读：quote.batch 按 32 分片；逐项信封原样进结果（挂载不合并、不回填其它行的值，R02）。
   * 没有任何数据源的行 / 目录外的 id 不发请求，直接给 unsupported 信封；整批失败（无 data）时该批每项带整批的错误码。 */
  const UNKNOWN_QUALITY = () => ({ status: "unavailable", freshness: "unknown", marketStatus: "unknown", marketSession: null, marketVerified: false, missingFields: [], warnings: [] });
  function unsupportedEnvelope(id) {
    return { instrumentId: id, quote: null, error: { code: "unsupported", message: "no data source" }, source: { providerId: null, fallbackFrom: [] },
      timing: { fetchedAt: Date.now(), providerTimestamp: null, tradingDate: null }, quality: UNKNOWN_QUALITY() };
  }
  function batchFailEnvelope(id, res) {
    return { instrumentId: id, quote: null, error: errOf(res && res.error) || { code: "unavailable", message: "no data" }, source: srcOf(res && res.source),
      timing: timingOf(res && res.timing), quality: (res && res.quality) || UNKNOWN_QUALITY() };
  }
  /* 逐品种最后有效报价（挂载内存，仅带 quote 的项）。引擎的 last-good 对 quote.batch 按整批 id 列表存键：
   * 列表批（多品种）离线回得了保底，芯片后台批（单品种）键不同、可能从未成功过 → 引擎回 unavailable →
   * 芯片显示「无可用数据源」，而同一品种在列表里明明有缓存价（2026-12-11 用户现场）。
   * 这里按品种记引擎成功返回过的信封；只在「引擎本次失败且没给保底」时顶上，并逐项重标 stale＋last-good
   * （与引擎 restampLastGoodBatch 同口径：错误＝这一次的失败，只重标带数据的项）。
   * 寿命与引擎 last-good 对齐：引擎代际变更、诊断清缓存时清空——不越过引擎重启沿用。 */
  const quoteLastGood = new Map();
  const QUOTE_LAST_GOOD_MAX = 256;
  function rememberGoodQuote(id, env) {
    if (typeof id !== "string" || !id || !isPlainObject(env) || env.quote == null || env.error) return;
    if (quoteLastGood.has(id)) quoteLastGood.delete(id);
    quoteLastGood.set(id, { quote: env.quote, source: env.source, timing: env.timing, quality: env.quality });
    if (quoteLastGood.size > QUOTE_LAST_GOOD_MAX) quoteLastGood.delete(quoteLastGood.keys().next().value);   // 最久未记的先出
  }
  function lastGoodQuoteOf(id, failure) {
    const g = quoteLastGood.get(id);
    if (!g) return null;
    const q = isPlainObject(g.quality) ? g.quality : {};
    return { instrumentId: id, quote: g.quote, source: g.source, timing: g.timing,
      quality: Object.assign({}, q, { status: "partial", freshness: "stale", warnings: (Array.isArray(q.warnings) ? q.warnings : []).concat(["last-good"]) }),
      error: failure || { code: "unavailable", message: "all candidates failed" } };
  }
  async function fetchQuoteRows(ids) {
    const out = new Map();
    const ask = [];
    for (const id of ids) {
      if (typeof id !== "string" || !id || out.has(id)) continue;
      if (schedulableId(id) && quotableOf(id)) { ask.push(id); out.set(id, null); } else out.set(id, unsupportedEnvelope(id));
    }
    for (let i = 0; i < ask.length; i += 32) {
      const part = ask.slice(i, i + 32);
      const res = await queryEngine({ capability: "quote.batch", params: { instrumentIds: part } });
      if (res && Array.isArray(res.data)) {
        for (const e of res.data) if (e && typeof e.instrumentId === "string" && out.has(e.instrumentId)) out.set(e.instrumentId, e);
      } else {
        for (const id of part) out.set(id, batchFailEnvelope(id, res));   // error 与数组 data 并存时保留数据；整批错误落到每个品种
      }
    }
    for (const [id, env] of out) {
      if (!env) out.set(id, batchFailEnvelope(id, null));
      else rememberGoodQuote(id, env);
    }
    return out;
  }
  const groupsOf = (id) => cfg.market_watchlist.groups.map((g) => g.id).filter((gid) => (cfg.market_watchlist.memberships[gid] || []).indexOf(id) >= 0);
  /* 行投影（契约 §2）：逐行 source/timing/quality/error 直接取自 quote.batch 的逐项信封。 */
  function rowOf(id, env, o) {
    const ins = instrumentOf(id);
    const cov = coverageOf(id);
    const quotable = cov === null ? true : listLen(cov["quote.latest"]) > 0 || listLen(cov["quote.batch"]) > 0;
    const e = isPlainObject(env) ? env : null;
    const row = {
      instrumentId: id,
      symbol: ins && typeof ins.symbol === "string" ? ins.symbol : String(id).split(":").pop(),
      name: nameOf(ins, id),
      kind: ins ? ins.kind : null, group: ins ? ins.group : null, exchange: ins ? ins.exchange : null, region: ins ? ins.region : null,
      currency: ins ? ins.currency : null, quoteUnit: ins ? ins.quoteUnit : null,
      precision: ins && Number.isInteger(ins.precision) ? ins.precision : (ins ? 2 : null),
      custom: !!(ins && ins.custom === true),
      quotable,
      watched: cfg.market_watchlist.items.indexOf(id) >= 0,
      chip: id === chipDisplayId(),
      highFreq: cfg.market_watchlist.highFreq.indexOf(id) >= 0,
    };
    if (o && o.groups) row.groups = groupsOf(id);
    if (!quotable && !(e && e.quote)) {
      // 没有任何数据源的行：明确 unknown，不借用（目录可用 ≠ 报价可用）
      row.quote = null; row.error = { code: "unsupported", detail: "no-source" }; row.source = { providerId: null, fallbackFrom: [] };
      row.timing = { fetchedAt: Date.now(), providerTimestamp: null, tradingDate: null }; row.quality = UNKNOWN_QUALITY();
    } else if (e) {
      row.quote = e.quote || null; row.error = errOf(e.error); row.source = srcOf(e.source); row.timing = timingOf(e.timing); row.quality = e.quality || null;
    } else {
      row.quote = null; row.error = errOf(o && o.error) || { code: "unavailable" }; row.source = srcOf(o && o.source);
      row.timing = timingOf(o && o.timing); row.quality = (o && o.quality) || UNKNOWN_QUALITY();
    }
    const sp = sparks.get(id);
    row.spark = sp && sp.spark ? sp.spark : null;   // 仅内存里 5 分钟内取过的迷你趋势才内嵌（不为此发请求）
    return row;
  }
  /* 广度（状态条「观察样本」）：valid＝本页中 price 非空且 freshness ∈ live|delayed 的行；过期排除另计。 */
  function breadthOf(rows) {
    const b = { total: rows.length, valid: 0, up: 0, down: 0, flat: 0, unavailable: 0, staleExcluded: 0 };
    for (const r of rows) {
      const q = r.quote;
      if (!q || q.price == null) { b.unavailable++; continue; }
      const fr = r.quality ? r.quality.freshness : null;
      if (fr !== "live" && fr !== "delayed") { b.staleExcluded++; continue; }
      b.valid++;
      const cp = q.changePercent;
      if (typeof cp === "number" && Number.isFinite(cp)) { if (cp > 0) b.up++; else if (cp < 0) b.down++; else b.flat++; }
    }
    return b;
  }
  /* 按涨跌幅排序：只排有有效 quote.changePercent 的行，其余按原序排在末尾。 */
  function sortByChange(rows, sort) {
    const sign = sort === "change_asc" ? 1 : -1;
    const valid = rows.filter((r) => r.quote && typeof r.quote.changePercent === "number" && Number.isFinite(r.quote.changePercent))
      .sort((a, b) => sign * (a.quote.changePercent - b.quote.changePercent));
    return valid.concat(rows.filter((r) => valid.indexOf(r) < 0));
  }
  const hayOf = (ins, id) => (String((ins && ins.symbol) || "") + " " + ((ins && ins.name && ins.name.zh) || "") + " "
    + ((ins && ins.name && ins.name.en) || "") + " " + id).toLowerCase();
  const localDateStr = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  function defaultCalendarWindow(days) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return { fromMs: start.getTime(), toMs: start.getTime() + days * DAY_MS };
  }
  let timeZoneName = null;
  try { timeZoneName = Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { timeZoneName = null; }

  /* ============================================== 分节投影 ============================================== */
  /* emdatah5 波（加固轮 LF-065/070，2026-12-16）：market 分节两块——源门 routeCountOf 同 M1：
   * 无在册路由 → 键缺席（LK-07「缺席=无该块，不是空数据」，undefined 不下发）；
   * 有源但查询失败 → 块在、data:null＋错误信封（blockOf 六元，如实）。
   * 块形状：breadthMarket.data = {up, flat, down, limitUp, limitDown, amountTotal, asOf, coverage}
   * （flat/limitUp/limitDown/amountTotal 引擎冻结 null——t/tn/b 与 rn/rp 族字段语义未解不冒充，coverage.note 说明）；
   * hotTheme.data = {rows, asOf}。隐私无关：两块只含市场级数字/文本，无金额字段，不进隐私门。 */
  async function breadthMarketBlock() {
    if (!routeCountOf("market.breadth")) return undefined;   // 缺席：键不下发
    return blockOf(await queryEngine({ capability: "market.breadth", params: { market: "CN" } }));
  }
  async function hotThemeBlock() {
    if (!routeCountOf("market.hotTheme")) return undefined;
    return blockOf(await queryEngine({ capability: "market.hotTheme", params: {} }));
  }

  /* market（别名 overview）：目录按类/关键字过滤 → 排序 → 取页 → 只取本页的报价。 */
  async function sectionMarket(p) {
    const catalog = await loadCatalog();
    const kw = String(p.keyword || "").trim().toLowerCase();
    const kwed = kw ? catalog.filter((ins) => hayOf(ins, ins.id).includes(kw)) : catalog;
    const category = p.category || "all";
    const scoped = category === "all" ? kwed : kwed.filter((ins) => ins.group === category);
    const quotableCount = (list) => list.reduce((n, ins) => n + (quotableOf(ins.id) ? 1 : 0), 0);
    const categories = [{ id: "all", count: kwed.length, quotable: quotableCount(kwed) }];
    for (const g of GROUP_ORDER) {
      const inGroup = kwed.filter((ins) => ins.group === g);
      if (inGroup.length) categories.push({ id: g, count: inGroup.length, quotable: quotableCount(inGroup) });
    }
    const offset = p.offset || 0, limit = p.limit || 50;
    const sort = p.sort || "default";
    let rows;
    if (sort === "default") {
      const rank = (id) => { const i = FEATURED_IDS.indexOf(id); return i < 0 ? FEATURED_IDS.length : i; };
      const ordered = scoped.slice().sort((a, b) => rank(a.id) - rank(b.id));   // 稳定排序：精选置顶，其余保持目录序
      const page = ordered.slice(offset, offset + limit);
      const envs = await fetchQuoteRows(page.map((ins) => ins.id));
      rows = page.map((ins) => rowOf(ins.id, envs.get(ins.id), null));
    } else {
      const envs = await fetchQuoteRows(scoped.map((ins) => ins.id));   // 按涨跌排要先有全量报价
      rows = sortByChange(scoped.map((ins) => rowOf(ins.id, envs.get(ins.id), null)), sort).slice(offset, offset + limit);
    }
    /* 全市场广度/热点主题两块（emdatah5 波）：与行级 breadth（本页涨跌汇总）严格分列——绝不拿自选涨跌家数冒充全市场。
     * 缺席制：无在册路由时键彻底不落（in-memory 对象也不带 undefined 键），视图按「无该块」降级。 */
    const data = { category, keyword: kw, sort, page: { offset, limit, total: scoped.length }, categories, items: rows, breadth: breadthOf(rows) };
    const breadthMarket = await breadthMarketBlock();
    if (breadthMarket !== undefined) data.breadthMarket = breadthMarket;
    const hotTheme = await hotThemeBlock();
    if (hotTheme !== undefined) data.hotTheme = hotTheme;
    return envelope("market", p, { data });
  }

  /* watch（别名 watchlist）：本地投影（自选存储序 / 分组 / 关键字 / 排序 / 取页）＋本页报价。 */
  async function sectionWatch(p) {
    const wl = cfg.market_watchlist;
    const zh = locale !== "en-US";
    const kw = String(p.keyword || "").trim().toLowerCase();
    const groupName = (g) => (g.builtin === true && BUILTIN_GROUP_NAMES[g.id] ? (zh ? BUILTIN_GROUP_NAMES[g.id][0] : BUILTIN_GROUP_NAMES[g.id][1]) : g.name);
    const groups = [{ id: "all", name: zh ? "全部" : "All", system: true, count: wl.items.length }]
      .concat(wl.groups.map((g) => Object.assign({ id: g.id, name: groupName(g), count: (wl.memberships[g.id] || []).length }, g.builtin === true ? { builtin: true } : {})));
    let items = wl.items;
    if (p.group && p.group !== "all") {
      const members = wl.memberships[p.group];
      items = Array.isArray(members) ? items.filter((id) => members.indexOf(id) >= 0) : [];
    }
    if (kw) items = items.filter((id) => hayOf(instrumentOf(id), id).includes(kw));
    const sort = p.sort || "manual";
    const offset = p.offset || 0, limit = p.limit || 50;
    const nameKey = (id) => nameOf(instrumentOf(id), id)[zh ? "zh" : "en"];
    let rows;
    if (sort === "manual" || sort === "name") {
      const ordered = sort === "name" ? items.slice().sort((a, b) => (nameKey(a) < nameKey(b) ? -1 : nameKey(a) > nameKey(b) ? 1 : 0)) : items;
      const page = ordered.slice(offset, offset + limit);
      const envs = await fetchQuoteRows(page);
      rows = page.map((id) => rowOf(id, envs.get(id), { groups: true }));
    } else {
      const envs = await fetchQuoteRows(items);
      rows = sortByChange(items.map((id) => rowOf(id, envs.get(id), { groups: true })), sort).slice(offset, offset + limit);
    }
    return envelope("watch", p, { data: { group: p.group || "all", keyword: kw, sort, page: { offset, limit, total: items.length },
      revision: wl.revision, groups, items: rows, breadth: breadthOf(rows),
      limits: { watchlistMax: WATCHLIST_MAX, highFreqMax: HIGH_FREQ_MAX, groupsMax: GROUPS_MAX } } });
  }

  /* ============================================ LeekFund 三分节投影（契约 §3，2026-12-16）============================================
   * 源门：引擎在册路由（describeRegistry）无对应能力源 → 整节 unavailable+detail:no-source（人话词条在视图词典）。
   * 数据：逐块经引擎查询、六元信封透传（引擎 query 面对新能力 fail-closed 时块自带原错误，不造数）。
   * 隐私门：market_privacy_mode 开 → 金额/盈亏字段 null+masked（账本线接入前份额/成本本就恒 null，读数接口留此）。 */

  /* 在册路由里某能力的源数（登记表不可用 → 0，fail-closed）。 */
  function routeCountOf(cap) {
    const reg = registryNow();
    const routes = reg && reg.routes ? reg.routes : null;
    return routes && Array.isArray(routes[cap]) ? routes[cap].length : 0;
  }

  /* 估值块（契约 §3：与正式 NAV 分列、永不互相冒充）：fund.estimate 无批量端点整能力 BLOCKED（LK-11 B1）→
   * 本期恒 estimateAvailable:false + 人话原因码（词典词条挂 V1）。 */
  function estimateBlockAbsent() {
    return { estimatedNav: null, changePercent: null, estimateTime: null, source: null, method: null, baseNavDate: null,
      estimateAvailable: false, estimateReason: "estimate-no-source" };
  }

  /* 隐私门下的金额/盈亏占位（字段本波缺席语义＝账本未接线恒 null；隐私开 → null+masked）。 */
  function fundPrivacyBlocks(privacyOn) {
    return privacyOn
      ? { fundAmounts: { masked: true, shares: null, cost: null, currency: null },
          pnl: { masked: true, todayProfit: null, holdingProfit: null, todayRate: null } }
      : { fundAmounts: { shares: null, cost: null, currency: null },
          pnl: { todayProfit: null, holdingProfit: null, todayRate: null } };
  }

  /* funds 分节（基金页）：
   * 行投影＝watch 行形状（rowOf）＋ fund 块（正式 NAV；estimate 恒缺席）；
   * nav 批量走引擎 fund.nav.latest（≤32/片，引擎侧缓存），行内不合并别行的值。
   * 排序：nav_date/name 真排序；estimate_*、amount_desc、profit_desc 的键本期缺席 → null 排末＝存储序。 */
  async function fundNavBlocks(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 32) {
      const part = ids.slice(i, i + 32);
      const res = await queryEngine({ capability: "fund.nav.latest", params: { instrumentIds: part } });
      const navs = res && res.data && Array.isArray(res.data.navs) ? res.data.navs : [];
      const fails = res && res.data && Array.isArray(res.data.failures) ? res.data.failures : [];
      const byId = new Map();
      for (const n of navs) if (n && typeof n.instrumentId === "string") byId.set(n.instrumentId, n);
      const failById = new Map();
      for (const f of fails) if (f && typeof f.instrumentId === "string") failById.set(f.instrumentId, f);
      for (const id of part) {
        const nav = byId.get(id);
        if (nav) { out.set(id, { data: nav, source: srcOf(res.source), timing: timingOf(res.timing), quality: res.quality || null, error: null }); continue; }
        const f = failById.get(id);
        const err = f ? errOf(f) : (res && res.error ? errOf(res.error) : { code: "unavailable" });
        out.set(id, { data: null, source: srcOf(res && res.source), timing: timingOf(res && res.timing), quality: (res && res.quality) || null, error: err });
      }
    }
    return out;
  }
  async function sectionFunds(p) {
    const zh = locale !== "en-US";
    const wl = cfg.market_watchlist;
    const kw = String(p.keyword || "").trim().toLowerCase();
    let items = wl.items.filter((id) => FUND_ID_RE.test(id));
    /* A6b 真机轮：空自选不报 no-source——「还没有基金自选」是诚实空态，不是数据源故障；
     * 有自选而基金 NAV 无路由（源被关）时才如实报 unavailable/no-source。 */
    if (!items.length) {
      return envelope("funds", p, { data: { group: p.group || "all", keyword: kw, sort: p.sort || "manual",
        page: { offset: p.offset || 0, limit: p.limit || 50, total: 0 }, revision: wl.revision, items: [] } });
    }
    if (!routeCountOf("fund.nav.latest")) return failEnvelope("funds", p, { code: "unavailable", detail: "no-source" });
    if (p.group && p.group !== "all") {
      const members = wl.memberships[p.group];
      items = Array.isArray(members) ? items.filter((id) => members.indexOf(id) >= 0) : [];
    }
    if (kw) items = items.filter((id) => hayOf(instrumentOf(id), id).includes(kw));
    const sort = p.sort || "manual";
    const offset = p.offset || 0, limit = p.limit || 50;
    let page;
    let navs;
    if (sort === "nav_date") {
      navs = await fundNavBlocks(items);   // 按净值日排序要先有全量 NAV
      const key = (id) => { const b = navs.get(id); return b && b.data && b.data.navDate ? b.data.navDate : ""; };
      const ordered = items.slice().sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));   // desc，缺失排末
      page = ordered.slice(offset, offset + limit);
    } else if (sort === "name") {
      const nameKey = (id) => nameOf(instrumentOf(id), id)[zh ? "zh" : "en"];
      page = items.slice().sort((a, b) => (nameKey(a) < nameKey(b) ? -1 : nameKey(a) > nameKey(b) ? 1 : 0)).slice(offset, offset + limit);
      navs = await fundNavBlocks(page);
    } else {
      page = items.slice(offset, offset + limit);   // manual 与缺席键的排序：自选存储序（null 排末）
      navs = await fundNavBlocks(page);
    }
    const privacyOn = cfg.market_privacy_mode === true;
    const rows = page.map((id) => {
      const row = rowOf(id, null, { groups: true });
      const nav = navs.get(id);
      const navData = nav && nav.data && typeof nav.data === "object" ? nav.data : null;
      row.fund = Object.assign({
        navDate: navData ? navData.navDate : null,
        navPublishedAt: navData && Number.isFinite(navData.navPublishedAt) ? navData.navPublishedAt : null,
        unitNav: navData ? navData.unitNav : null,
        accumulatedNav: navData ? navData.accumulatedNav : null,
        per10kYield: navData ? navData.per10kYield : null,
        sevenDayAnnualized: navData ? navData.sevenDayAnnualized : null,
        currency: navData && navData.currency != null ? navData.currency : null,
        // 估值块与正式 NAV 分列：本期整体缺席（estimate 恒 null；estimateAvailable:false＋人话原因码）
        estimate: null, estimateAvailable: false, estimateReason: "estimate-no-source",
        source: srcOf(nav && nav.source), timing: timingOf(nav && nav.timing),
        quality: (nav && nav.quality) || null, error: errOf(nav && nav.error),
      }, fundPrivacyBlocks(privacyOn));
      return row;
    });
    return envelope("funds", p, { data: { group: p.group || "all", keyword: kw, sort, page: { offset, limit, total: items.length },
      revision: wl.revision, items: rows } });
  }

  /* fundDetail 分节（基金详情）：instrument＋nav（形状冻结：nav 字段＋六元）＋estimate（缺席块）＋history／
   * holdings（fund.nav.history / fund.holdings 无在册源 → 块级 unsupported:no-source，不造历史）＋profile（tab=profile 才取）；
   * clock：场外基金无盘中时钟 → null。 */
  async function sectionFundDetail(p) {
    if (!routeCountOf("fund.nav.latest") && !routeCountOf("fund.profile")) {
      return failEnvelope("fundDetail", p, { code: "unavailable", detail: "no-source" });
    }
    const id = p.instrumentId;
    const ins = instrumentOf(id);
    if (!ins) return failEnvelope("fundDetail", p, { code: "unsupported", detail: "unknown-instrument" });
    const tab = p.tab || "overview";
    const navEnv = (await fundNavBlocks([id])).get(id);
    const navData = navEnv && navEnv.data && typeof navEnv.data === "object" ? navEnv.data : null;
    const nav = Object.assign({
      navDate: navData ? navData.navDate : null,
      navPublishedAt: navData && Number.isFinite(navData.navPublishedAt) ? navData.navPublishedAt : null,
      unitNav: navData ? navData.unitNav : null,
      accumulatedNav: navData ? navData.accumulatedNav : null,
      per10kYield: navData ? navData.per10kYield : null,
      sevenDayAnnualized: navData ? navData.sevenDayAnnualized : null,
      currency: navData && navData.currency != null ? navData.currency : null,
      source: srcOf(navEnv && navEnv.source), timing: timingOf(navEnv && navEnv.timing),
      quality: (navEnv && navEnv.quality) || null, error: errOf(navEnv && navEnv.error),
    });
    const data = {
      instrument: { instrumentId: id, symbol: ins.symbol, name: nameOf(ins, id), kind: ins.kind, group: ins.group, exchange: ins.exchange,
        region: ins.region, currency: ins.currency, quoteUnit: ins.quoteUnit,
        precision: Number.isInteger(ins.precision) ? ins.precision : 2, custom: ins.custom === true,
        frequency: ins.frequency != null ? ins.frequency : null },
      nav,
      estimate: estimateBlockAbsent(),
      history: { points: [], source: { providerId: null, fallbackFrom: [] }, timing: timingOf(null), quality: null,
        error: { code: "unsupported", detail: "no-source" } },   // fund.nav.history 无在册源时的缺席形状（下方有源即取真数据）
      clock: null,
    };
    /* A7：history 块（契约 §3「观察日序列，缺口如实」）——有在册源时入参 range 映射 from/to 调引擎
     * （缺省 3m；3y=1095 天 ≤ 服务层 3 年裁决线）；无源保持上方 unsupported:no-source（不插值不造历史）。 */
    if (routeCountOf("fund.nav.history")) {
      const range = FUND_NAV_RANGES.indexOf(p.range) >= 0 ? p.range : "3m";
      const toDay = new Date().toISOString().slice(0, 10);
      const fromDay = new Date(Date.now() - FUND_NAV_RANGE_DAYS[range] * DAY_MS).toISOString().slice(0, 10);
      const hres = await queryEngine({ capability: "fund.nav.history", params: { instrumentId: id, from: fromDay, to: toDay } });
      const hd = hres && isPlainObject(hres.data) ? hres.data : null;
      const hrows = hd && Array.isArray(hd.rows) ? hd.rows : [];
      data.history = {
        from: hd && typeof hd.from === "string" ? hd.from : fromDay,
        to: hd && typeof hd.to === "string" ? hd.to : toDay,
        range,
        points: hrows.map((r) => ({ date: r && typeof r.date === "string" ? r.date : null,
          unitNav: r && r.unitNav == null ? null : r.unitNav,
          accumulatedNav: r && r.accumulatedNav == null ? null : r.accumulatedNav })),
        source: srcOf(hres && hres.source), timing: timingOf(hres && hres.timing),
        quality: (hres && hres.quality) || null, error: errOf(hres && hres.error),
      };
    }
    if (tab === "profile") {
      const profRes = await queryEngine({ capability: "fund.profile", instrumentId: id, params: { instrumentId: id } });
      const prof = profRes && profRes.data && isPlainObject(profRes.data) ? (isPlainObject(profRes.data.profile) ? profRes.data.profile : profRes.data) : null;
      data.profile = { data: prof, source: srcOf(profRes && profRes.source), timing: timingOf(profRes && profRes.timing),
        quality: (profRes && profRes.quality) || null, error: errOf(profRes && profRes.error) };
    }
    if (tab === "holdings") {
      data.holdings = { asOf: null, coverage: null, rows: [], source: { providerId: null, fallbackFrom: [] }, timing: timingOf(null), quality: null,
        error: { code: "unsupported", detail: "no-source" } };   // fund.holdings 未登记：报告期持仓缺席
    }
    return envelope("fundDetail", p, { data });
  }

  /* dataCenter 分节（数据中心）：list 必填（8 值枚举，挂载校验已拒枚举外）；单列表单块透传。
   * 在册源只有 lhb / dazong（其余子列表引擎按 unsupported 收场，如实透传，不谎报可用）。 */
  async function sectionDataCenter(p) {
    if (!routeCountOf("disclosure.list")) return failEnvelope("dataCenter", p, { code: "unavailable", detail: "no-source" });
    const params = { list: p.list, offset: p.offset || 0, limit: p.limit || 20 };
    if (p.date !== undefined) params.date = p.date;
    if (p.instrumentId !== undefined) params.instrumentId = p.instrumentId;
    const res = await queryEngine({ capability: "disclosure.list", params });
    const d = res && isPlainObject(res.data) ? res.data : null;
    if (!d || !Array.isArray(d.rows)) {
      return failEnvelope("dataCenter", p, (res && errOf(res.error)) || { code: "unavailable" });
    }
    return envelope("dataCenter", p, { data: {
      list: typeof d.list === "string" ? d.list : p.list,
      date: typeof d.date === "string" ? d.date : (p.date !== undefined ? p.date : null),
      rows: d.rows,
      page: { offset: params.offset, limit: params.limit, total: Number.isFinite(d.total) ? d.total : null },
      sources: res.source && res.source.providerId != null ? [res.source.providerId] : [],
      coverage: null,   // 覆盖口径＝披露服务已实现子列表；引擎装配披露服务前如实 null（不冒充全 8 类）
    } });
  }
  /* ============================================ A7 板块两分节投影（契约 §3，2026-12-16）============================================
   * 源门同 M1 模式（routeCountOf；登记表不可用 → 0 → 整节 unavailable+detail:no-source）。
   * taxonomy 写死 SINA（唯一在册源 sina-boards；概念/地区族未冒烟不接）。 */

  /* sectors 分节（板块页）：引擎交全量列表（≤100 行）；排序 default/change_desc 在投影做——
   * 引擎 sector.list 参数白名单无 sort（契约 §3 的 sort 是分节入参），对全量排序后再切片才是正确分页；
   * change_desc 按涨跌幅降序、缺失/非有限数排末（与 funds nav_date 同口径）。items 行透传 provider
   * 白名单形状（sectorId/name/changePercent/candidateId/providerSymbols 候选形状），flow 块恒 null。 */
  async function sectionSectors(p) {
    if (!routeCountOf("sector.list")) return failEnvelope("sectors", p, { code: "unavailable", detail: "no-source" });
    const res = await queryEngine({ capability: "sector.list",
      params: { taxonomy: "SINA", type: p.type || "industry", limit: 100 } });
    const d = res && isPlainObject(res.data) ? res.data : null;
    if (!d || !Array.isArray(d.items)) {
      return failEnvelope("sectors", p, (res && errOf(res.error)) || { code: "unavailable" });
    }
    const sort = p.sort || "default";
    const items = d.items.slice();
    if (sort === "change_desc") {
      items.sort((a, b) => {
        const va = a && Number.isFinite(a.changePercent) ? a.changePercent : -Infinity;
        const vb = b && Number.isFinite(b.changePercent) ? b.changePercent : -Infinity;
        return va < vb ? 1 : va > vb ? -1 : 0;
      });
    }
    const offset = p.offset || 0, limit = p.limit || 50;
    return envelope("sectors", p, { data: {
      taxonomy: typeof d.taxonomy === "string" ? d.taxonomy : "SINA",
      type: typeof d.type === "string" ? d.type : (p.type || "industry"),
      sort,
      taxonomies: Array.isArray(d.taxonomies) ? d.taxonomies : [],
      items: items.slice(offset, offset + limit).map((r) => Object.assign({ flow: null }, r)),   // 行级 flow 块位：无源恒 null（契约「flow 独立块或 null」）
      page: { offset, limit, total: items.length },
      source: srcOf(res.source), timing: timingOf(res.timing), quality: res.quality || null,
    } });
  }

  /* sectorDetail 分节（板块详情）：instrumentId 必填（sector:SINA:<nodeId>，挂载校验已拒他形）；
   * 板块不在内置目录——形态校验即准入，不查 instrumentOf。members 分页透传（provider 按 node+page
   * 拉，权重位恒 null 如实；上游无 total → null）；quote/flow/chart 无在册源 → null（不造板块指数行情）。 */
  async function sectionSectorDetail(p) {
    if (!routeCountOf("sector.members")) return failEnvelope("sectorDetail", p, { code: "unavailable", detail: "no-source" });
    const m = SECTOR_ID_RE.exec(typeof p.instrumentId === "string" ? p.instrumentId : "");
    if (!m) return failEnvelope("sectorDetail", p, { code: "invalid-input", detail: "instrumentId" });
    const res = await queryEngine({ capability: "sector.members",
      params: { instrumentId: p.instrumentId, offset: p.offset || 0, limit: p.limit || 20 } });
    const d = res && isPlainObject(res.data) ? res.data : null;
    if (!d || !Array.isArray(d.rows)) {
      return failEnvelope("sectorDetail", p, (res && errOf(res.error)) || { code: "unavailable" });
    }
    const offset = p.offset || 0, limit = p.limit || 20;
    return envelope("sectorDetail", p, { data: {
      instrument: { instrumentId: p.instrumentId, taxonomy: typeof d.taxonomy === "string" ? d.taxonomy : "SINA",
        sectorId: typeof d.sectorId === "string" ? d.sectorId : m[1],
        providerSymbols: { "sina-boards": m[1] } },
      quote: null,
      members: { asOf: Number.isFinite(d.asOf) ? d.asOf : null, page: d.rows,
        offset, limit, total: null, hasMore: d.hasMore === true,
        source: srcOf(res.source), timing: timingOf(res.timing), quality: res.quality || null, error: errOf(res.error) },
      flow: null,
      chart: null,
    } });
  }

  /* portfolio 分节（契约 §3，M2）：本地账本域——不触引擎查询（引擎模块装载即可，不要求 owner）。
   * data = { privacy:{on}, baseCurrency:"CNY", portfolios:[{id,name,revision,currency,costBasis:"WAC",
   * counts,totals}] }。totals 用 core/10-ledger replay+valuation：价格源本期缺席（净值口径未冻结）→
   * 有在持仓的组合恒 coverage "partial"、marketValue null（不见 0、不造估值）；privacy:on → 金额
   * null+masked（coverage 非金额，如实保留）。空账本 → 空 portfolios 数组（不是错误）；
   * 损坏 → corrupt:true 只读隔离。 */
  function sectionPortfolio() {
    const la = ledgerApiOf();
    if (!la) return failEnvelope("portfolio", {}, { code: "load_failed", message: "market-engine.cjs missing or broken" });
    const privacyOn = cfg.market_privacy_mode === true;
    const shared = ledgerReplayShared();   // LF-104：与 chip 盈亏摘要共享同一次 replay（节流窗内）
    const loaded = shared.loaded;
    if (loaded.state === "corrupt") {
      return envelope("portfolio", {}, { data: { privacy: { on: privacyOn }, baseCurrency: "CNY", portfolios: [], corrupt: true, corruptReason: loaded.reason } });
    }
    const doc = loaded.state === "ok" ? loaded.doc : null;
    const rp = shared.rp;
    const portfolios = [];
    if (doc && doc.portfolios.length) {
      if (!rp || !rp.ok) return failEnvelope("portfolio", {}, { code: "corrupt", detail: "replay" });   // 写入前已回放校验，理论不可达；如实降级
      for (const p of doc.portfolios) {
        const st = rp.totals[p.id] || { realized: "0", realizedBase: null, transactions: 0, openPositions: 0, pending: 0 };
        const open = rp.positions.filter((pos) => pos.portfolioId === p.id && (pos.qty > 0n || pos.cost !== 0n));
        let costBase = null;
        let costOk = true;
        for (const pos of open) {
          if (pos.costBase == null) { costOk = false; break; }
          costBase = (costBase == null ? 0n : costBase) + pos.costBase;
        }
        const coverage = open.length === 0 ? "full" : "partial";   // 价格源缺席 → 有仓即 partial（如实）
        const realized = st.realizedBase != null ? st.realizedBase : st.realized;
        /* 逐标的持仓块（契约 §3「valuation 逐标的独立块」）：价格源缺席 → 每行 partial＋missing:["price"]，
         * 不视图侧重算、不借用别的价格；privacy:on 时金额字段全 null＋masked（遮挡不是加密）。 */
        const positions = open.slice(0, la.positionsMax).map((pos) => privacyOn
          ? { instrumentId: pos.instrumentId, currency: pos.currency, masked: true, qtyDecimal: null, costDecimal: null, avgCostDecimal: null,
              valuation: { marketValue: null, unrealized: null, priceSource: null, coverage: "partial", missing: ["privacy"] } }
          : { instrumentId: pos.instrumentId, currency: pos.currency, masked: false, qtyDecimal: la.formatDecimal(pos.qty),
              costDecimal: la.formatDecimal(pos.cost), avgCostDecimal: pos.avgCost,
              valuation: { marketValue: null, unrealized: null, priceSource: null, coverage: "partial", missing: ["price"] } });
        portfolios.push({
          id: p.id, name: p.name, revision: doc.revision, currency: p.baseCurrency, costBasis: "WAC",
          counts: { transactions: st.transactions, openPositions: open.length, pending: st.pending },
          positions,
          totals: privacyOn
            ? { masked: true, marketValue: null, cost: null, unrealized: null, realized: null, coverage }
            : { masked: false, marketValue: null, cost: costOk && costBase != null ? la.formatDecimal(costBase) : (open.length ? null : "0"),
                unrealized: null, realized, coverage },
        });
      }
    }
    return envelope("portfolio", {}, { data: { privacy: { on: privacyOn }, baseCurrency: "CNY", portfolios } });
  }
  /* ============================================ LeekFund 投影结束 ============================================ */

  /* 图表区块：分时线 / K 线 / 宏观观测序列；保底（error 与 data 并存）保留序列并带 stale 质量。 */
  function buildChartBlock(o) {
    const { period, range, res } = o;
    const block = { kind: "none", period, range, interval: null, adjustment: null, points: null, bars: null, prevClose: o.prevClose != null ? o.prevClose : null,
      unit: o.unit, indicators: null, stats: null, notes: [], source: srcOf(res && res.source), timing: timingOf(res && res.timing),
      quality: (res && res.quality) || null, error: errOf(res && res.error), data: null };
    const c = coreOf();
    const ind = c && c.indicators ? c.indicators : null;
    let series = null;
    if (period === "obs") {
      const obs = res && res.data && Array.isArray(res.data.observations) ? res.data.observations : [];
      const points = [];
      for (const x of obs) {
        if (!isPlainObject(x) || typeof x.value !== "number" || !Number.isFinite(x.value) || !(Number.isFinite(x.timestamp) && x.timestamp > 0)) continue;
        points.push({ timestamp: x.timestamp, price: x.value, volume: null });
      }
      if (points.length) { block.kind = "macro"; block.points = points; series = points; }
    } else if (KLINE_PERIODS.indexOf(period) >= 0) {
      const bars = unwrapOhlcBars(res && res.data);
      if (bars.length) {
        block.kind = "candle";
        block.interval = res.data.interval === "1w" || res.data.interval === "1M" ? res.data.interval : period;
        block.adjustment = typeof res.data.adjustment === "string" && res.data.adjustment ? res.data.adjustment : "none";
        block.bars = bars;
        series = bars;
      }
    } else {
      const chart = unwrapChartResult(res && res.data);
      if (chart) { block.kind = "line"; block.points = chart.points; series = chart.points; }
    }
    if (block.kind !== "none") {
      block.notes = block.quality && Array.isArray(block.quality.warnings) ? block.quality.warnings.slice() : [];
      // 周/月 K 由日线聚合（引擎 core/05）：契约 §3.3 的说明标记由挂载按周期保证给出，不依赖上游质量警告是否带到
      if (block.kind === "candle" && (period === "1w" || period === "1M") && block.notes.indexOf("aggregated-from-daily") < 0) block.notes.push("aggregated-from-daily");
      if (block.error) block.data = { stale: true };   // 保底：error 非空且 data 非空＝过期图
      if (o.indicators && o.indicators.length && ind && block.kind !== "macro") {
        const closes = series.map((x) => (x.close != null ? x.close : x.price));
        const want = (n) => o.indicators.indexOf(n) >= 0;
        const out = {};
        if (want("ma")) out.ma = { "5": ind.sma(closes, 5), "10": ind.sma(closes, 10), "20": ind.sma(closes, 20), "60": ind.sma(closes, 60) };
        if (want("ema")) out.ema = { "12": ind.ema(closes, 12), "26": ind.ema(closes, 26) };
        if (want("boll")) out.boll = ind.boll(closes, 20, 2);
        if (want("macd")) { const m = ind.macd(closes, 12, 26, 9); out.macd = { dif: m.dif, dea: m.dea, hist: m.hist }; }
        if (want("rsi")) out.rsi = ind.rsi(closes, 14);
        if (want("kdj")) out.kdj = block.kind === "candle" ? (() => { const k = ind.kdj(series, 9, 3, 3); return { k: k.k, d: k.d, j: k.j }; })() : null;   // KDJ 要高低收：只对 K 线有意义
        block.indicators = out;
      }
      if (ind) block.stats = ind.rangeStats(series);
    }
    return block;
  }

  /* detail（别名 quotes）：报价块＋图表块＋时钟＋相关资产＋预警＋宏观摘要在同一份里，各块独立降级不连坐。
   * 图与资产绑定：points/bars 只属于 data.instrument.instrumentId（视图按 meta.queryKey 归约，R01/R05）。 */
  async function sectionDetail(p) {
    const id = p.instrumentId;
    const ins = instrumentOf(id);
    if (!ins) return failEnvelope("detail", p, { code: "unsupported", detail: "unknown-instrument" });
    /* 兼容映射：range:"1d" → intraday；range:"1h"|"4h" → 同名 period；ohlc:true → 1d。宏观资产的缺省周期是观测序列。 */
    let period = p.period !== undefined ? p.period : "intraday";
    if (p.range !== undefined) period = INTRADAY_RANGES.indexOf(p.range) >= 0 && p.range !== "1d" ? p.range : "intraday";
    if (p.ohlc === true) period = "1d";
    const isMacro = ins.kind === "macro";
    if (isMacro && period === "intraday") period = "obs";
    if (!isMacro && period === "obs") return failEnvelope("detail", p, { code: "invalid-input", detail: "period" });
    const limit = p.limit !== undefined ? p.limit : 120;
    // 分时窗只对分时与 1h/4h 有意义；K 线与观测序列时 range 为 null（契约 §3.3）。
    // 注意周期 "1d" 与兼容入参 range:"1d" 同名但不是一回事：K 线日线的 range 是 null
    const range = period === "intraday" ? "1d" : (KLINE_PERIODS.indexOf(period) >= 0 ? null : INTRADAY_RANGES.indexOf(period) >= 0 ? period : null);
    const chartQuery = (target) => (period === "obs"
      ? { capability: "macro.series", instrumentId: target, params: { limit: Math.min(limit, 1000) } }
      : KLINE_PERIODS.indexOf(period) >= 0
        ? { capability: "chart.ohlc", instrumentId: target, params: { limit: Math.min(limit, 320), interval: period } }
        : { capability: "chart.intraday", instrumentId: target, params: { range } });
    const cmpIns = p.compare ? instrumentOf(p.compare) : null;
    const cmpQueried = !!(p.compare && cmpIns && cmpIns.kind !== "macro" && cmpIns.id !== id);
    let [quoteRes, chartRes, clockRes, cmpRes] = await Promise.all([
      queryEngine({ capability: "quote.latest", instrumentId: id, params: {} }),
      queryEngine(chartQuery(id)),
      queryEngine({ capability: "trading.clock", params: ins.exchange ? { exchange: String(ins.exchange).slice(0, 12) } : {} }),
      cmpQueried ? queryEngine(chartQuery(cmpIns.id)) : Promise.resolve(null),
    ]);
    // 单品种报价无保底时：用逐品种最后有效报价顶上（quote.latest 的 last-good 只在它自己成功过才有；芯片后台批同理）
    if (quoteRes && !(isPlainObject(quoteRes.data) && quoteRes.data) && quoteRes.error && errOf(quoteRes.error).code !== "cancelled") {
      const lg = lastGoodQuoteOf(id, errOf(quoteRes.error));
      if (lg) quoteRes = { data: lg.quote, error: lg.error, source: lg.source, timing: lg.timing, quality: lg.quality };
    }
    // 保底报价：error 与 data 并存时保留数据（过期质量随 quality 下发，R03）
    const quote = quoteRes && isPlainObject(quoteRes.data) ? quoteRes.data : null;
    const quoteError = quoteRes && quoteRes.error ? errOf(quoteRes.error) : (quote ? null : { code: "unavailable", message: "no quote" });
    // 报价块顺手喂芯片与预警（与后台回读同一口径）
    if (quote) {
      const env = { instrumentId: id, quote, error: quoteRes.error || null, source: quoteRes.source, timing: quoteRes.timing, quality: quoteRes.quality };
      if (id === chipDisplayId() && chipLive()) updateChipFromResult(chipResultOf(env));
      feedAlerts(new Map([[id, env]]));
    }
    const cov = coverageOf(id);
    const providerIds = cov ? PROVIDER_IDS.filter((pid) => Object.keys(cov).some((cap) => Array.isArray(cov[cap]) && cov[cap].indexOf(pid) >= 0))
      : Object.keys(ins.providerSymbols || {});
    const chart = buildChartBlock({ period, range, res: chartRes, prevClose: quote ? quote.previousClose : null, unit: ins.quoteUnit, indicators: p.indicators });
    let compare = null;
    if (p.compare) {
      if (!cmpIns) compare = { instrumentId: p.compare, ok: false, reason: "unknown-instrument" };
      else if (cmpIns.kind === "macro" || cmpIns.id === id) compare = { instrumentId: p.compare, ok: false, reason: "kind-not-comparable" };
      else {
        const cmpChart = buildChartBlock({ period, range, res: cmpRes, unit: cmpIns.quoteUnit, indicators: null });
        const ind = coreOf() && coreOf().indicators ? coreOf().indicators : null;
        const seriesOf = (b) => (b.kind === "none" ? [] : b.kind === "candle" ? b.bars : b.points);
        const meta = (x, b) => ({ kind: x.kind, adjustment: b.kind === "candle" ? b.adjustment : null });
        let out = ind ? ind.compareSeries(seriesOf(chart), seriesOf(cmpChart), meta(ins, chart), meta(cmpIns, cmpChart)) : { ok: false, reason: "series-not-array" };
        if (out.ok) out = Object.assign(out, { instrumentId: cmpIns.id, source: cmpChart.source, timing: cmpChart.timing, quality: cmpChart.quality, error: cmpChart.error });
        else if (!cmpChart.error && chart.kind === "none") out.reason = chart.error ? "kind-not-comparable" : out.reason;
        compare = Object.assign({ instrumentId: cmpIns.id }, out);
      }
    }
    let macro = null;
    if (isMacro && chartRes && chartRes.data && isPlainObject(chartRes.data)) {
      const md = chartRes.data;
      const obs = Array.isArray(md.observations) ? md.observations : [];
      const last = obs.length ? obs[obs.length - 1] : null;
      macro = { frequency: typeof md.frequency === "string" ? md.frequency : (ins.frequency || "daily"),
        observationDate: last && typeof last.date === "string" ? last.date : null,
        previous: typeof md.previous === "number" ? md.previous : null, change: typeof md.change === "number" ? md.change : null,
        yearsCovered: typeof md.yearsCovered === "string" ? md.yearsCovered : null, revisions: "not-available",   // 不带 vintage，如实标注
        unit: ins.quoteUnit, warnings: chartRes.quality && Array.isArray(chartRes.quality.warnings) ? chartRes.quality.warnings.slice() : [] };
    }
    const related = (await loadCatalog()).filter((x) => x.group === ins.group && x.id !== id).slice(0, 8)   // 同 group 的目录项（≤8），规则可解释
      .map((x) => ({ instrumentId: x.id, symbol: x.symbol, name: nameOf(x, x.id) }));
    return envelope("detail", p, {
      data: {
        instrument: { instrumentId: id, symbol: ins.symbol, name: nameOf(ins, id), kind: ins.kind, group: ins.group, exchange: ins.exchange,
          region: ins.region, currency: ins.currency, quoteUnit: ins.quoteUnit,
          precision: Number.isInteger(ins.precision) ? ins.precision : 2, custom: ins.custom === true,
          frequency: ins.frequency != null ? ins.frequency : null, providerIds },
        quote, error: quoteError, source: srcOf(quoteRes && quoteRes.source), timing: timingOf(quoteRes && quoteRes.timing),
        quality: (quoteRes && quoteRes.quality) || null,
        watched: cfg.market_watchlist.items.indexOf(id) >= 0, chip: id === chipDisplayId(),
        period, periods: periodsOf(ins),
        chart, compare,
        clock: clockRes && clockRes.data && isPlainObject(clockRes.data) && clockRes.data.clock ? clockRes.data.clock : null,
        related,
        alerts: alertRuleViews().filter((r) => r.instrumentId === id).map((r) => ({ id: r.id, title: r.title, type: r.type, enabled: r.enabled, state: r.state })),
        macro,
      },
      error: quoteError,   // 分节级错误＝报价块的错误（保底报价：data 与 error 并存，R03）
    });
  }

  /* sparks：迷你趋势，挂载侧 5 分钟节流；超出节流窗口且本次没排上的回 skipped。 */
  const sparks = new Map();   // instrumentId → { at, spark }
  async function sectionSparks(p) {
    const buckets = p.buckets !== undefined ? p.buckets : 24;
    const ids = Array.from(new Set(p.instrumentIds));
    const now = Date.now();
    const due = ids.filter((id) => !(sparks.has(id) && now - sparks.get(id).at < SPARK_TTL_MS));
    // 没有任何报价源的资产不取数、也不占单次名额（否则一页里的无源行会把有源行挤出本批）；它们回 skipped
    const fetchIds = due.filter((id) => instrumentOf(id) && quotableOf(id)).slice(0, SPARK_FETCH_PER_CALL);
    await mapLimit(fetchIds, 4, async (id) => {
      const res = await queryEngine({ capability: "chart.sparkline", instrumentId: id, params: { buckets } });
      const chart = unwrapChartResult(res && res.data);
      sparks.set(id, { at: Date.now(), spark: chart ? { points: chart.points, source: srcOf(res.source), timing: timingOf(res.timing), quality: res.quality || null, error: errOf(res.error) } : null });
    });
    const items = ids.map((id) => {
      const hit = sparks.get(id);
      if (hit && hit.spark) return { instrumentId: id, state: "ok", spark: hit.spark };
      if (fetchIds.indexOf(id) < 0) return { instrumentId: id, state: "skipped", spark: null };
      return { instrumentId: id, state: "error", spark: null };
    });
    return envelope("sparks", p, { data: { items } });
  }

  /* rail（右栏「市场脉搏」）：全球交易时钟（本地，零请求）＋下一重要事件＋关注资讯前三条。各块独立降级。 */
  async function sectionRail() {
    await relevantKeysNow();   // 「关注」匹配键（零请求）
    const w = defaultCalendarWindow(7);
    const [clockRes, calRes, newsRes] = await Promise.all([
      queryEngine({ capability: "trading.clock", params: {} }),
      queryEngine({ capability: "calendar.economic", params: { fromMs: w.fromMs, toMs: w.toMs } }),
      queryEngine({ capability: "news.feed", params: { limit: 6 } }),
    ]);
    const clocks = blockOf(clockRes);
    if (clocks.data && isPlainObject(clocks.data) && isPlainObject(clocks.data.global)) {
      let next = null;
      for (const key of Object.keys(clocks.data.global)) {
        const c = clocks.data.global[key];
        if (c && Number.isFinite(c.nextBoundaryMs) && c.nextBoundaryMs > clocks.data.now) next = next === null ? c.nextBoundaryMs : Math.min(next, c.nextBoundaryMs);
      }
      clocks.data = Object.assign({}, clocks.data, { nextChangeMs: next === null ? null : next - clocks.data.now });   // 视图据此定时重拉
    }
    const events = calRes && Array.isArray(calRes.data) ? calRes.data : [];
    const now = Date.now();
    const upcoming = events.filter((e) => e && Number.isFinite(e.scheduledAt) && e.scheduledAt >= now - 10 * 60e3);
    const nextEvent = upcoming.find((e) => e.importance != null && e.importance >= 4) || upcoming[0] || null;
    const newsItems = newsRes && newsRes.data && Array.isArray(newsRes.data.items) ? dedupeNews(newsRes.data.items.map((it) => newsRow(it, newsRes.source && newsRes.source.providerId))) : [];
    return envelope("rail", {}, { data: {
      clocks,
      event: Object.assign(blockOf(calRes), { data: { event: nextEvent ? calendarRow(nextEvent) : null, inMs: nextEvent ? nextEvent.scheduledAt - now : null } }),
      news: Object.assign(blockOf(newsRes), { data: { items: newsItems.slice(0, 3) } }),
    } });
  }

  const CALENDAR_FIELDS = ["id", "sourceId", "scheduledAt", "timezone", "allDay", "timeVerified", "country", "currency", "title", "titleEn",
    "importance", "actual", "forecast", "previous", "unit", "status", "affect", "updatedAt", "scopeNote", "tentative"];
  function calendarRow(e) {
    const row = {};
    for (const k of CALENDAR_FIELDS) if (e[k] !== undefined) row[k] = e[k];
    row.bookmarked = cfg.market_bookmarks.events.some((b) => b && b.id === e.id);
    const rule = liveRules(["calendar_before"]).find((r) => r.eventId === e.id);
    row.alertRuleId = rule ? rule.id : null;
    return row;
  }
  /* calendar：整窗事件随快照返回（国家 / 重要性 / 关键词筛选在视图本地做，筛选不触发网络）。 */
  async function sectionCalendar(p) {
    const w = p.fromMs !== undefined ? { fromMs: p.fromMs, toMs: p.toMs } : defaultCalendarWindow(7);
    const params = { fromMs: w.fromMs, toMs: w.toMs };
    if (p.minImportance !== undefined) params.minImportance = p.minImportance;   // 只是缩小载荷的提示
    const res = await queryEngine({ capability: "calendar.economic", params });
    const block = blockOf(res);
    const events = Array.isArray(block.data) ? block.data.slice().sort((a, b) => (a && Number.isFinite(a.scheduledAt) ? a.scheduledAt : 0) - (b && Number.isFinite(b.scheduledAt) ? b.scheduledAt : 0))
      .slice(0, 500).map(calendarRow) : [];   // 按 scheduledAt 升序（契约 §3.6）
    const countries = {};
    for (const e of events) if (typeof e.country === "string" && e.country) countries[e.country] = (countries[e.country] || 0) + 1;
    const days = [];
    const start = new Date(w.fromMs);
    for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d.getTime() < w.toMs && days.length <= CALENDAR_MAX_DAYS; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const date = localDateStr(d.getTime());
      const todays = events.filter((e) => Number.isFinite(e.scheduledAt) && localDateStr(e.scheduledAt) === date);
      days.push({ date, count: todays.length, important: todays.filter((e) => e.importance != null && e.importance >= 4).length });
    }
    const now = Date.now();
    const upcoming = events.filter((e) => Number.isFinite(e.scheduledAt) && e.scheduledAt >= now - 10 * 60e3);
    const sources = Array.isArray(res && res.sources) ? res.sources.map(String) : (res && res.source && res.source.providerId ? [String(res.source.providerId)] : []);
    return envelope("calendar", p, {
      data: { window: { fromMs: w.fromMs, toMs: w.toMs, timezone: timeZoneName }, days, events,
        countries: Object.keys(countries).map((id) => ({ id, count: countries[id] })).sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1)),
        nextEvent: upcoming.find((e) => e.importance != null && e.importance >= 4) || upcoming[0] || null,
        sources,
        coverage: { builtin: sources.indexOf("builtin-calendar") >= 0, note: sources.length === 1 && sources[0] === "builtin-calendar" ? "builtin-central-bank-schedule" : null } },
      error: block.error, source: block.source, timing: block.timing, quality: block.quality,
    });
  }

  /* 资讯行：引擎条目＋挂载派生位（安全外链 / 官方机构源 / 收藏 / 与自选相关）。 */
  let relevantKeys = null;   // 自选资产的名称/代码匹配键（relevant 用；自选变了随配置应用置空，资讯分节懒重建、零请求）
  async function relevantKeysNow() {
    if (relevantKeys) return relevantKeys;
    const byId = new Map((await loadCatalog()).map((ins) => [ins.id, ins]));
    const keys = [];
    for (const id of cfg.market_watchlist.items) {
      const ins = byId.get(id);
      if (!ins) continue;
      keys.push({ zh: String(ins.name && ins.name.zh || ""), en: String(ins.name && ins.name.en || ""), symbol: String(ins.symbol || "") });
    }
    relevantKeys = keys;
    return keys;
  }
  function isRelevant(title) {
    const t = String(title || "").toLowerCase();
    if (!t || !relevantKeys) return false;   // 匹配键还没建（自选刚变、资讯分节尚未重拉）：按不相关处理，下一拍重建
    for (const k of relevantKeys) {   // 同步取缓存：分节入口已 await relevantKeysNow()
      if (k.zh.length >= 2 && t.includes(k.zh.toLowerCase())) return true;
      const words = k.en.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
      if (words.length && words.every((w) => t.includes(w))) return true;
      if (k.symbol.length >= 2 && new RegExp("(^|[^a-z0-9])" + k.symbol.toLowerCase() + "(?=$|[^a-z0-9])").test(t)) return true;
    }
    return false;
  }
  function newsRow(it, providerId) {
    const o = isPlainObject(it) ? it : {};
    const pid = typeof o.providerId === "string" && o.providerId ? o.providerId : (providerId == null ? null : String(providerId));
    const id = o.id != null ? String(o.id) : "";
    return { id, providerId: pid, publishedAt: Number.isFinite(o.publishedAt) ? o.publishedAt : null,
      title: typeof o.title === "string" ? o.title : "", summary: typeof o.summary === "string" ? o.summary : null,
      url: typeof o.url === "string" && o.url ? o.url : null, safeUrl: safeNewsUrl(o.url),
      importance: Number.isFinite(o.importance) ? o.importance : null, tags: Array.isArray(o.tags) ? o.tags.map(String).slice(0, 12) : [],
      official: OFFICIAL_NEWS_PROVIDERS.indexOf(pid) >= 0,
      bookmarked: cfg.market_bookmarks.news.some((b) => b && b.id === id && b.providerId === pid),
      relevant: isRelevant(o.title) };
  }
  /* 展示序：各流按 publishedAt 归并（新的在前）；同源按 id；跨源只在「标题归一后完全相同且发布时间相差 ≤60 秒」时合并。 */
  function dedupeNews(items) {
    const out = [];
    const norm = (s) => String(s || "").toLowerCase().replace(/[\s\p{P}]+/gu, "");
    for (const it of items) {
      if (!it || !it.id) continue;
      const dup = out.find((x) => (x.providerId === it.providerId && x.id === it.id)
        || (x.providerId !== it.providerId && norm(x.title) && norm(x.title) === norm(it.title)
          && x.publishedAt != null && it.publishedAt != null && Math.abs(x.publishedAt - it.publishedAt) <= 60e3));
      if (!dup) out.push(it);
    }
    return out.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  }
  /* news：多源各自分页（每源独立游标与 error/timing/quality，一条流失败不影响其它流）。
   * 不带 cursors＝各可用源的首屏；带 cursors＝只续列出的源（未列出的流本次不动，不从头重拉）。 */
  async function sectionNews(p) {
    await relevantKeysNow();   // 先备好「关注」匹配键（零请求），newsRow 同步取用
    const reg = registryNow();
    const routes = reg && reg.routes ? reg.routes : {};
    const newsSourceIds = PROVIDER_IDS.filter((id) => capabilitiesOf(id).indexOf("news.feed") >= 0);
    const liveRoute = Array.isArray(routes["news.feed"]) ? routes["news.feed"] : [];
    const limit = p.limit !== undefined ? p.limit : 20;
    const gateReasonOf = (id) => providerGate(id).gateReason || "no-source";   // 与设置页同一个门结论
    const sources = newsSourceIds.map((id) => (liveRoute.indexOf(id) >= 0
      ? { providerId: id, available: true, reason: null } : { providerId: id, available: false, reason: gateReasonOf(id) }));
    const targets = p.cursors
      ? Object.keys(p.cursors).filter((id) => liveRoute.indexOf(id) >= 0).map((id) => ({ id, cursor: p.cursors[id] }))
      : liveRoute.map((id) => ({ id, cursor: null }));
    const streams = await mapLimit(targets, 4, async (t) => {
      const params = { source: t.id, limit };
      if (t.cursor) params.cursor = t.cursor;
      const res = await queryEngine({ capability: "news.feed", params });
      const okPage = res && res.data && Array.isArray(res.data.items);
      const b = blockOf(res);
      return { providerId: t.id,
        items: okPage ? dedupeNews(res.data.items.map((it) => newsRow(it, t.id))) : [],
        cursor: okPage && typeof res.data.cursor === "string" && res.data.cursor ? res.data.cursor : null,
        hasMore: okPage ? res.data.hasMore === true : false,
        reset: okPage && res.data.reset === true,           // 游标失效：reset:true 且 items 为首屏，视图须重置该流
        error: b.error, source: b.source, timing: b.timing, quality: b.quality };   // 每源独立：一条流失败不影响其它流
    });
    let search = null;
    if (p.search) {
      const route = Array.isArray(routes["news.search"]) ? routes["news.search"] : [];
      const capIds = PROVIDER_IDS.filter((id) => capabilitiesOf(id).indexOf("news.search") >= 0);
      if (!cfg.market_enabled) search = { status: "unavailable", reason: "disabled", items: [], cursor: null, hasMore: false, sources: [], error: null, timing: null, quality: null };
      else if (!capIds.length) search = { status: "unavailable", reason: "no-source", items: [], cursor: null, hasMore: false, sources: [], error: null, timing: null, quality: null };
      else if (!route.length) search = { status: "unavailable", reason: gateReasonOf(capIds[0]), items: [], cursor: null, hasMore: false, sources: [], error: null, timing: null, quality: null };
      else {
        const params = { keyword: String(p.search.keyword) };   // 上限 32 由入参校验把关（超长回 invalid-input，不静默截断）
        if (typeof p.search.cursor === "string" && p.search.cursor) params.cursor = p.search.cursor;
        const res = await queryEngine({ capability: "news.search", params });
        const okPage = res && res.data && Array.isArray(res.data.items);
        const b = blockOf(res);
        search = { status: okPage ? "ok" : "unavailable", reason: okPage ? null : (b.error ? b.error.code : "unavailable"),
          items: okPage ? dedupeNews(res.data.items.map((it) => newsRow(it, res.source && res.source.providerId))) : [],
          cursor: okPage && typeof res.data.cursor === "string" && res.data.cursor ? res.data.cursor : null,
          hasMore: okPage ? res.data.hasMore === true : false,
          sources: res && res.source && res.source.providerId ? [String(res.source.providerId)] : [],
          error: b.error, timing: b.timing, quality: b.quality };
      }
    }
    // 收藏清单随分节下发（只含标识符与链接，契约 §3.7）：不在当前各流里的书签，视图按链接行展示——
    // 只可打开 safeUrl（https 且主机在白名单）；原始 url 供识别
    const bookmarks = cfg.market_bookmarks.news.slice().sort((a, b) => (b.at || 0) - (a.at || 0))
      .map((b) => ({ id: b.id, providerId: b.providerId, url: b.url != null ? b.url : null, safeUrl: b.url != null ? safeNewsUrl(b.url) : null, at: b.at }));
    return envelope("news", p, { data: { streams, items: dedupeNews(streams.reduce((a, s) => a.concat(s.items), [])), sources, search, bookmarks } });
  }

  /* alerts：设置、规则、历史、引擎状态与投递通道（本地投影）。 */
  function sectionAlerts() {
    const al = cfg.market_alerts;
    const snap = alertEngine ? alertEngine.snapshot() : null;
    return envelope("alerts", {}, { data: {
      settings: { enabled: al.enabled === true, quietStart: al.quietStart, quietEnd: al.quietEnd, defaultCooldownMin: al.defaultCooldownMin, petNotifyEnabled: al.petNotifyEnabled === true },
      rules: alertRuleViews(),
      history: alertEngine ? alertEngine.getHistory(50) : [],
      engine: { enabled: snap ? snap.enabled === true : false, generation: snap ? snap.generation : null,
        notifiedLastMinute: snap ? snap.notifiedLastMinute : 0, maxRules: ALERT_RULES_MAX, maxNotifyPerMin: ALERT_NOTIFY_PER_MIN },
      channel: { available: chipLive(), kind: chipLive() ? "chip-takeover" : null, reason: chipLive() ? null : (!cfg.market_chip_enabled ? "chip-disabled" : "chip-hidden") },
      types: ALERT_TYPES.slice(),
    } });
  }

  /* macro（scope:"curve"）：国债收益率曲线。同观察日、期限一致：取全部期限都有观测值的最近一个日期；
   * 任一期限在该日缺值 → sameDate:false 并在 points[].date 逐项给真实日期。 */
  async function sectionMacro() {
    const runs = await mapLimit(CURVE_TENORS, 4, async (t) => ({
      tenor: t,
      res: await queryEngine({ capability: "macro.series", instrumentId: t[2], params: { limit: 8 } }),
    }));
    const series = runs.map(({ tenor, res }) => ({
      tenor,
      obs: res && res.data && Array.isArray(res.data.observations) ? res.data.observations
        .filter((o) => isPlainObject(o) && typeof o.date === "string" && typeof o.value === "number" && Number.isFinite(o.value))
        .map((o) => ({ date: o.date, value: o.value })) : [],
      error: errOf(res && res.error), res,
    }));
    const allDates = Array.from(new Set(series.reduce((a, s) => a.concat(s.obs.map((o) => o.date)), []))).sort();
    const atOrBefore = (s, date) => { for (let i = s.obs.length - 1; i >= 0; i--) if (s.obs[i].date <= date) return s.obs[i]; return null; };
    const pickDate = (pool) => { for (let i = pool.length - 1; i >= 0; i--) if (series.every((s) => s.obs.some((o) => o.date === pool[i]))) return pool[i]; return null; };
    let observationDate = pickDate(allDates);
    let sameDate = true;
    if (!observationDate) {   // 窗口内没有全体同日：以各期限最新观测日里最晚的那天为基准，逐期限取该日及以前最近的一期
      observationDate = allDates.length ? allDates[allDates.length - 1] : null;
      sameDate = false;
    }
    const points = series.map((s) => {
      const o = observationDate ? atOrBefore(s, observationDate) : null;
      return { tenor: s.tenor[0], months: s.tenor[1], value: o ? o.value : null, date: o ? o.date : null, instrumentId: s.tenor[2] };
    });
    const before = observationDate ? allDates.filter((d) => d < observationDate) : [];
    let previousDate = pickDate(before);
    if (!previousDate && before.length) previousDate = before[before.length - 1];
    const previousPoints = previousDate ? series.map((s) => ({ tenor: s.tenor[0], value: (atOrBefore(s, previousDate) || {}).value != null ? atOrBefore(s, previousDate).value : null })) : null;
    const okRuns = runs.filter((r) => r.res && !r.res.error && r.res.data);
    const providers = Array.from(new Set(okRuns.map((r) => r.res.source && r.res.source.providerId)));
    const lastOk = okRuns[okRuns.length - 1];
    const errors = series.map((s) => s.error).filter(Boolean);
    return envelope("macro", { scope: "curve" }, { data: { curve: {
      data: { observationDate, sameDate, unit: "%", points, previousDate, previousPoints },
      error: okRuns.length ? null : (errors[0] || { code: "unavailable", message: "no observations" }),
      source: providers.length === 1 ? srcOf(lastOk.source) : { providerId: null, fallbackFrom: [] },
      timing: lastOk ? timingOf(lastOk.timing) : null, quality: lastOk ? lastOk.quality || null : null,
    } } });
  }

  function rightsOf(rec) {
    if (!rec) return "unknown";
    const kinds = Array.isArray(rec.evidence) ? rec.evidence.map((e) => e && e.kind) : [];
    if (rec.admission !== "APPROVED") return kinds.indexOf("retired") >= 0 ? "retired" : "not-admitted";
    if (kinds.indexOf("rights") >= 0) return "rights-recorded";
    if (kinds.indexOf("maintainer-decision") >= 0 || kinds.indexOf("decision") >= 0) return "maintainer-decision";
    return kinds.indexOf("terms-missing") >= 0 ? "terms-missing" : "unknown";
  }

  /* settings：不碰数据网络（关闭态也要可读：页面靠它渲染启用入口与偏好）。registered/gateReason 在引擎活跃时
   * 取自 health() 的真实登记表，否则按门镜像推算。Token 永不回显，只有 credentialSet 布尔。 */
  async function sectionSettings() {
    let health = null;
    if (engine.active && engine.L && typeof engine.L.health === "function") {
      try { health = await engine.L.health(); } catch { health = null; }
    }
    const healthProviders = new Map((health && Array.isArray(health.providers) ? health.providers : []).map((p) => [p && p.id, p]));
    const admissionList = engine.loaded && engine.mod && Array.isArray(engine.mod.PROVIDER_ADMISSION) ? engine.mod.PROVIDER_ADMISSION : [];
    const caps = manifestCapsNow();
    const providers = PROVIDER_IDS.map((id) => {
      const m = MIRROR_BY_ID[id];
      const gate = providerGate(id);
      const hp = healthProviders.get(id) || null;
      return { id, name: { zh: m.zh, en: m.en }, admission: admissionOf(id),
        enabled: !!(cfg.market_providers[id] && cfg.market_providers[id].enabled === true), defaultEnabled: m.defaultEnabled === true,
        needsCredential: m.credentialMode === "required", credentialMode: m.credentialMode, credentialSet: !!credentials.get(id),
        consentRecorded: isPlainObject(cfg.market_provider_consents[id]),
        registered: hp ? hp.consentOk !== false : gate.registered, gateReason: hp ? (hp.gateReason || null) : gate.gateReason,
        capabilities: caps && caps[id] ? caps[id].capabilities.slice() : [],
        attribution: caps && caps[id] && caps[id].attribution ? caps[id].attribution : m.zh,
        rights: rightsOf(admissionList.find((r) => r && r.id === id)) };
    });
    const wl = cfg.market_watchlist;
    const legacy = { configPresent: fileExists(path.join(runtimeDir, "market-config.json")), credentialPresent: dataPath ? fileExists(path.join(dataPath, "market", "credential.json")) : false };
    return envelope("settings", {}, { data: {
      schema: SCHEMA_CONFIG, version: MARKET_CONFIG_VERSION, revision: mountGen, exists: cfgFile.exists, corrupt: cfgFile.corrupt,
      config: {
        market_enabled: cfg.market_enabled, market_nav_enabled: cfg.market_nav_enabled, market_chip_enabled: cfg.market_chip_enabled,
        market_chip_instrument: cfg.market_chip_instrument, market_chip_mode: cfg.market_chip_mode,
        market_chip_template: cfg.market_chip_template, market_chip_portfolio_summary: cfg.market_chip_portfolio_summary,
        market_color_mode: cfg.market_color_mode, market_refresh_base_seconds: cfg.market_refresh_base_seconds,
      },
      chipModes: CHIP_MODES.slice(), colorModes: COLOR_MODES.slice(),
      chipChoices: chipChoiceRows(),   // 「行情芯片资产」的选项：与状态文件同一条来源（视图设置页的下拉读这里）
      providers,
      watchlist: { count: wl.items.length, max: WATCHLIST_MAX, highFreq: wl.highFreq.length, highFreqMax: HIGH_FREQ_MAX, groups: wl.groups.length, groupsMax: GROUPS_MAX, revision: wl.revision },
      alerts: { enabled: cfg.market_alerts.enabled === true, rules: cfg.market_alerts.rules.length, max: ALERT_RULES_MAX },
      limits: { watchlistMax: WATCHLIST_MAX, highFreqMax: HIGH_FREQ_MAX, groupsMax: GROUPS_MAX, customInstrumentsMax: CUSTOM_INSTRUMENTS_MAX },
      customInstruments: (await loadCatalog()).filter((x) => x.custom === true).map((x) => ({ id: x.id, name: nameOf(x, x.id), providerIds: Object.keys(x.providerSymbols || {}) })),
      legacy,
    } });
  }
  const fileExists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

  /* diagnostics：模块 / 引擎状态、路由、逐源熔断与预算、计数、P50/P95、平台、配置修订与诊断、说明行。 */
  async function sectionDiagnostics() {
    let health = null;
    if (engine.active && engine.L && typeof engine.L.health === "function") {
      try { health = await engine.L.health(); } catch { health = null; }
    }
    const ms = moduleState();
    const notes = ["market-mcp-removed", "local-only"];
    notes.push(`module=${ms.module}${ms.reason ? " reason=" + ms.reason : ""}`);
    notes.push("engine=" + (engine.active && engine.role !== "none" ? engine.role + "/" + engine.status + (engine.statusReason ? " reason=" + engine.statusReason : "") : "not-running"));
    if (engine.failed) notes.push("engine-load-failed (market-engine.cjs 缺失或损坏，其它扩展功能不受影响)");
    const dirNote = engineDirNote();
    if (dirNote) notes.push(dirNote);   // 引擎起不来且原因在目录：原因码（不是目录 / 上级目录不可信 / 不可写…），不带路径
    notes.push("pet-notify-channel-blocked");   // 宠物通知通道未接通（没有从行情挂载到宠物通知服务的已验证通路）：如实标注
    notes.push(`triggers=${Array.from(engine.startTriggers).join(",") || "none"}`);
    for (const [k, v] of Object.entries(diagCounts)) notes.push(`diag ${k}×${v}`);
    const credentialSet = {};
    for (const id of PROVIDER_IDS) if (credentialModeOf(id) !== "none") credentialSet[id] = !!credentials.get(id);
    return envelope("diagnostics", {}, { data: {
      module: { enabled: cfg.market_enabled, state: ms.module, reason: ms.reason || "" },
      engine: Object.assign(engineBrief(), { generation: engine.generation }),
      health,
      config: { revision: mountGen, exists: cfgFile.exists, corrupt: cfgFile.corrupt, diagnostics: cfgDiag.slice(0, 50) },
      credentialSet,
      platform: { os: process.platform, endpointKind: endpointKind() },
      counts: Object.assign({}, diagCounts),
      notes,
    } });
  }
  // 引擎的只读诊断（__diag 非冻结面）：桩引擎可能没有这个方法，取不到按空处理
  function engineDiag() {
    try { return engine.L && typeof engine.L.__diag === "function" ? engine.L.__diag() : null; } catch { return null; }
  }
  function engineDirNote() {
    const d = engineDiag();
    const why = d && typeof d.dirReason === "string" ? d.dirReason : "";
    return why ? "engine-dir=" + why : "";
  }
  // "unix"＝数据目录里的 gw.sock；"short-name-fallback"＝数据目录放不下全名、用了短文件名 m.s；
  // "short-dir-fallback"＝数据目录整个放不下、端点落在系统临时目录下的私有短目录（V4，架构分册 §3.8）；
  // "pipe"＝Windows 具名管道（引擎照常成为 owner，只是端点不是 socket 文件）；"none"＝引擎没起来 / 没有端点
  function endpointKind() {
    if (!engine.active || !engine.L) return "none";
    const d = engineDiag();
    let ep = "";
    try { ep = d && typeof d.endpoint === "string" ? d.endpoint : ""; } catch { ep = ""; }
    if (!ep) return "none";
    // 种类由引擎判定（00-owner mktResolveMarketDir 的 kind）：管道名没有 basename 可判，统一从这里取
    if (d && d.dirKind === "pipe") return "pipe";
    if (d && d.dirKind === "short-dir") return "short-dir-fallback";
    const base = path.basename(ep);
    return base === "gw.sock" ? "unix" : "short-name-fallback";
  }

  async function buildSnapshot(section, params) {
    // settings / diagnostics 不触数据网络（关闭态也要可读）
    if (section === "settings") return sectionSettings();
    if (section === "diagnostics") return sectionDiagnostics();
    // portfolio（M2）：本地账本域——不触引擎查询、不要求 owner，但 market_enabled 关＝零足迹
    // （R2-A09 必改：关闭态不得 require 引擎/建 market-v4/ 目录，契约 §1 硬规则与 settings/diagnostics 例外同口径）
    if (section === "portfolio") {
      if (!cfg.market_enabled) return failEnvelope(section, params, { code: "disabled" });
      return sectionPortfolio();
    }
    if (section === "alerts") {
      if (!cfg.market_enabled) return failEnvelope(section, params, { code: "disabled" });
      return sectionAlerts();
    }
    const gate = absentGate();
    if (gate) return failEnvelope(section, params, gate);
    switch (section) {
      case "market": return sectionMarket(params);
      case "watch": return sectionWatch(params);
      case "detail": return sectionDetail(params);
      case "sparks": return sectionSparks(params);
      case "rail": return sectionRail();
      case "calendar": return sectionCalendar(params);
      case "news": return sectionNews(params);
      case "macro": return sectionMacro();
      case "funds": return sectionFunds(params);
      case "fundDetail": return sectionFundDetail(params);
      case "dataCenter": return sectionDataCenter(params);
      case "sectors": return sectionSectors(params);
      case "sectorDetail": return sectionSectorDetail(params);
      default: return failEnvelope(section, params, { code: "invalid-input", detail: "section" });
    }
  }

  /* ============================================== 动作（契约 §4，逐条约束）==============================================
   * 全部校验同步完成后才触引擎 / 文件。写动作结果以挂载回执为准（视图不得先改本地状态再假装成功）。 */
  const isId = (v) => typeof v === "string" && ID_RE.test(v);
  const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
  const badInput = (detail) => ({ ok: false, error: detail ? { code: "invalid-input", detail } : { code: "invalid-input" } });
  const GROUP_NAME_RESERVED = ["all", "__proto__", "constructor", "prototype"];
  function groupNameError(name) {
    if (typeof name !== "string") return "name";
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 18) return "name";
    if (!GROUP_NAME_RE.test(trimmed)) return "name";
    if (GROUP_NAME_RESERVED.indexOf(trimmed.toLowerCase()) >= 0) return "name";
    return null;
  }
  const newId = (prefix) => prefix + Date.now().toString(36) + randomBytes(3).toString("hex");

  /* 自选变更的统一写面：锁内读改写；revision 由写入方维护（锁内 +1，只增不清）。
   * expectedRevision 非 undefined（reorder / 导入确认）时先做 CAS——与文件当前修订不一致抛冲突哨兵
   * （调用方转结构化回执），不落盘、不覆盖其他窗口刚写的自选。 */
  async function mutateWatchlist(mutator, expectedRevision) {
    try {
      const r = await writeMarketConfigFile(runtimeDir, (c) => {
        const wl = c.market_watchlist;
        const curRev = isInt(wl.revision, 0, Number.MAX_SAFE_INTEGER) ? wl.revision : 0;
        if (expectedRevision !== undefined && curRev !== expectedRevision) {
          const e = new Error("watchlist revision conflict");
          e.marketRevisionConflict = { revision: curRev, watchlist: JSON.parse(JSON.stringify(wl)) };
          throw e;
        }
        if (mutator(wl, c) === false) {   // 无变化：不写盘、不动 revision（整批已是目标状态）
          const e2 = new Error("watchlist unchanged");
          e2.marketNoop = true;
          throw e2;
        }
        wl.revision = curRev + 1;
      });
      if (!r.ok) return r;
      applyConfigObject(normalizeMarketConfig(r.config).cfg);
      return { ok: true, config: r.config };
    } catch (e) {
      if (e && (e.marketRevisionConflict || e.marketInvalidOrder || e.marketHfMax)) throw e;   // 结构化回执哨兵：由调用方转成回执，不吞成写失败
      if (e && e.marketNoop) return { ok: true, noop: true };
      diag("config_write_failed");
      return { ok: false, error: { code: "config_write_failed" } };
    }
  }
  const conflictReceipt = (e) => ({ ok: false, error: { code: "conflict" }, revision: e.marketRevisionConflict.revision, watchlist: e.marketRevisionConflict.watchlist });
  /* 资产目录成员资格（watch.add）：有 core 时本地判定；没有时走本地检索（零网络）。 */
  async function instrumentKnown(id) {
    if (instrumentOf(id)) return true;
    if (!engine.active) return false;
    return (await loadCatalog()).some((x) => x && x.id === id);
  }

  /* ---- 预警规则入参（契约 §4 alert.create）：类型必填项缺失 → invalid-input。冷却按分钟存（0–1440），交给引擎时换算毫秒。 ---- */
  function alertRuleFromInput(a) {
    if (ALERT_TYPES.indexOf(a.type) < 0) return { error: "type" };
    const priceType = PRICE_ALERT_TYPES.indexOf(a.type) >= 0;
    if (priceType && !isId(a.instrumentId)) return { error: "instrumentId" };
    if (a.type === "calendar_before" && (typeof a.eventId !== "string" || !a.eventId || a.eventId.length > 160)) return { error: "eventId" };
    if (a.type === "trading_clock" && (typeof a.exchange !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(a.exchange))) return { error: "exchange" };
    if (typeof a.threshold !== "number" || !Number.isFinite(a.threshold)) return { error: "threshold" };
    if ((a.type === "calendar_before" || a.type === "trading_clock") && !isInt(a.threshold, 1, 1440)) return { error: "threshold" };   // 提前量（分钟）
    const dirOk = priceType
      ? ((a.type === "pct_change" || a.type === "period_high_low") ? [undefined, "up", "down"] : [undefined])
      : (a.type === "trading_clock" ? ["before-close", "before-open"] : [undefined]);
    if (dirOk.indexOf(a.direction) < 0) return { error: "direction" };
    if (a.oneShot !== undefined && typeof a.oneShot !== "boolean") return { error: "oneShot" };
    if (a.cooldownMin !== undefined && !isInt(a.cooldownMin, 0, 1440)) return { error: "cooldownMin" };
    if (a.requireMarketOpen !== undefined && typeof a.requireMarketOpen !== "boolean") return { error: "requireMarketOpen" };
    if (a.windowSamples !== undefined && !isInt(a.windowSamples, 3, 240)) return { error: "windowSamples" };
    if (a.title !== undefined && (typeof a.title !== "string" || a.title.length > 80)) return { error: "title" };
    const rule = { id: newId("r"), revision: 1, type: a.type, threshold: a.threshold, enabled: true,
      windowSamples: a.windowSamples !== undefined ? a.windowSamples : 20 };
    if (a.cooldownMin !== undefined) rule.cooldownMin = a.cooldownMin;   // 没给就不落键：跟随当前缺省冷却（改 alert.settings 的缺省对它即时生效）
    if (priceType) rule.instrumentId = a.instrumentId;
    if (a.type === "calendar_before") rule.eventId = a.eventId;
    if (a.type === "trading_clock") rule.exchange = a.exchange.toUpperCase();
    if (a.direction !== undefined) rule.direction = a.direction;
    rule.title = a.title !== undefined && a.title.trim() ? a.title.trim() : "";
    if (a.oneShot === true) rule.oneShot = true;
    if (a.requireMarketOpen === true) rule.requireMarketOpen = true;
    return { rule };
  }

  /* 导入预览的凭据防线：只认偏好（items / highFreq / groups / memberships / version / revision）；
   * 任意深度出现疑似凭据键 → 整体拒绝（导入文件永远不是凭据的载体）。 */
  function containsCredentialKey(node, depth) {
    if (!node || typeof node !== "object" || (depth || 0) > 6) return false;
    for (const k of Object.keys(node)) {
      if (/token|secret|passw|credential|api[-_]?key|auth/i.test(k)) return true;
      if (containsCredentialKey(node[k], (depth || 0) + 1)) return true;
    }
    return false;
  }

  async function handleAction(input, call) {
    const a = isPlainObject(input) ? input : {};
    const action = typeof a.action === "string" ? a.action : "";
    switch (action) {
      /* ---------- 设置 ---------- */
      case "settings.update": {
        const values = a.values;
        if (!isPlainObject(values) || !Object.keys(values).length || Object.keys(values).length > 12) return badInput("values");
        const SETTINGS_KEYS = ["market_enabled", "market_nav_enabled", "market_chip_enabled", "market_chip_instrument", "market_chip_mode",
          "market_color_mode", "market_refresh_base_seconds", "market_providers", "market_routes",
          "market_chip_template", "market_chip_portfolio_summary"];
        for (const k of Object.keys(values)) if (SETTINGS_KEYS.indexOf(k) < 0) return badInput(k);
        if (values.market_enabled !== undefined && typeof values.market_enabled !== "boolean") return badInput("market_enabled");
        if (values.market_nav_enabled !== undefined && typeof values.market_nav_enabled !== "boolean") return badInput("market_nav_enabled");
        if (values.market_chip_enabled !== undefined && typeof values.market_chip_enabled !== "boolean") return badInput("market_chip_enabled");
        if (values.market_chip_instrument !== undefined && !isId(values.market_chip_instrument)) return badInput("market_chip_instrument");
        if (values.market_chip_mode !== undefined && CHIP_MODES.indexOf(values.market_chip_mode) < 0) return badInput("market_chip_mode");
        if (values.market_chip_template !== undefined && (typeof values.market_chip_template !== "string" || values.market_chip_template.length > 120)) return badInput("market_chip_template");
        if (values.market_chip_portfolio_summary !== undefined && typeof values.market_chip_portfolio_summary !== "boolean") return badInput("market_chip_portfolio_summary");
        if (values.market_color_mode !== undefined && COLOR_MODES.indexOf(values.market_color_mode) < 0) return badInput("market_color_mode");
        if (values.market_refresh_base_seconds !== undefined && !isInt(values.market_refresh_base_seconds, 30, 120)) return badInput("market_refresh_base_seconds");
        if (values.market_routes !== undefined) {
          const routes = values.market_routes;
          if (!isPlainObject(routes)) return badInput("market_routes");
          for (const cap of Object.keys(routes)) {
            const arr = routes[cap];
            if (CAPABILITY_NAMES.indexOf(cap) < 0 || !Array.isArray(arr) || arr.length > 8 || arr.some((x) => !PROVIDER_ID_RE.test(x))) return badInput("market_routes");
          }
        }
        let providers = null;
        if (values.market_providers !== undefined) {
          if (!isPlainObject(values.market_providers)) return badInput("market_providers");
          providers = {};
          for (const id of Object.keys(values.market_providers)) {
            const v = values.market_providers[id];
            if (PROVIDER_IDS.indexOf(id) < 0 || !isPlainObject(v) || typeof v.enabled !== "boolean") return badInput("market_providers");
            if (v.enabled === true && admissionOf(id) !== "APPROVED") return { ok: false, error: { code: "unsupported", detail: "admission" } };   // BLOCKED 源不可启用
            providers[id] = { enabled: v.enabled };
          }
        }
        const r = await updateConfigFromAction((c) => {
          const prior = c.market_providers;
          for (const k of Object.keys(values)) {
            if (k === "market_providers" || k === "market_routes") continue;
            c[k] = values[k];
          }
          if (values.market_routes !== undefined) c.market_routes = JSON.parse(JSON.stringify(values.market_routes));
          if (providers) {
            c.market_providers = providers;   // 整表替换（视图提交的是完整的启用表）
            writeConsentsOnEnable(c, prior, providers);
          }
        });
        if (!r.ok) return r;
        const out = normalizeMarketConfig(r.config).cfg;
        return { ok: true, data: { config: {
          market_enabled: out.market_enabled, market_nav_enabled: out.market_nav_enabled, market_chip_enabled: out.market_chip_enabled,
          market_chip_instrument: out.market_chip_instrument, market_chip_mode: out.market_chip_mode, market_color_mode: out.market_color_mode,
          market_chip_template: out.market_chip_template, market_chip_portfolio_summary: out.market_chip_portfolio_summary,
          market_refresh_base_seconds: out.market_refresh_base_seconds, market_providers: out.market_providers, market_routes: out.market_routes } } };
      }
      case "provider.set": {
        if (typeof a.providerId !== "string" || !PROVIDER_ID_RE.test(a.providerId) || typeof a.enabled !== "boolean") return badInput("providerId");
        const id = a.providerId;
        if (PROVIDER_IDS.indexOf(id) < 0) return badInput("providerId");
        if (a.enabled && admissionOf(id) !== "APPROVED") return { ok: false, error: { code: "unsupported", detail: "admission" } };
        const r = await updateConfigFromAction((c) => {
          const prior = c.market_providers;
          c.market_providers = Object.assign({}, c.market_providers, { [id]: { enabled: a.enabled } });   // 单源版：按源合并
          writeConsentsOnEnable(c, prior, c.market_providers);
        });
        if (!r.ok) return r;
        // 需凭据未设：配置已记、引擎未登记（gate:"credential" 如实告知）
        const gate = providerGate(id);
        return { ok: true, data: { enabled: a.enabled, registered: gate.registered, ...(a.enabled && gate.gateReason ? { gate: gate.gateReason } : {}) } };
      }
      /* ---------- 自选 ---------- */
      case "watch.add": {
        if (!isId(a.instrumentId)) return badInput("instrumentId");
        if (cfg.market_watchlist.items.indexOf(a.instrumentId) >= 0) return { ok: true, data: { added: false } };
        if (cfg.market_watchlist.items.length >= WATCHLIST_MAX) return { ok: false, error: { code: "invalid-input", detail: "watchlist-max" } };
        if (!(await instrumentKnown(a.instrumentId))) return { ok: false, error: { code: "unsupported", detail: "not-in-catalog" } };
        const r = await mutateWatchlist((wl) => { wl.items.push(a.instrumentId); });
        return r.ok ? { ok: true, data: { added: true, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.remove": {
        if (!isId(a.instrumentId)) return badInput("instrumentId");
        const id = a.instrumentId;
        if (cfg.market_watchlist.items.indexOf(id) < 0) return { ok: true, data: { removed: false } };   // 幂等
        const r = await mutateWatchlist((wl) => {   // 连带移出高频与全部分组
          wl.items = wl.items.filter((x) => x !== id);
          wl.highFreq = wl.highFreq.filter((x) => x !== id);
          for (const gid of Object.keys(wl.memberships)) wl.memberships[gid] = wl.memberships[gid].filter((x) => x !== id);
        });
        return r.ok ? { ok: true, data: { removed: true, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.reorder": {
        if (!Array.isArray(a.order) || a.order.length > WATCHLIST_MAX) return badInput("order");
        if (!isInt(a.expectedRevision, 0, Number.MAX_SAFE_INTEGER)) return badInput("expectedRevision");
        if (a.order.some((x) => typeof x !== "string")) return badInput("order");
        const order = a.order.slice();
        try {
          // 排列校验放在锁内、CAS 之后：修订过期先报 conflict（自选已在别处变更，order 对不上是结果不是原因）；
          // 修订最新但 order 不是当前自选的排列才是 invalid-input
          const r = await mutateWatchlist((wl) => {
            if (wl.items.length !== order.length || !wl.items.every((x) => order.indexOf(x) >= 0)) {
              const e = new Error("order is not a permutation of the watchlist");
              e.marketInvalidOrder = true;
              throw e;
            }
            wl.items = order;
          }, a.expectedRevision);
          return r.ok ? { ok: true, data: { revision: cfg.market_watchlist.revision } } : r;
        } catch (e) {
          if (e && e.marketRevisionConflict) return conflictReceipt(e);
          if (e && e.marketInvalidOrder) return badInput("order");
          throw e;
        }
      }
      case "watch.setChip": {
        if (!isId(a.instrumentId)) return badInput("instrumentId");
        const r = await updateConfigFromAction((c) => { c.market_chip_instrument = a.instrumentId; });
        return r.ok ? { ok: true, data: { instrumentId: a.instrumentId } } : r;
      }
      case "watch.setHighFreq": {
        if (!isId(a.instrumentId) || typeof a.pinned !== "boolean") return badInput("instrumentId");
        const id = a.instrumentId;
        if (cfg.market_watchlist.items.indexOf(id) < 0) return badInput("instrumentId");   // 只能给自选里的资产钉高频
        if (a.pinned && cfg.market_watchlist.highFreq.indexOf(id) < 0 && cfg.market_watchlist.highFreq.length >= HIGH_FREQ_MAX) {
          return { ok: false, error: { code: "invalid-input", detail: "highfreq-max" } };
        }
        const r = await mutateWatchlist((wl) => {
          wl.highFreq = a.pinned ? wl.highFreq.concat([id]) : wl.highFreq.filter((x) => x !== id);
        });
        return r.ok ? { ok: true, data: { instrumentId: id, pinned: a.pinned, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.group.create": {
        const nameErr = groupNameError(a.name);
        if (nameErr) return badInput(nameErr);
        const name = a.name.trim();
        if (cfg.market_watchlist.groups.length >= GROUPS_MAX) return { ok: false, error: { code: "invalid-input", detail: "groups-max" } };
        if (cfg.market_watchlist.groups.some((g) => g.name.trim().toLowerCase() === name.toLowerCase())) return badInput("name");   // 不得重名
        const group = { id: newId("g"), name };
        const r = await mutateWatchlist((wl) => { wl.groups.push(group); });
        return r.ok ? { ok: true, data: { group, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.group.rename": {
        if (typeof a.groupId !== "string" || !cfg.market_watchlist.groups.some((g) => g.id === a.groupId)) return badInput("groupId");
        const nameErr = groupNameError(a.name);
        if (nameErr) return badInput(nameErr);
        const name = a.name.trim();
        if (cfg.market_watchlist.groups.some((g) => g.id !== a.groupId && g.name.trim().toLowerCase() === name.toLowerCase())) return badInput("name");
        const r = await mutateWatchlist((wl) => {
          const g = wl.groups.find((x) => x.id === a.groupId);
          g.name = name;
          delete g.builtin;   // 用户改名后以 name 为准
        });
        return r.ok ? { ok: true, data: { group: { id: a.groupId, name }, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.group.delete": {
        if (typeof a.groupId !== "string" || !a.groupId) return badInput("groupId");
        if (a.groupId === "all") return badInput("groupId");   // 系统组不可删
        if (!cfg.market_watchlist.groups.some((g) => g.id === a.groupId)) return { ok: true, data: { deleted: false } };
        const r = await mutateWatchlist((wl) => {
          wl.groups = wl.groups.filter((g) => g.id !== a.groupId);
          delete wl.memberships[a.groupId];
        });
        return r.ok ? { ok: true, data: { deleted: true, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.group.assign": {
        if (!isId(a.instrumentId) || !(a.groupId === null || (typeof a.groupId === "string" && a.groupId))) return badInput("groupId");
        const id = a.instrumentId;
        if (cfg.market_watchlist.items.indexOf(id) < 0) return badInput("instrumentId");
        if (a.groupId !== null && !cfg.market_watchlist.groups.some((g) => g.id === a.groupId)) return badInput("groupId");
        const gid = a.groupId;
        const inGroup = (g) => (cfg.market_watchlist.memberships[g] || []).indexOf(id) >= 0;
        // 幂等：成员关系已经是目标状态（已在组里 / 要移出而本来就不在任何组）不写盘、不动 revision
        const groupsNow = cfg.market_watchlist.groups.map((g) => g.id).filter(inGroup);
        if (gid === null ? !groupsNow.length : groupsNow.indexOf(gid) >= 0) {
          return { ok: true, data: { instrumentId: id, groupId: gid, revision: cfg.market_watchlist.revision } };
        }
        const r = await mutateWatchlist((wl) => {
          if (gid === null) {   // groupId 为 null＝移出全部分组（含内置组）
            for (const g of Object.keys(wl.memberships)) wl.memberships[g] = wl.memberships[g].filter((x) => x !== id);
            return;
          }
          if (!Array.isArray(wl.memberships[gid])) wl.memberships[gid] = [];
          if (wl.memberships[gid].indexOf(id) < 0) wl.memberships[gid].push(id);   // 加入：一个资产可属多个组（不移出其它组）
        });
        return r.ok ? { ok: true, data: { instrumentId: id, groupId: gid, revision: cfg.market_watchlist.revision } } : r;
      }
      case "watch.batch": {
        // 批量编辑（PRODUCT §A「批量编辑」／R22 多选）：一次锁内一写、revision 只 +1；校验不过整批不落盘。
        // op：remove（连带移出高频与全部分组）｜group.assign（groupId 为 null＝移出全部分组）｜setHighFreq（pinned）。
        if (!Array.isArray(a.instrumentIds) || a.instrumentIds.length > WATCHLIST_MAX || a.instrumentIds.some((x) => !isId(x))) return badInput("instrumentIds");
        const ids = Array.from(new Set(a.instrumentIds));
        if (!ids.length) return badInput("instrumentIds");
        const op = a.op;
        let gid = null;
        if (op === "group.assign") {
          if (a.groupId !== null && typeof a.groupId !== "string") return badInput("groupId");
          gid = a.groupId;
          if (gid !== null && !cfg.market_watchlist.groups.some((g) => g.id === gid)) return badInput("groupId");   // 空串 / 不存在的组一律在此拒绝
        } else if (op === "setHighFreq") {
          if (typeof a.pinned !== "boolean") return badInput("pinned");
        } else if (op !== "remove") return badInput("op");
        // 分组 / 高频只接受自选内的资产；remove 对已不在自选的 id 幂等忽略（与单项 watch.remove 的幂等口径对称）
        if (op !== "remove" && ids.some((x) => cfg.market_watchlist.items.indexOf(x) < 0)) return badInput("instrumentIds");
        let affected = 0;
        let r;
        try {
          r = await mutateWatchlist((wl) => {
            affected = 0;
            if (op === "remove") {
              affected = ids.filter((x) => wl.items.indexOf(x) >= 0).length;
              if (!affected) return false;
              wl.items = wl.items.filter((x) => ids.indexOf(x) < 0);
              wl.highFreq = wl.highFreq.filter((x) => ids.indexOf(x) < 0);
              for (const g of Object.keys(wl.memberships)) wl.memberships[g] = wl.memberships[g].filter((x) => ids.indexOf(x) < 0);
              return;
            }
            if (op === "group.assign") {
              for (const id of ids) {
                if (gid === null) {
                  for (const g of Object.keys(wl.memberships)) {
                    const arr = wl.memberships[g];
                    if (arr.indexOf(id) >= 0) { wl.memberships[g] = arr.filter((x) => x !== id); affected += 1; }
                  }
                } else {
                  if (!Array.isArray(wl.memberships[gid])) wl.memberships[gid] = [];
                  if (wl.memberships[gid].indexOf(id) < 0) { wl.memberships[gid].push(id); affected += 1; }
                }
              }
              return !!affected;
            }
            for (const id of ids) {   // setHighFreq
              const has = wl.highFreq.indexOf(id) >= 0;
              if (a.pinned && !has) {
                // 容量在锁内按文件现值判：超 12 整批拒绝，不悄悄只钉一部分（锁外的内存配置可能落后于别处刚写入的）
                if (wl.highFreq.length >= HIGH_FREQ_MAX) { const e = new Error("highfreq max"); e.marketHfMax = true; throw e; }
                wl.highFreq.push(id); affected += 1;
              } else if (!a.pinned && has) { wl.highFreq = wl.highFreq.filter((x) => x !== id); affected += 1; }
            }
            return !!affected;
          });
        } catch (e) {
          if (e && e.marketHfMax) return { ok: false, error: { code: "invalid-input", detail: "highfreq-max" } };
          throw e;
        }
        if (!r.ok) return r;
        return { ok: true, data: { op, affected, revision: cfg.market_watchlist.revision } };
      }
      case "watch.import.preview": {
        if (typeof a.json !== "string" || a.json.length > 64 * 1024) return badInput("json");
        let parsed = null;
        try { parsed = JSON.parse(a.json); } catch { return badInput("json"); }
        if (!isPlainObject(parsed)) return badInput("json");
        if (containsCredentialKey(parsed)) return { ok: false, error: { code: "invalid-input", detail: "credentials-not-allowed" } };
        const rejected = Object.keys(parsed).filter((k) => ["version", "items", "highFreq", "groups", "memberships", "revision"].indexOf(k) < 0);
        const wlDiag = [];
        const norm = normalizeWatchlistValue({ items: parsed.items, highFreq: parsed.highFreq, groups: parsed.groups, memberships: parsed.memberships }, false,
          (key, issue) => { if (key === "market_watchlist") wlDiag.push(issue); });
        const known = new Set((await loadCatalog()).map((x) => x.id));
        const token = "imp" + randomBytes(12).toString("hex");
        importToken = { token, at: Date.now(), watchlist: JSON.parse(JSON.stringify(norm)) };   // 单槽：新预览作废上一个
        return { ok: true, data: { token, summary: { items: norm.items.length, highFreq: norm.highFreq.length, groups: norm.groups.length,
          unknownIds: norm.items.filter((id) => !known.has(id)), rejected: rejected.concat(wlDiag) } } };
      }
      case "watch.import.confirm": {
        if (typeof a.token !== "string" || !a.token) return badInput("token");
        if (!isInt(a.expectedRevision, 0, Number.MAX_SAFE_INTEGER)) return badInput("expectedRevision");
        const t = importToken;
        if (!t || t.token !== a.token) return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        if (Date.now() - t.at > IMPORT_TOKEN_TTL_MS) {
          importToken = null;   // 过期令牌连槽一起清
          return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        }
        importToken = null;   // 一次性：先取走（并发重放只成功一次）
        const giveBack = () => { if (importToken === null) importToken = t; };   // 期间有新预览占了槽就不覆盖
        try {
          const r = await mutateWatchlist((wl) => {
            wl.items = t.watchlist.items.slice();
            wl.highFreq = t.watchlist.highFreq.slice();
            wl.groups = t.watchlist.groups.map((g) => Object.assign({}, g));
            const m = {};
            for (const gid of Object.keys(t.watchlist.memberships)) m[gid] = t.watchlist.memberships[gid].slice();
            wl.memberships = m;
          }, a.expectedRevision);
          // 没写成的（修订冲突 / 锁被占 / 写失败）：令牌放回——换新 expectedRevision 或稍后重试即可，不必重新预览（仍受 5 分钟 TTL 约束）
          if (!r.ok) giveBack();
          return r.ok ? { ok: true, data: { revision: cfg.market_watchlist.revision } } : r;
        } catch (e) {
          if (e && e.marketRevisionConflict) { giveBack(); return conflictReceipt(e); }
          throw e;
        }
      }
      case "watch.export": {
        const wl = cfg.market_watchlist;
        return { ok: true, data: { json: JSON.stringify({ version: 4, items: wl.items, highFreq: wl.highFreq, groups: wl.groups, memberships: wl.memberships }), revision: wl.revision } };   // 仅偏好，无凭据无数据
      }
      /* ---------- 预警 ---------- */
      case "alert.create": {
        const { rule, error } = alertRuleFromInput(a);
        if (error) return badInput(error);
        if (cfg.market_alerts.rules.length >= ALERT_RULES_MAX) return { ok: false, error: { code: "invalid-input", detail: "alerts-max" } };
        const r = await updateConfigFromAction((c) => { c.market_alerts.rules.push(rule); });
        return r.ok ? { ok: true, data: { rule: alertRuleViews().find((x) => x.id === rule.id), alertsEnabled: cfg.market_alerts.enabled } } : r;
      }
      case "alert.toggle": {
        if (typeof a.ruleId !== "string" || !a.ruleId || typeof a.enabled !== "boolean") return badInput("ruleId");
        const hit = cfg.market_alerts.rules.find((r) => r && r.id === a.ruleId);
        if (!hit) return { ok: false, error: { code: "invalid-input", detail: "rule-not-found" } };
        const r = await updateConfigFromAction((c) => {
          const rule = c.market_alerts.rules.find((x) => x && x.id === a.ruleId);
          if (!rule) return;
          /* 现值以引擎为准（页面显示的就是它）：一次性规则触发后引擎已停用、停用态可能还没落盘（等锁 / 写失败），
           * 这时配置里仍是 enabled——按配置比会把用户的「重新启用」当成无变化吞掉（回执成功却没布防） */
          const liveRule = alertEngine ? alertEngine.getRules().find((x) => x.id === a.ruleId) : null;
          const current = liveRule ? liveRule.enabled : rule.enabled;
          if (current !== a.enabled) rule.revision = (Number.isSafeInteger(rule.revision) && rule.revision >= 1 ? rule.revision : 1) + 1;   // 重新布防＝新修订：去重键随之更新
          rule.enabled = a.enabled;
        });
        return r.ok ? { ok: true, data: { ruleId: a.ruleId, enabled: a.enabled } } : r;
      }
      case "alert.delete": {
        if (typeof a.ruleId !== "string" || !a.ruleId) return badInput("ruleId");
        if (!cfg.market_alerts.rules.some((r) => r && r.id === a.ruleId)) return { ok: true, data: { deleted: false } };
        const r = await updateConfigFromAction((c) => { c.market_alerts.rules = c.market_alerts.rules.filter((x) => x && x.id !== a.ruleId); });
        return r.ok ? { ok: true, data: { deleted: true } } : r;
      }
      case "alert.settings": {
        if (a.enabled !== undefined && typeof a.enabled !== "boolean") return badInput("enabled");
        if (a.quietStart !== undefined && !(typeof a.quietStart === "string" && HM_RE.test(a.quietStart))) return badInput("quietStart");
        if (a.quietEnd !== undefined && !(typeof a.quietEnd === "string" && HM_RE.test(a.quietEnd))) return badInput("quietEnd");
        if (a.defaultCooldownMin !== undefined && !isInt(a.defaultCooldownMin, 1, 1440)) return badInput("defaultCooldownMin");
        if (a.petNotifyEnabled !== undefined && typeof a.petNotifyEnabled !== "boolean") return badInput("petNotifyEnabled");
        if (a.petNotifyEnabled === true) return { ok: false, error: { code: "unsupported", detail: "pet-notify-not-wired" } };   // 通道未接通：不收下打开（收下却不生效＝假开关）
        const r = await updateConfigFromAction((c) => {
          const al = c.market_alerts;
          if (a.enabled !== undefined) al.enabled = a.enabled;
          if (a.quietStart !== undefined) al.quietStart = a.quietStart;
          if (a.quietEnd !== undefined) al.quietEnd = a.quietEnd;
          if (a.defaultCooldownMin !== undefined) al.defaultCooldownMin = a.defaultCooldownMin;   // petNotifyEnabled:false 是无事可做（归一恒为 false）；true 上面已拒
        });
        if (!r.ok) return r;
        if (alertsArmed()) void evaluateCalendarAlerts().then(() => evaluateClockAlerts()).then(() => persistOneShotFired()).catch(() => { /* ignore */ });
        return { ok: true, data: { settings: { enabled: cfg.market_alerts.enabled === true, quietStart: cfg.market_alerts.quietStart, quietEnd: cfg.market_alerts.quietEnd,
          defaultCooldownMin: cfg.market_alerts.defaultCooldownMin, petNotifyEnabled: cfg.market_alerts.petNotifyEnabled } } };
      }
      /* ---------- 书签（只存标识符与链接，不持久化正文） ---------- */
      case "news.bookmark": {
        if (typeof a.id !== "string" || !a.id || a.id.length > 160 || typeof a.providerId !== "string" || !PROVIDER_ID_RE.test(a.providerId)) return badInput("id");
        if (a.url !== undefined && (typeof a.url !== "string" || a.url.length > 512)) return badInput("url");
        if (typeof a.on !== "boolean") return badInput("on");
        const row = { id: a.id, providerId: a.providerId, at: Date.now() };
        if (a.url !== undefined) row.url = a.url;
        const r = await updateConfigFromAction((c) => {
          const list = c.market_bookmarks.news.filter((b) => !(b && b.id === a.id && b.providerId === a.providerId));
          if (a.on) list.push(row);
          while (list.length > BOOKMARKS_MAX) list.shift();   // 超限挤最旧
          c.market_bookmarks.news = list;
        });
        return r.ok ? { ok: true, data: { id: a.id, bookmarked: a.on } } : r;
      }
      case "calendar.bookmark": {
        if (typeof a.eventId !== "string" || !a.eventId || a.eventId.length > 160 || typeof a.on !== "boolean") return badInput("eventId");
        const r = await updateConfigFromAction((c) => {
          const list = c.market_bookmarks.events.filter((b) => !(b && b.id === a.eventId));
          if (a.on) list.push({ id: a.eventId, at: Date.now() });
          while (list.length > BOOKMARKS_MAX) list.shift();
          c.market_bookmarks.events = list;
        });
        return r.ok ? { ok: true, data: { eventId: a.eventId, bookmarked: a.on } } : r;
      }
      /* ---------- 采集需求（§6）：恒 ok；没有视图实例（无 call.view）时不登记 ---------- */
      case "view.visibility": {
        if (typeof a.visible !== "boolean") return badInput("visible");
        if (a.page !== undefined && !(typeof a.page === "string" && a.page.length <= 16)) return badInput("page");
        if (a.rows !== undefined && (!Array.isArray(a.rows) || a.rows.length > 64 || a.rows.some((x) => !isId(x)))) return badInput("rows");
        if (a.detail !== undefined) {
          const d = a.detail;
          if (!isPlainObject(d) || !isId(d.instrumentId) || (d.period !== undefined && ALL_PERIODS.indexOf(d.period) < 0)) return badInput("detail");
        }
        if (a.calendar !== undefined) {
          const w = a.calendar;
          if (!isPlainObject(w) || !isInt(w.fromMs, 0, 4102444800000) || !isInt(w.toMs, 1, 4102444800000) || w.toMs <= w.fromMs) return badInput("calendar");
        }
        if (a.news !== undefined && typeof a.news !== "boolean") return badInput("news");
        /* LeekFund 需求族（契约 §7，2026-12-16）：funds?:boolean、dc?:{list}；rows 继续承载 instrumentId
         * （fund:CN:* 按 LK-04 形态自识别，ID_RE 字符集本就放行）。 */
        if (a.funds !== undefined && typeof a.funds !== "boolean") return badInput("funds");
        if (a.dc !== undefined && (!isPlainObject(a.dc) || typeof a.dc.list !== "string" || DC_LISTS.indexOf(a.dc.list) < 0)) return badInput("dc");
        const vs = call && call.view && typeof call.view.id === "string" ? views.get(call.view.id) : null;
        if (vs) {
          vs.visible = a.visible;
          vs.reportedAt = Date.now();   // 每次上报即续约
          vs.page = typeof a.page === "string" ? a.page : "";
          vs.detail = isPlainObject(a.detail) ? { instrumentId: a.detail.instrumentId, period: a.detail.period !== undefined ? a.detail.period : "intraday" } : null;
          vs.rows = Array.isArray(a.rows) ? Array.from(new Set(a.rows)) : [];
          vs.calendar = isPlainObject(a.calendar) ? { fromMs: a.calendar.fromMs, toMs: a.calendar.toMs } : null;
          vs.news = a.news === true;
          vs.funds = a.funds === true;
          vs.dc = isPlainObject(a.dc) ? { list: a.dc.list } : null;
          if (engine.active) resubscribeView(vs);
        }
        return { ok: true };
      }
      /* ---------- 检索与自定义资产 ---------- */
      case "search.instruments": {
        if (a.keyword !== undefined && !(typeof a.keyword === "string" && a.keyword.length <= 64)) return badInput("keyword");
        if (a.market !== undefined && !(typeof a.market === "string" && a.market.length <= 16)) return badInput("market");
        if (a.limit !== undefined && !isInt(a.limit, 1, 50)) return badInput("limit");
        if (a.offset !== undefined && !isInt(a.offset, 0, 1000)) return badInput("offset");
        if (a.online !== undefined && typeof a.online !== "boolean") return badInput("online");
        const gate = absentGate();
        if (gate) return { ok: false, error: gate };
        const params = { keyword: typeof a.keyword === "string" ? a.keyword : "" };
        if (a.market !== undefined) params.market = a.market;
        if (a.limit !== undefined) params.limit = a.limit;
        if (a.offset !== undefined) params.offset = a.offset;
        if (a.online === true) params.online = true;
        const res = await queryEngine({ capability: "instrument.search", params });
        if (!res || res.error || !Array.isArray(res.data)) return { ok: false, error: (res && res.error) || { code: "unavailable" } };
        return { ok: true, data: { items: res.data, total: res.page && Number.isSafeInteger(res.page.total) ? res.page.total : res.data.length,
          offset: res.page && Number.isSafeInteger(res.page.offset) ? res.page.offset : 0, limit: res.page && Number.isSafeInteger(res.page.limit) ? res.page.limit : res.data.length,
          online: onlineBlock(res) } };   // 在线块已归一（onlineBlock）：条目带 candidateId（为 null 的不可加入自选）与 providerSymbols
      }
      case "instrument.custom.add": {
        const c = coreOf();
        if (!c || !c.instruments || typeof c.instruments.registerCustom !== "function") return { ok: false, error: { code: "unsupported", detail: "custom-instruments" } };
        if (!isId(a.id)) return badInput("id");
        const nameOk = typeof a.name === "string" && a.name.trim() && a.name.trim().length <= 40;
        const nameOkObj = isPlainObject(a.name) && typeof a.name.zh === "string" && a.name.zh.trim() && a.name.zh.trim().length <= 40;
        if (!nameOk && !nameOkObj) return badInput("name");
        if (!isPlainObject(a.providerSymbols) || !Object.keys(a.providerSymbols).length) return badInput("providerSymbols");
        const builtIn = instrumentOf(a.id);
        if (builtIn && builtIn.custom !== true) return badInput("id");   // 撞内置目录
        if (cfg.market_instruments_custom.some((x) => x && x.id === a.id)) return badInput("id");
        if (cfg.market_instruments_custom.length >= CUSTOM_INSTRUMENTS_MAX) return { ok: false, error: { code: "invalid-input", detail: "custom-instruments-max" } };
        /* 币种 / 时区不在这里写死（旧写法恒 USD / UTC：A 股标的加进来会标成美元、交易日按 UTC 归属）——由引擎按
         * ID 的市场命名空间补事实（core/04 MKT_CUSTOM_MARKET_FACTS），不在表里的市场币种 null、时区 UTC。 */
        const entry = { id: a.id, name: nameOkObj ? { zh: a.name.zh.trim(), en: typeof a.name.en === "string" && a.name.en.trim() ? a.name.en.trim() : a.name.zh.trim() } : a.name.trim(),
          providerSymbols: JSON.parse(JSON.stringify(a.providerSymbols)) };
        if (typeof a.exchange === "string" && /^[A-Za-z0-9]{1,12}$/.test(a.exchange)) entry.exchange = a.exchange;
        /* 先用引擎同一份校验试登记（形态不符 / 撞内置目录由它裁决），再把登记表还原——真正登记随配置下发 */
        const probe = c.instruments.registerCustom(cfg.market_instruments_custom.concat([entry]));
        const accepted = probe.rejected === 0 && c.instruments.custom().some((x) => x.id === a.id);
        c.instruments.registerCustom(cfg.market_instruments_custom);
        if (!accepted) return badInput("id");
        const r = await updateConfigFromAction((cf) => { cf.market_instruments_custom.push(entry); });
        if (!r.ok) return r;
        return { ok: true, data: { instrument: Object.assign({ id: a.id, name: entry.name, providerIds: Object.keys(entry.providerSymbols) }, entry.exchange ? { exchange: entry.exchange } : {}) } };
      }
      case "instrument.custom.remove": {
        if (!isId(a.id)) return badInput("id");
        if (!cfg.market_instruments_custom.some((x) => x && x.id === a.id)) return { ok: false, error: { code: "invalid-input", detail: "not-custom" } };
        const id = a.id;
        const r = await updateConfigFromAction((c) => {
          c.market_instruments_custom = c.market_instruments_custom.filter((x) => x && x.id !== id);
          const wl = c.market_watchlist;   // 自选里的同步摘除（资产不复存在）
          wl.items = wl.items.filter((x) => x !== id);
          wl.highFreq = wl.highFreq.filter((x) => x !== id);
          for (const gid of Object.keys(wl.memberships)) wl.memberships[gid] = wl.memberships[gid].filter((x) => x !== id);
          wl.revision = (isInt(wl.revision, 0, Number.MAX_SAFE_INTEGER) ? wl.revision : 0) + 1;
        });
        return r.ok ? { ok: true } : r;
      }
      /* ---------- 凭据（按数据源分桶；Token 只写不读） ---------- */
      case "credential.set": {
        if (typeof a.providerId !== "string" || !PROVIDER_ID_RE.test(a.providerId)) return badInput("providerId");
        const token = credTokenNorm(a.token);
        if (token === null) return badInput("token");
        if (!credStorable(a.providerId) || admissionOf(a.providerId) !== "APPROVED") return badInput("providerId");
        if (!credPath) return { ok: false, error: { code: "unavailable" } };
        try { setCredentialValue(a.providerId, token); }   // 落插件自己的私密文件（0600），不进配置
        catch (e) { return credentialFailure(e); }
        return afterCredentialChange({ ok: true, data: { hasKey: true } });
      }
      case "credential.clear": {
        if (typeof a.providerId !== "string" || !PROVIDER_ID_RE.test(a.providerId)) return badInput("providerId");
        if (a.token !== undefined) return badInput("token");
        if (!credStorable(a.providerId)) return badInput("providerId");
        if (!credPath) return { ok: false, error: { code: "unavailable" } };
        try { setCredentialValue(a.providerId, null); }
        catch (e) { return credentialFailure(e); }
        return afterCredentialChange({ ok: true, data: { hasKey: false } });
      }
      /* ---------- 组合账本（契约 LK-08/§4/§5，M2；本地域，不触引擎查询） ---------- */
      case "portfolio.create": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (typeof a.name !== "string" || !PORTFOLIO_NAME_RE.test(a.name.trim())) return badInput("name");
        const name = a.name.trim();
        if (a.baseCurrency !== undefined && !(typeof a.baseCurrency === "string" && /^[A-Za-z]{3}$/.test(a.baseCurrency))) return badInput("baseCurrency");
        const baseCurrency = (typeof a.baseCurrency === "string" ? a.baseCurrency : "CNY").toUpperCase();
        const la = ledgerApiOf();
        if (!la) return ledgerLoadFailed();
        const cap = la.portfoliosMax || 20;
        const id = newId("pf");
        const r = await mutateLedger(undefined, (doc) => {
          if (doc.portfolios.length >= cap) { const e = new Error("portfolios max"); e.marketLedgerMax = true; throw e; }   // 锁内按盘上现值判容量
          if (doc.portfolios.some((p) => p.name === name)) { const e = new Error("dup name"); e.marketLedgerDup = true; throw e; }
          doc.portfolios.push({ id, name, baseCurrency, createdAt: new Date().toISOString(), costingMethod: "WAC" });
        });
        if (!r.ok) return { ok: false, error: r.error };
        await updateConfigFromAction((c) => {   // market_portfolio：存在组合即 enabled（契约 §6，无外部写路径）
          c.market_portfolio = { enabled: true, lastPortfolioId: id };
        });
        return { ok: true, data: { id, revision: r.doc.revision } };
      }
      case "portfolio.rename": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (!ledgerIdOk(a.portfolioId)) return badInput("portfolioId");
        if (typeof a.name !== "string" || !PORTFOLIO_NAME_RE.test(a.name.trim())) return badInput("name");
        const name = a.name.trim();
        const r = await mutateLedger(undefined, (doc) => {
          const pf = doc.portfolios.find((p) => p.id === a.portfolioId);
          if (!pf) { const e = new Error("no portfolio"); e.marketLedgerMissing = true; throw e; }
          if (doc.portfolios.some((p) => p.id !== a.portfolioId && p.name === name)) { const e = new Error("dup name"); e.marketLedgerDup = true; throw e; }
          pf.name = name;
        });
        if (!r.ok) return { ok: false, error: r.error };
        return { ok: true, data: { portfolioId: a.portfolioId, name, revision: r.doc.revision } };
      }
      case "portfolio.remove": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (!ledgerIdOk(a.portfolioId)) return badInput("portfolioId");
        if (a.confirm !== true) return badInput("confirm");   // 确认词缺省 → invalid-input, detail:confirm
        const r = await mutateLedger(undefined, (doc) => {
          const idx = doc.portfolios.findIndex((p) => p.id === a.portfolioId);
          if (idx < 0) { const e = new Error("no portfolio"); e.marketLedgerMissing = true; throw e; }
          /* 删除前落 .bak 单份（覆盖式，契约 §4）：备份的是锁内刚读到的盘上内容（rename 源）。 */
          try { fs.copyFileSync(path.join(portfolioDir(), MARKET_PORTFOLIO_FILE), path.join(portfolioDir(), MARKET_PORTFOLIO_BAK)); }
          catch (e) { if (e && e.code !== "ENOENT") { e.marketLedgerWrite = true; throw e; } }
          doc.portfolios.splice(idx, 1);
          doc.transactions = doc.transactions.filter((t) => t.portfolioId !== a.portfolioId);   // 孤儿交易一并出清（归一器拒孤儿）
        });
        if (!r.ok) return { ok: false, error: r.error };
        const remaining = r.doc.portfolios;
        await updateConfigFromAction((c) => {   // 组合清空 → enabled 回 false（派生键跟随）
          c.market_portfolio = { enabled: remaining.length > 0, lastPortfolioId: remaining.length ? remaining[0].id : null };
        });
        return { ok: true, data: { revision: r.doc.revision, backup: MARKET_PORTFOLIO_BAK } };
      }
      case "portfolio.privacy.set": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (typeof a.on !== "boolean") return badInput("on");
        // 写 market_privacy_mode：config 锁内同事务（契约 §4）；账本文件不动
        const r = await updateConfigFromAction((c) => { c.market_privacy_mode = a.on; });
        if (!r.ok) return r;
        return { ok: true, data: { on: a.on } };
      }
      case "ledger.transaction.preview": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (!ledgerIdOk(a.portfolioId)) return badInput("portfolioId");
        const txIn = a.tx;
        if (!isPlainObject(txIn)) return badInput("tx");
        const la = ledgerApiOf();
        if (!la) return ledgerLoadFailed();
        const loaded = loadLedgerState();
        if (loaded.state === "corrupt") return { ok: false, error: { code: "corrupt", detail: loaded.reason } };
        const doc = loaded.state === "ok" ? loaded.doc : null;
        const pf = doc && doc.portfolios.find((p) => p.id === a.portfolioId);
        if (!pf) return badInput("portfolioId");
        /* 组装完整交易：id/createdAt 挂载派生；申购/赎回 v1 恒 PENDING（待确认不进持仓，确认动作后续波次）。 */
        const type = txIn.type;
        const raw = {
          id: newId("tx"), portfolioId: a.portfolioId, type,
          tradeDate: isoDateStr(txIn.tradeDate) || undefined,
          createdAt: new Date().toISOString(),
          currency: txIn.currency,
          note: txIn.note,
        };
        if (txIn.instrumentId !== undefined) raw.instrumentId = txIn.instrumentId;
        if (txIn.quantityDecimal !== undefined) raw.quantityDecimal = txIn.quantityDecimal;
        if (txIn.unitPriceDecimal !== undefined) raw.unitPriceDecimal = txIn.unitPriceDecimal;
        if (txIn.grossDecimal !== undefined) raw.grossDecimal = txIn.grossDecimal;
        if (txIn.feeDecimal !== undefined) raw.feeDecimal = txIn.feeDecimal;
        if (txIn.fxRateDecimal !== undefined) raw.fxRateDecimal = txIn.fxRateDecimal;
        if (txIn.supersedesId !== undefined) raw.supersedesId = txIn.supersedesId;   // REVERSAL 必填（镜像冲正）
        if (type === "SUBSCRIBE" || type === "REDEEM") raw.status = "PENDING";
        const v = la.validateTx(raw);
        if (!v.ok) return mapLedgerErr(v);
        /* 干跑回放：该组合既有流水 → 追加本笔（失败不落盘、不污染状态）。 */
        const rp = la.replay(doc.transactions.filter((t) => t.portfolioId === a.portfolioId), { bases: { [pf.id]: pf.baseCurrency } });
        if (!rp.ok) return { ok: false, error: { code: "corrupt", detail: "replay" } };
        const applied = la.applyTx(rp.state, v.tx);
        if (!applied.ok) return mapLedgerErr(applied);
        const eff = la.effectsOf(rp.state, v.tx.id) || { qtyD: 0n, costD: 0n, realizedD: 0n };
        const privacyOn = cfg.market_privacy_mode === true;
        const summary = {
          type: v.tx.type,
          instrumentId: v.tx.instrumentId,
          impact: privacyOn
            ? { masked: true, quantity: null, cost: null, realized: null, cash: null }
            : { masked: false, quantity: la.formatDecimal(eff.qtyD), cost: la.formatDecimal(eff.costD), realized: la.formatDecimal(eff.realizedD), cash: null },
          warnings: [],
        };
        const token = ledgerTokenPut("tx", a.portfolioId, doc.revision, v.tx);
        return { ok: true, data: { token, summary, ttlMs: PORTFOLIO_TOKEN_TTL_MS } };
      }
      case "ledger.transaction.confirm": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (typeof a.token !== "string" || !a.token) return badInput("token");
        if (!isInt(a.expectedRevision, 0, Number.MAX_SAFE_INTEGER)) return badInput("expectedRevision");
        const t = ledgerTokenTake("tx", a.token);
        if (!t) return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        try {
          const r = await mutateLedger(a.expectedRevision, (doc, la) => {
            if (la.validateTx(t.payload).ok !== true) { const e = new Error("tx invalid"); e.marketLedgerReplay = { code: "invalid-input", detail: "tx" }; throw e; }
            doc.transactions.push(t.payload);   // 整份回放校验在统一写面（重复 id / 持仓不足整份拒写）
          });
          if (!r.ok) { ledgerTokenGiveBack(t); return { ok: false, ...(r.conflict ? { conflict: true, revision: r.revision } : {}), error: r.error }; }
          return { ok: true, data: { revision: r.doc.revision, txId: t.payload.id } };
        } catch (e) {
          ledgerTokenGiveBack(t);
          throw e;
        }
      }
      case "ledger.import.preview": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (!ledgerIdOk(a.portfolioId)) return badInput("portfolioId");
        const la = ledgerApiOf();
        if (!la) return ledgerLoadFailed();
        const loaded = loadLedgerState();
        if (loaded.state === "corrupt") return { ok: false, error: { code: "corrupt", detail: loaded.reason } };
        const doc = loaded.state === "ok" ? loaded.doc : null;
        const pf = doc && doc.portfolios.find((p) => p.id === a.portfolioId);
        if (!pf) return badInput("portfolioId");
        const hasJson = typeof a.json === "string";
        const hasCsv = typeof a.csv === "string";
        if (hasJson === hasCsv) return badInput(hasJson ? "csv" : "json");   // 二者恰给其一
        const text = hasJson ? a.json : a.csv;
        if (Buffer.byteLength(text, "utf8") > PORTFOLIO_IMPORT_MAX_BYTES) return { ok: false, error: { code: "invalid-input", detail: "too-large" } };
        let incoming = [];
        let sanitizedCount = 0;
        const rejected = [];
        if (hasJson) {
          let parsed;
          try { parsed = JSON.parse(text); } catch { return badInput("json"); }
          if (containsCredentialKey(parsed)) return { ok: false, error: { code: "invalid-input", detail: "credentials-not-allowed" } };
          const list = Array.isArray(parsed) ? parsed : (isPlainObject(parsed) && Array.isArray(parsed.transactions) ? parsed.transactions : null);
          if (!list) return badInput("json");
          for (const x of list) {
            if (!isPlainObject(x)) continue;
            if (x.portfolioId != null && x.portfolioId !== a.portfolioId) {
              rejected.push({ index: incoming.length + rejected.length, id: typeof x.id === "string" ? x.id : null, reason: "invalid-input:portfolioId" });   // 跨组合行拒（导入目标唯一）
              continue;
            }
            incoming.push(x.portfolioId == null ? Object.assign({}, x, { portfolioId: a.portfolioId }) : x);   // 缺 portfolioId 行默认导入目标
          }
        } else {
          const parsedCsv = la.parseCsv(text);
          if (parsedCsv.error) return badInput("csv:" + parsedCsv.error.reason + "@r" + parsedCsv.error.row + "c" + parsedCsv.error.col);   // S1.3：格式异常带具体行列，绝不进确认
          if (!parsedCsv.rows.length) return badInput("csv");
          const clean = la.sanitizeCsvRows(parsedCsv.rows);
          sanitizedCount = clean.count;
          const header = (clean.rows[0] || []).map((h) => String(h == null ? "" : h).trim());
          const colIdx = Object.create(null);
          for (const f of PORTFOLIO_CSV_FIELDS) {
            const i = header.indexOf(f);
            if (i >= 0) colIdx[f] = i;
          }
          if (colIdx.type == null || colIdx.tradeDate == null || colIdx.currency == null || colIdx.createdAt == null) {
            return { ok: false, error: { code: "invalid-input", detail: "csv-header" } };   // 缺关键列表头：不猜列序（契约 §5）
          }
          for (let i = 1; i < clean.rows.length; i++) {
            const cells = clean.rows[i];
            if (cells.every((c) => c == null || c === "")) continue;   // 空行跳过
            const rawPid = colIdx.portfolioId != null && cells[colIdx.portfolioId] != null ? String(cells[colIdx.portfolioId]).trim() : "";
            if (rawPid !== "" && rawPid !== a.portfolioId) {
              rejected.push({ index: i - 1, id: null, reason: "invalid-input:portfolioId" });   // 跨组合行拒（导入目标唯一）
              continue;
            }
            const row = { portfolioId: a.portfolioId, currency: cells[colIdx.currency], type: cells[colIdx.type], tradeDate: cells[colIdx.tradeDate], createdAt: cells[colIdx.createdAt] };
            for (const f of PORTFOLIO_CSV_FIELDS) {
              if (f in colIdx && f !== "currency" && f !== "type" && f !== "tradeDate" && f !== "createdAt" && f !== "portfolioId"
                && cells[colIdx[f]] !== "" && cells[colIdx[f]] != null) row[f] = cells[colIdx[f]];
            }
            incoming.push(row);
          }
        }
        const existingIds = doc ? doc.transactions.filter((t) => t.portfolioId === a.portfolioId).map((t) => t.id) : [];
        const pv = la.previewImport(existingIds, incoming);
        const accepted = la.importSort(pv.accepted);
        const txMax = la.txMaxPerPortfolio || PORTFOLIO_TX_MAX;
        if (existingIds.length + accepted.length > txMax) {
          return { ok: false, error: { code: "invalid-input", detail: "too-many-transactions" } };   // 超上限整批拒（不半导）
        }
        const token = ledgerTokenPut("import", a.portfolioId, doc.revision, accepted);
        return { ok: true, data: {
          token,
          summary: {
            valid: pv.valid && !rejected.length,
            sanitized: sanitizedCount,
            counts: { total: incoming.length + rejected.length, accepted: accepted.length, rejected: pv.rejected.length + rejected.length, duplicates: pv.duplicates.length },
            rejected: pv.rejected.slice(0, 20).map((x) => ({ index: x.index, id: x.id, reason: x.reason })),
            duplicates: pv.duplicates.slice(0, 20),
          },
          ttlMs: PORTFOLIO_TOKEN_TTL_MS,
        } };
      }
      case "ledger.import.confirm": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (typeof a.token !== "string" || !a.token) return badInput("token");
        if (!isInt(a.expectedRevision, 0, Number.MAX_SAFE_INTEGER)) return badInput("expectedRevision");
        const t = ledgerTokenTake("import", a.token);
        if (!t) return { ok: false, error: { code: "invalid-input", detail: "token-expired" } };
        try {
          const r = await mutateLedger(a.expectedRevision, (doc) => {
            for (const tx of t.payload) doc.transactions.push(tx);   // 单事务整批：异常经统一写面整份拒写，不产生半导入
          });
          if (!r.ok) { ledgerTokenGiveBack(t); return { ok: false, ...(r.conflict ? { conflict: true, revision: r.revision } : {}), error: r.error }; }
          return { ok: true, data: { revision: r.doc.revision, imported: t.payload.length } };
        } catch (e) {
          ledgerTokenGiveBack(t);
          throw e;
        }
      }
      case "ledger.export": {
        if (!cfg.market_enabled) return { ok: false, error: { code: "disabled" } };   // R2-A09：关闭态账本面零足迹（不 require 引擎/不建目录）
        if (!ledgerIdOk(a.portfolioId)) return badInput("portfolioId");
        if (a.format !== "json" && a.format !== "csv") return badInput("format");
        /* 隐私门（契约 §4 R1-A09 C2）：privacy:on 且无 confirm → privacy-locked；带 confirm 放行＋审计计数。 */
        if (cfg.market_privacy_mode === true && a.confirm !== true) {
          return { ok: false, error: { code: "privacy-locked" } };
        }
        const la = ledgerApiOf();
        if (!la) return ledgerLoadFailed();
        const loaded = loadLedgerState();
        if (loaded.state === "corrupt") return { ok: false, error: { code: "corrupt", detail: loaded.reason } };
        const doc = loaded.state === "ok" ? loaded.doc : null;
        const pf = doc && doc.portfolios.find((p) => p.id === a.portfolioId);
        if (!pf) return badInput("portfolioId");
        const pfTxs = doc.transactions.filter((t) => t.portfolioId === a.portfolioId);
        /* 导出归一（core/10-ledger）：单组合切片过一遍归一器，形状不合格即拒（不导出未经裁决的数据）。 */
        const norm = la.normalizeDoc({ schema: la.schemaId, version: la.schemaVersion, revision: 0, portfolios: [pf], transactions: pfTxs }, null);
        if (!norm.ok) return { ok: false, error: { code: "corrupt", detail: norm.reason || "export" } };
        if (cfg.market_privacy_mode === true) diag("ledger_export_privacy_confirmed");   // 审计计数（隐私门放行的导出）
        let payload = null;
        if (a.format === "json") {
          payload = JSON.stringify({ schema: norm.doc.schema, version: norm.doc.version, portfolios: norm.doc.portfolios, transactions: norm.doc.transactions });
        } else {
          const rows = [PORTFOLIO_CSV_FIELDS.slice()];
          for (const t of norm.doc.transactions) {
            rows.push(PORTFOLIO_CSV_FIELDS.map((f) => {
              const v = t[f];
              return v == null ? "" : String(v);
            }));
          }
          /* 公式消毒与导入侧同源（加固 R2-P1-1：单格谓词收口到引擎 sanitizeCell，两侧禁再各写一份——
           * 本地 charAt(0) 版实测漏 " =cmd" 形态）。引号/逗号/换行照旧加引号。 */
          const csvCell = (raw) => {
            const c = la.sanitizeCell(raw);
            return /[",\r\n]/.test(c) ? "\"" + c.replace(/"/g, "\"\"") + "\"" : c;
          };
          payload = rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
        }
        return { ok: true, data: { payload, revision: doc.revision } };
      }
      /* ---------- 刷新 / 缓存 / 重置 / 探测 ---------- */
      case "refresh": {
        if (REFRESH_SCOPES.indexOf(a.scope) < 0) return badInput("scope");
        if (a.instrumentIds !== undefined && (!Array.isArray(a.instrumentIds) || a.instrumentIds.length > 64 || a.instrumentIds.some((x) => !isId(x)))) return badInput("instrumentIds");
        if (a.instrumentId !== undefined && !isId(a.instrumentId)) return badInput("instrumentId");
        if (a.period !== undefined && ALL_PERIODS.indexOf(a.period) < 0) return badInput("period");
        if ((a.fromMs !== undefined && !isInt(a.fromMs, 0, 4102444800000)) || (a.toMs !== undefined && !isInt(a.toMs, 1, 4102444800000))) return badInput("fromMs");
        if (a.source !== undefined && !(typeof a.source === "string" && PROVIDER_ID_RE.test(a.source))) return badInput("source");
        const gate = absentGate();
        if (gate) return { ok: false, error: gate };
        if (typeof engine.L.refresh !== "function") return { ok: false, error: { code: "unsupported" } };
        const specs = [];
        const vs = call && call.view && views.get(call.view.id);
        if (a.scope === "market") {
          // 任意资产集（市场页可见行）：调用方给 instrumentIds，否则用该视图最近上报的可见行；都没有则零任务
          const ids = Array.isArray(a.instrumentIds) ? a.instrumentIds : (vs ? vs.rows : []);
          if (ids.length) specs.push({ scope: "quotes", instrumentIds: Array.from(new Set(ids)).slice(0, 64) });
        } else if (a.scope === "watch") {
          specs.push({ scope: "watchlist" });
        } else if (a.scope === "detail") {
          if (!isId(a.instrumentId)) return badInput("instrumentId");
          const period = a.period !== undefined ? a.period : "intraday";
          // 日 K 只发 K 线不发分时（R08）；分时窗 1h / 4h 以 range 透传，缺省分时沿用引擎缺省 1d
          specs.push(period === "obs" ? { scope: "macro", instrumentId: a.instrumentId }
            : KLINE_PERIODS.indexOf(period) >= 0 ? { scope: "quote", instrumentId: a.instrumentId, period }
              : { scope: "quote", instrumentId: a.instrumentId, ...(period === "intraday" ? {} : { range: period }) });
        } else if (a.scope === "calendar") {
          if ((a.fromMs === undefined) !== (a.toMs === undefined)) return badInput("fromMs");
          specs.push(a.fromMs !== undefined ? { scope: "calendar", fromMs: a.fromMs, toMs: a.toMs } : { scope: "calendar" });
        } else if (a.scope === "news") {
          specs.push(a.source !== undefined ? { scope: "news", source: a.source } : { scope: "news" });
        } else if (a.scope === "rail") {
          const w = defaultCalendarWindow(7);   // 右栏＝时钟（本地，无需刷新）＋事件＋资讯
          specs.push({ scope: "calendar", fromMs: w.fromMs, toMs: w.toMs }, { scope: "news" });
        } else if (a.scope === "macro") {
          for (const t of CURVE_TENORS) specs.push({ scope: "macro", instrumentId: t[2] });   // 曲线＝全部期限
        } else if (a.scope === "funds") {
          // LeekFund（契约 §4）：基金页刷新＝当前可见基金行（入参给 ids 或视图最近上报行，非 fund 形态剔除）
          const ids = Array.isArray(a.instrumentIds) ? a.instrumentIds : (vs ? vs.rows : []);
          const fundIds = Array.from(new Set(ids.filter((x) => FUND_ID_RE.test(x)))).slice(0, 64);
          if (fundIds.length) specs.push({ scope: "funds", instrumentIds: fundIds });
        } else if (a.scope === "dataCenter") {
          if (typeof a.list !== "string" || DC_LISTS.indexOf(a.list) < 0) return badInput("list");
          if (a.date !== undefined && !isoDateStr(a.date)) return badInput("date");
          const spec = { scope: "dataCenter", list: a.list };
          if (a.date !== undefined) spec.date = a.date;
          specs.push(spec);
        } else if (a.scope === "sectors") {
          // LeekFund（A7）：板块页刷新＝SINA 行业列表全量一页（类型固定 industry）
          specs.push({ scope: "sectors" });
        }
        try {
          // 绕 TTL 不绕预算 / 熔断；只请求当前页 / 当前周期
          const outs = await mapLimit(specs, 4, (spec) => engine.L.refresh(spec));
          const tasks = outs.reduce((n, o) => n + (Array.isArray(o) ? o.length : 1), 0);
          const failed = outs.flat().filter((o) => o && o.error);
          void pullBackground();
          scheduleNotify();
          return { ok: true, data: { tasks, failed: failed.length } };
        } catch (e) { return { ok: false, error: { code: e && e.code ? e.code : "unavailable" } }; }
      }
      case "cache.clear": {
        if (a.confirm !== true) return badInput("confirm");   // last-good 清除需确认
        const gate = absentGate();
        if (gate) return { ok: false, error: gate };
        if (typeof engine.L.clearCache !== "function") return { ok: false, error: { code: "unsupported" } };
        try { engine.L.clearCache(); quoteLastGood.clear(); } catch (e) { return { ok: false, error: { code: e && e.code ? e.code : "unavailable" } }; }
        sparks.clear();          // 挂载内存缓存一并清
        catalogCache = null;
        importToken = null;
        ledgerToken = null;      // 账本预览令牌同槽清理（预览重来，不残留跨请求状态）
        return { ok: true };
      }
      case "settings.reset": {
        if (a.confirm !== true) return badInput("confirm");
        // 整份默认；凭据在独立文件里，天然不动（仍走单独的 credential.clear）
        const r = await updateConfigFromAction((c) => { for (const k of Object.keys(c)) delete c[k]; });
        return r.ok ? { ok: true, data: { revision: cfg.market_watchlist.revision } } : r;
      }
      case "probe": {
        if (typeof a.providerId !== "string" || !PROVIDER_ID_RE.test(a.providerId) || PROBE_CAPABILITIES.indexOf(a.capability) < 0) return badInput("capability");
        // 未准入的源（BLOCKED / 登记外）不可探测：准入是硬门，不吃冷却也不触引擎（R17 数据授权）
        if (admissionOf(a.providerId) !== "APPROVED") return { ok: false, error: { code: "unsupported", detail: "admission" } };
        if (Date.now() - lastProbeAt < PROBE_COOLDOWN_MS) return { ok: false, error: { code: "rate_limit" } };
        const gate = absentGate();
        if (gate) return { ok: false, error: gate };
        if (typeof engine.L.probe !== "function") return { ok: false, error: { code: "unsupported" } };
        lastProbeAt = Date.now();
        try {
          const res = await engine.L.probe(a.providerId, a.capability);
          return res && res.error ? { ok: false, error: errOf(res.error) || { code: "unavailable" } } : { ok: true, data: res };
        } catch (e) { return { ok: false, error: { code: e && e.code ? e.code : "unavailable" } }; }
      }
      default:
        return badInput("action");
    }
  }
  /* D27：某个源 enabled:false→true 的同一次写事务里，把 consent 记录写成该源**当前登记状态**。
   * 关到 false 不删记录（保留历史），重新开启覆盖刷新。nextRaw＝本次写入后的完整启用表。 */
  function writeConsentsOnEnable(c, prior, nextRaw) {
    if (!isPlainObject(nextRaw)) return;
    for (const id of PROVIDER_IDS) {
      const was = !!(isPlainObject(prior) && prior[id] && prior[id].enabled === true);
      const now = !!(isPlainObject(nextRaw[id]) && nextRaw[id].enabled === true);
      if (was || !now) continue;
      c.market_provider_consents = Object.assign({}, c.market_provider_consents, { [id]: { admission: admissionOf(id), at: Date.now() } });
    }
  }
  function credentialFailure(e) {
    const err = { code: e && e.code ? e.code : "unavailable" };
    if (e && e.detail) err.detail = e.detail;   // 清场删除失败（明文可能残留）：回执可见，不静默
    return { ok: false, error: err };
  }
  function afterCredentialChange(receipt) {
    regCache = null;   // 凭据门变了：登记表描述按新门重取
    void startEngineIfNeeded("credential").then(() => { subscribeHot(); resubscribeAllViews(); void pullBackground(); });
    writeStatusFile(true);
    scheduleNotify();
    return receipt;
  }

  /* ---- 清单声明门：插件清单（.zcode-plugin / .claude-plugin 的 plugin.json）没有市场贡献时
   * 完全静默——宿主对未声明的注册 / 插槽条目会抛 not-declared，提前探测避免异常路径，
   * 也保证未整合清单的安装（旧缓存 / 未升级）零足迹。清单读不到时按声明处理（宿主裁决）。 ---- */
  function manifestDeclaresMarket() {
    try {
      const base = ctx.extension && ctx.extension.path ? ctx.extension.path : "";
      if (!base) return true;
      for (const rel of [".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"]) {
        let raw = null;
        try { raw = JSON.parse(fs.readFileSync(path.join(base, rel), "utf8")); } catch { continue; }
        const views = raw && raw.extension && raw.extension.contributes && raw.extension.contributes.views;
        const slots = raw && raw.slots;
        const hasView = Array.isArray(views) && views.some((v) => v && v.id === "market");
        const hasLauncher = Array.isArray(slots && slots["sidePane.launcher"])
          && slots["sidePane.launcher"].some((x) => x && x.id === LAUNCHER_ITEM_ID);
        const hasChip = Array.isArray(slots && slots["composer.status"])
          && slots["composer.status"].some((x) => x && x.id === CHIP_ITEM_ID);
        return Boolean(hasView || hasLauncher || hasChip);
      }
      return true;   // 两份清单都读不到：照常挂载
    } catch { return true; }
  }

  /* ---- activate：注册 + 读一次配置与凭据文件 + 目录监听 + 插槽可见性；零外网、零引擎 require ---- */
  async function activate() {
    if (!manifestDeclaresMarket()) {
      diag("manifest_not_declared");   // 零注册、零补丁、零订阅：清单没有市场贡献
      return;
    }
    try {
      if (ctx.env && typeof ctx.env.get === "function") {
        try {
          const env = await ctx.env.get();
          if (env && typeof env.locale === "string" && env.locale) locale = env.locale;
        } catch { /* host-unavailable：默认 zh-CN */ }
      }
      // 宿主界面语言运行时可切（宿主文档 §16.11：Renderer 报告，订阅后的第一个事件是当前值）：挂载跟着换，
      // 已打开的视图经状态通知重拉（帧的 meta.locale 与按语言出的文案才会换）。旧宿主没有这个能力：停在激活时读到的值
      if (ctx.env && typeof ctx.env.onDidChange === "function") {
        try {
          const sub = ctx.env.onDidChange((e) => {
            if (deactivated || !e || typeof e.locale !== "string" || !e.locale || e.locale === locale) return;
            locale = e.locale;
            scheduleNotify();
          });
          if (sub && typeof sub.dispose === "function") disposables.push(sub);
        } catch { /* 旧宿主：语言停在激活时读到的值 */ }
      }
      loadCredentialsFromDisk();
      processCredentialRequestFile();   // 宿主停机期间落下的面板凭据请求：激活即消费（按 id 去重，不会重复写）

      // 视图桥：2 工具 + 1 资源；页面文件由 UI 角色提供，这里只定义接口
      disposables.push(ctx.views.register("market", {
        entry: "./extension-view-market.js",
        onDidOpen(view) {
          try {
            views.set(view.id, { view, visible: false, page: "", detail: null, rows: [], calendar: null, news: false, funds: false, dc: null, reportedAt: 0, subs: new Map(), key: "", mode: "background" });
            if (typeof view.onDidClose === "function") {
              view.onDidClose(() => {
                try {
                  const vs = views.get(view.id);
                  if (vs) for (const sub of vs.subs.values()) { try { sub.unsubscribe(); } catch { /* ignore */ } }
                } catch { /* ignore */ }
                views.delete(view.id);
                if (engine.active && !deactivated) { subscribeHot(); resubscribeAllViews(); }   // 常热集合随视图存亡变化（无视图时不再保高频）
              });
            }
          } catch { /* ignore */ }
          // 视图打开是引擎启动触发器之一；启动收尾按当前上报（还没上报＝后台需求）登记这个视图实例。
          // 常热集合随视图存亡变化（有视图时保自选高频）：打开后同步一次，签名没变时不重订
          void startEngineIfNeeded("view").then(() => { subscribeHot(); resubscribeAllViews(); scheduleNotify(); });
        },
        tools: {
          market_snapshot: {
            description: "Read a market workspace section snapshot (contract: specs/market-v4-bridge-contract.md)",
            inputSchema: {
              type: "object",
              properties: {
                section: { type: "string" },
                params: { type: "object" },
              },
              required: ["section"],
            },
            run: async (input) => {
              const raw = input && typeof input.section === "string" ? input.section : "";
              const section = SECTION_ALIASES[raw] || raw;
              const params = input && input.params !== undefined && input.params !== null ? input.params : {};
              const bad = validateSnapshotInput(section, params);   // 校验全同步完成；非法不触引擎
              if (bad) return failEnvelope(SNAPSHOT_SECTIONS.indexOf(section) >= 0 ? section : raw, {}, { code: "invalid-input", detail: bad });
              try {
                return await buildSnapshot(section, params);
              } catch (e) {
                // 投影自身的异常（不是数据源失败）：回 unavailable 并留下可定位的诊断，不把异常抛进视图桥
                diag("snapshot_failed:" + section);
                logScrubbed("error", "market snapshot failed:", section, e && e.message ? scrub(e.message) : "unknown");
                return failEnvelope(section, params, { code: e && e.code ? e.code : "unavailable" });
              }
            },
          },
          market_action: {
            description: "Execute a market workspace action (whitelisted, bounded inputs)",
            inputSchema: {
              type: "object",
              properties: {
                action: { type: "string" },
              },
              required: ["action"],
            },
            run: async (input, call) => {
              try {
                return await handleAction(input, call);
              } catch (e) {
                if (e && e.marketRevisionConflict) return conflictReceipt(e);
                return { ok: false, error: { code: e && e.code && e.code !== "invalid-input" ? e.code : e.code || "unavailable" } };
              }
            },
          },
        },
        resources: {
          [MARKET_STATE_URI]: {
            mimeType: "application/json",
            read: async () => {
              // 资源读取不触数据网络：只给模块 / 引擎 / 配置修订的轻量状态
              try {
                const ms = moduleState();
                return JSON.stringify({ schema: SCHEMA_SNAPSHOT, section: "state", at: Date.now(), configRevision: mountGen,
                  module: { enabled: cfg.market_enabled, state: ms.module, reason: ms.reason || "" }, engine: engineBrief() });
              } catch {
                return JSON.stringify({ schema: SCHEMA_SNAPSHOT, section: "state", error: { code: "unavailable" } });
              }
            },
          },
        },
      }));
      disposables.push(ctx.commands.register("open-market", async () => {
        // 模块关闭时入口隐藏，但命令仍可用：打开后用户可在设置页启用
        await ctx.views.open("market", "app");
      }));

      // 监听先就位，再读初始配置：监听与轮询都按内容比对，重放不重复应用。
      // Zero-Patch（经宿主激活且桥不在位）不建任何监听与定时器：模块在运行目录零足迹。
      if (zeroPatch) {
        loadInitialConfig();
      } else if (sharedRuntimeEvents) {
        // 经 extension-main.cjs 激活：复用宿主既有的目录监听与 10 秒轮询（订阅口 onRuntimeDirEvent），
        // 本模块不再自建 fs.watch 与周期定时器；Windows 漏事件由宿主轮询拍兜底。deactivate 时退订。
        unsubscribeRuntimeEvents = sharedRuntimeEvents(onSharedRuntimeEvent);
        loadInitialConfig();
      } else {
        // 回退：单独创建挂载、没有共享事件源（跨层回归用例直起本模块）→ 自建目录监听 + 10 秒轮询
        ensureConfigWatcher();
        loadInitialConfig();
        configPollTimer = setInterval(pollConfigFile, CONFIG_POLL_MS);
        if (configPollTimer.unref) configPollTimer.unref();
      }

      // 激活事务结束后：已启用且存在需求（芯片 / 自选）时异步启动引擎（不占激活预算）
      if (cfg.market_enabled && (cfg.market_chip_enabled || cfg.market_watchlist.items.length)) {
        void startEngineIfNeeded("boot");
      }
    } catch (e) {
      // 任何失败吞在模块内：「模块禁用 + 原因」，activate 绝不抛
      diag("activate_failed");
      logScrubbed("error", "market mount disabled:", e && e.message ? scrub(e.message) : "unknown");
    }
  }

  /* ---- deactivate：同步、≤300ms、幂等。停通知、停引擎、清定时器、关目录监听 ---- */
  let importToken = null;   // 导入预览令牌（单槽）
  function deactivate() {
    deactivated = true;
    // 停用（插件停用 / 卸载 / 重载 / 宿主退出）后没人再维护状态文件：删掉它，面板显示「行情扩展未运行」，
    // 而不是停在停用前的「运行中」（宿主进程还活着、pid 没变时，pid 存活判定救不了）。本来就没有就什么都不做。
    try { if (!zeroPatch) fs.unlinkSync(statusPath); } catch { /* 本来就没有：忽略 */ }
    try {
      if (engine.notifyTimer) { clearTimeout(engine.notifyTimer); engine.notifyTimer = null; }
      engine.notifyPending = false;
    } catch { /* ignore */ }
    if (takeoverTimer) { clearTimeout(takeoverTimer); takeoverTimer = null; }
    chipTakeover = null;
    stopRotateTimer();
    releaseAllDemands();   // 常热订阅、各视图需求、续约 / 兜底 / 去抖定时器一次清空
    try {
      if (engine.unsub && typeof engine.unsub === "function") engine.unsub();
    } catch { /* ignore */ }
    engine.unsub = null;
    try {
      if (engine.active && engine.L && typeof engine.L.deactivate === "function") engine.L.deactivate();
    } catch { /* ignore */ }
    engine.active = false;
    views.clear();
    try { if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; } } catch { /* ignore */ }
    stopConfigWatch();
    importToken = null;
    ledgerToken = null;   // 账本预览令牌随停用清空（进程内存单槽，不落盘）
    // 视图 / 命令的注册句柄随 deactivate 释放：扩展停用或重载后不留残余注册
    for (const d of disposables.splice(0)) {
      try { if (d && typeof d.dispose === "function") d.dispose(); } catch { /* ignore */ }
    }
  }

  return {
    activate,
    deactivate,
    // 观测面（诊断 / 测试）：只含计数与状态，绝无凭据
    status: () => ({
      enabled: cfg.market_enabled, locale,
      module: moduleState(),
      engine: engineBrief(),
      engineTriggers: Array.from(engine.startTriggers),
      configRevision: mountGen,
      watchItems: cfg.market_watchlist.items.length,
      openViews: views.size,
    }),
    exportDiagnostics: () => ({ counts: Object.assign({}, diagCounts) }),
    refreshChipNow: pullBackground,
    debugTimers: () => (engine.notifyTimer ? 1 : 0) + (engine.hotTimer ? 1 : 0) + (engine.leaseTimer ? 1 : 0)
      + (engine.pullTimer ? 1 : 0) + (takeoverTimer ? 1 : 0) + (configPollTimer ? 1 : 0) + (statusTimer ? 1 : 0) + (configDebounceTimer ? 1 : 0)
      + (chipRotateTimer ? 1 : 0),
    debugRotate: () => ({ idx: chipRotateIdx, timer: !!chipRotateTimer, pool: rotatePool(), display: chipDisplayId(),
      text: lastChipBuilt && lastChipBuiltId === chipDisplayId() ? lastChipBuilt.text : null }),
    debugReloadConfig: reloadConfigFromDisk,   // 测试接缝：手动跑一次「读盘 → 内容比对 → 应用」
    debugProcessCredentialRequest: processCredentialRequestFile,   // 测试接缝：手动消费一次面板凭据请求文件（watcher 时序不进用例）
    debugViews: () => Array.from(views.values()).map((vs) => ({ id: vs.view.id, mode: vs.mode, visible: vs.visible, page: vs.page, rows: vs.rows.slice(),
      detail: vs.detail, subscribed: Array.from(vs.subs.keys()) })),   // 测试接缝：各视图实例的需求登记（在册的能力族）
  };
}

module.exports = {
  createMarketMount,
  normalizeMarketConfig,
  buildChipText,
  renderChipTemplate,
  chipPortfolioPrefixText,
  validateSnapshotInput,
  unwrapChartResult,
  unwrapOhlcBars,
  withMarketConfigLock,
  readMarketConfigFile,
  writeMarketConfigFile,
  credentialModeOk,
  safeNewsUrl,
  onlineBlock,   // 检索在线块归一（视图用例经它喂真实形状，锁住引擎 → 挂载 → 视图这道接缝）
  MARKET_STATE_URI,
  PROVIDER_MIRROR,
  PRESET_WATCHLIST,
  CURVE_TENORS,
};
