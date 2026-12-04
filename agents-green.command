#!/bin/sh
# agents-green 启动脚本 — macOS / Linux / WSL 极薄引导壳
#
# 真正干活的是同目录的 agents-green.mjs（零第三方依赖的原生 Node 核心）。
# 本壳只做三件事：找到可用的 Node → 没有就装一个便携版 → 把参数原样交给核心。
# macOS 用 agents-green.command（内容相同，便于双击）。
#
# 用法：
#   ./agents-green.sh                          交互菜单
#   ./agents-green.sh install [--force] [all|claude|codex|agy|pi|codebuddy]
#   ./agents-green.sh setup
#   ./agents-green.sh update [1-7|all|check|runtime]
#   ./agents-green.sh uninstall [--dry-run|--yes|--no-backup] [all|claude|codex|agy|pi|codebuddy]
#   ./agents-green.sh -h | --help | help
#
# 环境变量：AGENTS_HOME / NODE_VER / NPM_VER / CLAUDE_VER / CODEX_VER / PI_VER /
#           CODEBUDDY_VER / AGY_VER / SKIP_AGENTS / SKIP_LINKS / NO_NODE_LINK / AGENTS_BIN_DIR

set -u

# ---- 定位自身与核心文件（不依赖 readlink -f，macOS 自带 readlink 没有 -f）
SELF_FILE=$0
while [ -L "$SELF_FILE" ]; do
  _link=$(readlink "$SELF_FILE" 2>/dev/null) || break
  [ -n "$_link" ] || break
  case $_link in
    /*) SELF_FILE=$_link ;;
    *) SELF_FILE=$(cd "$(dirname "$SELF_FILE")" 2>/dev/null && pwd -P)/$_link ;;
  esac
done
SELF_DIR=$(cd "$(dirname "$SELF_FILE")" 2>/dev/null && pwd -P)
unset _link
CORE=$SELF_DIR/agents-green.mjs

if [ ! -f "$CORE" ]; then
  printf '缺少核心文件：%s\n' "$CORE" >&2
  printf '请把 agents-green.mjs 与本启动脚本放在同一目录。\n' >&2
  exit 1
fi

# ---- 透传给核心
AGENTS_GREEN_SELF_DIR=$SELF_DIR
AGENTS_GREEN_LAUNCHER=$(basename "$0")
AGENTS_GREEN_HOME_SET=${AGENTS_HOME:+1}
NODE_USE_ENV_PROXY=1
export AGENTS_GREEN_SELF_DIR AGENTS_GREEN_LAUNCHER AGENTS_GREEN_HOME_SET NODE_USE_ENV_PROXY

# ---- 已有便携运行时的候选安装根
if [ -n "${AGENTS_HOME:-}" ]; then
  HOME_CANDIDATE=$AGENTS_HOME
elif [ -x "$SELF_DIR/.dependencies/node/bin/node" ]; then
  HOME_CANDIDATE=$SELF_DIR
else
  HOME_CANDIDATE=${HOME:-}/.agents
fi
PORTABLE_NODE=$HOME_CANDIDATE/.dependencies/node/bin/node

# ---- 第一层：便携 Node
if [ -x "$PORTABLE_NODE" ] && "$PORTABLE_NODE" -v >/dev/null 2>&1; then
  exec "$PORTABLE_NODE" "$CORE" "$@"
fi

# ---- 第二层：系统 Node（主版本 >= 20 才用）
if command -v node >/dev/null 2>&1; then
  _v=$(node -v 2>/dev/null | sed 's/^v//')
  _maj=${_v%%.*}
  case $_maj in
    ''|*[!0-9]*) ;;
    *) [ "$_maj" -ge 20 ] && exec node "$CORE" "$@" ;;
  esac
fi

# ---- 第三层：先应付帮助，再自动准备便携 Node
case ${1:-} in
  -h|--help|help)
    cat <<EOF
agents-green — 便携 Node 尚未就绪，先给你一份简版帮助

用法：
  ./$AGENTS_GREEN_LAUNCHER                          交互菜单
  ./$AGENTS_GREEN_LAUNCHER install [--force] [all|claude|codex|agy|pi|codebuddy]
  ./$AGENTS_GREEN_LAUNCHER setup
  ./$AGENTS_GREEN_LAUNCHER update [1-7|all|check|runtime]
  ./$AGENTS_GREEN_LAUNCHER uninstall [--dry-run|--yes|--no-backup] [all|claude|codex|agy|pi|codebuddy]
  ./$AGENTS_GREEN_LAUNCHER -h | --help | help

第一次跑其它命令时会自动下载 Node LTS 到 \$AGENTS_HOME/.dependencies（默认 ~/.agents）。
EOF
    exit 0
    ;;
esac

_os=$(uname -s 2>/dev/null)
case $_os in
  Darwin) _os=darwin ;;
  Linux)  _os=linux ;;
  *)
    printf '不支持的系统：%s（仅支持 macOS / Linux，Windows 请用 agents-green.cmd）\n' "$_os" >&2
    exit 1
    ;;
esac

_arch=$(uname -m 2>/dev/null)
case $_arch in
  arm64|aarch64) _arch=arm64 ;;
  x86_64|amd64)  _arch=x64 ;;
  *)
    printf '不支持的架构：%s（仅支持 64 位 arm64 / x64）\n' "$_arch" >&2
    exit 1
    ;;
esac

if [ "$_os" = "linux" ]; then
  if [ -f /etc/alpine-release ] || ldd --version 2>&1 | head -1 | grep -qi musl; then
    printf '检测到 Alpine / musl 环境，暂不支持。\n' >&2
    printf '官方 Node 二进制是 glibc 版本，装在 musl 上无法运行。\n' >&2
    printf '可选方案：换用 Debian/Ubuntu 等 glibc 发行版，或自行用 apk 安装 node 后重试。\n' >&2
    exit 1
  fi
fi

if ! command -v curl >/dev/null 2>&1; then
  printf '缺少 curl，无法下载便携 Node。请先安装 curl 再重试。\n' >&2
  exit 1
fi
if ! command -v tar >/dev/null 2>&1; then
  printf '缺少 tar，无法解压 Node。请先安装 tar 再重试。\n' >&2
  exit 1
fi

printf '未找到可用的 Node，正在准备便携运行时…\n'

_ver=$(curl -fsSL --max-time 20 https://nodejs.org/dist/index.json 2>/dev/null \
  | tr '{' '\n' | grep -E '"lts"[[:space:]]*:[[:space:]]*"' | head -1 \
  | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"v\([0-9][^"]*\)".*/\1/p')
