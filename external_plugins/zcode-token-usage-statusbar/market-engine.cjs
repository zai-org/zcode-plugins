

"use strict";



const MKT_PROTOCOL_VERSION = 2;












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
  



  "fund.eastmoney.com",
  "fundf10.eastmoney.com",
  "datacenter-web.eastmoney.com",
  "fundsuggest.eastmoney.com",
  

  "vip.stock.finance.sina.com.cn",
  "api.fund.eastmoney.com",
  

  "emdatah5.eastmoney.com",
];
const MKT_HOST_SET = Object.create(null);
for (const h of MKT_HOSTS) MKT_HOST_SET[h] = true;



function mktIsOwn(table, key) {
  return table && typeof table === "object" && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}



const MARKET_JIN10_URL = "https://mcp.jin10.com/mcp";

 
const MKT_LIMITS = {
  queryTotalMs: 10 * 1000,            
  requestMs: 5 * 1000,                
  idleMs: 5 * 1000,                   
  maxHops: 2,                         
  urlMax: 512,
  maxBodyBytes: 2 * 1024 * 1024,      
  memoryBudgetBytes: 5 * 1024 * 1024, 
  l2Max: { quote: 128, intraday: 32, ohlc: 32, calendar: 4, news: 8, newsPageItems: 200, macro: 16, fundamental: 96 },   
  concurrency: { global: 4, perProvider: 2 },
  queueMax: 64,                       
  candidatesMax: 3,
  batchMax: 32,
  subscriptionsMax: 64,
  watchlistMax: 200,                 
  highFreqMax: 12,
  overviewMax: 12,
  customInstrumentsMax: 100,          
  fundsMax: 500,                      
  sectorsMax: 300,                    
  portfoliosMax: 20,                  
  ledgerHoldingsMax: 200,             
  ledgerTxMax: 10000,                 
  ledgerFileMaxBytes: 1024 * 1024,    
  watchGroupsMax: 24,                 
  chartBarsMax: 320,                  
  searchPageMax: 50,                  
  calendarWindowMaxMs: 62 * 24 * 3600 * 1000,   
  
  
  breaker: { failureThreshold: 3, cooldownBaseMs: 60 * 1000, cooldownMaxMs: 30 * 60 * 1000, jitterFraction: 0.1, probeLeaseMs: 30 * 1000 },
  rateLimitDefaultMs: 60 * 1000,      
  latencySamples: 256,                
  freshness: { liveMs: 120 * 1000, delayedMs: 10 * 60 * 1000 },
  backoff: { stallThreshold: 3, factor: 2, maxIntervalMs: 15 * 60 * 1000 },
  sleepJumpMs: 60 * 1000,             
  futureSkewMs: 5 * 60 * 1000,        
  intradayMaxAgeMs: 48 * 3600 * 1000, 
  intradaySeriesMaxAgeMs: 16 * 24 * 3600 * 1000, 
  intradayDepthSpanMs: 16 * 24 * 3600 * 1000, 
  
  
  quoteMaxAgeMs: 16 * 24 * 3600 * 1000,
  requestIdMax: 64,
  newsCursorMax: 64,
};






const MKT_USER_AGENT = "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
 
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
   
  fundEstimateMs: 120 * 1000,
  

  marketClosedRecheckMs: 60 * 1000,
  fundNavMs: 6 * 3600 * 1000,
  sectorListMs: 120 * 1000,
  sectorFlowMs: 180 * 1000,
  breadthMs: 60 * 1000,
   
  hotThemeMs: 300 * 1000,
  disclosureMs: 3600 * 1000,
};




const MKT_DAILY_BUDGET = {
  global: 5000,
  freePerCapability: 3000,
  jin10: { "quote.latest": 50, "chart.intraday": 30, "news.search": 30 },   
   
  perProvider: {
    coingecko: 480,     
    coinbase: 1440,
    frankfurter: 240,   
    ustreasury: 240,    
    fred: 480,
    fednews: 240,
    tickflow: 300,
    finnhub: 480,
    twelvedata: 480,
    hithink: 480,        
    

    tiantian: 480,
    "eastmoney-data": 480,
     
    "eastmoney-emdatah5": 480,
  },
};












const MKT_CAPABILITIES_STAGE_A = [
  "instrument.search", "quote.latest", "quote.batch", "chart.intraday",
  "chart.sparkline", "calendar.economic", "news.feed", "news.search", "chart.ohlc",
  "macro.series", "fundamental.snapshot", "calendar.trading", "trading.clock",
  "fund.search", "fund.nav.latest", "fund.nav.history", "fund.estimate",
  "fund.ranking", "fund.profile", "fund.holdings",
  "sector.list", "sector.members", "sector.flow",
  "market.breadth", "instrument.flow", "disclosure.list",
  "market.hotTheme",
];
const MKT_CAPABILITIES = MKT_CAPABILITIES_STAGE_A;


const MKT_LOCAL_CAPABILITIES = ["trading.clock"];



const MKT_ROTATION_CAPABILITIES = ["fund.estimate", "sector.list", "sector.flow", "market.breadth", "instrument.flow", "market.hotTheme"];

 
const MKT_QUERY_PARAMS = {
  "instrument.search": {
    
    keyword: { type: "string", min: 0, max: 64 },
    market: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 1000 },                      
    online: { type: "bool" },                                          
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
    limit: { type: "int", min: 1, max: 320 },   
    interval: { type: "enum", values: ["1d", "1w", "1M"] },          
    adjust: { type: "enum", values: ["none", "forward", "backward"] },   
  },
  "calendar.economic": {
    range: { type: "enum", values: ["today", "tomorrow", "week"] },
    minImportance: { type: "int", min: 1, max: 5 },
    keyword: { type: "string", min: 0, max: 32 },
    fromMs: { type: "int", min: 0, max: 4102444800000 },             
    toMs: { type: "int", min: 0, max: 4102444800000 },
  },
  "news.feed": {
    cursor: { type: "opaque", min: 0, max: 64 },
    limit: { type: "int", min: 1, max: 50 },
    source: { type: "string", max: 24 },                                
  },
  "news.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    range: { type: "enum", values: ["24h", "week"] },
    cursor: { type: "opaque", min: 0, max: 64 },
  },
  "macro.series": {
    limit: { type: "int", min: 1, max: 1000 },                       
  },
  "fundamental.snapshot": {},
  "calendar.trading": {
    exchange: { type: "string", max: 12 },                             
  },
  "trading.clock": {
    exchange: { type: "string", max: 12 },                              
  },
   
  "fund.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 2000 },
    online: { type: "bool" },
  },
  "fund.nav.latest": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "fund.nav.history": {
    instrumentId: { type: "string", max: 128, required: true },
    from: { type: "string", max: 10 },                                   
    to: { type: "string", max: 10 },
    limit: { type: "int", min: 1, max: 1000 },
  },
  "fund.estimate": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "fund.ranking": {
    category: { type: "enum", values: ["all", "stock", "bond", "hybrid", "index", "qdii", "money"] },
    period: { type: "enum", values: ["1w", "1m", "3m", "6m", "1y", "2y", "3y", "ytd"] },
    sort: { type: "enum", values: ["desc", "asc"] },
    fundType: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 2000 },
  },
  "fund.profile": {
    instrumentId: { type: "string", max: 128, required: true },
  },
  "fund.holdings": {
    instrumentId: { type: "string", max: 128, required: true },
    limit: { type: "int", min: 1, max: 50 },
  },
  "sector.list": {
    taxonomy: { type: "string", max: 12 },
    type: { type: "enum", values: ["industry", "concept", "region", "all"] },
    limit: { type: "int", min: 1, max: 100 },
    offset: { type: "int", min: 0, max: 2000 },
  },
  "sector.members": {
    instrumentId: { type: "string", max: 128, required: true },
    limit: { type: "int", min: 1, max: 100 },
    offset: { type: "int", min: 0, max: 10000 },
  },
  "sector.flow": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
    window: { type: "enum", values: ["today", "5d"] },
  },
  "market.breadth": {
    market: { type: "enum", values: ["CN"] },
  },
   
  "market.hotTheme": {
    limit: { type: "int", min: 1, max: 50 },
  },
  "instrument.flow": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
    window: { type: "enum", values: ["today", "5d"] },
  },
  "disclosure.list": {
    list: { type: "enum", values: ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"], required: true },
    date: { type: "string", max: 10 },
    instrumentId: { type: "string", max: 128 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 10000 },
  },
};



const MKT_CREDENTIAL_PROFILES = {
  jin10: "jin10",
  coingecko: "coingecko", fred: "fred", tickflow: "tickflow", twelvedata: "twelvedata", finnhub: "finnhub", hithink: "hithink",
  sina: "anon", tencent: "anon", eastmoney: "anon", coinbase: "anon", frankfurter: "anon",
  ustreasury: "anon", "fednews": "anon", "builtin-calendar": "anon",
};
 
const MKT_CREDENTIAL_OPTIONAL = { coingecko: true, fred: true };
function mktCredentialMode(providerId, manifest) {
  const at = manifest && manifest.authType != null ? String(manifest.authType) : "none";
  if (at === "none") return "none";
  return mktIsOwn(MKT_CREDENTIAL_OPTIONAL, providerId) === true ? "optional" : "required";
}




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
      try { e[k] = extra[k]; } catch (err) {   }
    }
  }
  return e;
}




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

 
function mktScrubErr(err) {
  const code = err && err.code != null && MKT_ERRORS.indexOf(err.code) >= 0 ? err.code : "unavailable";
  const out = mktErr(code, mktScrubText(err && err.message));
  if (err && err.detail != null) out.detail = mktScrubText(err.detail);
  if (err && err.retryAt != null) out.retryAt = err.retryAt;
  if (err && err.httpStatus != null) out.httpStatus = err.httpStatus;
  if (err && err.retryAfterMs != null) out.retryAfterMs = err.retryAfterMs;
  return out;
}



"use strict";

 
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

 
function mktNormalizePoint(p) {
  const o = p == null ? {} : p;
  const ts = mktNum(o.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: mktNum(o.price),
    volume: mktNum(o.volume),
  };
}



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




function mktFreshnessOf(providerTimestamp, fetchedAt) {
  if (providerTimestamp == null || fetchedAt == null) return "unknown";
  const delta = fetchedAt - providerTimestamp;
  if (delta <= MKT_LIMITS.freshness.liveMs) return "live";
  return "delayed";
}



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
        if (!seen[raw]) { seen[raw] = true; ids.push(raw); }   
      }
      out[key] = ids;
    }
  }
  return { ok: true, normalized: out };
}

 
function mktValidateRequestId(id) {
  if (id == null || id === "") return "req" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const s = String(id);
  return s.length <= MKT_LIMITS.requestIdMax && /^[0-9A-Za-z._-]{1,64}$/.test(s) ? s : null;
}


"use strict";

 
function mktNextBjMidnight(now) {
  const ms = now == null ? Date.now() : now;
  return Math.floor((ms + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

 
function mktBjStamp(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
function mktBjDay(ms) {
  return mktBjStamp(ms).slice(0, 10);
}



function mktParseBeijingTime(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

 
function mktParseBeijingCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

let mktTzFormatters = null;   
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
    return fmt.format(new Date(epochMs));   
  } catch (e) {
     
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

 
function mktTradingDate(timezone, epochMs) {
  return mktTimezoneDate(epochMs, timezone);
}
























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

 





const MKT_CUSTOM_MARKET_FACTS = Object.create(null);
MKT_CUSTOM_MARKET_FACTS.SSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.CSI = { currency: "CNY", timezone: "Asia/Shanghai" };   
MKT_CUSTOM_MARKET_FACTS.SZSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.BSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.THS = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.HKEX = { currency: "HKD", timezone: "Asia/Hong_Kong" };
MKT_CUSTOM_MARKET_FACTS.US = { currency: "USD", timezone: "America/New_York" };
MKT_CUSTOM_MARKET_FACTS.spot = { currency: "USD", timezone: "UTC" };   
const MKT_CUSTOM_INSTRUMENTS = Object.create(null);   
function mktNormalizeCustomInstrument(raw) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  const m = /^(commodity|futures|fx|crypto|index|equity|etf|fund|sector):([A-Za-z0-9]{1,12}):([A-Za-z0-9._-]{1,32})$/.exec(id);
  if (!m || mktIsOwn(MKT_INSTRUMENT_BY_ID, id)) return null;             
  const assetType = m[1];
  const market = m[2];
  const symbol = m[3];
   
  if (assetType === "fund" && !/^\d{6}$/.test(symbol)) return null;
  

  if (assetType === "sector" && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(symbol)) return null;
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
    : (facts ? facts.currency : null);                     
  const tz = typeof raw.timezone === "string" && /^[A-Za-z_]+(\/[A-Za-z_+\-]+){0,2}$/.test(raw.timezone) ? raw.timezone
    : (facts ? facts.timezone : "UTC");
  return {
    id,
    symbol,
    name: { zh: nameZh, en: nameEn },
    exchange,
    timezone: tz,
    currency,
    

    quoteUnit: assetType === "fx" ? "rate" : assetType === "index" || assetType === "sector" ? "点" : assetType === "fund" ? null : currency,
    kind: assetType,
    group: assetType === "sector" ? "board" : assetType,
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
    else if (JSON.stringify(MKT_CUSTOM_INSTRUMENTS[id]) !== JSON.stringify(next[id])) updated++;   
    MKT_CUSTOM_INSTRUMENTS[id] = next[id];
  }
  return { added, rejected, removed, updated };
}
function mktCustomInstruments() {
  return Object.keys(MKT_CUSTOM_INSTRUMENTS).map((id) => MKT_CUSTOM_INSTRUMENTS[id]);
}
 
function mktAllInstruments() {
  const custom = mktCustomInstruments();
  return custom.length ? MKT_INSTRUMENTS.concat(custom) : MKT_INSTRUMENTS;
}

 
function mktInstrumentOf(id) {
  if (typeof id !== "string" || id === "") return undefined;
  return mktIsOwn(MKT_INSTRUMENT_BY_ID, id) || mktIsOwn(MKT_CUSTOM_INSTRUMENTS, id);
}

 
function mktInstrumentIdByProviderSymbol(providerId, symbol) {
  const table = MKT_INSTRUMENT_BY_PROVIDER[providerId];
  if (!table || typeof symbol !== "string" || symbol === "") return undefined;
  return mktIsOwn(table, symbol);
}



function mktInstrumentMarket(ins) {
  if (!ins || typeof ins.exchange !== "string" || !ins.exchange) return "global";
  return ins.exchange;
}

 
function mktSameInstrument(a, b) {
  return typeof a === "string" && a === b;
}



const MKT_DEFAULT_WATCHLIST = MKT_INSTRUMENTS.filter((ins) => ins.defaultWatch === true).map((ins) => ins.id);
const MKT_DEFAULT_CHIP_INSTRUMENT = "commodity:spot:XAUUSD";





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



"use strict";

 



function mktWeekMondayIndex(ts) {
  const dayIndex = Math.floor(ts / 86400e3);
  const dow = (dayIndex + 4) % 7;
  return dayIndex - ((dow + 6) % 7);
}

 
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
      : Date.UTC(Math.floor(key / 12), (key % 12) + 1, 1);   
    out.push(mktAggRow(first.timestamp, first.open, hh, ll, last.close, volOk ? volSum : null, group.length, interval, last.timestamp, partialOf(startTs, endTs), first.adjustment));
  }
  return out;
}

 

 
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

 
function vNum(x) {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

 
function mktCalcMACD(values, fast, slow, signal) {
  const nums = Array.isArray(values) ? values : [];
  const f = mktCalcEMA(nums, fast == null ? 12 : fast);
  const s = mktCalcEMA(nums, slow == null ? 26 : slow);
  const dif = nums.map((_, i) => (vNum(f[i]) == null || vNum(s[i]) == null ? null : f[i] - s[i]));
  const dea = mktCalcEMA(dif, signal == null ? 9 : signal);
  const hist = nums.map((_, i) => (vNum(dif[i]) == null || vNum(dea[i]) == null ? null : 2 * (dif[i] - dea[i])));
  return { dif, dea, hist, formula: "2*(DIF-DEA)" };
}

 

function mktRsiOf(avgGain, avgLoss) {
  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  return 100 - 100 / (1 + avgGain / avgLoss);
}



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
    if (v == null || v <= 0) continue;   
    map[Math.floor(t)] = v;              
  }
  return map;
}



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










"use strict";

 

const MKT_CLOCK_FORMATTERS = Object.create(null);
const MKT_CLOCK_WEEKDAY_BY_NAME = { Sun: 7, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

 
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
      fmt.formatToParts(new Date(0));   
    } catch (e) {
      return null;                      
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

 
const MKT_EARLY_CLOSE_MINUTE = Object.create(null);
MKT_EARLY_CLOSE_MINUTE.US = 13 * 60;
MKT_EARLY_CLOSE_MINUTE.LSE = 12 * 60 + 30;
MKT_EARLY_CLOSE_MINUTE.HKEX = 12 * 60;

 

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

 

const MKT_EARLY_CLOSE_DATES = Object.create(null);

MKT_EARLY_CLOSE_DATES.US = {
  "2025-07-03": 13 * 60, "2025-11-28": 13 * 60, "2025-12-24": 13 * 60,
  "2026-11-27": 13 * 60, "2026-12-24": 13 * 60,
  "2027-11-26": 13 * 60,
  "2028-07-03": 13 * 60, "2028-11-24": 13 * 60,
  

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



const MKT_HOLIDAY_COVERAGE = Object.create(null);
MKT_HOLIDAY_COVERAGE.SSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.HKEX = "2027-12-31";
MKT_HOLIDAY_COVERAGE.US = "2028-12-31";
MKT_HOLIDAY_COVERAGE.LSE = "2027-12-31";
MKT_HOLIDAY_COVERAGE.TSE = "2027-12-31";

 
function mktHolidayCoverageEnd(exKey, holidaysOverride) {
  const cfg = mktIsOwn(MKT_TRADING_SESSIONS, exKey) ? MKT_TRADING_SESSIONS[exKey] : null;
  if (cfg && cfg.coverage === null) {
     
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

 

function mktDaysInMonth(y, mo) {
  const dim = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mo === 2) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return leap ? 29 : 28;
  }
  return dim[mo - 1];
}

 
function mktUtcWeekdayOf(y, mo, d) {
  const days = Math.floor(Date.UTC(y, mo - 1, d) / 86400e3);
  return ((days + 4) % 7 + 7) % 7;
}



function mktTradingDaySessions(exKey, holidays, earlyCloses, dateKey, weekdayIso) {
  const cfg = MKT_TRADING_SESSIONS[exKey];
  if (cfg.weekdays.indexOf(weekdayIso) < 0) return null;
  if (cfg.byWeekday && mktIsOwn(cfg.byWeekday, weekdayIso)) return cfg.byWeekday[weekdayIso];   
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
     
    calendarNote: verified ? null : (coveredThrough == null ? "no-official-holiday-calendar" : "holiday-calendar-out-of-range"),
    localDate: p.dateKey,
    localTime: mktClockHm(p),
    nextBoundaryMs: nb ? nb.ms : null,
    nextBoundaryKind: nb ? nb.kind : null,
    nextBoundaryVerified: nbDate != null && coveredThrough != null ? nbDate.dateKey <= coveredThrough : nb == null,
  };
}

 
function mktGetGlobalClocks(nowMs) {
  const out = {};
  for (const ex of ["SSE", "HKEX", "LSE", "US"]) out[ex] = mktGetTradingClock(ex, nowMs);
  return out;
}

 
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







"use strict";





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
  const notifyTimes = [];       
  const history = [];           
  const deliveredKeys = new Set();
  const deliveredOrder = [];
  const pendingKeys = new Set();
  


  const episodeFloor = new Map();

   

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
    return m >= quietStart || m < quietEnd;   
  }

  function markDelivered(key) {
    deliveredKeys.add(key);
    deliveredOrder.push(key);
    while (deliveredOrder.length > 512) deliveredKeys.delete(deliveredOrder.shift());
  }

   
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
      markDelivered(key);          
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
    

    const status = attempt(0);
    return status === "pending" ? "notified" : status;
  }

   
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
    

    if (rule.oneShot && outcome === "notified") {
      rule.enabled = false;
      rule.state = "DISABLED";
    } else {
      rule.state = "COOLDOWN";
      rule.cooldownUntil = atMs + (rule.cooldownMs != null ? rule.cooldownMs : defaultCooldownMs);
    }
    rule.episode++;
    episodeFloor.set(rule.id, rule.episode);
    if (price != null && rule.hasPrev) rule.basePrice = price;   
    return outcome;
  }

   

  function evaluateQuote(sample) {
    const atMs = now();
    if (!enabled) return { enabled: false, evaluated: 0, triggered: [] };
    const s = sample == null || typeof sample !== "object" ? {} : sample;
     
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
    const quality = s.quality == null ? (s.freshness == null ? "unknown" : String(s.freshness)) : String(s.quality);   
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
      if (r.state === "COOLDOWN" && atMs >= r.cooldownUntil) r.state = "ARMED";   
      if (r.state === "DISABLED") continue;
      

      if (quality !== "live" || price == null) {
        resetRuleState(r);
        continue;
      }
       
      if (r.requireMarketOpen && marketStatus !== "open") {
        resetRuleState(r);
        continue;
      }
       
      const broke = (r.srcKey != null && r.srcKey !== srcKey) || (r.unit != null && r.unit !== unit) || (r.adjustment != null && r.adjustment !== adjustment);
      if (broke) resetRuleState(r);
      if (!r.hasPrev) {
         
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
      const canFire = r.state === "ARMED";   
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
        } else if (next.length >= r.windowSamples) {   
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
      

      if ((st === "released" || st === "revised") && atMs >= schedAt) continue;
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }   
      if (r.state !== "ARMED") continue;                            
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
       
      if (r.exchange == null || snap.exchange == null || String(r.exchange).toUpperCase() !== String(snap.exchange).toUpperCase()) continue;
      if (snap.nextBoundaryMs == null || snap.nextBoundaryKind == null) continue;   
      if (r.state === "ARMING") { r.state = "ARMED"; continue; }                     
      if (r.state !== "ARMED") continue;                                             
      if (snap.verified === false || snap.nextBoundaryVerified === false) continue;   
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

   

  return {
    setEnabled(v) {
      const next = v === true;
      const changed = next !== enabled;
      enabled = next;
      if (changed && next) resetAllRules();   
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
        if (r != null && episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   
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
      if (episodeFloor.has(r.id)) r.episode = episodeFloor.get(r.id);   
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




"use strict";



const MKT_FUND_ID_RE = /^fund:CN:([0-9]{6})$/;

function mktFundCodeOf(instrumentId) {
  const m = MKT_FUND_ID_RE.exec(String(instrumentId == null ? "" : instrumentId));
  return m ? m[1] : null;
}

 
function mktFundDateOf(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? "" : v).trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === m[1] + "-" + m[2] + "-" + m[3] ? m[1] + "-" + m[2] + "-" + m[3] : null;
}



function mktNormalizeFundNav(nav) {
  const o = nav == null ? {} : nav;
  const pub = mktNum(o.navPublishedAt);
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    navDate: mktFundDateOf(o.navDate),
    navPublishedAt: pub == null ? null : Math.floor(pub),
    unitNav: mktNum(o.unitNav),
    accumulatedNav: mktNum(o.accumulatedNav),
    per10kYield: mktNum(o.per10kYield),
    sevenDayAnnualized: mktNum(o.sevenDayAnnualized),
    currency: o.currency == null ? null : String(o.currency),
  };
}

 
function mktFundManagerList(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) {
    const s = String(x == null ? "" : x).trim();
    if (s !== "") out.push(s);
  }
  return out.length ? out : null;
}




function mktNormalizeFundProfile(p) {
  const o = p == null ? {} : p;
  return {
    instrumentId: o.instrumentId == null ? null : String(o.instrumentId),
    manager: o.manager == null ? null : String(o.manager).trim() === "" ? null : String(o.manager).trim(),
    establishedDate: mktFundDateOf(o.establishedDate),
    fundType: o.fundType == null ? null : String(o.fundType).trim() === "" ? null : String(o.fundType).trim(),
    scale: mktNum(o.scale),
    scaleAsOf: mktFundDateOf(o.scaleAsOf),
    mgmtFeeRate: mktNum(o.mgmtFeeRate),
    custodyFeeRate: mktNum(o.custodyFeeRate),
    riskLevel: o.riskLevel == null ? null : String(o.riskLevel).trim() === "" ? null : String(o.riskLevel).trim(),
    managers: mktFundManagerList(o.managers),
    currency: o.currency == null ? null : String(o.currency),
  };
}





















"use strict";

 

const LEDGER_SCHEMA_ID = "raxbox.market.portfolio/1";
const LEDGER_SCHEMA_VERSION = 1;
const LEDGER_PORTFOLIOS_MAX = 20;            
const LEDGER_POSITIONS_MAX = 200;            
const LEDGER_TX_MAX_PER_PORTFOLIO = 10000;   
const LEDGER_DOC_BYTES_MAX = 1048576;        
const LEDGER_SCALE = 100000000n;             
const LEDGER_NAV_DIGITS = 4;                 
const LEDGER_AMOUNT_DIGITS = 8;              

const LEDGER_TX_TYPES = [
  "OPENING", "BUY", "SELL", "SUBSCRIBE", "REDEEM", "DIVIDEND_CASH",
  "DIVIDEND_REINVEST", "SPLIT", "FEE", "ADJUST", "REVERSAL",
];
const LEDGER_TX_UNSUPPORTED_TYPES = ["MERGE", "TRANSFER", "DEPOSIT", "WITHDRAW"];
const LEDGER_INSTRUMENT_SCOPES = ["equity", "etf", "fund"];   

 
const LEDGER_NAV_UNIT_PRICE_TYPES = Object.assign(Object.create(null), {
  SUBSCRIBE: true, REDEEM: true, DIVIDEND_REINVEST: true,
});

 
const LEDGER_TX_FIELDS = Object.assign(Object.create(null), {
  id: true, portfolioId: true, instrumentId: true, type: true, status: true,
  tradeDate: true, effectiveDate: true, confirmedAt: true,
  quantityDecimal: true, unitPriceDecimal: true, grossDecimal: true, feeDecimal: true,
  currency: true, fxRateDecimal: true, fxDate: true, fxSource: true,
  note: true, externalId: true, supersedesId: true, createdAt: true,
});
const LEDGER_PORTFOLIO_FIELDS = Object.assign(Object.create(null), {
  id: true, name: true, baseCurrency: true, createdAt: true, costingMethod: true,
});

 

const PF_RE = /^(-?)(0|[1-9]\d{0,11})(?:\.(\d+))?$/;   




function pfParse(str, digits, signed) {
  if (typeof str !== "string" || str.length > 24) return null;
  const m = PF_RE.exec(str);
  if (m == null) return null;
  const neg = m[1] === "-";
  const frac = m[3];
  if (frac != null && frac.length > digits) return null;
  if (neg) {
    if (!signed) return null;
    if (!/[1-9]/.test(m[2] + (frac == null ? "" : frac))) return null;   
  }
  const fracLen = frac == null ? 0 : frac.length;
  const pad = (frac == null ? "" : frac) + "0".repeat(digits - fracLen);   
  const v = BigInt(m[2] + pad);
  return neg ? -v : v;
}

 
function pfFormat(v) {
  const a = v < 0n ? -v : v;
  const i = a / LEDGER_SCALE;
  const f = a % LEDGER_SCALE;
  let s;
  if (f === 0n) {
    s = i.toString();
  } else {
    s = i.toString() + "." + f.toString().padStart(LEDGER_AMOUNT_DIGITS, "0").replace(/0+$/, "");
  }
  return (v < 0n && a !== 0n) ? "-" + s : s;
}

function pfNeg(v) { return -v; }
function pfAdd(a, b) { return a + b; }
function pfSub(a, b) { return a - b; }
function pfCmp(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }

 
function pfMul(a, b) {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const r = (x * y + LEDGER_SCALE / 2n) / LEDGER_SCALE;
  return neg ? -r : r;
}

 
function pfDivRound(a, b) {
  if (b === 0n) return null;
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a;
  const y = b < 0n ? -b : b;
  const num = x * LEDGER_SCALE;
  const r = (2n * num + y) / (2n * y);
  return neg ? -r : r;
}

 
function pfAmt(str) { return str == null ? null : pfParse(str, LEDGER_AMOUNT_DIGITS, false); }
function pfNav(str) {
  if (str == null) return null;
  const v4 = pfParse(str, LEDGER_NAV_DIGITS, false);
  return v4 == null ? null : v4 * 10000n;   
}



function mktLedgerParseDecimal(str, digits, allowNegative) {
  return pfParse(str, digits == null ? LEDGER_AMOUNT_DIGITS : digits, allowNegative === true);
}
function mktLedgerFormatDecimal(v) { return pfFormat(v); }
function mktLedgerAdd(a, b) { return pfAdd(a, b); }
function mktLedgerSub(a, b) { return pfSub(a, b); }
function mktLedgerCmp(a, b) { return pfCmp(a, b); }
function mktLedgerMul(a, b) { return pfMul(a, b); }
function mktLedgerDivRound(a, b) { return pfDivRound(a, b); }

 

function lfIsId(s) { return typeof s === "string" && /^[0-9A-Za-z._-]{1,64}$/.test(s); }
 
function lfIsDate(s) {
  if (typeof s !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return d <= dim;
}



function lfIsTimestamp(s) {
  if (typeof s !== "string") return false;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/.exec(s);
  if (!m) return false;
  if (!lfIsDate(m[1])) return false;
  const hh = Number(m[2]);
  const mi = Number(m[3]);
  const ss = Number(m[4]);
  return hh <= 23 && mi <= 59 && ss <= 59;
}
function lfIsShortStr(s, max) { return typeof s === "string" && s.length >= 1 && s.length <= max; }
function lfIsCurrency(s) { return typeof s === "string" && /^[A-Za-z]{3}$/.test(s); }



function lfCheckInstrumentId(raw) {
  if (raw == null) return { ok: false, code: "invalid-input", detail: "instrumentId" };
  const s = String(raw);
  if (s.length > 96) return { ok: false, code: "invalid-input", detail: "instrumentId" };
  for (let i = 0; i < LEDGER_INSTRUMENT_SCOPES.length; i++) {
    if (s.indexOf(LEDGER_INSTRUMENT_SCOPES[i] + ":") === 0) return { ok: true, id: s };
  }
  if (/^[A-Za-z][A-Za-z0-9]*:/.test(s)) return { ok: false, code: "unsupported", detail: "ledger-scope" };
  return { ok: false, code: "invalid-input", detail: "instrumentId" };
}

 
function lfMustNull(tx, names) {
  for (let i = 0; i < names.length; i++) {
    if (tx[names[i]] != null) return names[i];
  }
  return null;
}

 




function mktLedgerValidateTx(raw) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "invalid-input", detail: "tx" };
  }
  if (!lfIsId(raw.id)) return { ok: false, code: "invalid-input", detail: "id" };
  if (!lfIsId(raw.portfolioId)) return { ok: false, code: "invalid-input", detail: "portfolioId" };
  const type = raw.type;
  if (typeof type !== "string") return { ok: false, code: "invalid-input", detail: "type" };
  if (LEDGER_TX_TYPES.indexOf(type) < 0) {
    return { ok: false, code: "unsupported", detail: "type", txId: raw.id };
  }
  if (!lfIsCurrency(raw.currency)) return { ok: false, code: "invalid-input", detail: "currency", txId: raw.id };
  if (!lfIsDate(raw.tradeDate)) return { ok: false, code: "invalid-input", detail: "tradeDate", txId: raw.id };
  if (raw.effectiveDate != null && !lfIsDate(raw.effectiveDate)) {
    return { ok: false, code: "invalid-input", detail: "effectiveDate", txId: raw.id };
  }
  if (!lfIsTimestamp(raw.createdAt)) return { ok: false, code: "invalid-input", detail: "createdAt", txId: raw.id };
  if (raw.confirmedAt != null && !lfIsTimestamp(raw.confirmedAt)) {
    return { ok: false, code: "invalid-input", detail: "confirmedAt", txId: raw.id };
  }
  if (raw.fxDate != null && !lfIsDate(raw.fxDate)) {
    return { ok: false, code: "invalid-input", detail: "fxDate", txId: raw.id };
  }
  if (raw.fxSource != null && !lfIsShortStr(raw.fxSource, 32)) {
    return { ok: false, code: "invalid-input", detail: "fxSource", txId: raw.id };
  }
  if (raw.note != null && !lfIsShortStr(raw.note, 200)) {
    return { ok: false, code: "invalid-input", detail: "note", txId: raw.id };
  }
  if (raw.externalId != null && !lfIsShortStr(raw.externalId, 120)) {
    return { ok: false, code: "invalid-input", detail: "externalId", txId: raw.id };
  }
   
  let fx = null;
  if (raw.fxRateDecimal != null) {
    fx = pfAmt(raw.fxRateDecimal);
    if (fx == null || fx <= 0n) return { ok: false, code: "invalid-input", detail: "fxRateDecimal", txId: raw.id };
  }

  const navPrice = LEDGER_NAV_UNIT_PRICE_TYPES[type] === true;   
  const priceDigits = navPrice ? LEDGER_NAV_DIGITS : LEDGER_AMOUNT_DIGITS;

  let qty = null;
  if (raw.quantityDecimal != null) {
    qty = pfParse(raw.quantityDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (qty == null) return { ok: false, code: "invalid-input", detail: "quantityDecimal", txId: raw.id };
  }
  let gross = null;
  if (raw.grossDecimal != null) {
    gross = pfParse(raw.grossDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (gross == null) return { ok: false, code: "invalid-input", detail: "grossDecimal", txId: raw.id };
  }
  let fee = null;
  if (raw.feeDecimal != null) {
    fee = pfParse(raw.feeDecimal, LEDGER_AMOUNT_DIGITS, type === "REVERSAL");
    if (fee == null) return { ok: false, code: "invalid-input", detail: "feeDecimal", txId: raw.id };
  }
  let price = null;
  if (raw.unitPriceDecimal != null) {
    price = pfParse(raw.unitPriceDecimal, priceDigits, false);
    if (price == null) return { ok: false, code: "invalid-input", detail: "unitPriceDecimal", txId: raw.id };
  }

  let instrumentId = null;
  if ((type !== "FEE" && type !== "REVERSAL") || raw.instrumentId != null) {
    const ck = lfCheckInstrumentId(raw.instrumentId);
    if (!ck.ok) return { ok: false, code: ck.code, detail: ck.detail, txId: raw.id };
    instrumentId = ck.id;
  }

   
  let status = null;
  if (type === "SUBSCRIBE" || type === "REDEEM") {
    status = raw.status;
    if (status !== "PENDING" && status !== "CONFIRMED") {
      return { ok: false, code: "invalid-input", detail: "status", txId: raw.id };
    }
  } else if (raw.status != null) {
    return { ok: false, code: "invalid-input", detail: "status", txId: raw.id };
  }

  

  let supersedesId = null;
  if (type === "REVERSAL") {
    if (!lfIsId(raw.supersedesId)) return { ok: false, code: "invalid-input", detail: "supersedesId", txId: raw.id };
    supersedesId = raw.supersedesId;
    if (supersedesId === raw.id) return { ok: false, code: "invalid-input", detail: "supersedes-self", txId: raw.id };
    if (qty == null && gross == null && fee == null) {
      return { ok: false, code: "invalid-input", detail: "mirror-empty", txId: raw.id };
    }
    if ((qty != null && qty >= 0n) || (gross != null && gross >= 0n) || (fee != null && fee >= 0n)) {
      return { ok: false, code: "invalid-input", detail: "mirror-sign", txId: raw.id };
    }
  } else if (raw.supersedesId != null) {
    return { ok: false, code: "invalid-input", detail: "supersedesId", txId: raw.id };
  }

   
  const needPos = (v, field) => {   
    if (v == null) return field;
    if (v <= 0n) return field;
    return null;
  };
  let bad = null;
  switch (type) {
    case "OPENING":   
      bad = needPos(qty, "quantityDecimal") || (gross == null || gross < 0n ? "grossDecimal" : null)
        || lfMustNull(raw, ["feeDecimal"]);
      break;
    case "BUY":
    case "SELL":      
      bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
        || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      break;
    case "SUBSCRIBE": 
      if (status === "PENDING") {
        bad = needPos(gross, "grossDecimal") || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal", "feeDecimal"]);
      } else {
        bad = needPos(gross, "grossDecimal") || needPos(price, "unitPriceDecimal")
          || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["quantityDecimal"]);
      }
      break;
    case "REDEEM":    
      if (status === "PENDING") {
        bad = needPos(qty, "quantityDecimal") || lfMustNull(raw, ["grossDecimal", "unitPriceDecimal", "feeDecimal"]);
      } else {
        bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
          || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      }
      break;
    case "DIVIDEND_CASH":   
      bad = needPos(gross, "grossDecimal") || (fee != null && fee < 0n ? "feeDecimal" : null)
        || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal"]);
      break;
    case "DIVIDEND_REINVEST":   
      bad = needPos(qty, "quantityDecimal") || needPos(price, "unitPriceDecimal")
        || (fee != null && fee < 0n ? "feeDecimal" : null) || lfMustNull(raw, ["grossDecimal"]);
      break;
    case "SPLIT":     
      bad = needPos(qty, "quantityDecimal") || lfMustNull(raw, ["unitPriceDecimal", "grossDecimal", "feeDecimal"]);
      break;
    case "ADJUST":    
      bad = ((qty == null && gross == null) ? "quantityDecimal" : null)
        || (qty != null && qty < 0n ? "quantityDecimal" : null)
        || (gross != null && gross < 0n ? "grossDecimal" : null)
        || lfMustNull(raw, ["unitPriceDecimal", "feeDecimal"]);
      break;
    case "FEE":       
      bad = (fee == null || fee <= 0n ? "feeDecimal" : null)
        || lfMustNull(raw, ["quantityDecimal", "unitPriceDecimal", "grossDecimal"]);
      break;
    case "REVERSAL":   
      bad = null;
      break;
    default:
      bad = "type";
  }
  if (bad != null) return { ok: false, code: "invalid-input", detail: bad, txId: raw.id };

  const tx = {
    id: raw.id,
    portfolioId: raw.portfolioId,
    instrumentId: instrumentId,
    type: type,
    status: status,
    tradeDate: raw.tradeDate,
    effectiveDate: raw.effectiveDate == null ? null : raw.effectiveDate,
    confirmedAt: raw.confirmedAt == null ? null : raw.confirmedAt,
    quantityDecimal: raw.quantityDecimal == null ? null : raw.quantityDecimal,
    unitPriceDecimal: raw.unitPriceDecimal == null ? null : raw.unitPriceDecimal,
    grossDecimal: raw.grossDecimal == null ? null : raw.grossDecimal,
    feeDecimal: raw.feeDecimal == null ? null : raw.feeDecimal,
    currency: raw.currency.toUpperCase(),
    fxRateDecimal: raw.fxRateDecimal == null ? null : raw.fxRateDecimal,
    fxDate: raw.fxDate == null ? null : raw.fxDate,
    fxSource: raw.fxSource == null ? null : raw.fxSource,
    note: raw.note == null ? null : raw.note,
    externalId: raw.externalId == null ? null : raw.externalId,
    supersedesId: supersedesId,
    createdAt: raw.createdAt,
  };
  return { ok: true, tx: tx };
}

 

