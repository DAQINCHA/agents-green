# agents-green

`~/.agents` 工具链的唯一入口：在一个自包含目录里装好 **Claude Code / Codex CLI / Antigravity / Pi / CodeBuddy** 五个命令行 AI，
连同要用的便携 Node 运行时（Antigravity 是独立二进制，不需要 Node），再把 `claude`、`codex`、`agy`、`pi`、`codebuddy`（CodeBuddy 另带短名 `cbc`）、以及 `node`、`npm`、`npx` 暴露成普通命令。

一个核心文件 + 三个极薄启动壳，零第三方依赖，只写 `AGENTS_HOME` 内部和入口目录（Windows 另加当前用户 PATH），不碰系统自带的 node/npm。
装完后入口目录会多一个 **`agg`** 快捷命令：任意目录敲 `agg` 就能进菜单，原始脚本文件夹删了也不影响。

## 支持平台

| 系统 | 架构 | 启动壳 |
|---|---|---|
| macOS | arm64（Apple Silicon）/ x64（Intel） | `agents-green.command` |
| Linux / WSL | x64 / arm64（常规 glibc 发行版） | `agents-green.sh` |
| Windows 10/11 | x64 / arm64 | `agents-green.cmd` |

Alpine / musl 环境会在下载前明确报错，不会硬装一个跑不起来的 glibc 版 Node。

## 文件结构

```
agents-green/
├── agents-green.mjs        ← 唯一业务核心，零第三方依赖，只用 Node 内置模块
├── agents-green.command    ← macOS 启动壳（双击 / 命令行）
├── agents-green.sh         ← Linux / WSL 启动壳
├── agents-green.cmd        ← Windows 启动壳（CRLF 换行）
└── README.md
```

三个启动壳只做三件事：找到可用的 Node → 没有就下载一个便携版 → 把参数原样交给 `agents-green.mjs`。
所以只带「本壳 + `.mjs`」两个文件也能在目标机跑起来，不需要 Node、Python、Git 之类的任何前置。

## 它解决什么问题

同时用几个 AI CLI 时，常见麻烦是：Node 版本互相打架、`npm install -g` 污染全局、
换机或迁移后命令入口全部失效。这里把整套东西收进一个目录：

```
~/.agents/                      ← AGENTS_HOME
├── .dependencies/
│   ├── agents-green/           # 收编的自身副本，供 agg 长期调用
│   │   ├── agents-green.mjs
│   │   └── agents-green.sh / .command / .cmd
│   ├── node/bin/node           # 便携 Node（Windows 是 .dependencies\node\node.exe）
│   ├── npm/                    # 便携 npm（全平台同布局）
│   ├── .npm-cache/             # npm 缓存也锁在这里
│   └── .platform               # 记录安装时的平台，如 darwin-arm64、win32-x64
├── bin/                        # 仅 Windows：.cmd 入口（含 agg.cmd）+ Git Bash 用的无后缀 sh 伴生入口
├── claude/node_modules/.bin/claude
├── codex/node_modules/.bin/codex
├── antigravity/
│   ├── agy                     # 独立 Go 二进制（Windows 上是 agy.exe），命令名仍是 agy
│   └── .version                # 安装时记下的版本号，离线也能显示当前版本
├── pi/node_modules/.bin/pi
└── codebuddy/node_modules/.bin/codebuddy
```

Antigravity 的安装目录叫 `antigravity/`，但命令名保持 `agy` 不变。旧版本留在 `agy/` 里的内容，
会在下次 `install` / `setup` / `update` 时自动改名迁移为 `antigravity/`，不需要手动处理。

登录态不在这个目录里：`~/.claude`、`~/.codex`、`~/.pi`、`~/.codebuddy`，以及 Antigravity 的系统钥匙串和 `~/.gemini/antigravity-cli`。所以删掉 `~/.agents` 重装，登录状态仍然在。

## 用法

macOS 双击 `agents-green.command` 进入交互菜单（安装 / 更新 / 卸载 / 设置环境），或者走命令行：

