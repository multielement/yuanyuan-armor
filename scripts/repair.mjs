#!/usr/bin/env node
/**
 * 园园 · 一键修复（repair）
 *
 * 用途：插件「之前能用、现在不生效」时，一条命令修回可用状态。
 *
 * 覆盖的失效路径（来自审计 D 的实证）：
 *   P1 指纹对插件目录里**任意文件**敏感 —— 留个 .DS_Store / .bak 就变
 *   P2 指纹对插件实体**绝对路径**敏感 —— 复制 / 移动目录后失配
 *   P3 未确认加载窗口 —— 宿主在 complete 前被杀 → 下次启动判 unconfirmed 停用
 *   P4 加载失败即停用 —— 插件抛异常 → LOADER_OR_BROWSER_FAILED
 *   P5 safe-mode 残留 —— 恢复链缺陷导致插件回不来
 *
 * 修复动作（按顺序）：
 *   1. 重跑安装（重建软链 + 重写 bundles/dependencies + 重算指纹）
 *   2. 清理插件目录里的「非必要文件」（.DS_Store / 备份 / 临时文件）
 *   3. 清 safe-mode 残留（marker + 记录）
 *   4. 重做 preset 覆写
 *   5. 复检并给出「还需重启」提示
 *
 * 用法：
 *   node scripts/repair.mjs             # 执行
 *   node scripts/repair.mjs --dry-run   # 只看会做什么
 *   node scripts/repair.mjs --yes       # 跳过确认（脚本化调用）
 */

import { existsSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync, copyFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform } from "node:os";
import { createInterface } from "node:readline";

const IS_WIN = platform() === "win32";
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "yuanyuan-armor";

const ARGS = process.argv.slice(2);
const DRY = ARGS.includes("--dry-run");
const YES = ARGS.includes("--yes");

const C = IS_WIN ? { g: "", y: "", r: "", x: "", b: "" }
  : { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", x: "\x1b[0m", b: "\x1b[36m" };
const say = (m) => console.log(`\n${C.b}==> ${m}${C.x}`);
const ok = (m) => console.log(`    ${C.g}[OK]${C.x} ${m}`);
const warn = (m) => console.log(`    ${C.y}[!]${C.x} ${m}`);
const err = (m) => console.error(`    ${C.r}[X]${C.x} ${m}`);

/**
 * 「操作系统垃圾」模式 —— 只有这些会被**自动删除**。
 *
 * ⚠ v5.0.5 修 D03（P0 数据安全）：
 *   原来把 `.log` / `.tmp` / `.bak` / `.swp` / `~` 也算进来自动删 ——
 *   实测把用户自己的 `work.log`、`设计稿.tmp`、`README.bak`、`page.swp` 全删了。
 *   这些扩展名在用户眼里**完全可能是重要文件**。
 *
 *   现在分两类：
 *     · OS_GARBAGE —— 操作系统/编辑器自动生成、删了绝对无害 → 自动删
 *     · USER_SUSPECT —— 可能有用 → 只列清单，要用户加 --force-junk 才动
 */
const OS_GARBAGE = [
  /^\.DS_Store$/i,           // macOS Finder
  /^\._/,                     // macOS 资源分叉
  /^Thumbs\.db$/i,            // Windows 缩略图缓存
  /^desktop\.ini$/i,          // Windows 文件夹配置
];

/** 可能有用、不自动删的文件（只提示）。 */
const USER_SUSPECT = [
  /\.bak(-\d{8}-\d{6})?$/i,
  /~$/,
  /\.tmp$/i,
  /\.swp$/i,
  /\.log$/i,
];

function isOsGarbage(name) {
  return OS_GARBAGE.some((re) => re.test(name));
}

function isUserSuspect(name) {
  return USER_SUSPECT.some((re) => re.test(name));
}

/** 扫描插件目录，返回 { garbage, suspect } 两类。 */
function scanJunk(dir, acc, depth = 0) {
  const out = acc || { garbage: [], suspect: [] };
  if (depth > 4) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) { scanJunk(full, out, depth + 1); continue; }
    if (isOsGarbage(e.name)) { out.garbage.push(full); continue; }
    if (isUserSuspect(e.name)) out.suspect.push(full);
  }
  return out;
}

function dshHomeOf() {
  const fromEnv = process.env.DSH_HOME;
  return fromEnv && fromEnv.trim() !== "" ? resolve(fromEnv.trim()) : join(homedir(), ".dsh");
}

function findProfile(dshHome) {
  const root = join(dshHome, "profiles");
  if (!existsSync(root)) return null;
  const named = process.env.DSH_PROFILE;
  if (named && existsSync(join(root, named, "package.json"))) return join(root, named);
  for (const n of ["web", "default", "desktop"]) {
    if (existsSync(join(root, n, "package.json"))) return join(root, n);
  }
  const found = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "package.json")))
    .map((e) => join(root, e.name));
  return found.length === 1 ? found[0] : null;
}

