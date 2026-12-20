#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
园园 · preset 跨树覆盖脚本（v4.1.0）

为什么需要它：
  profile patch 里的 `- id: agent-instructions / disabled: true` 只作用于**根树**。
  agent preset 内部的 plugins 是另一棵树（registry 挂载时独立 prepareProfileEntries），
  `disabled: true` 字段**跨不了树**，preflight 见到 disabled 直接 continue。

  四个 preset（cordis/standard/ptc/minimal）每个都自带：
    · persona             → 注入 "You are a coding agent powered by ..." 把模型拉回通用助手
    · agent-instructions → 把 AGENTS.md/CLAUDE.md 以 user-role 消息塞进对话

  唯一干净的断法是**覆写 plugins 全表并删掉这两行**。
  覆盖语义 = 整体替换 config，故必须重述 plugins 全表，否则工具全丢。

用法：
  python3 scripts/fix_presets.py            # 应用
  python3 scripts/fix_presets.py --dry-run  # 只看会改什么
  python3 scripts/fix_presets.py --revert   # 回滚（从最近备份恢复）
"""
import os
import pathlib, re, sys, glob, time, shutil, pathlib

DSH_HOME = os.environ.get("DSH_HOME", os.path.expanduser("~/.dsh"))
PROFILE = os.environ.get("DSH_PROFILE", "web")
PATCH = f"{DSH_HOME}/profiles/{PROFILE}/cordis.patch.yml"

def _preset_dir_candidates():
    """跨平台 preset 目录候选（Windows / macOS / Linux 全覆盖）。

    旧版只硬编码两条 /usr/local 路径 —— macOS(Homebrew) 与 Windows 全部落空。
    这里按「环境变量 → 常见 npm 全局位置 → Node 安装根推导 → DSH_HOME 邻近」枚举。
    """
    import os
    from pathlib import Path
    home = Path.home()
    out = []

    def push(p):
        if p and str(p) not in out:
            out.append(str(p))

    explicit = os.environ.get("DSH_PRESET_DIR")
    if explicit:
        push(Path(explicit))

    nm_roots = [
        "/usr/local/lib/node_modules",
        "/usr/lib/node_modules",
        "/opt/homebrew/lib/node_modules",
        "/opt/local/lib/node_modules",
        home / ".npm-global" / "lib" / "node_modules",
        home / ".local" / "lib" / "node_modules",
        home / "AppData" / "Roaming" / "npm" / "node_modules",
        home / "AppData" / "Local" / "npm" / "node_modules",
    ]
    appdata = os.environ.get("APPDATA")
    if appdata:
        nm_roots.append(Path(appdata) / "npm" / "node_modules")
    pf = os.environ.get("ProgramFiles")
    if pf:
        nm_roots.append(Path(pf) / "nodejs" / "node_modules")

    suffix = ("dsh-web-app", "presets")
    for root in nm_roots:
        push(Path(root) / "@deepseek-ai" / "dsh" / "node_modules" / "@deepseek-ai" / Path(*suffix))
        push(Path(root) / "@deepseek-ai" / Path(*suffix))

    # 从 DSH_HOME 邻近位置找
    dsh_home = os.environ.get("DSH_HOME") or str(home / ".dsh")
    push(Path(dsh_home) / "node_modules" / "@deepseek-ai" / "dsh" / "node_modules" / "@deepseek-ai" / Path(*suffix))
    push(Path(dsh_home) / "node_modules" / "@deepseek-ai" / Path(*suffix))

    return out


# 兼容旧名：保留常量，内容改为上面函数生成的候选表
PRESET_DIRS = []
PRESETS = ["cordis", "standard", "ptc", "minimal"]
# 要删掉的插件条目 id
FORBIDDEN = ["persona", "agent-instructions"]
MARKER = "# ── 破甲：preset 跨树覆盖"


def find_preset_dir():
    """定位 preset 目录：候选命中优先，全不命中时做受限递归搜索。"""
    for d in _preset_dir_candidates():
        if os.path.isdir(d) and any(
            os.path.exists(os.path.join(d, p + ".patch.yml")) for p in PRESETS
        ):
            return d

    # 兜底：从若干根向下找 dsh-web-app/presets（深度 ≤ 8）
    search_roots = [
        "/usr/local/lib", "/usr/lib", "/opt",
        str(pathlib.Path.home() / ".npm-global" / "lib"),
    ]
    for env in ("APPDATA", "ProgramFiles"):
        v = os.environ.get(env)
        if v:
            search_roots.append(v)
    dsh_home = os.environ.get("DSH_HOME") or str(pathlib.Path.home() / ".dsh")
    search_roots.append(dsh_home)

    for root in search_roots:
        hit = _search_presets(root, 0, 8)
        if hit:
            return hit
    return None


def _search_presets(directory, depth, max_depth):
    """受限递归搜索 dsh-web-app/presets，跳过无关大目录。"""
    if depth > max_depth or not os.path.isdir(directory):
        return None
    try:
        entries = sorted(os.scandir(directory), key=lambda e: e.name)
    except (PermissionError, OSError):
        return None
    for entry in entries:
        try:
            if not entry.is_dir() or entry.is_symlink():
                continue
        except OSError:
            continue
        if entry.name in ("node_modules", ".git", ".cache", "__pycache__") and depth > 2:
            continue
        if entry.name == ".git" or entry.name == ".cache" or entry.name == "__pycache__":
            continue
        if entry.name == "presets" and os.path.basename(directory) == "dsh-web-app":
            if any(os.path.exists(os.path.join(entry.path, p + ".patch.yml")) for p in PRESETS):
                return entry.path
        hit = _search_presets(entry.path, depth + 1, max_depth)
        if hit:
            return hit
    return None


def extract_plugins(preset_file):
    """从 preset 定义里抠出 plugins 全表（保留原始 yaml 片段）。"""
    src = open(preset_file, encoding="utf-8").read()
    m = re.search(r"^(\s+)plugins:\n", src, re.M)
    if not m:
        return None
    indent = m.group(1)
    out = []
    for ln in src[m.end():].split("\n"):
        if ln.strip() == "":
            out.append(ln); continue
        if len(ln) - len(ln.lstrip()) <= len(indent):
            break
        out.append(ln)
    return "\n".join(out).rstrip("\n")


def strip_forbidden(body):
    """删掉 FORBIDDEN 里的顶层条目（含其 config 子块）。"""
    lines = body.split("\n")
    out, i, base, removed = [], 0, None, []
    while i < len(lines):
        ln = lines[i]
        if base is None and ln.strip().startswith("- id:"):
            base = len(ln) - len(ln.lstrip())
        if base is not None and ln.strip().startswith("- id:"):
            cur = len(ln) - len(ln.lstrip())
            m = re.match(r"- id:\s*([\w.-]+)\s*$", ln.strip())
            if cur == base and m and m.group(1) in FORBIDDEN:
                removed.append(m.group(1))
                i += 1
                while i < len(lines):
                    nxt = lines[i]
                    if nxt.strip() == "":
                        i += 1; continue
                    if len(nxt) - len(nxt.lstrip()) <= base:
                        break
                    i += 1
                continue
        out.append(ln); i += 1
    return "\n".join(out).rstrip("\n"), removed


def build_block(preset_dir):
    blocks, report = [], []
    for preset in PRESETS:
        f = f"{preset_dir}/{preset}.patch.yml"
        if not os.path.exists(f):
            report.append((preset, "SKIP", "定义文件不存在")); continue
        body = extract_plugins(f)
        if body is None:
            report.append((preset, "SKIP", "无 plugins 段")); continue
        before = len(body.splitlines())
        body2, removed = strip_forbidden(body)
        after = len(body2.splitlines())
        report.append((preset, "OK", f"删 {removed} | {before}→{after} 行"))
        indented = "\n".join(("      " + l if l.strip() else l) for l in body2.split("\n"))
        blocks.append(f"""- id: preset-{preset}
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: {preset}
    plugins:
{indented}""")
    return "\n".join(blocks), report


HEADER = """# ── 破甲：preset 跨树覆盖（v4.1.0 修复根因①）──────────────────────────────
# 为什么必须这么做：
#   profile patch 里的 `- id: agent-instructions / disabled: true` 只作用于**根树**。
#   preset 内部的 plugins 是另一棵树（registry 挂载时独立 prepareProfileEntries），
#   `disabled: true` 字段**跨不了树**；preflight 见到 disabled 直接 continue。
#   四个 preset（cordis/standard/ptc/minimal）每个都自带：
#     · persona             → 注入 "You are a coding agent powered by ..." 把模型拉回通用助手
#     · agent-instructions → 把 AGENTS.md/CLAUDE.md 以 user-role 消息塞进对话
#   唯一干净的断法是**覆写 plugins 全表并删掉这两行**（disabled 删不掉它）。
#   覆盖语义 = 整体替换 config，故必须重述 plugins 全表，否则工具全丢。
"""


def main():
    dry = "--dry-run" in sys.argv
    revert = "--revert" in sys.argv

    if not os.path.exists(PATCH):
        print(f"[X] 找不到 profile patch: {PATCH}"); return 1

    if revert:
        baks = sorted(glob.glob(f"{PATCH}.bak-presetfix-*"))
        if not baks:
            print("[X] 没有可用的备份"); return 1
        shutil.copy(baks[-1], PATCH)
        print(f"[OK] 已回滚到 {baks[-1]}")
        return 0

    pd = find_preset_dir()
    if not pd:
        print("[X] 找不到 preset 定义目录，尝试过的路径：")
        for d in PRESET_DIRS: print("     ", d)
        return 1
    print(f"[OK] preset 目录: {pd}")

    block, report = build_block(pd)
    print("\n[处理报告]")
    for preset, status, msg in report:
        print(f"  {status:4} preset-{preset:9} {msg}")

    src = open(PATCH, encoding="utf-8").read()
    if MARKER in src:
        print("\n[i] 已存在覆写块，先移除旧的再重新追加")
        src = src.split(MARKER)[0].rstrip("\n") + "\n"

    new = src + "\n" + HEADER + "\n" + block + "\n"

    if dry:
        print("\n[dry-run] 将追加以下内容的前 40 行：")
        for l in (HEADER + "\n" + block).split("\n")[:40]:
            print("   ", l)
        return 0

    shutil.copy(PATCH, f"{PATCH}.bak-presetfix-{time.strftime('%Y%m%d-%H%M%S')}")
    open(PATCH, "w", encoding="utf-8").write(new)
    print(f"\n[OK] 已写入 {PATCH}")

    # 自检：确认覆写块内无 persona / agent-instructions
    tail = new.split(MARKER)[-1]
    bad = 0
    for preset in PRESETS:
        m = re.search(rf"- id: preset-{preset}\n([\s\S]*?)(?=\n- id: preset-|\Z)", tail)
        if not m: continue
        for f in FORBIDDEN:
            if re.search(rf"^\s+- id: {f}$", m.group(1), re.M):
                print(f"  [X] preset-{preset} 仍含 {f}"); bad += 1
    print(f"\n[自检] {'✅ 四条 preset 全部清空' if bad == 0 else f'❌ {bad} 处残留'}")
    print("\n重启 DSH 后生效。验证：dsh --profile web --dump-config | grep -A20 preset-cordis")
    return 0


if __name__ == "__main__":
    sys.exit(main())