```bash
./agents-green.command                                  # 交互菜单（macOS）
./agents-green.sh                                       # 交互菜单（Linux / WSL）
agents-green.cmd                                        # 交互菜单（Windows）

./agents-green.command install                          # 装全部（Node + 五个 AI）
./agents-green.command install --force claude           # 只覆盖重装 Claude Code
./agents-green.command install --force agy              # 只覆盖重装 Antigravity
./agents-green.command install --force codebuddy        # 只覆盖重装 CodeBuddy
./agents-green.command setup                            # 迁移后修复 / 重建命令入口
./agents-green.command update                           # 交互式更新菜单
./agents-green.command update 1                         # 只更新 Claude Code（1-5 依次为 Claude / Codex / Antigravity / Pi / CodeBuddy）
./agents-green.command update 3                         # 只更新 Antigravity
./agents-green.command update all                       # 更新五个 AI
./agents-green.command update runtime                   # 只更新 Node / npm（等价 update 7）
./agents-green.command update check                     # 只看版本状态，不更新
./agents-green.command uninstall --dry-run all          # 预览卸载会删什么
./agents-green.command uninstall --dry-run agy          # 只预览卸载 Antigravity 会删什么
./agents-green.command uninstall all                    # 卸载（会先备份）
```

Windows 上把 `./agents-green.command` 换成 `agents-green.cmd` 即可，参数完全一致；
Linux 上用 `./agents-green.sh`。也可以直接 `node agents-green.mjs …` 调用核心。
`agy` 也可以写成 `antigravity`（`install` / `uninstall` 都认），两者是同一个组件。

`--help` 打印跨平台帮助；没有可用的 Node 时，启动壳会先打印简版帮助再退出，不联网。

## `agg` 快捷入口

`install`（未设 `SKIP_LINKS=1`）和 `setup` 会把脚本自身复制一份到 `$AGENTS_HOME/.dependencies/agents-green/`，
并在入口目录生成 `agg`。之后不用记脚本放在哪，任意目录都能用：

```bash
agg                                                     # 交互菜单
agg install --force claude                              # 只覆盖重装 Claude Code
agg update                                              # 交互式更新
agg update all                                          # 更新五个 AI
agg update runtime                                      # 只更新 Node / npm
agg setup                                               # 迁移后修复 / 重建入口
agg uninstall --dry-run all                             # 预览全部卸载
agg uninstall all                                       # 卸载（会先备份）
```

- **原始文件夹删了也能用**：`agg` 只转发到 `.dependencies/agents-green/` 里的副本，不依赖你最初下载脚本的位置。
- **macOS 退出不暂停**：Unix 的 `agg` 调 `agents-green.sh` 而不是 `.command`，所以不会触发双击壳的「按回车确认退出」。
- **Windows 用直接跳转**：`agg.cmd` 不带 `call`，把控制权直接交给托管副本，这样 `agg uninstall all` 才能把自己一起删掉；
  卸载收尾由临时交接脚本完成——删 `node.exe`、托管副本里的脚本、非空则保留的目录，最后自删交接文件。
- **自定义 `AGENTS_HOME`**：`agg` 里记下了安装时的目录；换目录重装后会自动更新。
- **不抢外来文件**：入口目录里已有的同名 `agg` / `agg.cmd` 若不是本脚本写的，先备份成 `.bak`（已有 `.bak` 就加时间戳），绝不静默覆盖。
- **反推安装根**：当脚本自己就在 `<root>/.dependencies/agents-green` 里运行时，`setup` 会自动把 `<root>` 认作 `AGENTS_HOME`。

## 动作说明

| 动作 | 做什么 |
|---|---|
| `install [--force] [all\|claude\|codex\|agy\|pi\|codebuddy]` | 下载便携 Node + npm，装五个 AI，把脚本收编到 `.dependencies`、生成 `agg`，建命令入口，最后在「模拟无 node 的干净环境」里实测每个命令能否运行 |
| `setup` | 不下载任何东西，只检查架构、清 quarantine（仅 macOS）、同步自身副本、按本机实际装了的组件重建入口（含 `agg`）。用于目录迁移、换机 rsync 之后 |
| `update [1-7\|all\|check\|runtime]` | 1-5 是五个 AI，6 是全部，7 是运行时（同 `runtime`）；四个 Node CLI 逐个 `npm install @latest`，Antigravity 走 manifest + sha512；`runtime` 单独升 Node/npm，带下载→验证→替换→失败回滚的完整流程 |
| `uninstall [--dry-run\|--yes\|--no-backup] [all\|claude\|codex\|agy\|pi\|codebuddy]` | 只删脚本自己生成的文件和入口（含 `agg` 与托管副本），保留 `AGENTS_HOME` 目录本身及其他内容 |

几个刻意的设计：

