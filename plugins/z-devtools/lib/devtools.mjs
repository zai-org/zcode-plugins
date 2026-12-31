// Z DevTools 的状态拥有者：跟踪的会话（watch、分项、变化、底部多插槽、缓存诊断）与挂起的等待者都只在这里，页面只画。
//
//   userConfig（ctx.config）─────────► 读取并监听各底部插槽开关，变更时同步所有跟踪与已发布会话（关闭项发 null 清除）
//   extensions/context ─ 多了一步 ─► 跟踪的会话：问一次 contextUsage（同一会话一次一个，中途又多一步就做完再问）→ 留最近 8 份
//   会话 topic（watch）─ 帧 ─────────► model / mode 变了、出现压缩标记：记一条变化；各插槽按差异调用 slots.set
//   页面 attach / detach ────────────► 钉住或放开这个会话；wait 挂起到这个会话的修订号变了
//
// 跟踪的会话：打开着页面的总会跟踪；最近活跃的（按上下文汇总的 updatedAtMs）补到 TRACK_AUTO_MAX 个。不计时：只按事件。
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_FOOTER_SETTINGS,
  FOOTER_SLOTS,
  contextDiff,
  diagnoseCache,
  footerSettingsFrom,
  footerSlotsOf,
  sameStatus,
  statusOf,
} from "../ui/js/derive.mjs";
import { describe, trimEntity, writeJsonAtomic } from "./util.mjs";

const TRACK_AUTO_MAX = 4;
const SNAPSHOTS_MAX = 8;
const CHANGES_MAX = 50;
const WAITERS_MAX = 6;
const EXPORT_ROWS_MAX = 2000;
const EXPORT_PAGE = 200;
const EXPORTS_KEPT = 10;
const READ_GRANTS = ["sessions.read", "sessions.write", "sessions.fullAccess"];

export class Devtools {
  /** @param {import("@zcode/extension-api").ExtensionContext} ctx */
  constructor(ctx) {
    this.ctx = ctx;
    /** 每次激活换一个：页面带着旧的来就立即回答，从头要 */
    this.epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    /** sessionId → 修订号 */
    this.revisions = new Map();
    /** sessionId → Track */
    this.tracked = new Map();
    /** sessionId → Map<slotId, SlotValue>：记录各会话已发布的非空底部插槽，用于差量同步与关闭项清理 */
    this.publishedSlots = new Map();
    /** sessionId → 打开着的页面数 */
    this.pins = new Map();
    /** @type {{ session: string, after: number, resolve: (value: unknown) => void }[]} */
    this.waiters = [];
    this.footerSettings = { ...DEFAULT_FOOTER_SETTINGS };
    /** 防止启动时晚到的 config.get() 覆盖更新的 onDidChange() */
    this.configGeneration = 0;
    this.stopped = false;
    /** 这个进程里导出过几次：文件名的序号 */
    this.exports = 0;
  }

  start() {
    const { ctx } = this;
    const handle = (method, handler) => ctx.pages.handle(method, (params, call) => handler(params ?? {}, bound(call)));
    ctx.subscriptions.push(
      handle("attach", (_params, session) => this.attach(session)),
      handle("detach", (_params, session) => this.detach(session)),
      handle("snapshot", (_params, session) => this.snapshot(session)),
      handle("wait", (params, session) => this.wait(session, params)),
      handle("totals", (_params, session) => ctx.context.totals(session)),
      handle("export", (_params, session) => this.exportBundle(session)),
      ctx.context.onDidChange((sessions) => this.onContext(sessions)),
      ctx.telemetry ? ctx.telemetry.onDidChange((sessions) => this.onTelemetry(sessions)) : { dispose: () => {} },
      ctx.grants.onDidChange(() => this.onGrants()),
      ctx.config ? ctx.config.onDidChange((values) => this.onConfig(values)) : { dispose: () => {} },
      { dispose: () => this.stop() },
    );
    if (ctx.config?.get) {
      return this.readConfig().then(() => {
        if (!this.stopped) this.seedInitial();
      });
    }
    this.seedInitial();
    return undefined;
  }

  seedInitial() {
    this.onContext(this.ctx.context.sessions().map((item) => item.sessionId));
    if (this.ctx.telemetry) this.onTelemetry(this.ctx.telemetry.sessions());
  }

