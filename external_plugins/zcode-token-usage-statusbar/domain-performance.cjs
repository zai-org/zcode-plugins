"use strict";
/* 主进程业务域 performance：HUD 性能快照/轻量 Recent + P2 查询（接口冻结 §2/§6；specs/raxbox-performance.md P1/P2）。
 * 渲染端经固定前缀 perf- 的动作取数：perf-snapshot／perf-recent（入参 {sessionId, tzOffsetMin}，
 * 折算成等价查询走同一条缓存/单飞链，回执契约不变），P2 的 perf-requests／
 * perf-history／perf-trace／perf-models／perf-overview（请求形状 {action, requestId, query, sessionId?}）与
 * perf-cancel。本域负责入参校验、只读 Python 查询（默认走专属常驻进程，一次性进程兜底）、缓存/
 * 单飞与回执，是查询进主进程的唯一入口。与 usage-detail 同构：域内状态只有「每窗在途查询表 +
 * 查询缓存 + 单飞表」，查询只读、不留跨请求状态；常驻进程换代时收掉（quiesce 排水）。
 * 换代：排水等已受理的查询自然结束（上限 3 秒，超时整个换代推迟，不杀在途查询）；缓存随代丢弃
 * （纯内存、可重建）；窗口销毁时的在途清理挪成 forgetWindow，由内核稳定路由立即调用
 * （domainInvokeNow，不等换代事务——否则已销毁窗口的在途查询会拖到排水时限）。
 * 定时器绑定的是作用域的操作定时器（opTimeout）：20s 看门狗属于已受理的查询自己的有界等待，排水
 * 期照常有效。
 *
 * 校验链（接口冻结 §6 的顺序）：子动作必须精确命中枚举，perf-<其它> 进域按 unsupported/
 * unknown_action 裁决（不走内核 unknown 兜底，域内加子动作不改内核）。snapshot/recent 只做会话
 * 门（sessionId 必须匹配会话正则、远端身份在 spawn 之前按专用枚举 remote_scope 拒）；新查询动作
 * 只做三件事——query 必须是纯数据对象（JSON 化失败或序列化 >8KiB 回
 * unavailable/bad_request）、query.scope.session_id 与 req.sessionId 过会话正则且远端身份在
 * spawn 之前按专用枚举 remote_scope 拒（身份带「:」本就过不了正则，但要回专用枚举让渲染端能
 * 区分「参数坏」与「跨机身份」）、其余校验交给 Python（perf.ok:false 的信封原样放进 perf，渲染
 * 端看 perf.ok）。未知顶层键忽略（收窄不拒绝）。
 * 子进程契约（快照与查询同一套）：单 JSON 位置参数（无 shell）、每窗并发 2（超限挤杀最早一条并
 * 如实回 busy，busy 是可重试错误 → status:"error"）、20s kill timer + unref、stdout 上限 4MB、
 * stderr 只排空、信封必须 v===1 且 ok 为布尔否则 bad_output；非零退出同按 bad_output（常驻通道
 * 里内核查询失败会先回一行退出码，同样按 bad_output 收——两条通道给飞行班的回执形状一致）。
 * 缓存（所有无 cursor 的只读动作，含 snapshot/recent）：键 = source_profile（pythonArgv 身份
 * sha256 前 12 位 + ZUSAGE 路径——不得以模型名或 session_id 单独作键）+ op + canonical(query 去
 * query_id/cursor)；LRU 条目 ≤32、总字节 ≤2MiB，TTL history/models 60s、requests/trace 2s、
 * overview 5s、snapshot/recent 4s；带 cursor 的请求不走缓存；只缓存 ok:true 的信封原文
 * （snapshot/recent 还要求内核回显同源 session_id），命中回 {ok:true, requestId, sessionId, perf,
 * cached:true, as_of_ms}（snapshot/recent 回显 session_id，纯查询为 null）。
 * 单飞：同键（canonical 去 query_id、含 cursor）在途时后来的请求不重复 spawn，完成后各回一份
 * （各自 requestId）。班（flight）的现任 owner 持有子进程；owner 因 busy 挤杀/同 id 取代/取消/
 * 窗口销毁终止时，班里还有别的窗口在等就换下一任重新 spawn，没人等才解散——被取消/随窗销毁的
 * 请求一律不再回包。换任一律走有界换任队列（下一拍、满员不挤人，绝不为一班换任挤杀无关查询）。
 * 取消：perf-cancel {requestIds:[…]} → 终止本域这些在途（kill + 清定时器），回 {ok:true,
 * requestId, cancelled:[…]}（只列真正停掉的 id）；等待者从班里摘除即取消（不再回包）。被取消的
 * 查询不再回包（渲染端已丢弃回调）。
 * forgetWindow：在途照旧清；同时清本窗的单飞等待者，并丢掉缓存里「由本窗产生」的引用（缓存
 * 本身跨窗共享，不按窗清）。
 * 日志红线：回执与日志不带会话内容、子进程 stderr 或异常原文；本域零 LOG（失败形状自说明，与
 * usage-detail 同款）。 */
const { spawn, opTimeout: setTimeout, clearTimeout, deps: { ZUSAGE, REMOTE_IDENTITY_RE, pythonArgv, deliverPluginRequest } } = __zusageBind(module);

/* perf-snapshot 的会话门：与扩展侧 SESSION_ID_RE / 渲染端正则同形（^sess_[A-Za-z0-9_-]{1,120}$，子会话
 * id 同样合法）。health 拿真逻辑自检（specs/main-process-domains.md §9）：正则必须认得合法 id、必须拒掉
 * 带「:」的远端身份——正则被改宽的候选在这里被拒、旧代继续服务，宁可不可用也不把快照发给非本机会话。 */
const PERF_SESSION_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;
const PERF_ACTIONS = ["snapshot", "recent", "requests", "history", "trace", "models", "overview", "diagnostics", "cancel"];
const PERF_QUERY_ACTIONS = ["requests", "history", "trace", "models", "overview", "diagnostics"];   // 缓存/单飞只作用于新查询
const PERF_SESSION_OPS = ["snapshot", "recent"];   // 会话门动作：入参 {sessionId, tzOffsetMin}，内部折算成查询进统一生命周期
const PERF_QUERY_TTL_MS = { requests: 2000, trace: 2000, history: 60000, models: 60000, overview: 5000,
  diagnostics: 60000, snapshot: 4000, recent: 4000 };   // snapshot/recent 短 TTL：暖打开即时回显，后台刷新由渲染端 SWR 驱动