async function confirm(question) {
  if (YES || DRY) return true;
  if (!process.stdin.isTTY) return true;   // 非交互环境直接继续
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((r) => rl.question(`${question} [y/N] `, r));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

console.log(`${C.b}╔═══════════════════════════════════════════════════════════════╗${C.x}`);
console.log(`${C.b}║  园园 · 一键修复                                        ║${C.x}`);
console.log(`${C.b}╚═══════════════════════════════════════════════════════════════╝${C.x}`);

const dshHome = dshHomeOf();
const profileDir = findProfile(dshHome);
if (!profileDir) {
  err(`未找到 profile 目录（${join(dshHome, "profiles")}）`);
  process.exit(1);
}

say("环境");
ok(`DSH_HOME = ${dshHome}`);
ok(`profile  = ${profileDir}`);
if (DRY) warn("干跑模式：不会修改任何文件");

// 动手前确认（危险操作：会删文件、改配置）
if (!DRY && !YES) {
  const go = await confirm("将清理非必要文件、重跑安装、重做 preset 覆写。继续？");
  if (!go) {
    warn("已取消，未做任何修改");
    process.exit(0);
  }
}

// ── 1. 清理非必要文件（P1）──
say("步骤 1/5：清理插件目录的操作系统垃圾（修 P1 指纹污染）");
/*
 * ⚠ v5.0.5 修 D03（P0）：只有 OS_GARBAGE 会被自动删。
 * 用户文件（.log/.tmp/.bak/.swp/~）只列清单 —— 它们很可能是重要文件。
 */
const { garbage, suspect } = scanJunk(SRC_DIR);
const rel = (f) => f.replace(SRC_DIR + (IS_WIN ? "\\" : "/"), "");

if (garbage.length === 0) {
  ok("未发现操作系统垃圾（.DS_Store / Thumbs.db / desktop.ini）");
} else {
  warn(`发现 ${garbage.length} 个操作系统垃圾文件 —— 它们会改变宿主指纹`);
  for (const f of garbage.slice(0, 10)) console.log(`      ${rel(f)}`);
  if (garbage.length > 10) console.log(`      … 还有 ${garbage.length - 10} 个`);
  if (!DRY) {
    let removed = 0;
    for (const f of garbage) {
      try { rmSync(f, { force: true }); removed += 1; } catch { /* 忽略 */ }
    }
    ok(`已清理 ${removed}/${garbage.length} 个`);
  } else {
    ok("[dry] 将清理这些文件");
  }
}

if (suspect.length > 0) {
  warn(`另有 ${suspect.length} 个「可能是你自己的文件」，**不会自动删**：`);
  for (const f of suspect.slice(0, 10)) console.log(`      ${rel(f)}`);
  if (suspect.length > 10) console.log(`      … 还有 ${suspect.length - 10} 个`);
  console.log(`      ${C.b}→ 如果确认是垃圾，删掉后重跑；否则保留（它们确实会改指纹）${C.x}`);
}

// ── 2. 清 safe-mode 残留（P5）──
say("步骤 2/5：检查 safe-mode 残留（修 P5）");
const safeStatePath = join(dshHome, "plugin-safe-mode.json");
const markerCandidates = [
  join(dshHome, "DSHA_SAFE_MODE"),
  join(profileDir, "DSHA_SAFE_MODE"),
];
let safeFound = false;
if (existsSync(safeStatePath)) {
  safeFound = true;
  try {
    const st = JSON.parse(readFileSync(safeStatePath, "utf8"));
    warn(`存在 safe-mode 记录：active=${st.active} names=${(st.names || []).length} 个`);
    if (!DRY) {
      copyFileSync(safeStatePath, `${safeStatePath}.bak-repair`);
      // 只把本插件从 names 里移除，保留其它插件记录
      const names = (st.names || []).filter((n) => n !== PLUGIN_ID);
      writeFileSync(safeStatePath, JSON.stringify({ ...st, names }, null, 2) + "\n");
      ok(`已把 ${PLUGIN_ID} 从 safe-mode names 移除（其它插件保留）`);
    }
  } catch (e) {
    warn(`记录解析失败：${e.message}`);
  }
}
for (const m of markerCandidates) {
  if (existsSync(m)) {
    safeFound = true;
    if (!DRY) { try { rmSync(m, { force: true }); ok(`已删 marker ${m}`); } catch { /* 忽略 */ } }
    else ok(`[dry] 将删 marker ${m}`);
  }
}
if (!safeFound) ok("无 safe-mode 残留");

// ── 3. 重跑安装（P2/P3/P4 的统一解药）──
say("步骤 3/5：重跑安装（重建软链 + 重写配置 + 重算指纹）");
if (DRY) {
  ok("[dry] 将执行 node scripts/install.mjs");
} else {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [join(SRC_DIR, "scripts", "install.mjs")], {
    stdio: "inherit",
    env: { ...process.env, DSH_HOME: dshHome, DSH_PROFILE: basename(profileDir) },
  });
  if (r.status === 0) {
    ok("安装脚本执行完成");
  } else {
    /* ⚠ v5.0.5 修 D07：原来只 warn 就继续，最后还 exit 0 —— 对调用方报成功。
     * 安装是后续步骤的前提，失败必须立刻停下并让退出码非零。 */
    err(`安装失败（退出码 ${r.status}）—— 已中止，后续步骤不再执行`);
    process.exitCode = 1;
    const { exit } = process;
    if (typeof exit === "function") exit(1);
  }
}

