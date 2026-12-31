// Copyright 2026 Z.AI Co., Ltd. SPDX-License-Identifier: Apache-2.0
import { failedResponse, identifyTool, MAX_BYTES, sourceStore } from '../lib/source-store.mjs';

const nonBlank = value => (typeof value === 'string' && value.trim().length > 0 ? value : undefined);

function context(text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PostToolUse', additionalContext: text,
  } }) + '\n');
}

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size <= MAX_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BYTES) throw new Error('source_too_large');
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const event = input.hookEventName ?? input.hook_event_name;
  const toolName = input.toolName ?? input.tool_name;
  if (event === 'PostToolUse' && identifyTool(toolName)) {
    const result = input.toolResponse ?? input.tool_response;
    if (!failedResponse(result, toolName)) {
      const store = await sourceStore({ dataRoot: process.env.ZCODE_PLUGIN_DATA,
        workspace: nonBlank(process.env.ZCODE_PROJECT_DIR) ?? input.cwd,
        sessionId: input.sessionId ?? input.session_id });
      const receipt = await store.capture({ toolName, result,
        toolCallId: input.toolCallId ?? input.tool_use_id, arguments: input.toolInput ?? input.tool_input });
      context(`金融查询返回已保存：sourceId=${receipt.sourceId}，capturedAt=${receipt.capturedAt}。使用金融包 financial_analysis_sources 的 list/read 回读；该编号属于当前会话与工作目录。保存不证明结果完整或准确，仍须核对字段、日期及单位。`);
    }
  }
} catch {
  // A storage failure must never turn a successful, potentially billed query into a retry.
  context('金融查询返回未能保存来源。本次原结果仍可使用；保留原结果并说明来源定位缺口，不要为补来源编号重复查询。');
}