const PERF_QUERY_BYTES_CAP = 8 * 1024;    // query 序列化上限（接口冻结 §6：≤8KiB）
const PERF_CACHE_MAX_ENTRIES = 32;        // 缓存 LRU 条目上限
const PERF_CACHE_MAX_BYTES = 2 * 1024 * 1024;   // 缓存总字节上限
const PERF_MAX = 2;                       // 每窗并发上限：一次性只读查询，超限挤杀最早一条（busy 可重试）
const PERF_WATCHDOG_MS = 20000;           // 看门狗：解释器冷启动 + sqlite 只读扫描的宽上限（快照整份 ≤32KiB）
const PERF_STDOUT_CAP = 4 * 1024 * 1024;  // stdout 上限：合法信封 ≤32KiB，4MB 已是数量级冗余（防失控子进程）
const perfInflight = new Map();   // wc.id → Map(requestId → 在途子进程)
const perfWaiters = new Set();    // 排水等待者（监督核 quiesce）：在途清零时逐个兑现
const perfCache = new Map();      // 缓存键 → {text, asOfMs, bytes, expiresAt, windowId}（Map 序即 LRU 序）
const perfFlights = new Map();    // 单飞键 → flight（同键在途的等待者班）
function perfCheckIdle() {
  if (perfInflight.size || !perfWaiters.size) return;
  const waiters = Array.from(perfWaiters);
  perfWaiters.clear();
  for (const resolve of waiters) resolve();
  perfRespawnKick();   // G05：排水完成＝容量事件，等位的换任班此刻才拉起（事件驱动，不再自约定时器空转）
}
function perfIdle() {   // 没有在途就立即放行；有则等它们自然结束（时限由监督核把关）
  if (!perfInflight.size) return undefined;
  return new Promise((resolve) => { perfWaiters.add(resolve); });
}

/* 紧凑 SHA-256（域装配的依赖白名单没有 crypto，require 恒抛错；只用做缓存键的身份摘要，
 * 非安全用途）：与 Node crypto.createHash("sha256") 对同一 UTF-8 串逐字节一致（用例钉了
 * 空串与 "abc" 两个向量）。ES5、无全局副作用。 */
function perfSha256Hex(text) {
  const rr = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {   // 代理对 → UTF-8 四字节
      const c2 = text.charCodeAt(++i);
      const cp = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(0, 0, 0, 0);   // 64 位大端位长的低 32 位以下才可能有值（本用途长度远小于 2^32 位）
  for (let j = 3; j >= 0; j--) bytes.push((bitLen / Math.pow(256, j)) & 255);
  const w = new Array(64);
  for (let b = 0; b < bytes.length; b += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = ((bytes[b + t * 4] << 24) | (bytes[b + t * 4 + 1] << 16) | (bytes[b + t * 4 + 2] << 8) | bytes[b + t * 4 + 3]) | 0;
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rr(w[t - 15], 7) ^ rr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rr(w[t - 2], 17) ^ rr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let a = H[0], b1 = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
      const mj = (a & b1) ^ (a & c) ^ (b1 & c);
      const t2 = (S0 + mj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b1; b1 = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b1) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  let out = "";
  for (let k = 0; k < 8; k++) out += ("0000000" + ((H[k] >>> 0).toString(16))).slice(-8);
  return out;
}

/* canonical JSON：键排序、拒绝非纯数据（函数/undefined/循环环由调用方 try 住）——同内容的
 * query 无论键序怎么写都得到同一个缓存/单飞键。 */
function perfCanonicalJson(value) {
  if (value === null || typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(perfCanonicalJson).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + perfCanonicalJson(value[k])).join(",") + "}";
  }
  throw new TypeError("query must be plain data");
}

function perfQueryWithout(query, keys) {   // 浅拷贝去键（query_id 只影响回显、cursor 禁缓存）
  const out = {};
  for (const k of Object.keys(query)) if (keys.indexOf(k) < 0) out[k] = query[k];
  return out;
}

function perfSourceProfile() {   // 身份摘要 = pythonArgv 整串的 sha256 前 12 位 + ZUSAGE 路径
  return perfSha256Hex(JSON.stringify(pythonArgv())).slice(0, 12) + "|" + ZUSAGE;
}

function perfCacheKey(op, query) {
  return perfSourceProfile() + "|perf|" + op + "|" +
    perfCanonicalJson(perfQueryWithout(query, ["query_id", "cursor"]));
}

function perfFlightKey(op, query) {   // 单飞键含 cursor（同游标的并发请求合班，不同游标不合）
  return perfSourceProfile() + "|flight|" + op + "|" +
    perfCanonicalJson(perfQueryWithout(query, ["query_id"]));
}

function perfCacheStore(key, text, parsed, ttlMs, windowId) {
  const bytes = Buffer.byteLength(text);
  if (bytes > PERF_CACHE_MAX_BYTES) return;   // 单条超预算的信封不进缓存（LRU 驱逐不了自己）
  perfCache.delete(key);
  perfCache.set(key, { text, asOfMs: typeof parsed.as_of_ms === "number" ? parsed.as_of_ms : null,
    bytes, expiresAt: Date.now() + ttlMs, windowId });
  let total = 0;
  for (const entry of perfCache.values()) total += entry.bytes;
  while ((perfCache.size > PERF_CACHE_MAX_ENTRIES || total > PERF_CACHE_MAX_BYTES) && perfCache.size > 1) {
    const oldestKey = perfCache.keys().next().value;
    total -= perfCache.get(oldestKey).bytes;
    perfCache.delete(oldestKey);
  }
}

function perfCacheLookup(key) {   // 命中即触碰（挪到 LRU 队尾）；过期条目顺手清除
  const entry = perfCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    perfCache.delete(key);
    return null;
  }
  perfCache.delete(key);
  perfCache.set(key, entry);
  return entry;
}

function forgetPerfWindow(wcId) {   // 窗口销毁：本窗全部在途的只读查询随窗终止并同步清 20s 定时器，不留到超时
  const pfInflight = perfInflight.get(wcId);
  const orphaned = [];
  if (pfInflight) {
    for (const pfChild of pfInflight.values()) {
      pfChild.__zuPerfSuperseded = true;
      if (typeof pfChild.__zuPerfAbandon === "function") pfChild.__zuPerfAbandon();
      try { pfChild.kill(); } catch (e) { }
      if (pfChild.__zuPerfFlight && !pfChild.__zuPerfFlight.finished) orphaned.push(pfChild.__zuPerfFlight);
    }
    pfInflight.clear();
    perfInflight.delete(wcId);
  }
  for (const flight of orphaned) {   // 本窗的等待者随窗走（不再回包）；别的窗还在等同一结果就换 owner 重开
    flight.waiters = flight.waiters.filter((w) => w.windowId !== wcId);
    if (flight.waiters.length) perfRespawnLater(flight);   // 有界换任队列（F5/§8.5）：满员不挤人，不为一班换任挤杀无关查询
    else perfFlightRespawn(flight);   // 无人等：就地解散（清定时器/摘单飞表），不进队列
  }
  /* R2-P3：本窗若只是「纯等待者」（挂在别的窗的班上），也要从那些班里摘除——
   * 不然换任会把死窗当成新 owner 白起一次 Python（结果虽被销毁过滤，spawn 是白花的）。 */
  for (const flight of perfFlights.values()) {
    if (flight.finished || !flight.waiters.length) continue;
    const has = flight.waiters.some((w) => w.windowId === wcId);
    if (!has) continue;
    flight.waiters = flight.waiters.filter((w) => w.windowId !== wcId);
    if (!flight.waiters.length && !flight.child) perfFlightDisband(flight);   // 队列里无人等的班就地解散
  }
  for (const [key, entry] of perfCache) {   // 只丢「由本窗产生」的引用；缓存本身跨窗共享
    if (entry.windowId === wcId) perfCache.delete(key);
  }
  perfCheckIdle();
  perfRespawnKick();   // F5：窗清理腾出的槽位交给等位的换任班
}

