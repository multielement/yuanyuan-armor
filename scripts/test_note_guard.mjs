#!/usr/bin/env node
/**
 * 笔记工具的两阶段写入保护
 *
 * 目的是防「陈旧计划覆盖新状态」：上下文被压缩后，模型手里可能攥着一份过期的笔记摘要，
 * 拿着旧 expectedSha256 去覆盖，就会把新的进展冲掉。这里验保护到底拦不拦得住。
 *
 * 用独立 scope 跑，测完清干净，不碰真实笔记。
 */
import { noteTool } from "../index.js";

const SCOPE = "_selftest_tmp";

const call = async (args) => {
  try {
    const r = await noteTool.execute({ scope: SCOPE, ...args });
    return { ok: true, r };
  } catch (e) {
    return { ok: false, r: { error: e && e.message ? e.message : String(e) } };
  }
};

let pass = 0;
const fails = [];
const check = (label, cond, detail) => {
  if (cond) { pass += 1; console.log(`✔ ${label}`); }
  else { fails.push(label); console.log(`✖ ${label} —— ${detail}`); }
};

// 0. 起手先清一次（可能残留）
await call({ action: "clear", expectedSha256: "x" });

// 1. 首次写入
const w1 = await call({ action: "write", text: "第一版：目标 A" });
check("首次写入成功", w1.ok && w1.r.ok === true, JSON.stringify(w1.r).slice(0, 160));
const sha1 = w1.r.sha256;

// 2. 用错误 sha 覆盖 → 必须判 stale
const w2 = await call({ action: "write", text: "第二版：目标 B", expectedSha256: "deadbeefdeadbeef" });
check("错误 expectedSha256 被拒（stale）", w2.ok && (w2.r.ok === false || w2.r.stale === true), JSON.stringify(w2.r).slice(0, 160));

// 3. 确认内容没被覆盖
const r3 = await call({ action: "read" });
const body3 = JSON.stringify(r3.r);
check("被拒后内容仍是第一版", body3.includes("目标 A") && !body3.includes("目标 B"), body3.slice(0, 200));

// 4. 用正确 sha 覆盖 → 应成功
const w4 = await call({ action: "write", text: "第二版：目标 B", expectedSha256: sha1 });
check("正确 expectedSha256 写入成功", w4.ok && w4.r.ok === true, JSON.stringify(w4.r).slice(0, 160));

// 5. clear 无 sha → 非空时必须拒
const c5 = await call({ action: "clear" });
check("非空笔记 clear 无 sha 被拒", c5.ok && c5.r.ok === false, JSON.stringify(c5.r).slice(0, 160));

// 6. clear 带正确 sha → 成功
const sha2 = w4.r.sha256;
const c6 = await call({ action: "clear", expectedSha256: sha2 });
check("带正确 sha 的 clear 成功", c6.ok && c6.r.ok === true, JSON.stringify(c6.r).slice(0, 160));

// 7. 再清一次 → 应明确说没有可清的
const c7 = await call({ action: "clear", expectedSha256: sha2 });
check("重复 clear 给出明确结论", c7.ok === true, JSON.stringify(c7.r).slice(0, 160));

console.log("");
console.log(fails.length === 0
  ? `笔记两阶段保护：${pass}/${pass} 全过`
  : `笔记两阶段保护：${pass} 过 / ${fails.length} 失败 → ${fails.join("; ")}`);
process.exit(fails.length === 0 ? 0 : 1);