  async readConfig() {
    const generation = this.configGeneration;
    try {
      const values = await this.ctx.config.get();
      if (this.stopped || this.configGeneration !== generation) return;
      this.applyConfig(values);
    } catch (error) {
      this.ctx.log.warn("reading plugin settings failed; using defaults", describe(error));
    }
  }

  onConfig(values) {
    if (this.stopped) return;
    this.configGeneration += 1;
    this.applyConfig(values);
  }

  applyConfig(values) {
    const { settings, problems } = footerSettingsFrom(values);
    if (problems.length > 0) this.ctx.log.warn("invalid footer config values; using defaults", { problems });
    const changed = FOOTER_SLOTS.some((item) => settings[item.key] !== this.footerSettings[item.key]);
    this.footerSettings = settings;
    if (!changed) return;
    for (const track of this.tracked.values()) {
      this.refresh(track);
      this.bump(track.session);
    }
    for (const [session, published] of this.publishedSlots.entries()) {
      if (this.tracked.has(session)) continue;
      const step = this.ctx.context.steps(session).at(-1) ?? null;
      const fromStep = footerSlotsOf(null, step, { idle: true, settings: this.footerSettings });
      const next = {};
      for (const item of FOOTER_SLOTS) {
        if (!this.footerSettings[item.key]) next[item.slotId] = null;
        else next[item.slotId] = fromStep[item.slotId] ?? published.get(item.slotId) ?? null;
      }
      this.syncFooter(session, next);
    }
    for (const session of this.pins.keys()) {
      if (!this.tracked.has(session)) this.bump(session);
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const track of this.tracked.values()) track.watch?.dispose();
    this.tracked.clear();
    this.publishedSlots.clear();
    for (const waiter of this.waiters.splice(0)) waiter.resolve({ epoch: this.epoch, revision: 0, stopped: true });
  }

  canRead() {
    return this.ctx.grants.current().some((item) => READ_GRANTS.includes(item));
  }

  canObserve() {
    return this.ctx.grants.current().includes("context.observe");
  }

  // ── 修订号与等待者 ──

  revision(session) {
    return this.revisions.get(session) ?? 0;
  }

  bump(session) {
    this.revisions.set(session, this.revision(session) + 1);
    const ready = this.waiters.filter((waiter) => waiter.session === session);
    if (ready.length === 0) return;
    this.waiters = this.waiters.filter((waiter) => waiter.session !== session);
    for (const waiter of ready) waiter.resolve({ epoch: this.epoch, revision: this.revision(session) });
  }

  /** 修订号比 after 新（或 epoch 不同）立即回答，不然挂起；多出来时最旧的那个立即回答（evicted） */
  wait(session, params) {
    const position = { epoch: this.epoch, revision: this.revision(session) };
    if (this.stopped) return { ...position, stopped: true };
    if (params.epoch !== this.epoch || position.revision > Number(params.after ?? 0)) return position;
    return new Promise((resolve) => {
      this.waiters.push({ session, after: Number(params.after ?? 0), resolve });
      if (this.waiters.length > WAITERS_MAX) {
        const oldest = this.waiters.shift();
        oldest.resolve({ epoch: this.epoch, revision: this.revision(oldest.session), evicted: true });
      }
    });
  }

  // ── 跟踪的会话 ──

  newTrack(session) {
    const track = {
      session,
      watch: null,
      watchCode: null,
      view: null,
      lastSeq: -1,
      snapshots: [],
      contextError: null,
      querying: false,
      again: false,
      changes: [],
      seenMarkers: new Set(),
      config: null,
      status: null,
      diagnosis: [],
      touchedAt: Date.now(),
    };
    this.tracked.set(session, track);
    this.ensureWatch(track);
    return track;
  }

  activity(session) {
    const summary = this.ctx.context.sessions().find((item) => item.sessionId === session);
    return summary?.updatedAtMs ?? this.tracked.get(session)?.touchedAt ?? 0;
  }

  /** 没钉住的跟踪会话多于 TRACK_AUTO_MAX 时，淘汰最久没活动的 */
  enforceLimit() {
    const loose = [...this.tracked.keys()].filter((session) => !this.pins.get(session));
    if (loose.length <= TRACK_AUTO_MAX) return;
    loose.sort((a, b) => this.activity(a) - this.activity(b));
    for (const session of loose.slice(0, loose.length - TRACK_AUTO_MAX)) this.untrack(session);
  }

