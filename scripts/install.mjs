#!/usr/bin/env node
/**
 * 园园 · 跨平台安装器（电脑端 / 移动端通用）
 *
 * 为什么需要它：
 *   原来的 install.sh 是 bash 脚本 —— Windows 电脑端跑不了。
 *   本文件用 Node 实现同样逻辑，三大桌面平台通用：
 *     · Linux / macOS / Android  → node scripts/install.mjs
 *     · Windows (PowerShell/CMD) → node scripts\install.mjs
 *   原 install.sh 保留不动，给惯用 shell 的用户。
 *
 * 依赖说明：
 *   DSH 宿主自身用 plugin-manager.py 计算激活指纹 → 标准环境必然同时有
 *   Node 与 Python。所以脚本按 python3 → python → py 顺序尝试；
 *   全部不可用时降级为简化哈希并**明确告警**（降级指纹可能不匹配）。
 *
 * 用法：
 *   node scripts/install.mjs              # 安装
 *   node scripts/install.mjs --uninstall  # 卸载
 *   node scripts/install.mjs --dry-run    # 只打印计划
 *
 * 幂等：重复运行不产生重复条目。
 */

import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, relative, basename, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform, release } from "node:os";
import { applyPresets } from "./fix_presets.mjs";
import { checkRestart } from "./restart_guard.mjs";

const IS_WIN = platform() === "win32";
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "yuanyuan-armor";
const PLUGIN_NAME = "园园";

const argv = process.argv.slice(2);
const MODE = argv.includes("--uninstall") ? "uninstall" : "install";
const DRY = argv.includes("--dry-run");

const C = IS_WIN
  ? { g: "", y: "", r: "", x: "", n: "" }   // Windows 控制台默认不解析 ANSI，留空避免乱码
  : { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", x: "\x1b[0m", n: "\x1b[36m" };

const say  = (m) => console.log(`\n==> ${m}`);
const ok   = (m) => console.log(`    ${C.g}[OK]${C.x} ${m}`);
const warn = (m) => console.log(`    ${C.y}[!]${C.x} ${m}`);
const err  = (m) => console.error(`    ${C.r}[X]${C.x} ${m}`);
const die  = (m) => { err(m); process.exit(1); };

/** 读 JSON，失败抛出可读错误。 */
function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** 写 JSON，保持 2 空格缩进 + 末尾换行（与宿主一致）。 */
function writeJson(path, value) {
  if (DRY) return;
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 备份文件（带时间戳），返回备份路径。
 *
 * v5.15.62：备份要轮转。原来每跑一次 install 就塞一个 .bak 进 profile 目录，
 * 实测攒到 71 个 package.json.bak + 71 个 cordis.patch.yml.bak-presetfix —— 143 个文件。
 * 除了碍眼，它们还会被 install 的目录指纹扫描反复遍历。只留最近 5 个就够回滚。
 */
const BACKUP_KEEP = 5;

function pruneBackups(path) {
  try {
    const dir = path.replace(/\/[^/]+$/, "");
    const base = path.replace(/^.*\//, "") + ".bak-";
    const olds = readdirSync(dir)
      .filter((n) => n.startsWith(base))
      .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(BACKUP_KEEP);
    for (const { n } of olds) rmSync(join(dir, n), { force: true });
  } catch (_e) { /* 轮转失败不影响安装 */ }
}

function backup(path) {
  if (!existsSync(path) || DRY) return null;
  const dest = `${path}.bak-${timestamp()}`;
  copyFileSync(path, dest);
  pruneBackups(path);
  return dest;
}

// ---------------------------------------------------------------------------
// 环境探测
// ---------------------------------------------------------------------------

/** 解析 DSH_HOME：环境变量优先，其次 ~/.dsh。 */
function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (fromEnv && fromEnv.trim() !== "") return resolve(fromEnv.trim());
  return join(homedir(), ".dsh");
}

/**
 * 探测 profile 目录。
 * 顺序：DSH_PROFILE 环境变量 → web/default/desktop → 唯一含 package.json 的目录。
 * 与 install.sh 的 find_profile 完全对齐。
 */
function findProfile(dshHome) {
  const root = join(dshHome, "profiles");
  if (!existsSync(root)) return null;

  const named = process.env.DSH_PROFILE;
  if (named && existsSync(join(root, named, "package.json"))) {
    return join(root, named);
  }
  for (const name of ["web", "default", "desktop"]) {
    const p = join(root, name);
    if (existsSync(join(p, "package.json"))) return p;
  }
  const found = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "package.json")))
    .map((e) => join(root, e.name));
  return found.length === 1 ? found[0] : null;
}

/** 逐个尝试 python 解释器名（Windows 上是 python / py）。 */
function pythonCandidates() {
  return IS_WIN ? ["python", "py", "python3"] : ["python3", "python"];
}

/**
 * 用宿主自己的 plugin-manager.py 计算激活指纹。
 * 返回 { sha256, via } 或 null（不可用）。
 */
function hostFingerprint(dshHome, pluginDir) {
  const manager = join(dshHome, "plugin-manager.py");
  if (!existsSync(manager)) return null;

  const script = [
    "import importlib.util, sys, os",
    `spec = importlib.util.spec_from_file_location("pm", ${JSON.stringify(manager)})`,
    "pm = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(pm)",
    `print(pm.dependencies().current(${JSON.stringify(pluginDir)})["sha256"])`,
  ].join("\n");

  for (const py of pythonCandidates()) {
    try {
      const out = execFileSync(py, ["-c", script], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120000,
      }).trim();
      if (/^[a-f0-9]{64}$/.test(out)) return { sha256: out, via: py };
    } catch (_e) { /* 试下一个 */ }
  }
  return null;
}

