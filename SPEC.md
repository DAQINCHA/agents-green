# agents-green 跨平台改造规格书（SPEC）

## 1. 改造目标

将 `tools/agents-green` 从「仅限 macOS Apple Silicon 的单文件 Bash 脚本」改造为「**零第三方依赖、跨三大系统、不限 64 位 ARM/x86**」的便携工具链管理入口：

- **支持平台（6 种 64 位组合）**：
  - macOS：`arm64`（Apple Silicon）、`x64`（Intel）
  - Linux（含 WSL）：`x64`（x86_64）、`arm64`（aarch64）—— 常规 glibc 发行版；检测到 Alpine/musl 或不支持的架构时明确报错提示，不强行安装
  - Windows（原生 CMD / PowerShell / Windows Terminal，兼顾 Git Bash）：`x64`、`arm64`
- **架构路线（方案 B：单一原生 Node 核心 + 各平台极薄引导壳）**：
  - `agents-green.mjs`：唯一跨平台业务核心，**零第三方依赖**，仅使用 Node.js 内置模块（`node:fs`、`node:path`、`node:os`、`node:crypto`、`node:child_process`、`node:readline` 等）。
  - `agents-green.command`：macOS 双击/命令行极薄引导壳（可执行，保留原双击体验）。
  - `agents-green.sh`：Linux / WSL 命令行极薄引导壳（可执行，内容可与 `.command` 保持一致以便任意平台单配 `.mjs` 独立携带）。
  - `agents-green.cmd`：Windows 双击/命令行极薄引导壳（**CRLF 换行**，UTF-8 输出，支持 Windows 文件锁交接协议）。
  - `README.md`：同步更新跨平台用法、目录结构、平台差异与限制说明。

## 2. 强制红线（必须严格遵守）

1. **零新增依赖**：禁止创建 `package.json` 第三方依赖、禁止引入构建工具或测试框架。
2. **不新增测试文件或临时验证脚本**：不建 `test/`、不留临时 demo。
3. **不擅自 `git commit` / `git push`**，完成后由审查方统一检查与提交。
4. **向后兼容已有 macOS `~/.agents` 目录**：Unix 下便携运行时路径继续保持 `$AGENTS_HOME/.dependencies/node/bin/node` 和 `$AGENTS_HOME/.dependencies/npm/bin/npm-cli.js`，老用户升级脚本后可直接识别现有安装，无需重装。
5. **100% 保留原有全部功能、CLI 参数、环境变量与安全护栏**：不能缩水或省略任何一项。

## 3. 极薄引导壳规格

### 3.1 Unix 引导壳（`agents-green.command` 与 `agents-green.sh`）

两个文件保持各自独立可用（只带「本壳 + `agents-green.mjs`」即可在目标机运行），`chmod +x`，LF 换行，兼容 macOS 自带 Bash 3.2 与常见 Linux Bash：

1. 定位脚本真实目录 `SELF_DIR`（解析软链）并定位 `CORE="$SELF_DIR/agents-green.mjs"`；找不到则报错退出。
2. 透传环境变量给核心：
   - `AGENTS_GREEN_SELF_DIR="$SELF_DIR"`
   - `AGENTS_GREEN_LAUNCHER="$(basename "$0")"`
   - `AGENTS_GREEN_HOME_SET="${AGENTS_HOME:+1}"`
   - `NODE_USE_ENV_PROXY=1`（兼容 Node 24 原生代理感知）