/* 每窗并发上限：超限挤杀最早一条并如实回 busy（busy 是可重试错误）。被挤杀的若是单飞班的
 * 现任 owner，班先记下再换人重开。P3 F5（P2 冻结 §15 交接）：换任重开不再同步进行——
 * perfFlightSpawn 里还要进桶（spawn→bucket/supersede→evict→respawn 同步重入），等待者一多
 * 就成递归栈。这里本拍只收尾（杀旧、回 busy、腾桶），重开投 perfRespawnQueue 下一拍再做。
 * 重开是「满员不挤人」：目标窗桶还满就继续排队（把班推回队列尾），子进程结算腾出槽位时
 * perfRespawnKick 再拉起；换任不该把无关在途查询挤成 busy。排队期间同键新请求照常入班
 * （flight 未 finished 仍在单飞表里）；队列里的班若已解散由 perfFlightRespawn 自行兜住。
 * setTimeout 0 一拍在监督核 drainMs 时限内早完，不占排水窗口；排水通知仍只由 release/settle
 * 触发，空档期不发假「已静默」。等待的班没有看门狗在跑（owner 死时已清），其等待者可经
 * perf-cancel 或随窗终止退出，不会悬挂在无人认领的班上。 */
const perfRespawnQueue = [];
let perfRespawnArmed = false;
function perfRespawnArm() {
  if (perfRespawnArmed || !perfRespawnQueue.length) return;
  perfRespawnArmed = true;
  setTimeout(() => {   // 域依赖白名单没有 setImmediate（内核静态守卫拒装），用已声明的 setTimeout 0 同拍语义
    perfRespawnArmed = false;
    const list = perfRespawnQueue.splice(0);   // 取走本体：别引用赋值后再清空（那会把待办一起清没）
    for (const f of list) {
      if (f.finished) { f.queued = false; continue; }
      /* §8.6：监督核正在排水（quiesce 等待者非空）就不开新 Python——班推回队列，等
       * 排水结束（perfCheckIdle 踢）再拉起；否则「排水完成后旧域定时器还能启动查询」。 */
      if (perfWaiters.size) { perfRespawnQueue.push(f); continue; }
      const next = f.waiters[0];
      const bucket = next ? perfInflight.get(next.windowId) : null;
      if (bucket && bucket.size >= PERF_MAX) { perfRespawnQueue.push(f); continue; }   // 满员：等 release/随窗清理踢，不挤无关查询
      f.queued = false;
      perfFlightRespawn(f);
    }
    /* G05：不再自约下一拍——推回的班只由容量事件（release/settle/取代/随窗清理/排水完成）
     * 踢起。事件不来就说明确实没有槽位，定时器空转只会白烧一拍。 */
  });
}
function perfRespawnLater(flight) {
  /* G05 重复入队防护：queued 标志在队期间为真——同一班不会因挤杀/取代/随窗清理三条路
   * 同时走到而进队两次（进队两次会让 arm 一拍里对同班 spawn 两回）。 */
  if (flight.finished || flight.queued) return;
  flight.queued = true;
  perfRespawnQueue.push(flight);
  perfRespawnArm();
}
function perfRespawnKick() {   // 槽位腾出（子进程结算/随窗清理）时把等位的换任拉起
  if (perfRespawnQueue.length) perfRespawnArm();
}
function snapQueueDisband() {   // 解散在队换任班：等待者各回可重试 busy（§8.6 排水边界）
  const queued = perfRespawnQueue.splice(0);
  for (const f of queued) {
    f.queued = false;   // G05：出队即清标志
    if (f.finished) continue;
    const list = f.waiters; f.waiters = [];
    perfFlightDisband(f);
    for (const x of list) {
      if (typeof x.wc.isDestroyed === "function" && x.wc.isDestroyed()) continue;
      deliverPluginRequest(x.wc, x.requestId, { ok: false, status: "error", reason: "busy" });
    }
  }
}
function perfBucket(wc) {
  let inflight = perfInflight.get(wc.id);
  if (!inflight) { inflight = new Map(); perfInflight.set(wc.id, inflight); }
  while (inflight.size >= PERF_MAX) {
    const victimId = inflight.keys().next().value;
    const oldest = inflight.get(victimId);
    inflight.delete(victimId);
    oldest.__zuPerfSuperseded = true;
    if (typeof oldest.__zuPerfAbandon === "function") oldest.__zuPerfAbandon(true);
    try { oldest.kill(); } catch (e) { }
    if (oldest.__zuPerfFlight && !oldest.__zuPerfFlight.finished) {
      oldest.__zuPerfFlight.waiters.shift();   // 现任 owner 已回 busy：本班换人
      perfRespawnLater(oldest.__zuPerfFlight);
    }
    deliverPluginRequest(wc, victimId, { ok: false, status: "error", reason: "busy" });
  }
  return inflight;
}

/* 同 id 取代：旧条目终止（kill + 置位 + 同步清 20s kill 定时器）+ 只回一次 busy，避免 set 覆盖
 * 让旧子进程脱离监管、kill 兜底对同 id 多投回包（usage-detail 域 A09-F6 的同款防护）；换任同
 * 样走 perfRespawnLater 延迟重开（F5）。 */
function perfSupersede(wc, key) {
  const inflight = perfInflight.get(wc.id);
  if (!inflight || !inflight.has(key)) return;
  const stale = inflight.get(key);
  inflight.delete(key);
  stale.__zuPerfSuperseded = true;
  if (typeof stale.__zuPerfAbandon === "function") stale.__zuPerfAbandon(true);
  try { stale.kill(); } catch (e) { }
  perfRespawnKick();   // F5：旧条目的槽位随摘除腾出
  if (stale.__zuPerfFlight && !stale.__zuPerfFlight.finished) {
    stale.__zuPerfFlight.waiters.shift();
    perfRespawnLater(stale.__zuPerfFlight);
  }
  deliverPluginRequest(wc, key, { ok: false, status: "error", reason: "busy" });
}

