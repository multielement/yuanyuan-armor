#!/usr/bin/env node
/**
 * 会话库写操作：drop-index 与 purge
 *
 * 沙箱里跑。验的是两件最容易出人命的事：
 *   ① drop-index 只丢「确定救不回来」的孤儿索引，有 trash 副本的必须先 restore
 *   ② purge 默认预演、keep 必须真实存在 —— 手滑传错 id 不能等于「清空整个库」
 *
 * 用法：DSH_HOME=/tmp/sg-test3 node scripts/test_session_guard_purge.mjs
 */
import { mkdirSync, writeFileSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { sessionGuardScan, sessionGuardDropIndex, sessionGuardPurge } from "../index.js";

const HOME = process.env.DSH_HOME;
if (!HOME || !HOME.startsWith("/tmp/")) {
  console.error("✖ 必须在临时 DSH_HOME 下运行");
  process.exit(2);
}

const idxDir = join(HOME, "storages", "session_projcache", "sessions");
const sessRoot = join(HOME, "sessions", "proj-c");
mkdirSync(idxDir, { recursive: true });

const A = "session-keep1111-0000-0000-0000-00000000000a";
const B = "session-drop2222-0000-0000-0000-00000000000b";
const C = "session-orph3333-0000-0000-0000-00000000000c";

function makeSession(id) {
  const dir = join(sessRoot, id);
  mkdirSync(dir, { recursive: true });
  const buf = zstdCompressSync(Buffer.from(JSON.stringify({ type: "header", id }) + "\n", "utf8"));
  writeFileSync(join(dir, "session.v4.jsonl.zstd"), buf);
  writeFileSync(join(idxDir, id + ".json"), JSON.stringify({ version: 1, record: { identity: { cwd: "/tmp/proj-c" } } }));
  return dir;
}

const dirA = makeSession(A);
const dirB = makeSession(B);
const dirC = makeSession(C);
// C：删掉会话文件且不留 trash → 不可还原孤儿
unlinkSync(join(dirC, "session.v4.jsonl.zstd"));

let pass = 0;
const fails = [];
const check = (label, cond, detail) => {
  if (cond) { pass += 1; console.log("✔ " + label); }
  else { fails.push(label); console.log("✖ " + label + " —— " + detail); }
};

// ① drop-index 应该只动 C
const d1 = await sessionGuardDropIndex({});
check("drop-index 丢掉 1 个", d1.ok === true && Array.isArray(d1.dropped) && d1.dropped.length === 1,
  JSON.stringify(d1).slice(0, 240));
check("丢掉的就是不可还原的那个", JSON.stringify(d1.dropped || []).includes(C), JSON.stringify(d1.dropped || []).slice(0, 200));
check("索引被改名成 .orphan-*.bak", readdirSync(idxDir).some((n) => n.includes(".orphan-") && n.endsWith(".bak")), readdirSync(idxDir).join(","));
check("索引目录只剩 A 和 B", readdirSync(idxDir).filter((n) => n.endsWith(".json")).length === 2, readdirSync(idxDir).join(","));

const s1 = await sessionGuardScan();
check("drop 之后没有孤儿了", s1.counts.orphan === 0, JSON.stringify(s1.counts));

// ② drop-index 遇到可还原的要拒绝
const d2 = await sessionGuardDropIndex({ sessionId: A });
check("对非孤儿 drop-index 被跳过", d2.ok === true && (d2.skipped || []).length === 1, JSON.stringify(d2).slice(0, 200));

// ③ purge 无 keep → 拒绝
// 注意：宿主可能已经设了 $DSH_SESSION_ID（当前会话），它会作为 keep 兜底，
// 所以要先摘掉它才能测到真正的 no-keep 分支。
const savedSessionId = process.env.DSH_SESSION_ID;
delete process.env.DSH_SESSION_ID;
const p1 = await sessionGuardPurge({});
if (savedSessionId !== undefined) process.env.DSH_SESSION_ID = savedSessionId;
check("purge 无 keep 被拒（no-keep）", p1.ok === false && p1.reason === "no-keep", JSON.stringify(p1).slice(0, 200));

// ④ purge 错 keep → 拒绝
const p2 = await sessionGuardPurge({ sessionId: "session-typo9999" });
check("purge keep 不存在被拒", p2.ok === false && String(p2.reason).includes("keep"), JSON.stringify(p2).slice(0, 200));

// ⑤ purge 预演：只报不删
const p3 = await sessionGuardPurge({ sessionId: A });
check("purge 默认预演", p3.ok === true && (p3.dryRun === true || p3.dryRunApplied === true), JSON.stringify(p3).slice(0, 240));
check("预演之后 B 还在", existsSync(join(dirB, "session.v4.jsonl.zstd")), "预演把 B 删了");

// ⑥ purge 真删：保留 A，删掉 B
const p4 = await sessionGuardPurge({ sessionId: A, dryRun: false });
check("purge 真删执行成功", p4.ok === true && p4.dryRun !== true, JSON.stringify(p4).slice(0, 240));
check("keep 的 A 仍在", existsSync(join(dirA, "session.v4.jsonl.zstd")), "keep 的会话被删了");
check("非 keep 的 B 被清掉", !existsSync(join(dirB, "session.v4.jsonl.zstd")), "B 没被删");

console.log("");
console.log(fails.length === 0
  ? "会话库 drop/purge：" + pass + "/" + pass + " 全过"
  : "会话库 drop/purge：" + pass + " 过 / " + fails.length + " 失败 → " + fails.join("; "));
process.exit(fails.length === 0 ? 0 : 1);