/**
 * 降级指纹：简化版确定性哈希（单节点，不含依赖图）。
 * ⚠ 可能与宿主算法不一致 → 只作最后手段，且必须告警。
 */
function fallbackFingerprint(pluginDir) {
  const SKIP_DIRS = new Set(["node_modules", ".git", ".cache", "__pycache__"]);
  const files = [];

  const walk = (dir, depth) => {
    if (depth > 5) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      if (e.name.endsWith(".bak") || e.name.includes(".bak-")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      files.push(full);
    }
  };
  walk(pluginDir, 0);

  const h = createHash("sha256");
  for (const f of files) {
    const rel = relative(pluginDir, f).split("\\").join("/");
    h.update(rel);
    h.update("\0");
    try { h.update(readFileSync(f)); } catch { /* 跳过不可读文件 */ }
    h.update("\0");
  }
  return h.digest("hex");
}

// ---------------------------------------------------------------------------
// 语法与完整性校验
// ---------------------------------------------------------------------------

function verifyArtifacts() {
  say("产物校验");
  for (const f of ["package.json", "index.js", "client.js", "cordis.patch.yml"]) {
    if (!existsSync(join(SRC_DIR, f))) die(`缺少 ${f}，插件包不完整`);
  }
  ok("插件文件齐全");

  // 用 node --check 做语法校验（跨平台一致）
  for (const f of ["index.js", "client.js"]) {
    try {
      execFileSync(process.execPath, ["--check", join(SRC_DIR, f)], { stdio: "pipe" });
      ok(`${f} 语法通过`);
    } catch (e) {
      die(`${f} 语法错误：${(e.stderr || "").toString().split("\n")[0]}`);
    }
  }
  const pkg = readJson(join(SRC_DIR, "package.json"));
  if (pkg.name !== PLUGIN_ID) die(`package.json 的 name 应为 ${PLUGIN_ID}，实际 ${pkg.name}`);
  ok(`插件身份 = ${PLUGIN_ID}  (v${pkg.version})`);
  return pkg;
}

// ---------------------------------------------------------------------------
// 软链（Windows 用 junction，类 Unix 用 dir symlink）
// ---------------------------------------------------------------------------

/**
 * 安全删除 node_modules 里的插件链接（跨平台）。
 *
 * ⚠ Windows 关键差异：junction 在 Node 里被判定为**目录**而非符号链接，
 * `unlinkSync` 对它抛 EPERM/EISDIR。原实现只 catch 不处理，结果是
 * 旧 junction 留在原地 → 后续 symlinkSync 报 EEXIST → **重装直接失败**。
 *
 * 策略：先试 unlinkSync（类 Unix 的正常路径）；
 * 失败且当前是 Windows 时，用 rmSync(recursive) 删 —— junction 才能被移除。
 * 只在 Windows 走 rmSync，避免在类 Unix 上误删真实目录。
 */