function mktLedgerCreateState(opts) {
  const o = opts == null ? {} : opts;
  return {
    bases: o.bases != null && typeof o.bases === "object" ? o.bases : null,   
    posMap: Object.create(null),            
    posOrder: [],                           
    txById: Object.create(null),            
    effects: Object.create(null),           
    supersededBy: Object.create(null),      
    pendingById: Object.create(null),       
    realizedByPortfolio: Object.create(null), 
    txCountByPortfolio: Object.create(null),
    openCountByPortfolio: Object.create(null),
    pendingCountByPortfolio: Object.create(null),
    count: 0,
  };
}




function lfNeedFx(state, tx) {
  if (state.bases == null) return false;
  const base = state.bases[tx.portfolioId];
  return typeof base === "string" && tx.currency !== base;
}

function lfPosKey(pid, iid, ccy) { return pid + "\u0000" + iid + "\u0000" + ccy; }

function lfGetPos(state, pid, iid, ccy) {
  return state.posMap[lfPosKey(pid, iid, ccy)] || null;
}

 
function lfCreatePos(state, pid, iid, ccy) {
  if ((state.openCountByPortfolio[pid] || 0) >= LEDGER_POSITIONS_MAX) return null;
  const key = lfPosKey(pid, iid, ccy);
  const pos = { key: key, portfolioId: pid, instrumentId: iid, currency: ccy, qty: 0n, cost: 0n, costBase: 0n, order: state.posOrder.length };
  state.posMap[key] = pos;
  state.posOrder.push(key);
  return pos;
}




function lfBook(state, tx, d) {
  const pid = tx.portfolioId;
  if (d.touchPos) {
    let pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
    if (pos == null) {
      pos = lfCreatePos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "too-many-positions", txId: tx.id };
    }
    const newQty = pos.qty + d.qtyD;
    const newCost = pos.cost + d.costD;
    if (newQty < 0n) return { ok: false, code: "insufficient-position", detail: "quantity", txId: tx.id };
    if (newCost < 0n) return { ok: false, code: "invalid_data", detail: "negative-cost", txId: tx.id };
    const newCostBase = (pos.costBase == null || d.costBaseD == null) ? null : pos.costBase + d.costBaseD;
    const wasOpen = pos.qty > 0n || pos.cost !== 0n;
    pos.qty = newQty;
    pos.cost = newCost;
    pos.costBase = newCostBase;
    const nowOpen = pos.qty > 0n || pos.cost !== 0n;
    if (!wasOpen && nowOpen) state.openCountByPortfolio[pid] = (state.openCountByPortfolio[pid] || 0) + 1;
    if (wasOpen && !nowOpen) state.openCountByPortfolio[pid] = (state.openCountByPortfolio[pid] || 0) - 1;
  }
  let acc = state.realizedByPortfolio[pid];
  if (acc == null) { acc = { realized: 0n, realizedBase: 0n }; state.realizedByPortfolio[pid] = acc; }
  acc.realized += d.realizedD;
  acc.realizedBase = (acc.realizedBase == null || d.realizedBaseD == null) ? null : acc.realizedBase + d.realizedBaseD;
  state.effects[tx.id] = d;
  state.txById[tx.id] = tx;
  return { ok: true };
}




function mktLedgerApplyTx(state, tx) {
  if (state == null || tx == null || typeof tx !== "object" || tx.type == null) {
    return { ok: false, code: "invalid-input", detail: "tx" };
  }
  if (state.txById[tx.id] != null) return { ok: false, code: "invalid_data", detail: "duplicate-id", txId: tx.id };
  const pid = tx.portfolioId;
  if ((state.txCountByPortfolio[pid] || 0) >= LEDGER_TX_MAX_PER_PORTFOLIO) {
    return { ok: false, code: "invalid_data", detail: "too-many-transactions", txId: tx.id };
  }

  const signed = tx.type === "REVERSAL";   
  const fx = tx.fxRateDecimal == null ? null : pfAmt(tx.fxRateDecimal);   
  const qty = tx.quantityDecimal == null ? null : pfParse(tx.quantityDecimal, LEDGER_AMOUNT_DIGITS, signed);
  const price = tx.unitPriceDecimal == null
    ? null
    : (LEDGER_NAV_UNIT_PRICE_TYPES[tx.type] === true ? pfNav(tx.unitPriceDecimal) : pfAmt(tx.unitPriceDecimal));
  const gross = tx.grossDecimal == null ? null : pfParse(tx.grossDecimal, LEDGER_AMOUNT_DIGITS, signed);
  const fee = tx.feeDecimal == null ? 0n : pfParse(tx.feeDecimal, LEDGER_AMOUNT_DIGITS, signed);
  if ((tx.quantityDecimal != null && qty == null) || (tx.unitPriceDecimal != null && price == null)
    || (tx.grossDecimal != null && gross == null) || (tx.feeDecimal != null && fee == null)
    || (tx.fxRateDecimal != null && fx == null)) {
    return { ok: false, code: "invalid-input", detail: "decimal", txId: tx.id };
  }

   
  if (tx.status === "PENDING") {
    state.pendingById[tx.id] = true;
    state.pendingCountByPortfolio[pid] = (state.pendingCountByPortfolio[pid] || 0) + 1;
    state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
    state.count += 1;
    return lfBook(state, tx, { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n });
  }

   
  if (tx.type === "REVERSAL") {
    const orig = state.txById[tx.supersedesId];
    if (orig == null) return { ok: false, code: "invalid_data", detail: "supersedes-missing", txId: tx.id };
    if (state.supersededBy[orig.id] != null) {
      return { ok: false, code: "invalid_data", detail: "already-superseded", txId: tx.id };
    }
    if (orig.instrumentId !== tx.instrumentId || orig.currency !== tx.currency || orig.portfolioId !== tx.portfolioId) {
      return { ok: false, code: "invalid_data", detail: "mirror-mismatch", txId: tx.id };
    }
    const eff = state.effects[orig.id];
    const mv = mktLedgerReversalMirror(orig, eff);
    if (!mv.ok) return { ok: false, code: "invalid_data", detail: mv.detail, txId: tx.id };
    const badField =
      (mv.quantityDecimal !== (tx.quantityDecimal == null ? null : tx.quantityDecimal) ? "quantityDecimal" : null) ||
      (mv.grossDecimal !== (tx.grossDecimal == null ? null : tx.grossDecimal) ? "grossDecimal" : null) ||
      (mv.feeDecimal !== (tx.feeDecimal == null ? null : tx.feeDecimal) ? "feeDecimal" : null);
    if (badField != null) return { ok: false, code: "invalid_data", detail: "mirror-" + badField, txId: tx.id };
    const d = {
      touchPos: eff.qtyD !== 0n || eff.costD !== 0n,
      qtyD: -eff.qtyD,
      costD: -eff.costD,
      costBaseD: eff.costBaseD == null ? null : -eff.costBaseD,
      realizedD: -eff.realizedD,
      realizedBaseD: eff.realizedBaseD == null ? null : -eff.realizedBaseD,
    };
    const r = lfBook(state, tx, d);
    if (!r.ok) return r;
    state.supersededBy[orig.id] = tx.id;
    if (state.pendingById[orig.id]) { delete state.pendingById[orig.id]; state.pendingCountByPortfolio[pid] = (state.pendingCountByPortfolio[pid] || 0) - 1; }
    state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
    state.count += 1;
    return { ok: true };
  }

  let d = null;
  const nfx = lfNeedFx(state, tx);   
  switch (tx.type) {
    case "OPENING": {   
      d = { touchPos: true, qtyD: qty, costD: gross, costBaseD: !nfx ? gross : (fx == null ? null : pfMul(gross, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "BUY": {       
      const contrib = pfAdd(pfMul(qty, price), fee);
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SELL":
    case "REDEEM": {    
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null || pos.qty < qty) {
        return { ok: false, code: "insufficient-position", detail: "quantity", txId: tx.id };
      }
      const qtyBefore = pos.qty;
      const full = qty === qtyBefore;
      const allocated = full ? pos.cost : pfDivRound(pfMul(pos.cost, qty), qtyBefore);
      const proceeds = pfMul(qty, price);
      const realizedD = proceeds - fee - allocated;   
      let costBaseD = null;                           
      let realizedBaseD = null;
      if (!nfx) {                                     
        const allocatedBase = pos.costBase == null ? null : (full ? pos.costBase : pfDivRound(pfMul(pos.costBase, qty), qtyBefore));
        costBaseD = allocatedBase == null ? null : -allocatedBase;
        realizedBaseD = realizedD;
      } else if (fx != null && pos.costBase != null) {
        const allocatedBase = full ? pos.costBase : pfDivRound(pfMul(pos.costBase, qty), qtyBefore);
        costBaseD = -allocatedBase;
        realizedBaseD = pfAdd(pfMul(proceeds, fx), -pfAdd(pfMul(fee, fx), allocatedBase));
      }
      d = { touchPos: true, qtyD: -qty, costD: -allocated, costBaseD: costBaseD, realizedD: realizedD, realizedBaseD: realizedBaseD };
      break;
    }
    case "SUBSCRIBE": { 
      const net = gross - fee;
      if (net <= 0n) return { ok: false, code: "invalid-input", detail: "fee-exceeds-gross", txId: tx.id };
      const q = pfDivRound(net, price);
      if (q <= 0n) return { ok: false, code: "invalid_data", detail: "quantity-zero", txId: tx.id };
      const contrib = pfAdd(pfMul(q, price), fee);
      d = { touchPos: true, qtyD: q, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "DIVIDEND_CASH": {   
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: gross - fee, realizedBaseD: !nfx ? gross - fee : (fx == null ? null : pfMul(gross, fx) - pfMul(fee, fx)) };
      break;
    }
    case "DIVIDEND_REINVEST": {   
      const contrib = pfAdd(pfMul(qty, price), fee);
      d = { touchPos: true, qtyD: qty, costD: contrib, costBaseD: !nfx ? contrib : (fx == null ? null : pfMul(contrib, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "SPLIT": {   
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "no-position", txId: tx.id };
      const newQty = pfMul(pos.qty, qty);
      if (newQty === 0n && pos.cost !== 0n) {
        return { ok: false, code: "invalid_data", detail: "split-dust", txId: tx.id };   
      }
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: 0n, costBaseD: 0n, realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "ADJUST": {  
      const pos = lfGetPos(state, pid, tx.instrumentId, tx.currency);
      if (pos == null) return { ok: false, code: "invalid_data", detail: "no-position", txId: tx.id };
      const newQty = qty == null ? pos.qty : qty;
      const newCost = gross == null ? pos.cost : gross;
      if (newQty === 0n && newCost !== 0n) return { ok: false, code: "invalid_data", detail: "adjust-dust", txId: tx.id };
      const costD = newCost - pos.cost;
      d = { touchPos: true, qtyD: newQty - pos.qty, costD: costD, costBaseD: !nfx ? costD : (fx == null ? null : pfMul(costD, fx)), realizedD: 0n, realizedBaseD: 0n };
      break;
    }
    case "FEE": {     
      d = { touchPos: false, qtyD: 0n, costD: 0n, costBaseD: 0n, realizedD: -fee, realizedBaseD: !nfx ? -fee : (fx == null ? null : -pfMul(fee, fx)) };
      break;
    }
    default:
      return { ok: false, code: "unsupported", detail: "type", txId: tx.id };
  }
  const r = lfBook(state, tx, d);
  if (!r.ok) return r;
  state.txCountByPortfolio[pid] = (state.txCountByPortfolio[pid] || 0) + 1;
  state.count += 1;
  return { ok: true };
}



function mktLedgerReplay(transactions, opts) {
  const state = mktLedgerCreateState(opts);
  const list = Array.isArray(transactions) ? transactions : [];
  for (let i = 0; i < list.length; i++) {
    const v = mktLedgerValidateTx(list[i]);
    if (!v.ok) {
      return { ok: false, code: v.code, detail: v.detail, index: i, txId: v.txId == null ? null : v.txId };
    }
    const a = mktLedgerApplyTx(state, v.tx);
    if (!a.ok) {
      return { ok: false, code: a.code, detail: a.detail, index: i, txId: v.tx.id };
    }
  }
  return { ok: true, state: state, positions: mktLedgerPositions(state), realizedByTx: mktLedgerRealizedByTx(state), totals: mktLedgerTotals(state) };
}

 



function mktLedgerPositions(state, portfolioId) {
  const out = [];
  const order = state.posOrder;
  for (let i = 0; i < order.length; i++) {
    const pos = state.posMap[order[i]];
    if (pos == null) continue;
    if (portfolioId != null && pos.portfolioId !== portfolioId) continue;
    out.push({
      portfolioId: pos.portfolioId,
      instrumentId: pos.instrumentId,
      currency: pos.currency,
      qty: pos.qty,
      cost: pos.cost,
      costBase: pos.costBase,
      avgCost: pos.qty > 0n ? pfFormat(pfDivRound(pos.cost, pos.qty)) : null,
    });
  }
  return out;
}

function mktLedgerRealizedByTx(state) {
  const out = Object.create(null);
  const ids = Object.keys(state.effects);
  for (let i = 0; i < ids.length; i++) {
    const d = state.effects[ids[i]];
    out[ids[i]] = d.realizedD === 0n ? null : pfFormat(d.realizedD);
  }
  return out;
}

function mktLedgerTotals(state) {
  const out = Object.create(null);
  const pids = Object.keys(state.realizedByPortfolio);
  for (let i = 0; i < pids.length; i++) {
    const pid = pids[i];
    const acc = state.realizedByPortfolio[pid];
    let open = 0;
    for (let j = 0; j < state.posOrder.length; j++) {
      const pos = state.posMap[state.posOrder[j]];
      if (pos != null && pos.portfolioId === pid && (pos.qty > 0n || pos.cost !== 0n)) open += 1;
    }
    out[pid] = {
      realized: pfFormat(acc.realized),
      realizedBase: acc.realizedBase == null ? null : pfFormat(acc.realizedBase),
      transactions: state.txCountByPortfolio[pid] || 0,
      openPositions: open,
      pending: state.pendingCountByPortfolio[pid] || 0,
    };
  }
  return out;
}

 





function mktLedgerValuation(pos, priceDecimal, fxDecimal, baseCurrency) {
  const price = priceDecimal == null ? null : pfAmt(priceDecimal);
  let fx = null;
  if (fxDecimal != null) {
    fx = pfAmt(fxDecimal);
    if (fx != null && fx <= 0n) fx = null;   
  }
  const needFx = typeof baseCurrency === "string" && pos.currency != null && pos.currency !== baseCurrency;
  const qty = pos.qty;
  const cost = pos.cost;
  const costBase = pos.costBase;
  const marketValue = qty === 0n ? 0n : (price == null ? null : pfMul(qty, price));
  const unrealized = marketValue == null ? null : marketValue - cost;
  const baseMarketValue = marketValue == null ? null : (!needFx ? marketValue : (fx == null ? null : pfMul(marketValue, fx)));
  const baseUnrealized = baseMarketValue == null ? null : (costBase == null ? null : baseMarketValue - costBase);
  const missing = [];
  if (qty > 0n && price == null) missing.push("price");
  if ((qty > 0n || cost !== 0n) && (costBase == null || (needFx && fx == null))) missing.push("fx");   
  return {
    qty: pfFormat(qty),
    cost: pfFormat(cost),
    avgCost: qty > 0n ? pfFormat(pfDivRound(cost, qty)) : null,
    marketValue: marketValue == null ? null : pfFormat(marketValue),
    unrealized: unrealized == null ? null : pfFormat(unrealized),
    baseMarketValue: baseMarketValue == null ? null : pfFormat(baseMarketValue),
    baseUnrealized: baseUnrealized == null ? null : pfFormat(baseUnrealized),
    coverage: missing.length > 0 ? "partial" : "full",
    missing: missing,
  };
}

 




function mktLedgerReversalMirror(origTx, deltas) {
  if (origTx == null || origTx.type == null) return { ok: false, detail: "tx" };
  const qty = origTx.quantityDecimal == null ? null : pfAmt(origTx.quantityDecimal);
  const gross = origTx.grossDecimal == null ? null : pfAmt(origTx.grossDecimal);
  const feeRaw = origTx.feeDecimal == null ? null : pfAmt(origTx.feeDecimal);
  const negStr = (v) => (v == null || v === 0n ? null : pfFormat(-v));
  switch (origTx.type) {
    case "OPENING":
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: negStr(gross), feeDecimal: null };
    case "BUY":
    case "SELL":
    case "REDEEM":
    case "DIVIDEND_REINVEST": {
      const price = origTx.unitPriceDecimal == null
        ? null
        : (LEDGER_NAV_UNIT_PRICE_TYPES[origTx.type] === true ? pfNav(origTx.unitPriceDecimal) : pfAmt(origTx.unitPriceDecimal));
      if (qty == null || price == null) return { ok: false, detail: "mirror-fields" };
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: negStr(pfMul(qty, price)), feeDecimal: negStr(feeRaw) };
    }
    case "SUBSCRIBE": {
      if (gross == null) return { ok: false, detail: "mirror-fields" };
      if (origTx.status === "PENDING") {   
        return { ok: true, quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
      }
      const price = pfNav(origTx.unitPriceDecimal);
      if (price == null) return { ok: false, detail: "mirror-fields" };
      const q = pfDivRound(gross - (feeRaw == null ? 0n : feeRaw), price);   
      return { ok: true, quantityDecimal: negStr(q), grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
    }
    case "DIVIDEND_CASH":
      return { ok: true, quantityDecimal: null, grossDecimal: negStr(gross), feeDecimal: negStr(feeRaw) };
    case "SPLIT":
      return { ok: true, quantityDecimal: negStr(qty), grossDecimal: null, feeDecimal: null };
    case "FEE":
      return { ok: true, quantityDecimal: null, grossDecimal: null, feeDecimal: negStr(feeRaw) };
    case "ADJUST": {
      if (deltas == null) return { ok: false, detail: "mirror-needs-deltas" };
      return { ok: true, quantityDecimal: negStr(deltas.qtyD), grossDecimal: negStr(deltas.costD), feeDecimal: null };
    }
    case "REVERSAL": {
      if (deltas == null) return { ok: false, detail: "mirror-needs-deltas" };
      return {
        ok: true,
        quantityDecimal: negStr(deltas.qtyD),
        grossDecimal: negStr(deltas.costD),
        feeDecimal: negStr(deltas.realizedD),
      };
    }
    default:
      return { ok: false, detail: "type" };
  }
}

 
function mktLedgerEffectsOf(state, txId) {
  if (state == null || txId == null) return null;
  return state.effects[txId] == null ? null : state.effects[txId];
}



function mktLedgerConfirmPending(pendingTx, confirmed) {
  if (pendingTx == null || typeof pendingTx !== "object") return { ok: false, code: "invalid-input", detail: "tx" };
  if (pendingTx.status !== "PENDING" || (pendingTx.type !== "SUBSCRIBE" && pendingTx.type !== "REDEEM")) {
    return { ok: false, code: "invalid-input", detail: "status" };
  }
  const c = confirmed == null ? {} : confirmed;
  const cand = Object.assign({}, pendingTx, {
    status: "CONFIRMED",
    unitPriceDecimal: c.unitPriceDecimal == null ? null : c.unitPriceDecimal,
    feeDecimal: c.feeDecimal == null ? null : c.feeDecimal,
    effectiveDate: c.effectiveDate == null ? (pendingTx.effectiveDate == null ? pendingTx.tradeDate : pendingTx.effectiveDate) : c.effectiveDate,
    confirmedAt: c.confirmedAt == null ? pendingTx.confirmedAt : c.confirmedAt,
  });
  if (pendingTx.type === "SUBSCRIBE") cand.quantityDecimal = null;   
  if (pendingTx.type === "REDEEM") cand.grossDecimal = null;         
  return mktLedgerValidateTx(cand);
}

 









function mktLedgerNormalizeDoc(raw, prevRevision) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, quarantine: true, reason: "not-object" };
  }
  if (raw.schema !== LEDGER_SCHEMA_ID) return { ok: false, quarantine: true, reason: "schema" };
  if (raw.version !== LEDGER_SCHEMA_VERSION) return { ok: false, quarantine: true, reason: "version" };
  if (typeof raw.revision !== "number" || !Number.isSafeInteger(raw.revision) || raw.revision < 0) {
    return { ok: false, quarantine: true, reason: "revision" };
  }
  if (prevRevision != null && raw.revision < prevRevision) {
    return { ok: false, quarantine: true, reason: "revision-monotonic" };
  }
  if (!Array.isArray(raw.portfolios)) return { ok: false, quarantine: true, reason: "portfolios" };
  if (raw.portfolios.length > LEDGER_PORTFOLIOS_MAX) {
    return { ok: false, quarantine: true, reason: "too-many-portfolios" };
  }
  if (!Array.isArray(raw.transactions)) return { ok: false, quarantine: true, reason: "transactions" };

  const portfolios = [];
  const pidSeen = Object.create(null);
  for (let i = 0; i < raw.portfolios.length; i++) {
    const p = raw.portfolios[i];
    if (p == null || typeof p !== "object" || Array.isArray(p)) {
      return { ok: false, quarantine: true, reason: "portfolio-shape" };
    }
    if (!lfIsId(p.id)) return { ok: false, quarantine: true, reason: "portfolio-field:id@" + i };
    if (pidSeen[p.id]) return { ok: false, quarantine: true, reason: "duplicate-portfolio" };
    pidSeen[p.id] = true;
    if (!lfIsShortStr(p.name, 24)) return { ok: false, quarantine: true, reason: "portfolio-field:name@" + i };
    if (!lfIsCurrency(p.baseCurrency)) return { ok: false, quarantine: true, reason: "portfolio-field:baseCurrency@" + i };
    if (!lfIsTimestamp(p.createdAt)) return { ok: false, quarantine: true, reason: "portfolio-field:createdAt@" + i };
    if (p.costingMethod !== "WAC") return { ok: false, quarantine: true, reason: "unsupported-costing" };
    const np = {
      id: p.id, name: p.name, baseCurrency: p.baseCurrency.toUpperCase(),
      createdAt: p.createdAt, costingMethod: p.costingMethod,
    };
    lfKeepUnknown(np, p, LEDGER_PORTFOLIO_FIELDS);
    portfolios.push(np);
  }

  const transactions = [];
  const idSeen = Object.create(null);
  const perPortfolio = Object.create(null);
  for (let i = 0; i < raw.transactions.length; i++) {
    const v = mktLedgerValidateTx(raw.transactions[i]);
    if (!v.ok) return { ok: false, quarantine: true, reason: "transaction@" + i + ":" + v.code + ":" + v.detail };
    if (idSeen[v.tx.id]) return { ok: false, quarantine: true, reason: "duplicate-transaction" };
    idSeen[v.tx.id] = true;
    if (!pidSeen[v.tx.portfolioId]) return { ok: false, quarantine: true, reason: "orphan-transaction" };
    perPortfolio[v.tx.portfolioId] = (perPortfolio[v.tx.portfolioId] || 0) + 1;
    if (perPortfolio[v.tx.portfolioId] > LEDGER_TX_MAX_PER_PORTFOLIO) {
      return { ok: false, quarantine: true, reason: "too-many-transactions" };
    }
    const nt = Object.assign({}, v.tx);
    lfKeepUnknown(nt, raw.transactions[i], LEDGER_TX_FIELDS);
    transactions.push(nt);
  }

  const doc = { schema: LEDGER_SCHEMA_ID, version: LEDGER_SCHEMA_VERSION, revision: raw.revision, portfolios: portfolios, transactions: transactions };
  lfKeepUnknown(doc, raw, Object.assign(Object.create(null), {
    schema: true, version: true, revision: true, portfolios: true, transactions: true,
  }));
  return { ok: true, doc: doc, counts: { portfolios: portfolios.length, transactions: transactions.length, perPortfolio: perPortfolio } };
}





function lfKeepUnknown(norm, raw, known) {
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (mktIsOwn(known, k) == null && mktIsOwn(norm, k) == null) norm[k] = raw[k];
  }
}

 




function mktLedgerPreviewImport(existingIds, incoming) {
  const seen = Object.create(null);
  if (Array.isArray(existingIds)) {
    for (let i = 0; i < existingIds.length; i++) seen[existingIds[i]] = true;
  }
  const list = Array.isArray(incoming) ? incoming : [];
  const duplicates = [];
  const rejected = [];
  const accepted = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const id = raw != null && typeof raw === "object" && typeof raw.id === "string" ? raw.id : null;
    if (id != null && seen[id]) {
      duplicates.push({ index: i, id: id });
      continue;
    }
    const v = mktLedgerValidateTx(raw);
    if (!v.ok) {
      rejected.push({ index: i, id: id, reason: v.code + ":" + v.detail });
      continue;
    }
    if (id != null) seen[id] = true;
    accepted.push(v.tx);
  }
  return {
    valid: duplicates.length === 0 && rejected.length === 0,
    duplicates: duplicates,
    rejected: rejected,
    accepted: accepted,
    counts: { total: list.length, accepted: accepted.length, rejected: rejected.length, duplicates: duplicates.length },
  };
}

 
function mktLedgerImportSort(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  const idx = list.map(function (t, i) { return [t, i]; });
  idx.sort(function (a, b) {
    const ca = String(a[0] && a[0].createdAt != null ? a[0].createdAt : "");
    const cb = String(b[0] && b[0].createdAt != null ? b[0].createdAt : "");
    if (ca < cb) return -1;
    if (ca > cb) return 1;
    return a[1] - b[1];
  });
  return idx.map(function (p) { return p[0]; });
}





function mktLedgerParseCsv(text) {
  if (typeof text !== "string") return { rows: [] };
  const s = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let cell = "";
  let inQ = false;
  let justClosed = false;   
  let quoteRow = 0;
  let quoteCol = 0;
  let dirty = false;
  const fail = (r1, col, reason) => ({ rows: [], error: { row: r1, col: col, reason: reason } });
  const closeRow = (r1) => {
    row.push(cell);
    cell = "";
    if (rows.length === 0) { rows.push(row); row = []; return; }
    if (row.length === 1 && row[0] === "") { row = []; return fail(r1, 0, "empty-row"); }
    if (row.length !== rows[0].length) { const c = row.length; row = []; return fail(r1, c, "column-count"); }
    if (row.join("\u0000") === rows[0].join("\u0000")) { row = []; return fail(r1, 0, "duplicate-header"); }
    rows.push(row);
    row = [];
    dirty = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    const row1 = rows.length + 1;
    if (inQ) {
      if (c === "\"") {
        if (s.charAt(i + 1) === "\"") { cell += "\""; i += 1; } else { inQ = false; justClosed = true; }
      } else {
        cell += c;
      }
      continue;
    }
    if (justClosed) {
      if (c !== "," && c !== "\n" && c !== "\r") return fail(row1, row.length, "quote-after-close");
      justClosed = false;   
    }
    if (c === "\"") {
      if (cell !== "") return fail(row1, row.length, "quote-after-text");
      inQ = true;
      quoteRow = row1;
      quoteCol = row.length;
      dirty = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
      dirty = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s.charAt(i + 1) === "\n") i += 1;
      const r = closeRow(row1);
      if (r && r.error) return r;
    } else {
      cell += c;
      dirty = true;
    }
  }
  if (inQ) return fail(quoteRow, quoteCol, "unclosed-quote");
  if (dirty || row.length > 0) {
    row.push(cell);   
    if (rows.length > 0) {
      if (row.length !== rows[0].length) return fail(rows.length + 1, row.length, "column-count");   
      if (row.join("\u0000") === rows[0].join("\u0000")) return fail(rows.length + 1, 0, "duplicate-header");
    }
    rows.push(row);
  }
  return { rows: rows };
}




function lfCsvCellDangerous(c) {
  if (c.length === 0) return false;
  const ch = c.charAt(0);
  if (ch === "=" || ch === "+" || ch === "@" || ch === "\t") return true;
  if (ch === "-" && !/^-?(0|[1-9]\d*)(\.\d{1,8})?$/.test(c)) return true;
  let k = 0;
  while (k < c.length && (c.charAt(k) === " " || c.charAt(k) === "\t")) k += 1;
  if (k > 0 && k < c.length) {
    const t = c.charAt(k);
    if (t === "=" || t === "+" || t === "@") return true;
  }
  return false;
}



function mktLedgerSanitizeCsvRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const sanitized = [];
  const out = list.map(function (row, ri) {
    return (Array.isArray(row) ? row : [row]).map(function (cell, ci) {
      const c = cell == null ? "" : String(cell);
      if (c.length === 0) return c;
      if (lfCsvCellDangerous(c)) {
        sanitized.push({ row: ri, col: ci });
        return "'" + c;
      }
      return c;
    });
  });
  return { rows: out, sanitized: sanitized, count: sanitized.length };
}



"use strict";

 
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
  if (a === 100 && b >= 64 && b <= 127) return false;           
  if (a === 169 && b === 254) return false;                     
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        
  if (a === 198 && b === 51 && c === 100) return false;         
  if (a === 203 && b === 0 && c === 113) return false;          
  if (a >= 224) return false;                                   
  return true;
}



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




function mktIsFakeIpV4(addr) {
  const v4 = mktIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   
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








"use strict";

const mktHttps = require("node:https");
const mktDns = require("node:dns");
const mktNet = require("node:net");
const mktTls = require("node:tls");

function mktNetIsIP(s) { return mktNet.isIP(s); }
function mktDnsLookup(host, opts, cb) { return mktDns.lookup(host, opts, cb); }



function mktConnectViaProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = mktNet.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, sock) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { socket.destroy(); } catch (e) {   } reject(err); return; }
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

 
function mktHttpsRequest(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) {   }
      }
    };
    try {
      const u = new URL(urlStr);
      const headers = Object.assign({}, reqOpts.headers);
      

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
        agent: false,   
      };
      const issue = (createConnection) => {
        if (createConnection) {
          
          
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
            abort: () => { try { res.destroy(); } catch (e) {   } },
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
          onAbort = () => { try { req.destroy(mktErr("cancelled")); } catch (e) {   } };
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

 
function mktReadBody(res, limitBytes, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) {   }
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

 
function mktParseRetryAfterMs(value, nowMs) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^\d{1,6}$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isFinite(t)) return Math.max(0, t - (nowMs == null ? Date.now() : nowMs));
  return null;
}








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
      if (abortCurrent) { try { abortCurrent(); } catch (e) {   } abortCurrent = null; }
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
            if (abortCurrent) { try { abortCurrent(); } catch (e) {   } abortCurrent = null; }
            const loc = res.headers && (res.headers.location != null ? res.headers.location : null);
            if (!loc) throw mktErr("http", "redirect without location", { httpStatus: status });
            if (hop === maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
            const locRaw = String(loc);
            const locProblem = mktRawUrlProblem(locRaw);
            if (locProblem) throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:" + locProblem });
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:bad-location" }); }
             
            if (status === 303 || ((status === 301 || status === 302) && hopMethod === "POST")) {
              hopMethod = "GET";
              hopBody = null;
            }
            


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


"use strict";



let mktGbkDecoder;   
function mktDecodeGbk(buf) {
  if (buf == null) return "";
  if (mktGbkDecoder === undefined) {
    try { mktGbkDecoder = new TextDecoder("gbk"); } catch (e) { mktGbkDecoder = null; }
  }
  if (mktGbkDecoder) {
    try { return mktGbkDecoder.decode(buf); } catch (e) {   }
  }
  return Buffer.from(buf).toString("latin1");
}

 
function mktParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}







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

 
function provStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}

 
function provParseBj(datePart, timePart) {
  const d = String(datePart == null ? "" : datePart).trim().replace(/\//g, "-");
  const t = String(timePart == null ? "" : timePart).trim();
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const mt = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!md || !mt) return null;
  return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]), Number(mt[1]) - 8, Number(mt[2]), Number(mt[3] || 0));
}

 
function provParseBjCompact(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) - 8, Number(m[5]), Number(m[6]));
}

 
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



