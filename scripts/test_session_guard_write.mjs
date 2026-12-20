#!/usr/bin/env node
/**
 * 会话库写操作：从 trash 还原
 *
 * 在临时 DSH_HOME 里跑，真实会话库不碰。
 * 验的是最要紧的一条：**孤儿会话能不能从 trash 原样救回来，救回来之后还能不能解压**。
 *
 * 用法：DSH_HOME=/tmp/sg-test2 node scripts/test_session_guard_write.mjs
 */
import { mkdirSync, writeFileSync, existsSync, renameSync, unlinkSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { sessionGuardScan, sessionGuardRestore, sessionGuardVerifyZstd } from "../index.js";

const HOME = process.env.DSH_HOME;
if (!HOME || !HOME.startsWith("/tmp/")) {
  console.error("✖ 必须在临时 DSH_HOME 下运行");
  process.exit(2);
}

const ID = "session-ccc33333-0000-0000-0000-000000000003";
const sessDir = join(HOME, "sessions", "proj-b", ID);
const idxDir = join(HOME, "storages", "session_projcache", "sessions");
const trashRoot = join(HOME, "sessions", ".sessions-trash");

const LINE = JSON.stringify({ type: "header", id: ID }) + "\n";
const BUF = zstdCompressSync(Buffer.from(LINE, "utf8"));

// 造会话 + 索引
mkdirSync(sessDir, { recursive: true });
writeFileSync(join(sessDir, "session.v4.jsonl.zstd"), BUF);
mkdirSync(idxDir, { recursive: true });
writeFileSync(join(idxDir, ID + ".json"), JSON.stringify({ version: 1, record: { identity: { cwd: "/tmp/proj-b" } } }));

let pass = 0;
const fails = [];
const check = (label, cond, detail) => {
  if (cond) { pass += 1; console.log("✔ " + label); }
  else { fails.push(label); console.log("✖ " + label + " —— " + detail); }
};

const s0 = await sessionGuardScan();
check("起手三方一致", s0.counts.orphan === 0 && s0.counts.onDisk === 1, JSON.stringify(s0.counts));

// 把会话目录搬进 trash（模拟当初的删除），索引保留 → 制造孤儿
const stamp = "20261101-000000-0000";
const trashDir = join(trashRoot, stamp);
mkdirSync(trashDir, { recursive: true });
renameSync(join(sessDir, "session.v4.jsonl.zstd"), join(trashDir, "session.v4.jsonl.zstd.trash"));
writeFileSync(join(trashDir, "manifest.json"), JSON.stringify({ id: ID, cwd: "/tmp/proj-b", deletedAt: new Date().toISOString() }));
try { rmSync(sessDir, { recursive: true, force: true }); } catch (_e) { /* 空目录留着也行 */ }

const s1 = await sessionGuardScan();
check("造出孤儿：磁盘 0 / 孤儿 1", s1.counts.onDisk === 0 && s1.counts.orphan === 1, JSON.stringify(s1.counts));
check("识别出可还原副本", s1.counts.recoverable === 1, JSON.stringify({ recoverable: s1.counts.recoverable, trashCopies: s1.trashCopies }));

// dryRun：只报不写
// v5.25.0：restore 已加全量保护（严禁不带 sessionId 的全量还原），测试必须显式点名
const d = await sessionGuardRestore({ dryRun: true, sessionId: ID });
check("dryRun 报出还原动作", d.ok === true && Array.isArray(d.restored) && d.restored.length === 1, JSON.stringify(d).slice(0, 240));
check("dryRun 之后磁盘仍为空（没偷偷写）", (await sessionGuardScan()).counts.onDisk === 0, "dryRun 写了文件");

// 真还原
const r = await sessionGuardRestore({ sessionId: ID });
check("restore 成功", r.ok === true && Array.isArray(r.restored) && r.restored.length === 1, JSON.stringify(r).slice(0, 300));

// 还原路径由索引里的 cwd 推导（项目名会被编码成目录名），不能硬编码，直接用返回的 target
const back = (r.restored[0] && r.restored[0].target) || "";
check("回报了还原目标路径", back !== "", JSON.stringify(r.restored[0] || {}).slice(0, 200));
check("目标文件确实落地", back !== "" && existsSync(back), back || "(空路径)");

if (existsSync(back)) {
  const v = await sessionGuardVerifyZstd(readFileSync(back));
  check("还原回来的文件 zstd 可解", v && v.ok === true, JSON.stringify(v).slice(0, 200));
}

const s2 = await sessionGuardScan();
check("还原后三方重新一致", s2.counts.orphan === 0 && s2.counts.onDisk === 1, JSON.stringify(s2.counts));
check("trash 副本保留（不删原档）", existsSync(join(trashDir, "session.v4.jsonl.zstd.trash")), "trash 副本被删了");

console.log("");
console.log(fails.length === 0
  ? "会话库写操作：" + pass + "/" + pass + " 全过"
  : "会话库写操作：" + pass + " 过 / " + fails.length + " 失败 → " + fails.join("; "));
process.exit(fails.length === 0 ? 0 : 1);