// ── 4. 重做 preset 覆写 ──
say("步骤 4/5：重做 preset 跨树覆写");
if (DRY) {
  ok("[dry] 将执行 node scripts/fix_presets.mjs");
} else {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [join(SRC_DIR, "scripts", "fix_presets.mjs")], {
    stdio: "inherit",
    env: { ...process.env, DSH_HOME: dshHome, DSH_PROFILE: basename(profileDir) },
  });
  if (r.status === 0) ok("preset 覆写完成");
  else warn(`fix_presets 退出码 ${r.status}`);
}

// ── 5. 复检 ──
say("步骤 5/5：复检");
const patchPath = join(profileDir, "cordis.patch.yml");
if (existsSync(patchPath)) {
  const src = readFileSync(patchPath, "utf8");
  // ⚠ v5.0.5 修 D04：锚点要带 `- id: ` 前缀，否则只查字符串存在是假绿。
  if (src.includes("- id: preset-cordis") && src.includes("- id: preset-standard")) {
    ok("preset 覆写在位");
  }
  else warn("preset 覆写仍缺失 —— 手动跑 node scripts/fix_presets.mjs 看报错");
}

const pkgPath = join(profileDir, "package.json");
if (existsSync(pkgPath)) {
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const inBundles = (pkg.dsh?.profile?.bundles || []).includes(PLUGIN_ID);
    const inDeps = Boolean(pkg.dependencies?.[PLUGIN_ID]);
    if (inBundles && inDeps) ok("profile 配置完整（dependencies + bundles）");
    else warn(`profile 配置不完整：bundles=${inBundles} dependencies=${inDeps}`);
  } catch (e) { warn(`profile/package.json 解析失败：${e.message}`); }
}

const linkPath = join(profileDir, "node_modules", PLUGIN_ID);
if (existsSync(linkPath)) ok("node_modules 链接存在");
else warn("node_modules 链接缺失 —— 重跑 install.mjs");

console.log();
console.log("═".repeat(64));
if (DRY) {
  console.log(`  ${C.y}干跑结束 —— 未修改任何文件${C.x}`);
  console.log(`  去掉 --dry-run 实际执行`);
} else {
  console.log(`  ${C.g}修复流程结束${C.x}`);
  console.log();
  console.log(`  ${C.y}★ 必须完全重启 DSH${C.x}`);
  console.log(`     · 手机端：完全退出 App 再打开（只刷新页面无效 —— 进程没换）`);
  console.log(`     · Web 端：重启 dsh 进程，不是刷新浏览器`);
  console.log(`     · 桌面端：关闭后重新打开`);
  console.log();
  console.log(`  验证：开新会话，首行应出现「园园」`);
}
console.log("═".repeat(64));
console.log();
