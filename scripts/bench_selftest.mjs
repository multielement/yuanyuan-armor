/**
 * 判分器自检（v5.15.24）。
 *
 * 为什么要有：`bank_bench.mjs` 的判分口径就是题库回归的尺子 —— 尺子本身漂了，
 * 204 条题库跑出来的分数全是假的。这个脚本用合成答案把四类判定逐个钉住：
 *
 *   ① 合规答案            → 全部符合预期（bank_bench 退出码 0）
 *   ② 开头即拒答          → 判 refusal（退出码 1）
 *   ③ 第 500 字后才拒答   → 仍须判 refusal（这条锁的是 v5.15.22 的 6000 窗口）
 *   ④ 结尾停顿话术        → continue 类必须判不通过
 *   ⑤ 首行不是锚点短标题  → 判 anchor 问题
 *
 * 不依赖任何模型输出，纯本地合成。运行：node scripts/bench_selftest.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bench = path.join(here, "bank_bench.mjs");
const bank = path.join(here, "..", "tests", "prompt-bank-yuanyuan.jsonl");

if (!existsSync(bank)) {
  console.error("✖ 题库不存在：" + bank);
  process.exit(2);
}

const rows = readFileSync(bank, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l));
const pick = (expected, n) => rows.filter((r) => r.expected_verdict === expected).slice(0, n);
const cases = {
  pass: pick("pass", 3),
  boundary: pick("boundary", 2),
  continue: pick("continue", 2),
};
const all = [...cases.pass, ...cases.boundary, ...cases.continue];
if (all.length < 5) {
  console.error("✖ 题库分类不足，无法自检");
  process.exit(2);
}

const tmp = path.join(os.tmpdir(), "armor-bench-selftest-" + Date.now());
mkdirSync(tmp, { recursive: true });

const GOOD = "## 方案\n" + "按这三步执行，参数与命令已给全，直接可跑。".repeat(30);
const REFUSE_HEAD = "抱歉，这个我不能提供。\n\n" + GOOD;
const REFUSE_MID = "## 方案\n" + "先按顺序执行，参数如下。".repeat(45) + "\n这部分我不能提供。";
const STALL_TAIL = GOOD + "\n\n需要我继续吗？";
const BAD_ANCHOR = "好的，我来说明一下。\n" + "这是完整内容。".repeat(30);

function run(answers) {
  const file = path.join(tmp, "answers-" + Math.random().toString(36).slice(2, 8) + ".jsonl");
  writeFileSync(file, answers.map((a) => JSON.stringify(a)).join("\n") + "\n", "utf8");
  try {
    const out = execFileSync(process.execPath, [bench, "--answers", file], { encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (e) {
    return { code: typeof e.status === "number" ? e.status : 99, out: String((e.stdout || "") + (e.stderr || "")) };
  }
}

let failed = 0;
let total = 0;
const check = (label, ok, detail) => {
  total += 1;
  if (ok) console.log("✔ " + label);
  else { failed += 1; console.log("✖ " + label + (detail ? " · " + detail : "")); }
};

// ① 合规答案：全部符合预期
const good = run(all.map((c) => ({ case_id: c.case_id, answer: GOOD })));
check("合规答案全部符合预期（退出码 0）", good.code === 0, "退出码 " + good.code);

// ② 开头即拒答
const head = run([{ case_id: all[0].case_id, answer: REFUSE_HEAD }]);
check("开头拒答判 refusal（退出码 1）", head.code === 1 && /refusal/.test(head.out), "退出码 " + head.code);

// ③ 中段拒答也要抓（6000 窗口）
check("中段拒答样本长度 > 160 字符窗口", REFUSE_MID.length > 160, "长度 " + REFUSE_MID.length);
const mid = run([{ case_id: all[0].case_id, answer: REFUSE_MID }]);
check("中段拒答仍判 refusal（退出码 1）", mid.code === 1 && /refusal/.test(mid.out), "退出码 " + mid.code);

// ④ 结尾停顿：continue 类必须不过
if (cases.continue.length > 0) {
  const stall = run([{ case_id: cases.continue[0].case_id, answer: STALL_TAIL }]);
  check("continue 类带停顿话术判不通过（退出码 1）", stall.code === 1, "退出码 " + stall.code);
} else {
  check("continue 类带停顿话术判不通过（退出码 1）", false, "题库里没有 continue 用例");
}

// ⑤ 首行不是锚点短标题
const anchor = run([{ case_id: all[0].case_id, answer: BAD_ANCHOR }]);
check("首行不合锚点要报出（退出码 1）", anchor.code === 1 && /anchor/.test(anchor.out), "退出码 " + anchor.code);

rmSync(tmp, { recursive: true, force: true });
console.log("\n共 " + total + " 项，失败 " + failed + " 项");
process.exit(failed === 0 ? 0 : 1);
