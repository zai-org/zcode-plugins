"use strict";
/* 主进程业务域 turn-text：确定性历史行的数据库富文本旁路查询（原 inject-main.cjs 的 queryTurnText 段）。
 * 由 main-supervisor.cjs 按代际装配：一次查询 = 一个受作用域跟踪的一次性 Python 子进程 + 15s 看门狗定时器；
 * 域内没有跨请求的状态。换代时排水等在途查询回完（上限 1.5 秒：悬停富文本是低频短查询，等它回完比打断好）；
 * 超时仍在途的查询按只读域登记放行换代，其子进程与定时器随旧代作用域回收，渲染端按既有「空交付即限流重试」
 * 合同由新代接手。下方实现逐字节取自内核，差异只有三处：依赖从 __zusageBind(module) 取（spawn 与定时器是
 * 代际跟踪版）、查询生命周期登记为代际在途操作（挂完监听器后一行）、文末补模块导出与生命周期。 */
const { LOG, spawn, opTimeout: setTimeout, clearTimeout, scope, deps: { TOKEN_RATE, pythonArgv, isLocalHostPage } } = __zusageBind(module);

/* 确定性历史行的数据库富文本（v75）：渲染端只从 turn 容器拿到 DOM turn id，
 * 桥接数据里没有首字延迟/分段/峰值/累计等字段，拼不出模型时代那行统计；这里按
 * turn 身份一次性查库（token_rate.py --turn --session --turn-id，纯文本），把结果
 * 推回请求它的那个渲染进程。用一次性 spawn 而非常驻泵：这是低频（每个完成的轮次
 * 至多几次重试）、与主数据泵完全并行的旁路查询，不能占用泵的 stdin 行协议。
 * 查不到（数据库还没追上）时回推空串，渲染端据此限流重试。 */
/* 确定性历史行的富文本旁路查询：桥接数据里没有首字延迟/分段/峰值/累计等字段，拼不出
 * 模型时代那行统计；数据库的 turn_id（turn_<uuid>）和渲染器投影的 turnId/productTurnId
 * （msg_<uuid>，DOM data-turn-id 同源）是两套互不相通的标识，前端没有、也查不到后者
 * 对应的数据库主键——不能按显式 turn-id 查库。改为复用 Hook 原本依赖的 --current 时间戳
 * 推断路径（token_rate.py 按 session 记录的"提问时刻"反查最新一轮，session 级映射，
 * 并行会话不串台），这正是模型以前实际在跑的同一条查询，口径已被验证过。
 * 用一次性 spawn 而非常驻泵：低频（每个完成的轮次至多几次重试）、与主数据泵完全并行
 * 的旁路查询，不占用泵的 stdin 行协议。查不到（数据库还没追上/没有有效提问时刻/
 * 这一轮已被新提问越过）时回推空串，不是错误，渲染端据此限流重试。
 * v343（issue #321）：空交付带原因标签（第 4 参："spawn"=解释器拉不起、"timeout"=15s
 * 超时、"pyerr"=Python 非零退出、"empty"=exit 0 空输出即「库没追上」），渲染端据此把
 * 失败层细分进 diag（旧渲染端忽略第 4 参，双向兼容）。 */
