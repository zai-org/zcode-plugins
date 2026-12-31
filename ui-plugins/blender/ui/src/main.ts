import type { ListModelsPayload, ModelDescriptor } from "#blender/contract.ts";
import { createViewerClient, type HostStateSnapshot } from "#ui/src/client.ts";
import { getMessages, resolveLocale, type Locale, type Messages } from "#ui/src/i18n.ts";
import {
  createShowcaseViewer,
  type ModelStats,
  type ShowcaseViewer,
  type ViewPreset,
} from "#ui/src/viewer.ts";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatDims(size: [number, number, number]): string {
  return size.map((v) => (v >= 10 ? v.toFixed(1) : v.toFixed(2))).join("×");
}

const stageEl = el<HTMLDivElement>("stage");
const titleBtn = el<HTMLButtonElement>("model-picker-btn");
const titleText = el<HTMLSpanElement>("model-title");
const sourceBadge = el<HTMLSpanElement>("source-badge");
const statsBadge = el<HTMLSpanElement>("stats-badge");
const refreshBtn = el<HTMLButtonElement>("refresh-btn");
const pickerMenu = el<HTMLDivElement>("picker-menu");
const toolbarEl = el<HTMLDivElement>("bottom-bar");

const emptyState = el<HTMLDivElement>("empty-state");
const emptyTitle = el<HTMLHeadingElement>("empty-title");
const emptyDesc = el<HTMLParagraphElement>("empty-desc");
const emptyHint = el<HTMLParagraphElement>("empty-hint");
const emptyList = el<HTMLDivElement>("empty-list");

const loadingOverlay = el<HTMLDivElement>("loading-overlay");
const loadingText = el<HTMLSpanElement>("loading-text");

const errorOverlay = el<HTMLDivElement>("error-overlay");
const errorTitle = el<HTMLHeadingElement>("error-title");
const errorDetail = el<HTMLParagraphElement>("error-detail");
const retryBtn = el<HTMLButtonElement>("retry-btn");

const wireframeBtn = el<HTMLButtonElement>("toggle-wireframe");
const gridBtn = el<HTMLButtonElement>("toggle-grid");
const turntableBtn = el<HTMLButtonElement>("toggle-turntable");
const resetBtn = el<HTMLButtonElement>("reset-view");

let viewer: ShowcaseViewer | null = null;
let viewerInitError: string | null = null;
try {
  viewer = createShowcaseViewer(stageEl);
} catch (error) {
  viewerInitError = error instanceof Error ? error.message : String(error);
}

let locale: Locale = "zh";
let messages: Messages = getMessages(locale);
let currentModel: ModelDescriptor | null = null;
let currentStats: ModelStats | null = null;
let lastRequestedPath: string | null = null;
let workspaceListing: ListModelsPayload | null = null;
let loadSeq = 0;

let wireframeOn = false;
let gridOn = true;
let turntableOn = false;
let pickerOpen = false;

function applyThemeAndLocale(host: HostStateSnapshot): void {
  document.documentElement.dataset.theme = host.theme;
  viewer?.setTheme(host.theme);
  locale = resolveLocale(host.locale);
  messages = getMessages(locale);
  renderChromeText();
  if (viewerInitError) {
    setError(`${messages.webglFailed}\n${viewerInitError}`);
  }
}

function renderChromeText(): void {
  document.title = messages.title;
  titleBtn.title = messages.selectModel;
  refreshBtn.title = messages.refresh;
  refreshBtn.setAttribute("aria-label", messages.refresh);
  emptyTitle.textContent = messages.emptyTitle;
  emptyDesc.textContent = messages.emptyDesc;
  emptyHint.textContent =
    workspaceListing && !workspaceListing.blenderAvailable
      ? messages.blenderMissingHint
      : messages.emptyHint;
  errorTitle.textContent = messages.loadFailed;
  retryBtn.textContent = messages.retry;

  for (const button of toolbarEl.querySelectorAll<HTMLButtonElement>("[data-preset]")) {
    const preset = button.dataset.preset as ViewPreset;
    if (preset === "iso") button.textContent = messages.viewIso;
    else if (preset === "front") button.textContent = messages.viewFront;
    else if (preset === "side") button.textContent = messages.viewSide;
    else if (preset === "top") button.textContent = messages.viewTop;
  }
  resetBtn.textContent = messages.resetView;
  wireframeBtn.textContent = messages.wireframe;
  gridBtn.textContent = messages.grid;
  turntableBtn.textContent = messages.turntable;

  renderHeader();
  if (workspaceListing) renderModelLists(workspaceListing);
}