  /** 不再跟踪：停 watch，底部插槽留最后的值但清掉活动插槽，丢掉分项与诊断 */
  untrack(session) {
    const track = this.tracked.get(session);
    if (!track) return;
    track.watch?.dispose();
    this.tracked.delete(session);
    const last = this.ctx.context.steps(session).at(-1) ?? null;
    this.syncFooter(session, footerSlotsOf(track.view, last, { idle: true, settings: this.footerSettings }));
    this.bump(session);
  }

  // 修复：W6 起上下文汇总与 org 均不再带 workspaceKey，会话只按 sessionId 寻址；
  // 去掉 workspaceKey 门控与旧 target.workspaceKey，避免未拿到 workspaceKey 时卡住 watch / contextUsage / export。
  ensureWatch(track) {
    if (track.watch || !this.canRead()) return;
    track.watchCode = null;
    track.watch = this.ctx.sessions.watch({ sessionId: track.session }, (view) =>
      this.onWatch(track, view),
    );
  }

  onWatch(track, view) {
    if (this.tracked.get(track.session) !== track) return;
    if (view.status === "failed") {
      track.watch = null;
      track.watchCode = view.code;
      track.view = null;
      this.refresh(track);
      this.bump(track.session);
      return;
    }
    track.view = view;
    const changed = this.recordChanges(track, view);
    if (this.refresh(track) || changed) this.bump(track.session);
  }

  /** model / mode 变了、出现新的压缩标记：各记一条。第一帧只记下当时的值 */
  recordChanges(track, view) {
    const config = view.state?.config ?? {};
    const now = { model: config.model ?? null, mode: config.mode ?? null };
    const before = track.config;
    track.config = now;
    const found = [];
    if (before) {
      for (const kind of ["model", "mode"])
        if (now[kind] !== before[kind]) found.push({ at: Date.now(), kind, before: before[kind], after: now[kind] });
    }
    for (const row of view.collections?.rows ?? []) {
      if (row.kind !== "timelineMarker" || row.marker !== "compact" || track.seenMarkers.has(row.id)) continue;
      // 压缩占位行在运行中为 running，失败/noop/cancelled 不改变历史；只记录成功（或旧版无 status 字段的标记）
      const status = row.detail?.status;
      if (status && status !== "success") continue;
      track.seenMarkers.add(row.id);
      if (before) found.push({ at: Number(row.createdAt ?? Date.now()), kind: "compaction", detail: row.detail ?? null });
    }
    if (found.length === 0) return false;
    track.changes = [...track.changes, ...found].slice(-CHANGES_MAX);
    return true;
  }

  /** 重算合并摘要、各底部插槽与缓存诊断；插槽按差异更新或清除。回有没有变 */
  refresh(track) {
    const steps = this.ctx.context.steps(track.session);
    const last = steps.at(-1) ?? null;
    const value = statusOf(track.view, last);
    const statusChanged = !sameStatus(value, track.status);
    track.status = value;
    const slotsChanged = this.syncFooter(track.session, footerSlotsOf(track.view, last, { settings: this.footerSettings }));
    const diagnosis = diagnoseCache(steps, track.snapshots, track.changes);
    const diagnosisChanged = JSON.stringify(diagnosis) !== JSON.stringify(track.diagnosis);
    track.diagnosis = diagnosis;
    return statusChanged || slotsChanged || diagnosisChanged;
  }

  /** 逐项对比每个底部插槽并差量调用 slots.set（关闭或无数据时发 null 清除） */
  syncFooter(session, nextSlots) {
    if (this.stopped) return false;
    let published = this.publishedSlots.get(session);
    let changed = false;
    for (const item of FOOTER_SLOTS) {
      const prev = published?.get(item.slotId) ?? null;
      const next = nextSlots[item.slotId] ?? null;
      if (sameStatus(prev, next)) continue;
      changed = true;
      if (next) {
        if (!published) {
          published = new Map();
          this.publishedSlots.set(session, published);
        }
        published.set(item.slotId, next);
      } else {
        published?.delete(item.slotId);
      }
      this.setSlot(session, item.slotId, next);
    }
    if (published && published.size === 0) this.publishedSlots.delete(session);
    else if (published && this.publishedSlots.size > 64) {
      for (const known of this.publishedSlots.keys()) {
        if (this.publishedSlots.size <= 64) break;
        if (known !== session && !this.tracked.has(known)) this.publishedSlots.delete(known);
      }
    }
    return changed;
  }

