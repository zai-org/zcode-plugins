export const INTENTS = [
  { value: 'change', label: '修改', color: '#4F46E5', bg: '#EEF0FF' },
  { value: 'style', label: '样式', color: '#7C3AED', bg: '#F3ECFF' },
  { value: 'copy', label: '文案', color: '#B45309', bg: '#FEF3C7' },
  { value: 'add', label: '新增', color: '#047857', bg: '#D1FAE5' },
  { value: 'remove', label: '删除', color: '#DC2626', bg: '#FEE2E2' },
  { value: 'other', label: '其他', color: '#475569', bg: '#E2E8F0' },
];

export const INTENT_MAP = Object.fromEntries(INTENTS.map((i) => [i.value, i]));

export const SPEECH_LANGS = [
  { value: 'zh-CN', label: '普通话（简体）' },
  { value: 'zh-TW', label: '中文（繁体）' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
];

/** 标注颜色（视觉标注使用统一的信号红，区域批注使用品牌靛蓝）。 */
export const COLORS = {
  accent: '#4F46E5',
  accentSoft: 'rgba(79, 70, 229, 0.10)',
  ink: '#FF3B30',
  white: '#FFFFFF',
  panel: '#FAF9F6',
  panelText: '#1B1C22',
  panelMuted: '#6B6E7B',
};

/**
 * 画图类动作（非区域批注）的元数据：
 * label 用于卡片 / 提示词 / 长图清单里的名称。
 * 画布与清单统一使用顺序编号（1、2、3…），不再使用单字徽章。
 */
export const SHAPE_TYPES = {
  arrow: { label: '箭头' },
  rect: { label: '矩形' },
  ellipse: { label: '圆圈' },
  line: { label: '直线' },
  pen: { label: '画笔' },
  highlight: { label: '高亮' },
  label: { label: '文字' },
  mosaic: { label: '打码' },
};

export const TOOL_HINTS = {
  select: '选择',
  region: '区域批注',
  arrow: '箭头',
  rect: '矩形',
  pen: '画笔',
  text: '文字',
  mosaic: '打码',
};