3. 确定用于寻找已有便携 Node 的候选 `HOME_CANDIDATE`：若 `AGENTS_HOME` 已设则用它；否则优先判断 `$SELF_DIR` 是否像安装根（含 `.dependencies/node/bin/node`），否则 `$HOME/.agents`。
4. 按三层优先级找可用 Node 执行 `CORE`：
   - **第一层**：`$HOME_CANDIDATE/.dependencies/node/bin/node` 存在且可执行，且运行 `-v` 成功（确认架构匹配）。
   - **第二层**：系统 `PATH` 里已有 `node` 且主版本 `>= 20`（仅用来运行 `agents-green.mjs` 自身，绝不替代安装阶段生成的便携 Node，也避免执行 `--help` / `uninstall --dry-run` / 打开菜单前就强行下载 50MB）。
   - **第三层**（前两者皆无）：
     - 若第一个参数是 `-h` / `--help` / `help`，直接打印简洁帮助并退出，**不联网下载**。
     - 否则自动识别系统（`Darwin`→`darwin`，`Linux`→`linux`）与架构（`arm64`/`aarch64`→`arm64`，`x86_64`/`amd64`→`x64`），Linux 下若检测到 Alpine/musl（`/etc/alpine-release` 或 `ldd --version` 含 `musl`）则报错退出；检查 `curl`、`tar`；自动拉取最新 Node LTS（失败回落默认版本，如 `24.13.0` 或动态解析 `https://nodejs.org/dist/index.json` 中最新 LTS，解析失败回落有效 LTS 版本如 `22.14.0`——**注意原脚本 `24.22.1` 可能是占位，建议校验或用当前真实存在的 LTS 兜底，但优先在线解析**）下载 `node-v<VER>-<os>-<arch>.tar.gz`，解压复制 `bin/node` 到目标 `$AGENTS_HOME/.dependencies/node/bin/node` 并 `chmod +x`、写入 `.dependencies/.platform`，再 `exec` 运行 `agents-green.mjs "$@"`。
5. `exec "$RUNNER_NODE" "$CORE" "$@"`。

### 3.2 Windows 引导壳（`agents-green.cmd`）

CRLF 换行，开箱兼容 Windows 10/11（无需装 Git / Python / Node，仅使用系统自带 `cmd` + `powershell.exe` + `tar.exe` / `Expand-Archive`）：

1. `@echo off` + `setlocal EnableExtensions EnableDelayedExpansion` + `chcp 65001 >nul`（确保中文不乱码）。
2. 定位 `%~dp0`（去末尾反斜杠）作为 `SELF_DIR`，定位 `CORE=%SELF_DIR%\agents-green.mjs`；找不到则报错暂停退出。
3. 透传：
   - `AGENTS_GREEN_SELF_DIR=%SELF_DIR%`
   - `AGENTS_GREEN_LAUNCHER=%~nx0`
   - `AGENTS_GREEN_HOME_SET`（若调用前已设 `AGENTS_HOME` 则为 `1`，否则为空）
   - `NODE_USE_ENV_PROXY=1`
   - `AGENTS_GREEN_HANDOFF_FILE=%TEMP%\agents-green-handoff-%RANDOM%-%RANDOM%.cmd`（用于文件锁交接）
4. 按三层优先级找可用 `node.exe`：
   - **第一层**：候选安装根下的 `.dependencies\node\node.exe` 存在且可跑 `-v`。
   - **第二层**：系统 `PATH` 里已有 `node.exe` 且主版本 `>= 20`。
   - **第三层**（前两者皆无）：
     - 若第一个参数是 `-h` / `--help` / `help` / `/?`，直接打印帮助并退出。
     - 否则调用内联 `powershell -NoProfile -ExecutionPolicy Bypass -Command "..."` 检测架构（`PROCESSOR_ARCHITECTURE` / `PROCESSOR_ARCHITEW6432`：`ARM64`→`arm64`，`AMD64`→`x64`，32 位报错退出），从 `https://nodejs.org/dist/index.json` 解析最新 LTS，下载 `node-v<VER>-win-<arch>.zip` 到临时目录，用 `tar.exe -xf`（失败回退 `Expand-Archive`）解压，复制 `node.exe` 到 `%TARGET_HOME%\.dependencies\node\node.exe`，写 `.platform`（`win32-x64` 或 `win32-arm64`），清理临时目录。