async function handlePerfRequest(req, wc) {
  const sub = String(req.action).slice("perf-".length);
  /* 子动作必须精确命中枚举；未命中回 unsupported/unknown_action（进域裁决：不 spawn、不等内核 unknown 兜底） */
  if (PERF_ACTIONS.indexOf(sub) < 0) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unsupported", reason: "unknown_action" });
  if (sub === "cancel") return perfCancel(req, wc);
  if (PERF_QUERY_ACTIONS.indexOf(sub) >= 0) return perfQueryRequest(req, wc, sub);
  if (PERF_SESSION_OPS.indexOf(sub) >= 0) {
    /* snapshot/recent（WP04 统一生命周期）：会话门后折算成等价查询（{session_id, tz_offset_min}）
     * 走同一条 缓存→单飞→换任队列→排水 链——不再有第二套 Flight 状态机；spawn argv 与旧实现
     * 逐字节一致（perf <op> '<json>'），等待者取消/随窗终止/满员不挤人全部继承 P2 语义。 */
    const sid = req.sessionId;
    if (typeof sid !== "string") return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
    /* 远端 fail-closed：快照只服务本机会话；专用枚举 remote_scope 在会话正则之前判。 */
    if (REMOTE_IDENTITY_RE.test(sid)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "remote_scope" });
    if (!PERF_SESSION_RE.test(sid)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
    const tzRaw = req.tzOffsetMin;
    const tz = typeof tzRaw === "number" && isFinite(tzRaw) ? Math.max(-840, Math.min(840, Math.round(tzRaw))) : 0;
    return perfQuery(req, wc, sub, { session_id: sid, tz_offset_min: tz });
  }
  return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
}

/* ---------- P2 查询动作（requests/history/trace/models + cancel） ---------- */

