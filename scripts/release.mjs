#!/usr/bin/env node
/**
 * 发版一条龙：验收 → 同步指纹 → 打包 → 解包复验
 *
 * 为什么要有这个：51 个版本全是手敲命令跑下来的，漏过一次热重载、漏过一次
 * EXPECTED_VERSION，也漏过一次 dsh.version。凡是有一步靠记性，早晚会漏。
 *
 * 用法：
 *   node scripts/release.mjs --dry     只跑到复验为止，不落包
 *   node scripts/release.mjs           全流程，默认输出到 /sdcard/Download/DSHA
 *   node scripts/release.mjs --out DIR 指定输出目录
 *   node scripts/release.mjs --keep 3   打包后只保留最近 3 个包（默认 3，防目录越堆越乱）
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ARGS = process.argv.slice(2);
const DRY = ARGS.includes("--dry");
const kIdx = ARGS.indexOf("--keep");
const KEEP = kIdx >= 0 ? Math.max(1, Number(ARGS[kIdx + 1]) || 3) : 3;
const outIdx = ARGS.indexOf("--out");
const OUT_DIR = outIdx >= 0 && ARGS[outIdx + 1]
  ? ARGS[outIdx + 1]
  : (existsSync("/sdcard/Download/DSHA") ? "/sdcard/Download/DSHA/DSHA/plugins/yuanyuan-armor/releases" : join(ROOT, "dist"));

const step = (name) => console.log(`\n▶ ${name}`);
const fail = (msg) => { console.error(`\n✖ ${msg}`); process.exit(1); };

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "inherit", ...opts });
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} 失败（exit ${r.status}）`);
  return r;
}

// ── 1. 语法 ──────────────────────────────────────────────
step("语法检查");
sh(process.execPath, ["--check", "index.js"]);
sh(process.execPath, ["--check", "client.js"]);

// ── 2. 全量验收 ──────────────────────────────────────────
step("全量验收（15 个套件）");
sh(process.execPath, ["scripts/run_all_tests.mjs"]);

// ── 3. 同步宿主指纹 ──────────────────────────────────────
step("同步宿主指纹");
const inst = spawnSync(process.execPath, ["scripts/install.mjs"], { cwd: ROOT, encoding: "utf8" });
if (inst.status !== 0) fail("install 失败：\n" + (inst.stdout || "") + (inst.stderr || ""));
const fp = String(inst.stdout || "").split("\n").filter((l) => l.includes("已安装")).slice(-1)[0] || "";
console.log("  " + fp.trim());

// ── 4. 读版本与 true 状态 ────────────────────────────────
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const version = pkg.version;
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/T/, "-").slice(0, 15).replace(/\.\d+$/, "");
const name = `yuanyuan-armor-${version}-${stamp}.tar.gz`;
const outFile = join(OUT_DIR, name);

if (DRY) {
  step("dry-run 结束");
  console.log(`  版本 ${version}，将打包为 ${name}`);
  console.log("  未写入任何文件。去掉 --dry 即执行完整发版。");
  process.exit(0);
}

// ── 5. 打包 ──────────────────────────────────────────────
step("打包");
mkdirSync(OUT_DIR, { recursive: true });
sh("tar", [
  "--exclude=yuanyuan-armor/node_modules",
  "--exclude=yuanyuan-armor/.git",
  "--exclude=yuanyuan-armor/*.bak*",
  // 教程第 6 章红线 7：过期依赖快照会让安装器第一关就拒。
  // 零依赖插件根本不需要这个文件 —— 直接排除。
  "--exclude=yuanyuan-armor/.dsha-dependencies.json",
  "--exclude=yuanyuan-armor/.bak-*",
  // 一次性迁移脚本（patch_v5.17_*）：已执行完，源码里留着可追溯，但不进发布包。
  "--exclude=yuanyuan-armor/scripts/patch_*",
  "-czf", outFile, "yuanyuan-armor",
], { cwd: dirname(ROOT) });

const buf = readFileSync(outFile);
const sha = createHash("sha256").update(buf).digest("hex");
console.log(`  ${outFile}  ${(buf.length / 1024).toFixed(0)}K`);
console.log(`  sha256 ${sha}`);

// ── 6. 解包复验 ──────────────────────────────────────────
step("解包复验");
const tmp = join(tmpdir(), "armor-release-" + Date.now());
mkdirSync(tmp, { recursive: true });
try {
  sh("tar", ["-xzf", outFile, "-C", tmp]);
  const inner = join(tmp, "yuanyuan-armor");
  const ver = spawnSync(process.execPath, ["-e", `process.stdout.write(require(${JSON.stringify(join(inner, "package.json"))}).version)`], { encoding: "utf8" });
  if (String(ver.stdout).trim() !== version) fail(`包内版本 ${ver.stdout} ≠ 期望 ${version}`);
  const v = spawnSync(process.execPath, ["scripts/verify_plugin.mjs"], { cwd: inner, encoding: "utf8" });
  const pass = (String(v.stdout).match(/✔/g) || []).length;
  if (v.status !== 0) fail(`包内 verify 失败：\n${v.stdout}\n${v.stderr}`);
  console.log(`  包内版本 ${version}，verify ${pass} 条断言全过`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ── 7. 清理旧包 ──────────────────────────────────────────
step(`清理旧包（保留最近 ${KEEP} 个）`);
try {
  const bags = readdirSync(OUT_DIR)
    .filter((n) => /^yuanyuan-armor-.*\.tar\.gz$/.test(n))
    .map((n) => ({ n, t: statSync(join(OUT_DIR, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  const drop = bags.slice(KEEP);
  for (const { n } of drop) {
    rmSync(join(OUT_DIR, n), { force: true });
    rmSync(join(OUT_DIR, n + ".sha256"), { force: true });
  }
  console.log(`  现有 ${bags.length} 个 → 删除 ${drop.length} 个 → 保留 ${Math.min(bags.length, KEEP)} 个`);
} catch (e) {
  console.log(`  ⚠ 清理跳过：${e && e.message ? e.message : e}`);
}

// ── 8. 收尾清单 ──────────────────────────────────────────
step("发版完成");
console.log(`  版本   ${version}`);
console.log(`  产物   ${outFile}`);
console.log(`  sha256 ${sha}`);
console.log("");
console.log("  最后一步（必须做，否则运行态还是旧代码）：");
console.log("    plugin_manager(action=set_plugin, target=\"include:yuanyuan-armor\", enabled=false)");
console.log("    plugin_manager(action=set_plugin, target=\"include:yuanyuan-armor\", enabled=true)");
console.log("    npm run doctor   → 三段齐绿才算到位");