function provCheckOhlcSeries(bars, nowMs) {
  if (!bars.length) return null;
  return provCheckTimestamp(bars[bars.length - 1].timestamp, nowMs, MKT_LIMITS.intradaySeriesMaxAgeMs);
}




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
    if (new Date(ts).toISOString().slice(0, 10) !== m[1] + "-" + m[2] + "-" + m[3]) continue;   
    if (seen[ts]) continue;
    seen[ts] = true;
    const vol = provNum(c[5]);
    
    out.push({ timestamp: ts, open, high, low, close, volume: vol == null || vol < 0 ? null : vol * volumeScale, adjustment: "none", interval: "1d", session: "regular" });
  }
  out.sort((a, b) => a.timestamp - b.timestamp);
  return out;
}

 
function provPoint(o) {
  const p = o == null ? {} : o;
  const ts = provNum(p.timestamp);
  return {
    timestamp: ts == null ? null : Math.floor(ts),
    price: provNum(p.price),
    volume: provNum(p.volume),
  };
}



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

 
function provDecode(buf, call) {
  const t = call && call.transport;
  if (t && typeof t.decodeGbk === "function") return t.decodeGbk(buf);
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

function provDecodeUtf8(buf) {
  return buf == null ? "" : Buffer.from(buf).toString("utf8");
}

 
function provParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + "（长度 " + String(text == null ? 0 : text.length) + "）");
  }
}

 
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



















"use strict";

 
const MKT_PROVIDER_DEFAULTS = {
  sina: true, tencent: true, eastmoney: true,
  coingecko: true, coinbase: true, frankfurter: true, ustreasury: true, fred: true, "fednews": true, "builtin-calendar": true,
  tickflow: false, finnhub: false, jin10: false, hithink: false,
  

  tiantian: true, "eastmoney-data": true,
  "sina-boards": true,
   
  "eastmoney-emdatah5": true,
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
   
  {
    id: "tiantian", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S1/provider-reviews/tiantian-fund-review.md（2026-12-16）：东财系法律声明有「程序不得干扰/不合理负载＋版权禁转载＋行情再传播需交易所书面同意」三条硬约束但无禁查明文；fund.eastmoney.com / fundf10.eastmoney.com 无 robots 禁抓（F10 族 robots 事实允许）；天天系条款为免责性质（数据仅供参考、无反爬条款）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-1-nav-latest-jjjz.txt（jjjz_000001.html 200：HTML 净值表含净值日期/单位净值/累计净值/日增长率）+ sp-3-fundsearch-api.txt（fundsuggest FundSearchAPI.ashx 200：纯 JSON 信封 ErrCode/Datas，CODE/NAME/CATEGORY/JP 直接可取，无回调包装）+ sp-5-profile.txt（档案页 200：18 张表，内嵌 top10 持仓表与管理人/成立日/类型区块）+ smoke-result.json / smoke-report.md（2026-12-16 受控冒烟：6 请求、间隔 ≥5.2s、诚实 UA、零拦截）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-2-nav-history-p2.txt + sp-4-holdings-jjcc.txt（2026-12-16）：F10DataApi.aspx 301→404、FundArchivesDatas.aspx 404——F10 系 aspx 文本接口已下线", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S2/wire-samples2/sp-9-*.txt（2026-12-16 P2 探测）：api.fund.eastmoney.com/f10/lsjz 带 Referer fundf10 ErrCode=0——信封 {Data.LSJZList[], TotalCount, PageIndex, PageSize} 经典 offset 分页，14 字段（FSRQ/DWJZ/LJJZ/JZZZL/SGZT/SHZT/FHFC…）；fund.nav.history 替代端点打通（Referer 是技术要求如实记录，非许可）；SP-11 复核：档案页静态 HTML 无内嵌持仓表（与 SP-5 初读矛盾如实记录），jjcc 已死——fund.holdings 维持无端点", date: "2026-12-16" },
      { kind: "spec", ref: "上游 pinned 425bc79 fundHistory.ts（lsjz 分页端点）/fundPosition.ts（FundArchivesDatas jjcc）/fund-info-panel services.ts（档案页）——接口形态证据，不是许可证据", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；登记为 APPROVED + 默认关闭；冒烟通过前不路由不发请求。fundgz 估值端点无公开条款且逐码形态违反批量前置（契约 LK-11），BLOCKED 不接", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有冒烟通过的四族：fund.nav.latest（D-e2e 实证 jjjz 页静态表已下线——换基 api.fund f10/lsjz 首页取最新观察日行，与 history 同端点同门）、fund.search（fundsuggest 纯 JSON）、fund.profile（档案页受限结构提取；D-e2e 实证页面 A/B 变体轮换——parse 失败重试一次，持续命中劣化变体时如实 parse）、fund.nav.history（api.fund f10/lsjz 带 Referer fundf10，JSON 信封分页）", "F10DataApi/FundArchivesDatas aspx 端点已下线不接；fundgz.1234567.com.cn 不接；push2 域不接；fundmobapi（App 身份参数）不接；FundGuZhi/GetFundGZList 匿名 ErrCode=4（SP-10）——fund.estimate 仍无批量端点不登记（契约 LK-11 前置）", "fund.ranking / fund.holdings 无可用端点不声明（SP-11 复核：档案页持仓表为 JS 注入非静态）", "缓存从严：不持久化行情原文；HTML 提取只经审查的受限结构"],
    maintainerNeeds: ["归档东财法律声明原文并回填 evidence", "fund.holdings 档案页内嵌表的报告期语义核验", "历史净值替代形态（jjjz 分页或 api.fund 带 Referer）另审"],
  },
  {
    id: "sina-boards", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S2/wire-samples2/sp-7-*.txt（2026-12-16 P2 探测）：vip.stock.finance.sina.com.cn robots.txt 404（https/http 双查）——无禁抓规则声明；sina 主源既有「不扩大抓取面」条件以独立源行绕开冲突（板块族端点单独准入）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S2/wire-samples2/sp-7-*.txt（newFLJK.php 行业列表：GBK、S_Finance_bankuai_ 对象、25+ 行业 node id）+ sp-8-*.txt（Market_Center.getHQNodeData 成分：GBK JSON 数组 15 行 × 20 字段 symbol/code/name/trade/changepercent/mktcap/nmc/turnoverratio）；全程零封禁", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权全做）：没有供应方书面许可；独立源行登记（不复用 sina 主源条件面）；默认关闭；端点面只有 sector.list / sector.members（行业族，newFLJK + getHQNodeData）；GBK 解码；概念/地区族未探测不接；sector.flow 不接（push2 域）", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有行业板块列表与成分（newFLJK.php / Market_Center.getHQNodeData）；概念与地区族未冒烟不接；资金流不接（push2 域禁抓）", "GBK 解码有界；成分分页按 node+page", "缓存从严：开市 TTL，不持久化原文"],
    maintainerNeeds: ["概念/地区族探测后另审", "归档新浪条款原文"],
  },
  {
    id: "eastmoney-data", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence run-001/S1/provider-reviews/eastmoney-data-review.md（2026-12-16）：push2.eastmoney.com robots 全站 Disallow（实取）→ sector/flow/breadth/instrument.flow 五能力 BLOCKED 不接；datacenter-web.eastmoney.com 无 robots 禁抓，disclosure 五子列表（lhb/dazong/rzrq/gaoguan/xingu）TERMS-SILENT（法定披露公开属性强、接口无许可）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence run-001/S1/wire-samples/sp-6-lhb.txt（RPT_DAILYBILLBOARD_DETAILSNEW 200：85 行、TRADE_DATE+38 字段）+ sp-6-dazong.txt（大宗 PASS；不带 filter 返回 68.7 万行全量——生产必须带日期 filter）+ sp-6-rzrq.txt / sp-6-gaoguan.txt / sp-6-xingu.txt（HTTP 200 + success:false code:9501 报表名无效——三个子列表不接）+ smoke-result.json（2026-12-16 受控冒烟：5 请求、零拦截；健康判断必须看 success 字段）", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；仅 disclosure.list 一个能力可推进（zengfa/peigu/report 三子列表形态 UNKNOWN，冒烟核实后才可声明）；默认关闭；冒烟若遇验证码/签名 → 立即降级 BLOCKED 并留证", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有 disclosure.list 且仅 lhb / dazong 两个子列表冒烟通过；rzrq/gaoguan/xingu reportName 无效不接，zengfa/peigu/report 形态未核实不接", "sector.list/members/flow、market.breadth、instrument.flow 一律 BLOCKED（push2 robots 禁抓）", "datacenter API 健康判断必须看 success 字段（HTTP 200 + 业务错是常态形态）；请求必须带日期 filter（不带的端点返回全量）", "缓存从严：按交易日 TTL，不持久化原文"],
    maintainerNeeds: ["rzrq/gaoguan/xingu 正确 reportName 另证", "zengfa/peigu/report 形态核实", "归档东财法律声明原文"],
  },
   
  {
    id: "eastmoney-emdatah5", admission: "APPROVED", approvedAt: "2026-12-16", updatedAt: "2026-12-16",
    evidence: [
      { kind: "terms-review", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-robots.txt（2026-12-16 P3 探测）：emdatah5.eastmoney.com/robots.txt 404——无 robots 文件、无禁抓声明（如实记「无 robots（404）」，不是许可）；东财系法律声明硬约束与 eastmoney-data 行同审查结论（程序不干扰/版权禁转载，本源只读数字快照不转载文本）", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-updown.txt（2026-12-16）：GET /dc/NXFXB/GetUpDownData 200（112ms、159B、text/html 包 JSON 数组）——真涨跌家数 time/up/down（1416/3698）+ t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失，run-001/S0/upstream-src/dc-nxfxb-index.tsx 不渲染它们）→ 不冒充涨跌停家数", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-hottheme.txt（2026-12-16）：GET /dc/NXFXB/GetHotTheme 200（96ms）——Data 行 CategoryCode/CategoryName/CZDF/SecurityCode/SecurityName/SZDF 六字段经上游渲染代码 dc-nxfxb-index.tsx 确证；TableName/TotalPage 等信封字段不透传", date: "2026-12-16" },
      { kind: "smoke", ref: "goal-evidence leekfund-v2-20261216/run-002/S3/wire-samples3/p3-result.json（2026-12-16 受控冒烟：全程零拦截、诚实 UA）", date: "2026-12-16" },
      { kind: "decision", note: "维护者决定（goal 授权执行）：没有供应方书面许可；登记为 APPROVED + 默认关闭；端点面只有冒烟通过的两端点（GetUpDownData / GetHotTheme），不扩抓取面；上游无分页参数证据不猜页参；涨跌停字段语义未解前 LF-066（涨跌停家数）维持 BLOCKED", date: "2026-12-16" },
    
      { kind: "decision", note: "2026-12-16 维护者决定：默认改为开启——新安装开总开关即可用；用户仍可在设置的数据源中心逐源关闭", date: "2026-12-16" },],
    conditions: ["默认开启（2026-12-16 维护者决定）：设置的数据源中心可逐源关闭", "端点面只有 GetUpDownData 与 GetHotTheme 两个冒烟通过的端点", "响应体 text/html 包 JSON：按内容解析、Content-Type 不校验；up/down/CZDF 等数值白名单 fail-closed", "flat/limitUp/limitDown/amountTotal 无语义依据恒 null（t/tn/b/rn*/rp* 字段语义未解）；涨跌停家数语义核实前不得冒充", "缓存从严：内存 TTL（广度 60s/热点主题 300s），不持久化原文"],
    maintainerNeeds: ["GetUpDownData t/tn/b/rn*/rp* 字段语义另证（LF-066 解锁前提）", "GetHotTheme 分页参数证据（TotalPage>1 时是否可翻页）", "归档东财法律声明原文"],
  },
];

 
const PROV_DEFAULT_PRIORITY = {
  "builtin-calendar": 1, sina: 1,
  tencent: 2, ustreasury: 2, coinbase: 3, coingecko: 3, fred: 3,
  fednews: 8, frankfurter: 8, tickflow: 7, finnhub: 8,
  eastmoney: 10, jin10: 9, bls: 11, twelvedata: 9, hithink: 9,
  tiantian: 8, "eastmoney-data": 8,
  "sina-boards": 2,
  "eastmoney-emdatah5": 5,   
};






function mktBuildRegistry(opts) {
  const o = opts == null ? {} : opts;
  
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
     
    tiantian: mktTiantianFundCreate,
    "eastmoney-data": mktEastmoneyDataCreate,
     
    "sina-boards": mktSinaBoardsCreate,
     
    "eastmoney-emdatah5": mktEmdatah5Create,
  };
  const providers = [];
  for (const rec of table) {
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.admission !== "APPROVED") continue;               
    const cfg = mktIsOwn(providersCfg, rec.id);
    if (!cfg || cfg.enabled !== true) continue;               
    const factory = mktIsOwn(factories, rec.id);
    if (typeof factory !== "function") continue;
    let adapter = null;
    

    try { adapter = factory(instruments, { hasCredential: (pid) => Boolean(credentialGet && credentialGet(pid)) }); } catch (e) { adapter = null; }
    if (!adapter || adapter.id !== rec.id) continue;
    const mode = mktCredentialMode(rec.id, adapter.manifest);
    if (mode === "required" && (!(credentialGet && credentialGet(rec.id)))) continue;   
    providers.push(adapter);
  }
  providers.sort((a, b) => {
    const pa = a.manifest && a.manifest.priority != null ? a.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, a.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, a.id));
    const pb = b.manifest && b.manifest.priority != null ? b.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, b.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, b.id));
    if (pa !== pb) return pa - pb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;           
  });
  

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

 
function provCapabilityHasAny(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability && Array.isArray(c.instrumentIds) && c.instrumentIds.length) return true;
  }
  return false;
}















"use strict";

const PROV_SINA_REFERER = "https://finance.sina.com.cn";
const PROV_SINA_BATCH_MAX = 8;       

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
    open: provNum(f[8]),                            
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,                                   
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
    open: null,                                     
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
    volume: null,                                   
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
    if (s.indexOf("hf_") === 0) intradayIds.push(ins.id);   
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.sina ? ins.providerSymbols.sina : null;
  }
   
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
        if (!id) continue;                      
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
      if (last && ts === last.timestamp) { last.price = price; continue; }   
      points.push({ timestamp: ts, price, volume: null });   
    }
    if (!points.length) throw mktErr("parse", "sina intraday: no usable rows");
    

    const bad = provCheckIntradaySeries(points, call.now, null);
    if (bad) throw bad;
    const want = request.params && request.params.points != null ? request.params.points : 240;
    return { points: points.slice(-want), providerTimestamp: points[points.length - 1].timestamp, warnings: [] };
  }

   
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
    const bad = provCheckOhlcSeries(bars, call.now);   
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
















"use strict";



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
    volume: provNum(f[6]),                          
    providerTimestamp: ts,
  });
}

 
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



function mktTencentParseWh(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  if (f.length < 22) return null;
  if (String(f[2] == null ? "" : f[2]) !== String(sym == null ? "" : sym).slice(2)) return null;   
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
   
  const ohlcIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) ohlcIds.push(id);
  }

  

  const minuteIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) minuteIds.push(id);
  }
   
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
      if (raw.indexOf("none_match") >= 0) continue;   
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
      if (!raw) continue;                            
      const q = mktTencentParseRow(raw, symbols[i], ids[i], call.now);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "tencent batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

   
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

     
    if (range === "4h" || range === "1d") {
      if (deep4h.indexOf(id) >= 0) {
        let m5 = null;
        try {
          const kres = await call.transport.fetch("https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=" + encodeURIComponent(sym) + ",m5,,320,1", {
            method: "GET", limitBytes: 1024 * 1024,
          }, call);
          m5 = provParseJson(provDecodeUtf8(kres.bytes), "腾讯五分钟线 JSON 解析失败");
        } catch (e) { m5 = null; }   
        if (m5) {
          const arr = m5 && m5.data && mktIsOwn(m5.data, sym) && Array.isArray(m5.data[sym].m5) ? m5.data[sym].m5 : [];
          for (const k of arr) {
            const iso = String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00");
            const ts = Date.parse(iso);
            if (!Number.isFinite(ts)) continue;
            points.push({ timestamp: ts, price: provNum(k[2]), volume: provNum(k[5]) });   
          }
          points.sort((a, b) => a.timestamp - b.timestamp);
           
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
    



    const out = points.slice(-want);
    const bad = provCheckIntradaySeries(points, call.now, range === "1h" ? MKT_LIMITS.intradayMaxAgeMs : MKT_LIMITS.intradayDepthSpanMs, want);
    if (bad) throw bad;
    return { points: out, providerTimestamp: points[points.length - 1].timestamp, warnings };
  }

   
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
    const key = node && Array.isArray(mktIsOwn(node, "day")) ? "day" : null;   
    if (!key) throw mktErr("unavailable", "tencent kline: empty series", { detail: "empty-series" });
    const scale = /^(sh|sz)/.test(sym) ? 100 : 1;   
    const bars = provBars(node[key], (r) => (Array.isArray(r) ? [r[0], r[1], r[3], r[4], r[2], r[5]] : null), scale);
    if (!bars.length) throw mktErr("unavailable", "tencent kline: no usable rows", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   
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
     
    const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : "";
    if (cur !== "" && !PROV_EM_CURSOR_RE.test(cur)) {
      throw mktErr("invalid_data", "eastmoney: bad cursor", { detail: "bad-cursor" });
    }
    const nowMs = call.now != null ? call.now : Date.now();
    const pageSize = request.params && request.params.limit != null ? request.params.limit : 20;   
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
        url: null,                       
        importance: null,                
        tags: [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    const nextCursor = body.data.sortEnd != null ? String(body.data.sortEnd) : null;
    return {
      items,
      cursor: nextCursor,
      hasMore: items.length >= pageSize && nextCursor != null && nextCursor !== "",   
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










"use strict";

const PROV_JIN10_REQUIRED_TOOLS = ["get_quote", "get_kline", "list_calendar", "list_flash", "search_flash"];

 
function provIsQuotaText(msg) {
  return /上限|额度|调用次数/.test(String(msg == null ? "" : msg));
}

 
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
    } catch (e) {   }
  }
  throw mktErr("parse", "jin10 SSE 响应中没有可解析的 JSON-RPC 消息");
}

 
function provRpcFromBytes(bytes) {
  const text = bytes == null ? "" : Buffer.from(bytes).toString("utf8");
  if (text.trimStart().slice(0, 1) === "{") return provParseJson(text, "jin10 响应 JSON 解析失败");
  return provSseExtract(text);
}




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
      if (s !== e.message) { try { e.message = s; } catch (err) {   } }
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
         
        try { await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, call); } catch (e) {   }
        ready = true;
      })().catch((e) => { reset(); throw e; });
    }
    try { await connecting; connecting = null; } catch (e) { connecting = null; throw e; }
  }

   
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
      reset();   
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
     
    isReady() { return ready && toolsChecked; },
  };
}

 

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
    admission: "APPROVED",    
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
      previousClose: null,            
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  

  function toPoints(d) {
    const rows = d && Array.isArray(d.klines) ? d.klines : [];
    if (!rows.length) throw mktErr("unavailable", "jin10 kline: empty", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      const o = r == null ? {} : r;
      let ts = provNum(o.time);
      if (ts != null && ts < 1e12) ts = ts * 1000;   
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
      const affectTxt = o.affect_txt == null ? null : String(o.affect_txt);   
      const affect = affectTxt === "利多" || affectTxt === "利好" ? "bullish"
        : (affectTxt === "利空" ? "bearish" : null);
      events.push({
        id: "jin10:" + provStableHash(pubTime + "|" + title),   
        sourceId: "jin10",
        scheduledAt: ts,
        timezone: "Asia/Shanghai",
        title,
        importance: star != null && star >= 1 && star <= 5 ? star : null,   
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
        publishedAt: ts,               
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
       
      if (e && typeof e.message === "string") {
        const key = String(call.credential || "");
        if (key && e.message.indexOf(key) >= 0) {
          try { e.message = e.message.split(key).join("sk-\u2026"); } catch (err) {   }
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
           
          timeCursor = Math.floor(collected[0].timestamp / 1000) - 1;
        }
        const points = collected.slice(-want);
        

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

















"use strict";

const PROV_CG_API = "https://api.coingecko.com/api/v3";
const PROV_CG_BATCH_MAX = 32;            
const PROV_CG_BODY_BYTES = 1024 * 1024;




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
  const byId = Object.create(null);       
  const idByCoin = Object.create(null);   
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
      open: null,                       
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
     
    const bad = provCheckIntradaySeries(windowed, call.now, spanMs, null);
    if (bad) throw bad;
    return { points: windowed, providerTimestamp: windowed[windowed.length - 1].timestamp, warnings: ["market-chart-points"] };
  }

  


  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const cid = symbolFor(id);
    if (!cid) throw mktErr("unsupported", "coingecko: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const body = await cgGetJson("/coins/" + encodeURIComponent(cid) + "/ohlc?vs_currency=usd&days=30", "chart.ohlc", call);
    if (!Array.isArray(body)) provCgBodyErr(body, call);
     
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
    const bad = provCheckOhlcSeries(bars, call.now);   
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["ohlc-aggregated-from-4h"] };
  }

   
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
    priority: PROV_DEFAULT_PRIORITY.coingecko,   
    attribution: "Data provided by CoinGecko",
    admission: "APPROVED",                        
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "quote.batch", instrumentIds: allIds.slice(), quality: "live", limits: { batchMax: PROV_CG_BATCH_MAX, maxBodyBytes: PROV_CG_BODY_BYTES } },
      { capability: "chart.intraday", instrumentIds: allIds.slice(), quality: "live", limits: { maxBodyBytes: PROV_CG_BODY_BYTES, ranges: ["1h", "4h", "1d"] } },
      { capability: "chart.ohlc", instrumentIds: allIds.slice(), quality: "live", limits: { maxBars: 31, maxBodyBytes: PROV_CG_BODY_BYTES } },   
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











"use strict";

const PROV_CB_API = "https://api.exchange.coinbase.com";
const PROV_CB_CANDLE_MAX = 300;          
const PROV_CB_BODY_BYTES = 1024 * 1024;

function mktCoinbaseCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);       
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.coinbase) continue;
    const pid = String(ins.providerSymbols.coinbase);
    if (!/^[A-Za-z0-9.\-]+-USD$/.test(pid)) continue;   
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
     
    let ts = res.headers && res.headers.date != null ? Date.parse(String(res.headers.date)) : NaN;
    ts = Number.isFinite(ts) ? ts : null;
    const bad = provCheckTimestamp(ts, call.now, MKT_LIMITS.quoteMaxAgeMs);   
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
      previousClose: null,             
      volume: provNum(body.volume),
      providerTimestamp: ts,
    });
    return { quote: q, providerTimestamp: ts, warnings: ["24h-rolling-stats"] };
  }

  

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
    const bad = provCheckOhlcSeries(bars, call.now);   
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };   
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
    priority: PROV_DEFAULT_PRIORITY.coinbase,   
    attribution: "Coinbase Exchange",
    admission: "APPROVED",                       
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













"use strict";

const PROV_FX_API = "https://api.frankfurter.dev/v1";
const PROV_FX_BODY_BYTES = 256 * 1024;
const PROV_FX_BATCH_MAX = 32;

 
function fxDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fxIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}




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
  const byId = Object.create(null);       
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.frankfurter) continue;
    if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(String(ins.providerSymbols.frankfurter))) continue;   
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
    const bad = provCheckOhlcSeries(bars, nowMs);   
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
    priority: PROV_DEFAULT_PRIORITY.frankfurter,   
    attribution: "ECB reference rates (via Frankfurter API)",
    admission: "APPROVED",                          
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   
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



















"use strict";

const PROV_FRED_API = "https://api.stlouisfed.org/fred";
const PROV_FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv";
const PROV_FRED_LIMIT_MAX = 1000;
const PROV_FRED_ATTRIBUTION = "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.";

 
function fredObsValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === "" || s === ".") return null;
  return provNum(s);
}

 
function fredDayTs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
  if (!m) return null;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ts).toISOString().slice(0, 10) === String(dateStr) ? ts : null;
}

function fredIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

 
function fredScrub(text, key) {
  let s = mktScrubText(text);
  if (key && s.indexOf(key) >= 0) s = s.split(key).join("[redacted]");
  return s;
}

function mktFredCreate(instruments, factoryCtx) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
   
  const withKey = Boolean(factoryCtx && typeof factoryCtx.hasCredential === "function" && factoryCtx.hasCredential("fred"));
  const byId = Object.create(null);       
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.fred) continue;
    const sid = String(ins.providerSymbols.fred);
    if (!/^[A-Z0-9_]{1,32}$/.test(sid)) continue;   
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

   
  function fredWrapErr(e, capability, key) {
    if (key && e instanceof MarketError && e.code === "auth") {
      return mktErr("auth", "fred: api key rejected", { httpStatus: e.httpStatus });
    }
    return provWrapErr(e, "fred", capability);
  }

   
  function fredBodyErr(body, key) {
    const code = provNum(body != null && typeof body === "object" ? body.error_code : null);
    if (code == null) throw mktErr("parse", "fred: unexpected payload");
    const msg = fredScrub(body && body.error_message != null ? String(body.error_message) : "error_code " + code, key);
    if (/api_key/i.test(msg)) throw mktErr("auth", "fred: " + msg);
    throw mktErr("invalid_data", "fred: " + msg);
  }

   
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
    obs.reverse();   
    return obs;
  }

   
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

  


  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sid = symbolFor(id);
    if (!sid) throw mktErr("unsupported", "fred: no symbol for instrument");
    const ins = mktIsOwn(byId, id);
    const obs = await obsFor(sid, 8, call);   
    const two = latestTwo(obs);
    if (!two.last || !two.prev) throw mktErr("unavailable", "fred: not enough valid observations", { detail: "empty-series" });
     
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
     
    const bad = provCheckTimestamp(bars[bars.length - 1].timestamp, call.now, null);
    if (bad) throw bad;
    return { bars: bars.slice(-limit), providerTimestamp: bars[bars.length - 1].timestamp, warnings: ["macro-observation-series"].concat(baseWarnings(sid)) };
  }

  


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
        : day0 - 7 * 24 * 3600 * 1000;   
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
        importance: null,        
        actual: null,
        forecast: null,
        previous: null,
        unit: null,
        status: d < todayIso ? "released" : "scheduled",   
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
    priority: PROV_DEFAULT_PRIORITY.fred,   
    attribution: PROV_FRED_ATTRIBUTION,
    admission: "APPROVED",                   
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   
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














"use strict";

const PROV_BLS_URL = "https://www.bls.gov/schedule/news_release/bls.ics";
const PROV_BLS_TZ = "America/New_York";
const PROV_BLS_COUNTRY = "美国";
 
const PROV_BLS_UA = "raxbox-market-engine/4.0";
const PROV_BLS_IMP5_RE = /consumer price index|\bcpi\b|employment situation|nonfarm/i;
const PROV_BLS_IMP4_RE = /producer price|\bppi\b|jolts|job openings|real earnings|import and export price/i;

let provBlsTzFmt = null;   

 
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

 
function provBlsZoneOffsetMs(ms) {
  const t = Math.floor((ms == null ? 0 : ms) / 1000) * 1000;
  const p = provBlsParts(t);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - t;
}



function provBlsNyWallToMs(y, mo, d, h, mi, s) {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = provBlsZoneOffsetMs(naive);
  const t = naive - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : naive - off2;
}

 
function provBlsDayStartMs(ms) {
  const p = provBlsParts(ms);
  const noon = Date.UTC(p.y, p.mo - 1, p.d, 12);
  const off = provBlsZoneOffsetMs(noon);
  const t = Date.UTC(p.y, p.mo - 1, p.d) - off;
  const off2 = provBlsZoneOffsetMs(t);
  return off2 === off ? t : Date.UTC(p.y, p.mo - 1, p.d) - off2;
}



function provBlsDayBoundaries(nowMs, count) {
  const out = [provBlsDayStartMs(nowMs)];
  for (let i = 1; i < count; i++) out.push(provBlsDayStartMs(out[i - 1] + 26 * 3600e3));
  return out;
}

 
function provBlsImportanceOf(title) {
  const s = String(title == null ? "" : title);
  if (PROV_BLS_IMP5_RE.test(s)) return 5;
  if (PROV_BLS_IMP4_RE.test(s)) return 4;
  return 3;
}

 
function provIcsUnescape(v) {
  return String(v == null ? "" : v)
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

 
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
    return Date.UTC(Number(md[1]), Number(md[2]) - 1, Number(md[3]));   
  }
  if (tzid != null && tzid.toLowerCase() === PROV_BLS_TZ.toLowerCase()) {
    const mt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(v);
    if (!mt) return null;
    return provBlsNyWallToMs(Number(mt[1]), Number(mt[2]), Number(mt[3]), Number(mt[4]), Number(mt[5]), Number(mt[6]));
  }
  return null;
}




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

 

