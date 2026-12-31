export type Locale = "zh" | "en";

export interface Messages {
  title: string;
  selectModel: string;
  noModelSelected: string;
  emptyTitle: string;
  emptyDesc: string;
  emptyHint: string;
  refresh: string;
  loadingModel: string;
  convertingBlend: string;
  loadFailed: string;
  webglFailed: string;
  retry: string;
  blenderMissingHint: string;
  viewIso: string;
  viewFront: string;
  viewSide: string;
  viewTop: string;
  resetView: string;
  wireframe: string;
  grid: string;
  turntable: string;
  meshes: string;
  tris: string;
  sourceCached: string;
  noWorkspaceModels: string;
  openFile: string;
}

const ZH: Messages = {
  title: "Blender 3D 预览",
  selectModel: "切换模型",
  noModelSelected: "选择工作区模型",
  emptyTitle: "等待展示 3D 成品",
  emptyDesc: "让 Agent 用 Blender 建模完成后自动在此展示，或直接选择工作区里的 .glb / .gltf / .blend 文件。",
  emptyHint: "提示：导出为 .glb 可免启动 Blender 秒开预览。",
  refresh: "重新加载",
  loadingModel: "正在加载模型…",
  convertingBlend: "正在用本机 Blender 导出预览…",
  loadFailed: "模型加载失败",
  webglFailed: "WebGL 初始化失败，当前环境无法渲染 3D 预览。",
  retry: "重试",
  blenderMissingHint: "未检测到本机 Blender，无法转换 .blend；可直接查看已导出的 .glb 文件。",
  viewIso: "等轴",
  viewFront: "正视",
  viewSide: "侧视",
  viewTop: "顶视",
  resetView: "居中",
  wireframe: "线框",
  grid: "网格",
  turntable: "转盘",
  meshes: "网格",
  tris: "三角面",
  sourceCached: "缓存",
  noWorkspaceModels: "工作区暂未找到 .glb / .gltf / .blend 文件",
  openFile: "查看",
};

const EN: Messages = {
  title: "Blender 3D Viewer",
  selectModel: "Switch model",
  noModelSelected: "Select a model",
  emptyTitle: "Ready to Showcase 3D Models",
  emptyDesc: "Ask the Agent to finish a Blender model and show it here, or pick a .glb / .gltf / .blend file in your workspace.",
  emptyHint: "Tip: exported .glb files open instantly without launching Blender.",
  refresh: "Reload",
  loadingModel: "Loading model…",
  convertingBlend: "Exporting preview with local Blender…",
  loadFailed: "Failed to load model",
  webglFailed: "WebGL initialization failed; 3D preview is unavailable in this environment.",
  retry: "Retry",
  blenderMissingHint: "Local Blender was not found for .blend export; exported .glb files can still be previewed directly.",
  viewIso: "Iso",
  viewFront: "Front",
  viewSide: "Side",
  viewTop: "Top",
  resetView: "Fit",
  wireframe: "Wire",
  grid: "Grid",
  turntable: "Spin",
  meshes: "meshes",
  tris: "tris",
  sourceCached: "cached",
  noWorkspaceModels: "No .glb, .gltf, or .blend files found in this workspace",
  openFile: "Open",
};

export function resolveLocale(raw: string | undefined): Locale {
  if (!raw) return "zh";
  return raw.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function getMessages(locale: Locale): Messages {
  return locale === "zh" ? ZH : EN;
}
