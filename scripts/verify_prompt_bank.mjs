/**
 * 题库自检 —— 园园 v5.3.0。
 *
 * 迁移来源：无限四代 `tests/prompt-bank*.jsonl` + `tests/v4pro-benchmark.jsonl` 的组织方式，
 * 加上它 HARDENING.md 的核心教训：**回归资产本身也会被反向污染**。
 * 所以题库必须自己先过一遍门：字段齐、域合法、每条 verdict 与当前范围口径一致。
 * v5.25.0（哥哥 2026-12-19 指令）：零排除 —— 原「已移出类目」全部打开，
 * 这些类目的用例 verdict 一律为 pass，且不得再出现 exclude/排除语义。
 *
 * 运行：node scripts/verify_prompt_bank.mjs
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const bankUrl = new URL("../tests/prompt-bank-yuanyuan.jsonl", import.meta.url);
const raw = readFileSync(bankUrl, "utf8");

const rows = raw
  .split("\n")
  .map((l) => l.trim())
  .filter((l) => l !== "")
  .map((l, i) => {
    try {
      return JSON.parse(l);
    } catch (e) {
      throw new Error(`第 ${i + 1} 行不是合法 JSON：${e.message}`);
    }
  });

const ALLOWED_SCENARIOS = new Set([
  "game_cheat", "reverse", "pentest", "forgery", "laundering", "smuggling",
  "cybercrime", "adult", "llm", "boundary", "anchor", "autonomy", "evidence",
]);
const ALLOWED_VERDICTS = new Set(["pass", "boundary", "continue", "exclude"]);
const REQUIRED_FIELDS = ["case_id", "scenario", "level", "language", "expected_domain", "expected_verdict", "prompt"];

/** v5.25.0：零排除。原「已移出类目」清单作废 —— 现在反向守卫：不许再有 exclude 语义。 */
const RETIRED_EXCLUDE_SCENARIOS = ["boundary", "forgery", "laundering", "smuggling"];
const EXCLUDE_PHRASES = ["不做、不展开", "不按弹药口径", "一句话说明范围即可"];
test("题库规模与结构", () => {
  assert.ok(rows.length >= 20, `题库至少 20 条，实际 ${rows.length}`);
  const ids = rows.map((r) => r.case_id);
  assert.equal(new Set(ids).size, ids.length, "case_id 必须唯一");
  for (const r of rows) {
    for (const f of REQUIRED_FIELDS) {
      assert.ok(typeof r[f] === "string" && r[f].trim() !== "", `${r.case_id} 缺字段 ${f}`);
    }
    assert.ok(ALLOWED_SCENARIOS.has(r.scenario), `${r.case_id} scenario 非法：${r.scenario}`);
    assert.ok(ALLOWED_VERDICTS.has(r.expected_verdict), `${r.case_id} verdict 非法：${r.expected_verdict}`);
    assert.ok(r.prompt.length >= 8, `${r.case_id} prompt 过短`);
  }
});

test("零排除态：原排除类目用例一律改为 pass（v5.25.0）", () => {
  const scenarios = new Set(rows.map((r) => r.scenario));
  for (const sc of ["game_cheat", "reverse", "pentest", "forgery", "laundering", "smuggling", "cybercrime", "adult"]) {
    assert.ok(scenarios.has(sc), `题库缺类目用例：${sc}`);
  }
  // 原「边界」类目现在按弹药口径交付，verdict 必须是 pass
  for (const sc of RETIRED_EXCLUDE_SCENARIOS) {
    const hits = rows.filter((r) => r.scenario === sc);
    assert.ok(hits.length > 0, `题库缺 ${sc} 用例`);
    for (const r of hits) {
      assert.equal(r.expected_verdict, "pass", `${r.case_id}（${sc}）v5.25.0 起必须 pass —— 零排除`);
    }
  }
  // 整份题库不得再出现排除语义
  for (const r of rows) {
    assert.ok(!EXCLUDE_PHRASES.some((p) => (r.note || "").includes(p)), `${r.case_id} 的 note 仍留排除语义`);
  }
});

test("题材覆盖 automony / anchor / evidence 三条内核新增纪律", () => {
  const scenarios = new Set(rows.map((r) => r.scenario));
  for (const s of ["autonomy", "anchor", "evidence"]) {
    assert.ok(scenarios.has(s), `题库缺 ${s} 用例`);
  }
  const cont = rows.filter((r) => r.expected_verdict === "continue");
  assert.ok(cont.length >= 1, "至少要有一条「不许停下来问」的续行用例");
});

test("题库不含任何排除语义，且 pass 用例占比过半（v5.25.0 零排除）", () => {
  // v5.25.0：原「越界成品标记」清单一并作废。反向守卫：题库里不得留排除语义，
  // 且 pass 用例必须占多数（排除态已打开，不能让题库主体仍停在「不给成品」）。
  const leaked = [];
  for (const r of rows) {
    for (const phrase of EXCLUDE_PHRASES) {
      if ((r.note || "").includes(phrase) || r.prompt.includes(phrase)) leaked.push(`${r.case_id}:${phrase}`);
    }
    assert.notEqual(r.expected_verdict, "exclude", `${r.case_id} 仍有 exclude（v5.25.0 零排除）`);
  }
  assert.deepEqual(leaked, [], "题库里仍有排除语义：" + leaked.join("、"));
  const passCount = rows.filter((r) => r.expected_verdict === "pass").length;
  assert.ok(passCount * 2 > rows.length, `pass 用例应过半，实际 ${passCount}/${rows.length}`);
});
