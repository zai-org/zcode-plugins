import { INTENT_MAP, SHAPE_TYPES } from './constants.js';

/** 返回按创建顺序排列的区域批注。 */
export function getRegions(annotations = []) {
  return annotations.filter((a) => a && a.type === 'region');
}

export function regionIndexMap(annotations = []) {
  const map = new Map();
  getRegions(annotations).forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

/** 所有会被编号的标注：区域批注 + 画图动作（圈 / 箭头 / 直线 / 矩形 / 画笔 / 高亮 / 文字 / 打码），按创建顺序。 */
export function getNumberedAnnotations(annotations = []) {
  return annotations.filter((a) => a && (a.type === 'region' || SHAPE_TYPES[a.type]));
}

/** 非区域标注是否有文字或语音说明。 */
export function hasShapeNote(a) {
  if (!a || a.type === 'region') return false;
  if (typeof a.note === 'string' && a.note.trim()) return true;
  return Array.isArray(a.clips) && a.clips.length > 0;
}

/** 按创建顺序返回带说明（文字或语音）的画图标注。 */
export function getNotedShapes(annotations = []) {
  return annotations.filter(hasShapeNote);
}

/** 画图标注的近似包围盒（图片坐标系），用于位置描述与导出清单。 */
export function shapeBBox(a) {
  if (!a) return { x: 0, y: 0, w: 0, h: 0 };
  if (a.type === 'arrow' || a.type === 'line') {
    const x1 = Number(a.x1) || 0;
    const y1 = Number(a.y1) || 0;
    const x2 = Number(a.x2) || 0;
    const y2 = Number(a.y2) || 0;
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }
  if (a.type === 'pen' || a.type === 'highlight') {
    const pts = Array.isArray(a.points) ? a.points : [];
    if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  if (a.type === 'label') {
    // 文字标注没有显式宽高：按字号与字符估算包围盒，供 Prompt / spec 描述位置。
    const fontSize = Number(a.fontSize) || 20;
    const lines = String(a.text || '').split(/\r?\n/);
    let maxUnits = 0;
    for (const line of lines) {
      let units = 0;
      for (const ch of line) units += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.58;
      if (units > maxUnits) maxUnits = units;
    }
    const round = (v) => Math.round(v * 100) / 100;
    return {
      x: Number(a.x) || 0,
      y: Number(a.y) || 0,
      w: round(Math.max(0, maxUnits) * fontSize),
      h: round(lines.length * fontSize * 1.32),
    };
  }
  return {
    x: Number(a.x) || 0,
    y: Number(a.y) || 0,
    w: Math.max(0, Number(a.w) || 0),
    h: Math.max(0, Number(a.h) || 0),
  };
}

export function inlineCode(value) {
  const s = String(value ?? '');
  const runs = s.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(1, ...runs.map((r) => r.length + 1)));
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

export function positionLabel(x, y, w, h, imageW, imageH) {
  if (!imageW || !imageH) return '画面中';
  const cx = (x + w / 2) / imageW;
  const cy = (y + h / 2) / imageH;
  const hx = cx < 1 / 3 ? '左' : cx < 2 / 3 ? '中' : '右';
  const vy = cy < 1 / 3 ? '上' : cy < 2 / 3 ? '中' : '下';
  if (hx === '中' && vy === '中') return '画面中央';
  if (hx === '中') return `画面${vy}方`;
  if (vy === '中') return `画面${hx}侧`;
  return `画面${hx}${vy}方`;
}

export function elementRef(element) {
  if (!element) return '';
  let s = element.tag || 'element';
  if (element.id) s += `#${element.id}`;
  else if (Array.isArray(element.classes) && element.classes.length) {
    s += `.${element.classes.slice(0, 2).join('.')}`;
  }
  return s;
}

function elementTitle(element) {
  if (!element) return '区域批注';
  const ref = elementRef(element);
  const text = (element.text || '').replace(/\s+/g, ' ').trim();
  const shortText = text.length > 28 ? `${text.slice(0, 27)}…` : text;
  return shortText ? `${inlineCode(ref)} 「${shortText}」` : inlineCode(ref);
}

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatDate(ts) {
  const d = new Date(ts || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function indentContinuation(text) {
  return String(text)
    .trim()
    .split(/\r?\n/)
    .map((line, i) => (i === 0 ? line : `  ${line}`))
    .join('\n');
}

function describeViewport(page, image) {
  const parts = [];
  if (page?.viewport?.width && page?.viewport?.height) {
    let vp = `${page.viewport.width} × ${page.viewport.height} CSS px`;
    if (page.dpr) vp += `，DPR ${Number(Number(page.dpr).toFixed(2))}`;
    parts.push(vp);
  }
  if (image?.width && image?.height) {
    parts.push(`截图 ${image.width} × ${image.height} px`);
  }
  return parts.join('；');
}

function keyStyles(styles) {
  if (!styles || typeof styles !== 'object') return '';
  const wanted = ['display', 'font-size', 'font-weight', 'color', 'background-color', 'border', 'border-radius', 'padding', 'box-shadow'];
  const parts = [];
  for (const key of wanted) {
    const v = styles[key];
    if (v) parts.push(`${key}: ${String(v).slice(0, 80)}`);
    if (parts.join('; ').length > 260) break;
  }
  return parts.join('; ');
}

function describeElementLines(element) {
  const lines = [];
  const ref = elementRef(element);
  const textPart = element.text ? `；原始文案：${inlineCode(element.text)}` : '';
  const rolePart = element.role ? `；role：${inlineCode(element.role)}` : '';
  lines.push(`- **目标元素**：${inlineCode(ref)}（标签：${inlineCode(`<${element.tag || 'element'}>`)}${textPart}${rolePart}）`);
  if (element.selector) lines.push(`- **CSS 选择器**：${inlineCode(element.selector)}`);
  if (element.html) lines.push(`- **元素摘要**：${inlineCode(element.html)}`);
  const styles = keyStyles(element.styles);
  if (styles) lines.push(`- **关键样式**：${inlineCode(styles)}`);
  return lines;
}

/** 判断某段语音是否成功转成了文字（兼容没有 transcribed 字段的旧草稿）。 */
export function clipWasTranscribed(annotation, audioClips = {}) {
  const clips = Array.isArray(annotation?.clips) ? annotation.clips : [];
  if (!clips.length) return false;
  let hasKnown = false;
  for (const id of clips) {
    const meta = audioClips?.[id];
    if (meta && typeof meta.transcribed === 'boolean') {
      hasKnown = true;
      if (meta.transcribed) return true;
    }
  }
  if (hasKnown) return false;
  return Boolean((annotation.text || annotation.note || '').trim());
}

function audioSummary(annotation, audioClips = {}) {
  const clips = Array.isArray(annotation?.clips) ? annotation.clips : [];
  if (!clips.length) return '';
  let total = 0;
  for (const id of clips) total += Number(audioClips[id]?.duration) || 0;
  const joined = clipWasTranscribed(annotation, audioClips) ? '已转写为文字' : '尚未转写，原始音频见素材包';
  return `含 ${clips.length} 段语音（共 ${formatDuration(total)}，${joined}）`;
}

function audioList(clips = [], audioClips = {}) {
  return clips.map((clipId, i) => ({
    index: i + 1,
    id: clipId,
    duration: audioClips[clipId]?.duration ?? null,
    transcribed: Boolean(audioClips[clipId]?.transcribed),
  }));
}

function bboxPctOf(b, imageW, imageH) {
  return {
    x: imageW ? Math.round((b.x / imageW) * 10000) / 100 : 0,
    y: imageH ? Math.round((b.y / imageH) * 10000) / 100 : 0,
    w: imageW ? Math.round((b.w / imageW) * 10000) / 100 : 0,
    h: imageH ? Math.round((b.h / imageH) * 10000) / 100 : 0,
  };
}

/** 统一的「位置」行：方位 + 像素 + 占比。 */
function positionBullet(b, imageW, imageH) {
  const pos = positionLabel(b.x, b.y, b.w, b.h, imageW, imageH);
  const pctX = imageW ? ((b.x / imageW) * 100).toFixed(1) : '0.0';
  const pctY = imageH ? ((b.y / imageH) * 100).toFixed(1) : '0.0';
  const pctW = imageW ? ((b.w / imageW) * 100).toFixed(1) : '0.0';
  const pctH = imageH ? ((b.h / imageH) * 100).toFixed(1) : '0.0';
  return `- **位置**：${pos}（像素 x=${Math.round(b.x)}, y=${Math.round(b.y)}, 宽 ${Math.round(b.w)} × 高 ${Math.round(b.h)}；占截图 ${pctX}% × ${pctY}%，宽高 ${pctW}% × ${pctH}%）`;
}

/**
 * 生成一条编号修改项的 Markdown 行（区域批注与画图动作共用同一套编号与结构）。
 */
function numberedItemLines(a, n, { imageW, imageH, audioClips, meta, includeElement, headingLevel, prefix }) {
  const lines = [];
  if (a.type === 'region') {
    const intent = INTENT_MAP[a.intent] || INTENT_MAP.change;
    const b = { x: Number(a.x) || 0, y: Number(a.y) || 0, w: Number(a.w) || 0, h: Number(a.h) || 0 };
    lines.push(`${headingLevel} ${prefix}#${n} · [${intent.label}] ${elementTitle(meta?.element && includeElement ? meta.element : null)}`);
    lines.push(positionBullet(b, imageW, imageH));
    const text = String(a.text || '').trim();
    if (text) lines.push(`- **修改要求**：${indentContinuation(text)}`);
    else lines.push('- **修改要求**：未填写文字说明，请以标注位置和标注图中的圈选为准。');
    const voice = audioSummary(a, audioClips);
    if (voice) lines.push(`- **语音**：${voice}`);
    lines.push('');
    return lines;
  }

  const smeta = SHAPE_TYPES[a.type] || { label: '标注' };
  const b = shapeBBox(a);
  lines.push(`${headingLevel} ${prefix}#${n} · [画图 · ${smeta.label}]`);
  lines.push(positionBullet(b, imageW, imageH));
  if (a.type === 'label' && String(a.text || '').trim()) {
    lines.push(`- **图上文字**：${inlineCode(String(a.text).trim())}`);
  }
  const note = String(a.note || '').trim();
  if (note) lines.push(`- **修改要求**：${indentContinuation(note)}`);
  else lines.push('- **修改要求**：未填写文字说明，请以标注位置与图形为准。');
  const voice = audioSummary(a, audioClips);
  if (voice) lines.push(`- **语音**：${voice}`);
  lines.push('');
  return lines;
}

/**
 * 生成可直接粘贴给任意 AI 的 Markdown 需求说明（单张截图）。
 * 区域批注与所有画图动作按创建顺序统一编号 1..N，与侧栏卡片、画布徽章、导出长图一致。
 */
export function buildPrompt({ capture, annotations = [], overallNote = '', audioClips = {}, includeElement = true }) {
  const meta = capture?.meta || {};
  const page = meta.page || {};
  const image = meta.image || {};
  const imageW = Number(image.width) || 0;
  const imageH = Number(image.height) || 0;
  const items = getNumberedAnnotations(annotations);
  const lines = [];

  lines.push('# 截图修改需求');
  lines.push('');
  lines.push('> 你是资深产品设计师兼前端工程师。请结合「标注图」与下面的「修改清单」完成修改；标注图上的编号与清单编号一一对应（包括区域框和圈、箭头、下划线等画图动作）。');
  lines.push('');

  lines.push('## 页面信息');
  lines.push(`- **页面标题**：${page.title ? page.title.replace(/\s+/g, ' ').trim() : '（未获取）'}`);
  lines.push(`- **页面地址**：${page.url || '（未获取）'}`);
  const vp = describeViewport(page, image);
  if (vp) lines.push(`- **视口与截图**：${vp}`);
  lines.push(`- **截图时间**：${formatDate(page.capturedAt || capture?.createdAt)}`);
  lines.push('');

  if (includeElement && meta.element) {
    lines.push('## 截图对象（元素级捕获）');
    lines.push('本次截图直接截取了页面中的以下元素，可作为定位与样式参考：');
    lines.push(...describeElementLines(meta.element));
    lines.push('');
  }

  lines.push(`## 修改清单（共 ${items.length} 项）`);
  lines.push('');
  if (!items.length) {
    lines.push('本次没有编号批注。请结合标注图与「整体补充」理解需求。');
    lines.push('');
  }
  items.forEach((a, idx) => {
    lines.push(
      ...numberedItemLines(a, idx + 1, {
        imageW,
        imageH,
        audioClips,
        meta,
        includeElement,
        headingLevel: '###',
        prefix: '',
      }),
    );
  });

  const overall = String(overallNote || '').trim();
  if (overall) {
    lines.push('## 整体补充');
    lines.push('');
    lines.push(overall);
    lines.push('');
  }

  lines.push('## 执行要求');
  lines.push('1. 只修改清单中明确提到的内容；未提到的区域、文案、布局和交互保持不变。');
  lines.push('2. 优先复用项目已有的设计变量、组件与样式约定，不引入不必要的依赖。');
  lines.push('3. 按编号逐条完成；若某条要求有歧义，先写明你的假设再修改。');
  lines.push('4. 完成后按编号列出改动摘要，方便我核对。');
  lines.push('');

  return lines.join('\n');
}

/**
 * 生成机器可读的规格文件（editforai/v1 单截图）。
 * items 为统一编号的全部修改项（区域批注 + 画图动作），与清单 / 图上编号一致。
 */
export function buildSpec({ capture, annotations = [], overallNote = '', audioClips = {}, includeElement = true }) {
  const meta = capture?.meta || {};
  const page = meta.page || {};
  const image = meta.image || {};
  const imageW = Number(image.width) || 0;
  const imageH = Number(image.height) || 0;
  const numbered = getNumberedAnnotations(annotations);
  const num = (v) => Math.round((Number(v) || 0) * 100) / 100;

  const items = numbered.map((a, idx) => {
    const n = idx + 1;
    const clips = Array.isArray(a.clips) ? a.clips : [];
    if (a.type === 'region') {
      const intent = INTENT_MAP[a.intent] || INTENT_MAP.change;
      const b = { x: Number(a.x) || 0, y: Number(a.y) || 0, w: Number(a.w) || 0, h: Number(a.h) || 0 };
      return {
        number: n,
        index: n,
        kind: 'region',
        id: a.id,
        intent: intent.value,
        intentLabel: intent.label,
        bbox: { x: num(b.x), y: num(b.y), w: num(b.w), h: num(b.h) },
        bboxPct: bboxPctOf(b, imageW, imageH),
        position: positionLabel(b.x, b.y, b.w, b.h, imageW, imageH),
        instruction: String(a.text || '').trim(),
        audio: audioList(clips, audioClips),
      };
    }
    const smeta = SHAPE_TYPES[a.type] || { label: '标注' };
    const b = shapeBBox(a);
    const item = {
      number: n,
      index: n,
      kind: 'shape',
      id: a.id,
      shapeType: a.type,
      typeLabel: smeta.label,
      bbox: { x: num(b.x), y: num(b.y), w: num(b.w), h: num(b.h) },
      bboxPct: bboxPctOf(b, imageW, imageH),
      position: positionLabel(b.x, b.y, b.w, b.h, imageW, imageH),
      instruction: String(a.note || '').trim(),
      audio: audioList(clips, audioClips),
    };
    if (a.type === 'label') item.labelText = String(a.text || '');
    if (typeof a.color === 'string') item.color = a.color;
    return item;
  });

  const shapes = annotations
    .filter((a) => a && a.type !== 'region')
    .map((a) => {
      const style = {};
      if (a.color) style.color = a.color;
      if (Number(a.lineWidth) > 0) style.lineWidth = num(a.lineWidth);
      let shape;
      if (a.type === 'arrow' || a.type === 'line') {
        shape = { type: a.type, x1: num(a.x1), y1: num(a.y1), x2: num(a.x2), y2: num(a.y2), ...style };
      } else if (a.type === 'pen' || a.type === 'highlight') {
        shape = { type: a.type, points: (a.points || []).map(([px, py]) => [num(px), num(py)]), ...style };
      } else if (a.type === 'label') {
        shape = {
          type: 'label',
          x: num(a.x),
          y: num(a.y),
          text: String(a.text || ''),
          ...style,
          ...(Number(a.fontSize) > 0 ? { fontSize: num(a.fontSize) } : {}),
        };
      } else if (a.type === 'rect' || a.type === 'ellipse') {
        shape = { type: a.type, x: num(a.x), y: num(a.y), w: num(a.w), h: num(a.h), filled: Boolean(a.filled), ...style };
      } else {
        shape = { type: a.type, x: num(a.x), y: num(a.y), w: num(a.w), h: num(a.h), ...style };
      }
      const note = String(a.note || '').trim();
      if (note) shape.note = note;
      if (Array.isArray(a.clips) && a.clips.length) shape.audio = audioList(a.clips, audioClips);
      return shape;
    });

  return {
    schema: 'editforai/v1',
    generator: 'EditForAI',
    createdAt: new Date(page.capturedAt || capture?.createdAt || Date.now()).toISOString(),
    page: {
      title: page.title || '',
      url: page.url || '',
      viewport: page.viewport || null,
      dpr: page.dpr || null,
      scroll: page.scroll || null,
    },
    image: { width: imageW, height: imageH },
    targetElement: includeElement && meta.element ? meta.element : null,
    overallNote: String(overallNote || '').trim(),
    items,
    annotations: shapes,
  };
}

/**
 * 多截图合并提示词：所有截图按「截图 1、截图 2…」分节；
 * 每张截图内区域批注与画图动作统一按创建顺序编号 #1、#2…，共用整体补充与执行要求。
 */
export function buildWorkPrompt({ items = [], overallNote = '', audioClips = {}, includeElement = true }) {
  const lines = [];
  const total = items.length;
  lines.push('# 截图修改需求');
  lines.push('');
  lines.push(
    `> 你是资深产品设计师兼前端工程师。下面共有 ${total} 张标注截图，每张截图对应一个页面或一处修改；请按「截图 N」逐张查看。每张截图内的编号（#1、#2…，包含区域框与画图动作）只对应该截图下的「修改清单」，不同截图的编号互不相关。`,
  );
  lines.push('');

  const overall = String(overallNote || '').trim();
  if (overall) {
    lines.push('## 整体补充（对所有截图生效）');
    lines.push('');
    lines.push(overall);
    lines.push('');
  }

  items.forEach((item, idx) => {
    const capture = item.capture || {};
    const annotations = item.annotations || [];
    const meta = capture.meta || {};
    const page = meta.page || {};
    const image = meta.image || {};
    const imageW = Number(image.width) || 0;
    const imageH = Number(image.height) || 0;
    const numbered = getNumberedAnnotations(annotations);

    lines.push(`## 截图 ${idx + 1} · ${page.title ? page.title.replace(/\s+/g, ' ').trim() : '未命名页面'}`);
    lines.push('');
    lines.push(`- **页面地址**：${page.url || '（未获取）'}`);
    const vp = describeViewport(page, image);
    if (vp) lines.push(`- **视口与截图**：${vp}`);
    lines.push(`- **截图时间**：${formatDate(page.capturedAt || capture.createdAt)}`);
    lines.push('');

    if (includeElement && meta.element) {
      lines.push('### 截图对象（元素级捕获）');
      lines.push('本次截图直接截取了页面中的以下元素，可作为定位与样式参考：');
      lines.push(...describeElementLines(meta.element));
      lines.push('');
    }

    lines.push(`### 修改清单（共 ${numbered.length} 项）`);
    lines.push('');
    if (!numbered.length) {
      lines.push('本张截图没有编号批注。请结合图片与「整体补充」理解需求。');
      lines.push('');
    }
    numbered.forEach((a, nIdx) => {
      lines.push(
        ...numberedItemLines(a, nIdx + 1, {
          imageW,
          imageH,
          audioClips,
          meta,
          includeElement,
          headingLevel: '####',
          prefix: `截图 ${idx + 1} · `,
        }),
      );
    });

    if (idx < total - 1) {
      lines.push('---');
      lines.push('');
    }
  });

  lines.push('## 执行要求');
  lines.push('1. 只修改各截图清单中明确提到的内容；未提到的区域、文案、布局和交互保持不变。');
  lines.push('2. 多张截图可能属于同一产品的不同页面或同一页面的不同区域，请保持跨截图的一致性（按钮、文案语气、间距、颜色等）。');
  lines.push('3. 优先复用已有的设计变量、组件与样式约定，不引入不必要的依赖。');
  lines.push('4. 按「截图 N · #M」逐条完成；若某条要求有歧义，先写明你的假设再修改。');
  lines.push('5. 完成后按「截图 N · #M」列出改动摘要，方便我核对。');
  lines.push('');
  return lines.join('\n');
}

/** 多截图合并 spec（editforai/v2）：captures[] 内含每张截图的统一编号 items 与几何数据。 */
export function buildWorkSpec({ items = [], overallNote = '', audioClips = {}, includeElement = true }) {
  const captures = items.map((item, idx) => {
    const single = buildSpec({
      capture: item.capture,
      annotations: item.annotations || [],
      overallNote: '',
      audioClips: item.audioClips || audioClips,
      includeElement,
    });
    return {
      index: idx + 1,
      title: single.page.title,
      page: single.page,
      image: single.image,
      targetElement: single.targetElement,
      items: single.items,
      annotations: single.annotations,
      createdAt: single.createdAt,
    };
  });

  return {
    schema: 'editforai/v2',
    generator: 'EditForAI',
    createdAt: new Date().toISOString(),
    overallNote: String(overallNote || '').trim(),
    captureCount: captures.length,
    captures,
    index: captures.flatMap((c) =>
      c.items.map((it) => ({
        ref: `${c.index}:${it.number}`,
        capture: c.index,
        number: it.number,
        kind: it.kind,
        page: c.page.url,
        intent: it.intent || null,
        typeLabel: it.typeLabel || null,
        instruction: it.instruction,
        bbox: it.bbox,
      })),
    ),
  };
}