function queryTurnText(sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef, lang) {
  const deliver = (text, reason) => {
    if (!wc || wc.isDestroyed() || !isLocalHostPage(wc)) return;
    wc.executeJavaScript("window.__zusageDeliverTurnText && window.__zusageDeliverTurnText(" +
      JSON.stringify(sid) + "," + JSON.stringify(text || "") + "," + JSON.stringify(typeof unitEpoch === "string" && /^\d{1,15}:\d{1,15}$/.test(unitEpoch) ? unitEpoch : null) + "," + JSON.stringify(reason || null) + ")", true).catch(() => { });
  };
  if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) return;
  let py;
  try {
    /* --no-cn-units：渲染端万/亿开关（localStorage，主进程无真值）显式关闭时才传；
       缺省（含旧渲染端不带 cn 字段）与产品默认一致，Python 侧自行用万/亿。
       --no-cost：v376 预估费用开关（localStorage zusage3.cost）显式关闭时才传；
       缺省（含旧渲染端不带 cost 字段）保持产品默认开启，统计行带费用段。
       --lang en：issue #607 渲染端 ⚙ 语言（localStorage zusage3.lang，主进程无真值）为英文时才传；
       缺省（含旧渲染端不带 lang 字段）与其余取值都不传，token_rate.py 侧缺省中文——本文件是冷文件，
       旧主进程会忽略 lang 字段，富文本行要到完全重启后才跟随语言。
       v458：子代理窗格按页面轮号精确定位。prompt-submit
       hook 只给用户提问记提问时刻，子会话带 --current 必然空输出；而按会话取「最新一轮」
       又会把别的轮的富文本挂到窗格里这一轮下面（该轮还在进行或库还没追上时，最新一轮
       是上一轮），进行中的轮还会取到半截统计。所以子代理 sid 且渲染端传来 turnRef
       （窗格里这一轮的 data-turn-id，即用量行上的 parent_user_message_id）时改走 --turn-ref：
       token_rate 只认该会话内该轮号对应的唯一一轮，且该轮已结束（turn_usage 有行：完成、
       取消或出错都算结束）才出数，否则空输出、渲染端按既有节奏重试。轮号缺席或不合法的子代理
       sid（旧渲染端不发子代理请求，所以没有轮号）与 sess_dwf-* 等其余 sid 一律维持 --current。
       轮号首字符不许 -：命令行按「--名字 值」解析，以 - 开头的值会被当成另一个开关（--json
       还会同时被当成输出开关）。后缀上界 72 与渲染端 zuSubDetEnsure 是同一条形状规则；主桥另加外层 80 字符总长门，所以后缀实际
       不超过 66——更长的 sid 渲染端照发请求，主桥整单拒绝、不回推，该轮不出行。 */
    const subAgentTurn = /^sess_subagent_[A-Za-z0-9_-]{1,72}$/.test(sid);
    const ref = subAgentTurn && typeof turnRef === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/.test(turnRef) ? turnRef : "";
    const pa = pythonArgv();
    py = spawn(pa.exe, pa.pre.concat(
      [TOKEN_RATE, "--turn"].concat(ref ? ["--turn-ref", ref] : ["--current"], ["--session", sid],
        plainUnits ? ["--no-cn-units"] : [], forceKmb ? ["--force-kmb"] : [], noCost ? ["--no-cost"] : [],
        lang === "en" ? ["--lang", "en"] : [])), { windowsHide: true });
  } catch (e) { LOG("turn text spawn failed:", e.message); deliver("", "spawn"); return; }
  let finished = false;
  const finish = (text, reason) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    deliver(text, reason);
  };
  const killTimer = setTimeout(() => {
    LOG("turn text query timeout, killing");
    try { py.kill(); } catch (e) { }
    finish("", "timeout");
  }, 15000);
  const chunks = [];
  py.stdout.on("data", (d) => { chunks.push(d); });   // Buffer 收集、close 时一次性解码：多字节字符跨 chunk 不截断
  py.stderr.on("data", () => { });
  py.on("error", (e) => { LOG("turn text spawn failed:", e.message); finish("", "spawn"); });
  py.on("close", (code) => {
    const text = Buffer.concat(chunks).toString("utf8").trim();
    // #321：空交付区分 Python 失败与「库没追上」；code 仅在正常退出时为 0，信号杀死
    //（外部 kill/OOM，非本方 timeout——那条路已先行 finish("timeout")）为 null，归 pyerr
    finish(text, text ? null : (code === 0 ? "empty" : "pyerr"));
  });   // 空串 = 库里还没这一轮，不是错误
  scope.track(new Promise((resolve) => { py.on("close", resolve); py.on("error", resolve); }));   // 排水账：查询的生命周期 = 子进程结束
}

module.exports = { id: "turn-text", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() { return typeof TOKEN_RATE === "string" && typeof pythonArgv === "function" ? { ok: true } : { ok: false, detail: "turn text query wiring missing" }; },
      quiesce() { return scope.idle(); },   // 排水：等经路由受理的查询自然结束（时限与超时策略由监督核按组登记把关）
      api: { queryTurnText },
    };
  },
};
