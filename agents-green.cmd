@echo off
rem agents-green.cmd - Windows 极薄引导壳（CRLF 换行，UTF-8 输出）
rem
rem 真正干活的是同目录的 agents-green.mjs（零第三方依赖的原生 Node 核心）。
rem 本壳只做三件事：找到可用的 node.exe -> 没有就装一个便携版 -> 把参数原样交给核心。
rem 另外负责 Windows 特有的文件占用锁交接（核心退出码 88 / 89）。
rem
rem 用法：
rem   agents-green.cmd                          交互菜单
rem   agents-green.cmd install [--force] [all^|claude^|codex^|agy^|pi^|codebuddy]
rem   agents-green.cmd setup
rem   agents-green.cmd update [1-7^|all^|check^|runtime]
rem   agents-green.cmd uninstall [--dry-run^|--yes^|--no-backup] [all^|claude^|codex^|agy^|pi^|codebuddy]
rem   agents-green.cmd -h ^| --help ^| help
rem
rem 环境变量：AGENTS_HOME / NODE_VER / NPM_VER / CLAUDE_VER / CODEX_VER / PI_VER /
rem           CODEBUDDY_VER / AGY_VER / SKIP_AGENTS / SKIP_LINKS / NO_NODE_LINK / AGENTS_BIN_DIR

setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>&1

set "SELF_DIR=%~dp0"
if "%SELF_DIR:~-1%"=="\" set "SELF_DIR=%SELF_DIR:~0,-1%"
set "CORE=%SELF_DIR%\agents-green.mjs"

if not exist "%CORE%" (
  echo 缺少核心文件：%CORE%
  echo 请把 agents-green.mjs 与本启动脚本放在同一目录。
  pause
  exit /b 1
)

set "AGENTS_GREEN_SELF_DIR=%SELF_DIR%"
set "AGENTS_GREEN_LAUNCHER=%~nx0"
set "AGENTS_GREEN_HOME_SET="
if defined AGENTS_HOME set "AGENTS_GREEN_HOME_SET=1"
set "NODE_USE_ENV_PROXY=1"
set "AGENTS_GREEN_HANDOFF_FILE=%TEMP%\agents-green-handoff-%RANDOM%-%RANDOM%.cmd"
set "AG_FIRST_ARG=%~1"

rem ---- 已有便携运行时的候选安装根
if defined AGENTS_HOME (
  set "HOME_CANDIDATE=%AGENTS_HOME%"
) else if exist "%SELF_DIR%\.dependencies\node\node.exe" (
  set "HOME_CANDIDATE=%SELF_DIR%"
) else (
  set "HOME_CANDIDATE=%USERPROFILE%\.agents"
)

rem ================================================================ 选运行时
:pick_runner_and_run_core
set "RUNNER_NODE="

rem 第一层：便携 Node
if exist "%HOME_CANDIDATE%\.dependencies\node\node.exe" (
  "%HOME_CANDIDATE%\.dependencies\node\node.exe" -v >nul 2>&1 && set "RUNNER_NODE=%HOME_CANDIDATE%\.dependencies\node\node.exe"
)

rem 第二层：系统 PATH 里的 node.exe（主版本 >= 20）
if not defined RUNNER_NODE (
  for /f "delims=" %%P in ('where node.exe 2^>nul') do (
    if not defined RUNNER_NODE (
      for /f "usebackq tokens=1 delims=." %%M in (`cmd /c ""%%P" -v" 2^>nul`) do (
        set "AG_MAJ=%%M"
        set "AG_MAJ=!AG_MAJ:v=!"
        if defined AG_MAJ (
          set "AG_MAJ_OK=1"
          for /f "delims=0123456789" %%X in ("!AG_MAJ!") do set "AG_MAJ_OK="
          if defined AG_MAJ_OK if !AG_MAJ! GEQ 20 set "RUNNER_NODE=%%P"
        )
      )
    )
  )
)

rem 第三层：自动准备便携 Node
if not defined RUNNER_NODE call :bootstrap_node
if defined AG_BOOT_HELP exit /b 0

if not defined RUNNER_NODE (
  echo 无法获得可用的 Node.js 运行时，已停止。
  exit /b 1
)

rem ================================================================ 跑核心
:run_core
if exist "%AGENTS_GREEN_HANDOFF_FILE%" del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
"%RUNNER_NODE%" "%CORE%" %*
set "RC=%errorlevel%"

if "%RC%"=="88" (
  if exist "%AGENTS_GREEN_HANDOFF_FILE%" (
    call "%AGENTS_GREEN_HANDOFF_FILE%"
    set "HO_RC=!errorlevel!"
    del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
    if not "!HO_RC!"=="0" (
      set "RC=!HO_RC!"
      goto :finish
    )
  )
  goto :pick_runner_and_run_core
)

if "%RC%"=="89" (
  if exist "%AGENTS_GREEN_HANDOFF_FILE%" (
    call "%AGENTS_GREEN_HANDOFF_FILE%"
    set "HO_RC=!errorlevel!"
    del /f /q "%AGENTS_GREEN_HANDOFF_FILE%" >nul 2>&1
    if not "!HO_RC!"=="0" set "RC=!HO_RC!"
    if "!RC!"=="89" set "RC=0"
  ) else (
    set "RC=0"
  )
)

