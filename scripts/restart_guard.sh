#!/usr/bin/env bash
# 园园 · 重启守卫
#
# 为什么需要它：
#   插件是**进程加载**的 —— 改完文件，正在跑的进程仍持有旧版代码。
#   不重启就会出现「文件是新的、行为是旧的」的错配，
#   典型症状：报 Cannot read properties of undefined，或旧 bug 死灰复燃。
#
# 判定方式：比对插件文件 mtime 与宿主进程启动时间。
set -uo pipefail

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
# PID 文件候选：跨平台 + 跨宿主版本命名
#   web 版 / 桌面版 / 移动版命名不同，位置也有差异。
PID_NAMES=(".dsha-web.pid" ".dsha-desktop.pid" ".dsha.pid" ".dsha-app.pid" ".dsh-web.pid" ".dsh.pid")
PID_CANDIDATES=()
for _n in "${PID_NAMES[@]}"; do
  PID_CANDIDATES+=("$HOME/$_n")
  PID_CANDIDATES+=("$DSH_HOME/$_n")
done
for _dir in "$DSH_HOME"/profiles/*/; do
  for _n in "${PID_NAMES[@]}"; do
    PID_CANDIDATES+=("${_dir}$_n")
  done
done
PIDFILE=""
for c in "${PID_CANDIDATES[@]}"; do
  if [[ -f "$c" ]] && [[ "$(tr -d '[:space:]' < "$c")" =~ ^[0-9]+$ ]]; then
    PIDFILE="$c"; break
  fi
done

RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; NC=$'\033[0m'

# 最新改动时间（取插件目录里最新的常规文件）
NEWEST=$(find "$PLUGIN_DIR" -type f \
  -not -path '*/node_modules/*' -not -name '*.bak*' -not -name '*.tmp' \
  -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1)
NEWEST_TS="${NEWEST%% *}"
NEWEST_FILE="${NEWEST#* }"

if [[ -z "$NEWEST_TS" ]]; then
  echo "${YEL}[!]${NC} 无法读取插件文件时间，跳过重启检查"
  exit 0
fi

# 宿主进程启动时间
PID=""
[[ -f "$PIDFILE" ]] && PID="$(cat "$PIDFILE" 2>/dev/null | tr -d '[:space:]')"
PROC_TS=0
if [[ -n "$PID" ]]; then
  if [[ -d "/proc/$PID" ]]; then
    # Linux / Android：/proc/<pid> 的 mtime 即进程创建时间
    PROC_TS="$(stat -c %Y "/proc/$PID" 2>/dev/null || echo 0)"
  elif command -v ps >/dev/null 2>&1; then
    # macOS / 其它 BSD：ps 取启动时间
    _lstart="$(ps -p "$PID" -o lstart= 2>/dev/null | sed 's/^ *//')"
    if [[ -n "$_lstart" ]]; then
      PROC_TS="$(date -j -f "%a %b %d %T %Y" "$_lstart" +%s 2>/dev/null || echo 0)"
    fi
  fi
  # 进程不存活则清空
  if [[ "$PROC_TS" == "0" ]] && ! kill -0 "$PID" 2>/dev/null; then
    PID=""
  fi
fi

M_NEWEST=$(printf '%.0f' "$NEWEST_TS")
M_PROC=$(printf '%.0f' "$PROC_TS")

echo
if [[ "$PROC_TS" -eq 0 ]]; then
  echo "${YEL}════════════════════════════════════════════════════════════${NC}"
  echo "${YEL}  ⚠ 未能定位运行中的 DSH 进程（PID 文件缺失或进程已停）${NC}"
  echo "${YEL}  启动 DSH 后新版本才会生效。${NC}"
  echo "${YEL}════════════════════════════════════════════════════════════${NC}"
  exit 0
fi

if [[ "$M_NEWEST" -gt "$M_PROC" ]]; then
  echo "${RED}════════════════════════════════════════════════════════════${NC}"
  echo "${RED}  ⛔ 必须重启 DSH，否则会出现错配错误${NC}"
  echo "${RED}════════════════════════════════════════════════════════════${NC}"
  echo
  echo "  插件改动时间 : $(date -d "@$M_NEWEST" '+%Y-%m-%d %H:%M:%S')"
  echo "  进程启动时间 : $(date -d "@$M_PROC"   '+%Y-%m-%d %H:%M:%S')"
  echo "  运行中 PID   : $PID"
  echo "  最新改动文件 : ${NEWEST_FILE#$PLUGIN_DIR/}"
  echo
  echo "  为什么必须重启：插件是进程加载的，改完文件后正在跑的进程"
  echo "  仍持有旧版代码 —— 会出现「文件是新的、行为是旧的」错配，"
  echo "  典型症状就是 ${RED}Cannot read properties of undefined (reading 'kind')${NC}。"
  echo
  echo "  重启方式（任选）："
  echo "    · Web 版：刷新页面（Ctrl/Cmd + Shift + R 强刷）"
  echo "    · 重启进程：kill $PID 后重新启动 dsh"
  echo "    · 桌面版：关闭后重新打开"
  echo
  exit 2
fi

echo "${GRN}[OK]${NC} 进程已加载最新代码（插件 mtime $(date -d "@$M_NEWEST" '+%H:%M:%S') ≤ 进程启动 $(date -d "@$M_PROC" '+%H:%M:%S')）"
exit 0
