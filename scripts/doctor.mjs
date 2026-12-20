#!/usr/bin/env node
/**
 * 园园 · 环境诊断（doctor）
 *
 * 用途：一条命令查清「插件为什么不生效」。
 * 电脑端（Windows / macOS / Linux）与移动端通用。
 *
 * 用法：
 *   node scripts/doctor.mjs
 *   node scripts/doctor.mjs --json     # 机器可读输出
 *
 * 退出码：0 = 全部通过；1 = 有失败项
 */

import { existsSync, lstatSync, readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform, release, arch, totalmem } from "node:os";
import { execFileSync } from "node:child_process";

const IS_WIN = platform() === "win32";
const IS_MAC = platform() === "darwin";
const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ID = "yuanyuan-armor";

const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes("--json");

const C = JSON_OUT
  ? { g: "", y: "", r: "", x: "", b: "" }
  : (IS_WIN
      ? { g: "", y: "", r: "", x: "", b: "" }
      : { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", x: "\x1b[0m", b: "\x1b[36m" });

const results = [];
const add = (level, title, detail, hint) => {
  results.push({ level, title, detail, hint });
  if (JSON_OUT) return;
  const icon = level === "ok" ? `${C.g}✅${C.x}` : level === "warn" ? `${C.y}⚠${C.x}` : `${C.r}❌${C.x}`;
  console.log(`  ${icon} ${title}`);
  if (detail) console.log(`      ${detail}`);
  if (hint) console.log(`      ${C.b}→ ${hint}${C.x}`);
};

// ---------------------------------------------------------------------------
// 1. 运行环境
// ---------------------------------------------------------------------------

function checkEnv() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  add(
    nodeMajor >= 18 ? "ok" : "fail",
    `Node ${process.version} (${platform()} ${arch()})`,
    `内存 ${(totalmem() / 1024 / 1024 / 1024).toFixed(1)} GB`,
    nodeMajor >= 18 ? undefined : "需要 Node 18+，请升级 Node",
  );

  add("ok", `系统 ${platform()} ${release()}`,
    IS_WIN ? "Windows 电脑端" : IS_MAC ? "macOS 电脑端" : "Linux / 移动端");
}

// ---------------------------------------------------------------------------
// 2. DSH 安装定位
// ---------------------------------------------------------------------------

function checkDshHome() {
  const fromEnv = process.env.DSH_HOME;
  const dshHome = fromEnv && fromEnv.trim() !== "" ? resolve(fromEnv.trim()) : join(homedir(), ".dsh");

  if (!existsSync(dshHome)) {
    add("fail", "DSH 目录不存在", `查找路径：${dshHome}`,
      "确认已安装 DeepSeek Harness；若装在别处，设 DSH_HOME 环境变量后重跑");
    return null;
  }
  add("ok", "DSH 目录", dshHome, fromEnv ? "（来自 DSH_HOME 环境变量）" : undefined);
  return dshHome;
}

function checkProfile(dshHome) {
  const root = join(dshHome, "profiles");
  if (!existsSync(root)) {
    add("fail", "profiles 目录不存在", root, "DSH 可能未初始化，先启动一次 DSH");
    return null;
  }

  const named = process.env.DSH_PROFILE;
  let picked = null;
  if (named && existsSync(join(root, named, "package.json"))) picked = join(root, named);
  if (!picked) {
    for (const n of ["web", "default", "desktop"]) {
      if (existsSync(join(root, n, "package.json"))) { picked = join(root, n); break; }
    }
  }
  if (!picked) {
    const found = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(root, e.name, "package.json")))
      .map((e) => join(root, e.name));
    if (found.length === 1) picked = found[0];
    else if (found.length > 1) {
      add("warn", "多个 profile，无法自动选定", found.map((f) => basename(f)).join(", "),
        "设 DSH_PROFILE 指定，例如：DSH_PROFILE=web node scripts/doctor.mjs");
      picked = found[0];
    }
  }

  if (!picked) {
    add("fail", "未找到 profile", root, "确认 DSH 至少启动过一次");
    return null;
  }
  add("ok", "profile", picked);
  return picked;
}

// ---------------------------------------------------------------------------
// 3. 插件挂载状态
// ---------------------------------------------------------------------------

function checkMount(dshHome, profileDir) {
  const pkgPath = join(profileDir, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (e) {
    add("fail", "profile/package.json 解析失败", e.message, "文件可能损坏，检查 JSON 格式");
    return;
  }

  const dep = pkg.dependencies?.[PLUGIN_ID];
  if (!dep) {
    add("fail", "profile 未声明本插件依赖", `dependencies["${PLUGIN_ID}"] 缺失`,
      "运行 node scripts/install.mjs 安装");
  } else {
    add("ok", "profile 依赖已声明", dep);
  }

  const bundles = pkg.dsh?.profile?.bundles || [];
  if (!bundles.includes(PLUGIN_ID)) {
    add("fail", "bundles 未包含本插件", `当前 bundles 末位：${bundles[bundles.length - 1] || "(空)"}`,
      "运行 node scripts/install.mjs 修复");
  } else {
    const at = bundles.indexOf(PLUGIN_ID);
    add("ok", `bundles 已包含（第 ${at + 1}/${bundles.length} 位）`,
      at === bundles.length - 1 ? "位于末位 = patch 层最高优先" : "不在末位，优先级可能被后续行覆盖");
  }

  // 软链
  const linkPath = join(profileDir, "node_modules", PLUGIN_ID);
  if (!existsSync(linkPath)) {
    add("fail", "node_modules 软链缺失", linkPath, "运行 node scripts/install.mjs 重建");
  } else {
    let kind = "链接";
    try {
      const st = lstatSync(linkPath);
      if (st.isSymbolicLink()) kind = "符号链接";
      else if (IS_WIN && st.isDirectory()) kind = "junction（Windows 目录链接）";
      else if (st.isDirectory()) kind = "★ 真实目录（非链接）";
    } catch { /* 忽略 */ }
    // ★ 比对「链接指向的位置」与「当前运行目录」——
    // 用户解压新副本后先跑 doctor 时，两者会不一致，此时应给出明确指引
    // 而不是让后续的指纹检查报一堆看不懂的失败。
    let linkTarget = null;
    try { linkTarget = realpathSync(linkPath); } catch { /* 忽略 */ }
    const isInstalledHere = linkTarget !== null && resolve(linkTarget) === resolve(SRC_DIR);

    if (!isInstalledHere && linkTarget !== null) {
      add("warn", "当前目录不是已安装位置",
        `已安装：${linkTarget}\n      当前目录：${SRC_DIR}`,
        "若要安装这个副本，运行：node scripts/install.mjs");
      // 标记：后续指纹检查会因目录不同而误报，这里直接短路
      return "not-installed-here";
    }

    add(kind.startsWith("★") ? "warn" : "ok", "node_modules 链接存在", `${linkPath}  [${kind}]`,
      kind.startsWith("★") ? "是复制而非链接：插件更新不会自动同步，建议重跑安装脚本" : undefined);
  }
  return "ok";
}

// ---------------------------------------------------------------------------
// 4. 激活指纹
// ---------------------------------------------------------------------------

function findPython() {
  for (const py of (IS_WIN ? ["python", "py", "python3"] : ["python3", "python"])) {
    try {
      execFileSync(py, ["-c", "print(1)"], { stdio: "pipe", timeout: 8000 });
      return py;
    } catch { /* 试下一个 */ }
  }
  return null;
}

function checkFingerprint(dshHome) {
  const actPath = join(dshHome, "plugin-activations.json");
  if (!existsSync(actPath)) {
    add("warn", "无激活记录文件", actPath, "首次启动 DSH 时会自动创建");
    return;
  }

  let act;
  try { act = JSON.parse(readFileSync(actPath, "utf8")); }
  catch (e) { add("fail", "激活记录解析失败", e.message); return; }

  const entry = act.entries?.[PLUGIN_ID];
  if (!entry) {
    add("warn", "本插件无激活条目", "宿主启动时会自动登记", "若长期未登记，重启 DSH");
    return;
  }

  const py = findPython();
  if (!py) {
    add("warn", "无 Python，无法核对指纹",
      `记录：${String(entry.fingerprint).slice(0, 24)}…  status=${entry.status}`,
      IS_WIN ? "装 Python 后可精确核对（命令：python 或 py）" : "装 python3 后可精确核对");
    return;
  }

  const manager = join(dshHome, "plugin-manager.py");
  if (!existsSync(manager)) {
    add("warn", "宿主指纹脚本缺失", manager, "非标准 DSH 环境，指纹由宿主自行处理");
    return;
  }

  try {
    const script = [
      "import importlib.util, sys",
      `spec = importlib.util.spec_from_file_location("pm", ${JSON.stringify(manager)})`,
      "pm = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(pm)",
      `print(pm.dependencies().current(${JSON.stringify(SRC_DIR)})["sha256"])`,
    ].join("\n");
    const live = execFileSync(py, ["-c", script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 }).trim();

    if (live === entry.fingerprint) {
      add("ok", "指纹匹配", `${live.slice(0, 32)}…  status=${entry.status}`);
    } else {
      add("fail", "指纹不匹配（宿主会停用插件）",
        `实际 ${live.slice(0, 24)}…\n      记录 ${String(entry.fingerprint).slice(0, 24)}…`,
        "运行 node scripts/install.mjs 重新同步指纹");
    }
  } catch (e) {
    add("warn", "指纹计算失败", String(e.message).split("\n")[0], "可忽略；重启后若未生效再排查");
  }
}

// ---------------------------------------------------------------------------
// 5. preset 跨树覆写
// ---------------------------------------------------------------------------

function checkPresets(profileDir) {
  const patch = join(profileDir, "cordis.patch.yml");
  if (!existsSync(patch)) {
    add("fail", "profile patch 缺失", patch, "DSH profile 可能未初始化");
    return;
  }

  let src;
  try { src = readFileSync(patch, "utf8"); }
  catch (e) { add("fail", "patch 读取失败", e.message); return; }

  const hasOverride = src.includes("preset-cordis") && src.includes("preset-standard");
  if (!hasOverride) {
    add("fail", "preset 跨树覆写缺失",
      "preset 里的 persona / agent-instructions 会绕过拦截，把模型拉回通用助手",
      "运行 node scripts/fix_presets.mjs 修复");
    return;
  }

  // 覆写块内不得有禁项
  const forbidden = [];
  /*
   * ⚠ v5.0.5 修 D04（假绿）：原来 `indexOf("preset-cordis")` 落在 `- id: preset-cordis`
   * 的字符 'p' 上 —— tail 开头没有 `- id: ` 前缀，后面那条正则永远匹配不上，
   * 于是 `forbidden` 恒为空：**preset 里残留 persona 也照样报「✅ 已清空」**。
   */
  const anchorAt = src.indexOf("- id: preset-cordis");
  const tail = anchorAt >= 0 ? src.slice(anchorAt) : "";
  for (const p of ["cordis", "standard", "ptc", "minimal"]) {
    const m = new RegExp(`- id: preset-${p}\\n([\\s\\S]*?)(?=\\n- id: preset-|$)`).exec(tail);
    if (!m) continue;
    for (const f of ["persona", "agent-instructions"]) {
      if (new RegExp(`^\\s+- id: ${f}$`, "m").test(m[1])) forbidden.push(`${p}:${f}`);
    }
  }

  if (forbidden.length > 0) {
    add("fail", "preset 覆写块内仍有禁项", forbidden.join(", "), "运行 node scripts/fix_presets.mjs 重做");
  } else if (anchorAt < 0) {
    add("warn", "找不到覆写块锚点", "patch 里有 preset 字样但没有 `- id: preset-cordis`",
      "运行 node scripts/fix_presets.mjs 重建");
  } else {
    add("ok", "preset 跨树覆写就位", "四条 preset 已清空 persona / agent-instructions");
  }
}

// ---------------------------------------------------------------------------
// 6. 重启检查
// ---------------------------------------------------------------------------

/**
 * 检查激活记录是否**安全**（审计：写错指纹会被宿主停用）。
 *
 * 为什么单列：这是「别人装了不生效」的根因 ——
 * 宿主对「条目存在且指纹不符」会调 disable_plugin，
 * 而条目不存在时直接跳过。
 */
function checkActivationSafety(dshHome) {
  const actPath = join(dshHome, "plugin-activations.json");
  if (!existsSync(actPath)) {
    add("ok", "无激活记录文件", "宿主不会因指纹问题停用", "首次启动会自动创建");
    return;
  }
  let act;
  try { act = JSON.parse(readFileSync(actPath, "utf8")); }
  catch (e) { add("fail", "激活记录解析失败", e.message); return; }

  const entry = act.entries?.[PLUGIN_ID];
  if (!entry) {
    add("ok", "激活记录无本插件条目",
      "条目不存在 → 宿主 loading() 跳过指纹校验 → **不会被停用**（这是安全状态）");
    return;
  }

  // 有条目：必须能核对指纹
  const py = findPython();
  if (!py) {
    add("warn", "有条目但无 Python，无法核对指纹",
      `status=${entry.status} fingerprint=${String(entry.fingerprint).slice(0, 20)}…`,
      "⚠ 若指纹与实际不符，宿主会停用插件。装 Python 后跑 install 脚本，或手动删除该条目");
    return;
  }

  const manager = join(dshHome, "plugin-manager.py");
  if (!existsSync(manager)) return;
  try {
    const script = [
      "import importlib.util, sys",
      `spec = importlib.util.spec_from_file_location("pm", ${JSON.stringify(manager)})`,
      "pm = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(pm)",
      `print(pm.dependencies().current(${JSON.stringify(SRC_DIR)})["sha256"])`,
    ].join("\n");
    const live = execFileSync(py, ["-c", script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 }).trim();
    if (live === entry.fingerprint) {
      add("ok", "激活条目指纹匹配", "宿主校验会通过");
    } else {
      add("fail", "激活条目指纹不符（宿主会停用插件！）",
        `实际 ${live.slice(0, 24)}…\n      记录 ${String(entry.fingerprint).slice(0, 24)}…`,
        "运行 node scripts/install.mjs 重新同步；或删除该条目让宿主跳过校验");
    }
  } catch { /* 忽略 */ }
}

// ---------------------------------------------------------------------------
// 运行态版本漂移：磁盘已升级，进程还在跑旧代码
// ---------------------------------------------------------------------------

function checkRuntimeVersion(dshHome) {
  const stateFile = join(dshHome, "armor-state", "yuanyuan-armor-state.json");
  let disk = null;
  try {
    disk = JSON.parse(readFileSync(join(SRC_DIR, "package.json"), "utf8")).version || null;
  } catch { /* 忽略 */ }

  if (!existsSync(stateFile)) {
    add("warn", "没有运行态状态文件", stateFile,
      "插件还没在这个 DSH_HOME 跑过，或状态持久化被关掉");
    return;
  }

  let st = null;
  try {
    st = JSON.parse(readFileSync(stateFile, "utf8"));
  } catch (e) {
    add("warn", "运行态状态文件读不动", `${stateFile} — ${e && e.message ? e.message : String(e)}`,
      "删掉该文件让插件重建");
    return;
  }

  const live = st && typeof st.pluginVersion === "string" ? st.pluginVersion : "";
  const savedAt = Number(st && st.savedAt) || 0;
  const ageH = savedAt ? (Date.now() - savedAt) / 3600000 : -1;

  if (!live) {
    add("warn", "状态文件没有 pluginVersion 字段", stateFile,
      "插件版本过旧，升级后重启一次就能写全");
    return;
  }

  if (disk && live !== disk) {
    add("fail", "★ 运行态版本 ≠ 磁盘版本（进程跑的是旧代码）",
      `运行中 ${live}　磁盘 ${disk}${ageH >= 0 ? `　状态写入于 ${ageH.toFixed(1)} 小时前` : ""}`,
      "重启 DSH 才加载新代码；刷新页面只换客户端半，host 半不变");
  } else {
    add("ok", `运行态版本与磁盘一致（${live}）`,
      ageH >= 0 ? `状态写入于 ${ageH.toFixed(1)} 小时前` : undefined);
  }
}

function checkRestart(dshHome) {
  // v5.15.45：运行态版本已经追上磁盘时，热重载就够了，不必再要求重启进程。
  // 原来只比「文件 mtime vs 进程启动时间」，于是每次 plugin_manager 热重载之后
  // doctor 仍然喊「★ 必须重启 DSH」—— 把已经生效的热重载当成没生效。
  try {
    const stateFile = join(dshHome, "armor-state", "yuanyuan-armor-state.json");
    if (existsSync(stateFile)) {
      const live = String(JSON.parse(readFileSync(stateFile, "utf8")).pluginVersion || "");
      const disk = String(JSON.parse(readFileSync(join(SRC_DIR, "package.json"), "utf8")).version || "");
      if (live && disk && live === disk) {
        add("ok", `进程已加载最新代码（${live}）`, "plugin_manager 热重载生效，无需重启进程");
        return;
      }
    }
  } catch (_e) { /* 读不动就退回时间比较 */ }

  const pidNames = [".dsha-web.pid", ".dsha-desktop.pid", ".dsha.pid", ".dsha-app.pid", ".dsh-web.pid", ".dsh.pid"];
  const dirs = [homedir(), dshHome];
  let found = null;
  for (const d of dirs) {
    for (const n of pidNames) {
      const f = join(d, n);
      try {
        if (!existsSync(f)) continue;
        const raw = readFileSync(f, "utf8").trim();
        if (/^\d+$/.test(raw)) { found = { path: f, pid: Number(raw) }; break; }
      } catch { /* 忽略 */ }
    }
    if (found) break;
  }

  if (!found) {
    add("warn", "未找到运行中的 DSH 进程", "PID 文件缺失或进程已停", "启动 DSH 后插件才会加载");
    return;
  }

  let alive = false;
  try { process.kill(found.pid, 0); alive = true; }
  catch (e) { alive = e && e.code === "EPERM"; }

  if (!alive) {
    add("warn", `PID ${found.pid} 已不存活`, found.path, "启动 DSH 后生效");
    return;
  }

  // 进程启动时间
  let procTs = null;
  if (!IS_WIN) {
    try { procTs = Math.floor(statSync(`/proc/${found.pid}`).mtimeMs / 1000); } catch { /* 试 ps */ }
  }
  if (procTs === null && (IS_MAC || !IS_WIN)) {
    try {
      const out = execFileSync("ps", ["-p", String(found.pid), "-o", "lstart="], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      const t = Date.parse(out);
      if (!Number.isNaN(t)) procTs = Math.floor(t / 1000);
    } catch { /* 忽略 */ }
  }
  if (procTs === null && IS_WIN) {
    try {
      const out = execFileSync("powershell", ["-NoProfile", "-Command",
        `(Get-Process -Id ${found.pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`],
        { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      const t = Date.parse(out);
      if (!Number.isNaN(t)) procTs = Math.floor(t / 1000);
    } catch { /* 忽略 */ }
  }

  // 插件最新改动
  let newest = 0;
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isSymbolicLink() || e.name === "node_modules" || e.name === ".git") continue;
      if (e.name.includes(".bak") || e.name.endsWith(".tmp")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      try { const ms = statSync(full).mtimeMs; if (ms > newest) newest = ms; } catch { /* 忽略 */ }
    }
  };
  walk(SRC_DIR, 0);
  newest = Math.floor(newest / 1000);

  if (procTs === null) {
    add("warn", `DSH 运行中（PID ${found.pid}），但读不到启动时间`, "无法判断是否需要重启",
      "若刚更新过插件，手动重启一次");
    return;
  }

  if (newest > procTs) {
    add("fail", "★ 必须重启 DSH",
      `插件改动 ${new Date(newest * 1000).toLocaleString()}  晚于  进程启动 ${new Date(procTs * 1000).toLocaleString()}`,
      IS_WIN ? "重启桌面端；或 Stop-Process -Id " + found.pid
        : IS_MAC ? "Cmd+Q 退出后重开；或 kill " + found.pid
        : "刷新页面；或 kill " + found.pid + " 后重启");
  } else {
    add("ok", "进程已加载最新代码", `PID ${found.pid}`);
  }
}

// ---------------------------------------------------------------------------
// 7. Windows 专项
// ---------------------------------------------------------------------------

function checkWindowsSpecifics() {
  if (!IS_WIN) return;

  // 长路径支持
  const longPath = SRC_DIR.length > 180;
  add(longPath ? "warn" : "ok", "路径长度", `${SRC_DIR.length} 字符 / Windows 上限约 260`,
    longPath ? "路径过长可能导致安装失败，建议把插件放到更短的路径（如 C:\\dsh\\yuanyuan-armor）" : undefined);

  // Python
  const py = findPython();
  add(py ? "ok" : "warn", "Python", py ? `找到：${py}` : "未找到 python / py",
    py ? undefined : "无 Python 时指纹只能降级计算，建议安装 Python 并加入 PATH");

  // 控制台编码提示
  add("ok", "控制台编码提示",
    "若中文显示乱码，先执行 chcp 65001 切到 UTF-8");
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

if (!JSON_OUT) {
  console.log();
  console.log(`${C.b}╔═══════════════════════════════════════════════════════════════╗${C.x}`);
  console.log(`${C.b}║  园园 · 环境诊断                                        ║${C.x}`);
  console.log(`${C.b}╚═══════════════════════════════════════════════════════════════╝${C.x}`);
  console.log();
}

checkEnv();
const dshHome = checkDshHome();
let profileDir = null;
if (dshHome) {
  profileDir = checkProfile(dshHome);
  if (profileDir) {
    const mountState = checkMount(dshHome, profileDir);
    if (mountState === "not-installed-here") {
      add("warn", "跳过指纹与激活检查",
        "当前目录未安装，指纹比对无意义",
        "安装后再跑 doctor 即可看到完整状态");
    } else {
      checkFingerprint(dshHome);
      checkActivationSafety(dshHome);
      checkPresets(profileDir);
    }
  }
  checkRuntimeVersion(dshHome);
  checkRestart(dshHome);
}
checkWindowsSpecifics();

const fails = results.filter((r) => r.level === "fail").length;
const warns = results.filter((r) => r.level === "warn").length;

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: fails === 0, fails, warns, results }, null, 2));
} else {
  console.log();
  console.log("═".repeat(64));
  if (fails === 0 && warns === 0) {
    console.log(`  ${C.g}✅ 全部通过 —— 插件状态正常${C.x}`);
  } else if (fails === 0) {
    console.log(`  ${C.y}⚠ ${warns} 项提示（无致命问题）${C.x}`);
  } else {
    console.log(`  ${C.r}❌ ${fails} 项失败、${warns} 项提示${C.x}`);
  }
  console.log("═".repeat(64));
  console.log();
}

process.exit(fails === 0 ? 0 : 1);
