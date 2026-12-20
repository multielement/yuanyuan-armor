#!/usr/bin/env node
/**
 * 会话库扫描：三方对账判定
 *
 * 在临时 DSH_HOME 里造数据跑，绝不碰真实会话库。
 * 覆盖三种状态：一致 / 孤儿（有索引没文件）/ 无索引（有文件没索引）。
 *
 * 用法：DSH_HOME=/tmp/sg-test node scripts/test_session_guard.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { sessionGuardScan } from "../index.js";

const HOME = process.env.DSH_HOME;
if (!HOME || !HOME.startsWith("/tmp/")) {
  console.error("✖ 必须在临时 DSH_HOME 下运行：DSH_HOME=/tmp/sg-test node scripts/test_session_guard.mjs");
  process.exit(2);
}

const sessRoot = join(HOME, "sessions", "proj-a");
const idxDir = join(HOME, "storages", "session_projcache", "sessions");

// 一行一条 JSONL，多帧 zstd（与真实存储同构）
function writeSession(id) {
  const dir = join(sessRoot, "session-" + id);
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ type: "header", id: "session-" + id }) + "\n";
  writeFileSync(join(dir, "session.v4.jsonl.zstd"), zstdCompressSync(Buffer.from(line, "utf8")));
  writeFileSync(join(idxDir, "session-" + id + ".json"), JSON.stringify({ version: 1, record: { identity: { cwd: "/tmp" } } }));
  return dir;
}

const ids = ["aaa11111-0000-0000-0000-000000000001", "bbb22222-0000-0000-0000-000000000002"];
mkdirSync(idxDir, { recursive: true });
const dirs = ids.map(writeSession);

let pass = 0;
const fails = [];
const check = (label, cond, detail) => {
  if (cond) { pass += 1; console.log("✔ " + label); }
  else { fails.push(label); console.log("✖ " + label + " —— " + detail); }
};

// ① 一致态
const s1 = await sessionGuardScan();
check("一致：索引 2 / 磁盘 2 / 孤儿 0",
  s1.counts.indexed === 2 && s1.counts.onDisk === 2 && s1.counts.orphan === 0,
  JSON.stringify(s1.counts));

// ② 删掉一个会话文件 → 孤儿
unlinkSync(join(dirs[0], "session.v4.jsonl.zstd"));
const s2 = await sessionGuardScan();
check("孤儿：索引仍 2 / 磁盘 1 / 孤儿 1",
  s2.counts.indexed === 2 && s2.counts.onDisk === 1 && s2.counts.orphan === 1,
  JSON.stringify(s2.counts));
check("孤儿列表点名到具体会话", JSON.stringify(s2.orphans).includes(ids[0]), JSON.stringify(s2.orphans).slice(0, 200));

// ③ 再删一个索引 → 无索引
unlinkSync(join(idxDir, "session-" + ids[1] + ".json"));
const s3 = await sessionGuardScan();
check("无索引：索引 1 / 磁盘 1 / 无索引 1",
  s3.counts.indexed === 1 && s3.counts.onDisk === 1 && s3.counts.indexless === 1,
  JSON.stringify(s3.counts));

// 收敛：没有 trash 副本时不该声称可还原
check("无可还原副本时 recoverable 为 0", s3.counts.recoverable === 0, String(s3.counts.recoverable));

console.log("");
console.log(fails.length === 0
  ? "会话库扫描判定：" + pass + "/" + pass + " 全过"
  : "会话库扫描判定：" + pass + " 过 / " + fails.length + " 失败 → " + fails.join("; "));
process.exit(fails.length === 0 ? 0 : 1);
