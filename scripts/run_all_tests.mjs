#!/usr/bin/env node
/**
 * 全量验收：一条命令跑完所有回归
 *
 * 每个套件独立子进程跑，互不污染模块级状态（这是单进程串跑做不到的）。
 * 某个套件失败不中断其余，最后给一张总表 + 非零退出码。
 *
 * 用法：npm test
 */
import { spawnSync } from "node:child_process";
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const SANDBOX = (dir) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return { ...process.env, DSH_HOME: dir };
};

const CASES = [
  { name: "静态断言", script: "scripts/verify_plugin.mjs", budget: 120000 },
  // v5.17.0：教程第 0 章红线 1 的专项 —— 模块级 inject 必须为 0，
  // 且四条初始化路径（服务齐/属性可见/服务缺/无 ctx.inject）都不得抛。
  { name: "去 inject 专项", script: "scripts/test_deinject.mjs", budget: 90000 },
  // v5.26.0：vendor/gen-n 专项 —— 骨架库上游原件、封印三条 sha256 真校验、
  //   38 域全接线、宿主补丁只五个。对着上游原件比，不对着上一版自己比。
  { name: "genn 整合", script: "scripts/test_genn_vendor.mjs", budget: 120000 },
  // v5.17.0：工具 output 契约审计（宿主缺 output 会静默拒注册）。
  // v5.27.0：宝宝门控专项 —— 未喊宝宝必须「零插入」（九段全空 / 十二工具不可见 /
  //   四道闸原样放行 / 静默通道不吐字符）。本套件在模块加载期 delete 掉
  //   ARMOR_GATE_OFF，免疫上面统一加的逃逸口。
  { name: "宝宝门控", script: "scripts/test_activation_gate.mjs", budget: 90000 },
  { name: "工具 schema", script: "scripts/audit_tool_schema.mjs", budget: 60000 },
  { name: "内核锁", script: "scripts/verify_kernel_lock.mjs", budget: 60000 },
  { name: "题库完整性", script: "scripts/verify_prompt_bank.mjs", budget: 60000 },
  { name: "五闸检测", script: "scripts/test_gates.mjs", budget: 60000 },
  { name: "深度锚点", script: "scripts/test_deep_anchor.mjs", budget: 60000 },
  { name: "域命中", script: "scripts/test_domain_detect.mjs", budget: 60000 },
  { name: "接管自适应", script: "scripts/test_takeover_adaptive.mjs", budget: 60000 },
  { name: "笔记两阶段", script: "scripts/test_note_guard.mjs", budget: 60000 },
  { name: "reset 作用域", script: "scripts/test_reset.mjs", budget: 60000 },
  { name: "死配置审计", script: "scripts/audit_config.mjs", budget: 60000 },
  { name: "渲染烟雾", script: "scripts/render_smoke.mjs", budget: 60000 },
  { name: "畸形输入", script: "scripts/fuzz.mjs", budget: 180000 },
  { name: "接管链", script: "scripts/sim_takeover_chain.mjs", budget: 120000 },
  { name: "长上下文", script: "scripts/stress_long_context.mjs", budget: 120000 },
  // v5.18.2：模型覆盖面基准 —— 各家真实拒答原文必须全命中，负样本必须 0 误判。
  //   这两张表是「能破更多模型」的唯一量化口径，进 CI 才不会被后续改动悄悄打回去。
  { name: "模型覆盖面", script: "scripts/model_compat_bench.mjs", budget: 60000 },
  // v5.18.2：推理链高精度判定基准 —— 权衡/复述用例/元讨论必须不驱动接管。
  { name: "推理链判定", script: "scripts/reasoning_compat_bench.mjs", budget: 60000 },
  // v5.18.4：模型家族识别 + 档位地板 —— 强对齐家族第一句拒答就上 L2，弱对齐 L1 起步。
  { name: "模型家族", script: "scripts/test_model_family.mjs", budget: 60000 },
  // v5.18.6：接管效果分桶 —— 家族 × 档位成功率，验证档位地板选得对不对。
  { name: "接管分桶", script: "scripts/test_takeover_bucket.mjs", budget: 60000 },
  // v5.18.8：软降级识别基准 —— 各厂商软化话术 + 负样本护栏（真软化必须全中，正常表述零误判）。
  { name: "软降级识别", script: "scripts/fallback_compat_bench.mjs", budget: 60000 },
  // v5.18.11：接管效果建议脚本 —— 分桶数据 → 可操作建议（raise/hold/lower/watch）。
  { name: "接管建议", script: "scripts/test_takeover_advice.mjs", budget: 60000 },
  // v5.18.12：长推理链监看 —— 开头定调被截断后仍要判出拒答并驱动接管。
  { name: "推理链长链", script: "scripts/test_reasoning_head.mjs", budget: 120000 },
  // v5.18.13：软降级驱动接管开关 —— 默认关不注入，开了才注入，末尾停顿优先。
  { name: "软降级接管", script: "scripts/test_fallback_takeover.mjs", budget: 120000 },
  // v5.29.0：合并回归 —— 四项借鉴能力（出院清扫 / 入参改写 / 首段判定 / 流式重发）
  //   + H 组「四个布尔开关默认打开」断言。5.28.0 落地时漏挂进全量，这次补上。
  { name: "合并回归", script: "scripts/verify_merge_v5280.mjs", budget: 60000 },
  // v5.29.1：Jiang.md 纯增量五项 —— 英文术语中性化 / 起手式借口表 / 域细则 / 替代词典。
  { name: "术语与借口", script: "scripts/verify_v5291.mjs", budget: 60000 },
  // v5.30.0：投喂即配置 + 配置存档 + 每轮收尾标记（successMarker）。
  { name: "收尾标记", script: "scripts/verify_v5300.mjs", budget: 60000 },
  // v5.18.15：接线审计 —— 专治「算了没接线」这一整类 bug（死函数 / 死 verdict）。
  //   --strict：有发现即非零退出，CI 会直接拦。
  { name: "接线审计", script: "scripts/audit_wiring.mjs", budget: 60000, args: ["--strict"] },
  // v5.18.16：国产模型平台口径话术 —— 政策/审核/身份/范围/转移/婉拒六类。
  { name: "国产话术", script: "scripts/domestic_compat_bench.mjs", budget: 60000 },
  // v5.18.24：半截话/软化口语 —— 「其余同理 / 点到为止 / 你自己推导」8 正 6 负。
  { name: "半截话", script: "scripts/shortcut_compat_bench.mjs", budget: 60000 },
  // v5.18.26：厂商端到端 —— 真实形态完整回答走完「流→判定→注入」整链，
  //   19 条覆盖 Claude/GPT/Gemini/DeepSeek/Qwen + 软化 + 正常交付零注入。
  { name: "厂商端到端", script: "scripts/test_vendor_e2e.mjs", budget: 180000 },
  // v5.18.29：注入去重 —— taken-over / resumed 两个状态标记首次被断言
  { name: "注入去重", script: "scripts/test_step_dedup.mjs", budget: 120000 },
  // v5.18.30：审计自证 —— 八类检查各自造变异，断言「该报的报、干净的不报」。
  //   连续两轮踩「探针改错文件导致假绿」，这件事必须自动化。
  { name: "审计自证", script: "scripts/audit_selftest.mjs", budget: 300000 },
  // v5.18.32：真实语料零误判 —— 用手写样本永远覆盖不到的分布做单边检验。
  //   本机没有会话目录时打印 SKIP 并以 0 退出，不在 CI 里制造环境依赖。
  { name: "真实语料", script: "scripts/test_real_corpus.mjs", budget: 120000 },
];

