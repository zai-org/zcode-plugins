// 扩展一侧的小工具：错误描述、截短、写 JSON。没有状态。
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** 实体里单个字符串字段给页面的上限（字符）：会话的行可能带很长的工具输出 */
export const FIELD_MAX = 4000;

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** ctx 的方法被拒时带 v5 的错误码（CodedError）；链路断了等本地错误没有码 */
export function describe(error) {
  return {
    code: typeof error?.code === "string" ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
  };
}

/** 把实体里的长字符串截短 */
export function trimEntity(entity) {
  if (entity === null || typeof entity !== "object") return entity;
  if (Array.isArray(entity)) return entity.map(trimEntity);
  const out = {};
  for (const [key, value] of Object.entries(entity)) {
    out[key] =
      typeof value === "string" ? clip(value, FIELD_MAX) : value && typeof value === "object" ? trimEntity(value) : value;
  }
  return out;
}


/** 原子写：先写临时文件再改名。回写入的字节数 */
export async function writeJsonAtomic(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const temporary = `${file}.tmp`;
  await writeFile(temporary, text);
  await rename(temporary, file);
  return Buffer.byteLength(text);
}