function mktBlsCreate(instruments) {
   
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
    

    const params = request.params || {};
    let winStart = null;
    let winEnd = null;
    if (params.range === "today" || params.range === "tomorrow" || params.range === "week") {
      const b = provBlsDayBoundaries(nowMs, 8);
      if (params.range === "today") { winStart = b[0]; winEnd = b[1]; }
      else if (params.range === "tomorrow") { winStart = b[1]; winEnd = b[2]; }
      else { winStart = b[0]; winEnd = b[7]; }   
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
        status: row.dtstart > nowMs ? "scheduled" : "awaiting",   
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

















"use strict";

const PROV_TF_URL = "https://api.tickflow.org";
const PROV_TD_URL = "https://api.twelvedata.com";
const PROV_FH_URL = "https://finnhub.io";
const PROV_TF_ADJUSTS = ["none", "forward", "backward"];
const PROV_TD_MS_DAY = 86400e3;



function provLicWrapErr(e, providerId, capability) {
  if (e instanceof MarketError) {
    if (e.code === "auth" || e.code === "rate_limit") return e;
    if (e.code === "cancelled") return mktErr("cancelled");
    return e;
  }
  return mktErr("network", providerId + " " + capability + " request failed");
}

 
function provLicScrubErr(e, key) {
  if (e && key && typeof e.message === "string" && e.message.indexOf(key) >= 0) {
    try { e.message = e.message.split(key).join("[redacted]"); } catch (err) {   }
  }
  return e;
}

 
function provLicKeyOf(call, providerId) {
  const k = call && call.credential != null ? String(call.credential).trim() : "";
  if (!k) throw mktErr("unconfigured", providerId + ": api key required");
  return k;
}

 
async function provLicFetchJson(url, headers, limitBytes, providerId, capability, call, key) {
  let res;
  try {
    res = await call.transport.fetch(url, { method: "GET", headers, limitBytes }, call);
  } catch (e) { throw provLicScrubErr(provLicWrapErr(e, providerId, capability), key); }
  return provLicScrubErr(provParseJson(provDecodeUtf8(res.bytes), providerId + " " + capability + " JSON 解析失败"), key);
}

function provLicStr(v) { return v == null ? null : String(v); }

 
function provLicUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}



function provLicInstantMs(v) {
  if (v == null) return null;
  if (typeof v === "number" || /^\d{10,13}$/.test(String(v).trim())) {
    let n = Number(v);
    if (!Number.isFinite(n)) return null;
    if (n > 0 && n < 1e12) n *= 1000;   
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
















const PROV_TF_TF_BATCH_MAX = 32;
const PROV_TF_REGION = Object.create(null);      
PROV_TF_REGION.SH = { region: "CN", market: "SSE", currency: "CNY" };
PROV_TF_REGION.SZ = { region: "CN", market: "SZSE", currency: "CNY" };
PROV_TF_REGION.BJ = { region: "CN", market: "BSE", currency: "CNY" };
PROV_TF_REGION.US = { region: "US", market: "US", currency: "USD" };
PROV_TF_REGION.HK = { region: "HK", market: "HKEX", currency: "HKD" };
const PROV_TF_TYPES = { stock: "equity", etf: "etf", index: "index" };   

function provTfExchangeOf(symbol) {
  const s = String(symbol == null ? "" : symbol);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

 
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
    if (!provTfExchangeOf(sym) || !mktIsOwn(PROV_TF_REGION, provTfExchangeOf(sym))) continue;   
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

   
  function provTfCheckBiz(body) {
    if (body && typeof body === "object" && !Array.isArray(body) && typeof body.code === "string" && body.data === undefined) {
      const code = body.code.toUpperCase();
      if (code === "UNAUTHORIZED" || code === "FORBIDDEN") throw mktErr("auth", "tickflow: " + code.toLowerCase());
      throw mktErr("unavailable", "tickflow: " + mktScrubText(body.code), { detail: "upstream-error" });
    }
  }

   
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
      change: prev != null && prev > 0 ? provRound(price - prev, 8) : null,          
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
          if (!id) continue;                                     
          try {
            const q = provTfQuoteFromRow(r, id, nowMs);
            quotes.push(q);
            if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
          } catch (e) {
            if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   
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
         
        const period = params.interval === "1w" || params.interval === "1M" ? params.interval : "1d";
        const adjust = ["none", "forward", "backward"].indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const body = await tfGetJson("/v1/klines?symbol=" + encodeURIComponent(sym) + "&period=" + period + "&count=" + String(limit) + "&adjust=" + adjust, 2 * 1024 * 1024, cap, call, key);
        provTfCheckBiz(body);
        const rows = provTfColumnsToRows(body && typeof body === "object" ? body.data : null);
        if (!rows || !rows.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const bars = provBars(rows, (r) => [new Date(r.timestamp).toISOString().slice(0, 10), r.open, r.high, r.low, r.close, r.volume], 1);
        if (!bars.length) throw mktErr("unavailable", "tickflow klines: empty", { detail: "empty-series" });
        const outBars = bars.map((b) => Object.assign({}, b, { adjustment: adjust, interval: period }));   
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
        const count = range === "1h" ? 60 : 480;                 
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
          if (!tfSym || !meta || !type) continue;               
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
    authType: "query_api_key",
    priority: 9,   
    attribution: "Twelve Data",
    admission: "BLOCKED",   
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "chart.ohlc", instrumentIds: ids.slice(), quality: "live", limits: { maxBars: 320, maxBodyBytes: 512 * 1024 } },
      
      
    ],
  };

  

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
    const ts = provLicInstantMs(o.datetime);   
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
     
    q.isMarketOpen = o.is_market_open === true ? true : o.is_market_open === false ? false : null;
    return q;
  }

  function provTdBars(rows, adjust) {
     
    const bars = provBars(rows, (r) => {
      const o = r == null ? {} : r;
      const d = provLicStr(o.datetime);
      return d != null && /^\d{4}-\d{2}-\d{2}/.test(d) ? [d.slice(0, 10), o.open, o.high, o.low, o.close, o.volume] : null;
    }, 1);
    if (!bars.length) throw mktErr("unavailable", "twelvedata time_series: empty", { detail: "empty-series" });
    return adjust === "none" ? bars : bars.map((b) => Object.assign({}, b, { adjustment: adjust }));
  }

  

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
        importance: null,            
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
    


    const headers = {};
    const nowMs = call.now != null ? call.now : Date.now();
    try {
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword) : "";
        const limit = params.limit != null ? params.limit : 20;
        const url = PROV_TD_URL + "/symbol_search?symbol=" + encodeURIComponent(kw) + "&outputsize=" + String(limit) + "&apikey=" + encodeURIComponent(key);
        const body = await provLicFetchJson(url, headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const rows = body && Array.isArray(body.data) ? body.data : [];
         
        return { items: provTdSearchItems(rows), hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const body = await provLicFetchJson(PROV_TD_URL + "/quote?symbol=" + encodeURIComponent(sym) + "&apikey=" + encodeURIComponent(key), headers, 256 * 1024, "twelvedata", cap, call, key);
        provTdCheckBiz(body, nowMs);
        const q = provTdQuote(id, body, nowMs);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.ohlc") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "twelvedata: no symbol for instrument");
        const params = request.params || {};
        const limit = params.limit != null ? params.limit : 120;   
        const adjust = PROV_TF_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        

        const adjusted = adjust === "none" ? "false" : "true";
        const url = PROV_TD_URL + "/time_series?symbol=" + encodeURIComponent(sym) +
          "&interval=1day&outputsize=" + String(limit) + "&adjusted=" + adjusted + "&apikey=" + encodeURIComponent(key);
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
        else { s1 = provLicUtcDate(nowMs); s2 = s1; }   
        const url = PROV_TD_URL + "/earnings_calendar?start_date=" + s1 + "&end_date=" + s2 + "&apikey=" + encodeURIComponent(key);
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
       
    ],
  };

   
  function provFhNewsItem(o, isSearch) {
    const idv = o.id != null ? String(o.id) : "";
    const ts = provNum(o.datetime);
    return {
      id: "finnhub:" + (idv !== "" ? idv : provStableHash((o.datetime == null ? "" : String(o.datetime)) + "|" + (o.headline == null ? "" : String(o.headline)))),
      providerId: "finnhub",
      publishedAt: ts != null && ts > 0 ? Math.floor(ts * 1000) : null,   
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
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   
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
        return { items, hasMore: rows.length > limit, providerTimestamp: nowMs };   
      }
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const sym = symbolFor(id);
        if (!sym) throw mktErr("unsupported", "finnhub: no symbol for instrument");
        const body = await provLicFetchJson(PROV_FH_URL + "/api/v1/quote?symbol=" + encodeURIComponent(sym), headers, 64 * 1024, "finnhub", cap, call, key);
        const o = body == null ? {} : body;
        const price = provNum(o.c);
        const tsSec = provNum(o.t);
         
        if (price == null || price === 0 || tsSec === 0) {
          throw mktErr("unavailable", "finnhub quote: no data", { detail: "empty-quote" });
        }
         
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
            volume: null,               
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
        const kw = params.keyword != null ? String(params.keyword).trim() : "";   
        if (!kw) throw mktErr("invalid_data", "finnhub search: empty keyword");
        const span = params.range === "24h" ? PROV_TD_MS_DAY : 7 * PROV_TD_MS_DAY;
        const to = provLicUtcDate(nowMs);
        const from = provLicUtcDate(nowMs - span);
         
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
         
        const serverSec = provNum(st.t);
        const serverMs = serverSec != null && serverSec > 0 ? Math.floor(serverSec * 1000) : null;
        const session = provLicStr(st.session);
         
        const isOpen = st.isOpen === true ? true : st.isOpen === false ? false : null;
         
        const rows = Array.isArray(holidays && holidays.data) ? holidays.data : [];
        const days = [];
        for (const r of rows) {
          const o = r == null ? {} : r;
          const dateStr = provLicStr(o.atDate);
          if (dateStr == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
          days.push({
            name: provLicStr(o.eventName),
            date: dateStr,
            tradingHour: provLicStr(o.tradingHour),          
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














"use strict";

const MKT_BUILTIN_CAL_SOURCE = "builtin-calendar";
const MKT_BUILTIN_CAL_COVERAGE = "2027-12-31";   
const MKT_BUILTIN_CAL_MAX_EVENTS = 400;

 
const MKT_BUILTIN_CAL_ROWS = [
   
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

   
  { id: "boe:2026-12-17", at: [2026, 12, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-02-04", at: [2027, 2, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-03-18", at: [2027, 3, 18, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-04-29", at: [2027, 4, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-06-17", at: [2027, 6, 17, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-07-29", at: [2027, 7, 29, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-09-16", at: [2027, 9, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-11-04", at: [2027, 11, 4, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },
  { id: "boe:2027-12-16", at: [2027, 12, 16, 12, 0], tz: "Europe/London", country: "GB", currency: "GBP", imp: 5, zh: "英国央行利率决议", en: "BoE Bank Rate Decision", timeUnverified: true },

   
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

 
function mktBuiltinCalBuild(nowMs) {
  const out = [];
  const seen = Object.create(null);
  for (const r of MKT_BUILTIN_CAL_ROWS) {
    if (!r || !Array.isArray(r.at) || r.at.length < 3 || typeof r.id !== "string" || seen[r.id]) continue;
    seen[r.id] = true;
    const at = r.allDay
      ? mktLocalToEpoch(r.at[0], r.at[1], r.at[2], 0, 0, r.tz)   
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
      status: at > nowMs ? "scheduled" : "awaiting",   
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
   
  const manifest = {
    id: MKT_BUILTIN_CAL_SOURCE,
    version: "2026.12",
    authType: "none",
    priority: 1,                                   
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
      events = all.filter((e) => e.scheduledAt >= nowMs - 30 * 24 * 3600e3);   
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








"use strict";

const PROV_FEDNEWS_URL = "https://www.federalreserve.gov/feeds/press_all.xml";
const PROV_FEDNEWS_BODY_BYTES = 1024 * 1024;
const PROV_FEDNEWS_MAX_ITEMS = 50;
const PROV_FEDNEWS_SOURCE = "fednews";
const PROV_FEDNEWS_SKIP_CATEGORIES = ["Orders on Banking Applications", "Enforcement Actions"];

 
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
       
      if (it.pubDateMs > nowMs + MKT_LIMITS.futureSkewMs) continue;
      const categorySlug = it.category == null ? null : it.category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      items.push({
        id: PROV_FEDNEWS_SOURCE + ":" + provStableHash(it.guid),
        providerId: PROV_FEDNEWS_SOURCE,
        publishedAt: it.pubDateMs,
        title: it.title,
        summary: it.description && it.description !== it.title ? it.description : null,
        url: it.link,
        importance: it.category === "Monetary Policy" ? 5 : null,   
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
















"use strict";

const PROV_UST_BASE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";
const PROV_UST_BODY_BYTES = 512 * 1024;
const PROV_UST_MEMO_MS = 60 * 1000;
const PROV_UST_MAX_YEARS = 2;
const PROV_UST_CELL_MAX = 64;
const PROV_UST_COLS_MAX = 64;
const PROV_UST_ROWS_MAX = 400;     
const PROV_UST_ATTRIBUTION = "U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates (public domain, 17 U.S.C. \u00a7105)";


const PROV_UST_COLUMNS = [
  "1 Mo", "1.5 Month", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr",
];

 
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
      row.push(cell);                       
      if (row.length > PROV_UST_COLS_MAX) throw mktErr("parse", "ustreasury csv: too many columns");
      pushRow();
      cell = "";
    } else cell += ch;
    if (cell.length > PROV_UST_CELL_MAX) throw mktErr("parse", "ustreasury csv: oversized cell");
  }
  if (cell !== "" || row.length) {          
    row.push(cell);
    pushRow();
  }
  return rows;
}

 
function ustDayTs(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s == null ? "" : s).trim());
  if (!m) return null;
  const ts = Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return new Date(ts).toISOString().slice(0, 10) === m[3] + "-" + m[1] + "-" + m[2] ? ts : null;
}

function ustIsoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

 
function ustValue(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^-?\d{1,3}(\.\d{1,4})?$/.test(s)) return null;
  return Number(s);
}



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
  const byId = Object.create(null);       
  const allIds = [];
  for (const ins of all) {
    if (!ins || !ins.providerSymbols || !ins.providerSymbols.ustreasury) continue;
    const sym = String(ins.providerSymbols.ustreasury);
    const parts = sym.split("-");
    if (parts.length < 1 || parts.length > 2 || parts.length > PROV_UST_COLUMNS.length) continue;
    let ok = true;
    for (const p of parts) if (PROV_UST_COLUMNS.indexOf(p) < 0) ok = false;   
    if (!ok) continue;
    byId[ins.id] = { ins, spec: { a: parts[0], b: parts.length === 2 ? parts[1] : null } };
    if (allIds.indexOf(ins.id) < 0) allIds.push(ins.id);
  }
   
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

  


  function loaderFor(call) {
    const nowMs = call.now != null ? call.now : Date.now();
    const year = new Date(nowMs).getUTCFullYear();
    let rows = [];
    let oldest = year + 1;     
    let skippedYear = null;
    return {
      async ensure(needRows) {
        
        while (rows.length < needRows && oldest > year - PROV_UST_MAX_YEARS + 1) {
          const y = oldest - 1;
          let file;
          try {
            file = await fetchYear(y, call);
          } catch (e) {
            

            const fetchMiss = e instanceof MarketError && (e.code === "http" || e.code === "network" || e.code === "timeout");
            if (y !== year || skippedYear != null || !fetchMiss) throw e;
            skippedYear = y;
            oldest = y;
            continue;
          }
          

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

   
  function valueOf(row, spec) {
    const a = row.values[spec.a];
    if (spec.b == null) return a == null ? null : a;
    const b = row.values[spec.b];
    if (a == null || b == null) return null;
    return provRound(a - b, 2);
  }

  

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
       
      if (obs.length >= limit || st.exhausted) return { obs: obs.slice(-limit), capped: st.exhausted && obs.length < limit, skippedYear: st.skippedYear };
      need = st.rows.length + 1;   
    }
  }

  function baseWarnings(st, spec) {
    const w = ["daily-par-yield"];
    if (spec.b != null) w.push("derived-spread");
    if (st.skippedYear != null) w.push("current-year-unavailable");
    if (st.capped) w.push("observation-limit-capped");
    return w;
  }

   
  function latestTwo(obs) {
    if (obs.length < 2) return null;
    return { last: obs[obs.length - 1], prev: obs[obs.length - 2] };
  }

   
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
    const st = await observations(loader, e.spec, 8);   
    const q = quoteOf(request.instrumentId, e, st.obs);
    if (!q) throw mktErr("unavailable", "ustreasury: not enough valid observations", { detail: "empty-series" });
     
    const bad = provCheckTimestamp(q.providerTimestamp, call.now, null);
    if (bad) throw bad;
    return { quote: q, providerTimestamp: q.providerTimestamp, warnings: ["macro-series-observation"].concat(baseWarnings({ capped: false, skippedYear: st.skippedYear }, e.spec)) };
  }

   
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

   
  async function executeOhlc(request, call) {
    const e = entryOf(request.instrumentId);
    if (!e) throw mktErr("unsupported", "ustreasury: no symbol for instrument");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(320, Math.floor(request.params.limit))) : 120;
    const loader = loaderFor(call);
    const st = await observations(loader, e.spec, limit);
    const bars = provBars(st.obs.map((o) => [o.date, o.value, o.value, o.value, o.value, null]), (x) => x, 1);
    if (!bars.length) throw mktErr("unavailable", "ustreasury: empty series", { detail: "empty-series" });
     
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
    priority: PROV_DEFAULT_PRIORITY.ustreasury,   
    attribution: PROV_UST_ATTRIBUTION,
    admission: "APPROVED",                        
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },   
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

































"use strict";

const PROV_HT_URL = "https://fuyao.aicubes.cn";
const PROV_HT_DAY_MS = 86400e3;
const PROV_HT_FLASH_TAG = 21103;                       
const PROV_HT_SEARCH_TYPES = "a-share,a-share-index,fund-etf";
const PROV_HT_IPO_MARKETS = ["sh_sz", "bj"];           
const PROV_HT_IPO_STATUS = ["upcoming", "subscribable", "awaiting_listing"];
const PROV_HT_ADJUSTS = ["none", "forward", "backward"];
 
const PROV_HT_MAX_DAILY_BARS = 1050;



const PROV_HT_MARKET_OF = Object.create(null);
PROV_HT_MARKET_OF.SH = "SSE";
PROV_HT_MARKET_OF.SZ = "SZSE";
PROV_HT_MARKET_OF.BJ = "BSE";
PROV_HT_MARKET_OF.TI = "THS";

 
const PROV_HT_TYPE_OF = Object.create(null);
PROV_HT_TYPE_OF["a-share"] = "equity";
PROV_HT_TYPE_OF["a-share-index"] = "index";
PROV_HT_TYPE_OF["fund-etf"] = "etf";



const PROV_HT_ENDPOINTS = Object.create(null);
PROV_HT_ENDPOINTS.equity = { snapshot: "/api/a-share/prices/snapshot?thscodes=", historical: "/api/a-share/prices/historical", adjust: true };
PROV_HT_ENDPOINTS.etf = { snapshot: "/api/fund/market/snapshot?thscode=", historical: "/api/fund/market/historical", adjust: false };
PROV_HT_ENDPOINTS.index = { snapshot: "/api/a-share-index/prices/snapshot?thscodes=", historical: "/api/a-share-index/prices/historical", adjust: false };

function provHtSuffixOf(thscode) {
  const s = String(thscode == null ? "" : thscode);
  const i = s.lastIndexOf(".");
  return i > 0 ? s.slice(i + 1).toUpperCase() : "";
}

 
function provHtFamilyOf(ins) {
  return ins && (ins.kind === "equity" || ins.kind === "etf" || ins.kind === "index") ? ins.kind : null;
}

 
function provHtShanghaiDate(ms) {
  return ms == null ? null : new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
}

 
function provHtClamp(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}





function provHtUnwrap(body, capability, nowMs) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw mktErr("parse", "hithink " + capability + ": unexpected envelope");
  const code = provNum(body.code);
  if (code == null) throw mktErr("parse", "hithink " + capability + ": envelope without code");
  if (code === 0) {
    if (body.data == null || typeof body.data !== "object") throw mktErr("parse", "hithink " + capability + ": success without data");
    return body.data;
  }
  const note = (c) => mktScrubText(body.message != null ? body.message : "code " + c);
  if (code >= 2000 && code <= 2999) throw mktErr("auth", "hithink: " + note(code));   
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

 
function provHtIsProviderLevel(e) {
  return e instanceof MarketError && (e.code === "cancelled" || e.code === "auth" || e.code === "rate_limit" || e.code === "budget");
}

function mktHithinkCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  const knownIds = Object.create(null);   
  const knownSymbols = Object.create(null);   
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    knownIds[ins.id] = true;
    if (!ins.providerSymbols || typeof ins.providerSymbols.hithink !== "string") continue;
    knownSymbols[ins.providerSymbols.hithink.toUpperCase()] = true;
    if (!provHtFamilyOf(ins) || !mktIsOwn(PROV_HT_MARKET_OF, provHtSuffixOf(ins.providerSymbols.hithink))) continue;   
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
       
    ],
  };

  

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
    

    const encKey = encodeURIComponent(key);
    if (pathAndQuery.indexOf(key) >= 0 || (encKey !== key && pathAndQuery.indexOf(encKey) >= 0)) {
      throw mktErr("invalid_data", "hithink: request rejected", { detail: "credential-in-input" });
    }
    const left = deadlineAtOf(call) - Date.now();
    if (left <= 0) throw mktErr("timeout", "hithink: query deadline reached");   
    const body = await provLicFetchJson(PROV_HT_URL + pathAndQuery, { "X-api-key": key }, limitBytes, "hithink", capability,
      Object.assign({}, call, { deadlineMs: left }), key);
    return provHtUnwrap(body, capability, nowMs);
  }

   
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
       
      const ts = provNum(data.timestamp);
      const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
      if (bad) throw bad;
      if (ts != null && (!seenTs || ts > batchTs)) { batchTs = ts; seenTs = true; }
      for (const r of data.item) {
        if (!r || typeof r.thscode !== "string" || r.thscode === "") continue;
        const k = r.thscode.toUpperCase();
        if (!mktIsOwn(rows, k)) rows[k] = r;        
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
             
            if (provHtIsProviderLevel(e)) throw e;
            if (!firstErr) firstErr = e;
            continue;
          }
          for (const id of famIds) {
            const row = mktIsOwn(got.rows, byId[id].providerSymbols.hithink.toUpperCase());
            if (!row) continue;                                    
            try {
              const q = provHtQuoteFromRow(row, id, got.batchTs, byId[id].kind !== "index");
              quotes.push(q);
              if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
            } catch (e) {
              if (e instanceof MarketError && (e.code === "unavailable" || e.code === "invalid_data")) continue;   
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
         
        const limit = interval === "1w" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 5 + 5)
          : interval === "1M" ? Math.min(PROV_HT_MAX_DAILY_BARS, want * 22 + 10) : want;
        const ep = PROV_HT_ENDPOINTS[ins.kind];
         
        const requested = PROV_HT_ADJUSTS.indexOf(params.adjust) >= 0 ? params.adjust : "none";
        const actual = ep.adjust ? requested : (ins.kind === "etf" ? "forward" : "none");
         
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
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };   
        const limit = provHtClamp(params.limit, 1, 50, 20);
        const q = encodeURIComponent(kw);
        const path = "/api/meta/tickers/search?q=" + q + "&asset_type=" + PROV_HT_SEARCH_TYPES + "&limit=" + String(limit);
         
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
          if (!/^[A-Za-z0-9._-]{1,24}$/.test(ticker) || !type || !market) continue;   
          if (o.end_date != null) continue;                     
           
          if (mktIsOwn(knownIds, type + ":" + market + ":" + ticker) || mktIsOwn(knownSymbols, thscode.toUpperCase())) continue;
          items.push({
            symbol: ticker,
            name: o.name == null ? null : String(o.name),
            exchange: market,
            region: "CN",
            currency: typeof o.currency === "string" && /^[A-Z]{3}$/.test(o.currency) ? o.currency : "CNY",   
            instrumentType: type,
            providerSymbol: thscode,
            providerId: "hithink",
          });
          if (items.length >= limit) break;
        }
        return { items, hasMore: false, providerTimestamp: nowMs };
      }
      if (cap === "calendar.economic") {
        

        const recs = [];
        for (const market of PROV_HT_IPO_MARKETS) {
          for (const status of PROV_HT_IPO_STATUS) {
            const data = await getJson("/api/a-share/ipo/calendar-list?market=" + market + "&status=" + status, 256 * 1024, cap, call, key, nowMs);
            if (!Array.isArray(data.item)) throw mktErr("parse", "hithink ipo: unexpected shape");
            recs.push.apply(recs, data.item);
          }
        }
         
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
         
        const push = (kind, rec, dateStr, importance, zh, en) => {
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr == null ? "" : dateStr));
          if (!m) return;
          const code = typeof rec.ticker === "string" && rec.ticker !== "" ? rec.ticker : String(rec.thscode);
          const name = rec.name == null ? code : String(rec.name);
          const bj = provHtSuffixOf(rec.thscode) === "BJ";
          const subCode = kind === "sub" && typeof rec.subscription_code === "string" && rec.subscription_code !== "" && rec.subscription_code !== code
            ? rec.subscription_code : null;
          const price = rec.issue_price == null ? null : provRound(rec.issue_price, 2);   
          const scheduledAt = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - 8 * 3600e3;   
          events.push({
            id: "hithink-ipo-" + kind + ":" + code,
            sourceId: "hithink",
            scheduledAt,
            timezone: "Asia/Shanghai",
            allDay: true,
            timeVerified: false,                                   
            country: "CN",
            currency: "CNY",
            title: zh + "：" + name + "（" + code + (bj ? " · 北交所" : "") + "）" + (subCode ? " · 申购代码 " + subCode : "") + (price != null ? " · 发行价 " + price + " 元" : ""),
            titleEn: en + ": " + name + " (" + code + (bj ? " · BSE" : "") + ")" + (subCode ? " · code " + subCode : "") + (price != null ? " · issue price " + price + " CNY" : ""),
            importance,
            actual: null,
            forecast: null,
            previous: null,
            unit: null,
            status: scheduledAt > nowMs ? "scheduled" : "awaiting",   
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
        

        const params = request.params || {};
        if (params.cursor != null && !(typeof params.cursor === "string" && /^\d{1,20}$/.test(params.cursor))) {
          throw mktErr("invalid_data", "hithink flash: bad cursor");   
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
            importance: null,                                     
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



























"use strict";

const PROV_TT_SEARCH_URL = "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx";
const PROV_TT_PROFILE_URL = "https://fund.eastmoney.com/";
const PROV_TT_LSJZ_URL = "https://api.fund.eastmoney.com/f10/lsjz";
const PROV_TT_LSJZ_REFERER = "https://fundf10.eastmoney.com/";   
const PROV_TT_LSJZ_PAGE_SIZE = 49;    
const PROV_TT_LSJZ_PAGE_MAX = 24;     



function provTtNumCell(text) {
  const s = String(text == null ? "" : text).trim();
  if (s === "" || s === "--" || s === "—" || s === "-") return null;
  const n = Number(s.replace(/,/g, "").replace(/%\s*$/, ""));
  return Number.isFinite(n) ? n : undefined;
}

 
function provTtStr(v) {
  const s = String(v == null ? "" : v).trim();
  return s === "" ? null : s;
}

 
function provTtCellText(html) {
  const s = String(html == null ? "" : html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch (e) { return " "; } })
    .replace(/&#(\d+);/g, (m, d) => { try { return String.fromCodePoint(Number(d)); } catch (e) { return " "; } })
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"").replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

 
function provTtRows(html) {
  const clean = String(html == null ? "" : html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  const rows = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(clean)) != null) {
    const cells = [];
    const cellRe = /<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) != null) cells.push({ th: cm[1].toLowerCase() === "h", text: provTtCellText(cm[2]) });
    if (cells.length) rows.push(cells);
  }
  return rows;
}

 
function provTtCnDate(text) {
  const m = /(\d{4})[年./\-](\d{1,2})[月./\-](\d{1,2})/.exec(String(text == null ? "" : text));
  if (!m) return null;
  const iso = m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  return mktFundDateOf(iso);
}

function provTtPct(text) {
  const m = /([\d.]+)\s*%/.exec(String(text == null ? "" : text));
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) ? n : null;
}

 
function provTtScaleYi(text) {
  const m = /([\d,]+(?:\.\d+)?)\s*亿(?!份)/.exec(String(text == null ? "" : text));
  const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
}

function provTtManagerList(text) {
  const s = provTtStr(text);
  if (s == null) return null;
  const out = [];
  for (const part of s.split(/[、,，;；\s]+/)) {
    const t = part.trim();
    if (t !== "") out.push(t);
  }
  return out.length ? out : null;
}

 




const PROV_TT_PROFILE_FIELDS = [
  { key: "manager", labels: ["基金管理人"] },
  { key: "establishedDate", labels: ["成立日期", "成立日", "成立日期/规模"] },
  { key: "fundType", labels: ["基金类型"] },
  { key: "scale", labels: ["资产规模", "最新规模"] },
  { key: "mgmtFeeRate", labels: ["管理费率"] },
  { key: "custodyFeeRate", labels: ["托管费率"] },
  { key: "riskLevel", labels: ["风险等级", "风险收益特征"] },
  { key: "managers", labels: ["基金经理人", "基金经理"] },
];

 
function provTtProfileParse(html) {
  const rows = provTtRows(html);
  const got = {};
  let matched = 0;
  for (const cells of rows) {
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].th) continue;
      const field = PROV_TT_PROFILE_FIELDS.find((f) => f.labels.indexOf(cells[i].text) >= 0);
      if (!field || got[field.key] !== undefined) continue;
      const td = cells.slice(i + 1).find((c) => !c.th);
      if (!td) continue;
      got[field.key] = td.text;
      matched++;
    }
  }
  if (!matched) throw mktErr("parse", "tiantian profile: no known labels on page");
  const scaleAsOf = got.scale != null ? provTtCnDate(got.scale) : null;
  return {
    manager: provTtStr(got.manager),
    establishedDate: got.establishedDate != null ? provTtCnDate(got.establishedDate) : null,
    fundType: provTtStr(got.fundType),
    scale: got.scale != null ? provTtScaleYi(got.scale) : null,
    scaleAsOf,
    mgmtFeeRate: got.mgmtFeeRate != null ? provTtPct(got.mgmtFeeRate) : null,
    custodyFeeRate: got.custodyFeeRate != null ? provTtPct(got.custodyFeeRate) : null,
    riskLevel: provTtStr(got.riskLevel),
    managers: got.managers != null ? provTtManagerList(got.managers) : null,
  };
}



function provTtLsjzRow(o) {
  const date = mktFundDateOf(o.FSRQ);
  if (!date) return null;
  const num = (v) => {
    const s = String(v == null ? "" : v).trim();
    if (s === "") return null;                                 
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;                 
  };
  const unitNav = num(o.DWJZ);
  const accumulatedNav = num(o.LJJZ);
  const dailyReturn = num(o.JZZZL);
  if (unitNav === undefined || accumulatedNav === undefined || dailyReturn === undefined) return null;
  return { date, unitNav, accumulatedNav, dailyReturn };
}



function provTtLsjzParse(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) throw mktErr("parse", "tiantian lsjz: unexpected envelope");
  const errCode = provNum(env.ErrCode);
  if (errCode == null) throw mktErr("parse", "tiantian lsjz: envelope without ErrCode");
  if (errCode !== 0) throw mktErr("unavailable", "tiantian lsjz: upstream error", { detail: "upstream-" + errCode });
  const data = env.Data;
  const list = data == null || data === "" ? [] : (data && typeof data === "object" && Array.isArray(data.LSJZList) ? data.LSJZList : null);
  if (list == null) throw mktErr("parse", "tiantian lsjz: Data.LSJZList missing");
  const rows = [];
  for (const r of list) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const row = provTtLsjzRow(r);
    if (row) rows.push(row);
  }
  const totalCount = provNum(env.TotalCount);
  if (!rows.length && list.length) throw mktErr("parse", "tiantian lsjz: no usable rows in page");
  return { rows, totalCount: Number.isFinite(totalCount) ? totalCount : null };
}

function mktTiantianFundCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    if (ins.kind !== "fund" || !mktFundCodeOf(ins.id)) continue;   
    ids.push(ins.id);
  }
  function symbolFor(instrumentId) {
    return mktFundCodeOf(instrumentId);                            
  }

  const manifest = {
    id: "tiantian",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.tiantian,
    attribution: "天天基金（东方财富）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "fund.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      


      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "fund.nav.latest", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      { capability: "fund.profile", instrumentIds: ids.slice(), quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      

      { capability: "fund.nav.history", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
       
    ],
  };

   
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

  async function fetchText(url, limitBytes, capability, call, deadlineLeft, headers) {
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes, headers },
        Object.assign({}, call, { deadlineMs: Math.max(1, deadlineLeft) }));
    } catch (e) { throw provWrapErr(e, "tiantian", capability); }
    return provDecodeUtf8(res.bytes);
  }

  async function execute(request, call) {
    const cap = request.capability;
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "fund.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { items: [], hasMore: false, providerTimestamp: nowMs };   
        const limit = Math.min(50, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const offset = Math.min(2000, Math.max(0, Math.floor(Number(params.offset)) || 0));
        const q = encodeURIComponent(kw);
         
        if (/%(?:2f|5c|00|25)/i.test(q) || (PROV_TT_SEARCH_URL + "?m=1&key=" + q).length > MKT_LIMITS.urlMax) {
          return { items: [], hasMore: false, providerTimestamp: nowMs };
        }
        const body = await fetchText(PROV_TT_SEARCH_URL + "?m=1&key=" + q, 256 * 1024, cap, call, deadlineAtOf(call) - Date.now());
        const env = provParseJson(body, "tiantian search JSON 解析失败");
        if (!env || typeof env !== "object" || Array.isArray(env)) throw mktErr("parse", "tiantian search: unexpected envelope");
        const errCode = provNum(env.ErrCode);
        if (errCode == null) throw mktErr("parse", "tiantian search: envelope without ErrCode");
        if (errCode !== 0) throw mktErr("unavailable", "tiantian search: upstream error", { detail: "upstream-" + errCode });   
        if (!Array.isArray(env.Datas)) throw mktErr("parse", "tiantian search: unexpected shape");
        const usable = [];
        const seen = Object.create(null);
        for (const r of env.Datas) {
          const o = r == null || typeof r !== "object" ? {} : r;
          const code = String(o.CODE == null ? "" : o.CODE);
          if (!/^[0-9]{6}$/.test(code) || seen[code]) continue;      
          seen[code] = true;
          usable.push({
            code,
            name: provTtStr(o.NAME),
            category: provTtStr(o.CATEGORYDESC) != null ? provTtStr(o.CATEGORYDESC)
              : (o.CATEGORY == null ? null : String(o.CATEGORY)),
            jp: provTtStr(o.JP),
          });
        }
        const page = usable.slice(offset, offset + limit);
        return { items: page, hasMore: usable.length > offset + page.length, providerTimestamp: nowMs };
      }
      if (cap === "instrument.search") {
        

        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { results: [], hasMore: false, providerTimestamp: nowMs };
        const inner = await execute({ capability: "fund.search", params }, call);
        const list = Array.isArray(inner && inner.items) ? inner.items : [];
        return {
          results: list.map((r) => ({ symbol: r.code, name: r.name, kind: "fund", providerSymbol: r.code, currency: null })),
          hasMore: inner.hasMore === true,
          providerTimestamp: nowMs,
        };
      }
      if (cap === "fund.nav.latest") {
        const idsIn = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
        if (!idsIn.length || idsIn.length > MKT_LIMITS.batchMax) throw mktErr("invalid_data", "tiantian nav: batch size out of range");
        const navs = [];
        const failures = [];
        let firstErr = null;
        let dead = false;
        for (const id of idsIn) {
          const code = mktFundCodeOf(id);
          if (!code) {
            const e = mktErr("unsupported", "tiantian nav: not a fund instrument");
            failures.push({ instrumentId: id, code: e.code, message: e.message });
            if (!firstErr) firstErr = e;
            continue;
          }
          if (dead) {                                                
            failures.push({ instrumentId: id, code: "timeout", message: "tiantian nav: query deadline reached" });
            continue;
          }
          const left = deadlineAtOf(call) - Date.now();
          if (left <= 0) {
            dead = true;
            if (!firstErr) firstErr = mktErr("timeout", "tiantian nav: query deadline reached");
            failures.push({ instrumentId: id, code: "timeout", message: "tiantian nav: query deadline reached" });
            continue;
          }
          try {
            

            const url = PROV_TT_LSJZ_URL + "?fundCode=" + encodeURIComponent(code) + "&pageIndex=1&pageSize=14";
            const body = await fetchText(url, 512 * 1024, cap, call, left, { Referer: PROV_TT_LSJZ_REFERER });
            const page = provTtLsjzParse(provParseJson(body, "tiantian lsjz JSON 解析失败"));
            if (!page.rows.length) throw mktErr("parse", "tiantian nav: lsjz page has no usable rows");
            let latest = null;
            for (const r of page.rows) if (!latest || r.date > latest.date) latest = r;
            navs.push(mktNormalizeFundNav({
              instrumentId: id, navDate: latest.date, navPublishedAt: null,
              unitNav: latest.unitNav, accumulatedNav: latest.accumulatedNav,
              per10kYield: null, sevenDayAnnualized: null, currency: "CNY",
            }));
          } catch (e) {
            if (e instanceof MarketError && e.code === "cancelled") throw e;   
            if (!firstErr) firstErr = e;
            failures.push({ instrumentId: id, code: e instanceof MarketError ? e.code : "network", message: e instanceof MarketError ? e.message : "request failed" });
            continue;                                                
          }
        }
        if (!navs.length) throw firstErr || mktErr("unavailable", "tiantian nav: no usable rows", { detail: "empty-series" });
        return { navs, failures, providerTimestamp: null };
      }
      if (cap === "fund.profile") {
        const code = mktFundCodeOf(request.instrumentId);
        if (!code) throw mktErr("unsupported", "tiantian profile: not a fund instrument");
        

        const profileFetch = () => fetchText(PROV_TT_PROFILE_URL + code + ".html", 512 * 1024, cap, call, deadlineAtOf(call) - Date.now());
        let fields;
        try {
          fields = provTtProfileParse(await profileFetch());
        } catch (e) {
          if (!(e instanceof MarketError) || e.code !== "parse") throw e;
          fields = provTtProfileParse(await profileFetch());
        }
        return {
          profile: mktNormalizeFundProfile(Object.assign({ instrumentId: request.instrumentId, currency: "CNY" }, fields)),
          providerTimestamp: null,                                   
          warnings: ["profile-disclosure-snapshot"],
        };
      }
      if (cap === "fund.nav.history") {
        const params = request.params || {};
        const code = mktFundCodeOf(params.instrumentId != null ? String(params.instrumentId) : request.instrumentId);
        if (!code) throw mktErr("unsupported", "tiantian history: not a fund instrument");
        const limit = Math.min(1000, Math.max(1, Math.floor(Number(params.limit)) || 1000));
        const from = params.from != null ? mktFundDateOf(String(params.from)) : null;
        if (params.from != null && !from) throw mktErr("invalid_data", "tiantian history: invalid from", { detail: "from" });
        const to = params.to != null ? mktFundDateOf(String(params.to)) : null;
        if (params.to != null && !to) throw mktErr("invalid_data", "tiantian history: invalid to", { detail: "to" });
        const rows = [];
        const seen = Object.create(null);                        
        let pageIndex = 1;
        let totalCount = null;
        let stop = false;
        for (let guard = 0; guard < PROV_TT_LSJZ_PAGE_MAX && !stop; guard++) {
          const left = deadlineAtOf(call) - Date.now();
          if (left <= 0) throw mktErr("timeout", "tiantian history: query deadline reached");
          const url = PROV_TT_LSJZ_URL + "?fundCode=" + encodeURIComponent(code) +
            "&pageIndex=" + pageIndex + "&pageSize=" + PROV_TT_LSJZ_PAGE_SIZE;
          const body = await fetchText(url, 512 * 1024, cap, call, left, { Referer: PROV_TT_LSJZ_REFERER });
          const page = provTtLsjzParse(provParseJson(body, "tiantian lsjz JSON 解析失败"));
          if (page.totalCount != null) totalCount = page.totalCount;
          for (const row of page.rows) {
            if (seen[row.date]) continue;
            seen[row.date] = true;
            if (to != null && row.date > to) continue;           
            if (from != null && row.date < from) { stop = true; break; }   
            rows.push(row);
            if (rows.length >= limit) { stop = true; break; }
          }
          if (!page.rows.length) break;                          
          if (totalCount != null && pageIndex * PROV_TT_LSJZ_PAGE_SIZE >= totalCount) break;
          pageIndex++;
        }
        if (!rows.length) {
          throw mktErr("unavailable", "tiantian history: no rows in range", { detail: from == null ? "empty-series" : "empty-range" });
        }
        return { instrumentId: params.instrumentId != null ? String(params.instrumentId) : request.instrumentId,
          from, to, rows, totalCount, providerTimestamp: null };   
      }
      throw mktErr("unsupported", "tiantian: capability not declared");
    } catch (e) {
      throw provWrapErr(e, "tiantian", cap);
    }
  }

  return {
    id: "tiantian",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}