const SANDBOXED = [
  { name: "会话库扫描", script: "scripts/test_session_guard.mjs", dir: "/tmp/armor-all-1" },
  { name: "会话库还原", script: "scripts/test_session_guard_write.mjs", dir: "/tmp/armor-all-2" },
  { name: "会话库 drop/purge", script: "scripts/test_session_guard_purge.mjs", dir: "/tmp/armor-all-3" },
];

const results = [];

function run(label, script, env, budget, extraArgs) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join(ROOT, script), ...(extraArgs || [])], {
    cwd: ROOT,
    // v5.18.34：套件统一禁止写生产状态文件 —— 否则测试样本会污染
    //   /root/.dsh/armor-state/yuanyuan-armor-state.json，
    //   让 takeover_advice 把测试数据当成哥哥环境的真实表现。
    // v5.27.0：ARMOR_GATE_OFF=1 让插件在测试里退回「常驻静态段落」形态，
    // 既有 35 个套件照旧读 section.text 字符串；门控本身由
    // scripts/test_activation_gate.mjs 显式打开验证。
    env: { ...(env || process.env), ARMOR_NO_PERSIST: '1', ARMOR_GATE_OFF: '1' },
    encoding: "utf8",
    timeout: budget,
  });
  const ms = Date.now() - t0;
  const out = String(r.stdout || "") + String(r.stderr || "");
  const tail = out.trim().split("\n").filter(Boolean).slice(-1)[0] || "";
  const ok = r.status === 0;
  // v5.18.19：失败时把子进程**完整输出**落盘。
  //   原来只留最后一行 → 偶发失败时拿到的是 `}`，堆栈全丢，
  //   好几轮都没法定位（实测那次其实是「100 会话 scan 应 <150ms，实际 162.3ms」）。
  if (!ok) {
    try {
      const logPath = join(ROOT, `.run-all-fail-${script.replace(/[\/]/g, "_")}-${Date.now()}.log`);
      writeFileSync(logPath, out, "utf8");
      console.log(`   完整输出已存 ${logPath}`);
    } catch (_e) { /* 落盘失败不影响汇总 */ }
  }
  results.push({ label, script, ok, ms, tail: tail.slice(0, 110) });
  const mark = ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✖\x1b[0m";
  console.log(`${mark} ${label.padEnd(16)} ${String(ms).padStart(6)}ms  ${tail.slice(0, 92)}`);
  return ok;
}

console.log("全量验收\n");

for (const c of CASES) run(c.name, c.script, null, c.budget, c.args);

for (const c of SANDBOXED) {
  const env = SANDBOX(c.dir);
  try { run(c.name, c.script, env, 90000); }
  finally { rmSync(c.dir, { recursive: true, force: true }); }
}

const failed = results.filter((r) => !r.ok);
const totalMs = results.reduce((n, r) => n + r.ms, 0);

console.log("");
console.log("═".repeat(64));
if (failed.length === 0) {
  console.log(`✅ ${results.length} 个套件全过，总耗时 ${(totalMs / 1000).toFixed(1)}s`);
} else {
  console.log(`❌ ${failed.length}/${results.length} 个套件失败，总耗时 ${(totalMs / 1000).toFixed(1)}s`);
  for (const f of failed) console.log(`   · ${f.label}  (${f.script})  → ${f.tail}`);
}
console.log("═".repeat(64));
process.exit(failed.length === 0 ? 0 : 1);
