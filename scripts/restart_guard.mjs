#!/usr/bin/env node
/**
 * 园园 · 重启守卫（跨平台 / 电脑端 + 移动端通用）
 *
 * 为什么需要它：
 *   插件是**进程加载**的。改完文件，正在跑的进程仍持有旧版代码 ——
 *   出现「文件是新的、行为是旧的」错配，典型症状是
 *   `Cannot read properties of undefined (reading 'kind')` 或旧 bug 死灰复燃。
 *
 * 判定方式：比对插件文件 mtime 与宿主进程启动时间。
 *
 * 跨平台要点：
 *   · Linux / Android → 读 /proc/<pid> 的 mtime
 *   · macOS          → 用 ps 取 lstart
 *   · Windows        → 用 PowerShell Get-Process 取 StartTime，失败则用 wmic
 *   · 全部失败       → 退化为「进程是否存活」判断，并提示手动重启
 *
 * 用法：node scripts/restart_guard.mjs
 * 退出码：0 = 无需重启；2 = 必须重启；其它 = 无法判定（不阻塞）
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform } from "node:os";
import { execFileSync } from "node:child_process";

const IS_WIN = platform() === "win32";
const IS_MAC = platform() === "darwin";
const IS_LINUX = platform() === "linux" || platform() === "android";

const C = IS_WIN
  ? { g: "", y: "", r: "", x: "" }
  : { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", x: "\x1b[0m" };

/**
 * PID 文件候选（不同平台 / 不同宿主版本的命名不一样）。
 * 覆盖面：web 版、桌面版、移动版、以及 profile 局部。
 */
function pidFileCandidates(dshHome) {
  const home = homedir();
  const list = [];
  const push = (p) => { if (p && !list.includes(p)) list.push(p); };

  const names = [
    ".dsha-web.pid",
    ".dsha-desktop.pid",
    ".dsha.pid",
    ".dsha-app.pid",
    ".dsh-web.pid",
    ".dsh.pid",
  ];
  const dirs = [home, dshHome];
  if (process.env.DSH_PROFILE) dirs.push(join(dshHome, "profiles", process.env.DSH_PROFILE));

  for (const d of dirs) {
    for (const n of names) push(join(d, n));
  }
  // profiles 下所有可能的 pid
  try {
    const profRoot = join(dshHome, "profiles");
    for (const e of readdirSync(profRoot, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      for (const n of names) push(join(profRoot, e.name, n));
    }
  } catch { /* 忽略 */ }
  return list;
}

/** 找到第一个存在且内容像 PID 的文件。 */
function findPidFile(dshHome) {
  for (const f of pidFileCandidates(dshHome)) {
    try {
      if (!existsSync(f)) continue;
      const raw = readFileSync(f, "utf8").trim();
      if (/^\d+$/.test(raw)) return { path: f, pid: Number(raw) };
    } catch { /* 忽略 */ }
  }
  return null;
}

/** 进程是否存活（跨平台，用信号 0 探测）。 */
function isAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);   // 只探测，不真发信号
    return true;
  } catch (e) {
    // EPERM = 进程存在但无权限；ESRCH = 不存在
    return e && e.code === "EPERM";
  }
}

/**
 * 取进程启动时间（秒级 Unix 时间戳）。
 * 返回 null 表示该平台无法判定。
 */
function processStartTime(pid) {
  if (!isAlive(pid)) return null;

  // ── Linux / Android：/proc/<pid> 的 mtime 就是进程创建时间 ──
  if (IS_LINUX) {
    try {
      const st = statSync(`/proc/${pid}`);
      return Math.floor(st.mtimeMs / 1000);
    } catch { /* 落到后面 */ }
  }

  // ── macOS：ps -o lstart ──
  if (IS_MAC) {
    try {
      const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
        encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const t = Date.parse(out);
      if (!Number.isNaN(t)) return Math.floor(t / 1000);
    } catch { /* 落到后面 */ }
  }

  // ── Windows：PowerShell Get-Process ──
  if (IS_WIN) {
    try {
      const out = execFileSync("powershell", [
        "-NoProfile", "-Command",
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ], { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      const t = Date.parse(out);
      if (!Number.isNaN(t)) return Math.floor(t / 1000);
    } catch { /* 试 wmic */ }
    try {
      const out = execFileSync("wmic", [
        "process", "where", `ProcessId=${pid}`, "get", "CreationDate", "/value",
      ], { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] });
      const m = /CreationDate=(\d{14})/.exec(out);
      if (m) {
        const s = m[1];
        const t = Date.UTC(
          Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)),
          Number(s.slice(8, 10)), Number(s.slice(10, 12)), Number(s.slice(12, 14)),
        );
        return Math.floor(t / 1000);
      }
    } catch { /* 无法判定 */ }
  }

  // ── 通用兜底：Linux 之外的 /proc（Android 已覆盖）──
  try {
    const st = statSync(`/proc/${pid}`);
    return Math.floor(st.mtimeMs / 1000);
  } catch { /* 放弃 */ }

  return null;
}

/** 插件目录里最新的常规文件（跳过备份与临时文件）。 */
function newestPluginFile(pluginDir) {
  let best = null;
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      if (e.name === "node_modules" || e.name === ".git") continue;
      if (e.name.includes(".bak") || e.name.endsWith(".tmp")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      try {
        const ms = statSync(full).mtimeMs;
        if (!best || ms > best.ms) best = { ms, path: full };
      } catch { /* 忽略 */ }
    }
  };
  walk(pluginDir, 0);
  return best;
}