function renderHeader(): void {
  if (!currentModel) {
    titleText.textContent = messages.noModelSelected;
    sourceBadge.hidden = true;
    statsBadge.hidden = true;
    refreshBtn.disabled = true;
    toolbarEl.hidden = true;
    return;
  }

  titleText.textContent = currentModel.title || currentModel.name;
  sourceBadge.hidden = false;
  sourceBadge.textContent = currentModel.cached
    ? `${currentModel.sourceKind.toUpperCase()} · ${messages.sourceCached}`
    : currentModel.sourceKind.toUpperCase();
  refreshBtn.disabled = false;
  toolbarEl.hidden = false;

  if (currentStats) {
    statsBadge.hidden = false;
    statsBadge.textContent = `${formatNumber(currentStats.triangles)} ${messages.tris} · ${formatDims(currentStats.size)}`;
  } else {
    statsBadge.hidden = true;
  }
}

function setLoading(visible: boolean, label?: string): void {
  loadingOverlay.hidden = !visible;
  if (label) loadingText.textContent = label;
}

function setError(message: string | null): void {
  if (!message) {
    errorOverlay.hidden = true;
    errorDetail.textContent = "";
    return;
  }
  errorOverlay.hidden = false;
  errorDetail.textContent = message;
  retryBtn.hidden = !lastRequestedPath;
}

function setEmpty(visible: boolean): void {
  emptyState.hidden = !visible;
}

function closePicker(): void {
  pickerOpen = false;
  pickerMenu.hidden = true;
  titleBtn.setAttribute("aria-expanded", "false");
}

function renderModelLists(listing: ListModelsPayload): void {
  pickerMenu.replaceChildren();
  emptyList.replaceChildren();

  if (listing.models.length === 0) {
    const emptyItem = document.createElement("div");
    emptyItem.className = "picker-empty";
    emptyItem.textContent = messages.noWorkspaceModels;
    pickerMenu.appendChild(emptyItem);
    return;
  }

  for (const item of listing.models) {
    const isActive = currentModel?.path === item.path;

    const menuRow = document.createElement("button");
    menuRow.type = "button";
    menuRow.className = isActive ? "picker-item active" : "picker-item";
    const rowName = document.createElement("span");
    rowName.className = "picker-name";
    rowName.textContent = item.path;
    const rowMeta = document.createElement("span");
    rowMeta.className = "picker-meta";
    rowMeta.textContent = `${item.sourceKind.toUpperCase()} · ${formatBytes(item.bytes)}`;
    menuRow.append(rowName, rowMeta);
    menuRow.addEventListener("click", () => {
      closePicker();
      void openPath(item.path);
    });
    pickerMenu.appendChild(menuRow);

    if (emptyList.childElementCount < 6) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "empty-card";
      const cardName = document.createElement("span");
      cardName.className = "empty-card-name";
      cardName.textContent = item.path;
      const cardTag = document.createElement("span");
      cardTag.className = "empty-card-meta";
      cardTag.textContent = `${item.sourceKind.toUpperCase()} · ${formatBytes(item.bytes)}`;
      card.append(cardName, cardTag);
      card.addEventListener("click", () => void openPath(item.path));
      emptyList.appendChild(card);
    }
  }
}

async function displayModelDescriptor(model: ModelDescriptor): Promise<void> {
  if (!viewer) {
    setLoading(false);
    setEmpty(false);
    setError(`${messages.webglFailed}${viewerInitError ? `\n${viewerInitError}` : ""}`);
    return;
  }
  const seq = ++loadSeq;
  currentModel = model;
  currentStats = null;
  lastRequestedPath = model.path;
  setEmpty(false);
  setError(null);
  renderHeader();
  setLoading(true, messages.loadingModel);

  try {
    const bytes = await client.fetchModelBytes(model, (done, total) => {
      if (seq !== loadSeq) return;
      if (total > 1) {
        loadingText.textContent = `${messages.loadingModel} (${done}/${total})`;
      }
    });
    if (seq !== loadSeq) return;

    const stats = await viewer.loadModel(bytes, model.format);
    if (seq !== loadSeq) return;

    currentStats = stats;
    renderHeader();
    setLoading(false);
    void client.saveWidgetState({ path: model.path, title: model.title }).catch(() => {});
  } catch (error) {
    if (seq !== loadSeq) return;
    setLoading(false);
    setError(error instanceof Error ? error.message : String(error));
  }
}

