#!/bin/bash
# ============================================================================
# yuanyuan-armor 版本发布：备份新版本 + 删除旧版本
# ----------------------------------------------------------------------------
# 哥哥定的纪律（2026-11-04）：
#   每次更新版本，必须 ①打包新版本快照 ②删除上一版本的快照。
#   工作区同一时刻只留一个破甲版本包 —— 多留一个旧包，就多一次误用旧版的机会。
#
# 用法：
#   bash scripts/release.sh              # 打包当前版本 + 删旧包
#   bash scripts/release.sh --dry-run    # 只报告会做什么
#   bash scripts/release.sh --keep 2     # 保留最近 2 个版本（默认 1）
#   bash scripts/release.sh --no-prune   # 只打包，不删
#
# 产出：
#   /sdcard/Download/DSHA/yuanyuan-armor-<version>-<stamp>.tar.gz
#   /sdcard/Download/DSHA/yuanyuan-armor-<version>-<stamp>.tar.gz.sha256
#
# 打包范围：插件目录下除 .bak* 与 .bak-* 的全部文件（含 scripts/ tests/）。
#   .bak 是开发回滚点，不进版本包 —— 需要它们就单独 tar。
# ============================================================================
set -uo pipefail

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="/sdcard/Download/DSHA/DSHA/plugins/yuanyuan-armor/releases"
mkdir -p "$DEST"
DRY=0
KEEP=1
PRUNE=1

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --no-prune) PRUNE=0; shift ;;
    --keep) KEEP="${2:-1}"; shift 2 ;;
    -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
    *) echo "未知参数: $1"; exit 2 ;;
  esac
done

[ "$KEEP" -ge 1 ] 2>/dev/null || { echo "KEEP 必须是 ≥1 的整数"; exit 2; }

VER="$(python3 -c "import json,sys;print(json.load(open('$PLUGIN_DIR/package.json'))['version'])" 2>/dev/null)"
[ -n "$VER" ] || { echo "读不出版本号（$PLUGIN_DIR/package.json）"; exit 1; }

# index.js 里的 PLUGIN_VERSION 必须和 package.json 一致，否则先改再发
CODE_VER="$(grep -m1 -oP 'const PLUGIN_VERSION = "\K[^"]+' "$PLUGIN_DIR/index.js" 2>/dev/null)"
if [ -n "$CODE_VER" ] && [ "$CODE_VER" != "$VER" ]; then
  echo "版本不一致：package.json=$VER / index.js=$CODE_VER"
  echo "先把两处改成同一个版本号再发。"
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
NAME="yuanyuan-armor-${VER}-${STAMP}.tar.gz"
OUT="$DEST/$NAME"

echo "== 发布 yuanyuan-armor $VER"
echo "   源目录 $PLUGIN_DIR"
echo "   产物   $OUT"

if [ "$DRY" = 1 ]; then
  echo "   [dry-run] 将打包 $(find "$PLUGIN_DIR" -type f ! -name '*.bak*' ! -path '*/.bak-*' ! -path '*/node_modules/*' | wc -l) 个文件"
  echo "   [dry-run] 将保留最近 $KEEP 个版本包，其余删除："
  ls -1t "$DEST"/yuanyuan-armor-*.tar.gz 2>/dev/null | tail -n +$((KEEP+1)) | sed 's/^/      删 /'
  exit 0
fi

# ── 打包（在临时目录里做，避免把 tar 自己打进 tar）──
TMP="$(mktemp -d /tmp/armor-release-XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/yuanyuan-armor"
# 复制：排除 .bak 回滚点与 node_modules
tar -C "$PLUGIN_DIR" \
    --exclude='*.bak' --exclude='*.bak-*' --exclude='.bak-*' --exclude='node_modules' \
    -cf - . 2>/dev/null | tar -C "$TMP/yuanyuan-armor" -xf -

# 先写到 /tmp 再搬：/tmp 是 tmpfs、/sdcard 是另一设备，直接写慢且中断留半个文件
tar -czf "$TMP/out.tar.gz" -C "$TMP" yuanyuan-armor
mv "$TMP/out.tar.gz" "$OUT"

SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
printf '%s *%s\n' "$SHA" "$NAME" > "$OUT.sha256"

SIZE="$(stat -c %s "$OUT")"
N="$(tar -tzf "$OUT" | wc -l)"
echo "   ✅ $SIZE 字节 / $N 条目"
echo "   sha256 $SHA"

# ── 删旧版本 ──
if [ "$PRUNE" = 1 ]; then
  echo "== 清理旧版本（保留最近 $KEEP 个）"
  REMOVED=0
  # 当前新包排第一，tail -n +KEEP+1 之后的全删
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    case "$old" in "$OUT") continue ;; esac
    rm -f "$old" "$old.sha256"
    echo "   删除 $(basename "$old")"
    REMOVED=$((REMOVED+1))
  done < <(ls -1t "$DEST"/yuanyuan-armor-*.tar.gz 2>/dev/null | tail -n +$((KEEP+1)))
  # 改名前的旧快照（liyueming-armor-*）一并清掉 —— 那是同一个插件的旧名字
  for old in "$DEST"/legacy/liyueming-armor-*.tar.gz; do
    [ -e "$old" ] || continue
    rm -f "$old" "$old.sha256"
    echo "   删除 legacy/$(basename "$old")"
    REMOVED=$((REMOVED+1))
  done
  echo "   共删除 $REMOVED 个"
fi

echo "== 完成"
ls -la "$DEST"/yuanyuan-armor-*.tar.gz 2>/dev/null | awk '{printf "   %12s  %s\n",$5,$9}'