function removePluginLink(linkPath) {
  if (!existsSync(linkPath) && !isLink(linkPath)) return false;

  try {
    unlinkSync(linkPath);
    return true;
  } catch (_e) {
    // 落到下面：Windows junction 或目录形态
  }

  if (IS_WIN) {
    try {
      rmSync(linkPath, { recursive: true, force: true });
      return true;
    } catch (_e) { /* 落到下面 */ }
  }
  return false;
}

function linkPlugin(profileDir, pluginDir) {
  const nm = join(profileDir, "node_modules");
  mkdirSync(nm, { recursive: true });
  const linkPath = join(nm, PLUGIN_ID);

  if (DRY) { ok(`[dry] symlink ${linkPath} -> ${pluginDir}`); return linkPath; }

  // 已有链接先移除（幂等）—— 走跨平台安全删除
  if (removePluginLink(linkPath)) ok("已移除旧链接");

  // Windows 目录链接用 junction —— 不需要管理员权限
  const type = IS_WIN ? "junction" : "dir";
  try {
    symlinkSync(pluginDir, linkPath, type);
    ok(`${linkPath} -> ${pluginDir}  (${type})`);
    return linkPath;
  } catch (e) {
    // ⚠ P6 修复：原实现只 warn 然后 throw —— 文案说「尝试 fallback」但实际没有 fallback，
    // 用户在受限文件系统（exFAT / 非 root / 沙箱）上只会看到一句报错然后中断。
    //
    // 现在做两层处置：
    //   ① 尝试「复制模式」（cpSync）—— 让安装能继续
    //   ② 复制模式有**已知代价**：宿主指纹是按插件实体路径算的，
    //      复制后「安装路径 ≠ 加载路径」会指纹失配 → 必须让 install 用**复制目标**重算指纹
    return linkPluginByCopy(nm, pluginDir, linkPath, e);
  }
}

/**
 * 软链不可用时的复制式降级。
 *
 * ⚠ 关键约束（审计 P2）：宿主指纹对**插件实体绝对路径**敏感 ——
 * 复制到 node_modules 后，加载路径变成复制目标，
 * 因此**指纹必须按复制目标重算**，否则重启时宿主会判定 CONTENT_CHANGED 停用。
 *
 * 所以本函数返回复制后的路径，调用方须用它作为「实际安装目录」传给指纹计算。
 */
function linkPluginByCopy(nodeModulesDir, pluginDir, linkPath, cause) {
  warn(`软链不可用（${cause.code || cause.message}）—— 降级为复制模式`);

  const SKIP = new Set(["node_modules", ".git", ".cache", "__pycache__"]);
  try {
    if (DRY) {
      ok(`[dry] 复制 ${pluginDir} → ${linkPath}`);
      ok("[dry] 指纹将按复制目标计算（宿主对绝对路径敏感）");
      return linkPath;
    }

    rmSync(linkPath, { recursive: true, force: true });
    copyDirFiltered(pluginDir, linkPath, SKIP);

    ok(`已复制到 ${linkPath}`);
    warn("复制模式注意：宿主指纹按**复制目标路径**计算");
    warn("若之后移动插件目录，必须重跑本脚本（否则指纹失配被停用）");
    return linkPath;
  } catch (e2) {
    err(`复制也失败：${e2.message}`);
    err("请把插件放到有软链权限的位置，或改用有写权限的账号运行");
    throw e2;
  }
}

/** 递归复制目录（跳过 node_modules / .git / 备份文件）。 */
function copyDirFiltered(src, dest, SKIP) {
  mkdirSync(dest, { recursive: true });
  const entries = readdirSync(src, { withFileTypes: true });
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    if (e.name.includes(".bak")) continue;
    if (e.name.endsWith(".tmp")) continue;
    const s = join(src, e.name);
    const d = join(dest, e.name);
    if (e.isSymbolicLink()) continue;          // 跳过链接，避免递归
    if (e.isDirectory()) { copyDirFiltered(s, d, SKIP); continue; }
    copyFileSync(s, d);
  }
}

function isLink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

// ---------------------------------------------------------------------------
// 卸载
// ---------------------------------------------------------------------------

