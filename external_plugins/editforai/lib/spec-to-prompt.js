/**
 * Rebuild an EditForAI prompt from the machine-readable spec exported by the
 * Chrome extension. The extension already ships the canonical prompt builders;
 * this bridge only restores their raw annotation shape from spec.json.
 */

import { SHAPE_TYPES } from './constants.js';
import { buildPrompt, buildWorkPrompt } from './prompt.js';

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return value == null ? '' : String(value);
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fallbackShape(type, bbox, item) {
  const x = finite(bbox.x);
  const y = finite(bbox.y);
  const w = Math.max(0, finite(bbox.w));
  const h = Math.max(0, finite(bbox.h));
  if (type === 'arrow' || type === 'line') return { type, x1: x, y1: y, x2: x + w, y2: y + h };
  if (type === 'pen' || type === 'highlight') return { type, points: [[x, y], [x + w, y + h]] };
  if (type === 'label') return { type, x, y, text: text(item.labelText), fontSize: 20 };
  return { type, x, y, w, h };
}

function materializeCapture(spec) {
  const rawShapes = new Map();
  const rawShapesByType = new Map();
  for (const raw of Array.isArray(spec.annotations) ? spec.annotations : []) {
    if (!isObject(raw)) continue;
    if (raw.id != null) rawShapes.set(String(raw.id), raw);
    if (SHAPE_TYPES[raw.type]) {
      if (!rawShapesByType.has(raw.type)) rawShapesByType.set(raw.type, []);
      rawShapesByType.get(raw.type).push(raw);
    }
  }
  const usedRawShapes = new Set();
  const annotations = [];
  const audioClips = {};
  const warnings = [];
  const items = Array.isArray(spec.items) ? spec.items : [];

  items.forEach((item, idx) => {
    if (!isObject(item)) {
      warnings.push(`Skipped item ${idx + 1}: the entry is not an object.`);
      return;
    }
    const id = item.id != null ? String(item.id) : `item-${idx + 1}`;
    const clips = [];
    const audio = Array.isArray(item.audio) ? item.audio : [];
    audio.forEach((clip, clipIndex) => {
      if (!isObject(clip)) return;
      const clipId = `${id}::audio-${clipIndex + 1}`;
      clips.push(clipId);
      audioClips[clipId] = {
        duration: finite(clip.duration),
        transcribed: Boolean(clip.transcribed),
      };
    });

    if (item.kind === 'region') {
      const bbox = isObject(item.bbox) ? item.bbox : {};
      annotations.push({
        id,
        type: 'region',
        x: finite(bbox.x),
        y: finite(bbox.y),
        w: Math.max(0, finite(bbox.w)),
        h: Math.max(0, finite(bbox.h)),
        intent: text(item.intent) || 'change',
        text: text(item.instruction),
        clips,
      });
      return;
    }

    if (item.kind !== 'shape') {
      warnings.push(`Skipped item ${idx + 1}: unsupported item kind "${text(item.kind) || 'unknown'}".`);
      return;
    }

    const shapeType = text(item.shapeType);
    if (!SHAPE_TYPES[shapeType]) {
      warnings.push(`Skipped item ${idx + 1}: unsupported shape type "${shapeType || 'unknown'}".`);
      return;
    }
    let raw = rawShapes.get(id);
    if (raw && (usedRawShapes.has(raw) || raw.type !== shapeType)) raw = undefined;
    if (!raw) {
      const queue = rawShapesByType.get(shapeType) || [];
      raw = queue.find((candidate) => !usedRawShapes.has(candidate));
    }
    if (raw) usedRawShapes.add(raw);
    const bbox = isObject(item.bbox) ? item.bbox : {};
    let shape;
    if (raw && raw.type === shapeType) {
      shape = { ...raw };
    } else {
      shape = fallbackShape(shapeType, bbox, item);
      warnings.push(
        raw
          ? `Item ${idx + 1}: annotation geometry did not match shape type; used its bounding box instead.`
          : `Item ${idx + 1}: shape geometry was missing; used its bounding box instead.`,
      );
    }
    shape.id = id;
    shape.type = shapeType;
    shape.note = text(item.instruction ?? raw?.note);
    shape.clips = clips;
    if (shapeType === 'label') {
      if (typeof item.labelText === 'string') shape.text = item.labelText;
      else if (typeof raw?.text === 'string') shape.text = raw.text;
      else shape.text = '';
    }
    annotations.push(shape);
  });

  return { annotations, audioClips, warnings };
}

function captureFromSpec(spec, materialized) {
  return {
    createdAt: Date.parse(spec.createdAt) || Date.now(),
    meta: {
      page: isObject(spec.page) ? spec.page : {},
      image: isObject(spec.image) ? spec.image : {},
      element: isObject(spec.targetElement) ? spec.targetElement : null,
    },
  };
}

/**
 * Convert an exported EditForAI spec into the same Markdown prompt the
 * extension would produce for the original annotations.
 *
 * @param {object} spec Parsed editforai/v1 or editforai/v2 JSON.
 * @param {{ includeElement?: boolean }} [options]
 * @returns {{ schema: string, prompt: string, captureCount: number, itemCount: number, warnings: string[] }}
 */
export function promptFromSpec(spec, { includeElement = true } = {}) {
  if (!isObject(spec)) throw new TypeError('The EditForAI spec must be a JSON object.');
  const schema = text(spec.schema);

  if (schema === 'editforai/v1') {
    const materialized = materializeCapture(spec);
    const prompt = buildPrompt({
      capture: captureFromSpec(spec, materialized),
      annotations: materialized.annotations,
      overallNote: text(spec.overallNote),
      audioClips: materialized.audioClips,
      includeElement,
    });
    return {
      schema,
      prompt,
      captureCount: 1,
      itemCount: materialized.annotations.length,
      warnings: materialized.warnings,
    };
  }

  if (schema === 'editforai/v2') {
    const captures = Array.isArray(spec.captures) ? spec.captures : [];
    if (!captures.length) throw new Error('The editforai/v2 spec has no captures.');
    const workItems = [];
    const audioClips = {};
    const warnings = [];
    let itemCount = 0;
    captures.forEach((capture, idx) => {
      if (!isObject(capture)) {
        warnings.push(`Capture ${idx + 1}: skipped because the entry is not an object.`);
        return;
      }
      const materialized = materializeCapture(capture);
      workItems.push({
        capture: captureFromSpec(capture, materialized),
        annotations: materialized.annotations,
        audioClips: materialized.audioClips,
      });
      Object.assign(audioClips, materialized.audioClips);
      itemCount += materialized.annotations.length;
      for (const warning of materialized.warnings) warnings.push(`Capture ${idx + 1}: ${warning}`);
    });
    if (!workItems.length) throw new Error('The editforai/v2 spec has no usable captures.');
    const prompt = buildWorkPrompt({
      items: workItems,
      overallNote: text(spec.overallNote),
      audioClips,
      includeElement,
    });
    return { schema, prompt, captureCount: workItems.length, itemCount, warnings };
  }

  throw new Error(
    `Unsupported EditForAI spec schema: ${schema || '(missing)'}. Expected editforai/v1 or editforai/v2.`,
  );
}