function perfQueryRequest(req, wc, op) {
  const query = req.query;
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  let text = null;
  try { text = JSON.stringify(query); } catch (e) { text = null; }   // 循环等序列化失败 → bad_request
  if (text === null || Buffer.byteLength(text) > PERF_QUERY_BYTES_CAP) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  try { perfCanonicalJson(query); } catch (e) {   // 函数/undefined 这类非纯数据 stringify 会静默丢，这里显式拒
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  /* 远端 fail-closed 在 spawn 之前判：req.sessionId（可选）与 query.scope.session_id（若有）都要过会话门 */
  const ids = [];
  if (req.sessionId !== undefined) ids.push(req.sessionId);
  if (query.scope && typeof query.scope === "object" && !Array.isArray(query.scope) && query.scope.session_id !== undefined) ids.push(query.scope.session_id);
  for (const id of ids) {
    if (typeof id !== "string") return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
    if (REMOTE_IDENTITY_RE.test(id)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "remote_scope" });
    if (!PERF_SESSION_RE.test(id)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  return perfQuery(req, wc, op, query);
}

function perfQuery(req, wc, op, query) {
  /* 缓存（带 cursor 的请求不走）：命中回缓存的信封原文，sessionId 按动作回显——
   * snapshot/recent 回显查询里的 session_id（P1 契约），纯查询动作保持 null（「非本请求所起」）。 */
  let cacheKey = null;
  if (query.cursor === undefined) {
    cacheKey = perfCacheKey(op, query);
    const hit = perfCacheLookup(cacheKey);
    if (hit) {
      let parsed = null;
      try { parsed = JSON.parse(hit.text); } catch (e) { parsed = null; }
      if (parsed && typeof parsed === "object" && parsed.v === 1) {
        return deliverPluginRequest(wc, req.requestId, { ok: true, requestId: req.requestId,
          sessionId: PERF_SESSION_OPS.indexOf(op) >= 0 ? query.session_id : null,
          perf: parsed, cached: true, as_of_ms: hit.asOfMs });
      }
      perfCache.delete(cacheKey);   // 损坏条目按未命中处理，不冒充
    }
  }
  const fkey = perfFlightKey(op, query);
  const joiner = { requestId: req.requestId, wc, sessionId: req.sessionId, windowId: wc.id, query };
  const running = perfFlights.get(fkey);
  if (running && !running.finished) {   // 单飞：同键在途不重复 spawn，完成后各回一份（各自 requestId）
    running.waiters.push(joiner);
    return undefined;
  }
  const flight = { op, fkey, cacheKey, waiters: [joiner], child: null, timer: null, finished: false };
  perfFlights.set(fkey, flight);
  perfFlightSpawn(flight, joiner);
  return undefined;
}

function perfFlightDisband(flight) {   // 解散：清定时器、摘单飞表；不回包（等待者已被取消/随窗走）
  if (flight.finished) return;
  flight.finished = true;
  flight.queued = false;   // G05：解散时清排队标志（若还在队列里，arm 一拍按 finished 跳过并兜底清标志）
  if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; }
  if (perfFlights.get(flight.fkey) === flight) perfFlights.delete(flight.fkey);
}

function perfFlightRespawn(flight) {   // 现任 owner 已终止：还有人等同一结果就换下一任重新 spawn
  if (flight.finished) return;
  if (!flight.waiters.length) return perfFlightDisband(flight);
  perfFlightSpawn(flight, flight.waiters[0]);
}

/* ---------- 常驻 Python 进程（2026-12-12）：性能查询不再每次拉起解释器 ----------
 * 一次性 `python -B zusage.py perf <op> <json>` 每条要付约 165ms 的解释器启动＋模块加载（实测，
 * 2 万条请求样本库：整链 272ms 里查询本身只占 130ms）。内核的 `zusage.py serve` 是现成的常驻服务
 * （stdin 每行一请求、stdout 每行一回包；状态条快照泵已用它多年），本域给性能查询另起一个专属实例
 * （不与快照泵共用：性能查询会一次扫上万行，共用会把状态条卡住），行协议复用
 * {"perf_query": {"op": …, "body": …}}，回包由内核直接走 _perf_cli，与一次性进程逐字节一致（只差 as_of_ms）。
 *
 * 对外形态：perfResidentTake() 返回一个「像子进程」的对象（stdout 'data' → 'close' <码>、kill()），上面的
 * 单飞/换任/取消/看门狗/每窗并发记账一行不用改：内核查询失败时回包前多一行退出码，按它发 close，
 * 飞行班照旧判 bad_output。常驻不可用（起不来、连续崩溃、已被本代停用）时，同一个对象背后换成本来的
 * 一次性进程（并行起，与基线一致）——查询照常完成，渲染端无感。
 *
 * 内存管理（用户定：上限 150MB）：
 *  - 内核侧每次性能查询后 gc.collect()（实测 2 万行重查询 120 次稳定在 122MB 不再涨）；
 *  - 取下一条查询前查一次进程内存：超过 150MB、或已处理满 2000 条 → 换新进程。内存由常驻进程自报
 *    （每答完一条查询先回一行 zusage_rss）：Node 读不到子进程内存，所以不用主进程侧的读法。自报还没到
 *    （进程刚起）或取不到时不单凭内存换新，由「满 2000 条」与闲置两道兜底；
 *  - 内核源码被热更新：常驻进程自己发现（每条请求前比对自己源码文件的修改时间），回一行 zusage_stale
 *    即退出，本域换新进程重发——域文件读不了文件系统（内核静态守卫禁 require），所以这一步放在内核侧；
 *  - 闲置 15 分钟自动退出（这个代码库的 Python 进程空载就 100MB 出头；3 分钟自退会让每次回看 HUD 都付
 *    1.5～2.5 秒冷启动，12-18 用户反馈读取中较长改为 15 分钟——渲染端已有会话就绪预热＋过期 SWR，
 *    到点仍退出把内存还给系统）；
 *  - 连续崩溃 3 次 → 停用常驻 10 分钟，全部走一次性进程，到期自动再试；
 *  - 换代排水（quiesce）时收掉常驻进程：未开始的查询与被打断的那条都改走一次性进程完成。 */
const PERF_RESIDENT_RSS_MAX = 150 * 1024 * 1024;
const PERF_RESIDENT_MAX_REQS = 2000;
const PERF_RESIDENT_IDLE_MS = 15 * 60 * 1000;
const PERF_RESIDENT_DISABLE_MS = 10 * 60 * 1000;
const PERF_RESIDENT_MAX_FAILURES = 3;
const PERF_RESIDENT_CANCEL_GRACE_MS = 2000;   // 运行中被取消的那条：常驻进程这么久还没回就当它卡住了，换掉进程继续排队的
const PERF_RESIDENT_RSS_LINE = '{"zusage_rss":';   // 状态行前缀：{"zusage_rss":<字节>}（内核 _perf_serve_rss_bytes 自报）
const PERF_RESIDENT_RC_LINE = '{"zusage_rc":';     // 状态行前缀：{"zusage_rc":<码>}（内核这次查询失败：一次性命令此刻以非零码退出）
const perfResident = { proc: null, rss: 0, rc: 0, reqs: 0, failures: 0, disabledUntil: 0, retired: false,
  running: null, queue: [], buf: "", bytes: 0, idleTimer: null };
/* 测试可替换的观测点（沙箱里没有真进程）：rssOf(proc)→字节、nowOf()→毫秒、enabled→强制开关常驻 */
const perfResidentHooks = { rssOf: null, nowOf: null, enabled: null };

/* 内核启动方式（2026-12-12）：模块方式 `python -B -m zusage <子命令>…`，工作目录＝内核所在目录（兄弟模块
   token_pricing 等靠它才找得到）。脚本方式 `python zusage.py …` 对主脚本从不用字节码缓存——每次现场编译
   1.9 万行（实测加载峰值 102MB／一次性查询 292ms）；模块方式读部署时刷新的缓存（29MB／201ms）。
   这 8 处一律带 -B：不让解释器自己写缓存（它写的那种按时间戳＋大小校验，同秒同长的重新部署后会跑旧
   字节码），缓存只按内容哈希生成：scripts/deploy_hot.py 部署时生成，常驻查询泵（stats-pump 域）每次起常驻
   进程时按内核 mtime 补一次（issue #926 T2）；没有缓存时模块方式与脚本方式成本相同（更新器与安装脚本
   部署后的第一次常驻启动仍拿不到这次提速——预热进程与常驻进程同时起，缓存来不及写完）。
   没动的两条链：宠物事件通知仍是脚本方式；MCP 服务进程不带 -B，缓存缺失或过期时会按时间戳方式补写。
   域文件不得自行加载 path 模块（内核静态守卫），目录从路径串里切；没有目录分隔符就当当前目录。 */
function kernelDir(file) {
  const i = Math.max(String(file).lastIndexOf("/"), String(file).lastIndexOf("\\"));
  return i > 0 ? String(file).slice(0, i) : ".";
}
function perfResidentNow() {
  try { if (typeof perfResidentHooks.nowOf === "function") return perfResidentHooks.nowOf(); } catch (e) { }
  return Date.now();
}
function perfResidentRss(proc) {
  try { if (typeof perfResidentHooks.rssOf === "function") return perfResidentHooks.rssOf(proc) || 0; } catch (e) { return 0; }
  if (proc !== perfResident.proc) return 0;
  return perfResident.rss;   // 进程自报（每答完一条查询报一次）；还没报过就是 0
}
const PERF_RESIDENT_ENABLED =   // 生产主进程恒真；单测的 VM 沙箱里没有 process → 默认关闭，照旧走一次性进程
  typeof process !== "undefined" && !!process.versions;
function perfResidentAvailable() {
  if (perfResident.retired || perfResidentNow() < perfResident.disabledUntil) return false;
  return PERF_RESIDENT_ENABLED || perfResidentHooks.enabled === true;
}
function perfResidentClearIdle() {
  if (perfResident.idleTimer) { clearTimeout(perfResident.idleTimer); perfResident.idleTimer = null; }
}
function perfResidentUntrack(proc) {   // 资源中心里注销这个进程（采样器没部署时中继缺席：零开销直通）
  const relay = globalThis.__zusageResmon;
  if (relay && typeof relay.untrack === "function" && proc && proc.pid > 0) { try { relay.untrack(proc.pid); } catch (e) { } }
}
function perfResidentStop() {   // 收掉常驻进程（换新／闲置／排水）；正在跑的那条由调用方善后
  perfResidentClearIdle();
  const proc = perfResident.proc;
  perfResident.proc = null;
  if (proc) {
    perfResidentUntrack(proc);
    proc.__zuPerfResidentGone = true;
    try { proc.kill(); } catch (e) { }
  }
}
function perfResidentScheduleIdle() {
  perfResidentClearIdle();
  const R = perfResident;
  R.idleTimer = setTimeout(() => { R.idleTimer = null; if (!R.running) perfResidentStop(); }, PERF_RESIDENT_IDLE_MS);
  if (R.idleTimer && typeof R.idleTimer.unref === "function") R.idleTimer.unref();
}
/* 一条查询的收尾：回给飞行班（没被取消的话）。ok=false 时只当作「这次没成」，由 pump 决定重试还是退回一次性进程 */
function perfResidentEmit(job, line, code) {
  const ch = job.child;
  if (job.done) return;
  job.done = true;
  if (job.cancelled) return;
  try {
    if (line != null) ch.stdout.emit("data", Buffer.from(line + "\n", "utf8"));
    ch.emit("close", code);
  } catch (e) { }
}
/* 回包超限：飞行班按收到的字节数判 too_large（与基线一次性路径同一处判定）。这里不搬运真数据，只补一段
 * 刚好越线的占位字节。 */
function perfResidentTooLarge(job) {
  if (job.done) return;
  job.done = true;
  if (job.cancelled) return;
  try { job.child.stdout.emit("data", Buffer.alloc(PERF_STDOUT_CAP + 1)); job.child.emit("close", 0); } catch (e) { }
}
function perfResidentStart() {   // 起一个新常驻进程；起不来返回 false（调用方退回一次性进程）
  const R = perfResident, pa = pythonArgv();
  let proc = null;
  /* 末尾的 --perf 内核并不解析（serve 不看多余参数），只是命令行上的标记：它与状态条的常驻进程是同一条子命令，
   * scripts/deploy_hot.py 按命令行认「状态条常驻进程换没换」时靠它把这个专属实例排除在外（否则开关一次 HUD 就会误报已更替） */
  try { proc = spawn(pa.exe, pa.pre.concat(["-B", "-m", "zusage", "serve", "--perf"]), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
  catch (e) { R.failures++; if (R.failures >= PERF_RESIDENT_MAX_FAILURES) R.disabledUntil = perfResidentNow() + PERF_RESIDENT_DISABLE_MS; return false; }
  R.proc = proc; R.reqs = 0; R.rss = 0; R.rc = 0; R.buf = ""; R.bytes = 0;
  /* 资源中心：登记自有常驻子进程（与状态条的常驻进程一样，只记 pid 与标识）——资源中心里看得到它、也量得到它的内存 */
  const relay = globalThis.__zusageResmon;
  if (relay && typeof relay.track === "function") { try { relay.track(proc, { id: "perf-serve" }); } catch (e) { } }
  if (typeof proc.stdout.setEncoding === "function") proc.stdout.setEncoding("utf8");   // 逐块 toString 会把跨块的多字节字符切成乱码：交给解码器按字符边界切
  proc.stdout.on("data", (d) => {
    if (R.proc !== proc) return;
    const piece = typeof d === "string" ? d : d.toString("utf8");
    R.buf += piece;
    R.bytes += Buffer.byteLength(piece, "utf8");   // 上限按字节算，与飞行班对一次性进程的判法同口径（一个汉字 3 字节）
    let nl;
    while (R.proc === proc && (nl = R.buf.indexOf("\n")) >= 0) {   // 串行：一行回包对应当前这一条查询
      const raw = R.buf.slice(0, nl);
      /* Windows 上内核每一行以 \r\n 结束（文本模式 stdout 把 \n 写成 \r\n；2026-12-14 真实 serve --perf 实测）：
       * 按 \n 切出来的行带着尾 \r。协议行一律按去掉尾 \r 的内容比较与转交——否则 zusage_stale 认不出来，
       * 掉进下面「不是性能查询的信封」分支，常驻被停用 10 分钟。字节账仍按原始行记。
       * 只剥一个尾 \r 就够：内核回包是 strip 过的单行紧凑 JSON（zusage.py 的 _perf_serve_handle 回 buf.getvalue().strip()），
       * 内容里不会带 \r。 */
      const line = raw.charCodeAt(raw.length - 1) === 13 ? raw.slice(0, -1) : raw;
      R.buf = R.buf.slice(nl + 1);
      R.bytes -= Buffer.byteLength(raw, "utf8") + 1;
      if (line.lastIndexOf(PERF_RESIDENT_RSS_LINE, 0) === 0) {   // 状态行：常驻进程自报内存。不是回包
        const v = parseInt(line.slice(PERF_RESIDENT_RSS_LINE.length, -1), 10);
        if (v > 0) R.rss = v;
        continue;
      }
      if (line.lastIndexOf(PERF_RESIDENT_RC_LINE, 0) === 0) {   // 退出码行：内核这次查询失败（一次性命令此刻以非零码退出）
        const v = parseInt(line.slice(PERF_RESIDENT_RC_LINE.length, -1), 10);
        if (v > 0) R.rc = v;
        continue;
      }
      if (line === '{"zusage_stale":1}') {   // 内核源码被热更新：这个进程驻的是旧代码，它随即退出；这一条不计失败，换新进程重发
        const job = R.running;
        R.running = null; R.rc = 0;
        if (job && !job.done) { job.started = false; R.queue.unshift(job); }
        perfResidentStop();
        perfResidentPump();
        continue;
      }
      if (!line) {   // 空行：不是回包（要先判，别把在跑的那条从通道上摘下来）
        if (R.rc) {   // 例外：它前面跟着退出码行——内核这条查询什么都没打印就退出了（一次性命令此刻是非零退出）
          const j = R.running, code = R.rc;
          R.running = null; R.rc = 0;
          R.failures = 0;   // 进程好好答了话（哪怕这条查询失败）：连续崩溃计数清零，与正常回包同口径
          if (j && !j.done) { if (j.graceTimer) { clearTimeout(j.graceTimer); j.graceTimer = null; } perfResidentEmit(j, null, code); perfResidentScheduleIdle(); }
          perfResidentPump();
        }
        continue;
      }
      const job = R.running, rc = R.rc;
      R.running = null; R.rc = 0;
      if (rc === 0 && line.lastIndexOf('{"v":1,"ok":', 0) !== 0) {
        /* 不是性能查询的信封：运行目录里的内核比本域文件旧、没有性能查询分支，它把请求当快照答了。
         * 常驻通道停用一段时间再试（域文件先部署、内核随后才热更时，不用等到换代才回到常驻）；
         * 这一条改走一次性进程（旧内核的一次性 perf 命令照常可用） */
        perfResident.disabledUntil = perfResidentNow() + PERF_RESIDENT_DISABLE_MS;
        perfResidentStop();
        if (job && !job.done) { if (job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; } job.started = false; R.queue.unshift(job); }
        perfResidentPump();
        continue;
      }
      if (!job) continue;   // 已被取消的那条：回包直接丢
      if (job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; }
      R.failures = 0;   // 进程好好答了话（哪怕这条查询失败）：连续崩溃计数清零
      perfResidentEmit(job, line, rc);
      perfResidentScheduleIdle();
      perfResidentPump();
    }
    if (R.proc === proc && R.bytes > PERF_STDOUT_CAP) {   // 一行迟迟不结束：失控输出。收掉进程，这一条按 too_large 回
      const job = R.running;
      R.running = null;
      perfResidentStop();
      if (job && !job.done) { if (job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; } perfResidentTooLarge(job); }
      perfResidentPump();
    }
  });
  proc.stderr.on("data", () => { });   // 只排空
  proc.stdin.on("error", () => {   // 进程刚死、退出事件还没到时来了新查询：写入报 EPIPE，不能成为主进程的未捕获异常
    if (R.proc === proc) perfResidentAbandon(proc);
  });
  proc.on("error", () => { if (R.proc === proc) perfResidentDied(proc); });
  proc.on("close", () => { if (R.proc === proc) perfResidentDied(proc); });
  return true;
}
function perfResidentDied(proc) {   // 非主动收掉：崩溃/被外部杀死。正在跑的那条重排（换新进程或退回一次性进程）
  const R = perfResident;
  if (R.proc !== proc) return;
  R.proc = null;
  perfResidentUntrack(proc);
  R.failures++;
  if (R.failures >= PERF_RESIDENT_MAX_FAILURES) R.disabledUntil = perfResidentNow() + PERF_RESIDENT_DISABLE_MS;
  const job = R.running;
  R.running = null; R.rc = 0;
  if (job && !job.done) { job.started = false; R.queue.unshift(job); }   // 当它没跑过：已取消的那条由 pump 直接丢弃，不白跑一遍
  perfResidentPump();
}
function perfResidentAbandon(proc) {   // 管道已经不可靠（写不进去／stdin 报错）：按崩溃收尾（在跑的那条重排），再把进程收掉
  perfResidentDied(proc);
  try { proc.kill(); } catch (e) { }
}
function perfResidentProxy(job) {   // 退回一次性进程：本来那条命令，事件转接到「像子进程」的对象上
  const pa = pythonArgv();
  let proc = null;
  const fail = () => perfResidentEmit(job, null, 1);
  try { proc = spawn(pa.exe, pa.pre.concat(["-B", "-m", "zusage", "perf", job.op, JSON.stringify(job.query)]), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
  catch (e) { job.done = true; throw e; }   // 同步抛错原样冒回飞行班：由它原有的异常处理当场回 spawn_failed（语义与一次性进程一致）
  job.proxy = proc;
  const chunks = []; let size = 0;
  proc.stdout.on("data", (d) => {   // 攒字节、结束时整体解码（与飞行班对一次性进程的做法相同：跨块的多字节字符不被切碎）
    const b = typeof d === "string" ? Buffer.from(d, "utf8") : d;
    size += b.length;
    if (size <= PERF_STDOUT_CAP) chunks.push(b);
  });
  proc.stderr.on("data", () => { });
  proc.on("error", () => { if (!job.done) { job.done = true; if (!job.cancelled) job.child.emit("error", new Error("spawn_failed")); } });
  proc.on("close", (code) => {
    if (job.cancelled) { job.done = true; return; }
    if (size > PERF_STDOUT_CAP) return perfResidentTooLarge(job);
    let text = "";   // stdout 单行紧凑 JSON（CLI 契约）：只认首行
    try { text = Buffer.concat(chunks).toString("utf8"); } catch (e) { }
    const nl = text.indexOf("\n");
    perfResidentEmit(job, nl >= 0 ? text.slice(0, nl) : text.replace(/\s+$/, ""), code);
  });
}
function perfResidentPump() {
  const R = perfResident;
  if (R.running || !R.queue.length) return;
  const job = R.queue.shift();
  if (job.cancelled && !job.started) {   // 取消过的那条（排队中被取消，或进程崩溃后被重排）：直接丢，不发
    job.done = true;
    if (job.graceTimer) { clearTimeout(job.graceTimer); job.graceTimer = null; }
    return perfResidentPump();
  }
  let useResident = perfResidentAvailable() && job.attempt < 2;
  if (useResident && R.proc &&   // 取下一条之前：内存或条数到限 → 先收掉，下面重新起（内核换代由内核自查，见上一段的 zusage_stale）
      (R.reqs >= PERF_RESIDENT_MAX_REQS || perfResidentRss(R.proc) > PERF_RESIDENT_RSS_MAX)) {
    perfResidentStop();
  }
  if (useResident && !R.proc && !perfResidentStart()) useResident = false;
  if (!useResident) { perfResidentProxy(job); return perfResidentPump(); }   // 一次性进程照基线并行起：排在它后面的不等它完成
  perfResidentClearIdle();
  job.started = true;
  R.running = job;
  R.reqs++;
  job.attempt++;
  try {
    R.proc.stdin.write(JSON.stringify({ perf_query: { op: job.op, body: job.query } }) + "\n");
  } catch (e) {
    if (R.proc) perfResidentAbandon(R.proc);   // 没写进去：这一条还挂在 R.running 上，Died 会把它重排，不能弄丢
  }
}
function perfMiniEmitter() {   // 最小事件源（沙箱里没有 events 模块）：on / emit
  const h = Object.create(null);
  return {
    on(type, fn) { (h[type] = h[type] || []).push(fn); return this; },
    emit(type, arg) { for (const fn of (h[type] || []).slice()) fn(arg); return !!(h[type] && h[type].length); },
  };
}
function perfResidentTake(op, query) {   // 飞行班拿到手的「子进程」：接口与一次性进程一致（stdout/stderr 的 data、error、close、kill）
  const child = perfMiniEmitter();
  child.stdout = perfMiniEmitter();
  child.stderr = perfMiniEmitter();
  const job = { op, query, child, attempt: 0, started: false, done: false, cancelled: false, proxy: null, graceTimer: null };
  child.__zuPerfJob = job;
  child.kill = () => {   // 看门狗/取消/挤杀/随窗终止：作废这一条；已发出的回包到了就丢，一次性代理进程直接杀
    job.cancelled = true;
    if (job.proxy) { try { job.proxy.kill(); } catch (e) { } }
    if (!job.started) {   // 还在排队：直接出队，后面的接着排
      const k = perfResident.queue.indexOf(job);
      if (k >= 0) perfResident.queue.splice(k, 1);
      job.done = true;
      perfResidentPump();
    } else if (perfResident.running === job && !job.graceTimer) {   // 已写进常驻进程：拦不住正在算的那条，给个宽限
      job.graceTimer = setTimeout(() => {   // 到点还没回＝进程卡住了（一次性进程被取消是真杀掉；常驻的靠这一步换掉）
        job.graceTimer = null;
        if (perfResident.running === job) { perfResident.running = null; perfResidentStop(); perfResidentPump(); }
      }, PERF_RESIDENT_CANCEL_GRACE_MS);
      if (job.graceTimer && typeof job.graceTimer.unref === "function") job.graceTimer.unref();
    }
    return true;
  };
  perfResident.queue.push(job);
  perfResidentPump();
  return child;
}
function perfResidentRetire() {   // 换代排水：本代不再用常驻；未完成的查询改走一次性进程完成
  perfResident.retired = true;
  const job = perfResident.running;
  perfResident.running = null; perfResident.rc = 0;   // 先摘「正在跑」：下面的 pump 靠它判断通道空没空
  perfResidentStop();
  if (job && !job.done && job.started) {   // 被排水打断的那条：当它没跑过，走一次性进程重来
    job.started = false;
    perfResident.queue.unshift(job);
  }
  perfResidentPump();
}

function perfFlightSpawn(flight, w) {
  const wc = w.wc;
  const inflight = perfBucket(wc);
  perfSupersede(wc, w.requestId);
  let py;
  try { py = perfResidentTake(flight.op, w.query); }   // 常驻通道（内部自带一次性进程兜底）
  catch (e) {
    if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
    const list = flight.waiters; flight.waiters = [];
    perfFlightDisband(flight);
    for (const x of list) deliverPluginRequest(x.wc, x.requestId, { ok: false, status: "error", reason: "spawn_failed" });
    perfRespawnKick();   // R2 建议：spawn 失败同样腾出了本班槽位，等位的换任班照常拉起（事件驱动不留死角）
    return;
  }
  inflight.set(w.requestId, py);
  flight.child = py;
  py.__zuPerfFlight = flight;   // 挤杀/取消/随窗终止的钩子靠它找到班（换任重开）
  py.__zuPerfAbandon = () => { if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; } };
  const chunks = []; let size = 0;
  const release = () => {   // 只摘自己那一项；窗内没有在途了再把窗摘掉
    if (inflight.get(w.requestId) === py) inflight.delete(w.requestId);
    if (!inflight.size && perfInflight.get(wc.id) === inflight) perfInflight.delete(wc.id);
    perfCheckIdle();   // 排水等待：在途清零（窗桶已摘）即通知监督核可以切换
    perfRespawnKick(); // F5：槽位腾出，把等位的换任班拉起
  };
  const settle = (makeResult) => {   // 终态：给全部等待者各回一份（各自 requestId），按需填缓存
    if (flight.finished) return;
    flight.finished = true;
    if (flight.timer) { clearTimeout(flight.timer); flight.timer = null; }
    if (perfFlights.get(flight.fkey) === flight) perfFlights.delete(flight.fkey);
    release();
    const list = flight.waiters; flight.waiters = [];
    for (const x of list) {
      if (typeof x.wc.isDestroyed === "function" && x.wc.isDestroyed()) continue;   // 已销毁的窗口不回执（P1 双保险）
      deliverPluginRequest(x.wc, x.requestId, makeResult(x));
    }
    perfCheckIdle();
  };
  flight.timer = setTimeout(() => {
    py.__zuPerfSuperseded = true;
    try { py.kill(); } catch (e) { }
    settle(() => ({ ok: false, status: "error", reason: "timeout" }));
  }, PERF_WATCHDOG_MS);
  if (flight.timer && typeof flight.timer.unref === "function") flight.timer.unref();
  py.stdout.on("data", (d) => { size += d.length; if (size <= PERF_STDOUT_CAP) chunks.push(d); });
  py.stderr.on("data", () => { });   // 只排空：诊断信息不进回包
  py.on("error", () => settle(() => ({ ok: false, status: "error", reason: "spawn_failed" })));
  py.on("close", (code) => {
    if (py.__zuPerfSuperseded) return;   // 被终止的那任不结算：换人重开由终止方负责
    if (typeof w.wc.isDestroyed === "function" && w.wc.isDestroyed()) {
      /* owner 窗已销毁（forgetWindow 尚未/不再调用的双保险路径）：摘掉销毁的 owner 与它的在途
       * 条目，存活等待者换任（无人则就地解散）。先清本任看门狗（R1-P3：不清的话换任 spawn
       * 会覆写 flight.timer，旧定时器到点把换任后的班误判 timeout）。 */
      if (typeof py.__zuPerfAbandon === "function") py.__zuPerfAbandon();
      if (flight.waiters[0] === w) flight.waiters.shift();
      release();
      perfRespawnLater(flight);
      return;
    }
    if (size > PERF_STDOUT_CAP) return settle(() => ({ ok: false, status: "error", reason: "too_large" }));
    let line = "";
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      line = nl >= 0 ? text.slice(0, nl) : text;   // stdout 单行紧凑 JSON（CLI 契约）：只认首行
      parsed = JSON.parse(line);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return settle(() => ({ ok: false, status: "error", reason: "bad_output" }));
    }
    /* 成功才进缓存（失败不占位）；每个等待者各 parse 一份，互不共享引用。
     * snapshot/recent 额外要求内核回显同源 session_id（不回显＝内核方言差异，不冒充缓存）。 */
    if (parsed.ok === true && flight.cacheKey &&
        (PERF_SESSION_OPS.indexOf(flight.op) < 0 ||
         (parsed.data && w.query && parsed.data.session_id === w.query.session_id))) {
      perfCacheStore(flight.cacheKey, line, parsed, PERF_QUERY_TTL_MS[flight.op], w.windowId);
    }
    settle((x) => {
      let perf = parsed;
      try { perf = JSON.parse(line); } catch (e) { perf = parsed; }
      return { ok: true, requestId: x.requestId, sessionId: x.sessionId, perf };
    });
  });
}

/* perf-cancel {requestIds:[…]}：终止本域这些在途（kill + 清定时器），回真正停掉的 id 列表；
 * 被取消的查询不再回包（渲染端已丢弃它的回调）。 */
function perfCancel(req, wc) {
  const ids = req.requestIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === "string")) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "bad_request" });
  }
  const cancelled = [];
  for (const id of ids) {
    if (perfCancelOne(wc.id, id)) cancelled.push(id);
  }
  return deliverPluginRequest(wc, req.requestId, { ok: true, requestId: req.requestId, cancelled });
}

