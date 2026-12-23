(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZUsageTurnStats = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  /* 码点计数：与 Array.from(text).length 等价（字符串迭代器语义——高低代理对记 1，孤立代理项
   * 各记 1），但不分配数组。ingest 跑在宿主 store 通知链内，流式期间每次通知都要对窗口内
   * 全部文本计数：Array.from 在长文本上是 O(n) 分配 + GC 压力（实测 60 行 / 60k 流式字符
   * 单次 4.1ms），直接拖慢宿主自己的流式渲染。 */
  function countCodePoints(text) {
    let n = text.length;
    for (let i = 0, last = n - 1; i < last; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        const d = text.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) { n--; i++; }
      }
    }
    return n;
  }

  /* 重挂后的稳窗（issue #483）。重挂时 tracker 的首个快照是订阅那一刻的
   * 整份快照，被压住的增量帧随后涌入，两者之间的输出会被算成瞬间生成（真机 71ms 内 43 个 seq）。tracker
   * 建立后 SETTLE_MS 内，每一帧字符增长的入库都改作新基线——按帧间隔判会漏掉来得稀一点的帧，所以不看间隔；
   * 只管 tracker 刚建立这一小段，之后的积压是真实生成的迟到投递，仍按窗口平均。昂贵会话里通知被下方预算
   * 合并成一次入库，可能落在这段之后，放宽到建立后 MERGE_SETTLE_MS 内的第一个合并入库（预算间隔上限 1 秒），
   * 每次建立只做一次。 */
  const SETTLE_MS = 300, MERGE_SETTLE_MS = 1200;

  /* 缩水保持窗沿用的下降前速率，只在末样本还很新时取（issue #483）：输出已经停了一阵再缩水，沿用旧速率
   * 等于把一条早就该消失的读数再延长 2 秒。v540：同一段保持的累计续期封顶 HOLD_MAX_SPAN_MS（自首次触发
   * originAt 起算），防止周期性缩水让陈旧速率无限续命。 */
  const HOLD_FRESH_MS = 500;
  const HOLD_MAX_SPAN_MS = 4500;

  /* 滑动窗速率：窗口首样本到采样时刻的字符增量 ÷ 跨度。跨度不足 200ms、或末样本已停更 2 秒 → null。 */
  function windowRate(samples, sampledAt) {
    const first = samples[0];
    const last = samples[samples.length - 1];
    const elapsed = first ? sampledAt - first.at : 0;
    return elapsed >= 200 && last && sampledAt - last.at <= 2000 ?
      Math.max(0, last.characters - first.characters) * 1000 / elapsed : null;
  }

  function createTracker(options = {}) {
    const now = options.now || (() => performance.now());
    const turns = new Map();
    let epoch = null;
    let session = null;
    let sequence = -1;
    let bornAt = null;   // 首个成功入库的快照时刻：稳窗从这里起算（换会话/纪元时重置；clear() 把纪元置空，下一帧走同一分支）
    let disposed = false;

    /* merged=true：subscribeStore 把预算间隔内的通知合并后的入库（中间帧被跳过） */
    function ingest(snapshot, merged) {
      if (disposed || !snapshot || typeof snapshot.sessionId !== 'string' ||
          typeof snapshot.logEpoch !== 'string' || !Number.isSafeInteger(snapshot.seq) ||
          !snapshot.rows || !Array.isArray(snapshot.rows.window)) return false;
      if (epoch !== snapshot.logEpoch || session !== snapshot.sessionId) {
        turns.clear();
        epoch = snapshot.logEpoch;
        session = snapshot.sessionId;
        sequence = -1;
        bornAt = null;   // 换会话/纪元：tracker 视同新建（按轮记的 mergeSettled 随 turns.clear() 一并清掉）
      }
      if (snapshot.seq <= sequence) return false;
      sequence = snapshot.seq;
      const at = now();
      if (bornAt === null) bornAt = at;
      const currentIds = new Set(snapshot.rows.window.map(row => row && row.rowId));
      for (const row of snapshot.rows.window) {
        if (!row || typeof row.turnId !== 'string' || !Number.isSafeInteger(row.rowId)) continue;
        const key = row.productTurnId || row.turnId;
        let turn = turns.get(key);
        if (!turn) {
          turn = { sessionId: snapshot.sessionId, turnId: key, rows: new Map(), samples: [], observedAt: at, counts: new Map(),
            hist: new Map(), evictedIds: new Set(), maxRowId: null, allCharacters: 0, hold: null, prevChars: null, mergeSettled: false };
          turns.set(key, turn);
        }
        // 历史回填（issue #483）：此前没见过、行号又小于本轮已知最大行号的行，是宿主往前补拉的旧行（loadOlder、
        // 尾窗截断后的补拉），不是新生成——登记进 hist，长度在计数时填，不进速率分子。首个快照里行号乱序的行
        // 也照此处理：速率只看增量，等同于全部计入。
        // hist 记的是「这一行不算新生成的字符数」：此前没见过的旧行按出现时的长度不算；出窗后回来的行，回来时
        // 行号仍小于最大行号的按回来时的长度不算（会盖掉出窗时记的长度，更保守），否则按出窗时记的长度不算。
        if (turn.maxRowId !== null && row.rowId < turn.maxRowId && !turn.rows.has(row.rowId)) turn.hist.set(row.rowId, -1);
        turn.evictedIds.delete(row.rowId);   // 出窗后经 loadOlder 等回填回来：不再算作仍在窗外的驱逐行
        turn.rows.set(row.rowId, row);
        if (turn.maxRowId === null || row.rowId > turn.maxRowId) turn.maxRowId = row.rowId;
      }
      for (const turn of turns.values()) {
        let characters = 0, allCharacters = 0;
        for (const id of turn.rows.keys()) {
          if (currentIds.has(id)) continue;
          const goneRow = turn.rows.get(id);
          const gone = turn.counts.get(id);
          turn.rows.delete(id); turn.counts.delete(id);
          if (goneRow && (goneRow.kind === 'assistantText' || goneRow.kind === 'reasoning' || goneRow.kind === 'toolCall') && gone && gone.n > 0) {
            turn.evictedIds.add(id);
          }
          if (gone) turn.hist.set(id, Math.max(turn.hist.get(id) || 0, gone.n));   // 出窗时记住长度：回来时这么多不算新生成
          if (id === turn.maxRowId) turn.maxRowId = null;
        }
        if (turn.rows.size === 0) { turns.delete(turn.turnId); continue; }
        if (turn.maxRowId === null) for (const id of turn.rows.keys()) if (turn.maxRowId === null || id > turn.maxRowId) turn.maxRowId = id;
        for (const row of turn.rows.values()) {
          const text = row.kind === 'assistantText' || row.kind === 'reasoning' ? row.text :
            row.kind === 'toolCall' ? row.inputText : '';
          if (typeof text === 'string') {
            // 按 rowId 缓存码点数，文本相同（同一引用时 === 为 O(1)）直接复用；流式行每次通知
            // 文本都变，只重算它自己，已完成的长行/大工具入参不再重复计数。
            let c = turn.counts.get(row.rowId);
            if (!c || c.text !== text) { c = { text, n: countCodePoints(text) }; turn.counts.set(row.rowId, c); }
            allCharacters += c.n;
            let old = turn.hist.get(row.rowId);
            if (old === -1) { old = c.n; turn.hist.set(row.rowId, old); }   // 前插的旧行：整行不算新生成
            characters += Math.max(0, c.n - (old || 0));
          }
          // 只要曾经见过这一轮处于未完成状态，就记作"亲历过"：区分"实时追踪到的完成"
          // 与"刚绑定/重绑时一步到位捞到的历史存量已完成轮次"（后者可能缺详细字段，
          // 调用方据此决定是否展示"完成态"结论，而不是把陈年旧轮误判成刚发生的异常）。
          if (row.kind === 'turnHeader' && row.state &&
              row.state !== 'completedSuccess' && row.state !== 'completedInterrupted' && row.state !== 'failed') {
            turn.seenIncomplete = true;
          }
        }
        turn.allCharacters = allCharacters;
        // 保持窗结束 400ms 后才来的首个快照（尚无新基线）：保持作废，只作新基线——长时间停更后再回显旧速率
        // 像一次闪烁。新基线已落的，沿用只看新基线自己的年龄（见 get）。
        if (turn.hold && at - turn.hold.until >= 400 && turn.samples.length === 0) turn.hold = null;
        const cur = turn.samples[turn.samples.length - 1];
        if (turn.prevChars !== null && characters < turn.prevChars) {
          // 字符数比上一条快照少（行文本被替换得更短、行被移除、快照整体替换）：清样本，保持窗从这一条重新
          // 计时，窗内不采样——窗内再次下降在累计时长未超 HOLD_MAX_SPAN_MS 时续期，超上限不再续期（v540）。
          // 沿用的下降前速率取到末样本时刻，末样本停更超过 HOLD_FRESH_MS 就不沿用；新基线还不满 200ms 时
          // 取不到，就沿用上一段保持的速率。此前立即从新的低基线起算，文本随即回填时回填量被算成 200ms 内新生成（issue #483）。
          if (turn.hold && at < turn.hold.originAt) {
            // 时钟回拨早于当前保持窗起点：保留既有 hold（不抹掉沿用速率，也不倒推 originAt 或延长保持窗）
            turn.samples.length = 0;
          } else {
            const prevHold = turn.hold && at - turn.hold.until < 400 ? turn.hold : null;
            let held = cur && at - cur.at <= HOLD_FRESH_MS ? windowRate(turn.samples, cur.at) : null;
            const renewed = held === null && prevHold !== null;
            if (renewed) held = prevHold.rate;
            turn.samples.length = 0;
            const originAt = renewed ? prevHold.originAt : at;
            const until = renewed ? Math.min(at + 2000, originAt + HOLD_MAX_SPAN_MS) : at + 2000;
            turn.hold = { rate: held, until, originAt };
          }
        } else if (cur && characters > cur.characters &&
                   (at - bornAt < SETTLE_MS || (merged && !turn.mergeSettled && at - bornAt < MERGE_SETTLE_MS))) {
          // 重挂后的补齐突发：tracker 建立后 SETTLE_MS 内的每一帧增长都改作新基线，逐条入库与合并入库都一样；
          // 昂贵会话的第一个合并入库落在这段之后的话，由后半个条件接住。合并入库重取过一次就按轮记上，不再重复。
          turn.samples.length = 0;
          if (merged) turn.mergeSettled = true;
        }
        turn.prevChars = characters;
        const base = turn.samples[turn.samples.length - 1];
        if (!(turn.hold && at < turn.hold.until) && (!base || base.characters !== characters)) turn.samples.push({ at, characters });
        while (turn.samples.length > 2 && turn.samples[1].at < at - 2000) turn.samples.shift();
      }
      return true;
    }

    function get(turnId) {
      const turn = turns.get(turnId);
      if (!turn) return null;
      const header = Array.from(turn.rows.values()).find(row => row.kind === 'turnHeader');
      if (!header) return null;
      const complete = ['completedSuccess', 'completedInterrupted', 'failed'].includes(header.state);
      const samples = turn.samples;
      const sampledAt = now();
      let characterRate = !complete ? windowRate(samples, sampledAt) : null;
      const hold = turn.hold;
      if (!complete && hold && characterRate === null) {
        // 缩水保持窗（issue #483）：窗内沿用下降前的速率；窗结束后 400ms 内（下一条通知通常马上就来）与新基线
        // 未满 200ms 时也沿用，不闪「思考中」。以新基线自身的年龄为准；窗结束 400ms 之后才来的新基线接不上
        // （入库时保持已作废），没有新基线（不再有通知）也不沿用。
        const fresh = samples.length && sampledAt - samples[0].at < 200;
        if (sampledAt - hold.until < 400 || fresh) characterRate = hold.rate;
      }
      const outputTokens = Number.isFinite(header.outputTokens) && header.outputTokens >= 0 ? header.outputTokens : null;
      const durationMs = Number.isFinite(header.activeMs) && header.activeMs >= 0 ? header.activeMs :
        Number.isFinite(header.endedAt) && Number.isFinite(header.startedAt) ? Math.max(0, header.endedAt - header.startedAt) : null;
      let modelMs = Number.isFinite(header.modelDurationMs) && header.modelDurationMs >= 0 ? header.modelDurationMs : null;
      // 无有效模型时长时兜底估窗＝本轮活跃时长 − 工具时长（工具等待不计入口径的近似）。
      // 宿主对直出工具调用的请求不记首字，整轮 modelDurationMs 常缺失或为 0（2026-12-18
      // 真机投影实证：GLM-5.3-FlashX 主轮库内缺首字 38%，m=0 而 toolDurationMs 在场）。
      // 估窗含请求间空隙与各请求首字等待，速度略偏低；工具记账也缺（实测存在无 t 的完成轮）
      // 或估窗出不了 [200ms,1h) 时保持 null → 文案照旧「生成时长缺失」，宁缺毋假。
      if (!(modelMs >= 200 && modelMs < 3600000)) {
        const toolMs = Number.isFinite(header.toolDurationMs) && header.toolDurationMs >= 0 ? header.toolDurationMs : null;
        const est = toolMs !== null && durationMs !== null ? durationMs - toolMs : null;
        modelMs = est !== null && est >= 200 && est < 3600000 ? est : null;
      }
      // 本轮最后一个活动行（现存行里 rowId 最大的非 header 行——实时重算而不是缓存
      // 引用：行被移出快照窗口后缓存对象不会跟着更新，状态会永远卡在旧的 running 上，
      // loading 状态词就会一直显示"正在读取"。窗口 ≤60 行，重算开销可忽略）若是一个
      // 仍在进行中的工具调用（宿主从 tool_input_start 起就算"进行中"：inputStreaming/
      // pendingApproval/running 三态同权），暴露其名与起始时刻，供调用方在 loading
      // 插槽旁显示"正在读取 · Xs"这类状态词（v76）。
      let act = null;
      for (const row of turn.rows.values()) {
        if (row.kind !== 'turnHeader' && (!act || row.rowId > act.rowId)) act = row;
      }
      const runningTool = act && act.kind === 'toolCall' && typeof act.status === 'string' &&
        (act.status === 'inputStreaming' || act.status === 'pendingApproval' || act.status === 'running')
        ? { name: typeof act.toolName === 'string' ? act.toolName : '',
            status: act.status,
            startedAt: Number.isFinite(act.startedAt) ? act.startedAt : null,
            // v7：Skill 工具透出截断的输入串——调用方（overlay）从中提取技能名显示
            // 「技能名·执行中」；仅内存投影，不落日志。160 字上限防超长输入。
            inputText: typeof act.inputText === 'string' ? act.inputText.slice(0, 160) : '' }
        : act && act.kind === 'subagent' && act.status === 'running'
        ? { name: 'Agent', startedAt: null,   // 子智能体行无 startedAt：只给动词，不给秒数
            // 行投影自带 childSessionId（宿主 subagent 行 schema）：调用方据此绑定子代理
            // 会话 store 估算其运行期输出速率；无该字段时为 null，调用方按无数据降级。
            childSessionId: typeof act.childSessionId === 'string' && act.childSessionId ? act.childSessionId : null }
        : null;
      // 本轮全部运行中的子智能体行（并行派发时有多行）：runningTool 只反映最后一个
      // 活动行，多槽位速率估算需要完整集合——按 rowId 升序稳定输出，无 childSessionId
      // 的行无法绑定子会话 store，跳过。
      const runningSubagents = [];
      if (!complete) {
        const subs = Array.from(turn.rows.values())
          .filter(row => row.kind === 'subagent' && row.status === 'running' &&
            typeof row.childSessionId === 'string' && row.childSessionId)
          .sort((a, b) => a.rowId - b.rowId);
        for (const row of subs) runningSubagents.push({ childSessionId: row.childSessionId });
      }
      // 当前轮处于哪个阶段（按最后一个活动行的类型判定，供调用方换图标/文案）：
      // reasoning 行流式输出 = 模型在思考；toolCall 进行中 = 工具执行；assistantText = 正文流式。
      const phase = complete ? null :
        act && act.kind === 'reasoning' ? 'thinking' :
        runningTool ? 'tool' :
        act && act.kind === 'assistantText' ? 'writing' : null;
      const runningGroup = runningGroupOf(turn, act, complete);
      return {
        sessionId: turn.sessionId, turnId, state: header.state, complete,
        // 压缩轮（v230）：轮内带 compact 类 timelineMarker。实测宿主投影里压缩轮 =
        // turnHeader + timelineMarker（marker.type='compact'），header.executionKind 恒
        // 'agent' 不能用；调用方据此不把无正文的压缩完成轮误报成「本轮统计不可用」。
        isCompact: Array.from(turn.rows.values()).some(r => r.kind === 'timelineMarker' &&
          r.marker && r.marker.type === 'compact'),
        // 诊断：轮内现存行的 kind 去重集合——普通轮也可能带 timelineMarker（模型切换），
        // 排"压缩/控制轮为何不可用"类问题时对照行构成与 marker 内容。
        kinds: Array.from(new Set(Array.from(turn.rows.values()).map(r => r.kind))).sort(),
        tmr: Array.from(turn.rows.values()).filter(r => r.kind === 'timelineMarker').map(r => {
          try { return JSON.stringify(r.marker === undefined ? r : r.marker).slice(0, 120); } catch (e) { return '?'; }
        }),
        outputTokens, modelMs, durationMs,
        // 宿主恢复的起止时刻用于诊断；缺失或非有限数保留为未知。
        startedAt: Number.isFinite(header.startedAt) ? header.startedAt : null,
        endedAt: Number.isFinite(header.endedAt) ? header.endedAt : null,
        toolMs: Number.isFinite(header.toolDurationMs) && header.toolDurationMs >= 0 ? header.toolDurationMs : null,
        characterRate, observedMs: Math.max(0, sampledAt - turn.observedAt),
        runningTool,   // null=没有进行中的工具（流式正文阶段/全部完成）；name 可能为空串（fallback 显示"执行中"）
        runningGroup,   // v187 补回 v181：null=运行行不在 ≥2 连续同类组尾（含子代理/完成态）；{kind:'explore'|'terminal', startedAt}
        runningSubagents,   // 全部 running subagent 行的 childSessionId（v97 多槽位）；完成态恒 []
        phase,   // 'thinking' | 'tool' | 'writing' | null（完成态恒 null）
        totalCharacters: turn.allCharacters,   // 当前累计字符数（含回填的旧行）：供调用方做 c2t（字符→token）自校准
        windowTruncated: turn.evictedIds.size > 0,   // v540：是否存在已滑出窗口且截至当前仍未回填的非 header 行（loadOlder 回填行不算截断）
        observedLive: !!turn.seenIncomplete,   // 是否亲历过"未完成→完成"：false=刚绑定/重绑时
          // 一步到位捞到的历史存量已完成轮次，而非这次订阅期间实时追踪到的完成
        tokenRate: complete && outputTokens !== null && modelMs >= 200 && modelMs < 3600000 ? outputTokens * 1000 / modelMs : null,
        source: 'host-projection',
      };
    }

    return { ingest, get, clear() { turns.clear(); epoch = null; sequence = -1; }, dispose() { disposed = true; turns.clear(); } };
  }

  // ---------- 工具组近似（v181 特性，v187 补回——PR #161 合并时遗漏本块）：宿主把当前运行段尾部
  // **连续 ≥2** 的只读工具行在 UI 层合成「查阅」组（exploreGroup），连续 ≥2 的非只读 shell 合成
  // 「终端」组（executeGroup）——组标题是渲染层合成的（chat.toolCall.explore/executeGroup.label），
  // 行数据里没有。状态条 chip 要在组执行期显示「查阅·执行中」而不是逐工具动词，只能按宿主同源
  // 规则在行流上复刻（分类正则与宿主 exploreToolCall.ts/toolIdentity.ts 同文，漂移时一起跟）：
  // - 只读家族按工具名（Read/Grep/Glob/WebSearch/WebFetch/Explore…前缀根匹配，同宿主 family 表）；
  // - shell 家族（Bash 等）按命令文本：全部命令只读 → explore；含写命令/写重定向 → terminal；
  //   命令未到/解析不出（流式半截 JSON）→ defer 透明（宿主 shouldDeferUnclassifiedShellToolCall
  //   同款：不加入也不打断所在组）；有命令但不中只读正则 → terminal（宿主 isExecuteToolCall）；
  // - 其余工具行（Skill/TodoWrite/MCP…）与正文/思考/子代理行一律组边界。
  // 已知近似：宿主另按 kind/title/input 多源推导家族、并剔除隐藏 reasoning 行；chip 是状态
  // 摘要不是协议消费，这类差异可接受。
  const GROUP_EXPLORE_TOOL_RE = /^(?:read|view|open|cat|head|tail|read_file|search|grep|find|fetch|web_search|web_fetch|webfetch|query|lookup|glob|list|ls|dir|tree|explore|inspect)(?:_|$)/i;
  const GROUP_SHELL_TOOL_RE = /^(?:execute|run|exec|bash|shell|command|terminal)(?:_|$)/i;
  const GROUP_READ_RE = /\b(rg|grep|find|ls|cat|head|tail|wc|stat|pwd|which|readlink|tree|sed\s+-n|get-childitem|gci|dir|get-content|gc|type|select-string|sls|get-location|test-path|resolve-path)\b|^git\s+(status|log|show|diff)\b/i;
  const GROUP_WRITE_RE = /\b(sed\s+-i|perl\s+-pi|tee|mv|cp|rm|mkdir|rmdir|touch|truncate|chmod|chown|remove-item|del|erase|set-content|add-content|clear-content|out-file|new-item|move-item|copy-item|rename-item|set-item)\b|^git\s+(add|commit|rm|mv|checkout|switch|restore|reset|clean|revert|cherry-pick|merge|rebase)\b/i;
  const GROUP_REDIRECT_RE = /(^|[^\d<])>>?\s*\S|&>\s*\S/i;

  function groupClassify(row) {
    if (!row || row.kind !== 'toolCall' || typeof row.toolName !== 'string') return null;
    if (GROUP_EXPLORE_TOOL_RE.test(row.toolName)) return 'explore';
    if (!GROUP_SHELL_TOOL_RE.test(row.toolName)) return null;
    // 命令收集与宿主 extractToolCommands 同集（command/cmd/script/parsed_cmd；argv 数组取 -lc 后串）。
    let src = row.input && typeof row.input === 'object' ? row.input : null;
    if (!src && typeof row.inputText === 'string' && row.inputText.trim()) {
      try { src = JSON.parse(row.inputText); } catch (e) { return 'defer'; }   // 半截 JSON：透明
    }
    const cands = [];
    if (typeof src === 'string') cands.push(src);
    else if (Array.isArray(src)) {
      if (src.every(x => typeof x === 'string')) {
        const i = src.indexOf('-lc');
        cands.push(i >= 0 && typeof src[i + 1] === 'string' ? src[i + 1] : src.join(' '));
      }
    } else if (src && typeof src === 'object') {
      for (const k of ['command', 'cmd', 'script', 'parsed_cmd'])
        if (typeof src[k] === 'string' && src[k].trim()) cands.push(src[k].trim());
    }
    if (!cands.length) return 'defer';
    const segs = [];
    for (const c of cands) for (const s of String(c).split(/&&|\|\||;/g)) { const t = s.trim(); if (t) segs.push(t); }
    if (!segs.length) return 'defer';
    for (const s of segs) if (GROUP_WRITE_RE.test(s) || GROUP_REDIRECT_RE.test(s)) return 'terminal';
    for (const s of segs) if (GROUP_READ_RE.test(s)) return 'explore';
    return 'terminal';
  }

  // 运行行（及紧邻的透明行）落在 ≥2 连续同类组尾部才上报组；startedAt 锚定组首行，
  // 供 chip「查阅·执行中 Xs」从组头起算。组首行滑出快照窗口时按窗口内首行起算（仅影响计时）。
  function runningGroupOf(turn, act, complete) {
    if (complete || !act || act.kind !== 'toolCall') return null;
    const ordered = Array.from(turn.rows.values()).sort((a, b) => a.rowId - b.rowId);
    let run = null;
    for (const row of ordered) {
      if (row.rowId > act.rowId) break;
      if (row.kind !== 'toolCall') { run = null; continue; }
      const k = groupClassify(row);
      if (k === 'defer') continue;
      if (run && run.kind === k) run.len += 1;
      else run = k ? { kind: k, firstAt: Number.isFinite(row.startedAt) ? row.startedAt : null, len: 1 } : null;
    }
    return run && run.len >= 2 ? { kind: run.kind, startedAt: run.firstAt } : null;
  }

  /* 通知处理预算（issue #309 规则 12）：桥 v2 的 getState() 是整窗深拷贝，
   * 长会话（数千行）里「读 store + ingest + 回调」一次就几十毫秒，流式期间每秒数次通知就把主线程占满。
   * 上一次处理实测 ≥ MIN_COST 时，下一次处理至少间隔 min(MAX_GAP, cost × GAP_RATIO)（插件占比 ≤ ~10%）；
   * 间隔内的通知只置 pending，由唯一的尾部定时器在间隔届满时处理**最新**状态（中间快照不读不 ingest，
   * ingest 以 seq 单调，丢中间帧无副作用）；合并入库以 ingest 第二参 merged=true 告知 tracker，供其识别
   * 重挂后的补齐突发（issue #483）。廉价会话（cost < MIN_COST）与此前逐字一致：每次通知同步处理，不排
   * 任何定时器（规则 5：测试与语义依赖通知后同步更新状态条）。 */
  const BUDGET_MIN_COST_MS = 8;
  const BUDGET_GAP_RATIO = 9;
  const BUDGET_MAX_GAP_MS = 1000;

  /* changed(state)：回调拿到本次已读的 state，不应再 store.getState()（v2 桥每读一次 = 一份整窗拷贝）。
   * options.now / setTimeout / clearTimeout 是测试注入缝，缺省取 performance.now 与全局定时器。 */
  function subscribeStore(store, tracker, changed, options = {}) {
    if (!store || typeof store.getState !== 'function' || typeof store.subscribe !== 'function') return null;
    const now = options.now || (() =>
      typeof performance === 'object' && performance && typeof performance.now === 'function' ? performance.now() : Date.now());
    // AGENTS §4：全局定时器缺席时不抛进宿主通知链——arm 返回 null，调用方退回同步处理
    const arm = options.setTimeout || ((fn, ms) => (typeof setTimeout === 'function' ? setTimeout(fn, ms) : null));
    const disarm = options.clearTimeout || (t => { if (typeof clearTimeout === 'function') clearTimeout(t); });
    let closed = false, timer = null, pending = false, lastEnd = 0, lastCost = 0;
    const run = merged => {
      const started = now();
      /* changed() 跑在宿主 store 的通知分发链上，异常会冒进宿主其它订阅者——统一兜住
       * （调用方 overlay 侧另有 try 记录诊断，这里是不让异常出模块的最后闸）。 */
      try {
        const state = store.getState();
        if (tracker.ingest(state && state.snapshot, merged)) changed(state);
      } catch (e) { /* 单次通知失败不影响后续订阅 */ }
      lastEnd = now();
      lastCost = lastEnd - started;
    };
    const flush = () => {
      timer = null;
      if (closed || !pending) return;
      pending = false;
      // 资源中心任务插桩：合并批尾部的墙钟耗时经全局入口上报（独立脚本看不到 overlay 内的 zuPerfMark）
      const perfFlush = typeof window === 'object' && window && typeof window.__zuPerfFlush === 'function' ? now() : null;
      run(true);   // 合并入库：间隔内的中间帧被跳过
      if (perfFlush !== null) { try { window.__zuPerfFlush(Math.max(0, now() - perfFlush)); } catch (e) { } }
    };
    flush.__zuOwnTask = 'turnstats.flush';   // 资源中心 T1 定时器归因的自有任务标记：不与插件自身插桩重复归因
    const update = () => {
      if (closed) return;
      // 资源中心只读观测：每次 store 通知计数，微秒级；注入缝由 overlay 观测分片设置，热更新后新代重设
      if (typeof window === 'object' && window && typeof window.__zuPerfNotify === 'function') { try { window.__zuPerfNotify(); } catch (e) { } }
      if (lastCost >= BUDGET_MIN_COST_MS) {
        const wait = Math.min(BUDGET_MAX_GAP_MS, lastCost * BUDGET_GAP_RATIO) - (now() - lastEnd);
        if (wait > 0) {
          pending = true;
          if (timer === null) {
            let t = null;
            try { t = arm(flush, wait); } catch (e) { t = null; }
            if (t !== null && t !== undefined) {
              timer = t;
              if (typeof timer.unref === 'function') timer.unref();   // 不挂住 Node 测试进程
              // 资源中心合成统一下限：把成本预算刚排定的合并间隔告知补丁登记表，
              // 宿主通知合并类补丁的有效间隔取 max(预算间隔, 场景下限)——只在昂贵路径（≥8ms）到达，廉价会话零影响
              if (typeof window === 'object' && window && window.__zuPatchRegistry && typeof window.__zuPatchRegistry.budgetFloor === 'function') { try { window.__zuPatchRegistry.budgetFloor(wait); } catch (e) { } }
              return;
            }
            pending = false;   // 无法排尾部定时器：退回同步处理，绝不留下无人冲刷的 pending
          } else {
            return;
          }
        }
      }
      // 同步处理（廉价会话 / 间隔已过 / 无法排定时器）：先作废待冲刷的尾部定时器——它被后台节流而迟到时，
      // 新通知已处理了最新状态，再让它读一次整窗只是白拷贝。定时器迟到期间的通知确实被跳过了，这一条按
      // 合并入库告知 tracker（issue #483）；无法排定时器的回退没有跳过任何通知，仍是逐条入库。
      // 资源中心合成统一下限：廉价路径把预算窗归零，上一次昂贵排定的
      // 预算间隔不再持续抬高宿主通知合并窗口
      if (typeof window === 'object' && window && window.__zuPatchRegistry && typeof window.__zuPatchRegistry.budgetFloor === 'function') { try { window.__zuPatchRegistry.budgetFloor(0); } catch (e) { } }
      const skipped = pending;
      if (timer !== null) { try { disarm(timer); } catch (e) { } timer = null; }
      pending = false;
      run(skipped);
    };
    update.__zuOwnListener = true;   // 资源中心补丁标记：宿主通知合并类补丁对插件自有订阅直通
    const off = store.subscribe(update);
    if (typeof off !== 'function') { closed = true; return null; }
    update();
    return () => {
      if (closed) return;
      closed = true;
      if (timer !== null) { try { disarm(timer); } catch (e) { } timer = null; }   // 尾部定时器归订阅持有，随退订清除
      try { off(); } finally { tracker.dispose(); }
    };
  }

  // cn=true 时 token 数量按万/亿显示（≥1 亿用亿、≥1 万用万，至多两位小数去尾零，数字与单位不留空格），
  // 与 overlay.js fmt() / token_rate.py fmt_cn 同规则；不足 1 万沿用千分位。
  function formatTokens(n, cn, forceKmb) {
    if (forceKmb) {
      // 对原始 token 数按显示精度四舍五入，避免缩放后浮点半数偏差。
      if (n >= 1e9) return (Math.round(n / 1e7) / 100).toFixed(2) + 'B';
      if (n >= 1e6) return (Math.round(n / 1e4) / 100).toFixed(2) + 'M';
      if (n >= 1e3) return (Math.round(n / 100) / 10).toFixed(1) + 'K';
      return String(n);
    }
    if (cn && n >= 1e8) return trimFixed(n / 1e8) + '亿';
    if (cn && n >= 1e4) return trimFixed(n / 1e4) + '万';
    return n.toLocaleString();
  }
  function trimFixed(x) { return x.toFixed(2).replace(/\.?0+$/, ''); }

  // lang='en' 时界面文案取英文（issue #607：统计行跟随 ⚙ 语言 语言节）；
  // 缺省与其余取值保持中文。token 数格式不受 lang 影响，仍只由 cn / forceKmb 决定。
  function format(stats, cn, forceKmb, lang) {
    if (!stats) return '';
    const en = lang === 'en';
    if (!stats.complete) {
      const speed = stats.characterRate === null ? '' : ` · ${stats.characterRate.toFixed(1)} ${en ? 'chars/s' : '字符/s'}`;
      return `⚡ ${en ? 'Generating' : '生成中'} · ${en ? 'observed' : '已观察'} ${(stats.observedMs / 1000).toFixed(1)}s${speed}`;
    }
    const speed = stats.tokenRate == null || !Number.isFinite(stats.tokenRate)
      ? (en ? 'Generation time missing, rate hidden' : '生成时长缺失，暂不显示速率')
      : `${stats.tokenRate.toFixed(1)} token/s`;
    const output = stats.outputTokens === null
      ? (en ? 'Output unknown' : '输出未知')
      : `${en ? 'Output' : '输出'} ${formatTokens(stats.outputTokens, cn, forceKmb)} token`;
    // 英文省略「耗时」词干，同浮层词典 L(" · 耗时 ", " · ")
    const duration = stats.durationMs === null ? '' : ` · ${en ? '' : '耗时 '}${(stats.durationMs / 1000).toFixed(1)}s`;
    const status = stats.state === 'failed' ? ` · ${en ? 'failed' : '失败'}`
      : stats.state === 'completedInterrupted' ? ` · ${en ? 'interrupted' : '已中断'}` : '';
    return `⚡ ${speed} · ${output}${duration}${status}`;
  }

  /* ---------- v258：运行时合成桥（renderer_bridge.py BRIDGE_TEMPLATE 当前代的免混淆名同契约实现） ----------
   * 静态桥由 renderer_bridge.py 按版本混淆名打进宿主 asar；客户端升级到 HOST_TARGETS 表外
   * 版本、桥未部署或 Windows 运行期替换被拒时，由本模块在渲染端自行合成同契约的三个只读
   * 访问器（__zusageGetExistingConversationStore / __zusageAcquireConversationStore /
   * __zusageConversationDiagnostics）。宿主 SessionDataLayer 注册表 Map 无法按混淆名定位
   * （名字随版本轮换），靠一次性 Map.prototype 探针按条目形状捕获；捕获后立即还原原型方法
   * （零常驻开销）。key/topic 公式按 renderer_bridge.py AUTO_NAMES 钉死的宿主形状
   * （`${remote??"__base__"} ${workspaceIdentity?.trim()||workspacePath}` / `conversation/<sid>`，
   * 跨版本稳定；宿主若改公式则合成桥静默失配降级 DB，不崩溃）。overlay 每个心跳 tick 重新
   * 探测全局，迟到安装无需重启即被采用。 */
  let zuRegistry = null;   // 捕获的宿主注册表（installRuntimeBridge 注入或探针捕获）
  const ZU_SCOPE_FIELDS_GET = ["sessionId", "workspacePath", "workspaceIdentity", "remoteSessionId"];
  const ZU_SCOPE_FIELDS_ACQUIRE = ["sessionId", "workspacePath", "workspaceIdentity"];
  function zuKeyOf(scope) {
    return `${scope.remoteSessionId ?? "__base__"} ${scope.workspaceIdentity?.trim() || scope.workspacePath}`;
  }
  function zuTopicOf(sessionId) { return "conversation/" + sessionId; }
  function zuSnapshot(value, seen = new WeakMap()) {
    if (value === null || typeof value !== "object") {
      if (typeof value === "function" || typeof value === "symbol")
        throw new TypeError("Unsupported snapshot value");
      return value;
    }
    if (seen.has(value)) return seen.get(value);
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
      throw new TypeError("Unsupported snapshot object");
    const result = Array.isArray(value) ? [] : Object.create(null);
    seen.set(value, result);
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === "length") continue;
      const d = Object.getOwnPropertyDescriptor(value, key);
      if (!("value" in d)) throw new TypeError("Unsupported snapshot accessor");
      Object.defineProperty(result, key, {
        value: zuSnapshot(d.value, seen), enumerable: d.enumerable,
        writable: false, configurable: false
      });
    }
    if (Array.isArray(value)) result.length = value.length;
    return Object.freeze(result);
  }
  function zuWrapStore(store, current, release) {
    let stopped = false;
    const cancellations = new Set();
    /* 快照缓存按底层状态引用取键（issue #307）：宿主 React 以 useSyncExternalStore
     * （Object.is 语义）消费本包装，同一底层状态必须映射到同一冻结快照，否则宿主把
     * 每次读取都当作「渲染期间 store 又变了」而无限重渲染（React error #185）。
     * 宿主通知先失效缓存再转发——就地变更一经通知即可在下一次读取可见；未经通知的
     * 就地变更按订阅契约本就不可观察。 */
    let lastRaw = null, lastSnap = null, hasSnap = false;
    const off = () => {
      if (stopped) return;
      stopped = true;
      for (const cancel of [...cancellations]) cancel();
      try { release?.(); } catch (_) {}
    };
    const active = () => {
      if (stopped) return false;
      if (current()) return true;
      off();
      return false;
    };
    return Object.freeze({
      getState: () => {
        if (!active()) { hasSnap = false; return null; }
        const raw = store.getState();
        if (!hasSnap || raw !== lastRaw) {
          const snap = zuSnapshot(raw);   // 先构造后提交：构造抛出时缓存原样保留
          lastRaw = raw;
          lastSnap = snap;
          hasSnap = true;
        }
        return lastSnap;
      },
      subscribe: callback => {
        if (typeof callback !== "function") throw new TypeError("Invalid callback");
        if (!active()) return () => {};
        let cancelled = false;
        const cancel = () => {
          if (cancelled) return;
          cancelled = true;
          cancellations.delete(cancel);
          try { unsubscribe(); } catch (_) {}
        };
        const unsubscribe = store.subscribe(() => {
          if (cancelled || !active()) return;
          hasSnap = false;   // 先失效缓存再转发：就地变更也由此覆盖
          try {
            const result = callback();
            if (result && typeof result.then === "function")
              Promise.resolve(result).catch(() => {});
          } catch (_) {}
        });
        cancellations.add(cancel);
        return cancel;
      },
      off
    });
  }
  function zuCheckedScope(scope, fields, noWhitespace) {
    if (!scope || typeof scope !== "object" || Array.isArray(scope))
      throw new TypeError("Invalid conversation scope");
    const descriptors = Object.getOwnPropertyDescriptors(scope);
    if (Reflect.ownKeys(descriptors).some(key => !fields.includes(key)))
      throw new TypeError("Unknown conversation scope field");
    const checked = Object.create(null);
    for (const key of fields) {
      const d = descriptors[key];
      if (!d) continue;
      if (!("value" in d) || typeof d.value !== "string" ||
          !d.value.trim() || /[\x00-\x1f\x7f]/.test(d.value))
        throw new TypeError("Invalid conversation scope field");
      if (noWhitespace.includes(key) && /\s/.test(d.value))
        throw new TypeError("Invalid conversation identifier");
      if (key === "remoteSessionId" && d.value === "__base__")
        throw new TypeError("Reserved remote identifier");
      checked[key] = d.value;
    }
    return checked;
  }
  function zuGetExistingConversationStore(scope) {
    const checked = zuCheckedScope(scope, ZU_SCOPE_FIELDS_GET, ["sessionId", "remoteSessionId"]);
    if (!checked.sessionId || !checked.workspacePath)
      throw new TypeError("Missing conversation scope field");
    const key = zuKeyOf(checked), topic = zuTopicOf(checked.sessionId);
    const entry = zuRegistry.get(key), layer = entry?.layer;
    const session = layer?.entries.get(topic), store = session?.store;
    const current = () => !!store && zuRegistry.get(key) === entry && !entry.stale &&
      !layer.disposed && layer.entries.get(topic) === session &&
      session.store === store && !store.closed;
    if (!current()) return null;
    return zuWrapStore(store, current, null);
  }
  /* 受限 acquire：仅 sess_subagent_ 前缀 + __base__ 本地键；租约 refcount 由宿主持有，
   * 包装层 off() 时 release。scope 校验与 get 同规（非法 throw TypeError）；其余所有
   * miss/失败返回 null（绝不 throw），调用方按 2s 重试。 */
  function zuAcquireConversationStore(scope) {
    const checked = zuCheckedScope(scope, ZU_SCOPE_FIELDS_ACQUIRE, ["sessionId"]);
    if (!checked.sessionId || !checked.sessionId.startsWith("sess_subagent_")) return null;
    const key = zuKeyOf(checked);
    if (typeof key !== "string" || !key.startsWith("__base__ ")) return null;
    const entry = zuRegistry.get(key), layer = entry?.layer;
    if (!entry || entry.stale || !layer || layer.disposed ||
        typeof layer.acquire !== "function") return null;
    const topic = zuTopicOf(checked.sessionId);
    let lease = null;
    try { lease = layer.acquire(checked.sessionId); } catch (_) { return null; }
    const store = lease && lease.store;
    if (!store || store.closed) {
      try { lease?.release(); } catch (_) {}
      return null;
    }
    const current = () => !!store && !store.closed && zuRegistry.get(key) === entry &&
      !entry.stale && !layer.disposed && layer.entries.get(topic)?.store === store;
    return zuWrapStore(store, current, () => lease.release());
  }
  function zuConversationDiagnostics() {
    const keys = [], sessions = [];
    for (const [key, entry] of zuRegistry) {
      keys.push(key);
      const layer = entry && entry.layer;
      if (!layer || layer.disposed || entry.stale) continue;
      for (const [topic, session] of layer.entries) {
        const store = session && session.store;
        const state = store && !store.closed && store.getState();
        sessions.push({ key, topic, status: state ? (state.status || "unknown") : "unavailable",
          seq: state && state.snapshot ? state.snapshot.seq : null });
      }
    }
    return { keys, sessions };
  }
  function zuInstallBridgeGlobals() {
    if (!zuRegistry) return;
    const g = typeof globalThis === "object" && globalThis ? globalThis : null;
    if (!g) return;
    g.__zusageGetExistingConversationStore = zuGetExistingConversationStore;
    g.__zusageAcquireConversationStore = zuAcquireConversationStore;
    g.__zusageConversationDiagnostics = zuConversationDiagnostics;
    if (typeof window === "object" && window && window !== g) {   // vm 沙箱里 window 与 globalThis 分离；真实渲染端二者同一
      window.__zusageGetExistingConversationStore = zuGetExistingConversationStore;
      window.__zusageAcquireConversationStore = zuAcquireConversationStore;
      window.__zusageConversationDiagnostics = zuConversationDiagnostics;
    }
  }
  /* 一次性探针：key 形如 `<remote> <workspace>`（首段无空白）且条目带 layer.entries/acquire、
   * stale/refCount 形状即认定是宿主注册表，当场捕获 this 并还原原生方法（try/finally 保证
   * 原调用返回值与异常完全不变）。Node 直 require（单元测试）无 window，不布防。 */
  let zuOrigMapGet = null, zuOrigMapSet = null;
  const ZU_REGISTRY_KEY_RE = /^(?:__base__|[^\s]+) \S/;
  function zuEntryLooksReal(entry) {
    return !!(entry && typeof entry === "object" && entry.layer &&
      entry.layer.entries instanceof Map && typeof entry.layer.acquire === "function" &&
      typeof entry.stale === "boolean" && typeof entry.refCount === "number");
  }
  function zuRestoreMapProto() {
    try {
      if (zuOrigMapGet) Map.prototype.get = zuOrigMapGet;
      if (zuOrigMapSet) Map.prototype.set = zuOrigMapSet;
    } catch (e) { }
    zuOrigMapGet = null;
    zuOrigMapSet = null;
  }
  function zuCaptureRegistry(map, key, entry) {
    if (zuRegistry || zuOrigMapSet === null || !(map instanceof Map) ||
        typeof key !== "string" || !ZU_REGISTRY_KEY_RE.test(key) || !zuEntryLooksReal(entry)) return;
    zuRegistry = map;
    zuRestoreMapProto();
    zuInstallBridgeGlobals();
  }
  function zuArmRegistryProbe() {
    if (zuRegistry || zuOrigMapGet || typeof Map !== "function" ||
        typeof Map.prototype.get !== "function" || typeof Map.prototype.set !== "function") return;
    if (typeof globalThis.__zusageRegistryHooked !== "undefined") return;   // 上代实例已布防（钩子闭包仍有效）：重注入不叠层
    try {
      zuOrigMapGet = Map.prototype.get;
      zuOrigMapSet = Map.prototype.set;
      Map.prototype.set = function (k, v) {
        const orig = zuOrigMapSet;   // 捕获会就地还原本体方法并置空引用，闭包内先固定本次原函数
        try { zuCaptureRegistry(this, k, v); } catch (e) { }
        return orig.call(this, k, v);
      };
      Map.prototype.get = function (k) {
        const orig = zuOrigMapGet;
        let result;
        try {
          result = orig.call(this, k);
        } finally {
          try { if (result) zuCaptureRegistry(this, k, result); } catch (e) { }
        }
        return result;
      };
      if (typeof globalThis === "object" && globalThis) globalThis.__zusageRegistryHooked = true;
    } catch (e) { zuRestoreMapProto(); }
  }
  /* 测试/运维注入口：已知宿主注册表时直接注入（跳过探针）。重复安装/二次捕获一律拒绝。 */
  function installRuntimeBridge(registryMap) {
    if (!(registryMap instanceof Map) || zuRegistry) return false;
    zuRegistry = registryMap;
    zuRestoreMapProto();
    zuInstallBridgeGlobals();
    return true;
  }
  if (typeof globalThis.__zusageGetExistingConversationStore !== "function" &&
      typeof window !== "undefined" && window && window.document) {
    zuArmRegistryProbe();   // 静态桥缺席（表外版本/未部署）才布防；先注入的静态桥直接短路
  }

  return { createTracker, subscribeStore, format, formatTokens, installRuntimeBridge };
});