  setSlot(session, slot, value) {
    this.ctx.slots
      .set(slot, value, { session })
      .catch((error) => this.ctx.log.warn("setting a footer slot failed", { session, slot, ...describe(error) }));
  }

  // ── 事件 ──

  onContext(sessions) {
    const all = this.ctx.context.sessions();
    const summaries = new Map(all.map((item) => [item.sessionId, item]));
    // 只给最近活跃的前几个建跟踪（不然启动时 64 个会话都先订再淘汰）
    const recent = new Set(
      [...all].sort((a, b) => b.updatedAtMs - a.updatedAtMs).slice(0, TRACK_AUTO_MAX).map((item) => item.sessionId),
    );
    for (const session of sessions) {
      const summary = summaries.get(session);
      const steps = this.ctx.context.steps(session);
      let track = this.tracked.get(session);
      if (!summary && steps.length === 0) {
        // 会话删了或被淘汰出上下文的数据：没钉住就不再跟踪
        if (track && !this.pins.get(session)) this.untrack(session);
        else this.bump(session);
        continue;
      }
      if (!track) {
        if (!recent.has(session) && !this.pins.get(session)) continue;
        track = this.newTrack(session);
      }
      track.touchedAt = Date.now();
      const last = steps.at(-1);
      if (last && last.seq !== track.lastSeq) {
        track.lastSeq = last.seq;
        void this.snapshotContext(track);
      }
      this.refresh(track);
      this.bump(session);
    }
    this.enforceLimit();
  }

  /** P-b：遥测 Span 环变化时唤醒对应会话的页面（只触发已被钉住或正在跟踪的会话） */
  onTelemetry(sessions) {
    for (const session of sessions) {
      const track = this.tracked.get(session);
      if (track) track.touchedAt = Date.now();
      if (track || this.pins.get(session)) this.bump(session);
    }
  }

  onGrants() {
    for (const track of this.tracked.values()) {
      this.ensureWatch(track);
      this.refresh(track);
      this.bump(track.session);
    }
  }

  /** 问一次分项；同一会话一次只问一个，中途又多一步就做完再问 */
  async snapshotContext(track) {
    if (!this.canObserve()) return;
    if (track.querying) {
      track.again = true;
      return;
    }
    track.querying = true;
    try {
      do {
        track.again = false;
        const seq = track.lastSeq;
        try {
          const usage = await this.ctx.context.usage(track.session);
          track.snapshots = [...track.snapshots, { seq, at: Date.now(), usage }].slice(-SNAPSHOTS_MAX);
          track.contextError = null;
        } catch (error) {
          track.contextError = describe(error);
        }
        if (this.tracked.get(track.session) !== track) return;
        this.refresh(track);
        this.bump(track.session);
      } while (track.again);
    } finally {
      track.querying = false;
    }
  }

  // ── 页面方法 ──

  async attach(session) {
    this.pins.set(session, (this.pins.get(session) ?? 0) + 1);
    let track = this.tracked.get(session);
    if (!track) {
      track = this.newTrack(session);
      const last = this.ctx.context.steps(session).at(-1);
      if (last) track.lastSeq = last.seq;
      void this.snapshotContext(track);
      this.refresh(track);
    }
    this.bump(session);
    return this.snapshot(session);
  }

  detach(session) {
    const count = (this.pins.get(session) ?? 0) - 1;
    if (count > 0) this.pins.set(session, count);
    else this.pins.delete(session);
    this.enforceLimit();
    return null;
  }

  snapshot(session) {
    const track = this.tracked.get(session) ?? null;
    const snapshots = track?.snapshots ?? [];
    const latest = snapshots.at(-1) ?? null;
    const previous = snapshots.at(-2) ?? null;
    return {
      epoch: this.epoch,
      revision: this.revision(session),
      session,
      granted: [...this.ctx.grants.current()],
      tracked: Boolean(track),
      pinned: this.pins.get(session) ?? 0,
      watch: track ? { live: Boolean(track.watch), code: track.watchCode } : null,
      summary: this.ctx.context.sessions().find((item) => item.sessionId === session) ?? null,
      steps: this.ctx.context.steps(session),
      dropped: this.ctx.context.dropped(),
      telemetryAvailable: Boolean(this.ctx.telemetry),
      telemetrySpans: this.ctx.telemetry ? [...this.ctx.telemetry.spans(session)] : [],
      telemetryDropped: this.ctx.telemetry ? this.ctx.telemetry.dropped() : 0,
      snapshots,
      contextDiff: contextDiff(previous?.usage, latest?.usage),
      contextError: track?.contextError ?? null,
      status: track?.status ?? null,
      footerSettings: { ...this.footerSettings },
      changes: track?.changes ?? [],
      diagnosis: track?.diagnosis ?? [],
    };
  }