"use strict";

const PROV_DC_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get";
const PROV_DC_PAGE_MAX = 50;
const PROV_DC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

 
const PROV_DC_LISTS = Object.create(null);
PROV_DC_LISTS.lhb = {
  reportName: "RPT_DAILYBILLBOARD_DETAILSNEW",
  dateField: "TRADE_DATE",
  fields: ["SECUCODE", "SECURITY_CODE", "SECURITY_NAME_ABBR", "TRADE_DATE", "MARKET", "CLOSE_PRICE", "CHANGE_RATE",
    "TURNOVERRATE", "FREE_MARKET_CAP", "BILLBOARD_DEAL_AMT", "BILLBOARD_BUY_AMT", "BILLBOARD_SELL_AMT",
    "BILLBOARD_NET_AMT", "DEAL_AMOUNT_RATIO", "EXPLANATION", "BUY_SEAT_NEW", "SELL_SEAT_NEW"],
};
PROV_DC_LISTS.dazong = {
  reportName: "RPT_DATA_BLOCKTRADE",
  dateField: "TRADE_DATE",
  fields: ["SECUCODE", "SECURITY_CODE", "SECURITY_NAME_ABBR", "SECURITY_TYPE", "TRADE_DATE", "DEAL_PRICE",
    "DEAL_VOLUME", "DEAL_AMT", "PREMIUM_RATIO", "BUYER_NAME", "SELLER_NAME", "CLOSE_PRICE", "CHANGE_RATE"],
};

 
function provDcClamp(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  return v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}



function provDcPickRow(row, fields) {
  const src = row == null || typeof row !== "object" ? {} : row;
  const out = {};
  for (const f of fields) {
    const v = src[f];
    if (typeof v === "string") out[f] = v === "" ? null : v;
    else if (typeof v === "number") out[f] = Number.isFinite(v) ? v : null;
    else out[f] = null;
  }
  return out;
}



function provDcUnwrap(body, listKey) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw mktErr("parse", "eastmoney-data " + listKey + ": unexpected envelope");
  }
  if (body.success !== true) {
    const code = provNum(body.code);
    throw mktErr("invalid_data", "eastmoney-data " + listKey + ": " + mktScrubText(body.message != null ? body.message : "upstream refused"),
      { detail: "upstream-" + (code == null ? "unknown" : String(code)) });
  }
  const result = body.result == null ? { pages: 0, data: [], count: 0 } : body.result;
  if (!result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(result.data)) {
    throw mktErr("parse", "eastmoney-data " + listKey + ": unexpected result");
  }
  return result;
}

function mktEastmoneyDataCreate(instruments) {   
  const manifest = {
    id: "eastmoney-data",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["eastmoney-data"],
    attribution: "东方财富数据中心",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "disclosure.list", instrumentIds: null, quality: "live", limits: { pageSizeMax: PROV_DC_PAGE_MAX, maxBodyBytes: 512 * 1024, lists: ["lhb", "dazong"] } },
       
    ],
  };

  async function execute(request, call) {
    const cap = request.capability;
    try {
      if (cap !== "disclosure.list") throw mktErr("unsupported", "eastmoney-data: capability not declared");
      const params = request.params || {};
      const entry = mktIsOwn(PROV_DC_LISTS, params.list);
      if (!entry) throw mktErr("unsupported", "eastmoney-data: list not implemented");
       
      const date = typeof params.date === "string" ? params.date : "";
      if (!PROV_DC_DATE_RE.test(date)) {
        throw mktErr("invalid_data", "eastmoney-data: date required (YYYY-MM-DD)", { detail: "bad-date" });
      }
       
      const pageSize = provDcClamp(params.limit, 1, PROV_DC_PAGE_MAX, 20);
      const offset = provDcClamp(params.offset, 0, 10000, 0);
      const pageNumber = Math.floor(offset / pageSize) + 1;   
      const drop = offset % pageSize;                          
      const nowMs = call && call.now != null ? call.now : Date.now();
      const url = PROV_DC_URL + "?reportName=" + entry.reportName + "&columns=ALL&source=WEB&client=WEB&filter=" +
        encodeURIComponent("(" + entry.dateField + "='" + date + "')") +
        "&pageSize=" + String(pageSize) + "&pageNumber=" + String(pageNumber);
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 512 * 1024 }, call);
      const body = provParseJson(provDecodeUtf8(res.bytes), "eastmoney-data " + params.list + " JSON 解析失败");
      const result = provDcUnwrap(body, params.list);
      const rows = result.data.slice(drop, drop + pageSize).map((r) => provDcPickRow(r, entry.fields));
      return {
        list: params.list,
        date,
        rows,
        total: provNum(result.count),
        pages: provNum(result.pages),
        providerTimestamp: nowMs,
      };
    } catch (e) {
       
      throw provWrapErr(e, "eastmoney-data", cap);
    }
  }

  return {
    id: "eastmoney-data",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    execute,
  };
}




















"use strict";

const PROV_SB_LIST_URL = "https://vip.stock.finance.sina.com.cn/q/view/newFLJK.php";
const PROV_SB_MEMBERS_URL = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData";
 
const PROV_SB_NODE_RE = /^[A-Za-z0-9._-]{1,32}$/;
 
const PROV_SB_ID_RE = /^sector:SINA:([A-Za-z0-9._-]{1,32})$/;
const PROV_SB_PAGE_NUM = 100;        
const PROV_SB_PAGE_MAX = 120;        

 
function provSbStr(v) {
  const s = String(v == null ? "" : v).trim();
  return s === "" ? null : s;
}




function provSbListParse(text) {
  const m = /var\s+S_Finance_bankuai_\s*=\s*(\{[\s\S]*?\})\s*;?/.exec(String(text == null ? "" : text));    
  if (!m) throw mktErr("parse", "sina-boards list: S_Finance_bankuai_ wrapper not found");
  let obj;
  try { obj = JSON.parse(m[1]); } catch (e) {
    throw mktErr("parse", "sina-boards list: wrapper body is not JSON");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw mktErr("parse", "sina-boards list: wrapper is not an object");
  }
  const items = [];
  for (const key of Object.keys(obj)) {
    if (!PROV_SB_NODE_RE.test(key)) continue;                 
    const raw = obj[key];
    if (typeof raw !== "string") continue;                    
    


    const parts = raw.split(",");
    const name = (parts[1] || "").trim();
    if (name === "") continue;                                
    const pctRaw = parts.length > 4 ? Number(parts[4]) : NaN;
    const pct = Number.isFinite(pctRaw) ? Math.round(pctRaw * 100 * 100) / 100 : null;
    const numAt = (i) => { const v = parts.length > i ? Number(parts[i]) : NaN; return Number.isFinite(v) ? v : null; };
    const leaderName = (parts[12] || "").trim();
    items.push({
      sectorId: key,
      name,
      changePercent: pct,
      memberCount: numAt(2),
      leaderSymbol: (parts[8] || "").trim() || null,
      leaderName: leaderName === "" ? null : leaderName,
      leaderChangePercent: (() => { const v = numAt(9); return v == null ? null : Math.round(v * 100 * 100) / 100; })(),
      candidateId: "sector:SINA:" + key,
      providerSymbols: { "sina-boards": key },
    });
  }
  if (!items.length) throw mktErr("parse", "sina-boards list: no usable rows");
  return items;
}

 
function provSbMembersRows(arr) {
  const rows = [];
  for (const r of arr) {
    const o = r == null || typeof r !== "object" || Array.isArray(r) ? null : r;
    if (!o) continue;
    const symbol = typeof o.symbol === "string" && o.symbol !== "" ? o.symbol : null;
    if (!symbol) continue;                                    
    rows.push({
      symbol,
      code: o.code == null ? null : String(o.code),
      name: provSbStr(o.name),
      trade: provNum(o.trade),
      changePercent: provNum(o.changepercent),
      turnoverRatio: provNum(o.turnoverratio),
      mktCap: provNum(o.mktcap),
      nmc: provNum(o.nmc),
      weight: null,
    });
  }
  return rows;
}

function mktSinaBoardsCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const ids = [];
  for (const ins of all) {
    if (!ins || typeof ins.id !== "string") continue;
    if (PROV_SB_ID_RE.test(ins.id)) ids.push(ins.id);          
  }
  function symbolFor(instrumentId) {
    const m = PROV_SB_ID_RE.exec(String(instrumentId == null ? "" : instrumentId));
    return m ? m[1] : null;                                    
  }

  const manifest = {
    id: "sina-boards",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["sina-boards"],
    attribution: "新浪财经（行业板块）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
       
      { capability: "sector.list", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "sector.members", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 512 * 1024 } },
      

      { capability: "instrument.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

   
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

  async function fetchGbk(url, limitBytes, capability, call, deadlineLeft) {
    let res;
    try {
      res = await call.transport.fetch(url, { method: "GET", limitBytes },
        Object.assign({}, call, { deadlineMs: Math.max(1, deadlineLeft) }));
    } catch (e) { throw provWrapErr(e, "sina-boards", capability); }
    return provDecode(res.bytes, call);
  }

  async function fetchBoardList(capability, call) {
    const left = deadlineAtOf(call) - Date.now();
    if (left <= 0) throw mktErr("timeout", "sina-boards: query deadline reached");
    const text = await fetchGbk(PROV_SB_LIST_URL + "?num=200", 256 * 1024, capability, call, left);
    return provSbListParse(text);
  }

  async function execute(request, call) {
    const cap = request.capability;
    const nowMs = call && call.now != null ? call.now : Date.now();
    try {
      if (cap === "sector.list") {
        const items = await fetchBoardList(cap, call);
        return { items, hasMore: false, providerTimestamp: null };   
      }
      if (cap === "sector.members") {
        const params = request.params || {};
        const rawId = params.instrumentId != null ? String(params.instrumentId) : request.instrumentId;
        const m = PROV_SB_ID_RE.exec(String(rawId == null ? "" : rawId));
        if (!m) throw mktErr("unsupported", "sina-boards members: not a SINA sector instrument");
        const node = m[1];
        const limit = Math.min(100, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const offset = Math.min(10000, Math.max(0, Math.floor(Number(params.offset)) || 0));
        const need = offset + limit;
        const collected = [];
        let page = 1;                                                
        let more = true;                                             
        for (let guard = 0; guard < PROV_SB_PAGE_MAX; guard++) {
          const left = deadlineAtOf(call) - Date.now();
          if (left <= 0) throw mktErr("timeout", "sina-boards members: query deadline reached");
          const url = PROV_SB_MEMBERS_URL + "?page=" + page + "&num=" + PROV_SB_PAGE_NUM +
            "&sort=changepercent&asc=0&node=" + encodeURIComponent(node);
          const text = await fetchGbk(url, 512 * 1024, cap, call, left);
          const arr = provParseJson(text, "sina-boards members JSON 解析失败");
          if (!Array.isArray(arr)) throw mktErr("parse", "sina-boards members: not an array");
          if (page === 1 && arr.length === 0) {
            throw mktErr("unavailable", "sina-boards members: node not found or empty", { detail: "unknown-node" });
          }
          collected.push.apply(collected, provSbMembersRows(arr));
          if (arr.length < PROV_SB_PAGE_NUM) { more = false; break; }   
          if (collected.length >= need) break;
          page++;
        }
        if (collected.length < need) more = false;                   
        return {
          rows: collected.slice(offset, need),
          hasMore: more && collected.length >= need,
          total: null,                                               
          providerTimestamp: null,
        };
      }
      if (cap === "instrument.search") {
        const params = request.params || {};
        const kw = params.keyword != null ? String(params.keyword).trim() : "";
        if (kw === "") return { results: [], providerTimestamp: null };   
        const limit = Math.min(20, Math.max(1, Math.floor(Number(params.limit)) || 20));
        const items = await fetchBoardList(cap, call);
        const results = [];
        for (const it of items) {
          if (it.name.indexOf(kw) < 0) continue;
          results.push({ symbol: it.sectorId, name: it.name, kind: "sector", providerSymbol: it.sectorId, currency: null });
          if (results.length >= limit) break;
        }
        return { results, providerTimestamp: null };
      }
      throw mktErr("unsupported", "sina-boards: capability not declared");
    } catch (e) {
      throw provWrapErr(e, "sina-boards", cap);
    }
  }

  return {
    id: "sina-boards",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}





















"use strict";

const PROV_EM_BASE = "https://emdatah5.eastmoney.com/dc/NXFXB";
const PROV_EM_UPDOWN_URL = PROV_EM_BASE + "/GetUpDownData";
const PROV_EM_HOTTHEME_URL = PROV_EM_BASE + "/GetHotTheme";
 
const PROV_EM_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

function provEmBjTimeMs(s) {
  const m = PROV_EM_TIME_RE.exec(String(s == null ? "" : s));
  if (!m) return null;
  const y = +m[1], mo = +m[2] - 1, d = +m[3], h = +m[4], mi = +m[5], se = +m[6];
  const ms = Date.UTC(y, mo, d, h, mi, se) - 8 * 3600 * 1000;   
  const back = new Date(ms + 8 * 3600 * 1000);                  
  return (back.getUTCFullYear() === y && back.getUTCMonth() === mo && back.getUTCDate() === d &&
    back.getUTCHours() === h && back.getUTCMinutes() === mi && back.getUTCSeconds() === se) ? ms : null;
}

 
function provEmBreadthParse(body) {
  if (!Array.isArray(body) || !body.length) {
    throw mktErr("parse", "eastmoney-emdatah5 breadth: unexpected envelope");
  }
  const row = body[0];
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw mktErr("parse", "eastmoney-emdatah5 breadth: row is not an object");
  }
  const up = provNum(row.up);
  const down = provNum(row.down);
  const asOf = provEmBjTimeMs(row.time);
  if (up == null || down == null) throw mktErr("parse", "eastmoney-emdatah5 breadth: up/down not numeric");
  if (asOf == null) throw mktErr("parse", "eastmoney-emdatah5 breadth: time unparseable");
   
  return {
    up,
    down,
    flat: null,
    limitUp: null,
    limitDown: null,
    amountTotal: null,
    asOf,
    coverage: {
      note: "t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失），不冒充涨跌停家数；flat 无总数依据恒 null",
    },
  };
}



function provEmHotThemeRows(arr) {
  const rows = [];
  for (const raw of arr) {
    const o = raw != null && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
    if (!o) continue;
    const categoryCode = typeof o.CategoryCode === "string" && o.CategoryCode !== "" ? o.CategoryCode : null;
    const categoryName = typeof o.CategoryName === "string" && o.CategoryName !== "" ? o.CategoryName : null;
    const changePercent = provNum(o.CZDF);
    const securityCode = typeof o.SecurityCode === "string" && o.SecurityCode !== "" ? o.SecurityCode : null;
    const securityName = typeof o.SecurityName === "string" && o.SecurityName !== "" ? o.SecurityName : null;
    if (categoryCode == null || categoryName == null || changePercent == null ||
      securityCode == null || securityName == null) continue;    
    rows.push({
      categoryCode,
      categoryName,
      changePercent,
      securityCode,
      securityName,
      szdf: provNum(o.SZDF),
    });
  }
  return rows;
}

function provEmHotThemeParse(body) {
  if (!Array.isArray(body) || !body.length) {
    throw mktErr("parse", "eastmoney-emdatah5 hotTheme: unexpected envelope");
  }
  const head = body[0];
  if (!head || typeof head !== "object" || Array.isArray(head) || !Array.isArray(head.Data) || !head.Data.length) {
    throw mktErr("parse", "eastmoney-emdatah5 hotTheme: Data is not a non-empty array");
  }
  const rows = provEmHotThemeRows(head.Data);
  if (!rows.length) throw mktErr("parse", "eastmoney-emdatah5 hotTheme: no usable rows");
   
  return { rows, asOf: null };
}

function mktEmdatah5Create(instruments) {   
  const manifest = {
    id: "eastmoney-emdatah5",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY["eastmoney-emdatah5"],
    attribution: "东方财富（牛熊风向标）",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "market.breadth", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 64 * 1024 } },
      { capability: "market.hotTheme", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
    ],
  };

  async function execute(request, call) {
    const cap = request.capability;
    try {
      if (cap !== "market.breadth" && cap !== "market.hotTheme") {
        throw mktErr("unsupported", "eastmoney-emdatah5: capability not declared");
      }
      const url = cap === "market.breadth" ? PROV_EM_UPDOWN_URL : PROV_EM_HOTTHEME_URL;
      const limitBytes = cap === "market.breadth" ? 64 * 1024 : 256 * 1024;
      const res = await call.transport.fetch(url, { method: "GET", limitBytes }, call);
      const body = provParseJson(provDecodeUtf8(res.bytes), "eastmoney-emdatah5 " + cap + " JSON 解析失败");
       
      return cap === "market.breadth"
        ? provEmBreadthParse(body)
        : provEmHotThemeParse(body);
    } catch (e) {
       
      throw provWrapErr(e, "eastmoney-emdatah5", cap);
    }
  }

  return {
    id: "eastmoney-emdatah5",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    execute,
  };
}





"use strict";

function mktCreateFlights() {
  const inflight = new Map();
  function merge(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
         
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
  const buckets = { quote: new Map(), intraday: new Map(), ohlc: new Map(), calendar: new Map(), news: new Map(), macro: new Map(), fundamental: new Map() };   
  const lastGood = new Map();   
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
    if (t - e.fetchedAt >= ttlMs) { b.delete(key); totalBytes -= e.bytes; return null; }   
    e.lastTouch = t;   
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

   
  function gate(key) {
    const v = st(key);
    const t = now();
    if (v.freeze === "auth") return { allowed: false, detail: "auth-frozen" };
    if (v.freeze === "quota") return { allowed: false, detail: "quota-paused" };
    if (v.freeze === "rate") {
      if (t < v.freezeUntil) return { allowed: false, detail: "rate-limit", retryAt: v.freezeUntil };
      v.freeze = null; v.freezeUntil = 0; v.failures = 0;   
    }
    if (v.state === "open") {
      if (t < v.openUntil) return { allowed: false, detail: "circuit-open", openUntil: v.openUntil };
      v.state = "probing"; v.probe = true; v.probeAt = t; v.stable = 0;   
      return { allowed: true, probe: true };
    }
    if (v.state === "probing") {
      if (v.probe) {
        


        if (t - v.probeAt < MKT_LIMITS.breaker.probeLeaseMs) return { allowed: false, detail: "circuit-open", probeBusy: true };
        v.probeAt = t; v.stable = 0;
        return { allowed: true, probe: true, probeLost: true };
      }
       
      return { allowed: true };
    }
    return { allowed: true };
  }

  

  function releaseProbe(key) {
    const v = st(key);
    if (v.state !== "probing" || !v.probe) return false;
    v.state = "open"; v.openUntil = now(); v.probe = false; v.stable = 0;
    return true;
  }

  function recordSuccess(key) {
    const v = st(key);
    if (v.state === "probing") {
      v.stable++;          
      v.probe = false;     
      if (v.stable >= 2) resetToClosed(v);   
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
    if (SVC_TRANSIENT_CODES.indexOf(code) < 0) return;   
    if (v.state === "probing") { toOpen(v); return; }    
    v.failures++;
    if (v.failures >= MKT_LIMITS.breaker.failureThreshold) toOpen(v);
  }

   
  function recordInconclusive(key) {
    const v = st(key);
    if (v.state === "probing") toOpen(v);
  }

   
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

  

  function snapshotsWithPrefix(prefix) {
    const out = [];
    for (const key of states.keys()) if (key.indexOf(prefix) === 0) out.push(snapshotFor(key));
    return out;
  }

  return { gate, recordSuccess, recordFailure, recordInconclusive, releaseProbe, resumeProfile, clear, snapshotFor, snapshotsWithPrefix };
}






"use strict";

function mktCreateBudget(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const store = opts && opts.budgetStore && typeof opts.budgetStore === "object" ? opts.budgetStore : null;
  const counts = new Map();   
  let globalDay = null;
  let globalCount = 0;
  let loaded = false;

  function bjDayOf(ms) {
    return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 10);
  }

   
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
    if (typeof s.day !== "string" || s.day !== bjDayOf(now())) return;   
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
      if (r && typeof r.then === "function") r.then(apply).catch(() => {   });
      else apply(r);
    } catch (e) {   }
  }

  function persist() {
    if (!store || typeof store.save !== "function") return;
    try {
      const r = store.save(snapshot());
      if (r && typeof r.catch === "function") r.catch(() => {   });
    } catch (e) {   }
  }

  return { limitOf, hasHeadroom, charge, count, usageOf, totalUsed, load, snapshot };
}












"use strict";








