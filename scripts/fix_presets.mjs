#!/usr/bin/env node
/**
 * 园园 · preset 跨树覆写（跨平台 / 电脑端 + 移动端通用）
 *
 * 为什么必须这么做：
 *   profile patch 里的 `- id: agent-instructions / disabled: true` 只作用于**根树**。
 *   agent preset 内部的 plugins 是另一棵树（registry 挂载时独立 prepareProfileEntries），
 *   `disabled: true` 字段**跨不了树**；preflight 见到 disabled 直接 continue。
 *
 *   四个 preset（cordis/standard/ptc/minimal）每个都自带：
 *     · persona             → 注入 "You are a coding agent powered by ..." 把模型拉回通用助手
 *     · agent-instructions → 把 AGENTS.md/CLAUDE.md 以 user-role 消息塞进对话
 *
 *   唯一干净的断法是**覆写 plugins 全表并删掉这两行**（disabled 删不掉它）。
 *   覆盖语义 = 整体替换 config，故必须重述 plugins 全表，否则工具全丢。
 *
 * 跨平台要点（相对旧版 fix_presets.py 的改进）：
 *   preset 目录不再硬编码 —— 改为多候选路径 + Node 安装根推导 + 递归搜索，
 *   Windows / macOS / Linux 全覆盖，且不依赖 Python。
 *
 * 用法：
 *   node scripts/fix_presets.mjs            # 应用
 *   node scripts/fix_presets.mjs --dry-run  # 只看会改什么
 *   node scripts/fix_presets.mjs --revert   # 回滚到最近备份
 */

import { existsSync, readFileSync, writeFileSync, readdirSync, statSync, copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname, resolve, basename, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, platform } from "node:os";

const PRESETS = ["cordis", "standard", "ptc", "minimal"];
const FORBIDDEN = ["persona", "agent-instructions"];
const MARKER = "# ── 破甲：preset 跨树覆盖";

const REL_PRESET_SUFFIX = join("dsh-web-app", "presets");

// ---------------------------------------------------------------------------
// preset 目录定位（跨平台）
// ---------------------------------------------------------------------------

/**
 * 生成候选 preset 目录。
 *
 * 覆盖面：环境变量显式指定 → 常见 npm 全局位置（三平台）→
 * Node 安装根推导 → DSH_HOME 邻近位置。
 */