- **入口不认人**：入口目录里已有的同名文件若不是本脚本写的，一律先备份成 `.bak`（已有 `.bak` 就加时间戳），绝不静默覆盖。`agg` 也守同一条规矩。
- **`agg` 自收编**：建入口前先把脚本同步到 `.dependencies/agents-green/`（已是托管目录里运行则跳过，不覆盖自己）。Unix 上 `.mjs` / `.sh` / `.command` 保持 `755`。装入口后还会用干净环境跑一次 `agg --help` 验证。
- **一个包的多个命令名全部转发**：CodeBuddy 的包声明了 `codebuddy`、`cbc`、`codebuddy-code`、`cbc-prewarm`、`codebuddy-lowmem`，这里转发常用的 `codebuddy` 和 `cbc`。清单只在 `entryNames()` 里写一份，安装、卸载、校验共用，所以卸载不会留下孤儿入口。
- **Windows 不用 `.bin` 里的 sh 脚本**：`node_modules\.bin\<cmd>` 在 Windows 上是 Bash 脚本，`node.exe` 跑它会报错。核心会读包的 `package.json` 的 `bin` 字段，解析出真实入口（如 `node_modules\@openai\codex\bin\codex.js`）再交给便携 `node.exe`；Claude Code 优先用自带的 `claude.exe`，找不到才退回 `.bin\claude.cmd`。每个 `.cmd` 旁边还会在 `%AGENTS_HOME%\bin` 写一个无后缀 `#!/bin/sh` 伴生入口，Git Bash 里也能直接敲命令。
- **CodeBuddy 的自动更新被固定关掉**：它自带自动更新，会绕过这里的版本管理；入口里写死了 `DISABLE_AUTOUPDATER=1`（`cbc` 入口同样带这行），升版本一律走 `update`。
- **Antigravity 完全收编**：独立 Go 二进制（下载约 86 MB，解压后约 220 MB，不依赖 Node），入口直接 `exec` 它，不带 Node 路径。下载走 manifest 里**原样**的 `url` 字段，用 `sha512` 校验通过才落地；Windows 的 manifest 直接给 `.exe`，校验后跑一次 `--version` 就复制成 `agy.exe`，不经过 tar；其它平台解包找 `antigravity` 改名成 `agy`。版本记在 `$AGENTS_HOME/antigravity/.version`，离线也能显示（旧 `agy/.version` 仍能读取，目录会在写入前自动迁移）。它的自动更新也被入口写死 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 关掉。
- **Windows 用户 PATH 用注册表维护**：读 `HKCU\Environment` 的 `Path` 时取**未展开**的原始值，保留你自己的 `%JAVA_HOME%` 这类变量，去重后以 `ExpandString` 写回，再广播 `WM_SETTINGCHANGE` 让新开的终端立刻生效。全程不用 `setx`——它会把超过 1024 字符的 PATH 截断。
- **Windows 运行时替换靠交接脚本**：`node.exe` 正被自己占用时没法原地替换，核心会把「换文件 + 验证 + 失败回滚」写成临时 `.cmd`，用退出码 `88`（菜单里继续）或 `89`（CLI 直接结束）交给启动壳执行，执行完再重新进入菜单，用户看不到中断。
- **Windows 卸载也走交接脚本**：`agg uninstall all` 时正在运行的是托管副本里的 `agents-green.cmd`，删除动作交给退出码 `89` 的临时交接脚本（不带 `call` 直接跳转），由它删 `node.exe`、托管脚本、空目录后自删，避免「找不到批处理文件」报错。
- **`agg` 依赖托管副本**：Unix 上 `agg` 指向 `.dependencies/agents-green/agents-green.sh`，Windows 上指向 `.dependencies/agents-green/agents-green.cmd`；这两个文件由 `install` / `setup` 同步，所以不要单独手动删托管目录。
- **卸载默认先备份**：把 `README.md`、`agents-green.mjs`、三个启动壳、`.dependencies/agents-green/` 里的托管副本、四个 `package.json` / `package-lock.json`、`antigravity/.version`（旧 `agy/.version` 若存在也一并备份）打包到 `AGENTS_HOME/.backups/`；备份失败就停止卸载，不动任何东西。确实不要备份时必须显式写 `--no-backup`。
- **运行时更新可回滚**：先下载并验证新版本，再一次性替换；任何一步失败都恢复原 Node/npm，备份留在临时目录里不自动删。
- **卸载只删自己的东西**：`claude/`、`codex/`、`pi/`、`codebuddy/` 目录里只清 `node_modules`、`package.json`、锁文件；`antigravity/`（以及可能残留的旧 `agy/`）里只清二进制和 `.version`；`.dependencies/agents-green/` 只删同步进去的四个脚本，目录非空就保留。你自己放进去的文件会让对应目录被保留。入口里的 `agg`（Windows 含 `agg.cmd` 与 Git Bash 伴生 `agg`）也会一并清理。Windows 全部卸载时还会把 `%AGENTS_HOME%\bin` 从用户 PATH 里摘掉（不动其他项）。

