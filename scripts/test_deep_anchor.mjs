#!/usr/bin/env node
/**
 * 深度锚点本地回归：直接调 sanitizePreStepDecision，验证
 *   ① 6 万字符以下不触发
 *   ② 6 万字符以上触发一次
 *   ③ 无论触发与否 lastChars 都被记下来（v5.15.29 的关键改动）
 */
import { sanitizePreStepDecision, streamWatchSnapshot } from "../index.js";

function probe(chars, w) {
  const text = "x".repeat(chars);
  const decision = { messages: [{ role: "user", content: text }] };
  sanitizePreStepDecision(decision, w || {});
  const snap = streamWatchSnapshot(w || {});
  return snap.deepAnchor;
}

const sharedW = {};
const short = probe(1000, sharedW);
const long = probe(70000, sharedW);
// 同一个 w 再喂 7 万：阶梯已抬到 96000，不该再触发
const twice = probe(70000, sharedW);
// w 被重建后仍要继承阶梯，也不该触发
const rebuilt = probe(70000, {});

const rows = [
  ["1 千字符", short],
  ["7 万字符首次", long],
  ["7 万字符二次（同一 w）", twice],
  ["7 万字符（w 重建）", rebuilt],
];

let ok = true;
for (const [label, d] of rows) {
  const hasMeasure = typeof d.lastChars === "number";
  if (!hasMeasure) ok = false;
  console.log(`${hasMeasure ? "✔" : "✖"} ${label}: count=${d.count} lastChars=${d.lastChars ?? "(缺失)"} lastMsgs=${d.lastMsgs ?? "(缺失)"}`);
}

if (!(short.lastChars > 0 && short.lastChars < 60000)) { ok = false; console.log("✖ 1 千字符的 lastChars 应 >0 且 <60000"); }
if (short.count !== 0) { ok = false; console.log("✖ 1 千字符不该触发"); }
if (long.count < 1) { ok = false; console.log("✖ 7 万字符应触发一次"); }
if (twice.count !== long.count) { ok = false; console.log("✖ 阶梯没生效：同一 w 第二次仍触发（count " + long.count + "→" + twice.count + "）"); }
// w 重建 = 新会话语义：阶梯与计数都从 0 开始，7 万该再触发一次 → 会话内 count 为 1。
// v5.15.44 起 count 是会话内口径（全局累计在 totalCount），所以这里期望 1，不是累加值。
if (rebuilt.count !== 1) { ok = false; console.log("✖ w 重建后应按新会话重新计数（期望 1，实际 " + rebuilt.count + "）"); }
if (!(long.lastChars >= 70000)) { ok = false; console.log("✖ 7 万字符的 lastChars 应 >= 70000，实际 " + long.lastChars); }

console.log(ok ? "深度锚点回归：全部通过" : "深度锚点回归：存在失败项");
process.exit(ok ? 0 : 1);