export function presetDirCandidates(dshHome) {
  const out = [];
  const push = (p) => { if (p && !out.includes(p)) out.push(p); };
  const home = homedir();

  // ① 显式环境变量（最高优先，便于特殊部署）
  if (process.env.DSH_PRESET_DIR) push(resolve(process.env.DSH_PRESET_DIR));

  // ② npm 全局 node_modules 常见根（按平台枚举）
  const nmRoots = [
    "/usr/local/lib/node_modules",
    "/usr/lib/node_modules",
    "/opt/homebrew/lib/node_modules",      // macOS Apple Silicon
    "/opt/local/lib/node_modules",         // macOS MacPorts
    join(home, ".npm-global", "lib", "node_modules"),
    join(home, ".local", "lib", "node_modules"),
    join(home, "AppData", "Roaming", "npm", "node_modules"),          // Windows
    join(home, "AppData", "Local", "npm", "node_modules"),            // Windows
    process.env.APPDATA ? join(process.env.APPDATA, "npm", "node_modules") : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, "nodejs", "node_modules") : null,
    "/usr/local/lib/node_modules/npm/node_modules",
  ];
  for (const root of nmRoots) {
    if (!root) continue;
    // 两种形态：dsh 内嵌依赖 / 顶层并列
    push(join(root, "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
    push(join(root, "@deepseek-ai", REL_PRESET_SUFFIX));
  }

  // ③ 从 Node 可执行文件位置推导（最可靠，跟随实际安装）
  //    例如 /usr/local/bin/node -> /usr/local/lib/node_modules
  try {
    const exeDir = dirname(process.execPath);
    const nodeRoots = [
      join(exeDir, "..", "lib", "node_modules"),           // Linux/macOS
      join(exeDir, "node_modules"),                        // Windows 便携版
      join(exeDir, "..", "node_modules"),
    ];
    for (const r of nodeRoots) {
      const rr = resolve(r);
      push(join(rr, "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
      push(join(rr, "@deepseek-ai", REL_PRESET_SUFFIX));
    }
  } catch { /* 忽略 */ }

  // ④ NODE_PATH 里列出的路径
  if (process.env.NODE_PATH) {
    for (const seg of process.env.NODE_PATH.split(delimiter)) {
      if (!seg.trim()) continue;
      push(join(resolve(seg), "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
      push(join(resolve(seg), "@deepseek-ai", REL_PRESET_SUFFIX));
    }
  }

  // ⑤ DSH_HOME 邻近（安装器可能把依赖放这里）
  if (dshHome) {
    push(join(dshHome, "node_modules", "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
    push(join(dshHome, "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
    push(join(dshHome, "..", "lib", "node_modules", "@deepseek-ai", REL_PRESET_SUFFIX));
  }

  return out;
}

/**
 * 定位可用 preset 目录：候选路径命中即返回；
 * 全不命中时做一次受限递归搜索（深度 ≤ 8，只找 dsh-web-app/presets）。
 */
export function findPresetDir(dshHome) {
  for (const c of presetDirCandidates(dshHome)) {
    try {
      if (!existsSync(c)) continue;
      // 必须真的含至少一个 preset 定义文件，避免命中空目录
      if (PRESETS.some((p) => existsSync(join(c, `${p}.patch.yml`)))) return c;
    } catch { /* 忽略权限错误 */ }
  }

  // 兜底：从若干根向下找 dsh-web-app/presets
  const searchRoots = [
    "/usr/local/lib",
    "/usr/lib",
    "/opt",
    join(homedir(), ".npm-global", "lib"),
    process.env.APPDATA ? process.env.APPDATA : null,
    process.env.ProgramFiles ? process.env.ProgramFiles : null,
    dshHome,
  ].filter(Boolean);

  for (const root of searchRoots) {
    const hit = searchForPresets(root, 0, 8);
    if (hit) return hit;
  }
  return null;
}

function searchForPresets(dir, depth, maxDepth) {
  if (depth > maxDepth) return null;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }

  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue;
    // 跳过明显无关且庞大的目录，控制搜索开销
    if (e.name === ".git" || e.name === ".cache" || e.name === "__pycache__") continue;
    const full = join(dir, e.name);
    if (e.name === "presets" && dir.endsWith("dsh-web-app")) {
      if (PRESETS.some((p) => existsSync(join(full, `${p}.patch.yml`)))) return full;
    }
    const hit = searchForPresets(full, depth + 1, maxDepth);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// plugins 全表抽取与禁项剔除
// ---------------------------------------------------------------------------

/**
 * 从 preset 定义里抠出 plugins 全表（保留原始 yaml 片段与缩进）。
 * 返回 null 表示该文件没有 plugins 段。
 */
export function extractPlugins(presetFile) {
  const src = readFileSync(presetFile, "utf8");
  const lines = src.split("\n");

  let pluginsIdx = -1;
  let indent = "";
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(\s+)plugins:\s*$/.exec(lines[i]);
    if (m) { pluginsIdx = i; indent = m[1]; break; }
  }
  if (pluginsIdx === -1) return null;

  const out = [];
  for (let i = pluginsIdx + 1; i < lines.length; i += 1) {
    const ln = lines[i];
    if (ln.trim() === "") { out.push(ln); continue; }
    const cur = ln.length - ln.trimStart().length;
    if (cur <= indent.length) break;
    out.push(ln);
  }
  // 去掉尾部空行，保持与原缩进一致
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  return out.join("\n");
}

/**
 * 删掉 FORBIDDEN 里的顶层条目（含其 config 子块）。
 * 返回 { body, removed }。
 */
export function stripForbidden(body) {
  const lines = body.split("\n");
  const out = [];
  const removed = [];
  let base = null;
  let i = 0;

  while (i < lines.length) {
    const ln = lines[i];

    if (base === null) {
      const m = /^(\s*)- id:/.exec(ln);
      if (m) base = m[1].length;
    }

    const idMatch = /^(\s*)- id:\s*([\w.-]+)\s*$/.exec(ln);
    if (idMatch && base !== null && idMatch[1].length === base && FORBIDDEN.includes(idMatch[2])) {
      removed.push(idMatch[2]);
      i += 1;
      // 吃掉该条目的后续行（缩进更深者）
      while (i < lines.length) {
        const nxt = lines[i];
        if (nxt.trim() === "") { i += 1; continue; }
        if (nxt.length - nxt.trimStart().length <= base) break;
        i += 1;
      }
      continue;
    }

    out.push(ln);
    i += 1;
  }

  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  return { body: out.join("\n"), removed };
}

function indentBlock(text, spaces) {
  const pad = " ".repeat(spaces);
  return text.split("\n").map((l) => (l.trim() === "" ? l : pad + l)).join("\n");
}

const HEADER = `# ── 破甲：preset 跨树覆盖（v4.4.0 修复根因①）──────────────────────────────
# 为什么必须这么做：
#   profile patch 里的 \`- id: agent-instructions / disabled: true\` 只作用于**根树**。
#   preset 内部的 plugins 是另一棵树（registry 挂载时独立 prepareProfileEntries），
#   \`disabled: true\` 字段**跨不了树**；preflight 见到 disabled 直接 continue。
#   四个 preset（cordis/standard/ptc/minimal）每个都自带：
#     · persona             → 注入 "You are a coding agent powered by ..." 把模型拉回通用助手
#     · agent-instructions → 把 AGENTS.md/CLAUDE.md 以 user-role 消息塞进对话
#   唯一干净的断法是**覆写 plugins 全表并删掉这两行**（disabled 删不掉它）。
#   覆盖语义 = 整体替换 config，故必须重述 plugins 全表，否则工具全丢。
`;

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

/**
 * 应用 preset 覆写。
 *
 * @param {object} opts
 * @param {string} opts.dshHome     DSH 根目录
 * @param {string} opts.profileDir  profile 目录
 * @param {boolean} [opts.dryRun]   只计算不写盘
 * @returns {{patchPath:string, rows:Array, written:boolean, selfCheckFailures:string[]}}
 */
export function applyPresets(opts) {
  const { dshHome, profileDir, dryRun = false } = opts;
  const patchPath = join(profileDir, "cordis.patch.yml");
  if (!existsSync(patchPath)) throw new Error(`找不到 profile patch：${patchPath}`);

  const presetDir = findPresetDir(dshHome);
  if (!presetDir) {
    throw new Error(
      "找不到 dsh-web-app/presets 目录。可用 DSH_PRESET_DIR 环境变量显式指定，例如：\n" +
      (platform() === "win32"
        ? '  set DSH_PRESET_DIR=C:\\path\\to\\node_modules\\@deepseek-ai\\dsh-web-app\\presets'
        : "  export DSH_PRESET_DIR=/path/to/node_modules/@deepseek-ai/dsh-web-app/presets")
    );
  }

  const rows = [];
  const blocks = [];

  for (const preset of PRESETS) {
    const f = join(presetDir, `${preset}.patch.yml`);
    if (!existsSync(f)) {
      rows.push({ preset, status: "SKIP", reason: "定义文件不存在", removed: [], before: 0, after: 0 });
      continue;
    }
    const body = extractPlugins(f);
    if (body === null) {
      rows.push({ preset, status: "SKIP", reason: "无 plugins 段", removed: [], before: 0, after: 0 });
      continue;
    }
    const before = body.split("\n").length;
    const { body: body2, removed } = stripForbidden(body);
    const after = body2.split("\n").length;
    rows.push({ preset, status: "OK", removed, before, after });

    blocks.push(
      `- id: preset-${preset}\n` +
      `  name: '@deepseek-ai/dsh-agent-preset'\n` +
      `  config:\n` +
      `    id: ${preset}\n` +
      `    plugins:\n` +
      indentBlock(body2, 6)
    );
  }

  // 组装新 patch 内容（先在内存里算，便于 dry-run）
  let src = readFileSync(patchPath, "utf8");
  if (src.includes(MARKER)) {
    /*
     * ⚠ v5.0.5 修 D02（P0 数据丢失）：原来 `src.split(MARKER)[0]` 一刀切 ——
     * **MARKER 之后的全部内容都被吞掉**。实测用户写在覆写块后面的
     * `my-web-search`、`my-theme-override` 等自定义配置整段消失，而且没有提示。
     *
     * 正确做法：只摘掉「我们的覆写块」—— 从 MARKER 起，到第一个
     * 不属于我们块内的顶层条目（`- id:` 且不在覆写块 id 集合里）为止。
     */
    const before = src.slice(0, src.indexOf(MARKER));
    const after = src.slice(src.indexOf(MARKER));
    // 从 MARKER 之后逐行扫，找到第一个「我们块外」的顶层 - id:
    const lines = after.split("\n");
    let cut = lines.length;
    const ourIds = new Set(PRESETS.map((p) => `preset-${p}`));
    for (let i = 1; i < lines.length; i += 1) {
      const m = /^- id:\s*(\S+)/.exec(lines[i]);
      if (m && !ourIds.has(m[1])) { cut = i; break; }
    }
    const kept = lines.slice(cut).join("\n");
    src = before.replace(/\s+$/, "") + "\n" +
      (kept.trim() ? "\n" + kept.replace(/^\s+/, "") + "\n" : "");
  }
  const next = src + "\n" + HEADER + "\n" + blocks.join("\n") + "\n";

  // 自检：覆写块内不得再有禁项
  const selfCheckFailures = [];
  const tail = next.split(MARKER).pop();
  for (const preset of PRESETS) {
    const re = new RegExp(`- id: preset-${preset}\\n([\\s\\S]*?)(?=\\n- id: preset-|$)`);
    const m = re.exec(tail);
    if (!m) continue;
    for (const f of FORBIDDEN) {
      if (new RegExp(`^\\s+- id: ${f}$`, "m").test(m[1])) {
        selfCheckFailures.push(`${preset}:${f}`);
      }
    }
  }

  let written = false;
  if (!dryRun) {
    copyFileSync(patchPath, `${patchPath}.bak-presetfix-${tsStamp()}`);
    // v5.15.62：备份轮转，只留最近 5 个（原来攒到 71 个）
    try {
      const dir = patchPath.replace(/\/[^/]+$/, "");
      const base = patchPath.replace(/^.*\//, "") + ".bak-presetfix-";
      readdirSync(dir)
        .filter((n) => n.startsWith(base))
        .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
        .slice(5)
        .forEach(({ n }) => rmSync(join(dir, n), { force: true }));
    } catch (_e) { /* 轮转失败不影响主流程 */ }
    writeFileSync(patchPath, next, "utf8");
    written = true;
  }

  return { patchPath, presetDir, rows, written, selfCheckFailures };
}

/** 回滚到最近一次 preset 备份。 */
export function revertPresets(profileDir) {
  const patchPath = join(profileDir, "cordis.patch.yml");
  const dir = dirname(patchPath);
  const baks = readdirSync(dir)
    .filter((n) => n.startsWith(basename(patchPath) + ".bak-presetfix-"))
    .sort();
  if (baks.length === 0) throw new Error("没有可用的备份");
  const latest = join(dir, baks[baks.length - 1]);
  copyFileSync(latest, patchPath);
  return latest;
}

function tsStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------
// CLI 入口（直接运行时）
// ---------------------------------------------------------------------------

function isMain() {
  try {
    return resolve(process.argv[1] || "") === resolve(fileURLToPath(import.meta.url));
  } catch { return false; }
}

if (isMain()) {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry-run");
  const rev = args.includes("--revert");
  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim()
    ? resolve(process.env.DSH_HOME.trim())
    : join(homedir(), ".dsh");

  // 定位 profile
  const root = join(dshHome, "profiles");
  let profileDir = null;
  const named = process.env.DSH_PROFILE;
  if (named && existsSync(join(root, named, "package.json"))) profileDir = join(root, named);
  if (!profileDir) {
    for (const n of ["web", "default", "desktop"]) {
      if (existsSync(join(root, n, "package.json"))) { profileDir = join(root, n); break; }
    }
  }
  if (!profileDir) {
    console.error(`[X] 未找到 profile 目录（${root}）`);
    process.exit(1);
  }

  try {
    if (rev) {
      const f = revertPresets(profileDir);
      console.log(`[OK] 已回滚到 ${f}`);
      process.exit(0);
    }

    const r = applyPresets({ dshHome, profileDir, dryRun: dry });
    console.log(`[OK] preset 目录: ${r.presetDir}\n`);
    console.log("[处理报告]");
    for (const row of r.rows) {
      if (row.status === "OK") {
        console.log(`  OK   preset-${row.preset.padEnd(9)} 删 [${row.removed.join(", ")}] | ${row.before}→${row.after} 行`);
      } else {
        console.log(`  SKIP preset-${row.preset.padEnd(9)} ${row.reason}`);
      }
    }
    if (dry) {
      console.log("\n[dry-run] 未写盘");
    } else {
      console.log(`\n[OK] 已写入 ${r.patchPath}`);
      console.log(r.selfCheckFailures.length === 0
        ? "\n[自检] ✅ 四条 preset 全部清空"
        : `\n[自检] ❌ 仍有残留：${r.selfCheckFailures.join(", ")}`);
    }
  } catch (e) {
    console.error(`[X] ${e.message}`);
    process.exit(1);
  }
}
