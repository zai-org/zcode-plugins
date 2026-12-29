import { useState } from "react";
import { isInstallingPhase, MIN_TYPST, type InstallProgress, type SessionState, type SetupOp } from "#t/contract.ts";
import { host } from "#ui/bridge.ts";
import { MANUAL_COMMANDS, RELEASES_URL, type Strings } from "#ui/i18n.ts";
import { Icon } from "#ui/icons.tsx";
import { Command, Disclosure, Handoff, Intro, OsTabs, Requirements, SentStrip, SetupShell, Tag, factsFoot, type Requirement } from "#ui/setup-kit.tsx";
import { setupAction } from "#ui/store.ts";

type Os = keyof typeof MANUAL_COMMANDS;

const min = `${MIN_TYPST[0]}.${MIN_TYPST[1]}`;
const fileIcon = <Icon name="file" size={20} />;

function SettingHint({ s }: { s: Strings }) {
  const [before, name, after] = s.settingHint;
  return (
    <p className="hint">
      {before}
      <b>{name}</b>
      {after}
    </p>
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function installStageText(s: Strings, phase: InstallProgress["phase"], method?: InstallProgress["method"]): string {
  switch (phase) {
    case "checking":
      return s.installPhaseChecking;
    case "package_manager":
      return s.installPhasePm(s.methodLabel(method ?? "brew"));
    case "downloading":
      return s.installPhaseDownloading;
    case "extracting":
      return s.installPhaseExtracting;
    case "verifying":
      return s.installPhaseVerifying;
    default:
      return s.installPhaseChecking;
  }
}

/** 可折叠的命令行手动安装：按本机系统选中的标签（首次探测到达后自动切到本机 OS），一条命令一键复制 + 系统浏览器打开官方下载页。 */
function Manual({ s, os }: { s: Strings; os: Os }) {
  const [picked, setPicked] = useState<Os | null>(null);
  const tab = picked ?? os;
  const [before, after] = s.manualHint(tab);
  return (
    <Disclosure label={s.installYourself}>
      <OsTabs
        value={tab}
        onChange={setPicked}
        options={[
          { value: "macos", label: "macOS" },
          { value: "windows", label: "Windows" },
          { value: "linux", label: "Linux" },
        ]}
      />
      <Command k={s.kit} command={MANUAL_COMMANDS[tab]} />
      <p className="hint">
        {before}
        <button type="button" className="link-btn" onClick={() => void host.openLink(RELEASES_URL)}>
          github.com/typst/typst
        </button>
        {after}
      </p>
    </Disclosure>
  );
}

/** 插件直接执行的本机一键自装卡片（完全不依赖大模型，带阶段进度、取消、防重入与失败重试）。 */
function DirectInstall({
  s,
  install,
  isUpdate,
  disabled = false,
  onAction,
}: {
  s: Strings;
  install: InstallProgress;
  isUpdate: boolean;
  disabled?: boolean;
  onAction: (op: SetupOp) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const running = isInstallingPhase(install.phase);
  const failed = install.phase === "failed";
  const cancelled = install.phase === "cancelled";

  const stageText = installStageText(s, install.phase, install.method);
  const downloaded = install.downloadedBytes ?? 0;
  const total = install.totalBytes;
  const hasPercent = typeof total === "number" && total > 0;
  const percent = hasPercent ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
  const sizeMeta = install.phase === "downloading" ? (hasPercent ? `${formatBytes(downloaded)} / ${formatBytes(total)}` : formatBytes(downloaded)) : "";

  const primaryLabel = failed ? s.retryInstallButton : isUpdate ? s.directUpdateButton : s.directInstallButton;
  const busy = pending || running;

  const trigger = (op: SetupOp) => {
    setPending(true);
    void onAction(op).finally(() => setPending(false));
  };

  return (
    <div className="card install-box" data-testid="direct-install-card">
      <div className="head">
        <div className="su-tile">
          <Icon name="download" size={14} />
        </div>
        <div className="grow">
          <div className="t">{running ? s.installingTitle : isUpdate ? s.directUpdateTitle : s.directInstallTitle}</div>
          <div className="d">{s.directInstallSub}</div>
        </div>
      </div>

      {running && (
        <div className="body">
          <div className="status-line">
            <span className="spinner" />
            <span>{stageText}</span>
            {sizeMeta && <span className="status-meta">{percent !== null ? `${sizeMeta} · ${percent}%` : sizeMeta}</span>}
          </div>
          <div className={`install-bar${percent === null ? " indeterminate" : ""}`}>
            <i style={percent !== null ? { width: `${percent}%` } : undefined} />
          </div>
          {install.fallbackReason && <div className="fallback-note">{s.installFallbackNote(install.fallbackReason)}</div>}
        </div>
      )}

      {!running && failed && install.error && (
        <div className="body">
          {install.fallbackReason && <div className="fallback-note">{s.installFallbackNote(install.fallbackReason)}</div>}
          <pre className="error-box">{install.error}</pre>
        </div>
      )}

      {!running && cancelled && (
        <div className="body">
          <div className="fallback-note">{s.installCancelledHint}</div>
        </div>
      )}

      <div className="actions">
        {running ? (
          <>
            <button type="button" className="btn outline lg" disabled={pending} onClick={() => trigger("cancel-install")}>
              {s.cancelInstallButton}
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn ghost sm" onClick={() => void host.openLink(RELEASES_URL)}>
              <Icon name="external" size={13} />
              {s.officialReleasesButton}
            </button>
          </>
        ) : (
          <>
            {!disabled && (
              <button type="button" className="btn primary lg" disabled={busy} onClick={() => trigger("install")}>
                <Icon name="download" size={14} />
                {primaryLabel}
              </button>
            )}
            <button type="button" className="btn outline lg" onClick={() => void host.openLink(RELEASES_URL)}>
              <Icon name="external" size={14} />
              {s.officialReleasesButton}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Typst 不可用（未安装、版本过旧、无法运行）时的设置页；主推不依赖模型的一键自装，AI 安装降级为次级且可随时取消等待。 */
export function TypstSetup({ state, s }: { state: SessionState; s: Strings }) {
  const [actionError, setActionError] = useState<string | null>(null);
  const { toolchain, setup } = state;
  const install = setup.install;
  const installing = isInstallingPhase(install.phase);
  const waitingAgent = !installing && setup.handoffAt !== null;
  const settingPathBroken = toolchain.state === "error" && toolchain.source === "setting";

  const runSetupAction = async (op: SetupOp) => {
    setActionError(null);
    try {
      await setupAction(op);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const activeDetail = installing ? installStageText(s, install.phase, install.method) : null;

  const rows: Requirement[] =
    toolchain.state === "missing"
      ? [
          {
            key: "cli",
            glyph: installing ? "checking" : "todo",
            title: s.reqCli,
            detail: activeDetail ?? s.notFoundIn(setup.searched),
            side: <Tag tone="warn">{s.kit.missing}</Tag>,
          },
          { key: "version", glyph: "wait", title: s.reqVersion(min), detail: s.checkedOnceFound },
        ]
      : toolchain.state === "too_old"
        ? [
            { key: "cli", glyph: "ok", title: s.reqCli, detail: toolchain.path, mono: true },
            {
              key: "version",
              glyph: installing ? "checking" : "todo",
              title: s.reqVersion(min),
              detail: activeDetail ?? toolchain.version,
              side: <Tag tone="warn">{s.tooOld}</Tag>,
            },
          ]
        : [
            { key: "cli", glyph: "fail", title: s.reqCli, detail: toolchain.path, mono: true, side: <Tag tone="bad">{s.failed}</Tag> },
            { key: "version", glyph: "wait", title: s.reqVersion(min), detail: s.checkedOnceFound },
          ];

  const title = installing
    ? s.installingTitle
    : waitingAgent
      ? s.workingTitle
      : toolchain.state === "too_old"
        ? s.updateTitle
        : toolchain.state === "error"
          ? s.errorTitle
          : s.setupTitle;
  const lead = installing
    ? s.installingLead
    : waitingAgent
      ? s.workingLead
      : toolchain.state === "too_old"
        ? s.updateLead(min, toolchain.version ?? "")
        : toolchain.state === "error"
          ? s.errorLead
          : s.setupLead;
  const message = s.setupMessage({ toolchain, facts: setup.facts, searched: setup.searched, min });
  const handoff = () => runSetupAction("handoff");
  const os: Os = setup.facts?.os === "windows" || setup.facts?.os === "linux" ? setup.facts.os : "macos";
  const isUpdate = toolchain.state === "too_old";

  return (
    <SetupShell icon={<Icon name="file" />} title={s.title}>
      <Intro icon={fileIcon} title={title} lead={lead} />
      <Requirements
        k={s.kit}
        rows={rows}
        foot={factsFoot(setup.facts)}
        live={installing || waitingAgent ? "watching" : null}
        agentWorking={waitingAgent}
        onCheck={() => runSetupAction("check")}
      />
      {toolchain.state === "error" && toolchain.error && <pre className="error-box">{toolchain.error}</pre>}
      {actionError && <pre className="error-box">{actionError}</pre>}

      {!settingPathBroken && <DirectInstall s={s} install={install} isUpdate={isUpdate} onAction={runSetupAction} />}

      {waitingAgent && (
        <SentStrip
          k={s.kit}
          message={message}
          onHandoff={handoff}
          onCancel={() => runSetupAction("cancel-handoff")}
          cancelLabel={s.cancelWait}
        />
      )}

      {!settingPathBroken && !installing && !waitingAgent && (
        <Disclosure label={s.handoffSectionLabel}>
          <Handoff
            k={s.kit}
            title={isUpdate ? s.handoffUpdate : toolchain.state === "error" ? s.handoffFix : s.handoffInstall}
            message={message}
            onHandoff={handoff}
          />
          <p className="hint">{s.handoffSubNote}</p>
        </Disclosure>
      )}

      {!settingPathBroken && <Manual s={s} os={os} />}
      <SettingHint s={s} />
    </SetupShell>
  );
}

/** 刚装好：所有要求满足，片刻后自动进入预览。 */
export function TypstReady({ state, s, onContinue }: { state: SessionState; s: Strings; onContinue: () => void }) {
  const { toolchain } = state;
  return (
    <SetupShell icon={<Icon name="file" />} title={s.title}>
      <Intro
        icon={fileIcon}
        title={s.readyTitle}
        lead={
          <>
            {s.readyLead(toolchain.version ?? "")}
            <code>{toolchain.path}</code>.
          </>
        }
        ready
      />
      <Requirements
        k={s.kit}
        rows={[
          { key: "cli", glyph: "ok", title: s.reqCli, detail: toolchain.path, mono: true },
          { key: "version", glyph: "ok", title: s.reqVersion(min), side: <Tag tone="version">{toolchain.version}</Tag> },
        ]}
        foot={factsFoot(state.setup.facts)}
        live="done"
      />
      <div className="continue">
        <button type="button" className="btn primary lg" onClick={onContinue}>
          {s.openPreview}
        </button>
        <span className="hint">{s.continuesSoon}</span>
      </div>
    </SetupShell>
  );
}
