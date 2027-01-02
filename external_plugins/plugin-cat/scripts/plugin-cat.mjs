#!/usr/bin/env node
// 插件内使用的轻量 CLI（无服务器依赖）。构建时复制为 <plugin>/scripts/plugin-cat.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRICING_LABELS, TRUST_LABELS, loadData, searchPlugins } from "./lib/catalog.js";
import { recommend } from "./lib/recommender.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  const data = loadData(DATA_DIR);

  if (command === "match") {
    const plan = flags.plan || positional.join(" ");
    if (!plan) {
      console.error("缺少 --plan 参数");
      process.exit(1);
    }
    let result;
    try {
      result = recommend(
        {
          plan,
          host: flags.host || "zcode",
          installed: flags.installed || [],
          tier: flags.pro ? "pro" : "free",
        },
        data,
      );
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(result.message);
    for (const gap of result.gaps) {
      console.log(`\n## ${gap.need.label}`);
      const recs = [gap.primary, ...gap.alternatives].filter(Boolean);
      recs.forEach((rec, index) => {
        console.log(
          `${index + 1}. ${rec.displayName}（${rec.pluginId}）[${rec.tested ? rec.testedLabel : "未实测"}] ${PRICING_LABELS[rec.pricing]} / ${TRUST_LABELS[rec.trust]}`,
        );
        console.log(`   ${rec.description}`);
        console.log(`   为什么：${rec.reason}`);
        console.log(`   怎么装：${rec.install.hint}`);
      });
      if (gap.lockedCount > 0) console.log(`（还有 ${gap.lockedCount} 个备选未展示）`);
    }
    return;
  }

  if (command === "search") {
    const list = searchPlugins(data.plugins, {
      q: flags.q || positional.join(" "),
      host: flags.host || "",
      capability: flags.capability || "",
    });
    if (flags.json) {
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    for (const p of list) {
      console.log(`- ${p.display_name}（${p.id}）[${p.hosts.join(",")}] ${p.description}`);
    }
    return;
  }

  if (command === "validate") {
    console.log(
      `目录：${data.plugins.length} 个插件（可推荐 ${data.plugins.filter((p) => p.recommendable).length}），${data.cards.length} 张对比卡，${data.capabilities.length} 个能力标签。`,
    );
    return;
  }

  console.error("用法：plugin-cat.mjs match --plan \"...\" --host zcode [--installed \"zcode:godot\"] [--pro] [--json]");
  process.exit(1);
}

main();
