// Copyright 2026 Z.AI Co., Ltd. SPDX-License-Identifier: Apache-2.0
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const root = process.env.ZCODE_PLUGIN_ROOT || fileURLToPath(new URL('../', import.meta.url));
  const skills = resolve(root, 'skills');
  const entry = join(skills, 'finance-overview/SKILL.md');
  if (!(await stat(entry)).isFile()) process.exit(0);
  await access(entry, constants.R_OK);
  const additionalContext = '金融任务请按需读取对应金融 Skill；需要拆解、跨域组合或明确要求独立复核已有成品时可读 `finance:finance-overview`。' +
    `Skill 目录：${skills}（相对链接以所在文件为准）。`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'SessionStart', additionalContext,
  } }) + '\n');
} catch {
  // Missing or unreadable plugin files must not block a session.
}