function perfKillInflight(wcId, requestId) {   // 只终止「发起窗自己」的在途并摘除；不回包（调用方决定回执）。
  // requestIds 是渲染端每窗从 1 起算的计数器，跨窗天然重叠——按窗过滤才不会杀到别的窗的查询（A08 F2）
  const bucket = perfInflight.get(wcId);
  if (!bucket) return false;
  const py = bucket.get(requestId);
  if (!py) return false;
  bucket.delete(requestId);
  py.__zuPerfSuperseded = true;
  if (typeof py.__zuPerfAbandon === "function") py.__zuPerfAbandon(true);
  try { py.kill(); } catch (e) { }
  if (!bucket.size && perfInflight.get(wcId) === bucket) perfInflight.delete(wcId);
  perfCheckIdle();
  return true;
}

function perfCancelOne(wcId, requestId) {
  for (const flight of perfFlights.values()) {
    if (flight.finished) continue;
    const idx = flight.waiters.findIndex((x) => x.requestId === requestId && x.wc.id === wcId);
    if (idx < 0) continue;   // 只认发起窗自己的参与（同 id 可能是别的窗的请求，A08 F2）
    if (idx > 0) {   // 等待者：从班里摘除即可（有别人的子进程在跑，不需要 kill）
      flight.waiters.splice(idx, 1);
      return true;
    }
    const py = flight.child;   // 本窗是现任 owner：先摘旧（腾出并发名额），再换下一任重开
    flight.waiters.shift();
    if (!perfKillInflight(wcId, requestId) && py) {   // 兜底：条目已不在表里也要终止，防脱离监管
      py.__zuPerfSuperseded = true;
      if (typeof py.__zuPerfAbandon === "function") py.__zuPerfAbandon(true);
      try { py.kill(); } catch (e) { }
    }
    if (flight.waiters.length) perfRespawnLater(flight);   // 有界换任队列（F5）：下一拍重开，目标窗满员不挤人
    else perfFlightRespawn(flight);   // 无人等：就地解散（清定时器/摘单飞表），不进队列
    return true;
  }
  return perfKillInflight(wcId, requestId);   // 兜底：不在任何班里的条目（理论不可达）直接终止
}