_ver=${_ver:-22.14.0}

_tmp=$(mktemp -d 2>/dev/null) || _tmp=${TMPDIR:-/tmp}/agents-green-boot.$$
mkdir -p "$_tmp" 2>/dev/null
trap 'rm -rf "$_tmp"' EXIT HUP INT TERM

printf '下载 Node LTS v%s（约 50 MB）…\n' "$_ver"
if [ -t 2 ]; then
  _progress=--progress-bar
else
  _progress=-sS
fi
if ! curl -fL "$_progress" -o "$_tmp/node.tar.gz" \
     "https://nodejs.org/dist/v$_ver/node-v$_ver-$_os-$_arch.tar.gz"; then
  printf 'Node 下载失败，请检查网络或代理后重试。\n' >&2
  exit 1
fi

if ! tar -xzf "$_tmp/node.tar.gz" -C "$_tmp"; then
  printf 'Node 解压失败。\n' >&2
  exit 1
fi

if [ ! -f "$_tmp/node-v$_ver-$_os-$_arch/bin/node" ]; then
  printf '下载包里没找到 node 二进制（版本或架构不匹配）。\n' >&2
  exit 1
fi

mkdir -p "$HOME_CANDIDATE/.dependencies/node/bin" 2>/dev/null || {
  printf '无法创建目录：%s/.dependencies/node/bin\n' "$HOME_CANDIDATE" >&2
  exit 1
}
cp "$_tmp/node-v$_ver-$_os-$_arch/bin/node" "$PORTABLE_NODE" || {
  printf '复制 node 失败：%s\n' "$PORTABLE_NODE" >&2
  exit 1
}
chmod +x "$PORTABLE_NODE" 2>/dev/null
printf '%s-%s\n' "$_os" "$_arch" > "$HOME_CANDIDATE/.dependencies/.platform" 2>/dev/null

# exec 会替换当前进程，EXIT trap 不再执行，先自己把临时目录收掉
rm -rf "$_tmp" 2>/dev/null
trap - EXIT HUP INT TERM 2>/dev/null

exec "$PORTABLE_NODE" "$CORE" "$@"