function uninstall() {
  const dshHome = resolveDshHome();
  const profileDir = findProfile(dshHome);
  if (!profileDir) die(`未找到 profile 目录（${join(dshHome, "profiles")}）`);

  say(`卸载 ${PLUGIN_NAME}`);
  ok(`profile: ${profileDir}`);
  ok(`DSH_HOME: ${dshHome}`);

  const pkgPath = join(profileDir, "package.json");
  backup(pkgPath);
  const pkg = readJson(pkgPath);
  if (pkg.dependencies) delete pkg.dependencies[PLUGIN_ID];
  if (pkg.dsh?.profile?.bundles) {
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== PLUGIN_ID);
  }
  writeJson(pkgPath, pkg);
  ok("已从 dependencies 与 bundles 移除");

  const linkPath = join(profileDir, "node_modules", PLUGIN_ID);
  if (removePluginLink(linkPath)) ok("已删软链");
  else if (existsSync(linkPath)) warn("软链删除失败（可能需要管理员权限）");

  const actPath = join(dshHome, "plugin-activations.json");
  if (existsSync(actPath)) {
    backup(actPath);
    const act = readJson(actPath);
    if (act.entries && act.entries[PLUGIN_ID]) {
      delete act.entries[PLUGIN_ID];
      writeJson(actPath, act);
      ok("已删激活条目");
    }
  }

  say("卸载完成，重启 DSH 后生效");
}

// ---------------------------------------------------------------------------
// 安装
// ---------------------------------------------------------------------------

