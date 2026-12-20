#!/usr/bin/env node
/**
 * 备份包可用性抽检
 *
 * 回滚点坏掉是最难发现的一类故障：平时不用，真要用时才发现解不开。
 * 这个脚本把目录里的包逐个解开，验「能解压 / 语法过 / 版本自洽」三件事。
 *
 * 用法：
 *   node scripts/verify_backups.mjs                 抽检最近 5 个
 *   node scripts/verify_backups.mjs --all           全量
 *   node scripts/verify_backups.mjs --sample 8      指定抽样数
 *   node scripts/verify_backups.mjs --dir DIR       指定目录
 */
import { readdirSync, mkdtempSync, rmSync, readFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ARGS = process.argv.slice(2);
const ALL = ARGS.includes("--all");
const sIdx = ARGS.indexOf("--sample");
const SAMPLE = sIdx >= 0 ? Math.max(1, Number(ARGS[sIdx + 1]) || 5) : 5;
const dIdx = ARGS.indexOf("--dir");
const DIR = dIdx >= 0 && ARGS[dIdx + 1]
  ? ARGS[dIdx + 1]
  : (existsSync("/sdcard/Download/DSHA") ? "/sdcard/Download/DSHA/DSHA/plugins/yuanyuan-armor/releases" : join(ROOT, "dist"));

if (!existsSync(DIR)) {
  console.error(`✖ 目录不存在：${DIR}`);
  process.exit(2);
}

let files = readdirSync(DIR).filter((n) => /^yuanyuan-armor-.*\.tar\.gz$/.test(n));
files.sort((a, b) => statSync(join(DIR, b)).mtimeMs - statSync(join(DIR, a)).mtimeMs);
const picked = ALL ? files : files.slice(0, SAMPLE);

console.log(`备份抽检：目录 ${DIR}`);
console.log(`共 ${files.length} 个包，本次检查 ${picked.length} 个\n`);

const rows = [];
for (const name of picked) {
  const file = join(DIR, name);
  const tmp = mkdtempSync(join(tmpdir(), "bak-"));
  let ok = true;
  let note = "";
  let version = "?";
  try {
    const x = spawnSync("tar", ["-xzf", file, "-C", tmp], { encoding: "utf8" });
    if (x.status !== 0) { ok = false; note = "解压失败"; }
    else {
      const inner = join(tmp, "yuanyuan-armor");
      const idx = join(inner, "index.js");
      if (!existsSync(idx)) { ok = false; note = "缺 index.js"; }
      else {
        const m = /PLUGIN_VERSION = "(5\.[0-9.]+)"/.exec(readFileSync(idx, "utf8"));
        version = m ? m[1] : "?";
        const c = spawnSync(process.execPath, ["--check", idx], { encoding: "utf8" });
        if (c.status !== 0) { ok = false; note = "index.js 语法错"; }
        const pkgFile = join(inner, "package.json");
        if (ok && existsSync(pkgFile)) {
          const pv = JSON.parse(readFileSync(pkgFile, "utf8")).version;
          if (pv !== version) { ok = false; note = `package.json ${pv} ≠ index.js ${version}`; }
        }
      }
    }
  } catch (e) {
    ok = false;
    note = String(e && e.message ? e.message : e);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const kb = (statSync(file).size / 1024).toFixed(0);
  rows.push({ name, version, ok, note, kb });
  console.log(`${ok ? "✔" : "✖"} ${name.padEnd(46)} ${version.padEnd(8)} ${String(kb).padStart(4)}K ${note}`);
}

const bad = rows.filter((r) => !r.ok);
console.log("");
if (bad.length === 0) {
  console.log(`✅ ${rows.length} 个包全部可用（能解压 / 语法过 / 版本自洽）`);
  process.exit(0);
}
console.log(`❌ ${bad.length}/${rows.length} 个包有问题：`);
for (const b of bad) console.log(`   · ${b.name} —— ${b.note}`);
process.exit(1);