async function openPath(path: string, title?: string): Promise<void> {
  if (!viewer) {
    setLoading(false);
    setEmpty(false);
    setError(`${messages.webglFailed}${viewerInitError ? `\n${viewerInitError}` : ""}`);
    return;
  }
  const seq = ++loadSeq;
  lastRequestedPath = path;
  setEmpty(false);
  setError(null);
  const isBlend = path.toLowerCase().endsWith(".blend");
  setLoading(true, isBlend ? messages.convertingBlend : messages.loadingModel);

  try {
    const model = await client.showModel(path, title);
    if (seq !== loadSeq) return;
    await displayModelDescriptor(model);
  } catch (error) {
    if (seq !== loadSeq) return;
    setLoading(false);
    setError(error instanceof Error ? error.message : String(error));
  }
}

async function refreshListing(): Promise<void> {
  try {
    workspaceListing = await client.listModels();
    renderChromeText();
  } catch {
    // Listing is optional for direct Agent show_model flows.
  }
}

const client = createViewerClient({
  onModelResult(model) {
    void displayModelDescriptor(model);
    void refreshListing();
  },
  onToolError(message) {
    setLoading(false);
    setEmpty(false);
    setError(message);
  },
  onHostChange(host) {
    applyThemeAndLocale(host);
  },
});

titleBtn.addEventListener("click", async (event) => {
  event.stopPropagation();
  if (pickerOpen) {
    closePicker();
    return;
  }
  pickerOpen = true;
  pickerMenu.hidden = false;
  titleBtn.setAttribute("aria-expanded", "true");
  await refreshListing();
});

document.addEventListener("click", (event) => {
  if (!pickerOpen) return;
  const target = event.target as Node | null;
  if (target && !pickerMenu.contains(target) && !titleBtn.contains(target)) {
    closePicker();
  }
});

refreshBtn.addEventListener("click", () => {
  if (currentModel) void openPath(currentModel.path, currentModel.title);
});

retryBtn.addEventListener("click", () => {
  if (lastRequestedPath) void openPath(lastRequestedPath);
});

for (const button of toolbarEl.querySelectorAll<HTMLButtonElement>("[data-preset]")) {
  button.addEventListener("click", () => {
    const preset = button.dataset.preset as ViewPreset;
    viewer?.setPreset(preset);
  });
}

resetBtn.addEventListener("click", () => viewer?.setPreset("iso"));

wireframeBtn.addEventListener("click", () => {
  wireframeOn = !wireframeOn;
  wireframeBtn.classList.toggle("active", wireframeOn);
  wireframeBtn.setAttribute("aria-pressed", String(wireframeOn));
  viewer?.setWireframe(wireframeOn);
});

gridBtn.addEventListener("click", () => {
  gridOn = !gridOn;
  gridBtn.classList.toggle("active", gridOn);
  gridBtn.setAttribute("aria-pressed", String(gridOn));
  viewer?.setGridVisible(gridOn);
});

turntableBtn.addEventListener("click", () => {
  turntableOn = !turntableOn;
  turntableBtn.classList.toggle("active", turntableOn);
  turntableBtn.setAttribute("aria-pressed", String(turntableOn));
  viewer?.setTurntable(turntableOn);
});

window.addEventListener("pagehide", () => viewer?.dispose());

gridBtn.classList.add("active");
renderChromeText();
if (viewerInitError) {
  setError(`${messages.webglFailed}\n${viewerInitError}`);
}

void (async () => {
  try {
    const host = await client.connect();
    if (viewerInitError) return;
    await refreshListing();
    if (!currentModel && host.widgetState?.path) {
      await openPath(host.widgetState.path, host.widgetState.title);
    } else if (!currentModel) {
      setEmpty(true);
    }
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error));
  }
})();