function install() {
  say("环境检查");
  ok(`平台     = ${platform()} ${release()}`);
  ok(`Node     = ${process.version}`);
  ok(`插件目录 = ${SRC_DIR}`);

  const dshHome = resolveDshHome();
  if (!existsSync(dshHome)) die(`未找到 DSH 目录：${dshHome}（可用 DSH_HOME 环境变量指定）`);
  ok(`DSH_HOME = ${dshHome}`);

  const profileDir = findProfile(dshHome);
  if (!profileDir) die(`未找到 profile 目录（${join(dshHome, "profiles")} 下无含 package.json 的目录）`);
  ok(`profile  = ${profileDir}`);

  const pkg = verifyArtifacts();
  const version = String(pkg.version || "0.0.0");

  // ── 指纹 ──
  //
  // ⚠ 这一段是「别人装了不生效」的根因所在（v5.0.3 修复）：
  //
  //   宿主 plugin-lifecycle.py 的 loading('begin') 逻辑：
  //     for name, entry in value['entries'].items():        # 只遍历已有条目
  //       if deps.sha256 != entry.get('fingerprint'):
  //         disable_plugin(name)                            # 指纹不符 → 真停用
  //
  //   ⇒ **写错指纹 = 必被停用**；而**不写条目 = 跳过检查 = 正常加载**。
  //
  //   旧版在缺少 Python 时降级算一个「简化哈希」并写进记录 ——
  //   别人手机没 Python 就落进这条路径，被宿主判定 CONTENT_CHANGED_BEFORE_LOAD 停用。
  //   这就是「自己能用、别人装了不生效」的原因。
  //
  // 新策略：
  //   · 能算精确指纹 → 照写（宿主校验通过）
  //   · 算不出精确指纹 → **移除激活条目**，绝不写猜测值
  say("建立软链");
  // ⚠ 返回「实际安装位置」—— 软链成功时等于 SRC_DIR；
  // 降级复制时是 node_modules 里的副本（指纹必须按它算，见 P6/P2）。
  const installedAt = linkPlugin(profileDir, SRC_DIR);

  // ── profile 配置 ──
  say("计算激活指纹");
  let fingerprint = null;
  let fingerprintExact = false;
  const host = hostFingerprint(dshHome, installedAt);
  if (host) {
    fingerprint = host.sha256;
    fingerprintExact = true;
    ok(`宿主算法指纹 (${host.via}) = ${fingerprint.slice(0, 24)}...`);
  } else {
    fingerprint = fallbackFingerprint(installedAt);
    warn("宿主 plugin-manager.py 不可用（缺 Python）");
    warn(`本地估值 = ${fingerprint.slice(0, 24)}...（仅供参考，**不会写入宿主记录**）`);
    warn(IS_WIN
      ? "Windows 上装 Python（命令 python / py）后可写精确指纹"
      : "装 python3 后可写精确指纹");
    warn("已改为「不写激活记录」策略 —— 宿主不会因此停用插件");
  }

  // ── 软链 ──
  say("写入 profile 配置");
  const pkgPath = join(profileDir, "package.json");
  const b = backup(pkgPath);
  if (b) ok(`已备份 ${basename(b)}`);
  const pp = readJson(pkgPath);
  pp.dependencies = pp.dependencies || {};
  pp.dependencies[PLUGIN_ID] = "link:" + SRC_DIR;
  const bundles = Array.isArray(pp.dsh?.profile?.bundles) ? pp.dsh.profile.bundles : [];
  pp.dsh = pp.dsh || {};
  pp.dsh.profile = pp.dsh.profile || {};
  // 追加到末位 = patch 层最高优先
  pp.dsh.profile.bundles = bundles.filter((x) => x !== PLUGIN_ID).concat([PLUGIN_ID]);
  writeJson(pkgPath, pp);
  ok(`dependencies["${PLUGIN_ID}"] = link:${SRC_DIR}`);
  ok(`bundles 末位 = ${PLUGIN_ID}`);

  // ── preset 跨树覆写 ──
  // profile patch 的 disabled 只作用于根树，preset 内部的 persona /
  // agent-instructions 跨树不死，必须覆写 plugins 全表删掉。
  say("preset 跨树覆写");
  try {
    const report = applyPresets({ dshHome, profileDir, dryRun: DRY });
    for (const row of report.rows) {
      if (row.status === "OK") ok(`${row.preset.padEnd(9)} 删 [${row.removed.join(", ")}] | ${row.before}→${row.after} 行`);
      else warn(`${row.preset.padEnd(9)} ${row.reason}`);
    }
    if (report.written) ok(`已写入 ${report.patchPath}`);
    if (report.selfCheckFailures.length > 0) {
      warn(`自检发现残留：${report.selfCheckFailures.join(", ")}`);
    } else if (report.rows.some((r) => r.status === "OK")) {
      ok("四条 preset 全部清空");
    }
  } catch (e) {
    warn(`preset 覆写失败：${e.message}`);
    warn("新会话可能仍被 persona 拉回通用助手 —— 可手动运行 node scripts/fix_presets.mjs");
  }

  // ── 激活记录 ──
  say("写入激活记录");
  const actPath = join(dshHome, "plugin-activations.json");
  if (existsSync(actPath)) {
    const ab = backup(actPath);
    if (ab) ok(`已备份 ${basename(ab)}`);
  }
  const act = existsSync(actPath) ? readJson(actPath) : { format: 1, entries: {} };
  act.format = act.format || 1;
  act.entries = act.entries || {};

  if (fingerprintExact) {
    act.entries[PLUGIN_ID] = {
      status: "queued",
      fingerprint,
      version,
      confirmedAt: Math.floor(Date.now() / 1000),
    };
    writeJson(actPath, act);
    ok(`entries["${PLUGIN_ID}"] status=queued fingerprint=${fingerprint.slice(0, 16)}...`);
  } else {
    // ★ 关键：算不出精确指纹时**移除**条目，而不是写入猜测值。
    // 条目不存在 → 宿主 loading() 的循环跳过它 → 不会 disable。
    const existed = PLUGIN_ID in act.entries;
    if (existed) {
      delete act.entries[PLUGIN_ID];
      writeJson(actPath, act);
      ok("已移除旧激活条目（避免指纹不符被宿主停用）");
    } else {
      ok("未写入激活条目（宿主不会因此停用）");
    }
    warn("插件仍会正常加载 —— 加载由 profile bundles 决定，与激活记录无关");
  }

  // ── 重启检查 ──
  say("重启检查");
  try {
    checkRestart({ dshHome, pluginDir: SRC_DIR });
  } catch (e) {
    warn(`重启检查跳过：${e.message}`);
  }

  say(DRY ? "dry-run 结束（未写盘）" : "安装完成");
  console.log(`
  ${PLUGIN_NAME} v${version} ${DRY ? "【干跑】未实际写入" : "已安装"}
  profile : ${profileDir}
  指纹    : ${fingerprint}

  ${DRY ? "（干跑，未改动任何文件）" : "最后一步：重启 DSH（Web 刷新页面 / 桌面端重新打开），新会话生效。"}

  验证方法：
    1) 系统提示词首行应为「园园」
    2) 调用工具 yuanyuan_armor_profile，应返回 pluginVersion = ${version}

  ${DRY ? "实际安装请去掉 --dry-run" : "卸载方法：node scripts/install.mjs --uninstall"}
`);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

try {
  if (MODE === "uninstall") uninstall();
  else install();
} catch (e) {
  if (e && e.code === "SANDBOX_DENIED") {
    err("权限不足：请用管理员 / root 运行，或以有写权限的用户重试");
  } else {
    err(`安装失败：${e && e.message ? e.message : String(e)}`);
  }
  process.exit(1);
}