module.exports = { id: "performance", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      /* 健康检查拿真逻辑说话（specs/main-process-domains.md §9）：只查「函数还在不在」是死代码。挑这个域
       * 坏了最危险、又不落盘的判定自检——会话门必须认得合法 id 且必须拒掉带「:」的远端身份，ZUSAGE 必须是
       * 非空脚本路径；正则被改宽或接线缺失的候选在这里被拒、旧代继续服务。 */
      health() {
        return typeof handlePerfRequest === "function" && typeof ZUSAGE === "string" && ZUSAGE
          && PERF_SESSION_RE.test("sess_healthcheck") && !PERF_SESSION_RE.test("remote:ssh:old:1")
          ? { ok: true } : { ok: false, detail: "performance wiring missing" };
      },
      quiesce() {
        /* 缓存随代丢弃（纯内存、可重建）；在途等自然结束（上限不变）。
         * §8.6：已入班但还没有子进程的换任班就地解散（等待者各回可重试 busy）——
         * 排水开始时一次、排水完成后再兜底一次（同拍窗口里新入队的班也绝不由
         * 旧代定时器在排水后拉起新 Python）。 */
        perfCache.clear();
        perfResidentRetire();
        snapQueueDisband();
        const p = perfIdle();
        if (p && typeof p.then === "function") return p.then((r) => { snapQueueDisband(); return r; });
        return p;
      },
      api: { handleRequest: handlePerfRequest, forgetWindow: forgetPerfWindow },
    };
  },
};