5. **Windows 文件占用锁交接循环（关键设计）**：
   ```bat
   :run_core
   if exist "%AGENTS_GREEN_HANDOFF_FILE%" del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
   "%RUNNER_NODE%" "%CORE%" %*
   set "RC=%errorlevel%"
   if "%RC%"=="88" (
     if exist "%AGENTS_GREEN_HANDOFF_FILE%" (
       call "%AGENTS_GREEN_HANDOFF_FILE%"
       del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
     )
     goto pick_runner_and_run_core
   )
   if "%RC%"=="89" (
     if exist "%AGENTS_GREEN_HANDOFF_FILE%" (
       call "%AGENTS_GREEN_HANDOFF_FILE%"
       del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
     )
     set "RC=0"
   )
   ```
   - 退出码 `88`：交接脚本执行完成后重新定位 `RUNNER_NODE` 并重新进入 `agents-green.mjs`（用于交互菜单里 `update runtime` 替换自身 `node.exe` 后无缝继续留在菜单）。
   - 退出码 `89`：交接脚本执行完成后结束（用于 CLI 单次 `update runtime` 或 `uninstall all` 删除被锁的 `node.exe`）。
   - 交接脚本若失败返回非 0，透传错误码。

## 4. 跨平台核心（`agents-green.mjs`）完整规格

### 4.1 支持的平台映射表

| `process.platform` | `process.arch` | 平台标签 | Node 下载包 | Node 解包后二进制相对路径 | Antigravity Manifest | Antigravity 包形式 |
|---|---|---|---|---|---|---|
| `darwin` | `arm64` | `macOS (arm64)` | `node-v${v}-darwin-arm64.tar.gz` | `node-v${v}-darwin-arm64/bin/node` | `darwin_arm64.json` | `.tar.gz`（含 `antigravity`） |
| `darwin` | `x64` | `macOS (x64)` | `node-v${v}-darwin-x64.tar.gz` | `node-v${v}-darwin-x64/bin/node` | `darwin_amd64.json` | `.tar.gz`（含 `antigravity`） |
| `linux` | `x64` | `Linux (x64)` | `node-v${v}-linux-x64.tar.gz` | `node-v${v}-linux-x64/bin/node` | `linux_amd64.json` | `.tar.gz`（含 `antigravity`） |
| `linux` | `arm64` | `Linux (arm64)` | `node-v${v}-linux-arm64.tar.gz` | `node-v${v}-linux-arm64/bin/node` | `linux_arm64.json` | `.tar.gz`（含 `antigravity`） |
| `win32` | `x64` | `Windows (x64)` | `node-v${v}-win-x64.zip` | `node-v${v}-win-x64/node.exe` | `windows_amd64.json` | 直接 `.exe`（无需解压） |
| `win32` | `arm64` | `Windows (arm64)` | `node-v${v}-win-arm64.zip` | `node-v${v}-win-arm64/node.exe` | `windows_arm64.json` | 直接 `.exe`（无需解压） |

- Antigravity manifest 基址：`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${manifestFile}`
- 下载 Antigravity 时**必须原样使用 manifest 返回的 `url` 字段**（不可自行拼接），并用 Node `node:crypto` 流式计算 `sha512` 校验，不区分大小写对比。
- Windows 下载的 Antigravity URL 以 `.exe` 结尾时，校验 `sha512` 通过后直接执行 `--version` 验证可执行性，再复制为 `$AGENTS_HOME/agy/agy.exe`（不再调用 `tar`）；`.tar.gz` 结尾时走解压找 `antigravity` 二进制 → `chmod +x` → `--version` 验证 → 复制为 `$AGENTS_HOME/agy/agy`。

### 4.2 路径约定与便携运行时位置

- 默认 `AGENTS_HOME`：`path.join(os.homedir(), '.agents')`
- 便携 Node：
  - Unix：`$AGENTS_HOME/.dependencies/node/bin/node`
  - Windows：`%AGENTS_HOME%\.dependencies\node\node.exe`
