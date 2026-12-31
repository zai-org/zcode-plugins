// 页面到自己的扩展与会话：request、挂起的 wait 泵、页面自己的只读连接（订会话、查询）。
//
//   attach ─► 扩展钉住这个会话，回 snapshot
//   泵：wait{epoch, after}（挂起，这个会话变了才回答）─► snapshot ─► 画 ─► 再 wait
//   会话的行与 state：页面自己的只读连接订，不经扩展
//   不计时：回答被淘汰（evicted）或扩展不可用时停下，等人点「继续」、页面回到前台、或下一次操作成功
export const host = globalThis.window?.zcodeExtension ?? null;
/** 页面开在右侧面板、绑这个会话（zcodeExtension.context，App 填，页面改不了；z-code rust-cli/extensions.md §18）；从主区打开时为 null */
export const boundSession = host?.context?.session?.id ?? null;

export function request(method, params) {
  if (!host) return Promise.reject(Object.assign(new Error("no window.zcodeExtension"), { code: "devtools.noHost" }));
  return host.request(method, params ?? null);
}

// 修复：W6 已移除会话 topic 的 `ws/<workspaceKey>/` 前缀，统一为 `session/<sessionId>`；
// 继续发旧格式会被 Host 扩展页白名单（parseSessionTopic）按 precondition.notAuthorized 拒绝。
export function sessionTopic(sessionId) {
  return `session/${sessionId}`;
}

/** 订这个会话；listener 拿到 { status, error, state, collections }。回退订函数 */
export function subscribeSession(listener) {
  return host.subscribe(sessionTopic(boundSession), listener);
}

/** 页面自己的只读查询（target 是指定会话，缺省为绑定的会话） */
export function query(type, params, sessionId = boundSession) {
  return host.query(type, { sessionId }, params ?? {});
}

/** 请 App 在当前窗口打开指定会话（如子代理会话） */
export function openSession(sessionId) {
  if (!host?.openSession) return Promise.resolve({ opened: false, reason: "unsupported" });
  return host.openSession(sessionId);
}

/** 一个调用的结局：{ ok, value } 或 { ok: false, code, message } */
export async function settle(promise) {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, code: error?.code ?? null, message: error?.message ?? String(error) };
  }
}

/** @param {{ onSnapshot: (snapshot: any) => void, onStatus: (status: { state: string, code?: string | null }) => void }} handlers */
export function createPump({ onSnapshot, onStatus }) {
  let epoch = null;
  let revision = 0;
  let running = false;
  let started = false;
  let refreshing = null;
  let again = false;

  const accept = (snapshot) => {
    epoch = snapshot.epoch;
    revision = snapshot.revision;
    onSnapshot(snapshot);
  };

  /** 同时只有一个 snapshot 在途；又有人要时做完再要一次 */
  async function refresh() {
    if (refreshing) {
      again = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        again = false;
        accept(await request("snapshot"));
      } while (again);
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function loop() {
    if (running || !host) return;
    running = true;
    try {
      if (epoch === null) {
        onStatus({ state: "connecting" });
        accept(await request("attach"));
      }
      onStatus({ state: "live" });
      for (;;) {
        const position = await request("wait", { epoch, after: revision });
        if (position.epoch !== epoch) {
          // 扩展换代了：重新钉住，从头要
          accept(await request("attach"));
          continue;
        }
        if (position.revision > revision) await refresh();
        if (position.evicted) {
          onStatus({ state: "evicted" });
          return;
        }
      }
    } catch (error) {
      onStatus({ state: "failed", code: error?.code ?? null });
    } finally {
      running = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && started) void loop();
  });

  return {
    /** 钉住这个会话，拿第一份 snapshot，开泵 */
    async start() {
      started = true;
      accept(await request("attach"));
      void loop();
    },
    resume: () => void loop(),
    refresh: async () => {
      if (epoch === null) {
        void loop();
        return;
      }
      await refresh();
      void loop();
    },
  };
}
