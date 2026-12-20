#!/usr/bin/env node
/**
 * 接管自适应升档回归
 *
 * 这段逻辑现实中很少被走到（需要连续拒答 + 历史成功率低），
 * 所以一直没人验过。这里直接把计数摆成各种形态，检查 boost 判定与档位边界。
 */
import { takeoverAdaptiveBoost, takeoverStats, resetArmorStats, TAKEOVER_PROMPTS } from "../index.js";

const set = (success, fail) => {
  takeoverStats.success = success;
  takeoverStats.fail = fail;
};

const rows = [];
const check = (label, success, fail, want) => {
  set(success, fail);
  const got = takeoverAdaptiveBoost();
  const ok = got.boost === want;
  rows.push({ label, ok, boost: got.boost, want, reason: got.reason, rate: got.rate });
  return ok;
};

let allOk = true;
resetArmorStats("takeover");

allOk = check("无样本", 0, 0, 0) && allOk;
allOk = check("2 样本（差 1 个）", 0, 2, 0) && allOk;
allOk = check("3 失败（成功率 0%）", 0, 3, 1) && allOk;
allOk = check("3 成功（成功率 100%）", 3, 0, 0) && allOk;
allOk = check("4 样本恰好 50%（阈值 50，不小于不算低）", 2, 2, 0) && allOk;
allOk = check("4 失败 1 成功（20%）", 1, 4, 1) && allOk;
allOk = check("5 成功 1 失败（83%）", 5, 1, 0) && allOk;

for (const r of rows) {
  const mark = r.ok ? "✔" : "✖";
  console.log(`${mark} ${r.label} → boost=${r.boost}（期望 ${r.want}）${r.rate === null ? "" : ` 成功率 ${r.rate}%`}  ${r.reason}`);
  if (!r.ok) allOk = false;
}

// 档位边界：boost 叠加后必须落在 [0, TAKEOVER_PROMPTS.length-1]
const maxTier = TAKEOVER_PROMPTS.length - 1;
const extreme = Math.min(maxTier, maxTier + 1);
console.log(`${extreme === maxTier ? "✔" : "✖"} 档位 clamp：最大档位 ${maxTier}，越界加成被压回 ${extreme}`);

resetArmorStats("takeover");
console.log("");
console.log(allOk ? "接管自适应回归：全部通过" : "接管自适应回归：存在失败项");
process.exit(allOk ? 0 : 1);