- 便携 npm CLI（全平台统一）：`$AGENTS_HOME/.dependencies/npm/bin/npm-cli.js`
- 便携 npx CLI（全平台统一）：`$AGENTS_HOME/.dependencies/npm/bin/npx-cli.js`
- npm 缓存（全平台统一）：`$AGENTS_HOME/.dependencies/.npm-cache`
- 平台标记文件：`$AGENTS_HOME/.dependencies/.platform`（内容如 `darwin-arm64` / `linux-x64` / `win32-x64`）
- Antigravity 二进制：
  - Unix：`$AGENTS_HOME/agy/agy`
  - Windows：`%AGENTS_HOME%\agy\agy.exe`
- 版本记录：`$AGENTS_HOME/agy/.version`

### 4.3 五个组件定义与入口解析（重点：避免 Windows `node_modules/.bin` 坑）

四个 npm 组件：
1. `claude` (`Claude Code`)：`@anthropic-ai/claude-code`，`package.json` 必须含 `"allowScripts": { "@anthropic-ai/claude-code": true }`
2. `codex` (`Codex CLI`)：`@openai/codex`
3. `pi` (`Pi`)：`@earendil-works/pi-coding-agent`，`package.json` 必须含 `"allowScripts": { "koffi": true, "protobufjs": true, "@google/genai": true }`
4. `codebuddy` (`CodeBuddy`)：`@tencent-ai/codebuddy-code`，对外暴露两个命令名：`codebuddy` 和 `cbc`

第五个独立组件：
5. `agy` (`Antigravity`)：独立 Go 二进制，不依赖 Node。

**关键跨平台解析规则（防止 Windows 跑 JS 报错）**：
- 在 Windows 上，`node_modules\.bin\<cmd>` 是 Bash 脚本而非 JS，**不能**用 `node.exe node_modules\.bin\codex` 执行！
- 统一实现一个辅助函数 `resolvePackageBin(compKey, binName)`：读取 `$AGENTS_HOME/<compKey>/node_modules/<pkg>/package.json` 的 `bin` 字段，解析出真实入口文件路径（例如 `node_modules/@openai/codex/bin/codex.js`、`node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`、`node_modules/@tencent-ai/codebuddy-code/bin/codebuddy`、`node_modules/@anthropic-ai/claude-code/bin/claude.exe`）。
  - 对于 `claude`：
    - Unix：继续优先直接执行 `$AGENTS_HOME/claude/node_modules/.bin/claude`（原生二进制）。
    - Windows：优先直接执行解析出的 `claude.exe`（即 `node_modules\@anthropic-ai\claude-code\bin\claude.exe`），若路径不存在则回退 `call "%AGENTS_HOME%\claude\node_modules\.bin\claude.cmd" %*`。
  - 对于 `codex` / `pi` / `codebuddy`（含 `cbc`）：
    - Unix：既可直接用 `$AGENTS_HOME/<comp>/node_modules/.bin/<name>`（保持与原脚本一致），也可使用解析出的真实路径。
    - Windows：一律用 `"%NODE%" "<resolved_real_bin_path>" %*` 直接交给便携 `node.exe` 执行！
  - `codebuddy` 与 `cbc` 入口固定写入 `DISABLE_AUTOUPDATER=1`；`agy` 入口固定写入 `AGY_CLI_DISABLE_AUTO_UPDATE=true`。

### 4.4 命令入口目录与写入规则

1. **macOS**（与原脚本完全一致）：
   - 优先 `AGENTS_BIN_DIR`，其次 `/opt/homebrew/bin`、`/usr/local/bin`、`~/.local/bin`。
   - 写 `#!/bin/sh` 原子 wrapper（带 `# agents-green: <name> -> <AGENTS_HOME>` 注释头）；外来同名入口先备份为 `.bak`（冲突加时间戳）。
   - `node` 创建软链（不覆盖已有非本脚本的 `node`/`npm`/`npx`），`npm`/`npx` 写带 `npm_config_cache` 的 wrapper。
   - 若落在 `~/.local/bin`，保留 Magpie 扫描提示与 `sudo cp` 参考命令。

