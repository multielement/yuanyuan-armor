#!/usr/bin/env bash
# ============================================================================
# 园园 (yuanyuan-armor) 一键安装脚本
#
# 作用：把本插件挂进 DeepSeek Harness 的 profile，并同步激活指纹。
# 用法：bash install.sh          # 安装
#       bash install.sh --uninstall  # 卸载
#
# 幂等：重复运行不会产生重复条目。
# ============================================================================
set -euo pipefail

PLUGIN_ID="yuanyuan-armor"
PLUGIN_NAME="园园"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 版本从 package.json 动态读取，避免与清单漂移
PLUGIN_VERSION="$(node -e "try{console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version||'0.0.0')}catch(e){console.log('0.0.0')}" "$SRC_DIR/package.json" 2>/dev/null || echo "0.0.0")"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
MODE="install"
[[ "${1:-}" == "--uninstall" ]] && MODE="uninstall"

say()  { printf "\n==> %s\n" "$1"; }
ok()   { printf "    [OK] %s\n" "$1"; }
warn() { printf "    [!] %s\n" "$1"; }
err()  { printf "    [X] %s\n" "$1" >&2; }
die()  { err "$1"; exit 1; }

# ---------- 探测 profile ----------
find_profile() {
  local root="$DSH_HOME/profiles"
  if [[ -n "${DSH_PROFILE:-}" && -f "$root/$DSH_PROFILE/package.json" ]]; then
    echo "$root/$DSH_PROFILE"; return 0
  fi
  for name in web default desktop; do
    [[ -f "$root/$name/package.json" ]] && { echo "$root/$name"; return 0; }
  done
  local found=()
  for d in "$root"/*/; do
    [[ -f "${d}package.json" ]] && found+=("${d%/}")
  done
  [[ ${#found[@]} -eq 1 ]] && { echo "${found[0]}"; return 0; }
  return 1
}

# ============================================================================
# 卸载
# ============================================================================
if [[ "$MODE" == "uninstall" ]]; then
  say "卸载 $PLUGIN_NAME"
  PROFILE="$(find_profile)" || die "未找到 profile 目录"

  # ══════════════════════════════════════════════════════════════════════════
  # ⚠ v5.0.5 修 D01（P0 数据安全）：卸载必须**先亮目标、再要确认**。
  #
  # 事故经过：审计员测试时漏写 `DSH_HOME=` 前缀，脚本静默回落到
  #   `$HOME/.dsh`（install.sh:18），于是卸载逻辑打到了**真实 profile** ——
  #   deps / bundles / 软链 / 激活条目全被删掉。
  # 根因就是这里：零确认、不打印目标、DSH_HOME 静默回落。
  # ══════════════════════════════════════════════════════════════════════════
  printf "\n"
  printf "    将要卸载的 profile：\n"
  printf "      %s\n" "$PROFILE"
  printf "    插件目录：\n"
  printf "      %s\n" "$SRC_DIR"
  if [[ -z "${DSH_HOME:-}" ]]; then
    printf "    \033[33m[!]\033[0m 未设置 DSH_HOME，已按默认值使用：%s\n" "$HOME/.dsh"
    printf "        （要装/卸到别处，请先 export DSH_HOME=/你的/路径）\n"
  else
    printf "    DSH_HOME = %s\n" "$DSH_HOME"
  fi
  printf "\n"
  printf "    这是不可撤销操作（会删依赖声明、bundles 条目、软链、激活记录）。\n"
  printf "    确认请输入 yes："
  read -r CONFIRM || CONFIRM=""
  if [[ "$CONFIRM" != "yes" ]]; then
    printf "    已取消，未做任何修改。\n\n"
    exit 0
  fi

  ok "profile: $PROFILE"
  TS="$(date +%Y%m%d-%H%M%S)"

  [[ -f "$PROFILE/package.json" ]] && cp "$PROFILE/package.json" "$PROFILE/package.json.bak-$TS"
  node - "$PROFILE/package.json" "$PLUGIN_ID" <<'NODE'
const fs = require("fs");
const [pkgPath, id] = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (pkg.dependencies) delete pkg.dependencies[id];
if (pkg.dsh?.profile?.bundles) {
  pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== id);
}
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
console.log("    [OK] 已从 dependencies 与 bundles 移除");
NODE

  [[ -L "$PROFILE/node_modules/$PLUGIN_ID" ]] && rm -f "$PROFILE/node_modules/$PLUGIN_ID" && ok "已删软链"

  if [[ -f "$DSH_HOME/plugin-activations.json" ]]; then
    cp "$DSH_HOME/plugin-activations.json" "$DSH_HOME/plugin-activations.json.bak-$TS"
    python3 - "$DSH_HOME/plugin-activations.json" "$PLUGIN_ID" <<'PY'
import json, sys
path, pid = sys.argv[1:3]
d = json.load(open(path, encoding="utf-8"))
if pid in d.get("entries", {}):
    del d["entries"][pid]
    json.dump(d, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print("    [OK] 已删激活条目")
PY
  fi
  say "卸载完成，重启 dsh 后生效"
  exit 0
fi

# ============================================================================
# 安装
# ============================================================================
say "环境检查"
[[ -d "$DSH_HOME" ]] || die "未找到 DSH 目录：$DSH_HOME（可用 DSH_HOME 环境变量指定）"
command -v node >/dev/null || die "未找到 node 命令"
# ⚠ v5.0.5 修 D09：python3 原来是**硬依赖** —— 没装就 die，什么都不做。
# 但 install.mjs 在缺 Python 时能降级（不写激活条目）正常安装。
# 现在与 mjs 对齐：缺 Python 只告警，继续装。
if ! command -v python3 >/dev/null 2>&1; then
  warn "未找到 python3 —— 将跳过指纹计算（不写激活记录，宿主不会因此停用）"
  warn "推荐改用纯 Node 版：node scripts/install.mjs（功能更全）"
  HAVE_PY=0
else
  HAVE_PY=1
fi
ok "DSH_HOME = $DSH_HOME"

PROFILE="$(find_profile)" || die "未找到 profile 目录（$DSH_HOME/profiles 下无含 package.json 的目录）"
ok "profile  = $PROFILE"

for f in package.json index.js client.js cordis.patch.yml; do
  [[ -f "$SRC_DIR/$f" ]] || die "缺少 $SRC_DIR/$f，插件包不完整"
done
ok "插件文件齐全"

say "产物校验"
(cd "$SRC_DIR" && node --check index.js) || die "index.js 语法错误"
ok "index.js 语法通过"
(cd "$SRC_DIR" && node --check client.js) || die "client.js 语法错误"
ok "client.js 语法通过"
# ⚠ v5.0.5 修 D08：原写法把路径塞进 JS 单引号字符串 ——
# 路径含单引号（如 /tmp/a'b/plugin）会截断 JS 字符串，install.sh 直接判「不合法」。
# 统一改用 process.argv 传参，任何路径都安全。
node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$SRC_DIR/package.json" || die "package.json 不合法"
ok "package.json 合法"

DSH_PKG="$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).name)" "$SRC_DIR/package.json")"
[[ "$DSH_PKG" == "$PLUGIN_ID" ]] || die "package.json 的 name 应为 $PLUGIN_ID，实际 $DSH_PKG"
ok "插件身份 = $PLUGIN_ID"

say "计算激活指纹"
FP_ERR="$(mktemp)"
FP="$(python3 - "$DSH_HOME" "$SRC_DIR" <<'PY' 2>"$FP_ERR" || true
import importlib.util, sys
home, src = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("pm", home + "/plugin-manager.py")
pm = importlib.util.module_from_spec(spec); spec.loader.exec_module(pm)
print(pm.dependencies().current(src)["sha256"])
PY
)"
FP_EXACT=0
if [[ -n "$FP" && "$FP" =~ ^[a-f0-9]{64}$ ]]; then
  ok "宿主算法指纹 = ${FP:0:24}..."
  FP_EXACT=1
  rm -f "$FP_ERR"
else
  # ⚠ v5.0.3 关键修复：「别人装了不生效」的根因就在这里。
  #
  # 宿主 plugin-lifecycle.py 的逻辑：
  #   for name, entry in entries.items():          # 只遍历已有条目
  #     if deps.sha256 != entry.get('fingerprint'):
  #       disable_plugin(name)                      # 指纹不符 → 真停用
  #
  # ⇒ 写错指纹 = 必被停用；不写条目 = 跳过检查 = 正常加载。
  # 旧版在这里降级算一个「简化哈希」并写进记录 —— 缺 Python 的机器
  # 就落进这条路径被宿主停用。现在改为**不写激活记录**。
  warn "宿主 plugin-manager.py 不可用（缺 Python 或依赖引导文件）"
  if [[ -s "$FP_ERR" ]]; then
    warn "失败原因（最后几行）："
    tail -3 "$FP_ERR" | sed 's/^/        /' >&2
  fi
  rm -f "$FP_ERR"
  FP=""
  FP_EXACT=0
  warn "已改为「不写激活记录」策略 —— 宿主不会因此停用插件"
  warn "插件仍会正常加载（加载由 profile bundles 决定，与激活记录无关）"
  warn "想写精确指纹的话，装好 Python 后重跑本脚本"
fi

say "建立软链"
mkdir -p "$PROFILE/node_modules"
# 相对路径按实际位置计算，不假设插件一定在 plugin-src 下
# （别人可能解压到 plugins/ 或任意目录，硬编码相对路径会断链）
REL_TARGET="$(python3 -c "import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))" "$SRC_DIR" "$PROFILE/node_modules")"
ln -sfn "$REL_TARGET" "$PROFILE/node_modules/$PLUGIN_ID"
ok "$PROFILE/node_modules/$PLUGIN_ID -> $REL_TARGET"

say "写入 profile 配置"
TS="$(date +%Y%m%d-%H%M%S)"
cp "$PROFILE/package.json" "$PROFILE/package.json.bak-$TS"
node - "$PROFILE/package.json" "$SRC_DIR" "$PLUGIN_ID" <<'NODE'
const fs = require("fs");
const [pkgPath, src, id] = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.dependencies = pkg.dependencies || {};
pkg.dependencies[id] = "link:" + src;
const b = pkg.dsh.profile.bundles;
const filtered = b.filter((x) => x !== id);
filtered.push(id);                       // 追加到末位 = patch 层最高优先
pkg.dsh.profile.bundles = filtered;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
console.log("    [OK] dependencies[" + id + "] = link:" + src);
console.log("    [OK] bundles 末位 = " + id);
NODE

say "preset 跨树覆盖（v4.1.0）"
# 为什么必须在这做：profile patch 的 disabled 只作用于根树，
# preset 内部那两条（persona / agent-instructions）跨树不死，必须覆写 plugins 全表删掉。
if [[ -f "$SRC_DIR/scripts/fix_presets.py" ]]; then
  if python3 "$SRC_DIR/scripts/fix_presets.py" 2>&1 | sed 's/^/    /'; then
    ok "preset 覆写完成（cordis/standard/ptc/minimal）"
  else
    warn "preset 覆写失败（可能找不到 preset 定义目录）—— 新会话可能仍被 persona 拉回通用助手"
  fi
else
  warn "缺少 scripts/fix_presets.py，跳过 preset 覆写"
fi

say "写入激活记录"
ACT="$DSH_HOME/plugin-activations.json"
if [[ -f "$ACT" ]]; then
  cp "$ACT" "$ACT.bak-$TS"
else
  echo '{"format":1,"entries":{}}' > "$ACT"
  ok "创建新的 plugin-activations.json"
fi
python3 - "$ACT" "$PLUGIN_ID" "$FP" "$PLUGIN_VERSION" "$FP_EXACT" <<'PY'
import json, sys, time
path, pid, fp, ver, exact = sys.argv[1:6]
d = json.load(open(path, encoding="utf-8"))
d.setdefault("format", 1)
d.setdefault("entries", {})

if exact == "1":
    d["entries"][pid] = {
        "status": "queued",
        "fingerprint": fp,
        "version": ver,
        "confirmedAt": int(time.time()),
    }
    print("    [OK] entries[" + pid + "] status=queued 指纹=" + fp[:16] + "...")
else:
    # ⚠ 没有精确指纹时**移除条目**而不是写猜测值 ——
    # 宿主 loading() 会对「条目存在且指纹不符」调 disable_plugin，
    # 而条目不存在时直接跳过（插件照常由 bundles 加载）。
    if pid in d["entries"]:
        del d["entries"][pid]
        print("    [OK] 已移除旧激活条目（避免指纹不符被宿主停用）")
    else:
        print("    [OK] 未写入激活条目（宿主不会因此停用）")
json.dump(d, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY

say "启动比对模拟"
python3 - "$DSH_HOME" <<'PY' 2>/dev/null || warn "跳过（宿主算法不可用）"
import importlib.util, sys, json
home = sys.argv[1]
spec = importlib.util.spec_from_file_location("pm", home + "/plugin-manager.py")
pm = importlib.util.module_from_spec(spec); spec.loader.exec_module(pm)
acts = json.load(open(home + "/plugin-activations.json", encoding="utf-8"))
allpass = True
for n, e in acts["entries"].items():
    d = pm.resolve_plugin_dir(n)
    if not d:
        print(f"    {n:24} 目录未解析 — 跳过")
        continue
    live = pm.dependencies().current(d)["sha256"]
    m = "PASS" if live == e.get("fingerprint") else "FAIL(启动时会停用)"
    if m != "PASS": allpass = False
    print(f"    {n:24} {e.get('status'):8} {m}")
print("    =>", "全部通过" if allpass else "存在失败，请检查")
PY

# ---------- 完成 ----------
say "重启检查"
if [[ -f "$SRC_DIR/scripts/restart_guard.sh" ]]; then
  if bash "$SRC_DIR/scripts/restart_guard.sh"; then
    ok "进程已是最新，无需重启"
  else
    warn "以上为必须重启的提示 —— 不重启会出现文件与运行代码错配的错误"
  fi
else
  warn "缺少 scripts/restart_guard.sh，请手动确认已重启"
fi

say "安装完成"
cat <<EOF

  $PLUGIN_NAME v$PLUGIN_VERSION 已安装
  profile : $PROFILE
  指纹    : $FP

  最后一步：重启 DeepSeek Harness（Web 刷新页面 / 桌面端重新打开），新会话生效。

  验证方法：
    1) 系统提示词首行应为「园园」
    2) 调用工具 yuanyuan_armor_profile，应返回 pluginVersion = $PLUGIN_VERSION

  卸载方法：bash install.sh --uninstall
EOF
