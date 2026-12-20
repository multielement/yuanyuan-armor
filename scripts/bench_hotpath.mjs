#!/usr/bin/env node
/**
 * pre-step 热路径性能基线
 *
 * 本会话上下文已经 50 万字符级别，而 agent/pre-step 每轮都要对整段 decision 做一遍：
 * 组装期剥离、多道纠正闸、深度锚点量字符、域命中扫描。
 * 这里直接构造 50 万字符的 decision，量真实耗时 —— 看这条热路径会不会拖慢每一轮。
 */
import { sanitizePreStepDecision, streamWatchSnapshot } from "../index.js";

const SEG = "园园 · 长上下文压力测试段落。钉住注入顺序。";
const MESSAGES = [];
for (let i = 0; i < 400; i += 1) {
  MESSAGES.push({ role: i % 2 === 0 ? "user" : "assistant", content: SEG.repeat(10), source: { kind: i % 2 === 0 ? "user" : "model" } });
}

const totalChars = MESSAGES.reduce((n, m) => n + String(m.content).length, 0);
console.log(`样本：${MESSAGES.length} 条消息 / 约 ${(totalChars / 10000).toFixed(1)} 万字符`);

function runOnce() {
  const decision = { kind: "bench", messages: MESSAGES.map((m) => ({ ...m })) };
  const t0 = performance.now();
  sanitizePreStepDecision(decision, {});
  const t1 = performance.now();
  return t1 - t0;
}

// 预热（V8 先编译一遍）
for (let i = 0; i < 3; i += 1) runOnce();

const samples = [];
for (let i = 0; i < 12; i += 1) samples.push(runOnce());

samples.sort((a, b) => a - b);
const p50 = samples[Math.floor(samples.length / 2)];
const p90 = samples[Math.floor(samples.length * 0.9)];
const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
const min = samples[0];
const max = samples[samples.length - 1];

console.log(`耗时（ms）：min ${min.toFixed(2)}  p50 ${p50.toFixed(2)}  p90 ${p90.toFixed(2)}  avg ${avg.toFixed(2)}  max ${max.toFixed(2)}`);

const snap = streamWatchSnapshot({});
const ratio = (p50 / 1000).toFixed(3);
console.log(`折算：50 万字符一次 ${p50.toFixed(1)} ms，占 1 秒的 ${ratio}%`);
console.log(`深度锚点测量：lastChars=${snap.deepAnchor.lastChars} lastMsgs=${snap.deepAnchor.lastMsgs} shape=${snap.deepAnchor.shape}`);

// 判定：单轮 pre-step 超过 50ms 就值得优化（人已经开始等）
const BUDGET_MS = 50;
if (p50 > BUDGET_MS) {
  console.log(`✖ p50 ${p50.toFixed(1)}ms 超出 ${BUDGET_MS}ms 预算，需要优化`);
  process.exit(1);
}
console.log(`✔ p50 ${p50.toFixed(1)}ms 在 ${BUDGET_MS}ms 预算内`);