:finish
rem 双击运行时（cmd /c 启动）停一下，别让窗口一闪就关；终端里运行则直接退出
if not "%~1"=="" goto :finish_end
echo(%cmdcmdline%| find /i "%~nx0" >nul 2>&1 && pause
:finish_end
endlocal & exit /b %RC%

rem ================================================================ 第三层：准备便携 Node
:bootstrap_node
if /i "%AG_FIRST_ARG%"=="-h" goto :boot_help
if /i "%AG_FIRST_ARG%"=="--help" goto :boot_help
if /i "%AG_FIRST_ARG%"=="help" goto :boot_help
if /i "%AG_FIRST_ARG%"=="/?" goto :boot_help
goto :boot_arch

:boot_help
echo agents-green - 便携 Node 尚未就绪，先给你一份简版帮助
echo.
echo 用法：
echo   agents-green.cmd                          交互菜单
echo   agents-green.cmd install [--force] [all^|claude^|codex^|agy^|pi^|codebuddy]
echo   agents-green.cmd setup
echo   agents-green.cmd update [1-7^|all^|check^|runtime]
echo   agents-green.cmd uninstall [--dry-run^|--yes^|--no-backup] [all^|claude^|codex^|agy^|pi^|codebuddy]
echo   agents-green.cmd -h ^| --help ^| help
echo.
echo 第一次跑其它命令时会自动下载 Node LTS 到 %%AGENTS_HOME%%\.dependencies（默认 %%USERPROFILE%%\.agents）。
set "AG_BOOT_HELP=1"
exit /b 0

:boot_arch
set "AG_ARCH="
set "AG_RAW=%PROCESSOR_ARCHITEW6432%"
if not defined AG_RAW set "AG_RAW=%PROCESSOR_ARCHITECTURE%"
if /i "%AG_RAW%"=="ARM64" set "AG_ARCH=arm64"
if /i "%AG_RAW%"=="AMD64" set "AG_ARCH=x64"
if not defined AG_ARCH (
  echo 不支持的处理器架构：%AG_RAW%（仅支持 64 位 x64 / arm64）
  exit /b 1
)

if not exist "%HOME_CANDIDATE%" mkdir "%HOME_CANDIDATE%" >nul 2>&1
if not exist "%HOME_CANDIDATE%\.dependencies\node" mkdir "%HOME_CANDIDATE%\.dependencies\node" >nul 2>&1

set "AG_VER="
for /f "usebackq delims=" %%V in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; $r = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 20; foreach ($e in $r) { if ($e.lts) { $e.version.TrimStart('v'); break } } } catch {}"`) do set "AG_VER=%%V"
if not defined AG_VER set "AG_VER=22.14.0"

set "AG_TMP=%TEMP%\agents-green-boot-%RANDOM%-%RANDOM%"
mkdir "%AG_TMP%" >nul 2>&1
set "AG_ZIP=%AG_TMP%\node.zip"
set "AG_URL=https://nodejs.org/dist/v%AG_VER%/node-v%AG_VER%-win-%AG_ARCH%.zip"

echo 未找到可用的 Node，正在准备便携运行时...
echo 下载 Node LTS v%AG_VER%（约 50 MB）...

where curl.exe >nul 2>&1
if errorlevel 1 goto :boot_ps_download
curl.exe -fL --progress-bar -o "%AG_ZIP%" "%AG_URL%"
if errorlevel 1 goto :boot_ps_download
goto :boot_extract

:boot_ps_download
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri '%AG_URL%' -OutFile '%AG_ZIP%' } catch { exit 1 }"
if errorlevel 1 (
  echo Node 下载失败，请检查网络或代理后重试。
  rmdir /s /q "%AG_TMP%" >nul 2>&1
  exit /b 1
)

:boot_extract
if exist "%SystemRoot%\System32\tar.exe" (
  "%SystemRoot%\System32\tar.exe" -xf "%AG_ZIP%" -C "%AG_TMP%" >nul 2>&1
) else (
  tar.exe -xf "%AG_ZIP%" -C "%AG_TMP%" >nul 2>&1
)
if not exist "%AG_TMP%\node-v%AG_VER%-win-%AG_ARCH%\node.exe" (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%AG_ZIP%' -DestinationPath '%AG_TMP%' -Force" >nul 2>&1
)

if not exist "%AG_TMP%\node-v%AG_VER%-win-%AG_ARCH%\node.exe" (
  echo 下载包里没找到 node.exe（版本或架构不匹配）。
  rmdir /s /q "%AG_TMP%" >nul 2>&1
  exit /b 1
)

copy /y "%AG_TMP%\node-v%AG_VER%-win-%AG_ARCH%\node.exe" "%HOME_CANDIDATE%\.dependencies\node\node.exe" >nul 2>&1
if errorlevel 1 (
  echo 复制 node.exe 失败：%HOME_CANDIDATE%\.dependencies\node\node.exe
  rmdir /s /q "%AG_TMP%" >nul 2>&1
  exit /b 1
)
>"%HOME_CANDIDATE%\.dependencies\.platform" echo win32-%AG_ARCH%

rmdir /s /q "%AG_TMP%" >nul 2>&1
set "RUNNER_NODE=%HOME_CANDIDATE%\.dependencies\node\node.exe"
exit /b 0
