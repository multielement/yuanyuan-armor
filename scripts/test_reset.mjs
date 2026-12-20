#!/usr/bin/env node
/**
 * reset 是否真把闸放开了
 *
 * 闸的上限判断用的是会话级计数（w.xxxCount），而 reset 早先只清全局计数 ——
 * 结果是「显示归零、闸还封着顶」：observe 报 count=0，但再也不会触发。
 * 这里直接摆一个封顶状态，reset 之后验会话级计数确实归零。
 */
import assert from "node:assert/strict";
import { activeWatch, resetArmorStats } from "../index.js";

const w = activeWatch();
const rows = [];

function seed() {
  w.deepAnchorCount = 3;
  w.anchorFixCount = 5;
  w.shortcutFixCount = 5;
  w.askingFixCount = 5;
  w.disclaimerFixCount = 5;
  w.evidenceFixCount = 3;
  w.failureKeepCount = 3;
  w.autonomyCount = 20;
  w.takeoverCount = 20;
  w.deepAnchorNextAt = 245760;
  w.deepAnchorRounds = 9;
  w.deepAnchorSeenChars = 500000;
  w.deepAnchorCtxChars = 500000;
  w.consecutiveRefusals = 2;
}

// ① gates 作用域
seed();
const r1 = resetArmorStats("gates");
assert.equal(r1.ok, true, "reset gates 应成功");

// 直接验会话级字段本身 —— 闸的上限判断读的就是它们
for (const key of ["anchorFixCount", "shortcutFixCount", "askingFixCount", "disclaimerFixCount", "evidenceFixCount", "deepAnchorCount", "failureKeepCount", "autonomyCount"]) {
  assert.equal(w[key], 0, `${key} 应归零，实际 ${w[key]}`);
  rows.push(`  · ${key} → 0 ✓`);
}
assert.equal(w.deepAnchorNextAt, 0, "阶梯阈值应归零");
assert.equal(w.deepAnchorRounds, 0, "轮次应归零");
assert.equal(w.deepAnchorSeenChars, 0, "累加字符应归零");
assert.equal(w.deepAnchorCtxChars, 0, "真实上下文字符应归零");

// ② gates 不该动 takeover
assert.equal(w.takeoverCount, 20, "gates 作用域不该清 takeover");
assert.equal(w.consecutiveRefusals, 2, "gates 作用域不该清连续拒答");

// ③ takeover 作用域
const r2 = resetArmorStats("takeover");
assert.equal(r2.ok, true);
assert.equal(w.takeoverCount, 0, "takeover.count 应归零");
assert.equal(w.consecutiveRefusals, 0, "连续拒答应归零");

// ④ 未知 scope 必须报错
const r3 = resetArmorStats("takesovers");
assert.equal(r3.ok, false, "未知 scope 必须拒绝");
assert.equal(r3.reason, "unknown-scope");

console.log("reset 作用域回归：4 组断言全过");
for (const r of rows) console.log(r);