function mktCreateGates(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const globalLimit = MKT_LIMITS.concurrency.global;
  const perProviderLimit = MKT_LIMITS.concurrency.perProvider;
  let globalUsed = 0;
  const perProvider = new Map();
  const waiters = [];
  let lastWakeWasForeground = false;

   
  function dropWaiter(w) {
    const i = waiters.indexOf(w);
    if (i < 0) return false;
    waiters.splice(i, 1);
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (w.signal && w.onAbort) {
      try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) {   }
      w.onAbort = null;
    }
    return true;
  }

  function settleWaiter(w, result) {
    if (!dropWaiter(w)) return;
    try { w.resolve(result); } catch (e) {   }
  }

  function pump() {
    while (globalUsed < globalLimit && waiters.length) {
       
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
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) {   }
        w.onAbort = null;
      }
      globalUsed++;
      perProvider.set(w.providerId, (perProvider.get(w.providerId) || 0) + 1);
      try { w.resolve({ ok: true }); } catch (e) {   }
    }
  }

  function acquire(providerId, priority, waiterOpts) {
    const wo = waiterOpts == null ? {} : waiterOpts;
    return new Promise((resolve) => {
       
      if (wo.signal && wo.signal.aborted) { resolve({ ok: false, reason: "cancelled" }); return; }
       
      if (waiters.length >= MKT_LIMITS.queueMax) { resolve({ ok: false, reason: "queue-full" }); return; }
      const w = { providerId, priority: priority === 1 ? 1 : 0, resolve, signal: wo.signal || null, deadlineAt: wo.deadlineAt != null ? wo.deadlineAt : null, timer: null, onAbort: null };
      waiters.push(w);
      if (wo.signal) {
        w.onAbort = () => settleWaiter(w, { ok: false, reason: "cancelled" });
        wo.signal.addEventListener("abort", w.onAbort, { once: true });
      }
      if (w.deadlineAt != null) {
         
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

   
  function cancelAll() {
    const list = waiters.splice(0, waiters.length);
    for (const w of list) {
      if (w.timer) { clearTimeout(w.timer); w.timer = null; }
      if (w.signal && w.onAbort) {
        try { w.signal.removeEventListener("abort", w.onAbort); } catch (e) {   }
        w.onAbort = null;
      }
      try { w.resolve({ ok: false, reason: "cancelled" }); } catch (e) {   }
    }
    lastWakeWasForeground = false;
  }

  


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
  


  const marketClock = opts && typeof opts.marketClock === "function"
    ? opts.marketClock
    : (typeof mktGetTradingClock === "function" ? mktGetTradingClock : null);
  let timer = null;
  let disposed = false;
  let lastTickAt = now();
  const demands = new Map();   
  const nextAt = new Map();    
  const stalls = new Map();    

  


  function rotationExchangesOf(capability, instrumentId) {
    if (capability === "market.breadth" || capability === "market.hotTheme" || capability === "sector.list") return ["SSE"];   
    const ins = typeof mktInstrumentOf === "function" && instrumentId != null && instrumentId !== "" ? mktInstrumentOf(instrumentId) : null;
    const ex = ins && ins.exchange != null ? String(ins.exchange).trim().toUpperCase() : "";
    return ex ? [ex] : [];
  }

  

  function rotationFrozenAt(capability, instrumentId, t) {
    if (!marketClock) return false;
    if (MKT_ROTATION_CAPABILITIES.indexOf(capability) < 0) return false;
    const exchanges = rotationExchangesOf(capability, instrumentId);
    if (!exchanges.length) return false;
    for (const ex of exchanges) {
      let c = null;
      try { c = marketClock(ex, t); } catch (e) { c = null; }
      if (!c || c.status !== "closed") return false;   
    }
    return true;
  }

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

  

  function tick() {
    if (disposed) return;
    const t = now();
    const jumped = t - lastTickAt > MKT_LIMITS.sleepJumpMs;   
    lastTickAt = t;
    if (timer) { clearTimeout(timer); timer = null; }
    if (!collectDue) return;
     
    for (const [sid, d] of demands) {
      if (d.expiresAt != null && d.expiresAt <= t) demands.delete(sid);
    }
    const due = [];
    for (const d of demands.values()) {
      if (disposed) break;
      if (d.visibility === "hidden") continue;               
      if (!Array.isArray(d.capabilities)) continue;
      for (const cap of d.capabilities) {
        const ids = Array.isArray(d.ids) && d.ids.length ? d.ids : [null];
        for (const id of ids) {
          const key = cap + "|" + (id == null ? "" : id);
          let at = nextAt.get(key);
          if (at === undefined) at = 0;                      
          if (at <= t) {
            

            if (rotationFrozenAt(cap, id, t)) { nextAt.set(key, t + MKT_TTL.marketClosedRecheckMs); continue; }
            const interval = intervalForKey(cap, id == null ? "" : id, d) * (d.visibility === "background" ? MKT_TTL.backgroundMultiplier : 1);
            nextAt.set(key, t + interval);
            due.push({ demand: d, capability: cap, instrumentId: id });
          }
        }
      }
    }
    if (due.length) {
      try { collectDue(due); } catch (e) {   }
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












"use strict";

const SVC_MIN_REQUEST_MS = 500;   

function mktCreateRouter(env) {
  const now = env.now;
  const registryGet = env.registryGet;         
  const enabledGet = env.enabledGet;           
  const breaker = env.breaker;
  const budget = env.budget;
  const gates = env.gates;
  const metrics = env.metrics;
  const validate = env.validate;               
  const credentialGet = env.credentialGet;     
  const profileFor = env.profileFor;           

   
  function chainFor(capability, request) {
    const registry = registryGet();
    const enabled = enabledGet();
    const byId = new Map();
    for (const p of registry.providers) byId.set(p.id, p);
    

    const order = request.probe
      ? (byId.get(request.probe.providerId) ? [request.probe.providerId] : [])
      : request.onlyProvider
        ? (byId.get(request.onlyProvider) ? [request.onlyProvider] : [])
        : (registry.routes && registry.routes[capability] ? registry.routes[capability] : []);
    const chain = [];
    


    const batchIds = Array.isArray(request.instrumentIds) && request.instrumentIds.length ? request.instrumentIds : null;
    const declaresCap = (p) => (batchIds
      ? batchIds.some((id) => p.declares(capability, id))
      : p.declares(capability, request.instrumentId || null));
    for (const pid of order) {
      const p = byId.get(pid);
      if (!p || enabled[p.id] !== true) continue;
      if (!declaresCap(p)) {
        continue;                              
      }
      chain.push(p);
      if (chain.length >= MKT_LIMITS.candidatesMax) break;   
    }
    return chain;
  }

   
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

  












  async function attemptOn(p, request, attemptReq) {
    const profile = profileFor(p.id);
    const token = typeof env.fenceCapture === "function" ? env.fenceCapture(p.id, profile) : null;
     
    const market = attemptReq.market != null ? attemptReq.market : mktInstrumentMarket(attemptReq.instrument);
    const bkey = mktBreakerKey(p.id, request.capability, market, profile);
    const g = breaker.gate(bkey);
    

    const dropProbe = () => { if (g.probe) breaker.releaseProbe(bkey); };
     
    const probeBypass = !!request.probe && (g.detail === "circuit-open" || g.detail === "quota-paused");
    if (!g.allowed && !probeBypass) {
      const err = mktErr("unavailable", "provider unavailable", { detail: g.detail || "circuit-open" });
      if (g.retryAt != null) err.retryAt = g.retryAt;
      return { state: "err", err, skip: true };
    }
     
    const credMode = mktCredentialMode(p.id, p.manifest);
    const cred = credMode !== "none" ? credentialGet(profile) : null;
    if (credMode === "required" && !cred) {
      dropProbe();
      return { state: "err", err: mktErr("unconfigured", "credential missing for " + profile), skip: true };
    }
     
    if (!budget.hasHeadroom(p.id, request.capability)) {
      dropProbe();
      return { state: "err", err: mktErr("budget", "local daily budget reached"), skip: true };
    }
     
    const remaining = request.deadlineAt - now();
    if (remaining < SVC_MIN_REQUEST_MS) {
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }) };
    }
    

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
        

        return { state: "err", err: mktErr("cancelled", "provider cancelled while queued", { detail: "provider-cancelled" }), skip: true };
      }
      return { state: "cancelled" };             
    }
    const afterWait = request.deadlineAt - now();
    if (request.signal && request.signal.aborted) {
      gates.release(p.id);
      dropProbe();
      return { state: "cancelled" };             
    }
    if (token && typeof env.fenceValid === "function" && !env.fenceValid(token)) {
      

      gates.release(p.id);
      dropProbe();
      return { state: "err", err: mktErr("cancelled", "provider superseded", { detail: "provider-cancelled" }), skip: true };
    }
    if (afterWait < SVC_MIN_REQUEST_MS) {
      gates.release(p.id);
      dropProbe();
      return { state: "stop", err: mktErr("unavailable", "deadline exhausted", { detail: "deadline-exhausted" }), skip: true };
    }
    

    const attemptCtrl = typeof AbortController === "function" ? new AbortController() : null;
    let onPipelineAbort = null;
    if (attemptCtrl) {
      if (request.signal) {
        if (request.signal.aborted) { try { attemptCtrl.abort(); } catch (e) {   } }
        else {
          onPipelineAbort = () => { try { attemptCtrl.abort(); } catch (e) {   } };
          request.signal.addEventListener("abort", onPipelineAbort, { once: true });
        }
      }
      if (typeof env.tagInflight === "function") env.tagInflight(p.id, attemptCtrl);
    }
    const settleAttempt = () => {
      if (attemptCtrl && typeof env.untagInflight === "function") env.untagInflight(p.id, attemptCtrl);
      if (onPipelineAbort && request.signal) {
        try { request.signal.removeEventListener("abort", onPipelineAbort); } catch (e) {   }
      }
    };
    

    const cursorBound = !!(request.cursorBinding && request.cursorBinding.providerId === p.id);
    const reqParams = attemptReq.params && attemptReq.params.cursor != null && !cursorBound
      ? Object.assign({}, attemptReq.params, { cursor: null })
      : attemptReq.params;
    

    if (typeof env.upstreamAllowed === "function" && !env.upstreamAllowed()) {
      gates.release(p.id);
      dropProbe();
      settleAttempt();
      return { state: "cancelled" };
    }
    

    metrics.counters.upstreamRequests++;
    metrics.counters.providerExecutions++;
    const chargeHttp = () => {
      if (!budget.charge(p.id, request.capability)) return false;   
      metrics.counters.httpAttempts++;                              
      return true;
    };
    const call = {
      transport: env.transportGet(),
      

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
       
      if (attemptReq.capability === "quote.latest" && payload && typeof payload === "object" &&
          !Array.isArray(payload.quotes) && payload.quote && typeof payload.quote === "object") {
        payload = Object.assign({}, payload, { quotes: [payload.quote] });
      }
      metrics.recordLatency(Math.max(0, now() - t0));
      if (validate) validate(attemptReq.capability, payload, attemptReq);   
      gates.release(p.id);
      settleAttempt();
      

      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      if (!stale) breaker.recordSuccess(bkey);
      return { state: "ok", payload, profile, token, stale };
    } catch (e) {
      gates.release(p.id);
      settleAttempt();
      const err = e instanceof MarketError ? e : mktErr("network", "provider failed");
      if (err.code === "cancelled" || (request.signal && request.signal.aborted)) {
        breaker.recordInconclusive(bkey);
         
        if (request.signal && request.signal.aborted) {
          return { state: "cancelled", err: err.code === "cancelled" ? err : mktErr("cancelled") };
        }
        return { state: "err", err, skip: true };
      }
      const stale = !!token && typeof env.fenceValid === "function" && !env.fenceValid(token);
      


      if (!stale) breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });   
      if (err.code === "rate_limit" && err.retryAt == null && err.retryAfterMs != null) {
        err.retryAt = now() + err.retryAfterMs;   
      }
      if (!stale && SVC_TRANSIENT_CODES.indexOf(err.code) >= 0) metrics.counters.failures++;
      return { state: "err", err, skip: true, stale };   
    }
  }

  function chainTail(lastErr, fallbackFrom, cancelled, stale) {
    

    let finalErr = lastErr || mktErr("unavailable", "all candidates failed");
    if (finalErr.code === "budget") finalErr = mktErr("unavailable", "local budget exhausted", { detail: "budget" });
    return { ok: false, cancelled, fallbackFrom, error: finalErr, stale: stale === true };
  }

  async function run(request) {
     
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
        



        instrumentIds: request.instrumentIds || null,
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
      if (r.state === "stop") break;             
    }
    return chainTail(lastErr, fallbackFrom, cancelled, lastErrStale);
  }

  




  async function runBatch(request) {
    const ids = request.instrumentIds || [];
    const chains = batchChains(request);
    const cursor = new Map();
    const settled = new Map();                 
    const perFallback = new Map();             
    let pending = [];
    const singles = [];                       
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
    

    const singleRuns = singles.length ? Promise.all(singles.map((id) =>
      run(Object.assign({}, request, { capability: "quote.latest", instrumentId: id, instrumentIds: null, params: {} }))
        .then((r) => ({ id, r }))
        .catch((e) => ({ id, r: { ok: false, cancelled: false, fallbackFrom: [], error: e instanceof MarketError ? e : mktErr("network", "provider failed") } })))) : null;
    while (pending.length && !cancelled && !stopErr && guard++ <= MKT_LIMITS.candidatesMax + 1) {
      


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
          if (r.state === "stop" && !r.skip) {   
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
    for (const id of pending) {                  
      if (!settled.has(id)) settled.set(id, { err: stopErr || mktErr("unavailable", "all candidates failed"), providerId: chains.get(id)[cursor.get(id)] ? chains.get(id)[cursor.get(id)].id : null });
    }
    if (singleRuns) {
      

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
      if (!s) break;                             
       
      if (s.item) { anyOk = true; items.push({ instrumentId: id, item: s.item, providerId: s.providerId, fenceToken: s.token, fallback: perFallback.get(id) || [] }); }
      else {
        if (!firstErr) firstErr = s.err;
        items.push({ instrumentId: id, err: s.err, providerId: s.providerId, fallback: perFallback.get(id) || [] });
      }
    }
    if (!anyOk) {
       
      return chainTail(lastErr || firstErr || mktErr("unavailable", "all candidates failed"), fallbackFrom, false, lastErrStale);
    }
    return { ok: true, batch: true, items, fallbackFrom };
  }

  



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















"use strict";

function mktCreateService(deps) {
  const d = deps == null ? {} : deps;
  const now = typeof d.now === "function" ? d.now : Date.now;
  const jitter = typeof d.jitter === "function" ? d.jitter : Math.random;
  const log = d.log && typeof d.log === "object" ? d.log : { info() {}, warn() {}, error() {} };
  const onEvent = typeof d.onEvent === "function" ? d.onEvent : null;
  const mktCrypto = require("node:crypto");
  
  const admissionTable = d.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(d.admission) ? d.admission : []);
  const transportRef = d.transport || null;

  






  let consentMap = null;             
  function consentsInto(cfg) {
    if (cfg == null || mktIsOwn(cfg, "market_provider_consents") === undefined) { consentMap = null; return; }
    const c = mktIsOwn(cfg, "market_provider_consents");
    consentMap = c && typeof c === "object" && !Array.isArray(c) ? c : Object.create(null);
  }
  function consentAllows(rec) {
    if (consentMap === null) return true;                       
    const recCfg = mktIsOwn(consentMap, rec.id);
    if (!recCfg || typeof recCfg !== "object") return rec.admission === "APPROVED";   
    return recCfg.admission === rec.admission;                  
  }
  function consentedAdmissionTable() {
    if (consentMap === null) return admissionTable;
    const out = [];
    for (const rec of admissionTable) {
      if (rec && consentAllows(rec)) out.push(rec);
    }
    return out;
  }
  let lastConsentSig = null;         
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
  const epochs = new Map();          
  const sourceEpochs = new Map();    
  const credentials = new Map();     
  const enabledSet = Object.create(null);   
  let refreshBaseSeconds = 30;
  let routeOverride = null;
  const initialConfig = d.config == null ? {} : d.config;
  consentsInto(initialConfig);   
  lastConsentSig = consentSignature();
  

  function credentialPresent(profile) {
    const v = credentials.has(profile) ? credentials.get(profile) : null;
    return typeof v === "string" && v.length > 0;
  }
  

  function credentialSignature() {
    const parts = [];
    for (const rec of admissionTable) {
      const tracked = rec && (rec.needsCredential === true || mktIsOwn(MKT_CREDENTIAL_OPTIONAL, rec.id) === true);
      parts.push(tracked ? (credentialPresent(rec.id) ? "1" : "0") : ".");
    }
    return parts.join("");
  }
  let lastCredSig = credentialSignature();
  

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
  const demands = new Map();         
  
  
  const newsHandles = new Map();
  let subSeq = 0;
  let probeNotBefore = 0;           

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
    
    upstreamAllowed: typeof d.upstreamAllowed === "function" ? d.upstreamAllowed : null,
  });

  






  const svcPipelineOpts = () => ({
    bypassTtl: false, scenario: "chip", visibility: "visible", signal: null,
    deadlineAt: now() + MKT_LIMITS.queryTotalMs, priority: 0,
  });
  const fundsSvc = mktCreateFunds({
    now,
    cache,
    generation: () => generation,
    query: (capability, request) => {
      const ids = request && Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
      const rawQ = { capability, instrumentId: null, instrumentIds: ids, params: { instrumentIds: ids },
        requestId: "fundbatch", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
    queryOne: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "fundhistory", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
  });
  const disclosureSvc = mktCreateDisclosureService({
    run: (req) => router.run(Object.assign({
      priority: 0, signal: null, deadlineAt: now() + MKT_LIMITS.queryTotalMs,
      qualityRequirement: null, cursorBinding: null, probe: null,
    }, req)),
  });
  const sectorsSvc = mktCreateSectorsService({
    now,
    cache,
    generation: () => generation,
    query: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "sectors", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
  });
  

  const breadthSvc = mktCreateBreadth({
    now,
    generation: () => generation,
    query: (capability, request) => {
      const params = request && request.params ? request.params : {};
      const rawQ = { capability, instrumentId: null, instrumentIds: null, params,
        requestId: "breadth", qualityRequirement: null };
      return runPipeline(rawQ, capability, cacheKeyOf(capability, rawQ), null, svcPipelineOpts());
    },
  });

  function profileFor(providerId) {
    const p = mktIsOwn(MKT_CREDENTIAL_PROFILES, providerId);
    return p || "anon";
  }
  function epochOf(profile) {
    return epochs.has(profile) ? epochs.get(profile) : 0;
  }
  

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
      if (dm.generation !== generation) continue;                    
      if (Array.isArray(dm.capabilities) && dm.capabilities.indexOf(evt.capability) < 0) continue;
      if (Array.isArray(dm.ids) && dm.ids.length && evt.instrumentIds.length &&
        !evt.instrumentIds.some((id) => dm.ids.indexOf(id) >= 0)) continue;
      try { onEvent(Object.assign({}, evt, { subscriberId: dm.subscriberId })); } catch (e) {   }
    }
  }

  function emitSystem(type, providerId) {
    if (disposed || !onEvent) return;
    try {
      onEvent({ type, at: now(), generation, providerId: providerId || null, capability: null, instrumentIds: [] });
    } catch (e) {   }
  }

   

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
      




      capability !== "fund.search" && capability !== "fund.nav.latest" &&
      capability !== "fund.profile" && capability !== "disclosure.list" &&
      capability !== "sector.list" && capability !== "sector.members" &&
      capability !== "fund.nav.history" &&
       
      capability !== "market.breadth" && capability !== "market.hotTheme" &&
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
      


      const range = q.params && q.params.range ? q.params.range : "1d";
      const points = q.params && q.params.points != null ? q.params.points : "";
      return { bucket: "intraday", key: q.instrumentId + "|" + range + "|" + points, idKey: q.instrumentId + "|" + range + "|" + points };
    }
    if (capability === "chart.ohlc") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
       
      const interval = q.params && q.params.interval ? q.params.interval : "1d";
      const adjust = q.params && q.params.adjust ? q.params.adjust : "none";
      return { bucket: "ohlc", key: q.instrumentId + "|" + limit + "|" + interval + "|" + adjust, idKey: q.instrumentId + "|ohlc|" + limit + "|" + interval + "|" + adjust };   
    }
    if (capability === "macro.series") {
      const limit = q.params && q.params.limit != null ? q.params.limit : 120;
      return { bucket: "macro", key: q.instrumentId + "|" + limit, idKey: q.instrumentId + "|macro|" + limit };
    }
    if (capability === "fundamental.snapshot") {
      return { bucket: "fundamental", key: q.instrumentId, idKey: q.instrumentId + "|fundamental" };
    }
    


    if (capability === "fund.nav.latest") {
      const ids = (q.instrumentIds || []).slice().sort();
      return { bucket: "fundamental", key: "fundnavbatch|" + ids.join(","), idKey: "fundnavbatch|" + ids.join(",") };
    }
    if (capability === "fund.search") {
      return { bucket: "fundamental", key: "fundsearch|" + JSON.stringify(q.params || {}), idKey: "fundsearch|" + JSON.stringify(q.params || {}) };
    }
    if (capability === "fund.profile") {
      return { bucket: "fundamental", key: q.instrumentId + "|profile", idKey: q.instrumentId + "|profile" };
    }
    if (capability === "disclosure.list") {
      return { bucket: "fundamental", key: "dc|" + JSON.stringify(q.params || {}), idKey: "dc|" + JSON.stringify(q.params || {}) };
    }
    


    if (capability === "sector.list") {
      const k = "sectorlist|" + JSON.stringify(q.params || {});
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "sector.members") {
      const p = q.params || {};
      const k = (p.instrumentId != null ? String(p.instrumentId) : "") + "|members|" +
        (p.offset != null ? p.offset : 0) + "|" + (p.limit != null ? p.limit : "");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "fund.nav.history") {
      const p = q.params || {};
      const k = "fundhistory|" + String(p.instrumentId || "") + "|" + String(p.from || "") + "|" + String(p.to || "");
      return { bucket: "fundamental", key: k, idKey: k };
    }
    

    if (capability === "market.breadth") {
      const k = "breadth|" + (q.params && q.params.market ? q.params.market : "CN");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "market.hotTheme") {
      const k = "hottheme|" + (q.params && q.params.limit != null ? q.params.limit : "");
      return { bucket: "quote", key: k, idKey: k };
    }
    if (capability === "calendar.trading") {
      const ex = q.params && q.params.exchange ? String(q.params.exchange) : "";
      return { bucket: "calendar", key: "trading|" + ex, idKey: "cal:trading|" + ex };
    }
    if (capability === "calendar.economic") {
      const range = q.params && q.params.range ? q.params.range : "today";
      const kw = q.params && q.params.keyword ? q.params.keyword : "";
      

      const imp = q.params && q.params.minImportance != null ? q.params.minImportance : "";
       
      const win = q.params && q.params.fromMs != null ? "|" + q.params.fromMs + "-" + q.params.toMs : "";
      return { bucket: "calendar", key: range + "|" + kw + "|" + imp + win, idKey: "cal:" + range + "|" + kw + "|" + imp + win };
    }
    if (capability === "news.feed" || capability === "news.search") {
      const hash = svcStableHash(capability + "|" + JSON.stringify(q.params || {}));
      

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
    else if (capability === "calendar.economic") ttl = MKT_TTL.calendarMs;   
    else if (capability === "news.feed") ttl = MKT_TTL.newsMs;
    else if (capability === "news.search") ttl = MKT_TTL.newsSearchMs;
    else if (capability === "macro.series") ttl = 6 * 3600 * 1000;            
    else if (capability === "fundamental.snapshot") ttl = 6 * 3600 * 1000;    
    else if (capability === "calendar.trading") ttl = 6 * 3600 * 1000;
    


    else if (capability === "fund.nav.latest") ttl = MKT_TTL.fundNavMs;
    else if (capability === "fund.profile") ttl = MKT_TTL.fundNavMs;
    else if (capability === "fund.search") ttl = MKT_TTL.watchlistMs;
    else if (capability === "fund.nav.history") ttl = MKT_TTL.fundNavMs;
    else if (capability === "sector.list" || capability === "sector.members") ttl = MKT_TTL.watchlistMs;
     
    else if (capability === "market.breadth") ttl = MKT_TTL.breadthMs;
    else if (capability === "market.hotTheme") ttl = MKT_TTL.hotThemeMs;
    else if (capability === "disclosure.list") ttl = MKT_TTL.disclosureMs;
    else ttl = MKT_TTL.watchlistMs;
    if (visibility === "background") ttl *= MKT_TTL.backgroundMultiplier;
    return ttl;
  }

   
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

   

  function freshWarningFor(providerTimestamp, fetchedAt, warnings) {
    const fr = mktFreshnessOf(providerTimestamp, fetchedAt);
    if (fr === "delayed" && providerTimestamp != null && fetchedAt - providerTimestamp > MKT_LIMITS.freshness.delayedMs) {
      warnings.push("old-provider-time");
    }
    return fr;
  }

  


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
        if (lastPoint != null && bucketIdx >= 0) out.push(lastPoint);   
        bucketIdx = bi;
      }
      lastPoint = p;
    }
    if (lastPoint != null) out.push(lastPoint);
    return out;
  }

  


  function sparkView(buckets, data) {
    if (buckets == null || !data || !Array.isArray(data.points)) return data;
    return { instrumentId: data.instrumentId, range: data.range, buckets, points: downsamplePoints(data.points, buckets) };
  }

  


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
            marketStatus: a.marketStatus, marketSession: a.marketSession, marketVerified: a.marketVerified,   
            missingFields: a.missing, warnings: itemWarnings,
          },
        });
        for (const m of a.missing) missing.push(id + "." + m);
        for (const w of itemWarnings) if (warnings.indexOf(w) < 0) warnings.push(w);
        const rank = freshnessRank[a.freshness] != null ? freshnessRank[a.freshness] : 0;
        if (rank < worstRank) { worstRank = rank; worstFr = a.freshness; }
        if (a.providerTimestamp != null && (latest == null || a.providerTimestamp > latest)) latest = a.providerTimestamp;
      } else {
         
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
      freshness: worstRank === 99 ? "unknown" : worstFr,   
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
     
    if (capability === "chart.intraday") {
      const ins = mktInstrumentOf(q.instrumentId);
      const warnings = [];
      if (ins && ins.unitUnverified) warnings.push("unit-unverified");
      for (const w of payload.warnings || []) if (warnings.indexOf(w) < 0) warnings.push(w);
      const range = q.params && q.params.range ? q.params.range : "1d";
      const pt = payload.providerTimestamp;
      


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
      

      const nativePeriod = interval !== "1d" && bars.length > 0 && bars.every((b) => b && b.interval === interval);
      if (nativePeriod) {
        bars = bars.map((b) => ({
          timestamp: b.timestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
          adjustment: b.adjustment || adjustment, interval, session: b.session || "regular", barCount: null, partial: null,
        }));
      } else if (interval !== "1d") {
         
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
        
        
        providerTimestamp: last ? last.timestamp : null,
        freshness: "live",
        
        tradingDate: last ? mktTradingDate(ins ? ins.timezone : "UTC", last.timestamp + 12 * 3600e3) : null,
      };
    }
    if (capability === "calendar.economic") {
       
      const t = fetchedAt;
      const dayStart = Math.floor((t + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3;
      const range = q.params && q.params.range ? q.params.range : "today";
      const minImp = q.params && q.params.minImportance != null ? q.params.minImportance : null;
      const kw = q.params && q.params.keyword ? String(q.params.keyword).toLowerCase() : null;
       
      const lo = q.params && q.params.fromMs != null ? q.params.fromMs : range === "tomorrow" ? dayStart + 86400e3 : dayStart;
      const hi = q.params && q.params.toMs != null ? q.params.toMs
        : range === "week" ? dayStart + 7 * 86400e3 : range === "tomorrow" ? dayStart + 2 * 86400e3 : dayStart + 86400e3;
      


      const bestEv = Object.create(null);
      for (const raw of payload.events || []) {
        const e = svcCalendarEvent(raw);
        if (!e || e.scheduledAt < lo || e.scheduledAt >= hi) continue;   
        if (minImp != null && (e.importance == null || e.importance < minImp)) continue;
        if (kw && (e.title || "").toLowerCase().indexOf(kw) < 0 && (e.titleEn || "").toLowerCase().indexOf(kw) < 0) continue;
        const prev = bestEv[e.id];
        if (!prev || svcCalendarBetter(e, prev) > 0) bestEv[e.id] = e;
      }
      const events = Object.keys(bestEv).map((k) => bestEv[k]);
      events.sort((a, b) => a.scheduledAt - b.scheduledAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
       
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
       
      const windowMs = capability === "news.search" && q.params && q.params.range === "week" ? 7 * 86400e3
        : capability === "news.search" && q.params && q.params.range === "24h" ? 86400e3 : null;
      const allItems = (payload.items || []).filter((it) => windowMs == null || !it || it.publishedAt == null || fetchedAt - it.publishedAt <= windowMs);
      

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
    


    if (capability === "fund.nav.latest") {
      const navs = Array.isArray(payload.navs) ? payload.navs : [];
      const failures = Array.isArray(payload.failures) ? payload.failures : [];
      return {
        data: { navs, failures },
        status: navs.length ? "ok" : "partial",
        missing: failures.map((f) => (f && f.instrumentId != null ? String(f.instrumentId) : "")),
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: null,
        freshness: "unknown",
        tradingDate: null,
      };
    }
     
    if (capability === "fund.profile" || capability === "fund.search") {
      const pt = payload.providerTimestamp != null ? payload.providerTimestamp : null;
      const qualityWarnings = [];
      for (const w of payload.warnings || []) if (qualityWarnings.indexOf(String(w)) < 0) qualityWarnings.push(String(w));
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
    

    if (capability === "sector.list" || capability === "sector.members" || capability === "fund.nav.history") {
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: fetchedAt,
        freshness: "live",
        tradingDate: null,
      };
    }
    


    if (capability === "market.breadth") {
      const warnings = [];
      for (const w of payload.warnings || []) if (warnings.indexOf(String(w)) < 0) warnings.push(String(w));
      const pt = Number.isFinite(payload.asOf) ? payload.asOf : null;
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: warnings,
        providerTimestamp: pt,
        freshness: freshWarningFor(pt, fetchedAt, warnings),
        tradingDate: null,
      };
    }
    if (capability === "market.hotTheme") {
      return {
        data: payload,
        status: "ok",
        missing: [],
        warnings: [],
        qualityWarnings: [],
        providerTimestamp: fetchedAt,
        freshness: "live",
        tradingDate: null,
      };
    }
    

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
        if (p.price != null && Number.isFinite(p.price)) finitePrice = true;   
        last = p.timestamp;
      }
      if (!finitePrice) throw mktErr("invalid_data", "provider returned no finite-price points", { detail: "invalid-point" });
    } else if (capability === "chart.ohlc") {
      const bars = Array.isArray(payload.bars) ? payload.bars : null;
      if (!bars || !bars.length) throw mktErr("invalid_data", "provider returned no bars");
      let last = -Infinity;
       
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
    } else if (capability === "fund.nav.latest") {
       
      if (!Array.isArray(payload.navs) || !Array.isArray(payload.failures)) throw mktErr("invalid_data", "provider returned no navs");
    } else if (capability === "fund.profile") {
      if (!payload.profile || typeof payload.profile !== "object" || Array.isArray(payload.profile)) throw mktErr("invalid_data", "provider returned no profile");
    } else if (capability === "fund.search") {
      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "sector.list") {
      

      if (!Array.isArray(payload.items)) throw mktErr("invalid_data", "provider returned no items array");
    } else if (capability === "sector.members") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no rows array");
    } else if (capability === "fund.nav.history") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no rows array");
    } else if (capability === "market.breadth") {
      

      if (!Number.isFinite(payload.up) || !Number.isFinite(payload.down)) throw mktErr("invalid_data", "provider returned no breadth counts");
      if (!Number.isFinite(payload.asOf)) throw mktErr("invalid_data", "provider returned no breadth time");
    } else if (capability === "market.hotTheme") {
      if (!Array.isArray(payload.rows)) throw mktErr("invalid_data", "provider returned no hot theme rows");
    }
  }

  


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

  

  function newsHandleMint(providerId, queryHash, upstream) {
    let h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    while (newsHandles.has(h)) h = "mkn." + mktCrypto.randomBytes(21).toString("base64url");
    newsHandles.set(h, { providerId, queryHash, generation, expiresAt: now() + SVC_NEWS_HANDLE_TTL_MS, upstream: String(upstream) });
    while (newsHandles.size > SVC_NEWS_HANDLE_MAX) newsHandles.delete(newsHandles.keys().next().value);
    return h;
  }
   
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
     
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) {
      inflightCalls.add(ctrl);
      if (ctx.signal) {
        const onOuterAbort = () => { try { ctrl.abort(); } catch (e) {   } };
        if (ctx.signal.aborted) onOuterAbort();
        else ctx.signal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    try {
      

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
         
        onlyProvider: newsBoundProvider || (upstreamParams && typeof upstreamParams.source === "string" && upstreamParams.source ? upstreamParams.source : null),
      };
      const routed = capability === "quote.batch" && unknownIds.length && !routableIds.length
        ? { ok: true, batch: true, items: [], fallbackFrom: [] }   
        : capability === "calendar.economic" && !q.probe
          ? await calendarMerge(routerRequest)                     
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
      

      if (lastCode === "quota" && routed.stale !== true) emitSystem("quota", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
      if (lastCode === "auth" && routed.stale !== true) emitSystem("auth", routed.fallbackFrom[routed.fallbackFrom.length - 1]);
       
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

     
    const fetchedAt = now();
    const assembled = capability === "quote.batch" && routed.batch
      ? assembleBatchItems(q, routed, fetchedAt, unknownIds)
      : assemblePayload(q, capability, routed.payload, fetchedAt);
    const data = assembled.data;   
    if (capability === "news.feed") {
      




      if (newsReset || (newsBoundProvider != null && routed.providerId !== newsBoundProvider)) data.reset = true;
      if (!data.hasMore || assembled.cursor == null) data.cursor = null;
      else data.cursor = newsHandleMint(routed.providerId, ck.queryHash, assembled.cursor);   
    }
    const timing = { fetchedAt, providerTimestamp: assembled.providerTimestamp, tradingDate: assembled.tradingDate };
    

    const entryTtl = capability === "calendar.economic"
      ? mktDynamicCalendarTtlMs(Array.isArray(data) ? data : [], fetchedAt, 30e3)
      : null;
    


    let stillCurrent = !disposed;
    if (capability === "quote.batch" && routed.batch) {
      if (routed.items.some((e) => e.item && !fenceTokenValid(e.fenceToken))) stillCurrent = false;
    } else {
      const tokens = Array.isArray(routed.fenceTokens) ? routed.fenceTokens : [routed.fenceToken];
      if (tokens.some((t) => !fenceTokenValid(t))) stillCurrent = false;
    }
     
    if (q.probe && routed.ok && fenceTokenValid(routed.fenceToken)) breaker.resumeProfile(profileFor(q.probe));
    if (stillCurrent) {
      
      
      cache.set(ck.bucket, ck.key, { data, timing, providerId: routed.providerId, status: assembled.status, missing: assembled.missing, freshness: assembled.freshness, entryTtl }, fetchedAt);
      cache.setLastGood(capability + "|" + ck.idKey, { data, timing, generation, providerId: routed.providerId });
      

      emitUpdate({ capability, instrumentIds: Array.isArray(q.instrumentIds) && q.instrumentIds.length ? q.instrumentIds.slice() : (q.instrumentId != null ? [q.instrumentId] : []), providerId: routed.providerId });
    }
    const out = mktMakeResult(sparkView(sparkBuckets, data), {
      source: { providerId: routed.providerId, fallbackFrom: routed.fallbackFrom || [] },
      timing,
      quality: { status: assembled.status, freshness: assembled.freshness, marketStatus: assembled.marketStatus, marketSession: assembled.marketSession, marketVerified: assembled.marketVerified, missingFields: assembled.missing, warnings: assembled.warnings.concat(assembled.qualityWarnings) },
      error: null,
      generation,
    });
    if (capability === "calendar.economic" && Array.isArray(routed.sources)) out.sources = routed.sources.slice();   
    return out;
    } finally {
      if (ctrl) inflightCalls.delete(ctrl);
    }
  }

  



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

   
  function finnhubUsKindOf(type) {
    const t = String(type == null ? "" : type).toLowerCase();
    if (t === "common stock" || t === "reit" || t === "adr") return "equity";
    if (t === "etp" || t === "etf") return "etf";
    if (t === "index") return "index";
    return null;
  }
  const FINNHUB_US_MIC = ["XNYS", "XNAS", "XASE", "ARCX", "BATS", "XBOS", "XCHI", "XNGS", "XNMS"];

  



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
      
      
      
      candidateId = finnhubUsKindOf(o.type) + ":US:" + o.symbol;
    } else if (providerId === "sina-boards" && itype === "sector" && typeof o.symbol === "string" &&
               /^[A-Za-z0-9._-]{1,32}$/.test(o.symbol)) {
      
      
      candidateId = "sector:SINA:" + o.symbol;
    } else if (providerId === "tiantian" && itype === "fund" && typeof o.symbol === "string" && /^[0-9]{6}$/.test(o.symbol)) {
      
      candidateId = "fund:CN:" + o.symbol;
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

   

  


  async function fundsNavLatestResult(q, opts) {
    const ids = Array.isArray(q.instrumentIds) ? q.instrumentIds : [];
    const envelopes = await fundsSvc.navLatest(ids, { bypassCache: !!(opts && opts.bypassTtl) });
    const navs = [];
    const failures = [];
    let src = null;
    let timing = null;
    let lastErr = null;
    for (let i = 0; i < ids.length; i++) {
      const e = envelopes[i];
      const nav = e && e.error == null && e.data != null && e.data.instrumentId === ids[i] ? e.data : null;
      if (nav) {
        navs.push(nav);
        if (src == null) src = e.source || null;
        if (timing == null) timing = e.timing || null;
        continue;
      }
      const err = e && e.error ? e.error : null;
      if (err) lastErr = err;
      failures.push({ instrumentId: ids[i], code: err ? err.code : "unavailable", message: err ? err.message : "fund nav: no row" });
    }
    const status = ids.length && navs.length === ids.length ? "ok" : (navs.length ? "partial" : "unavailable");
    return mktMakeResult({ navs, failures }, {
      source: src || { providerId: null, fallbackFrom: [] },
      timing: timing || { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
      quality: {
        status,
        freshness: timing ? mktFreshnessOf(timing.providerTimestamp, timing.fetchedAt) : "unknown",
        missingFields: failures.map((f) => f.instrumentId),
        warnings: [],
      },
      error: navs.length ? null : (lastErr ? { code: lastErr.code, message: lastErr.message, retryAt: lastErr.retryAt }
        : { code: "unavailable", message: "fund nav: no rows", retryAt: null }),
      generation,
    });
  }

  



  async function disclosureQuery(q, opts) {
    const ck = cacheKeyOf("disclosure.list", q);
    const ttl = ttlMsFor("disclosure.list", opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = await disclosureSvc.list(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "disclosure failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = { list: r.list, date: r.date, rows: r.rows, page: r.page, sources: r.sources, coverage: r.coverage };
    const providerId = Array.isArray(r.sources) && r.sources.length ? r.sources[0] : null;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: "live" }, fetchedAt);
    emitUpdate({ capability: "disclosure.list", instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null },
      quality: { status: "ok", freshness: "live", missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  


  async function sectorsQuery(q, opts, members) {
    const capability = members ? "sector.members" : "sector.list";
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = members ? await sectorsSvc.members(q.params) : await sectorsSvc.list(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "sectors failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = members
      ? { instrumentId: r.instrumentId, taxonomy: r.taxonomy, sectorId: r.sectorId, asOf: r.asOf, rows: r.rows, page: r.page, hasMore: r.hasMore }
      : { taxonomy: r.taxonomy, type: r.type, taxonomies: r.taxonomies, items: r.items, flow: r.flow };
    const providerId = r.source && r.source.providerId != null ? r.source.providerId : null;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: "live" }, fetchedAt);
    emitUpdate({ capability, instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: fetchedAt, tradingDate: null },
      quality: { status: "ok", freshness: "live", missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  

  async function fundsHistoryResult(q, opts) {
    const p = q.params || {};
    return fundsSvc.history(String(p.instrumentId || ""), p.from, p.to, { bypassCache: !!(opts && opts.bypassTtl) });
  }

  



  async function breadthQuery(q, opts, hot) {
    const capability = hot ? "market.hotTheme" : "market.breadth";
    const ck = cacheKeyOf(capability, q);
    const ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, ttl);
      if (hit) {
        metrics.counters.cacheHits++;
        return mktMakeResult(hit.value.data, {
          source: { providerId: hit.value.providerId || null, fallbackFrom: [] },
          timing: hit.value.timing,
          quality: { status: hit.value.status || "ok", freshness: hit.value.freshness || "unknown", missingFields: [], warnings: [] },
          error: null,
          generation,
        });
      }
    }
    const r = hot ? await breadthSvc.hotTheme(q.params) : await breadthSvc.breadth(q.params);
    if (!r || r.ok !== true) {
      const err = r && r.error ? r.error : null;
      return mktMakeResult(null, {
        source: { providerId: null, fallbackFrom: Array.isArray(r && r.fallbackFrom) ? r.fallbackFrom : [] },
        timing: { fetchedAt: now(), providerTimestamp: null, tradingDate: null },
        quality: { status: "unavailable", freshness: "unknown" },
        error: err ? { code: err.code, message: err.message, retryAt: err.retryAt } : { code: "unavailable", message: "breadth failed", retryAt: null },
        generation,
      });
    }
    const fetchedAt = now();
    const data = hot
      ? { rows: r.rows, asOf: r.asOf }
      : { up: r.up, down: r.down, flat: r.flat, limitUp: r.limitUp, limitDown: r.limitDown, amountTotal: r.amountTotal, asOf: r.asOf, coverage: r.coverage };
    const providerId = r.source && r.source.providerId != null ? r.source.providerId : null;
    const pt = r.timing && Number.isFinite(r.timing.providerTimestamp) ? r.timing.providerTimestamp : fetchedAt;
    cache.set(ck.bucket, ck.key, { data, timing: { fetchedAt, providerTimestamp: pt, tradingDate: null }, providerId, status: "ok", missing: [], freshness: (r.quality && r.quality.freshness) || "live" }, fetchedAt);
    emitUpdate({ capability, instrumentIds: [], providerId });
    return mktMakeResult(data, {
      source: { providerId, fallbackFrom: [] },
      timing: { fetchedAt, providerTimestamp: pt, tradingDate: null },
      quality: { status: "ok", freshness: hot ? "live" : ((r.quality && r.quality.freshness) || "live"), missingFields: [], warnings: [] },
      error: null,
      generation,
    });
  }

  async function query(queryArg, optsArg) {
    const opts = optsArg == null ? {} : optsArg;
    metrics.counters.queries++;
    if (disposed || !enabled) return errorResult("disabled", "market module disabled");
    const v = validateQuery(queryArg);
    if (!v.ok) return errorResult("invalid_data", "invalid query: " + v.reason);
    const q = v.query;

     
    if (q.capability === "instrument.search") return searchInstruments(q, opts);
    if (q.capability === "trading.clock") return localClock(q);
    


    if (q.capability === "fund.nav.latest") return fundsNavLatestResult(q, opts);
    if (q.capability === "disclosure.list") return disclosureQuery(q, opts);
    if (q.capability === "sector.list") return sectorsQuery(q, opts, false);
    if (q.capability === "sector.members") return sectorsQuery(q, opts, true);
    if (q.capability === "fund.nav.history") return fundsHistoryResult(q, opts);
     
    if (q.capability === "market.breadth") return breadthQuery(q, opts, false);
    if (q.capability === "market.hotTheme") return breadthQuery(q, opts, true);
    

    if (q.instrumentId && !mktInstrumentOf(q.instrumentId) && q.capability !== "quote.batch") {
      return errorResult("unsupported", "unknown instrument: " + q.instrumentId);
    }

    let capability = q.capability;
    let sparkBuckets = null;
    if (q.capability === "chart.sparkline") {
      capability = "chart.intraday";                       
      sparkBuckets = q.params.buckets != null ? q.params.buckets : 24;
    }

    

    const orderBatchToRequest = (data) => {
      if (capability !== "quote.batch" || !Array.isArray(data) || !Array.isArray(q.instrumentIds) || data.length === 0) return data;
      const byId = new Map();
      for (const e of data) if (e && e.instrumentId != null) byId.set(e.instrumentId, e);
      const out = [];
      for (const id of q.instrumentIds) { const e = byId.get(id); if (e) out.push(e); }
      return out.length === data.length ? out : data;   
    };
    const ck = cacheKeyOf(capability, q);
    let ttl = ttlMsFor(capability, opts.scenario, opts.visibility);
    if (!opts.bypassTtl) {
      const hit = cache.get(ck.bucket, ck.key, capability === "calendar.economic" ? MKT_TTL.calendarMs : ttl);
       
      if (hit && capability === "calendar.economic") {
        const eff = hit.value.entryTtl != null ? hit.value.entryTtl : ttl;
        if (now() - hit.value.timing.fetchedAt >= eff) { cache.del(ck.bucket, ck.key); ttl = eff; }
        else ttl = eff;
      }
      if (hit && !(capability === "calendar.economic" && now() - hit.value.timing.fetchedAt >= (hit.value.entryTtl != null ? hit.value.entryTtl : MKT_TTL.calendarMs))) {
        const hv = hit.value;
        const storedFreshness = hv.freshness != null ? hv.freshness : mktFreshnessOf(hv.timing.providerTimestamp, hv.timing.fetchedAt);
        


        const freshOk = q.qualityRequirement !== "fresh" ||
          (storedFreshness === "live" && mktFreshnessOf(hv.timing.providerTimestamp, now()) === "live");
        if (freshOk) {
          metrics.counters.cacheHits++;
          const hitData = capability === "quote.batch" ? orderBatchToRequest(hv.data) : sparkView(sparkBuckets, hv.data);
          return mktMakeResult(hitData, {
            source: { providerId: hv.providerId || null, fallbackFrom: [] },
            timing: hv.timing,                        
            quality: {
              status: hv.status || "ok",              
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

  






  async function refresh(specArg) {
    const spec = specArg != null && typeof specArg === "object" && !Array.isArray(specArg) ? specArg : {};
    const scope = typeof spec.scope === "string" ? spec.scope : "";
    const tasks = [];
    

    const period = typeof spec.period === "string" && spec.period ? spec.period : null;
    const klinePeriod = period === "1d" || period === "1w" || period === "1M";
    if (scope === "chip") {
      const id = typeof spec.instrumentId === "string" && spec.instrumentId ? spec.instrumentId : MKT_DEFAULT_CHIP_INSTRUMENT;
      tasks.push({ capability: "quote.latest", instrumentId: id, params: {} });
    } else if (scope === "watchlist" || scope === "quotes") {
       
      const ids = [];
      const raw = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of raw) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      for (let i = 0; i < ids.length; i += MKT_LIMITS.batchMax) {   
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
    } else if (scope === "funds") {
      

      const ids = [];
      const rawIds = Array.isArray(spec.instrumentIds) ? spec.instrumentIds : [];
      for (const x of rawIds) {
        if (typeof x === "string" && x && ids.indexOf(x) < 0) ids.push(x);
      }
      if (!ids.length) return [];
      for (let i = 0; i < ids.length; i += MKT_LIMITS.batchMax) {
        tasks.push({ capability: "fund.nav.latest", params: { instrumentIds: ids.slice(i, i + MKT_LIMITS.batchMax) } });
      }
    } else if (scope === "dataCenter") {
       
      if (typeof spec.list !== "string" || !spec.list) {
        return [errorResult("invalid_data", "dataCenter refresh needs list")];
      }
      const p = { list: spec.list };
      if (typeof spec.date === "string" && spec.date) p.date = spec.date;
      tasks.push({ capability: "disclosure.list", params: p });
    } else if (scope === "sectors") {
       
      tasks.push({ capability: "sector.list", params: { taxonomy: "SINA", type: "industry", limit: 100 } });
    } else {
      return [errorResult("invalid_data", "unknown refresh scope")];   
    }
    const results = [];
    for (const t of tasks) {
      results.push(await query({ capability: t.capability, instrumentId: t.instrumentId, params: t.params, requestId: "refresh" }, { bypassTtl: true, scenario: "chip" }));
    }
    return results;
  }

   

  


  const SVC_SCHEDULABLE = ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc", "calendar.economic", "news.feed", "news.search",
    "fund.nav.latest", "disclosure.list", "sector.list", "market.breadth", "market.hotTheme"];

  const scheduler = mktCreateScheduler({
    now,
     
    marketClock: typeof d.marketClock === "function" ? d.marketClock : null,
    intervalFor(capability, id, demand) {
      if (capability === "chart.intraday") return MKT_TTL.intradayMs;
      if (capability === "chart.ohlc") return MKT_TTL.ohlcMs;
      if (capability === "calendar.economic") return MKT_TTL.calendarMs;
      if (capability === "news.feed") return MKT_TTL.newsMs;
      if (capability === "news.search") return MKT_TTL.newsSearchMs;
      if (capability === "fund.nav.latest") return MKT_TTL.fundNavMs;
      if (capability === "disclosure.list") return MKT_TTL.disclosureMs;
       
      if (capability === "sector.list") return MKT_TTL.sectorListMs;
      if (capability === "sector.flow") return MKT_TTL.sectorFlowMs;
       
      if (capability === "market.breadth") return MKT_TTL.breadthMs;
      if (capability === "market.hotTheme") return MKT_TTL.hotThemeMs;
       
      if (capability === "quote.batch" && demand && Array.isArray(demand.fastIds) && id != null && demand.fastIds.indexOf(id) >= 0) {
        return refreshBaseSeconds * 1000;
      }
      if (capability === "quote.batch") return MKT_TTL.watchlistMs;
      return refreshBaseSeconds * 1000;
    },
    collectDue(due) {
      


      const batchBySubscriber = new Map();
      for (const item of due) {
        if (disposed || !enabled) break;
        if (SVC_SCHEDULABLE.indexOf(item.capability) < 0) continue;
        

        if (item.capability === "quote.batch" || item.capability === "fund.nav.latest") {
          let entry = batchBySubscriber.get(item.demand.subscriberId);
          if (!entry) { entry = { item, ids: [], capability: item.capability }; batchBySubscriber.set(item.demand.subscriberId, entry); }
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
          .catch(() => {   });
      }
      for (const entry of batchBySubscriber.values()) {
        const item = entry.item;
        const batchCap = entry.capability;
        const ids = entry.ids.length ? entry.ids : (Array.isArray(item.demand.ids) ? item.demand.ids.slice() : []);
        if (!ids.length) continue;
        

        const fastSet = batchCap === "quote.batch" && Array.isArray(item.demand.fastIds) ? item.demand.fastIds : [];
        const normalIds = [];
        const fastIds = [];
        for (const id of ids) (fastSet.indexOf(id) >= 0 ? fastIds : normalIds).push(id);
        const chunks = [];
        for (let i = 0; i < normalIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: normalIds.slice(i, i + MKT_LIMITS.batchMax), fast: false });
        for (let i = 0; i < fastIds.length; i += MKT_LIMITS.batchMax) chunks.push({ ids: fastIds.slice(i, i + MKT_LIMITS.batchMax), fast: true });
        for (const ch of chunks) {
        const chunk = ch.ids;   
        const q = { capability: batchCap, params: { instrumentIds: chunk }, requestId: "sched" };
        query(q, { scenario: "chip", visibility: item.demand.visibility, priority: item.demand.priority === 1 ? 1 : 0, bypassTtl: ch.fast })
          .then((r) => {
            




            if (batchCap === "fund.nav.latest" && r && r.data && Array.isArray(r.data.navs)) {
              const ts = r.timing && r.timing.fetchedAt != null ? r.timing.fetchedAt : null;
              for (const nav of r.data.navs) {
                if (nav && nav.instrumentId != null) scheduler.noteResult(batchCap, nav.instrumentId, ts);
              }
              for (const f of r.data.failures || []) {
                if (f && f.instrumentId != null) scheduler.noteResult(batchCap, f.instrumentId, null);
              }
              return;
            }
            if (r && Array.isArray(r.data)) {
              for (const row of r.data) {
                if (row && row.instrumentId != null) {
                  scheduler.noteResult(batchCap, row.instrumentId, row.timing && row.timing.providerTimestamp != null ? row.timing.providerTimestamp : null);
                }
              }
              return;
            }
            const ts = r && r.timing ? r.timing.providerTimestamp : null;
            for (const id of chunk) scheduler.noteResult(batchCap, id, ts);
          })
          .catch(() => {   });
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
      filtered,                                  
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

   

  function abortAllInflight() {
    for (const c of Array.from(inflightCalls)) {
      try { c.abort(); } catch (e) {   }
    }
  }
  const inflightCalls = new Set();
  

  const inflightByProvider = new Map();
  function abortProviderInflight(providerId) {
    const set = inflightByProvider.get(providerId);
    if (set) {
      for (const c of Array.from(set)) {
        try { c.abort(); } catch (e) {   }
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
    generation++;                                   
    for (const key of Array.from(epochs.keys())) epochs.set(key, epochs.get(key) + 1);
    abortAllInflight();
    gates.cancelAll();
    flights.clear();
    scheduler.clearDemands();                       
    demands.clear();                                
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
      market_provider_consents: cfg.market_provider_consents,   
    });
    

    let customChanged = false;
    if (cfg.market_instruments_custom !== undefined) {
      const custom = mktRegisterCustomInstruments(Array.isArray(cfg.market_instruments_custom) ? cfg.market_instruments_custom : []);
      customOwned = true;
      customChanged = custom.added > 0 || custom.removed > 0 || custom.updated > 0;
      if (customChanged) { cache.clear(); newsHandles.clear(); }
    }
    rebuildRegistry(prevRoutes, prevEnabled, customChanged);
    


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

  



  function rebuildRegistry(prevRoutes, prevEnabled, force) {
    if (d.registry) return;
    const sig = consentSignature();
    const consentChanged = sig !== lastConsentSig;   
    lastConsentSig = sig;
    const credSig = credentialSignature();
    const credChanged = credSig !== lastCredSig;     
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
    bumpEpoch(p);                    
    breaker.resumeProfile(p);        
    

    try { rebuildRegistry(routeOverride, Object.assign({}, enabledSet), false); } catch {   }
    emitSystem("auth", null);
  }

  function dispose() {
    if (disposed) return;
    disable();
    disposed = true;
    scheduler.dispose();
    gates.cancelAll();
    flights.clear();
    cache.clear();                   
    breaker.clear();
    newsHandles.clear();
    if (customOwned) { mktRegisterCustomInstruments([]); customOwned = false; }   
  }

  

  function clearCache() {
    cache.clear();
    newsHandles.clear();
  }

  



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
     
    if (r.error) return errorResult(r.error.code, r.error.message, { providerId, retryAt: r.retryAt });
    return r;
  }

   

  function health() {
    const t = now();
    const lat = metrics.percentiles();
    const providers = [];
    for (const p of registry.providers) {
      let worst = "closed";
      let openUntil = null;
      let halfOpenProbe = false;
       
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
      

      let limit = null;
      for (const c of (p.manifest.capabilities || [])) {
        const cl = budget.limitOf(p.id, c.capability);
        if (cl != null) limit = (limit || 0) + cl;   
      }
      let admission = "BLOCKED";
      for (const rec of admissionTable) {
        if (rec && rec.id === p.id) { admission = rec.admission; break; }
      }
      providers.push({
        id: p.id,
        admission,
        enabled: enabledSet[p.id] === true,
        consentOk: true,   
        circuit: { state: worst, openUntil, halfOpenProbe },
        budget: { used: u.used, limit, day: u.day },
        usage: { day: u.day, counts: u.counts },
      });
    }
    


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
        providerExecutions: metrics.counters.providerExecutions,   
        httpAttempts: metrics.counters.httpAttempts,               
        queueFull: metrics.counters.queueFull,                     
      },
      latency: { p50Ms: lat.p50Ms, p95Ms: lat.p95Ms },
      updatedAt: t,
    };
  }

   
  function __internals() {
    return { cache, flights, breaker, budget, gates, metrics, scheduler, demands, newsHandles, epochs, credentials, enabledSet,
      get registry() { return registry; } };   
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





function restampLastGoodBatch(capability, data, failure) {
  if (capability !== "quote.batch" || !Array.isArray(data)) return data;
  return data.map((env) => {
    if (env == null || typeof env !== "object" || env.quote == null) return env;
    const q = env.quality && typeof env.quality === "object" ? env.quality : {};
    const warnings = (Array.isArray(q.warnings) ? q.warnings : []).concat(["last-good"]);   
    return Object.assign({}, env, {
      quality: Object.assign({}, q, { status: "partial", freshness: "stale", warnings }),
      error: failure,
    });
  });
}

 
function svcStableHash(s) {
  let h = 0x811c9dc5;
  const str = String(s == null ? "" : s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}


"use strict";

function mktCreateMetrics(opts) {
  const now = opts && typeof opts.now === "function" ? opts.now : Date.now;
  const capacity = MKT_LIMITS.latencySamples;
  const ring = new Float64Array(capacity);
  let ringN = 0;
  let ringPos = 0;
  

  const counters = { queries: 0, upstreamRequests: 0, cacheHits: 0, failures: 0, inflight: 0, queued: 0, providerExecutions: 0, httpAttempts: 0, queueFull: 0 };

  function recordLatency(ms) {
    ring[ringPos] = ms;
    ringPos = (ringPos + 1) % capacity;
    if (ringN < capacity) ringN++;
  }

   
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














"use strict";

const SVC_FUND_NAV_BUCKET = "fundamental";       
const SVC_FUND_NAV_KEY = "fundnav|";
const SVC_FUND_HIST_KEY = "fundhistory|";
const SVC_FUND_HIST_SPAN_MAX_DAYS = 1096;        

function mktCreateFunds(env) {
  const now = env.now;
  const query = env.query;                       
  const queryOne = env.queryOne;                 
  const cache = env.cache;                       
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

  function navEnvelope(id, data, src, timing, quality, error) {
    return mktMakeResult(data, {
      source: src,
      timing,
      quality,
      error,
      generation: generationOf(),
    });
  }

  


  async function navLatest(instrumentIds, opts) {
    const skipCache = opts != null && opts.bypassCache === true;
    const ids = Array.isArray(instrumentIds) ? instrumentIds.filter((x) => typeof x === "string" && x !== "") : [];
    if (!ids.length) {
      return [navEnvelope(null, null, { providerId: null }, { fetchedAt: now(), providerTimestamp: null },
        { status: "unavailable", freshness: "unknown" }, { code: "invalid_data", message: "fund nav: instrumentIds required", retryAt: null })];
    }
    const out = new Array(ids.length);
    const missingIdx = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!mktFundCodeOf(id)) {
        out[i] = navEnvelope(id, null, { providerId: null }, { fetchedAt: now(), providerTimestamp: null },
          { status: "unavailable", freshness: "unknown" }, { code: "unsupported", message: "fund nav: not a fund instrument", retryAt: null });
        continue;
      }
      if (!skipCache) {
        const hit = cache.get(SVC_FUND_NAV_BUCKET, SVC_FUND_NAV_KEY + id, MKT_TTL.fundNavMs);
        if (hit) {
          out[i] = navEnvelope(id, hit.value.data, { providerId: hit.value.providerId }, hit.value.timing,
            { status: hit.value.status, freshness: hit.value.freshness }, null);
          continue;
        }
      }
      missingIdx.push(i);
    }
    if (missingIdx.length) {
      const routed = await query("fund.nav.latest", { instrumentIds: missingIdx.map((i) => ids[i]) });
      const routedSrc = routed && routed.source ? routed.source : { providerId: null, fallbackFrom: [] };
      const routedTiming = routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null };
      const byId = new Map();
      const navsArr = routed && routed.data && Array.isArray(routed.data.navs) ? routed.data.navs : [];
      for (const nav of navsArr) {
        if (nav && typeof nav.instrumentId === "string") byId.set(nav.instrumentId, nav);
      }
      const failById = new Map();
      const failArr = routed && routed.data && Array.isArray(routed.data.failures) ? routed.data.failures : [];
      for (const f of failArr) {
        if (f && typeof f.instrumentId === "string") failById.set(f.instrumentId, f);
      }
      for (const i of missingIdx) {
        const id = ids[i];
        const nav = byId.get(id);
        if (nav) {
          const freshness = mktFreshnessOf(routedTiming.providerTimestamp, routedTiming.fetchedAt);
          cache.set(SVC_FUND_NAV_BUCKET, SVC_FUND_NAV_KEY + id,
            { data: nav, timing: routedTiming, providerId: routedSrc.providerId, status: "ok", missing: [], freshness },
            routedTiming.fetchedAt);
          out[i] = navEnvelope(id, nav, routedSrc, routedTiming, { status: "ok", freshness }, null);
          continue;
        }
        const f = failById.get(id);
        const err = f ? { code: f.code, message: f.message, retryAt: null }
          : routed && routed.error ? { code: routed.error.code, message: routed.error.message, retryAt: routed.error.retryAt }
            : { code: "unavailable", message: "fund nav: no row", retryAt: null };
        out[i] = navEnvelope(id, null, routedSrc, routedTiming, { status: "unavailable", freshness: "unknown" }, err);
      }
    }
    return out;
  }

  

  async function history(instrumentId, from, to, opts) {
    const skipCache = opts != null && opts.bypassCache === true;
    const id = typeof instrumentId === "string" ? instrumentId : "";
    const fail = (code, message, detail) => navEnvelope(id, null, { providerId: null },
      { fetchedAt: now(), providerTimestamp: null }, { status: "unavailable", freshness: "unknown" },
      Object.assign({ code, message, retryAt: null }, detail != null ? { detail } : {}));
    if (!mktFundCodeOf(id)) return fail("unsupported", "fund history: not a fund instrument");
    const f = mktFundDateOf(from);
    if (!f) return fail("invalid_data", "fund history: invalid from", "from");
    const t = mktFundDateOf(to);
    if (!t) return fail("invalid_data", "fund history: invalid to", "to");
    if (f > t) return fail("invalid_data", "fund history: from after to", "span");
    if ((Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1, Number(t.slice(8, 10))) -
      Date.UTC(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1, Number(f.slice(8, 10)))) / 86400e3 > SVC_FUND_HIST_SPAN_MAX_DAYS) {
      return fail("invalid_data", "fund history: span over 3y", "span");
    }
    const key = SVC_FUND_HIST_KEY + id + "|" + f + "|" + t;
    if (!skipCache) {
      const hit = cache.get(SVC_FUND_NAV_BUCKET, key, MKT_TTL.fundNavMs);
      if (hit) {
        return navEnvelope(id, hit.value.data, { providerId: hit.value.providerId }, hit.value.timing,
          { status: hit.value.status, freshness: hit.value.freshness }, null);
      }
    }
    const routed = await queryOne("fund.nav.history", { instrumentId: null, params: { instrumentId: id, from: f, to: t } });
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) {
      const err = routed && routed.error ? routed.error : null;
      return navEnvelope(id, null,
        routed && routed.source ? routed.source : { providerId: null },
        routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null },
        { status: "unavailable", freshness: "unknown" },
        err ? { code: err.code, message: err.message, retryAt: err.retryAt }
          : { code: "unavailable", message: "fund history: no rows", retryAt: null });
    }
    

    const byDate = new Map();
    for (const row of routed.data.rows) {
      if (!row || typeof row.date !== "string" || !mktFundDateOf(row.date)) continue;   
      if (row.date < f || row.date > t) continue;
      if (byDate.has(row.date)) continue;
      byDate.set(row.date, { date: row.date, unitNav: row.unitNav == null ? null : row.unitNav,
        accumulatedNav: row.accumulatedNav == null ? null : row.accumulatedNav,
        dailyReturn: row.dailyReturn == null ? null : row.dailyReturn });
    }
    const rows = Array.from(byDate.keys()).sort().map((d) => byDate.get(d));
    const data = { instrumentId: id, from: f, to: t, rows };
    const timing = routed.timing || { fetchedAt: now(), providerTimestamp: null };
    const freshness = mktFreshnessOf(timing.providerTimestamp, timing.fetchedAt);
    cache.set(SVC_FUND_NAV_BUCKET, key,
      { data, timing, providerId: routed.source && routed.source.providerId, status: "ok", missing: [], freshness },
      timing.fetchedAt);
    return navEnvelope(id, data, routed.source, timing, { status: "ok", freshness }, null);
  }

  return { navLatest, history };
}









"use strict";

const SVC_SEC_TAXONOMY = "SINA";
const SVC_SEC_TYPE = "industry";
const SVC_SEC_TYPES = ["industry", "concept", "region", "all"];
const SVC_SEC_ID_RE = /^sector:SINA:([A-Za-z0-9._-]{1,32})$/;
const SVC_SEC_LIMIT_MAX = 100;       
const SVC_SEC_OFFSET_MAX = 10000;
const SVC_SEC_LIST_FETCH = 100;      

function mktCreateSectorsService(env) {
  const now = env.now;
  const query = env.query;                       
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

   
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }
  function invalid(detail) {
    return { ok: false, error: mktErr("invalid_data", "sectors: invalid " + detail, { detail }) };
  }
   
  function metaOf(routed) {
    return {
      source: routed && routed.source ? routed.source : { providerId: null, fallbackFrom: [] },
      timing: routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null },
      quality: routed && routed.quality ? routed.quality : null,
      generation: generationOf(),
    };
  }
  function failOf(routed, fallbackMessage) {
    return {
      ok: false,
      error: routed && routed.error ? routed.error : mktErr("unavailable", fallbackMessage || "sectors: no data"),
      fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
    };
  }

  



  async function list(q) {
    const query_ = q == null ? {} : q;
    const type = typeof query_.type === "string" && SVC_SEC_TYPES.indexOf(query_.type) >= 0 ? query_.type : SVC_SEC_TYPE;
    if (type !== SVC_SEC_TYPE) {
      return { ok: false, fallbackFrom: [],
        error: mktErr("unsupported", "sectors: only industry in registry", { detail: "type-not-available" }) };
    }
    let routed;
    try {
      routed = await query("sector.list", { instrumentId: null, params: { taxonomy: SVC_SEC_TAXONOMY, type, offset: 0, limit: SVC_SEC_LIST_FETCH } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "sectors: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.items)) return failOf(routed);
    return Object.assign({
      ok: true,
      taxonomy: SVC_SEC_TAXONOMY,
      type,
      taxonomies: [{ taxonomy: SVC_SEC_TAXONOMY, name: "新浪行业", types: [SVC_SEC_TYPE], available: true }],
      items: routed.data.items,
      flow: null,                                  
    }, metaOf(routed));
  }

  

  async function members(q) {
    const query_ = q == null ? {} : q;
    const id = typeof query_.instrumentId === "string" ? query_.instrumentId : "";
    const m = SVC_SEC_ID_RE.exec(id);
    if (!m) return invalid("instrumentId");
    const offset = clampInt(query_.offset, 0, SVC_SEC_OFFSET_MAX, 0);
    const limit = clampInt(query_.limit, 1, SVC_SEC_LIMIT_MAX, 20);
    let routed;
    try {
      routed = await query("sector.members", { instrumentId: null, params: { instrumentId: id, offset, limit } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "sectors: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) return failOf(routed);
    const timing = routed.timing || { fetchedAt: now(), providerTimestamp: null };
    const asOf = Number.isFinite(timing.providerTimestamp) ? timing.providerTimestamp
      : (Number.isFinite(timing.fetchedAt) ? timing.fetchedAt : now());
    return Object.assign({
      ok: true,
      instrumentId: id,
      taxonomy: SVC_SEC_TAXONOMY,
      sectorId: m[1],
      asOf,
      rows: routed.data.rows,
      page: { offset, limit, total: null },        
      hasMore: routed.data.hasMore === true,
    }, metaOf(routed));
  }

  return { list, members, taxonomy: SVC_SEC_TAXONOMY, idRe: SVC_SEC_ID_RE };
}















"use strict";

 
const SVC_DC_ENUM = ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"];
const SVC_DC_IMPLEMENTED = ["lhb", "dazong"];




const SVC_DC_ROW_MAP = Object.create(null);
SVC_DC_ROW_MAP.lhb = {
  code: "SECUCODE", market: "MARKET", name: "SECURITY_NAME_ABBR", date: "TRADE_DATE",
  close: "CLOSE_PRICE", changeRate: "CHANGE_RATE", turnoverRate: "TURNOVERRATE", freeCap: "FREE_MARKET_CAP",
  dealAmt: "BILLBOARD_DEAL_AMT", buyAmt: "BILLBOARD_BUY_AMT", sellAmt: "BILLBOARD_SELL_AMT",
  netAmt: "BILLBOARD_NET_AMT", dealRatio: "DEAL_AMOUNT_RATIO", reason: "EXPLANATION",
  buySeat: "BUY_SEAT_NEW", sellSeat: "SELL_SEAT_NEW",
};
SVC_DC_ROW_MAP.dazong = {
  code: "SECUCODE", name: "SECURITY_NAME_ABBR", type: "SECURITY_TYPE", date: "TRADE_DATE",
  price: "DEAL_PRICE", volume: "DEAL_VOLUME", amount: "DEAL_AMT", premiumRatio: "PREMIUM_RATIO",
  buyer: "BUYER_NAME", seller: "SELLER_NAME", close: "CLOSE_PRICE", changeRate: "CHANGE_RATE",
};

const SVC_DC_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SVC_DC_OFFSET_MAX = 10000;
const SVC_DC_LIMIT_MAX = 50;
const SVC_DC_LIMIT_DEFAULT = 20;





function svcDcDefaultDate(nowMs) {
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const p = mktClockParts(now, MKT_EXCHANGE_TZ.SSE);
  if (!p) return "";
  const holidays = mktHolidayTable("SSE", null);
  const earlyCloses = mktEarlyCloseTable("SSE", null);
  const sessions = mktTradingDaySessions("SSE", holidays, earlyCloses, p.dateKey, p.weekday);
  if (sessions != null) {
    let close = null;
    for (const s of sessions) {
      if (s.status === "open" && (close == null || s.end > close)) close = s.end;
    }
    if (close != null && p.minuteOfDay >= close) return p.dateKey;
  }
  let y = p.year;
  let mo = p.month;
  let d = p.day;
  for (let i = 0; i < 400; i++) {
    d--;
    if (d < 1) {
      mo--;
      if (mo < 1) { mo = 12; y--; }
      d = mktDaysInMonth(y, mo);
    }
    const key = (y < 0 ? "-" : "") + String(Math.abs(y)).padStart(4, "0") + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
    if (mktTradingDaySessions("SSE", holidays, earlyCloses, key, ((mktUtcWeekdayOf(y, mo, d) + 6) % 7) + 1) != null) return key;
  }
  return "";
}

function mktCreateDisclosureService(deps) {
  const run = deps && typeof deps.run === "function" ? deps.run : null;
  if (!run) throw mktErr("unconfigured", "disclosure service: deps.run (router) required");

   
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }

   
  function invalid(detail) {
    return { ok: false, error: mktErr("invalid_data", "disclosure: invalid " + detail, { detail }) };
  }

  async function list(q, opts) {
    const query = q == null ? {} : q;
    

    let date = typeof query.date === "string" ? query.date : "";
    if (date === "") date = svcDcDefaultDate(opts && opts.nowMs);
    const m = SVC_DC_DATE_RE.exec(date);
    const asDay = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
    if (!asDay || asDay.getUTCMonth() !== Number(m[2]) - 1 || asDay.getUTCDate() !== Number(m[3])) return invalid("date");
    if (typeof query.list !== "string" || SVC_DC_ENUM.indexOf(query.list) < 0) return invalid("list");
    const limit = clampInt(query.limit, 1, SVC_DC_LIMIT_MAX, SVC_DC_LIMIT_DEFAULT);
    const offset = clampInt(query.offset, 0, SVC_DC_OFFSET_MAX, 0);
    let routed;
    try {
      routed = await run({ capability: "disclosure.list", instrumentId: null, params: { list: query.list, date, limit, offset } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "disclosure: router failed") };
    }
    if (!routed || routed.ok !== true) {
       
      return {
        ok: false,
        error: routed && routed.error ? routed.error : mktErr("unavailable", "disclosure: no source"),
        fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
      };
    }
    const payload = routed.payload && typeof routed.payload === "object" ? routed.payload : {};
    const rawRows = Array.isArray(payload.rows) ? payload.rows : [];
    const map = mktIsOwn(SVC_DC_ROW_MAP, query.list);
    const rows = [];
     
    for (const r of map ? rawRows : []) {
      const src = r == null || typeof r !== "object" ? {} : r;
      const out = {};
      for (const k of Object.keys(map)) out[k] = src[map[k]] === undefined ? null : src[map[k]];
      rows.push(out);
    }
    const total = typeof payload.total === "number" && Number.isFinite(payload.total) ? payload.total : null;
    return {
      ok: true,
      list: query.list,
      date,
      rows,
      page: { offset, limit, total },
      sources: routed.providerId != null ? [routed.providerId] : [],
      coverage: { lists: SVC_DC_IMPLEMENTED.slice() },   
    };
  }

  return { list, implemented: SVC_DC_IMPLEMENTED.slice(), rowMap: SVC_DC_ROW_MAP };
}








"use strict";

const SVC_BR_MARKET = "CN";
const SVC_BR_LIMIT_MAX = 50;         

function mktCreateBreadth(env) {
  if (!env || typeof env.query !== "function") {
    throw mktErr("unconfigured", "breadth: deps.query required");
  }
  const now = env.now;
  const generationOf = typeof env.generation === "function" ? env.generation
    : (env.generation == null ? () => null : () => env.generation);

   
  function clampInt(v, lo, hi, dflt) {
    const n = Math.floor(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  }
   
  function metaOf(routed) {
    return {
      source: routed && routed.source ? routed.source : { providerId: null, fallbackFrom: [] },
      timing: routed && routed.timing ? routed.timing : { fetchedAt: now(), providerTimestamp: null },
      quality: routed && routed.quality ? routed.quality : null,
      generation: generationOf(),
    };
  }
  function failOf(routed, fallbackMessage) {
    return {
      ok: false,
      error: routed && routed.error ? routed.error : mktErr("unavailable", fallbackMessage || "breadth: no data"),
      fallbackFrom: routed && Array.isArray(routed.fallbackFrom) ? routed.fallbackFrom.slice() : [],
    };
  }

   
  async function breadth(q) {
    const query_ = q == null ? {} : q;
    const market = typeof query_.market === "string" && query_.market !== "" ? query_.market : SVC_BR_MARKET;
    if (market !== SVC_BR_MARKET) {
      return { ok: false, fallbackFrom: [],
        error: mktErr("unsupported", "breadth: only CN in registry", { detail: "market-not-available" }) };
    }
    let routed;
    try {
      routed = await env.query("market.breadth", { instrumentId: null, params: { market } });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "breadth: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || typeof routed.data !== "object") {
      return failOf(routed);
    }
    return Object.assign({
      ok: true,
      up: routed.data.up,
      down: routed.data.down,
      flat: routed.data.flat == null ? null : routed.data.flat,
      limitUp: routed.data.limitUp == null ? null : routed.data.limitUp,
      limitDown: routed.data.limitDown == null ? null : routed.data.limitDown,
      amountTotal: routed.data.amountTotal == null ? null : routed.data.amountTotal,
      asOf: routed.data.asOf == null ? null : routed.data.asOf,
      coverage: routed.data.coverage == null ? null : routed.data.coverage,
    }, metaOf(routed));
  }

   
  async function hotTheme(q) {
    const query_ = q == null ? {} : q;
    const limit = clampInt(query_.limit, 1, SVC_BR_LIMIT_MAX, 20);
    let routed;
    try {
      routed = await env.query("market.hotTheme", { instrumentId: null, params: {} });
    } catch (e) {
      return { ok: false, error: e instanceof MarketError ? e : mktErr("network", "breadth: router failed") };
    }
    if (!routed || routed.error != null || !routed.data || !Array.isArray(routed.data.rows)) {
      return failOf(routed);
    }
    return Object.assign({
      ok: true,
      rows: routed.data.rows.slice(0, limit),
      asOf: routed.data.asOf == null ? null : routed.data.asOf,
    }, metaOf(routed));
  }

  return { breadth, hotTheme };
}






var mktGwCrypto = require("node:crypto");


var MKT_GW_PROTOCOL_V = 2; 
var MKT_GW_HANDSHAKE_MAX_BYTES = 4096;
var MKT_GW_REQUEST_MAX_BYTES = 16384;
var MKT_GW_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
var MKT_GW_MAX_CONNECTIONS = 8;
var MKT_GW_IDLE_CLOSE_MS = 5000;
var MKT_GW_LEASE_MAX_MS = 120000;
var MKT_GW_CLOSE_GRACE_MS = 500;
var MKT_GW_DUMMY_AUTH = "0000000000000000000000000000000000000000000000000000000000000000"; 


var MKT_GW_ROLES = { peer: 1 };
var MKT_GW_ACTIONS = { query: 1, health: 1 };

var MKT_GW_HANDSHAKE_ERRORS = { unauthorized: 1, bad_version: 1, busy: 1, bad_frame: 1 };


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



function mktGwHasOwn(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
}



function mktGwOwnerHealthView(snap, instanceId, gatewayStats) {
  if (!mktGwIsPlainObject(snap)) return snap;
  var owner = mktGwIsPlainObject(snap.owner) ? Object.assign({}, snap.owner) : {};
  if (owner.instanceId == null) owner.instanceId = instanceId;
  var out = Object.assign({}, snap, { role: "owner", owner: owner });
  if (gatewayStats) out.gateway = Object.assign({}, gatewayStats);
  return out;
}


function mktGwCheckKeys(obj, allowed) {
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    if (!mktGwHasOwn(obj, keys[i])) continue;
    if (!mktGwHasOwn(allowed, keys[i])) return false;
  }
  return true;
}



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


function mktGwAuthEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) return false;
  var a = Buffer.from(provided, "utf8");
  var b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return mktGwCrypto.timingSafeEqual(a, b);
}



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




function mktGwCheckPermission(role, action, query) {
  if (role !== "peer") return { code: "unauthorized", message: "unknown role" };
  if (action === "health") return null;
  if (action !== "query" || !mktGwIsPlainObject(query)) return { code: "invalid_data", message: "bad request" };
  if (typeof query.capability !== "string" || query.capability === "" || query.capability.length > 40) {
    return { code: "invalid_data", message: "bad request" };
  }
  return null;
}


function mktGwEffectiveLeaseMs(role, leaseMs) {
  if (role !== "peer") return 0;
  var n = Number(leaseMs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MKT_GW_LEASE_MAX_MS, Math.floor(n));
}





function mktGwProtocolError(code, message) {
  var e = new Error(mktScrubText(String(message || code)));
  e.code = String(code);
  e.protocol = true;
  return e;
}


function mktGwEncodeLine(value) {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}

function mktGwHandshakeOk(generation, instanceId) {
  return { v: MKT_GW_PROTOCOL_V, ok: true, generation: generation, instanceId: mktScrubText(String(instanceId == null ? "" : instanceId)) };
}







function mktGwOwnerProof(token, nonce) {
  if (typeof token !== "string" || !token || typeof nonce !== "string" || !nonce) return "";
  return mktGwCrypto.createHmac("sha256", token).update("zusage-market-gw-owner-proof/v1|" + nonce, "utf8").digest("hex");
}


function mktGwHandshakeError(error, extra) {
  var code = mktIsOwn(MKT_GW_HANDSHAKE_ERRORS, error) ? error : "bad_frame";
  var out = { v: MKT_GW_PROTOCOL_V, ok: false, error: code };
  if (code === "unauthorized" && extra && typeof extra.proof === "string" && extra.proof) out.proof = extra.proof;
  return out;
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






function mktCreateGateway(deps) {
  var net = require("node:net");
  var service = deps.service;
  var endpoint = String(deps.endpoint || "");
  var log = deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var now = typeof deps.now === "function" ? deps.now : Date.now;
  var authMaterial = deps.auth;
  var token = typeof authMaterial === "string" ? authMaterial : authMaterial && authMaterial.token;
  var ownerInstanceId = deps.instanceId != null ? String(deps.instanceId) : (authMaterial && authMaterial.instanceId) || "";
  
  var getGeneration =
    typeof deps.getGeneration === "function"
      ? deps.getGeneration
      : function () {
          if (service && typeof service.generation === "function") return service.generation();
          if (service && typeof service.generation === "number") return service.generation;
          return 0;
        };
  
  var onAccept = typeof deps.onAccept === "function" ? deps.onAccept : null;
  
  var idleMs = Number.isFinite(deps.idleMs) && deps.idleMs > 0 ? Math.floor(deps.idleMs) : MKT_GW_IDLE_CLOSE_MS;

  var server = null;
  var listenState = "idle"; 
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
    if (closeWaiter && closeWaiter.trySettle) closeWaiter.trySettle(); 
  }

  function destroyConn(conn) {
    conn.done = true;
    detachConn(conn);
    try { conn.socket.destroy(); } catch (e) {   }
  }

  
  function failFast(conn, kind, replyLine) {
    touchStats(kind);
    touchStats("rejected");
    if (replyLine) {
      try { conn.socket.write(replyLine); } catch (e) {   }
    }
    destroyConn(conn);
  }

  function replyAndClose(conn, lineBuf) {
    if (conn.done) return;
    conn.done = true;
    if (conn.idleTimer) { clearTimeout(conn.idleTimer); conn.idleTimer = null; }
    try { conn.socket.end(lineBuf); } catch (e) { destroyConn(conn); return; }
    
    conn.finTimer = setTimeout(function () {
      conn.finTimer = null;
      try { conn.socket.destroy(); } catch (e) {   }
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
      
      
      return failFast(conn, "unauthorized", mktGwEncodeLine(mktGwHandshakeError("unauthorized", { proof: mktGwOwnerProof(token, hs.instanceId) })));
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
      
      return sendResult(conn, req.id, generation, mktGwOwnerHealthView(
        Object.assign({}, snap && typeof snap === "object" ? snap : {}, { generation: generation }), ownerInstanceId, statsSnapshot()));
    }
    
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
    if (conn.done) return; 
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
        try { if (typeof log.error === "function") log.error(mktScrubText("gateway request handler error: " + ((e && e.message) || e))); } catch (e2) {   }
        destroyConn(conn);
      }).then(function () {
        conn.processing = false;
        if (!conn.done && conn.buf.length > 0) drain(conn); 
      });
    }
  }

  function onData(conn, chunk) {
    if (conn.done) return;
    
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
    if (closing) { try { socket.destroy(); } catch (e) {   } return; }
    if (onAccept) {
      var ok = false;
      try { ok = onAccept() !== false; } catch (e) { ok = false; }
      if (!ok) {
        
        try { socket.destroy(); } catch (e2) {   }
        startClose(MKT_GW_CLOSE_GRACE_MS);
        return;
      }
    }
    if (sockets.size >= MKT_GW_MAX_CONNECTIONS) {
      touchStats("busy");
      touchStats("rejected");
      socket.on("error", function () {});
      try { socket.end(mktGwEncodeLine(mktGwHandshakeError("busy"))); } catch (e) { try { socket.destroy(); } catch (e2) {   } }
      
      var busyTimer = setTimeout(function () { try { socket.destroy(); } catch (e3) {   } }, 1000);
      if (typeof busyTimer.unref === "function") busyTimer.unref();
      return;
    }
    attach(socket);
  }

  
  function listen() {
    return new Promise(function (resolve, reject) {
      if (listenState === "listening") return resolve();
      if (!server) {
        server = net.createServer(onConnection);
        server.on("error", function (err) {
          var code = (err && err.code) || "";
          
          
          
          try {
            if (code === "EADDRINUSE" || code === "EEXIST") {
              if (typeof log.warn === "function") log.warn(mktScrubText("gateway server error: " + (code || err.message || err)));
            } else if (typeof log.error === "function") {
              log.error(mktScrubText("gateway server error: " + (code || err.message || err)));
            }
          } catch (e) {   }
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
      try { list[i].destroy(); } catch (e) {   }
    }
  }

  
  
  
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

  
  
  
  function abandon() {
    if (!server || listenState !== "listening") return startClose(0);
    abandoned = true;
    listenState = "abandoned";
    destroyAll();
    try { server.removeAllListeners("connection"); } catch (e) {   }
    try { if (typeof server.unref === "function") server.unref(); } catch (e2) {   }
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
















function mktGwVerifyOwner(endpointStr, token, timeoutMs) {
  var net = require("node:net");
  return new Promise(function (resolve) {
    var nonce = mktGwCrypto.randomBytes(16).toString("hex");
    var want = mktGwOwnerProof(token, nonce);
    var s;
    try { s = net.connect(String(endpointStr)); } catch (e) { return resolve({ verdict: "connect", code: (e && e.code) || "ERROR" }); }
    var settled = false;
    var buf = Buffer.alloc(0);
    var timer = setTimeout(function () { done({ verdict: "timeout" }); }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    function done(verdict) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.removeAllListeners("data");
      s.removeAllListeners("error");
      s.removeAllListeners("close");
      try { s.destroy(); } catch (e) {   }
      resolve(verdict);
    }
    s.on("error", function (e) { done({ verdict: "connect", code: (e && e.code) || "ERROR" }); });
    s.on("connect", function () {
      try { s.write(mktGwEncodeLine({ v: MKT_GW_PROTOCOL_V, auth: MKT_GW_DUMMY_AUTH, role: "peer", instanceId: nonce })); }
      catch (e) { done({ verdict: "connect", code: "EPIPE" }); }
    });
    s.on("data", function (chunk) {
      if (settled) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      var idx = buf.indexOf(0x0a);
      if (idx === -1) {
        if (buf.length > MKT_GW_HANDSHAKE_MAX_BYTES) done({ verdict: "bad_frame" });
        return;
      }
      var msg = null;
      try { msg = JSON.parse(mktGwDecodeUtf8(buf.slice(0, idx))); } catch (e) { return done({ verdict: "bad_frame" }); }
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) return done({ verdict: "bad_frame" });
      if (msg.ok === false && msg.error === "unauthorized") {
        return done(typeof msg.proof === "string" && mktGwAuthEqual(msg.proof, want) ? { verdict: "verified" } : { verdict: "bad_frame" });
      }
      if (msg.ok === false && typeof msg.error === "string") return done({ verdict: "app", code: msg.error });
      done({ verdict: "bad_frame" }); 
    });
    s.on("close", function () { done({ verdict: "closed" }); });
  });
}

function connectGateway(endpoint, opts) {
  var net = require("node:net");
  var endpointStr = String(endpoint || "");
  var auth = typeof opts.auth === "string" ? opts.auth : opts.auth && opts.auth.token;
  var role = "peer"; 
  var instanceId = String((opts && opts.instanceId) || "mkt-gw-client");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 10000;
  
  var verifyOwner = !!(opts && opts.verifyOwner === true);

  var socket = null;
  var closed = false; 
  var used = false; 
  var helloResult = null;
  var helloPromise = null;
  var deadlineTimer = null;
  var startedAt = Date.now();
  var buf = Buffer.alloc(0);
  var phase = "connecting"; 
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
      try { socket.destroy(); } catch (e) {   }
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
    
  }

  var pendingHelloResolve = null;
  var pendingHelloReject = null;

  function connectAndHandshake(resolve, reject) {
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
  }

  function hello() {
    if (helloResult) return Promise.resolve(helloResult);
    if (helloPromise) return helloPromise;
    helloPromise = new Promise(function (resolve, reject) {
      if (typeof auth !== "string" || auth.length === 0) return reject(gwFail("unauthorized", "no auth material"));
      if (verifyOwner) {
        
        
        
        pendingHelloResolve = resolve;
        pendingHelloReject = reject;
        mktGwVerifyOwner(endpointStr, auth, timeoutMs).then(function (verdict) {
          if (closed) return;
          if (!verdict || verdict.verdict !== "verified") {
            var why = verdict ? verdict.verdict + (verdict.code ? ":" + verdict.code : "") : "none";
            var ve = gwFail("no_owner", "gateway owner unverified (" + why + ")");
            ve.detail = why;
            return reject(ve);
          }
          connectAndHandshake(resolve, reject);
        });
        return;
      }
      connectAndHandshake(resolve, reject);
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















var mktFs = require("node:fs");
var mktPath = require("node:path");
var mktCrypto = require("node:crypto");

var MKT_DIR_MODE = 0o700;
var MKT_FILE_MODE = 0o600;
var MKT_OWNER_DESCRIPTOR = "owner.json";
var MKT_GENERATION_FLOOR = "generation-floor.json";   
var MKT_AUTH_FILE = "auth";
var MKT_ENDPOINT_FILE = "gw.sock";
var MKT_ENDPOINT_SHORT_FILE = "m.s"; 
var MKT_SHORT_DIR_PREFIX = "zm-"; 
var MKT_STALE_MARKER_PREFIX = ".stale.";
var MKT_PLACEHOLDER_MARK = "retire"; 
var MKT_ELECTION_ROUNDS = 4;
var MKT_ELECTION_BACKOFF_MS = [250, 500, 1000];
var MKT_PROBE_DEFAULT_TIMEOUT_MS = 1500;


var MKT_PIPE_PREFIX = "\\\\.\\pipe\\zusage-market-";

function mktIsWindows() {
  return process.platform === "win32";
}


var MKT_CLEAR_NO_LISTENER_CODES = { ECONNREFUSED: 1, ENOENT: 1, ENOTSOCK: 1 };

function mktIsClearNoListenerCode(code) {
  return mktIsOwn(MKT_CLEAR_NO_LISTENER_CODES, String(code));
}

function mktMarketDirOf(dataPath) {
  return mktPath.join(String(dataPath || ""), "market");
}





function mktSocketPathMaxBytes() {
  if (mktIsWindows()) return Infinity;
  return process.platform === "darwin" ? 103 : 107;
}






function mktIsPipeName(s) {
  return typeof s === "string" && s.indexOf(MKT_PIPE_PREFIX) === 0;
}





function mktCanonicalWinDir(dir) {
  var abs = mktPath.resolve(String(dir));
  var rest = [];
  var cur = abs;
  for (;;) {
    var real = null;
    try { real = mktFs.realpathSync.native(cur); } catch (e) { real = null; }
    if (real != null) return mktPath.join.apply(mktPath, [real].concat(rest)).toLowerCase();
    var parent = mktPath.dirname(cur);
    if (parent === cur) return abs.toLowerCase();
    rest.unshift(mktPath.basename(cur));
    cur = parent;
  }
}


function mktPipeNameForDir(dir) {
  return MKT_PIPE_PREFIX + mktCrypto.createHash("sha256").update(mktCanonicalWinDir(dir), "utf8").digest("hex").slice(0, 16);
}

function mktEndpointForDir(dir) {
  if (mktIsWindows()) return { fits: true, endpoint: mktPipeNameForDir(dir) };
  var full = mktPath.join(dir, MKT_ENDPOINT_FILE);
  if (Buffer.byteLength(full) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: full };
  var short = mktPath.join(dir, MKT_ENDPOINT_SHORT_FILE);
  if (Buffer.byteLength(short) <= mktSocketPathMaxBytes()) return { fits: true, endpoint: short };
  return { fits: false, endpoint: "" };
}









function mktSelfUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}



function mktDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  
  if (mktIsWindows()) return null;
  if (uid != null && statLike.uid !== 0 && statLike.uid !== uid) return "owner";
  if (((statLike.mode & 0o022) !== 0) && !(statLike.uid === 0 && (statLike.mode & 0o1000) !== 0)) return "writable";
  return null;
}



function mktFinalDirTrustOf(statLike, uid) {
  if (!statLike || typeof statLike.isDirectory !== "function" || !statLike.isDirectory()) return "not_a_directory";
  if (uid != null && statLike.uid !== uid) return "dir_owner";
  return null;
}





function mktDirTrust(dir, uid, stopAtMissing) {
  var onWindows = mktIsWindows();
  var parts = mktPath.resolve(String(dir)).split(onWindows ? /[\\/]+/ : "/");
  var last = -1;
  for (var i = 0; i < parts.length; i++) if (parts[i]) last = i;
  var sep = onWindows ? "\\" : "/";
  var cur = "";
  for (var j = 0; j <= last; j++) {
    if (!parts[j]) continue;
    
    
    
    if (onWindows && cur === "" && /^[A-Za-z]:$/.test(parts[j])) cur = parts[j];
    else cur = cur + sep + parts[j];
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
      try { target = mktFs.statSync(cur); } catch (e2) {   }
      var linkBad = target ? mktDirTrustOf(target, uid) : "not_a_directory";
      if (linkBad) return { ok: false, reason: linkBad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
      continue;
    }
    var bad = mktDirTrustOf(st, uid);
    if (bad) return { ok: false, reason: bad === "not_a_directory" ? "not_a_directory" : "dir_ancestor" };
  }
  return { ok: true };
}





function mktPrepareMarketDir(dir, opts) {
  var uid = opts && opts.uid != null ? opts.uid : mktSelfUid();
  try {
    var pre = mktDirTrust(dir, uid, true);
    if (!pre.ok) return pre;
    mktFs.mkdirSync(dir, { recursive: true, mode: MKT_DIR_MODE });
    var trust = mktDirTrust(dir, uid, false);
    if (!trust.ok) return trust;
    
    
    if (!mktIsWindows()) {
      var st = mktFs.lstatSync(dir);
      if ((st.mode & 0o777) !== MKT_DIR_MODE) {
        try { mktFs.chmodSync(dir, MKT_DIR_MODE); } catch (e) { return { ok: false, reason: "dir_mode" }; }
      }
    }
    return { ok: true };
  } catch (e2) {
    return { ok: false, reason: (e2 && e2.code) || "mkdir_failed" };
  }
}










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
  
  if (p.fits) return { fits: true, dir: primary, endpoint: p.endpoint, kind: mktIsWindows() ? "pipe" : (mktPath.basename(p.endpoint) === MKT_ENDPOINT_FILE ? "data" : "data-short-name") };
  var root = shortRoot === undefined ? mktShortRootDefault() : shortRoot;
  if (root == null || root === "") return { fits: false, dir: "", endpoint: "", kind: "" };
  var alt = mktPath.join(mktPath.resolve(String(root)), mktShortDirName(dataPath));
  var a = mktEndpointForDir(alt);
  if (!a.fits) return { fits: false, dir: "", endpoint: "", kind: "" };
  return { fits: true, dir: alt, endpoint: a.endpoint, kind: "short-dir" };
}


function mktAtomicWriteFileSync(filePath, text, mode) {
  var tmp = filePath + ".tmp-" + mktCrypto.randomBytes(6).toString("hex");
  mktFs.writeFileSync(tmp, text, { mode: mode });
  for (var i = 0; i < 3; i++) {
    try {
      mktFs.renameSync(tmp, filePath);
      try { mktFs.chmodSync(filePath, mode); } catch (e2) {   }
      return;
    } catch (e) {
      if (!mktIsWindows()) {
        try { mktFs.unlinkSync(tmp); } catch (e3) {   }
        throw e;
      }
      try { mktFs.unlinkSync(filePath); } catch (e4) {   }
    }
  }
  try { mktFs.unlinkSync(tmp); } catch (e5) {   }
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


function mktReadDescriptor(dir) {
  try {
    var parsed = JSON.parse(mktFs.readFileSync(mktPath.join(dir, MKT_OWNER_DESCRIPTOR), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}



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
  } catch (e) {   }
}

function mktWriteAuthFileSync(dir, token) {
  try {
    mktAtomicWriteFileSync(mktPath.join(dir, MKT_AUTH_FILE), String(token) + "\n", MKT_FILE_MODE);
    return true;
  } catch (e) {
    return false;
  }
}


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


function mktEndpointIno(endpoint) {
  try {
    return mktFs.statSync(endpoint).ino;
  } catch (e) {
    return null;
  }
}






function mktPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}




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
  } catch (e2) {   }
  return "blocked";
}

function mktPlaceholderRemove(endpoint) {
  try { mktFs.unlinkSync(mktPath.join(endpoint, MKT_PLACEHOLDER_MARK)); } catch (e) {   }
  try { mktFs.rmdirSync(endpoint); } catch (e2) {   }
}





function mktRetireEndpoint(endpoint, ino) {
  
  
  
  if (mktIsWindows()) return "retired";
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
      
      try { mktFs.renameSync(retire, endpoint); } catch (e2) {   }
      return "deposed";
    }
    try { mktFs.unlinkSync(retire); } catch (e3) {   }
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







async function mktProbeOwner(endpoint, opts) {
  var net = require("node:net");
  var timeoutMs = opts && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : MKT_PROBE_DEFAULT_TIMEOUT_MS;
  if (opts && opts.verifyOwner === true) {
    var verdict = await mktGwVerifyOwner(String(endpoint), opts.token, timeoutMs);
    if (!verdict || verdict.verdict !== "verified") {
      var code = !verdict ? "UNVERIFIED"
        : verdict.verdict === "timeout" ? "TIMEOUT"
        : verdict.verdict === "connect" ? verdict.code
        : verdict.verdict === "app" && (verdict.code === "bad_version" || verdict.code === "busy") ? verdict.code
        : "UNVERIFIED";
      return { alive: false, code: code };
    }
  }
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
      try { s.destroy(); } catch (e) {   }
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






async function mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs) {
  
  
  
  if (mktIsWindows()) return { outcome: "skip", marker: null };
  
  if (mktPlaceholderHeal(endpoint) === "healed") return { outcome: "cleaned", marker: null };
  
  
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
  
  var probe = await mktProbeOwner(endpoint, { timeoutMs: probeTimeoutMs });
  if (probe.alive || !mktIsClearNoListenerCode(probe.code)) return { outcome: "skip", marker: null };
  
  var marker = endpoint + MKT_STALE_MARKER_PREFIX + instanceId;
  try {
    mktFs.renameSync(endpoint, marker);
  } catch (e2) {
    return { outcome: "skip", marker: null };
  }
  
  try {
    var st2 = mktFs.statSync(marker);
    if (st2.ino !== inoX) return { outcome: "cleaned", marker: null, note: "moved_a_live_listeners_file" };
  } catch (e3) {
    
  }
  return { outcome: "cleaned", marker: marker };
}


function mktCleanupStaleMarkers(dir, ownMarker) {
  try {
    if (ownMarker) {
      try { mktFs.unlinkSync(ownMarker); } catch (e) {   }
    }
    var names = mktFs.readdirSync(dir);
    for (var i = 0; i < names.length; i++) {
      if (names[i].indexOf(MKT_STALE_MARKER_PREFIX) !== 0) continue;
      var full = mktPath.join(dir, names[i]);
      if (full === ownMarker) continue;
      try { mktFs.unlinkSync(full); } catch (e2) {   }
    }
  } catch (e3) {   }
}




async function mktConfirmOwnership(ctx) {
  var onWindows = mktIsWindows();
  var ino = onWindows ? null : mktEndpointIno(ctx.endpoint); 
  if (!onWindows && ino == null) return { ok: false, reason: "endpoint_vanished" };
  var prev = ctx.generationBase;
  var floor = mktReadGenerationFloor(ctx.dir);
  var generation = Math.max(prev && typeof prev.generation === "number" && prev.generation >= 0 ? Math.floor(prev.generation) : 0, floor) + 1;
  var written = mktWriteDescriptorSync(
    ctx.dir,
    { v: 1, protocolVersion: MKT_PROTOCOL_VERSION, instanceId: ctx.instanceId, generation: generation, endpoint: ctx.endpoint, startedAt: Math.floor(ctx.now() / 1000), state: "owner" }
  );
  if (!written) return { ok: false, reason: "descriptor_write_failed" };
  var back = mktReadDescriptor(ctx.dir); 
  if (!back || back.instanceId !== ctx.instanceId) return { ok: false, reason: "descriptor_readback_failed" };
  if (!onWindows && mktEndpointIno(ctx.endpoint) !== ino) return { ok: false, reason: "endpoint_replaced" }; 
  if (!mktWriteAuthFileSync(ctx.dir, ctx.token)) return { ok: false, reason: "auth_write_failed" }; 
  mktWriteGenerationFloor(ctx.dir, generation);   
  return { ok: true, generation: generation, ino: ino };
}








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
    release(); 
    if (confirmed.reason === "endpoint_replaced" || confirmed.reason === "endpoint_vanished") return null; 
    return { role: "none", reason: confirmed.reason };
  }

  for (var round = 0; round < MKT_ELECTION_ROUNDS; round++) {
    if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; 
    if (round > 0) await mktDelay(MKT_ELECTION_BACKOFF_MS[Math.min(round - 1, MKT_ELECTION_BACKOFF_MS.length - 1)]);
    
    var desc = mktReadDescriptor(dir);
    
    
    var canVerify = !mktIsWindows() || (desc && typeof desc.instanceId === "string" && desc.instanceId.length > 0);
    if (desc && desc.state === "owner" && typeof desc.endpoint === "string" && desc.endpoint && canVerify) {
      
      
      var probeTarget = mktIsWindows() ? endpoint : desc.endpoint;
      var probe = await mktProbeOwner(probeTarget, Object.assign({ token: mktReadAuthFile(dir), instanceId: instanceId, timeoutMs: probeTimeoutMs },
        mktIsWindows() ? { verifyOwner: true } : {}));
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; 
      if (probe.alive) {
        if (probe.reply && probe.reply.instanceId === desc.instanceId && desc.endpoint === probeTarget) {
          return { role: "peer", endpoint: probeTarget, generation: Number(probe.reply.generation) || 0, instanceId: desc.instanceId };
        }
        continue; 
      }
      if (!mktIsClearNoListenerCode(probe.code)) continue; 
    }
    
    var bindRes = await bind();
    if (bindRes.ok) {
      var owned = await tryConfirm(desc);
      if (owned) return owned;
      continue;
    }
    var code = bindRes.code;
    if (code === "ELECTION_CANCELLED") return { role: "none", reason: code }; 
    if (code === "EADDRINUSE" || code === "EEXIST") {
      
      
      if (cancelled && cancelled()) return { role: "none", reason: "ELECTION_CANCELLED" }; 
      
      var cleaned = await mktStaleEndpointCleanup(endpoint, instanceId, probeTimeoutMs);
      if (cleaned.outcome === "blocked") return { role: "none", reason: "endpoint_blocked" };
      if (cleaned.outcome !== "cleaned") continue; 
      var bindRes2 = await bind(); 
      if (bindRes2.ok) {
        var owned2 = await tryConfirm(desc);
        if (owned2 && owned2.role === "owner") {
          mktCleanupStaleMarkers(dir, cleaned.marker); 
          return owned2;
        }
        if (owned2 === null) continue;
        return owned2; 
      }
      continue; 
    }
    return { role: "none", reason: code || "listen_failed" };
  }
  return { role: "none", reason: "election_exhausted" };
}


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






function mktCreateLifecycle(deps) {
  var mktCrypto = require("node:crypto");
  var dataPath = String((deps && deps.dataPath) || "");
  var now = deps && typeof deps.now === "function" ? deps.now : Date.now;
  var log = deps && deps.log && typeof deps.log.info === "function" ? deps.log : { info: function () {}, warn: function () {}, error: function () {} };
  var budgetStore = deps && deps.budgetStore;
  
  var intervals = (deps && deps.intervals) || {};
  var peerProbeMs = Number.isFinite(intervals.peerProbeMs) && intervals.peerProbeMs > 0 ? intervals.peerProbeMs : 5000;
  var ownerVerifyMs = Number.isFinite(intervals.ownerVerifyMs) && intervals.ownerVerifyMs > 0 ? intervals.ownerVerifyMs : 30000;

  var disposed = false;
  
  
  

  var cfg = { enabled: false, providers: {}, routes: {}, refreshBaseSeconds: 30, market_watchlist: { items: [] }, market_chip_instrument: null, market_instruments_custom: [] };
  var diag = { invalidConfigKeys: 0 };
  var instanceId = mktCrypto.randomUUID();
  var generation = 0;
  var state = { role: "none", enabled: false, generation: 0, status: "disabled", reason: "default_off" };
  var service = null;
  var gateway = null;
  var transport = null;
  var ownerInfo = null; 
  var peerInfo = null; 
  var activating = null;
  var electionEpoch = 0; 
  var wanted = false;    
  var pendingToken = null;
  
  
  var credentialMemo = new Map();
  var peerMisses = 0;
  var eventSubs = new Set();
  var timers = new Map();
  
  var shortRoot = deps && Object.prototype.hasOwnProperty.call(deps, "shortRoot") ? deps.shortRoot : undefined;
  
  
  
  var dirResolved = null;
  var dirReason = "";

  function marketDir() {
    return dirResolved ? dirResolved.dir : mktMarketDirOf(dataPath);
  }
  function endpointPath() {
    return mktEndpointForDir(marketDir()).endpoint;
  }

  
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

  
  
  
  
  
  function deliverEvent(evt) {
    if (!evt || typeof evt !== "object") return;
    var out = Object.assign({}, evt, { generation: generation });
    var subs = Array.from(eventSubs);
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](out); } catch (e) {   }
    }
  }

  function ensureServices() {
    if (service) return;
    transport = mktCreateTransport({});
    
    
    var fresh = mktCreateService({ now: now, transport: transport, config: cfg, admission: MARKET_PROVIDER_ADMISSION, budgetStore: budgetStore, log: log,
      
      
      upstreamAllowed: function () {
        if (state.role !== "owner" || !ownerInfo) return false;
        if (verifyOwnershipSync()) return true;
        scheduleOwnershipLoss("endpoint_replaced");
        return false;
      },
      onEvent: function (evt) { if (service === fresh) deliverEvent(evt); } });
    service = fresh;
    try { service.enable(); } catch (e) {   }
    credentialMemo.forEach(function (value, id) {   
      try { service.setCredential(id, value); } catch (e) {   }
    });
  }

  
  
  
  
  
  function verifyOwnershipSync() {
    if (!ownerInfo) return false;
    if (mktIsWindows()) return !!(gateway && gateway.listening);
    return mktEndpointIno(ownerInfo.endpoint) === ownerInfo.ino;
  }

  function ownershipLoss(reason) {
    if (disposed || state.role !== "owner") return;
    generation++; 
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) {   }
    var info = ownerInfo;
    ownerInfo = null;
    peerInfo = null;
    var gw = gateway;
    gateway = null;
    service = null;
    transport = null;
    if (gw) {
      
      shutdownGateway(gw, MKT_GW_CLOSE_GRACE_MS).then(function () {
        mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); 
      });
    } else if (info) {
      mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation);
    }
    setState("none", "idle", reason);
    startRejoinLoop(); 
  }

  
  
  
  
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

  
  
  function startRejoinLoop() {
    
    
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
    
    setImmediate(function () { ownershipLoss(reason); });
  }

  function gatewayAcceptGate() {
    
    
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

  
  function startPeerProbe() {
    armTimer("peerProbe", peerProbeMs, function () {
      if (disposed || state.role !== "peer" || !peerInfo) return;
      
      mktProbeOwner(peerInfo.endpoint, Object.assign({ token: mktReadAuthFile(marketDir()), instanceId: instanceId, timeoutMs: 1200 },
        mktIsWindows() ? { verifyOwner: true } : {})).then(function (probe) {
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

  
  function bindGateway(epoch) {
    
    return new Promise(function (resolve) {
      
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
          if (epoch !== electionEpoch) { 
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
          try { fresh.close({ drainMs: 0 }); } catch (e2) {   }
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
      
      dirReason = String(prep.reason || "unconfigured");
      log.warn(mktScrubText("market engine: market directory not usable (" + dirReason + "), gateway not started"));
      setState("none", "failed", "unconfigured");
      return;
    }
    dirResolved = resolved;
    var epoch = electionEpoch;
    pendingToken = mktGenToken(); 
    var election = await mktElectOwner({
      dir: dir,
      endpoint: endpointPath(),
      instanceId: instanceId,
      token: pendingToken,
      bind: function () { return bindGateway(epoch); },
      release: releaseGatewayBind,
      log: log,
      now: now,
      cancelled: function () { return disposed || epoch !== electionEpoch; }, 
    });
    if (epoch !== electionEpoch) {
      
      
      
      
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

  
  async function activate() {
    if (disposed) return state;
    if (state.role === "owner" || state.role === "peer") return state;
    wanted = true;
    if (activating) return activating; 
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

  
  function fence(reason) {
    generation++;
    clearAllTimers();
    try { if (service) service.disable(); } catch (e) {   }
    var info = ownerInfo;
    var gw = gateway;
    ownerInfo = null;
    peerInfo = null;
    service = null;
    gateway = null;
    transport = null;
    shutdownGateway(gw, 0); 
    if (info) mktReleaseDescriptorIfOwn(marketDir(), instanceId, generation); 
    setState("none", cfg.enabled ? "idle" : "disabled", reason);
  }

  function deactivate() {
    if (disposed) return state;
    wanted = false;
    electionEpoch++; 
    if (state.role === "none" && !service && !gateway && !ownerInfo && timers.size === 0) {
      setState("none", cfg.enabled ? "idle" : "disabled", "deactivated"); 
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
    if (mktGwHasOwn(cfg, "market_provider_consents")) next.market_provider_consents = cfg.market_provider_consents; 
    if (mktGwHasOwn(patch, "enabled")) {
      if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
      else { next.enabled = false; diag.invalidConfigKeys++; } 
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
      if (Number.isFinite(n)) next.refreshBaseSeconds = Math.min(120, Math.max(30, n)); 
      else { next.refreshBaseSeconds = 30; diag.invalidConfigKeys++; }
    }
    
    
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
    
    
    if (mktGwHasOwn(patch, "market_instruments_custom")) {
      if (Array.isArray(patch.market_instruments_custom)) next.market_instruments_custom = patch.market_instruments_custom.slice();
      else { next.market_instruments_custom = []; diag.invalidConfigKeys++; }
    }
    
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
      } else { diag.invalidConfigKeys++; } 
    }
    var wasEnabled = cfg.enabled;
    cfg = next;
    
    if (service) {
      try { service.applyConfig(cfg); } catch (e) {   }
    }
    if (wasEnabled && !cfg.enabled) {
      wanted = false;
      electionEpoch++; 
      if (state.role === "owner" || state.role === "peer") {
        fence("config_disabled");
        return;
      }
    }
    if (!cfg.enabled) setState("none", "disabled", "disabled_by_config");
    else if (state.role === "none" && state.status === "disabled") setState("none", "idle", "");
  }

  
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
        
        client = connectGateway(peerInfo.endpoint, Object.assign({ auth: auth, role: "peer", instanceId: instanceId, timeoutMs: 5000 },
          mktIsWindows() ? { verifyOwner: true } : {}));
      } catch (e) {
        return { error: resultFromError(e).error };
      }
      try {
        var reply = await client.request(body);
        return reply;
      } catch (e2) {
        if (e2 && e2.code === "stale_generation") continue; 
        return { error: resultFromError(e2).error };
      } finally {
        try { client.close(); } catch (e3) {   }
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
    
    
    return (typeof cfg.market_chip_instrument === "string" && cfg.market_chip_instrument) ||
      (typeof MKT_DEFAULT_CHIP_INSTRUMENT === "string" && MKT_DEFAULT_CHIP_INSTRUMENT) ||
      "commodity:spot:XAUUSD";
  }

  async function refresh(spec) {
    var s = spec && typeof spec === "object" && !Array.isArray(spec) ? spec : {};
    var scope = typeof s.scope === "string" ? s.scope : "chip";
    if (disposed || !cfg.enabled) return [resultFromError(mktErr("disabled", "market disabled"))];
    if (scope !== "chip" && scope !== "watchlist" && scope !== "quotes" && scope !== "quote" &&
        scope !== "calendar" && scope !== "news" && scope !== "macro" &&
         
        scope !== "funds" && scope !== "dataCenter" && scope !== "sectors") {
      return [resultFromError(mktErr("invalid_data", "unknown refresh scope"))];
    }
    var quoteIds = null;
    if (scope === "quotes") {
      
      
      quoteIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] }).slice(0, 200);
    }
    if (scope === "macro" && !(typeof s.instrumentId === "string" && s.instrumentId)) {
      return [resultFromError(mktErr("invalid_data", "macro refresh needs instrumentId"))];
    }
    if (scope === "dataCenter" && !(typeof s.list === "string" && s.list)) {
      return [resultFromError(mktErr("invalid_data", "dataCenter refresh needs list"))];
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
      if (scope === "quotes") fwd.instrumentIds = quoteIds;   
      

      if (scope === "funds") {
        fwd.instrumentIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] }).slice(0, 200);
      }
      if (scope === "dataCenter") {
        fwd.list = s.list;
        if (typeof s.date === "string" && s.date) fwd.date = s.date;
      }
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
        for (var wi = 0; wi < items.length; wi += 32) {   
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
      if (scope === "funds") {
         
        var fundIds = watchItemsOf({ items: Array.isArray(s.instrumentIds) ? s.instrumentIds : [] });
        var fundOut = [];
        for (var fi = 0; fi < fundIds.length; fi += 32) {
          fundOut.push(await proxyQuery({ capability: "fund.nav.latest", params: { instrumentIds: fundIds.slice(fi, fi + 32) } }, { leaseMs: 0 }));
        }
        return fundOut;
      }
      if (scope === "dataCenter") {
        var dcp = { list: s.list };
        if (typeof s.date === "string" && s.date) dcp.date = s.date;
        return [await proxyQuery({ capability: "disclosure.list", params: dcp }, { leaseMs: 0 })];
      }
      var chip = (typeof s.instrumentId === "string" && s.instrumentId) || chipInstrumentOf();
      return [await proxyQuery({ capability: "quote.latest", instrumentId: chip, params: {} }, { leaseMs: 0 })];
    }
    return [resultFromError(mktErr("no_owner", "no owner"))];
  }

  
  
  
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

  
  function ownerHealthView(snap) {
    var stats = null;
    try { stats = gateway ? gateway.stats() : null; } catch (e) { stats = null; }
    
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
    if (state.role !== "owner" || !service) return null; 
    try { return service.subscribe(demand); } catch (e) { return null; }
  }

  function unsubscribe(subscriberId) {
    if (state.role !== "owner" || !service) return;
    try { service.unsubscribe(subscriberId); } catch (e) {   }
  }

  function setCredential(profileId, value) {
    
    
    
    
    credentialMemo.set(profileId == null ? "" : String(profileId), value == null ? null : value);   
    
    
    
    if (!service) return;
    try { service.setCredential(profileId, value); } catch (e) {   }
  }

  
  
  function clearCache() {
    if (disposed) return;
    if (state.role === "owner" && service && typeof service.clearCache === "function") {
      try { service.clearCache(); } catch (e) {   }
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
    
    __diag: function () {
      return { instanceId: instanceId, diag: diag, timers: timers.size, endpoint: dataPath ? endpointPath() : "",
        dirKind: dirResolved ? dirResolved.kind : "", dirReason: dirReason };
    },
  };
}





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


async function mktCliSelftest() {
  await null; 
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
    svc.enable(); 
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
    try { process.stderr.write(mktScrubText("selftest failed: " + failed.join(",")) + "\n"); } catch (e2) {   }
    return 2;
  }
  return 0;
}




function mktCliJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029]/g, " ");
}




async function mktCliHealth(args, io) {
  var dir = mktCliFlagValue(args, "--dir");
  var socketOverride = mktCliFlagValue(args, "--socket");
  if (!dir && socketOverride && !mktIsPipeName(socketOverride)) dir = mktPath.dirname(socketOverride);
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
    
    client = connectGateway(endpoint, Object.assign({ auth: token, role: "peer", instanceId: "market-health-cli", timeoutMs: 5000 },
      mktIsWindows() ? { verifyOwner: true } : {}));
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
    
    if (code === "no_owner" && e && e.detail === "bad_frame") code = "unauthorized";
    io.err(mktCliJson({ error: { code: code } }));
    if (code === "unauthorized") return 4;
    if (code === "stale_generation") return 5;
    return 3; 
  } finally {
    try { client.close(); } catch (e2) {   }
  }
}


function mktRunCli(argv, io) {
  var out = io && typeof io.out === "function" ? io.out : function (s) { try { process.stdout.write(s + "\n"); } catch (e) {   } };
  var err = io && typeof io.err === "function" ? io.err : function (s) { try { process.stderr.write(s + "\n"); } catch (e) {   } };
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
        try { process.stderr.write(mktScrubText(String((e && e.message) || e)) + "\n"); } catch (e2) {   }
        process.exitCode = 2;
      }
    }
  );
}







var VERSION = "4.0.0";

function mktFreezeAdmissionSnapshot(src) {
  var list = Array.isArray(src) ? src
    : (src && typeof src === "object" && Array.isArray(src.providers) ? src.providers : []);
  return Object.freeze(list.map(function (rec) {
    return Object.freeze(Object.assign({}, rec));
  }));
}



function mktExportOpt(fn, fallback) {
  try { return fn(); } catch (e) { return fallback; }
}

var PROVIDER_ADMISSION = mktFreezeAdmissionSnapshot(MARKET_PROVIDER_ADMISSION);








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
  
  
  describeRegistry: mktExportOpt(function () {
    return typeof mktAllInstruments === "function" && typeof mktBuildRegistry === "function" ? mktDescribeRegistry : null;
  }, null),
  
  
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
      


      ledger: mktExportOpt(function () {
        return Object.freeze({
          schemaId: LEDGER_SCHEMA_ID,
          schemaVersion: LEDGER_SCHEMA_VERSION,
          portfoliosMax: LEDGER_PORTFOLIOS_MAX,
          positionsMax: LEDGER_POSITIONS_MAX,
          txMaxPerPortfolio: LEDGER_TX_MAX_PER_PORTFOLIO,
          docBytesMax: LEDGER_DOC_BYTES_MAX,
          amountDigits: LEDGER_AMOUNT_DIGITS,
          navDigits: LEDGER_NAV_DIGITS,
          txTypes: Object.freeze(LEDGER_TX_TYPES.slice()),
          instrumentScopes: Object.freeze(LEDGER_INSTRUMENT_SCOPES.slice()),
          parseDecimal: mktLedgerParseDecimal,
          formatDecimal: mktLedgerFormatDecimal,
          add: mktLedgerAdd,
          sub: mktLedgerSub,
          cmp: mktLedgerCmp,
          mul: mktLedgerMul,
          divRound: mktLedgerDivRound,
          validateTx: mktLedgerValidateTx,
          createState: mktLedgerCreateState,
          applyTx: mktLedgerApplyTx,
          replay: mktLedgerReplay,
          positions: mktLedgerPositions,
          totals: mktLedgerTotals,
          valuation: mktLedgerValuation,
          normalizeDoc: mktLedgerNormalizeDoc,
          realizedByTx: mktLedgerRealizedByTx,
          previewImport: mktLedgerPreviewImport,
          importSort: mktLedgerImportSort,
          confirmPending: mktLedgerConfirmPending,
          reversalMirror: mktLedgerReversalMirror,
          effectsOf: mktLedgerEffectsOf,
          parseCsv: mktLedgerParseCsv,
          sanitizeCell: mktExportOpt(function () {
            return function (raw) {   
              const c = String(raw == null ? "" : raw);
              return lfCsvCellDangerous(c) ? "'" + c : c;
            };
          }, null),
          sanitizeCsvRows: mktLedgerSanitizeCsvRows,
        });
      }, null),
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