function fmt(sec) {
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 执行重启检查。
 * @returns {{state:"ok"|"need-restart"|"unknown", ...}}
 */
export function checkRestart(opts = {}) {
  const dshHome = opts.dshHome
    || (process.env.DSH_HOME && process.env.DSH_HOME.trim() ? resolve(process.env.DSH_HOME.trim()) : join(homedir(), ".dsh"));
  const pluginDir = opts.pluginDir
    || resolve(dirname(fileURLToPath(import.meta.url)), "..");

  const newest = newestPluginFile(pluginDir);
  if (!newest) {
    console.log(`${C.y}[!]${C.x} 无法读取插件文件时间，跳过重启检查`);
    return { state: "unknown", reason: "no-files" };
  }
  const newestSec = Math.floor(newest.ms / 1000);

  // v5.15.60：先比版本，再比时间。
  // plugin_manager 热重载（disable→enable）会把文件 mtime 推新，但进程已经加载了新代码 ——
  // 只看时间必然判「必须重启」，而这个结论会和 doctor 的「已加载最新代码」打架，
  // 两份工具给出互相矛盾的答案，比都不给更糟。
  try {
    const stateFile = join(dshHome, "armor-state", "yuanyuan-armor-state.json");
    const pkgFile = join(pluginDir, "package.json");
    if (existsSync(stateFile) && existsSync(pkgFile)) {
      const live = String(JSON.parse(readFileSync(stateFile, "utf8")).pluginVersion || "");
      const disk = String(JSON.parse(readFileSync(pkgFile, "utf8")).version || "");
      if (live && disk && live === disk) {
        console.log(`${C.g}[OK]${C.x} 运行态已是最新（${live}）—— plugin_manager 热重载生效，无需重启进程`);
        return { state: "ok", reason: "hot-reloaded", version: live };
      }
    }
  } catch (_e) { /* 读不到就退回时间比较 */ }


  const found = findPidFile(dshHome);
  if (!found) {
    console.log(`${C.y}════════════════════════════════════════════════════════════${C.x}`);
    console.log(`${C.y}  ⚠ 未能定位运行中的 DSH 进程（PID 文件缺失或进程已停）${C.x}`);
    console.log(`${C.y}  启动 DSH 后新版本才会生效。${C.x}`);
    console.log(`${C.y}════════════════════════════════════════════════════════════${C.x}`);
    return { state: "unknown", reason: "no-pid-file" };
  }

  if (!isAlive(found.pid)) {
    console.log(`${C.y}[!]${C.x} PID ${found.pid} 已不存活（${found.path}）—— 启动 DSH 后生效`);
    return { state: "unknown", reason: "pid-dead", pid: found.pid };
  }

  const procSec = processStartTime(found.pid);

  if (procSec === null) {
    // 平台无法取启动时间 → 至少确认进程活着，并建议重启
    console.log(`${C.y}════════════════════════════════════════════════════════════${C.x}`);
    console.log(`${C.y}  ⚠ DSH 正在运行（PID ${found.pid}），但无法读取其启动时间${C.x}`);
    console.log(`${C.y}  若刚更新过插件，请手动重启以确保加载新代码。${C.x}`);
    console.log(`${C.y}════════════════════════════════════════════════════════════${C.x}`);
    return { state: "unknown", reason: "no-start-time", pid: found.pid };
  }

  if (newestSec > procSec) {
    console.log(`${C.r}════════════════════════════════════════════════════════════${C.x}`);
    console.log(`${C.r}  ⛔ 必须重启 DSH，否则会出现错配错误${C.x}`);
    console.log(`${C.r}════════════════════════════════════════════════════════════${C.x}`);
    console.log();
    console.log(`  插件改动时间 : ${fmt(newestSec)}`);
    console.log(`  进程启动时间 : ${fmt(procSec)}`);
    console.log(`  运行中 PID   : ${found.pid}  (${found.path})`);
    console.log(`  最新改动文件 : ${newest.path.replace(pluginDir + (IS_WIN ? "\\" : "/"), "")}`);
    console.log();
    console.log(`  为什么必须重启：插件是进程加载的，改完文件后正在跑的进程`);
    console.log(`  仍持有旧版代码 —— 会出现「文件是新的、行为是旧的」错配，`);
    console.log(`  典型症状就是 ${C.r}Cannot read properties of undefined (reading 'kind')${C.x}。`);
    console.log();
    console.log("  重启方式（任选）：");
    if (IS_WIN) {
      console.log("    · 桌面端：关闭后重新打开");
      console.log(`    · 结束进程：Stop-Process -Id ${found.pid}`);
      console.log("    · 或刷新 Web 页面（Ctrl + Shift + R 强刷）");
    } else if (IS_MAC) {
      console.log("    · 桌面端：Cmd + Q 退出后重新打开");
      console.log(`    · 结束进程：kill ${found.pid}`);
      console.log("    · 或刷新 Web 页面（Cmd + Shift + R 强刷）");
    } else {
      console.log("    · Web 版：刷新页面（Ctrl/Cmd + Shift + R 强刷）");
      console.log(`    · 重启进程：kill ${found.pid} 后重新启动 dsh`);
      console.log("    · 桌面版：关闭后重新打开");
    }
    console.log();
    return { state: "need-restart", newestSec, procSec, pid: found.pid };
  }

  console.log(`${C.g}[OK]${C.x} 进程已加载最新代码（插件 mtime ${fmt(newestSec)} ≤ 进程启动 ${fmt(procSec)}）`);
  return { state: "ok", newestSec, procSec, pid: found.pid };
}

// ── CLI 入口 ──
function isMain() {
  try {
    return resolve(process.argv[1] || "") === resolve(fileURLToPath(import.meta.url));
  } catch { return false; }
}

if (isMain()) {
  const r = checkRestart({});
  process.exit(r.state === "need-restart" ? 2 : 0);
}