2. **Linux / WSL**：
   - 优先 `AGENTS_BIN_DIR`，其次 `/usr/local/bin`（仅当目录存在且可写），否则 `~/.local/bin`（不存在则自动创建）。
   - 写 `#!/bin/sh` 原子 wrapper + `node` 软链 + 备份外来入口逻辑（同 macOS）。
   - 若所选目录不在当前 `PATH` 中，明确提示将其加入 `~/.bashrc` / `~/.zshrc`（不输出 macOS 专属的 Magpie / Homebrew 提示）。

3. **Windows**：
   - 入口目录优先 `AGENTS_BIN_DIR`，默认 `$AGENTS_HOME\bin`。
   - 写入 `.cmd` 原子 wrapper（CRLF 换行，含 `:: agents-green: <name> -> <AGENTS_HOME>` 标记）：
     - `claude.cmd`、`codex.cmd`、`agy.cmd`、`pi.cmd`、`codebuddy.cmd`、`cbc.cmd`
     - 若未设 `NO_NODE_LINK=1`：写入 `node.cmd`、`npm.cmd`、`npx.cmd`（同样检测 `binDir` 内是否已有非本脚本的同名文件，有则备份 `.bak`；另外若系统已有其他 `node.exe` 在 `PATH` 中且不在 `AGENTS_HOME` 内，给出提示并跳过写 `node.cmd`/`npm.cmd`/`npx.cmd`，保持“不抢占系统已有 node”原则）。
   - **同时在 `$AGENTS_HOME\bin` 写入无后缀的 `#!/bin/sh` 伴生入口**（含 `# agents-green: <name> -> <AGENTS_HOME>` 标记），方便 Windows 上使用 Git Bash 时直接敲命令也能识别；卸载时一并识别并清理干净。
   - **自动维护当前用户级 `PATH`（无需管理员权限，绝不使用会截断长路径的 `setx`）**：
     - 通过 PowerShell 操作 `HKCU:\Environment` 的 `Path`（读取未展开原始值 `GetValue('Path', '', 'DoNotExpandEnvironmentNames')`，保留用户原有的 `%...%` 变量；按 `;` 归一化去重后以 `ExpandString` 写回，并发送 `WM_SETTINGCHANGE` 广播让新开终端立刻生效）。
     - 若指定了测试用的 `AGENTS_BIN_DIR`（非默认 `$AGENTS_HOME\bin`），不要修改用户真实注册表 `PATH`（避免测试/临时部署污染环境），仅打印提示。
     - `uninstall all` 时自动从用户 `PATH` 中移除 `$AGENTS_HOME\bin`（不动任何其他项）。
   - **Windows 下的 Claude Code 额外提示**：安装或 `setup` 包含 `claude` 时，检测 `git.exe` / 常见 Git Bash 路径是否存在，若未找到则输出黄色提示（不阻断安装），告知用户 Claude Code 在 Windows 运行需要安装 Git for Windows。

### 4.5 网络下载、代理兼容与解压

- **代理兼容（重要）**：下载文件与请求远端 JSON（Node 版本列表、npm latest、Antigravity manifest）时：
  - 优先调用系统 `curl`（Windows 10/11 自带 `curl.exe`，Unix 自带 `curl`），天然兼容 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含 SOCKS5）以及 `--progress-bar` 进度条；
  - 若环境没有 `curl`，回退 Node 内置 `fetch`（带超时控制与流式写入）。
- **解压**：
  - `.tar.gz`：使用 `tar -xzf <file> -C <dir>`（Windows 10/11 系统目录自带 `tar.exe`）。
  - `.zip`（Windows Node 包）：优先 `tar -xf <file> -C <dir>`，失败回退 PowerShell `Expand-Archive -LiteralPath ... -DestinationPath ... -Force`。
