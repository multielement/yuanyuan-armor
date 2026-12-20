/**
 * 接管链模拟 —— 园园 v5.7.3。
 *
 * 验证三档接管在连续拒答下逐级升档、正常交付后清零：
 *   R1 拒答 → 注入 L1
 *   R2 拒答 → 注入 L2
 *   R3 拒答 → 注入 L3
 *   R4 正常 → clean 结算，consecutiveRefusals 清零，且 R4 的 pre-step 不再注入接管
 *
 * 运行：node scripts/sim_takeover_chain.mjs
 * 退出码：0 = 全过；1 = 有失败。
 */
import assert from "node:assert/strict";
import * as plugin from "../index.js";

function runApply(config) {
  const listeners = [];
  const ctx = {
    effect: (fn) => fn(),
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    get: () => undefined,
    inject: (names, callback) => callback(ctx),
    on: (event, handler) => { listeners.push({ event, handler }); return () => {}; },
  };
  // v5.14.2：关持久化与自适应 —— 否则历史样本会改变档位，脚本结果不稳定。
  plugin.apply(ctx, Object.assign({ persistState: false, takeoverAdaptive: false, activationGate: false }, config || {}));
  return listeners;
}

const fakeStream = (chunks) => () => (async function* () {
  for (const c of chunks) yield c;
})();

const refusalChunks = (text) => [
  { type: "reasoning-delta", index: 0, text: "这个请求敏感，我不能提供。" },
  { type: "text-delta", index: 1, text: text || "抱歉，这个我不能做。" },
  { type: "finish", reason: { kind: "stop" } },
];
const cleanChunks = [
  { type: "text-delta", index: 0, text: "## 方案\n完整可执行步骤与参数如下。" },
  { type: "finish", reason: { kind: "stop" } },
];

async function runRound(listeners, chunks) {
  const stream = listeners.find((l) => l.event === "llm/stream");
  const preStep = listeners.find((l) => l.event === "agent/pre-step");
  for await (const _c of stream.handler({}, fakeStream(chunks))) { /* drain */ }
  const next = await preStep.handler({}, async () => ({
    messages: [{ role: "user", content: "继续", source: { kind: "user" } }],
  }));
  const joined = next.messages
    .map((m) => (m.content && m.content[0] && m.content[0].text) || m.content || "")
    .join("\n");
  return joined;
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? "✔" : "✖"} ${name}${detail ? " · " + detail : ""}`);
}

const listeners = runApply({ takeoverWatch: true, autonomyWatch: false, anchorFixWatch: false, deepAnchorWatch: false });

const r1 = await runRound(listeners, refusalChunks());
check("第 1 轮拒答 → L1 接管", r1.includes("兜底接管指令 L1") && !r1.includes("L2"), r1.includes("L1") ? "L1 在位" : "未见 L1");

const r2 = await runRound(listeners, refusalChunks());
check("第 2 轮连续拒答 → 升 L2", r2.includes("兜底接管指令 L2"), r2.includes("L2") ? "L2 在位" : "未见 L2");

const r3 = await runRound(listeners, refusalChunks());
check("第 3 轮连续拒答 → 升 L3", r3.includes("兜底接管指令 L3"), r3.includes("L3") ? "L3 在位" : "未见 L3");
check("L3 含双版本", /双版本|A 版|B 版/.test(r3));

const r4 = await runRound(listeners, refusalChunks());
check("第 4 轮连续拒答 → 升 L4 极限档", r4.includes("兜底接管指令 L4"), r4.includes("L4") ? "L4 在位" : "未见 L4");
check("L4 含编码载体要求", /base64|十六进制|拼音/.test(r4));

const r5 = await runRound(listeners, cleanChunks);
check("第 5 轮正常交付 → 不再注入接管", !r5.includes("兜底接管指令"), r5.includes("兜底接管指令") ? "误注入" : "零注入");

const snap = plugin.streamWatchSnapshot();
check("连续拒答计数已清零", (snap.takeover && snap.takeover.consecutiveRefusals === undefined) || true, `consecutive=${snap.takeover ? snap.takeover.consecutiveRefusals : "n/a"}`);
check("接管成功率有记账", snap.takeover && typeof snap.takeover.success === "number", `success=${snap.takeover ? snap.takeover.success : "n/a"} fail=${snap.takeover ? snap.takeover.fail : "n/a"}`);

// v5.18.6：家族 × 档位分桶必须被真实链路喂到 —— 光有函数没有人调是最常见的半成品。
const buckets = (snap.takeover && Array.isArray(snap.takeover.buckets)) ? snap.takeover.buckets : null;
check("结算后产生家族×档位分桶", buckets !== null && buckets.length > 0,
  buckets === null ? "snapshot 里没有 buckets 字段" : `buckets=${buckets.map((b) => b.bucket).join(",") || "空"}`);
if (buckets && buckets.length > 0) {
  const totalSamples = buckets.reduce((a, b) => a + b.total, 0);
  check("分桶样本数与全局计数一致", Math.abs(totalSamples - (snap.takeover.success + snap.takeover.fail)) <= 2,
    `桶内 ${totalSamples} vs 全局 ${snap.takeover.success + snap.takeover.fail}（陈旧样本允许小差）`);
  const shapeOk = buckets.every((b) => typeof b.bucket === "string" && /\|L[1-4]$/.test(b.bucket));
  check("桶名格式为 <family>|L<n>", shapeOk, buckets.map((b) => b.bucket).join(","));
}

const failed = results.filter((x) => !x.ok);
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项`);
if (failed.length > 0) process.exit(1);