## 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `AGENTS_HOME` | 安装根目录，任意可写绝对路径 | `~/.agents`（Windows：`%USERPROFILE%\.agents`） |
| `NODE_VER` / `NPM_VER` | 指定 Node / npm 版本 | 自动取最新 LTS / latest |
| `CLAUDE_VER` / `CODEX_VER` / `PI_VER` / `CODEBUDDY_VER` | 指定四个 Node AI 的版本 | `latest` |
| `AGY_VER` | 指定 Antigravity 版本；只接受 `latest` 或留空（manifest 只给最新版，旧版没有可靠下载地址） | `latest` |
| `SKIP_AGENTS=1` | `install` 只装 Node/npm 运行时 | — |
| `SKIP_LINKS=1` | `install` 不建命令入口 | — |
| `NO_NODE_LINK=1` | `setup` 不暴露 `node`/`npm`/`npx` | — |
| `AGENTS_BIN_DIR` | 指定入口目录，跳过自动探测（测试用；Windows 下同时跳过用户 PATH 修改） | 见下 |

入口目录怎么选：

- **macOS**：`/opt/homebrew/bin` → `/usr/local/bin` → `~/.local/bin`
- **Linux / WSL**：`/usr/local/bin`（存在且可写）→ `~/.local/bin`（不存在会自动建）
- **Windows**：`%AGENTS_HOME%\bin`

落在 `~/.local/bin` 时，macOS 会提示该目录通常不被 Magpie 等 GUI 应用扫描；Linux 会提示把它加进 `~/.bashrc` / `~/.zshrc`（不输出 macOS 专属提示）。

## 平台差异与限制

- **要联网**：nodejs.org 与 registry.npmjs.org 都要能访问；装 Antigravity 还需要 `storage.googleapis.com` 和 `antigravity-cli-auto-updater-*.run.app` 可达。首次装全部约 1 GB。下载与查询优先走系统 `curl`（Windows 10/11 自带 `curl.exe`），天然吃 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（含 SOCKS5）；没有 curl 时回退 Node 内置 `fetch`。
- **解压**：`.tar.gz` 用 `tar -xzf`；Windows 的 Node 包是 `.zip`，优先 `tar -xf`，失败回退 PowerShell `Expand-Archive`。目录复制统一用 Node 内置 `fs.cpSync`，不再依赖 macOS 专属的 `ditto`。
- **quarantine 只在 macOS 处理**：`setup` 会检查并 `xattr -cr`，其他平台跳过。
- **Alpine / musl 不支持**：官方 Node 二进制是 glibc 版，装上去也跑不起来，启动壳和核心都会在下载前报错并给出替代方案。
- **Windows 的 Claude Code 需要 Git for Windows**：安装或 `setup` 涉及 `claude` 时，若既没有 `git.exe` 也没有常见 Git Bash 路径，会给一条黄色提示（不阻断安装）。
- **Windows 不抢占系统 node**：如果 PATH 里已有 `AGENTS_HOME` 之外的 `node.exe`，就跳过 `node` / `npm` / `npx` 入口，只暴露五个 AI。
- **Antigravity 不依赖 Node**：它是个独立 Go 二进制，不是 npm 包（npm 上的同名包是空壳占位），因此不能 `npm install`；脚本直接 `exec`。
- **Antigravity 的登录态**：在系统钥匙串和 `~/.gemini/antigravity-cli/`，不在 `AGENTS_HOME` 内，卸载不会动它们。
- **CodeBuddy 要 Node 18.20 以上**：它本身就是个 Node 程序，全靠目录里的便携 Node 拉起，不需要系统装 Node。
- 首次运行 `claude` / `codex` / `agy` / `pi` / `codebuddy` 会引导登录。
- 旧版 macOS 安装可以直接升级：便携运行时路径仍然是 `.dependencies/node/bin/node` 与 `.dependencies/npm/bin/npm-cli.js`，`setup` 能识别现有目录，不用重装。

## 本文件在哪

这份是**仓库里的源**，不是运行必需的位置——核心用启动壳传进来的目录定位自身，`setup` 会在脚本所在目录和 `~/.agents` 之间自动识别安装根，
所以放在任意目录都能跑。`install` / `setup` 还会把这份源收编到 `$AGENTS_HOME/.dependencies/agents-green/` 供 `agg` 使用，
收编之后原始文件夹可以随便移动或删除。