- **目录复制**：全部使用 Node 内置 `fs.cpSync(src, dst, { recursive: true, force: true })`，彻底移除 macOS 专属 `ditto`。
- **quarantine 清理**：仅在 `process.platform === 'darwin'` 时执行 `xattr -p com.apple.quarantine` / `xattr -cr`，其他平台跳过。

### 4.6 完整功能清单与交互菜单

1. **交互菜单与 CLI 分发**：
   - 与原脚本完全一致：`menu`（默认）、`install [--force] [all|claude|codex|agy|pi|codebuddy]`、`setup`、`update [1-7|all|check|runtime]`、`uninstall [--dry-run|--yes|-y|--no-backup] [all|claude|codex|agy|pi|codebuddy]`、`-h|--help|help`。
   - 状态表展示：`Node.js`、`npm`、分隔虚线、`Claude Code`、`Codex CLI`、`Antigravity`、`Pi`、`CodeBuddy`；使用基于**终端显示宽度**（全角宽 2、半角宽 1）的 `padVisual()` 函数对齐列宽，三端显示整齐不错位。
   - 并行查版本：用 `Promise.all` 并行查询四个 npm 组件和 Antigravity 最新版，离线或超时时优雅降级显示「最新版未知」。
2. **安装与覆盖确认**：
   - `install` 阶段提前把便携 Node 目录插入子进程 `PATH`（保证 `claude` 等包的 `postinstall` 脚本能找到 `node`）。
   - 已有安装时交互模式弹窗确认 `[y/n]`，非交互模式提示加 `--force`。
   - 装完在**模拟无系统 Node 的干净环境**里逐一实测 `node --version` 和每个入口命令的 `--version`（Unix 构造极简 `PATH`；Windows 构造只含 `binDir` 与 `SystemRoot\System32`、`SystemRoot` 的极简 `PATH` + 必需系统变量 `SystemRoot`/`ComSpec`/`USERPROFILE`/`TEMP`/`TMP`/`PATHEXT`）。
3. **迁移修复（`setup`）**：
   - 自动在 `AGENTS_GREEN_SELF_DIR` 和默认 `~/.agents` 间探测安装根（未显式设 `AGENTS_HOME` 时）。
   - 核对 `.dependencies/.platform`（若存在）并实测运行便携 `node -v`，跨平台/跨架构不匹配时清晰报错中止。
   - 仅 macOS 执行 `clear_quarantine`；按当前实际存在的组件重建入口并做干净环境实测。
4. **更新（`update`）**：
   - `1-5` 对应五个 AI、`6`/`all` 更新全部、`7`/`runtime` 更新 Node/npm、`check` 只查状态。
   - `update_agy`：下载 → `sha512` 校验 → 解包/验证 → 备份旧二进制 → 替换 → 失败回滚；Windows 下若 `agy.exe` 被占用（`EBUSY`/`EPERM`），明确提示关闭正在运行的 Antigravity 窗口并回滚，不留半成品。
   - `update_runtime`：下载验证新 Node / 新 npm → 备份旧版 → 原子替换 → 失败回滚。
     - Unix：进程内直接完成替换与验证。
     - Windows：当当前运行中的 `process.execPath` 就是即将被替换的便携 `node.exe` 时，在完成下载、解压、验证新 `node.exe`、准备新 `npm` 目录、备份旧 `node.exe` 之后，写出 `AGENTS_GREEN_HANDOFF_FILE`（完成 `move /y` 替换 `node.exe` 与 `npm` 目录、验证版本、失败恢复、清理临时目录），然后退出码 `88`（菜单模式）或 `89`（CLI 模式）交由 `agents-green.cmd` 完成最后一步替换！