  // ── 导出诊断包 ──

  async exportBundle(session) {
    const { ctx } = this;
    const snapshot = this.snapshot(session);
    const warnings = [];
    const settle = async (label, promise) => {
      try {
        return await promise;
      } catch (error) {
        warnings.push({ label, ...describe(error) });
        return null;
      }
    };
    // 不在跟踪里的会话（页面关了、被淘汰）也能导出：W6 查询目标只带 sessionId
    const target = { sessionId: session };
    const totals = this.canObserve() ? await settle("totals", ctx.context.totals(session)) : null;
    let rows = [];
    let subagents = null;
    if (this.canRead()) {
      subagents = await settle("subagents", ctx.sessions.query("session.subagents", target, {}));
      rows = (await settle("rows", this.allRows(target))) ?? [];
    } else warnings.push({ label: "rows", code: "precondition.notAuthorized", message: "needs sessions.read" });
    const track = this.tracked.get(session);
    const bundle = {
      kind: "z-devtools.bundle",
      version: 1,
      exportedAt: new Date().toISOString(),
      plugin: { id: ctx.plugin.id, version: ctx.plugin.version },
      ...snapshot,
      state: track?.view?.status === "live" ? trimEntity(track.view.state) : null,
      totals,
      subagents,
      rows: rows.map(trimEntity),
      warnings,
    };
    const dir = join(ctx.plugin.dataPath, "exports");
    // 名字按时间（到毫秒）再加这个进程里的序号：同一毫秒导出两次也不互相覆盖；按名字排序就是按时间排序（清理旧文件靠它）
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("Z", "").replace("T", "-").replace(".", "-");
    this.exports += 1;
    const path = join(dir, `${session.replace(/[^A-Za-z0-9_-]/g, "_")}-${stamp}-${String(this.exports).padStart(4, "0")}.json`);
    const bytes = await writeJsonAtomic(path, bundle);
    await this.pruneExports(dir);
    ctx.log.info("exported a diagnostic bundle", { session, path, bytes, rows: rows.length });
    return { path, bytes, rows: rows.length, warnings };
  }

  /** rows.range 从新往旧翻，至多 EXPORT_ROWS_MAX 行；按 (createdAtSeq, id) 排 */
  async allRows(target) {
    const byId = new Map();
    let beforeId;
    for (;;) {
      const page = await this.ctx.sessions.query("rows.range", target, { limit: EXPORT_PAGE, ...(beforeId ? { beforeId } : {}) });
      const rows = Array.isArray(page?.rows) ? page.rows : [];
      for (const row of rows) byId.set(row.id, row);
      if (!page?.hasMore || rows.length === 0 || byId.size >= EXPORT_ROWS_MAX) break;
      const oldest = [...rows].sort(byRowOrder)[0];
      if (oldest.id === beforeId) break;
      beforeId = oldest.id;
    }
    return [...byId.values()].sort(byRowOrder);
  }

  async pruneExports(dir) {
    try {
      const files = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
      for (const name of files.slice(0, Math.max(0, files.length - EXPORTS_KEPT))) await rm(join(dir, name), { force: true });
    } catch (error) {
      this.ctx.log.warn("pruning old exports failed", describe(error));
    }
  }
}

/** 页面开在右侧面板，App 总会带上会话；没带（从主区打开）时回错误 */
function bound(call) {
  if (typeof call.session !== "string" || call.session.length === 0)
    throw Object.assign(new Error("this page has no bound session"), { code: "devtools.noSession" });
  return call.session;
}

function byRowOrder(a, b) {
  const seq = Number(a.createdAtSeq ?? 0) - Number(b.createdAtSeq ?? 0);
  if (seq !== 0) return seq;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