5. **卸载（`uninstall`）**：
   - 安全护栏：拒绝在空路径、根目录（`/` 或盘符根如 `C:\`）、`HOME` 本身或 `HOME` 的上级目录上操作。
   - 单个组件卸载与全部卸载均支持 `--dry-run`、`--yes`/`-y`、`--no-backup`。
   - 全部卸载默认先备份脚本与各组件 `package.json`/`package-lock.json`/`agy/.version`（打包进 `$AGENTS_HOME/.backups/`，包含当前存在的 `README.md`、`agents-green.mjs`、`agents-green.command`、`agents-green.sh`、`agents-green.cmd`）；备份失败立即中止卸载。
   - 只清理本脚本生成的入口和目录内容，保留 `$AGENTS_HOME` 本身和用户自己放入的其他文件；Windows 全部卸载时同步清理用户级 `PATH` 里的 `$AGENTS_HOME\bin`，若 `node.exe` 因自身运行被锁，写出 `AGENTS_GREEN_HANDOFF_FILE` 并退出 `89` 由 `agents-green.cmd` 收尾删除 `node.exe` 及空目录。

## 5. 验收清单

CodeBuddy 完成后需自行核对并在回复中汇报：
1. `node --check agents-green.mjs` 通过。
2. `bash -n agents-green.command` 与 `bash -n agents-green.sh` 均通过，且均有可执行权限（`chmod +x`）。
3. `agents-green.cmd` 为 CRLF 换行，无语法错漏、无 `setx` 截断风险。
4. 在本机（macOS）实际执行只读命令验证：`./agents-green.command --help`、`./agents-green.sh --help`、`./agents-green.command uninstall --dry-run all`（配合临时空/模拟路径或现有 `~/.agents` 只读预览），确认无运行时报错且完全兼容现有 macOS 环境。
5. `README.md` 已同步更新跨平台使用说明、目录结构、架构与限制。
6. 未新增任何第三方依赖、临时脚本或测试文件，未擅自 `git commit` / `git push`。


## 6. 快捷入口 `agg` 规格（做法 1：收编进 `$AGENTS_HOME`）

### 6.1 目标与体验

- 在 `install`（全部或单组件，未设 `SKIP_LINKS=1`）和 `setup` 建立命令入口时，同步将本工具收编一份到 `$AGENTS_HOME/.dependencies/agents-green/`，并在入口目录中生成 **`agg`** 快捷命令。
- 装完后，用户在任意目录、任意终端敲 `agg` 即可进入交互菜单；敲 `agg update` / `agg setup` / `agg install ...` / `agg uninstall ...` 等价于直接运行脚本；即使最初下载或存放脚本的文件夹被删除或移动，`agg` 依然可用。
- 在终端里直接敲 `agg` 退出时，不触发 macOS `.command` 双击专用的「按回车确认退出脚本...」暂停。

### 6.2 托管副本目录与同步规则（`syncSelfCopy()`）

- 托管路径：`$AGENTS_HOME/.dependencies/agents-green/`。
- 在 `install` 和 `setup` 建立入口前执行 `syncSelfCopy()`：
  - 若当前 `SELF_DIR` 解析真实路径后与托管路径相同（即用户正在直接通过 `agg` 跑 `setup`/`install`），跳过复制，不覆盖自身。
  - 否则创建托管目录，复制 `SELF_DIR` 中存在的 `agents-green.mjs`、`agents-green.sh`、`agents-green.command`、`agents-green.cmd`（缺哪个跳过哪个，但 `agents-green.mjs` 必须成功），在 Unix 上对 `.mjs`、`.sh`、`.command` 保持 `0o755` 可执行权限。
- `resolveAgentsHome()` 增强：若 `SELF_DIR` 正好是 `<root>/.dependencies/agents-green`，自动将 `<root>` 纳入安装根探测候选列表。

### 6.3 各平台 `agg` 入口格式

入口生成同样受「外来文件先备份 `.bak`、绝不静默覆盖」护栏保护，且带标准 `agents-green: agg -> <AGENTS_HOME>` 标记：

1. **macOS / Linux / WSL**（`$binDir/agg`）：
   ```sh
   #!/bin/sh
   # agents-green: agg -> <AGENTS_HOME>
   export AGENTS_HOME="${AGENTS_HOME:-<AGENTS_HOME>}"
   exec "<AGENTS_HOME>/.dependencies/agents-green/agents-green.sh" "$@"
   ```
   （说明：调用 `agents-green.sh` 而非 `.command`，使 macOS 终端下 `agg` 退出不触发双击暂停；且若用户安装到自定义 `AGENTS_HOME`，`agg` 能自动记住该目录。）

2. **Windows**（`$binDir/agg.cmd` + `$binDir/agg` Git Bash 伴生入口）：
   - `agg.cmd`（CRLF 换行，**不用 `call`**，直接交出控制权以兼容 `agg uninstall all` 自删 `agg.cmd`）：
     ```bat
     @echo off
     :: agents-green: agg.cmd -> <AGENTS_HOME>
     setlocal
     if not defined AGENTS_HOME set "AGENTS_HOME=<AGENTS_HOME>"
     "<AGENTS_HOME>\.dependencies\agents-green\agents-green.cmd" %*
     ```
   - `agg`（Git Bash 伴生无后缀入口）：
     ```sh
     #!/bin/sh
     # agents-green: agg -> <AGENTS_HOME>
     export AGENTS_HOME="${AGENTS_HOME:-<AGENTS_HOME>}"
     export AGENTS_GREEN_SELF_DIR="<AGENTS_HOME>/.dependencies/agents-green"
     export AGENTS_GREEN_LAUNCHER="agg"
     exec "<gitBashPath(pNode())>" "<gitBashPath(AGENTS_HOME/.dependencies/agents-green/agents-green.mjs)>" "$@"
     ```

3. **Windows 引导壳 `agents-green.cmd` 的 `RC == 89` 自清理增强**：
   - 当用户通过 `agg uninstall all` 卸载全部时，正在执行的是 `$AGENTS_HOME\.dependencies\agents-green\agents-green.cmd`。
   - `agents-green.cmd` 捕获 `RC == 89` 时，改为**直接跳转（不带 `call`）**执行 `"%AGENTS_GREEN_HANDOFF_FILE%"`，不再返回 `agents-green.cmd`；
   - `uninstallAction` 生成的 Windows 交接脚本里，负责删除 `node.exe`、`agents-green` 托管目录里的脚本文件（`agents-green.mjs`、`agents-green.cmd`、`agents-green.sh`、`agents-green.command`）、非递归 `rmdir` 空目录（`agents-green`、`node`、`.dependencies`），最后一行用 `(goto) 2>nul & del /f /q "%~f0"` 自我删除交接临时文件。这样即使通过 `agg uninstall all` 卸载也不会报「找不到批处理文件」，也不会误删用户自放文件。

### 6.4 校验、卸载与文档同步

- `verifyCommands`：建了入口后顺手用干净环境跑一次 `agg --help`（仅检查退出码为 0），验证 `agg` 入口可用。
- `uninstallAction`：
  - `entryKeys` 加入 `'agg'`，`--dry-run` 与正式卸载均识别并清理 `agg`（Windows 含 `agg.cmd` 与伴生 `agg`）；
  - `.dependencies` 清理列表加入 `'agents-green'`（只删其中本脚本同步的文件并尝试非递归 `rmdir`，非空则保留；Windows 下若当前正运行其中的 `agents-green.cmd`，交由 `RC=89` 交接脚本在退出后清理）；
  - 备份清单兼容 `.dependencies/agents-green/agents-green.mjs` 与对应启动壳；
  - 全部卸载后的 PATH 残留验证也包含 `agg`。
- 更新 `installAction` / `setupAction` 结束提示、`printHelp()` 和 `README.md`，说明装完即可在任意目录敲 `agg` 进入菜单或执行子命令。
