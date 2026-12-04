#!/usr/bin/env node
/**
 * agents-green.mjs — ~/.agents 工具链唯一入口（跨平台核心）
 *
 * 这是唯一的业务实现，只使用 Node.js 内置模块，零第三方依赖。
 * agents-green.command / agents-green.sh / agents-green.cmd 都是极薄引导壳，
 * 负责找到（必要时下载）一个可用的 Node，再把它交给本文件。
 *
 * 支持平台（6 种 64 位组合）：
 *   macOS arm64 / x64、Linux（含 WSL）x64 / arm64、Windows x64 / arm64
 *
 * 动作：
 *   agents-green                    交互菜单
 *   agents-green install [--force] [all|claude|codex|agy|antigravity|pi|codebuddy]
 *   agents-green setup              迁移后修复 / 重建命令入口
 *   agents-green update [1-7|all|check|runtime]
 *   agents-green uninstall [--dry-run|--yes|-y|--no-backup] [all|claude|codex|agy|antigravity|pi|codebuddy]
 *   agents-green -h | --help | help
 *
 * install / setup 会把自身收编到 $AGENTS_HOME/.dependencies/agents-green/，
 * 并在入口目录生成 agg 快捷命令，任意目录可用。
 *
 * 环境变量：
 *   AGENTS_HOME   安装根目录（默认 ~/.agents；可设为任意可写目录的绝对路径）
 *   NODE_VER / NPM_VER / CLAUDE_VER / CODEX_VER / PI_VER / CODEBUDDY_VER
 *   AGY_VER       只接受 latest 或留空（manifest 只给最新版）
 *   SKIP_AGENTS=1 install 只装 Node/npm 运行时
 *   SKIP_LINKS=1  install 不建入口
 *   NO_NODE_LINK=1 setup 不暴露 node/npm/npx
 *   AGENTS_BIN_DIR 指定入口目录（测试用）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- 平台

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

const PLATFORMS = {
  'darwin-arm64': { label: 'macOS (arm64)', tar: 'darwin-arm64', manifest: 'darwin_arm64.json' },
  'darwin-x64': { label: 'macOS (x64)', tar: 'darwin-x64', manifest: 'darwin_amd64.json' },
  'linux-x64': { label: 'Linux (x64)', tar: 'linux-x64', manifest: 'linux_amd64.json' },
  'linux-arm64': { label: 'Linux (arm64)', tar: 'linux-arm64', manifest: 'linux_arm64.json' },
  'win32-x64': { label: 'Windows (x64)', tar: 'win-x64', manifest: 'windows_amd64.json' },
  'win32-arm64': { label: 'Windows (arm64)', tar: 'win-arm64', manifest: 'windows_arm64.json' },
};

const PLATFORM_KEY = `${process.platform}-${process.arch}`;
const PLAT = PLATFORMS[PLATFORM_KEY] || null;

const MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

const PKG = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  pi: '@earendil-works/pi-coding-agent',
  codebuddy: '@tencent-ai/codebuddy-code',
};

const PKG_ALLOW = {
  claude: '{ "@anthropic-ai/claude-code": true }',
  pi: '{ "koffi": true, "protobufjs": true, "@google/genai": true }',
};

const COMPONENTS = ['claude', 'codex', 'agy', 'pi', 'codebuddy'];

// 命令行兼容别名：antigravity 归一化为内部 key agy
function normalizeComponent(arg) {
  return arg === 'antigravity' ? 'agy' : arg;
}

const FALLBACK_NODE_VER = '22.14.0';
const FALLBACK_NPM_VER = '10.9.2';

// ---------------------------------------------------------------- 全局状态

let H = process.env.AGENTS_HOME || path.join(os.homedir(), '.agents');
const HOME_SET = Boolean(process.env.AGENTS_HOME);
const SELF_DIR = process.env.AGENTS_GREEN_SELF_DIR
  || path.dirname(fileURLToPath(import.meta.url));
const LAUNCHER = process.env.AGENTS_GREEN_LAUNCHER || 'agents-green.mjs';
const HANDOFF_FILE = process.env.AGENTS_GREEN_HANDOFF_FILE || '';
const INTERACTIVE = Boolean(process.stdin.isTTY);

const S = {
  action: 'menu',
  force: false,
  confirmed: false,
  dry: false,
  backup: true,
  assumeYes: false,
  fresh: false,
  present: [],
  tmp: '',
  cur: {},
  latest: {},
  curNode: '',
  curNpm: '',
  latestNode: '',
  latestNpm: '',
};

// ---------------------------------------------------------------- 输出

const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const C = COLOR
  ? { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', green: '\x1b[32m', red: '\x1b[31m', cyan: '\x1b[36m', yellow: '\x1b[33m' }
  : { reset: '', bold: '', dim: '', green: '', red: '', cyan: '', yellow: '' };

// 输出被管道提前关闭（如 | head）时安静退出，不要抛 EPIPE 堆栈
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (e) => {
    if (e && e.code === 'EPIPE') process.exit(0);
  });
}

const out = (s = '') => process.stdout.write(`${s}\n`);
const step = (s) => out(`\n${C.bold}▸ ${s}${C.reset}`);
const ok = (s) => out(`  ${C.green}✓${C.reset} ${s}`);
const warn = (s) => out(`  ${C.yellow}!${C.reset} ${s}`);
const bad = (s) => out(`  ${C.red}✗${C.reset} ${s}`);

// 统一清屏：2J 清可视区、3J 连滚动缓存一起清掉、H 光标归位；非 TTY 不动
function clearScreen() {
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
}

class FatalError extends Error {}

function die(msg) {
  bad(msg);
  out(`\n${C.red}操作中止。${C.reset}`);
  throw new FatalError(msg);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 路径

const pNode = () => (IS_WIN
  ? path.join(H, '.dependencies', 'node', 'node.exe')
  : path.join(H, '.dependencies', 'node', 'bin', 'node'));
const pNpmDir = () => path.join(H, '.dependencies', 'npm');
const pNpmCli = () => path.join(H, '.dependencies', 'npm', 'bin', 'npm-cli.js');
const pNpxCli = () => path.join(H, '.dependencies', 'npm', 'bin', 'npx-cli.js');
const pNpmCache = () => path.join(H, '.dependencies', '.npm-cache');
const pPlatform = () => path.join(H, '.dependencies', '.platform');
const pAgyDir = () => path.join(H, 'antigravity');
const pLegacyAgyDir = () => path.join(H, 'agy');
const pAgy = () => path.join(pAgyDir(), IS_WIN ? 'agy.exe' : 'agy');
const pAgyVer = () => path.join(pAgyDir(), '.version');
// 组件目录名：Antigravity 的目录叫 antigravity/，命令名仍是 agy
const compDir = (key) => (key === 'agy' ? 'antigravity' : key);

// 只读兼容：antigravity/ 不存在时识别旧的 agy/ 目录，绝不修改磁盘
function agyReadDir() {
  if (!isDir(pAgyDir()) && isDir(pLegacyAgyDir())) return pLegacyAgyDir();
  return pAgyDir();
}

function agyInstalled() {
  const dir = agyReadDir();
  return exists(path.join(dir, 'agy')) || exists(path.join(dir, 'agy.exe')) || exists(path.join(dir, '.version'));
}

// 写入前把旧的 agy/ 迁到 antigravity/，老目录只读仍然可用
function migrateLegacyAgyDir() {
  const legacy = pLegacyAgyDir();
  const target = pAgyDir();
  if (!isDir(legacy) || isSymlink(legacy)) return false;
  if (exists(target) || isSymlink(target)) return false;
  try {
    fs.renameSync(legacy, target);
    ok('已将旧目录 agy/ 迁移为 antigravity/');
    return true;
  } catch (e) {
    warn(`无法把旧目录 ${legacy} 迁移为 ${target}${e && e.code ? `（${e.code}）` : ''}，请手动移动`);
    return false;
  }
}
// 收编到 .dependencies 下的自身副本，agg 入口长期指向这里
const pSelfCopyDir = () => path.join(H, '.dependencies', 'agents-green');
const SELF_SCRIPTS = ['agents-green.mjs', 'agents-green.sh', 'agents-green.command', 'agents-green.cmd'];

// ---------------------------------------------------------------- 小而常用的工具

function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isSymlink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}

function rmPath(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/)[0].trim();
}

function tailLines(s, n) {
  const lines = String(s || '').replace(/\s+$/, '').split(/\r?\n/);
  return lines.slice(-n).join('\n');
}

function humanSize(bytes) {
  const units = ['B', 'K', 'M', 'G', 'T'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${i === 0 ? v : v.toFixed(1)}${units[i]}`;
}

function dirSize(p) {
  let total = 0;
  const stack = [p];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try { st = fs.lstatSync(cur); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      let list = [];
      try { list = fs.readdirSync(cur); } catch { continue; }
      for (const n of list) stack.push(path.join(cur, n));
    } else if (st.isFile()) {
      total += st.size;
    }
  }
  return total;
}

function duSh(p) {
  if (!IS_WIN) {
    const r = spawnSync('du', ['-sh', p], { encoding: 'utf8' });
    if (r.status === 0) return r.stdout.split('\t')[0].trim();
  }
  return humanSize(dirSize(p));
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function stampSeconds() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// 终端显示宽度：中文/全角算 2 列，半角算 1 列
function visualWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    const wide = (cp >= 0x1100 && cp <= 0x115f)
      || (cp >= 0x2e80 && cp <= 0xa4cf)
      || (cp >= 0xac00 && cp <= 0xd7a3)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe6f)
      || (cp >= 0xff00 && cp <= 0xff60)
      || (cp >= 0xffe0 && cp <= 0xffe6)
      || (cp >= 0x1f300 && cp <= 0x1f64f)
      || (cp >= 0x1f900 && cp <= 0x1f9ff)
      || (cp >= 0x20000 && cp <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

function padVisual(s, width) {
  const pad = width - visualWidth(s);
  return pad > 0 ? String(s) + ' '.repeat(pad) : String(s);
}

// ---------------------------------------------------------------- 执行封装

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

function execCapture(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let cp;
    try {
      cp = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ status: -1, stdout: '', stderr: '' });
      return;
    }
    let stdout = '';
    let stderr = '';
    cp.stdout.on('data', (d) => { stdout += d; });
    cp.stderr.on('data', (d) => { stderr += d; });
    cp.on('error', () => resolve({ status: -1, stdout, stderr }));
    cp.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function hasCmd(name) {
  if (IS_WIN) {
    const r = run('where', [name]);
    return r.status === 0;
  }
  const r = run('sh', ['-c', `command -v ${name} >/dev/null 2>&1`]);
  return r.status === 0;
}

// ---------------------------------------------------------------- 网络

async function httpText(url, timeoutSec = 20) {
  if (hasCmd('curl')) {
    const args = ['-fsSL', '--max-time', String(timeoutSec)];
    if (IS_WIN) args.push('--ssl-no-revoke');
    args.push(url);
    const r = run('curl', args);
    if (r.status === 0 && r.stdout) return r.stdout;
    return null;
  }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutSec * 1000);
    const res = await fetch(url, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function download(url, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (hasCmd('curl')) {
    const args = ['-fL'];
    if (process.stderr.isTTY) args.push('--progress-bar');
    else args.push('-sS');
    if (IS_WIN) args.push('--ssl-no-revoke');
    args.push('-o', dest, url);
    const r = spawnSync('curl', args, { stdio: 'inherit' });
    return r.status === 0 && isFile(dest) && fs.statSync(dest).size > 0;
  }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10 * 60 * 1000);
    const res = await fetch(url, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok || !res.body) return false;
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(dest);
      const reader = res.body.getReader();
      const pump = () => reader.read().then(({ done, value }) => {
        if (done) { ws.end(); return; }
        ws.write(Buffer.from(value));
        pump();
      }).catch(reject);
      ws.on('finish', resolve);
      ws.on('error', reject);
      pump();
    });
    return isFile(dest) && fs.statSync(dest).size > 0;
  } catch {
    return false;
  }
}

async function probeUrl(url) {
  if (hasCmd('curl')) {
    const r = run('curl', ['-fsI', '-o', IS_WIN ? 'NUL' : '/dev/null', '--max-time', '10', url]);
    return r.status === 0;
  }
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10000);
    const res = await fetch(url, { method: 'HEAD', signal: ac.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function resolveNodeVer(fallback = FALLBACK_NODE_VER) {
  const raw = await httpText('https://nodejs.org/dist/index.json', 20);
  if (raw) {
    try {
      const list = JSON.parse(raw);
      const lts = list.find((e) => e && e.lts);
      if (lts && lts.version) return String(lts.version).replace(/^v/, '');
    } catch {
      const m = raw.replace(/\{/g, '\n').split('\n')
        .filter((l) => /"lts"\s*:\s*"/.test(l))
        .map((l) => (l.match(/"version"\s*:\s*"v([0-9][^"]*)"/) || [])[1])
        .find(Boolean);
      if (m) return m;
    }
  }
  return fallback;
}

async function resolveNpmVer(fallback = FALLBACK_NPM_VER) {
  const raw = await httpText('https://registry.npmjs.org/npm/latest', 20);
  if (raw) {
    try {
      const j = JSON.parse(raw);
      if (j && j.version) return String(j.version);
    } catch {
      const m = (raw.match(/"version"\s*:\s*"([0-9][^"]*)"/) || [])[1];
      if (m) return m;
    }
  }
  return fallback;
}

async function agyManifest() {
  if (!PLAT) return null;
  const raw = await httpText(`${MANIFEST_BASE}/${PLAT.manifest}`, 20);
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (j && j.version && j.url && j.sha512) {
      return { version: String(j.version), url: String(j.url), sha512: String(j.sha512) };
    }
  } catch { /* 落到正则 */ }
  const grab = (key) => (raw.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)"`)) || [])[1];
  const version = grab('version');
  const url = grab('url');
  const sha = grab('sha512');
  if (version && url && sha) return { version, url, sha512: sha };
  return null;
}

function sha512File(file) {
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => hash.update(c));
    stream.on('error', () => resolve(''));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function verifySha512(file, expected) {
  const got = await sha512File(file);
  if (!got) return false;
  return got.toLowerCase() === String(expected).trim().toLowerCase();
}

// ---------------------------------------------------------------- 平台检查

function platformGuard() {
  if (!PLAT) {
    const arch = process.arch;
    bad(`暂不支持当前平台：${process.platform}/${arch}`);
    out('  支持：macOS arm64/x64、Linux x64/arm64、Windows x64/arm64（均为 64 位）');
    return false;
  }
  return true;
}

function isMusl() {
  if (process.platform !== 'linux') return false;
  if (exists('/etc/alpine-release')) return true;
  const r = run('ldd', ['--version']);
  const text = `${r.stdout || ''}${r.stderr || ''}`.toLowerCase();
  return text.includes('musl');
}

function muslError() {
  bad('检测到 Alpine / musl 环境，暂不支持');
  out('  官方 Node 二进制是 glibc 版本，装在 musl 上无法运行。');
  out('  可选方案：换用 Debian/Ubuntu 等 glibc 发行版，或自行用 apk 安装 node 后重试。');
}

// ---------------------------------------------------------------- 解压 / 复制

function untar(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = run('tar', ['-xzf', file, '-C', dir]);
  return r.status === 0;
}

function unzip(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  let r = run('tar', ['-xf', file, '-C', dir]);
  if (r.status === 0) return true;
  const ps = `Expand-Archive -LiteralPath ${psQuote(file)} -DestinationPath ${psQuote(dir)} -Force`;
  r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
  return r.status === 0;
}

function copyTree(src, dst) {
  try {
    fs.mkdirSync(dst, { recursive: true });
    fs.cpSync(src, dst, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function runPowerShell(script) {
  return run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], { windowsHide: true });
}

function nodeArchiveUrl(ver) {
  return IS_WIN
    ? `https://nodejs.org/dist/v${ver}/node-v${ver}-win-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`
    : `https://nodejs.org/dist/v${ver}/node-v${ver}-${PLAT.tar}.tar.gz`;
}

function nodeArchiveName(ver) {
  return `node-v${ver}-${PLAT.tar}`;
}

function nodeArchiveLocal(ver) {
  return path.join(S.tmp, IS_WIN ? 'node.zip' : 'node.tgz');
}

function stagedNodePath(ver) {
  return IS_WIN
    ? path.join(S.tmp, nodeArchiveName(ver), 'node.exe')
    : path.join(S.tmp, nodeArchiveName(ver), 'bin', 'node');
}

async function fetchNodeArchive(ver) {
  const local = nodeArchiveLocal(ver);
  if (!(await download(nodeArchiveUrl(ver), local))) return false;
  const okExtract = IS_WIN ? unzip(local, S.tmp) : untar(local, S.tmp);
  return okExtract && isFile(stagedNodePath(ver));
}

function installNodeBinary(staged, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // 先落到同目录临时文件，再原子替换：Linux 直接覆写正在运行的二进制会 ETXTBSY
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.new-${process.pid}`);
  try {
    fs.copyFileSync(staged, tmp);
    if (!IS_WIN) fs.chmodSync(tmp, 0o755);
    if (IS_WIN && exists(target)) {
      try {
        fs.renameSync(tmp, target);
      } catch {
        fs.rmSync(target, { force: true });
        fs.renameSync(tmp, target);
      }
    } else {
      fs.renameSync(tmp, target);
    }
    writePlatformMarker();
    return true;
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

function writePlatformMarker() {
  try {
    fs.mkdirSync(path.dirname(pPlatform()), { recursive: true });
    fs.writeFileSync(pPlatform(), `${PLATFORM_KEY}\n`, 'utf8');
  } catch { /* 标记写不进去不影响主流程 */ }
}

async function fetchNpmPackage(ver) {
  const local = path.join(S.tmp, 'npm.tgz');
  if (!(await download(`https://registry.npmjs.org/npm/-/npm-${ver}.tgz`, local))) return '';
  const extractDir = path.join(S.tmp, 'npm-extract');
  if (!untar(local, extractDir)) return '';
  const pkg = path.join(extractDir, 'package');
  return isDir(pkg) ? pkg : '';
}

// ---------------------------------------------------------------- 入口目录

function entryNames(key) {
  if (key === 'codebuddy') return ['codebuddy', 'cbc'];
  return [key];
}

function binCandidates() {
  if (IS_WIN) {
    const list = [];
    if (process.env.AGENTS_BIN_DIR) list.push(process.env.AGENTS_BIN_DIR);
    list.push(path.join(H, 'bin'));
    return [...new Set(list)];
  }
  const list = [];
  if (process.env.AGENTS_BIN_DIR) list.push(process.env.AGENTS_BIN_DIR);
  list.push('/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'));
  return [...new Set(list)];
}

function pickBinDir() {
  if (IS_WIN) {
    if (process.env.AGENTS_BIN_DIR) {
      try { fs.mkdirSync(process.env.AGENTS_BIN_DIR, { recursive: true }); return process.env.AGENTS_BIN_DIR; } catch { return ''; }
    }
    const dir = path.join(H, 'bin');
    try { fs.mkdirSync(dir, { recursive: true }); return dir; } catch { return ''; }
  }
  if (process.env.AGENTS_BIN_DIR) {
    try { fs.mkdirSync(process.env.AGENTS_BIN_DIR, { recursive: true }); return process.env.AGENTS_BIN_DIR; } catch { return ''; }
  }
  const home = os.homedir();
  const cands = process.platform === 'linux'
    ? ['/usr/local/bin', path.join(home, '.local', 'bin')]
    : ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin')];
  for (const d of cands) {
    if (!isDir(d)) continue;
    try {
      fs.accessSync(d, fs.constants.W_OK);
      return d;
    } catch { /* 不可写，继续 */ }
  }
  const fallback = path.join(home, '.local', 'bin');
  try { fs.mkdirSync(fallback, { recursive: true }); return fallback; } catch { return ''; }
}

function backupEntry(p) {
  let bak = `${p}.bak`;
  if (exists(bak) || isSymlink(bak)) bak = `${p}.bak.${stampSeconds()}`;
  try {
    fs.renameSync(p, bak);
    return bak;
  } catch {
    bad(`无法备份 ${p}（权限不足？）`);
    return '';
  }
}

function normalizeAgentsPath(p, base) {
  let rest;
  let abs;
  if (path.isAbsolute(p)) {
    abs = p;
  } else {
    let b;
    try { b = fs.realpathSync(base); } catch { return ''; }
    abs = path.join(b, p);
  }
  const parsed = path.parse(abs);
  const parts = abs.slice(parsed.root.length).split(path.sep);
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  rest = parsed.root + stack.join(path.sep);
  return rest;
}

function realOrSelf(p) {
  if (!p) return '';
  try { return fs.realpathSync(p); } catch { return p; }
}

// 比较两个真实路径是否指向同一目录（Windows 忽略大小写，忽略末尾斜杠）
function sameRealPath(a, b) {
  const norm = (s) => (IS_WIN ? String(s || '').toLowerCase() : String(s || '')).replace(/[\\/]+$/, '');
  const x = norm(a);
  const y = norm(b);
  return Boolean(x && y && x === y);
}

function isOwnSymlinkTarget(link) {
  try {
    const tgt = fs.readlinkSync(link);
    if (!tgt) return false;
    const norm = realOrSelf(normalizeAgentsPath(tgt, path.dirname(link)));
    const home = realOrSelf(normalizeAgentsPath(H, isDir(H) ? H : path.dirname(H)));
    if (!norm || !home) return false;
    const a = (IS_WIN ? norm.replace(/\//g, '\\') : norm).replace(/[\\/]+$/, '');
    const b = (IS_WIN ? home.replace(/\//g, '\\') : home).replace(/[\\/]+$/, '');
    if (IS_WIN) {
      return a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(`${b.toLowerCase()}\\`);
    }
    return a === b || a.startsWith(`${b}/`);
  } catch {
    return false;
  }
}

function readEntryHead(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 512 * 1024) return '';
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

function entryMarkerTarget(p) {
  const text = readEntryHead(p);
  if (!text) return '';
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf('agents-green:');
    if (idx === -1) continue;
    const arrow = line.indexOf('->', idx);
    if (arrow === -1) continue;
    return line.slice(arrow + 2).trim();
  }
  return '';
}

function isOursEntry(p) {
  if (isSymlink(p)) return isOwnSymlinkTarget(p);
  const tgt = entryMarkerTarget(p);
  if (!tgt) return false;
  const norm = realOrSelf(normalizeAgentsPath(tgt, path.dirname(p)));
  const home = realOrSelf(normalizeAgentsPath(H, isDir(H) ? H : path.dirname(H)));
  if (!norm || !home) return false;
  const a = (IS_WIN ? norm.replace(/\//g, '\\') : norm).replace(/[\\/]+$/, '');
  const b = (IS_WIN ? home.replace(/\//g, '\\') : home).replace(/[\\/]+$/, '');
  return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// ---------------------------------------------------------------- 入口内容

function unixEntryBody(name) {
  const node = pNode();
  switch (name) {
    case 'claude':
      return `exec "${path.join(H, 'claude', 'node_modules', '.bin', 'claude')}" "$@"`;
    case 'codex':
      return `exec "${node}" "${path.join(H, 'codex', 'node_modules', '.bin', 'codex')}" "$@"`;
    case 'pi':
      return `exec "${node}" "${path.join(H, 'pi', 'node_modules', '.bin', 'pi')}" "$@"`;
    case 'codebuddy':
    case 'cbc':
      return `export DISABLE_AUTOUPDATER=1\nexec "${node}" "${path.join(H, 'codebuddy', 'node_modules', '.bin', name)}" "$@"`;
    case 'agy':
      return `export AGY_CLI_DISABLE_AUTO_UPDATE=true\nexec "${pAgy()}" "$@"`;
    case 'node':
      return '';
    case 'npm':
      return `export npm_config_cache="${pNpmCache()}"\nexec "${node}" "${pNpmCli()}" "$@"`;
    case 'npx':
      return `export npm_config_cache="${pNpmCache()}"\nexec "${node}" "${pNpxCli()}" "$@"`;
    default:
      return '';
  }
}

function writeShim(target, body) {
  const tmp = `${target}.tmp.${process.pid}`;
  const content = `#!/bin/sh\n# agents-green: ${path.basename(target)} -> ${H}\n${body}\n`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, target);
    return true;
  } catch {
    bad(`写入 ${target} 失败（目录不可写？）`);
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return false;
  }
}

function writeCmdShim(target, body) {
  const tmp = `${target}.tmp.${process.pid}`;
  const content = [
    '@echo off',
    `:: agents-green: ${path.basename(target)} -> ${H}`,
    // setlocal 让 DISABLE_AUTOUPDATER 之类的变量只在本次调用内生效，不污染调用方终端
    'setlocal',
    body,
    '',
  ].join('\r\n');
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, content, 'utf8');
    try {
      fs.renameSync(tmp, target);
    } catch {
      try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
      fs.renameSync(tmp, target);
    }
    return true;
  } catch {
    bad(`写入 ${target} 失败（目录不可写？）`);
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return false;
  }
}

function resolvePackageBin(compKey, binName) {
  const pkgName = PKG[compKey];
  if (!pkgName) return '';
  const pkgDir = path.join(H, compKey, 'node_modules', ...pkgName.split('/'));
  const pkgJson = path.join(pkgDir, 'package.json');
  let j;
  try {
    j = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
  } catch {
    return '';
  }
  let rel = '';
  if (typeof j.bin === 'string') rel = j.bin;
  else if (j.bin && typeof j.bin === 'object') {
    rel = j.bin[binName] || j.bin[compKey] || Object.values(j.bin)[0] || '';
  }
  if (!rel) return '';
  const full = path.resolve(pkgDir, rel);
  return isFile(full) ? full : '';
}

function gitBashPath(p) {
  return p.replace(/\\/g, '/');
}

function winEntryBody(name) {
  const node = pNode();
  const call = (cmd) => `@call "${cmd}" %*`;
  const direct = (cmd) => `@"${cmd}" %*`;
  switch (name) {
    case 'claude': {
      const exe = path.join(H, 'claude', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (isFile(exe)) return direct(exe);
      // NO_NODE_LINK=1 且系统没有 node 时，claude.cmd 需要能自己找到便携 node
      return `@set "PATH=${path.dirname(node)};%PATH%"\r\n${call(path.join(H, 'claude', 'node_modules', '.bin', 'claude.cmd'))}`;
    }
    case 'codex':
    case 'pi': {
      const real = resolvePackageBin(name, name);
      if (real) return direct(`${node}" "${real}`);
      return call(path.join(H, name, 'node_modules', '.bin', `${name}.cmd`));
    }
    case 'codebuddy':
    case 'cbc': {
      // 自带自动更新会绕过本脚本的版本管理，入口里固定关掉
      const real = resolvePackageBin('codebuddy', name);
      const body = real
        ? direct(`${node}" "${real}`)
        : call(path.join(H, 'codebuddy', 'node_modules', '.bin', `${name}.cmd`));
      return `@set "DISABLE_AUTOUPDATER=1"\r\n${body}`;
    }
    case 'agy':
      return `@set "AGY_CLI_DISABLE_AUTO_UPDATE=true"\r\n@"${pAgy()}" %*`;
    case 'node':
      return direct(node);
    case 'npm':
      return `@set "npm_config_cache=${pNpmCache()}"\r\n@"${node}" "${pNpmCli()}" %*`;
    case 'npx':
      return `@set "npm_config_cache=${pNpmCache()}"\r\n@"${node}" "${pNpxCli()}" %*`;
    default:
      return '';
  }
}

function gitBashEntryBody(name) {
  const node = gitBashPath(pNode());
  switch (name) {
    case 'claude': {
      const exe = path.join(H, 'claude', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (isFile(exe)) return `exec "${gitBashPath(exe)}" "$@"`;
      return `exec "${gitBashPath(path.join(H, 'claude', 'node_modules', '.bin', 'claude'))}" "$@"`;
    }
    case 'codex':
    case 'pi': {
      const real = resolvePackageBin(name, name);
      if (real) return `exec "${node}" "${gitBashPath(real)}" "$@"`;
      return `exec "${node}" "${gitBashPath(path.join(H, name, 'node_modules', '.bin', name))}" "$@"`;
    }
    case 'codebuddy':
    case 'cbc': {
      const real = resolvePackageBin('codebuddy', name);
      const target = real || path.join(H, 'codebuddy', 'node_modules', '.bin', name);
      return `export DISABLE_AUTOUPDATER=1\nexec "${node}" "${gitBashPath(target)}" "$@"`;
    }
    case 'agy':
      return `export AGY_CLI_DISABLE_AUTO_UPDATE=true\nexec "${gitBashPath(pAgy())}" "$@"`;
    case 'node':
      return `exec "${node}" "$@"`;
    case 'npm':
      return `export npm_config_cache="${gitBashPath(pNpmCache())}"\nexec "${node}" "${gitBashPath(pNpmCli())}" "$@"`;
    case 'npx':
      return `export npm_config_cache="${gitBashPath(pNpmCache())}"\nexec "${node}" "${gitBashPath(pNpxCli())}" "$@"`;
    default:
      return '';
  }
}

function entryFileNames(components, withNode) {
  const names = [];
  for (const c of components) names.push(...entryNames(c));
  if (withNode) names.push('node', 'npm', 'npx');
  return [...new Set(names)];
}

// agg 入口：转到 .dependencies 里的自身副本，脚本原始文件夹删了也不影响
function aggUnixBody() {
  return `export AGENTS_HOME="\${AGENTS_HOME:-${H}}"\nexec "${path.join(pSelfCopyDir(), 'agents-green.sh')}" "$@"`;
}

function aggGitBashBody() {
  const dir = pSelfCopyDir();
  return [
    `export AGENTS_HOME="\${AGENTS_HOME:-${H}}"`,
    `export AGENTS_GREEN_SELF_DIR="${gitBashPath(dir)}"`,
    'export AGENTS_GREEN_LAUNCHER="agg"',
    `exec "${gitBashPath(pNode())}" "${gitBashPath(path.join(dir, 'agents-green.mjs'))}" "$@"`,
  ].join('\n');
}

function aggCmdBody() {
  // 不用 call：直接把控制权交给托管副本，卸载时才能连自己一起删
  return `if not defined AGENTS_HOME set "AGENTS_HOME=${H}"\r\n"${path.join(pSelfCopyDir(), 'agents-green.cmd')}" %*`;
}

function writeAggEntry(binDir) {
  if (IS_WIN) {
    if (!writeCmdShim(path.join(binDir, 'agg.cmd'), aggCmdBody())) return false;
    if (!writeShim(path.join(binDir, 'agg'), aggGitBashBody())) return false;
  } else if (!writeShim(path.join(binDir, 'agg'), aggUnixBody())) return false;
  ok('已写入入口：agg（任意目录进入菜单）');
  return true;
}

// 把自身收编一份到 $AGENTS_HOME/.dependencies/agents-green/，供 agg 长期使用
function syncSelfCopy() {
  const dstDir = pSelfCopyDir();
  const srcReal = realOrSelf(SELF_DIR);
  const dstReal = realOrSelf(dstDir);
  if (srcReal && dstReal) {
    const a = (IS_WIN ? srcReal.toLowerCase() : srcReal).replace(/[\\/]+$/, '');
    const b = (IS_WIN ? dstReal.toLowerCase() : dstReal).replace(/[\\/]+$/, '');
    if (a === b) return true; // 正在托管副本里运行（agg setup / agg install），不覆盖自己
  } else if (normalizeAgentsPath(SELF_DIR, process.cwd()) === normalizeAgentsPath(dstDir, process.cwd())) {
    return true;
  }

  try {
    fs.mkdirSync(dstDir, { recursive: true });
  } catch {
    bad(`无法创建托管目录：${dstDir}`);
    return false;
  }

  let copied = 0;
  for (const name of SELF_SCRIPTS) {
    const src = path.join(SELF_DIR, name);
    if (!isFile(src)) continue;
    const dst = path.join(dstDir, name);
    try {
      fs.copyFileSync(src, dst);
      if (!IS_WIN && name !== 'agents-green.cmd') fs.chmodSync(dst, 0o755);
      copied++;
    } catch {
      if (name === 'agents-green.mjs') {
        bad(`无法同步核心文件到托管目录：${dst}`);
        return false;
      }
    }
  }
  if (!isFile(path.join(dstDir, 'agents-green.mjs'))) {
    bad(`托管目录缺少 agents-green.mjs：${dstDir}`);
    return false;
  }
  // 用户只拷了 agents-green.command 到 Mac（没有 .sh）时，补一份 .sh，保证 agg 入口始终有目标
  if (!IS_WIN) {
    const shDst = path.join(dstDir, 'agents-green.sh');
    const cmdDst = path.join(dstDir, 'agents-green.command');
    if (!isFile(shDst) && isFile(cmdDst)) {
      try {
        fs.copyFileSync(cmdDst, shDst);
        fs.chmodSync(shDst, 0o755);
        copied++;
      } catch {
        bad(`无法由 agents-green.command 生成 agents-green.sh：${shDst}`);
        return false;
      }
    }
  }
  ok(`已同步自身副本：${dstDir}（${copied} 个文件）`);
  return true;
}

// 清场：只删自己写过的入口，外来的一律备份让位
function clearForeignEntries(binDir, names) {
  for (const name of names) {
    const target = IS_WIN ? path.join(binDir, `${name}.cmd`) : path.join(binDir, name);
    const companion = IS_WIN ? path.join(binDir, name) : '';
    for (const p of [target, companion].filter(Boolean)) {
      if (isSymlink(p)) {
        if (isOwnSymlinkTarget(p)) {
          if (!rmPath(p)) { bad(`无法删除旧入口 ${p}`); return false; }
        } else {
          const bak = backupEntry(p);
          if (!bak) return false;
          warn(`原有 ${path.basename(p)} 软链已备份为 ${path.basename(bak)}`);
        }
      } else if ((exists(p)) && !readEntryHead(p).includes('agents-green')) {
        const bak = backupEntry(p);
        if (!bak) return false;
        warn(`原有 ${path.basename(p)} 已备份为 ${path.basename(bak)}`);
      }
    }
  }
  return true;
}

function writeUnixEntries(binDir, components, withNode) {
  for (const c of components) {
    for (const name of entryNames(c)) {
      const body = unixEntryBody(name);
      if (!body) { warn(`未知组件：${c}，跳过`); continue; }
      if (!writeShim(path.join(binDir, name), body)) return false;
    }
  }
  ok(`已写入入口：${components.join(' ')}`);

  if (!withNode) {
    warn('按调用方要求跳过 node / npm / npx（claude/codex/pi/codebuddy 仍用自带 Node，Antigravity 是独立二进制）');
    return true;
  }

  const nodeLink = path.join(binDir, 'node');
  if (exists(nodeLink) && !isSymlink(nodeLink)) {
    warn(`已存在其他 node（${nodeLink}），保留系统版本，跳过 node / npm / npx`);
    return true;
  }
  let existing = '';
  try { existing = fs.readlinkSync(nodeLink); } catch { existing = ''; }
  if (existing === pNode()) {
    ok('node 入口已存在且指向本目录');
  } else if (existing && exists(nodeLink)) {
    warn(`${nodeLink} 软链指向别处（${existing}），不覆盖；如需接管请手动处理`);
    return true;
  } else {
    if (existing) warn(`${nodeLink} 是失效软链（${existing}），重建`);
    try {
      fs.rmSync(nodeLink, { force: true });
      fs.symlinkSync(pNode(), nodeLink);
    } catch {
      try { fs.copyFileSync(pNode(), nodeLink); fs.chmodSync(nodeLink, 0o755); } catch {
        bad(`无法创建 ${nodeLink} 入口`);
        return false;
      }
    }
  }

  let skipRuntime = false;
  for (const name of ['npm', 'npx']) {
    const p = path.join(binDir, name);
    if (isSymlink(p)) {
      if (isOwnSymlinkTarget(p)) {
        rmPath(p);
      } else {
        warn(`${p} 是其他工具的软链，保留不动`);
        skipRuntime = true;
      }
    } else if (exists(p) && !readEntryHead(p).includes('agents-green')) {
      const bak = backupEntry(p);
      if (!bak) return false;
      warn(`原有 ${name} 已备份为 ${path.basename(bak)}`);
    }
  }
  if (skipRuntime) {
    warn('已跳过 node / npm / npx 入口（不接管系统已有工具）');
    return true;
  }
  if (!writeShim(path.join(binDir, 'npm'), unixEntryBody('npm'))) return false;
  if (!writeShim(path.join(binDir, 'npx'), unixEntryBody('npx'))) return false;
  ok('已写入 node / npm / npx（npm 缓存锁定在 .dependencies 内）');
  return true;
}

function findOtherNodeOnPath() {
  if (!IS_WIN) return false;
  const r = run('where', ['node.exe']);
  if (r.status !== 0) return false;
  const home = H.toLowerCase().replace(/\\+$/, '');
  return r.stdout.split(/\r?\n/).filter(Boolean).some((line) => {
    const norm = line.trim().toLowerCase();
    return norm && !norm.startsWith(home);
  });
}

function writeWindowsEntries(binDir, components, withNode) {
  for (const c of components) {
    for (const name of entryNames(c)) {
      const cmdBody = winEntryBody(name);
      if (!cmdBody) { warn(`未知组件：${c}，跳过`); continue; }
      if (!writeCmdShim(path.join(binDir, `${name}.cmd`), cmdBody)) return false;
      const shBody = gitBashEntryBody(name);
      if (shBody && !writeShim(path.join(binDir, name), shBody)) return false;
    }
  }
  ok(`已写入入口：${components.join(' ')}`);

  if (!withNode) {
    warn('按调用方要求跳过 node / npm / npx（claude/codex/pi/codebuddy 仍用自带 Node，Antigravity 是独立二进制）');
    return true;
  }
  if (findOtherNodeOnPath()) {
    warn('系统 PATH 中已有其他 node.exe，遵循「不抢占系统 node」原则，跳过 node / npm / npx');
    return true;
  }
  for (const name of ['node', 'npm', 'npx']) {
    const cmdBody = winEntryBody(name);
    if (!writeCmdShim(path.join(binDir, `${name}.cmd`), cmdBody)) return false;
    const shBody = gitBashEntryBody(name);
    if (shBody && !writeShim(path.join(binDir, name), shBody)) return false;
  }
  ok('已写入 node / npm / npx（npm 缓存锁定在 .dependencies 内）');
  return true;
}

function writeEntries(binDir, withNode, components) {
  const list = components.length ? components : COMPONENTS;
  // Unix 的 node / npm / npx 冲突处理在 writeUnixEntries 里（外来软链要原样保留，不能备份走）；
  // Windows 的 .cmd 冲突统一在这里先备份成 .bak。agg 同名文件同样走 .bak 护栏。
  const names = entryFileNames(list, withNode && IS_WIN);
  if (!clearForeignEntries(binDir, [...names, 'agg'])) return false;

  if (IS_WIN) return writeWindowsEntries(binDir, list, withNode) && writeAggEntry(binDir);
  return writeUnixEntries(binDir, list, withNode) && writeAggEntry(binDir);
}

// ---------------------------------------------------------------- Windows PATH

const PS_BROADCAST = [
  "if (-not ('Win32.NativeMethods' -as [type])) {",
  "  Add-Type -Namespace Win32 -Name NativeMethods -MemberDefinition '[DllImport(\"user32.dll\", SetLastError=true, CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
  '}',
  '$res = [UIntPtr]::Zero',
  "[Win32.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res) | Out-Null",
].join('\n');

function maintainUserPath(dir, action) {
  if (!IS_WIN) return true;
  const target = dir.replace(/\\+$/, '');
  const body = action === 'add'
    ? `$exists = $false
foreach ($i in $items) { if ($i.TrimEnd('\\') -ieq ${psQuote(target)}.TrimEnd('\\')) { $exists = $true } }
if (-not $exists) { $items += ${psQuote(target)}; $changed = $true }`
    : `$keep = @()
foreach ($i in $items) { if ($i.TrimEnd('\\') -ieq ${psQuote(target)}.TrimEnd('\\')) { $changed = $true } else { if ($i -ne '') { $keep += $i } } }
$items = $keep`;

  const script = `$ErrorActionPreference = 'Stop'
try {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  if ($null -eq $key) { throw 'cannot open HKCU\\Environment' }
  $raw = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  if ($null -eq $raw) { $raw = '' }
  if ($raw -is [array]) { $raw = ($raw -join ';') }
  $items = @($raw -split ';' | Where-Object { $_ -ne '' })
  $changed = $false
${body}
  if ($changed) {
    $key.SetValue('Path', ($items -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
${PS_BROADCAST}
  }
  $key.Close()
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}`;

  const r = runPowerShell(script);
  if (r.status !== 0) {
    warn(`更新用户 PATH 失败：${firstLine(r.stderr) || '未知错误'}`);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- 版本查询

function displayName(key) {
  return {
    claude: 'Claude Code',
    codex: 'Codex CLI',
    agy: 'Antigravity',
    pi: 'Pi',
    codebuddy: 'CodeBuddy',
  }[key] || key;
}

// Windows 用 %USERPROFILE%\...，其余平台用 ~/...
function loginStateHint() {
  const list = ['.claude', '.codex', '.pi', '.codebuddy', path.join('.gemini', 'antigravity-cli')];
  return list.map((p) => (IS_WIN ? `%USERPROFILE%\\${p}` : `~/${p}`)).join('、');
}

function leftoverHint() {
  return IS_MAC ? '可能是系统或 brew 装的，未动' : '可能是系统或其他包管理器装的，未动';
}

function entryInvocation(name) {
  const node = pNode();
  const comp = name === 'cbc' ? 'codebuddy' : name;
  if (name === 'agy') return { cmd: pAgy(), args: [] };
  if (name === 'claude') {
    if (IS_WIN) {
      const exe = path.join(H, 'claude', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (isFile(exe)) return { cmd: exe, args: [] };
      const real = resolvePackageBin('claude', 'claude');
      return real ? { cmd: node, args: [real] } : null;
    }
    return { cmd: path.join(H, 'claude', 'node_modules', '.bin', 'claude'), args: [] };
  }
  const real = resolvePackageBin(comp, name);
  if (real) return { cmd: node, args: [real] };
  if (IS_WIN) return null;
  return { cmd: path.join(H, comp, 'node_modules', '.bin', name), args: [] };
}

// 直接读本地安装包里的 version 字段（< 1ms），读不到返回空
function readLocalPkgVersion(key) {
  const pkgName = PKG[key];
  if (!pkgName) return '';
  const pkgJson = path.join(H, compDir(key), 'node_modules', ...pkgName.split('/'), 'package.json');
  try {
    const j = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    return typeof j.version === 'string' ? j.version.trim() : '';
  } catch {
    return '';
  }
}

function currentVersion(key) {
  if (key === 'agy') {
    try {
      const v = fs.readFileSync(path.join(agyReadDir(), '.version'), 'utf8').split(/\r?\n/)[0].trim();
      return v;
    } catch {
      return '';
    }
  }
  const inv = entryInvocation(key);
  if (!inv || !exists(inv.cmd)) return '';
  // 优先读 package.json：免去每次冷启动 4 个大包跑 --version 的数秒延迟
  const local = readLocalPkgVersion(key);
  if (local) return local;
  const r = run(inv.cmd, [...inv.args, '--version'], { timeout: 30000 });
  if (r.status !== 0) return '';
  let v = firstLine(r.stdout || r.stderr);
  if (key === 'claude') v = v.replace(/ \(Claude Code\)$/, '');
  if (key === 'codex') v = v.replace(/^codex-cli\s+/, '');
  return v;
}

function currentRuntimeVersions() {
  const node = pNode();
  const nodeOk = exists(node);
  S.curNode = nodeOk ? String(run(node, ['-v']).stdout || '').trim().replace(/^v/, '') : '';
  S.curNpm = nodeOk && isFile(pNpmCli())
    ? firstLine(run(node, [pNpmCli(), '-v']).stdout)
    : '';
}

// 菜单重绘前的瞬时同步：只读本地磁盘，不联网、不跑 --version，保证「当前版本」永远实时
function syncLocalVersions() {
  for (const k of COMPONENTS) S.cur[k] = currentVersion(k);
  const nodeOk = exists(pNode());
  const npmOk = nodeOk && isFile(pNpmCli());
  if (!nodeOk) {
    S.curNode = '';
    S.curNpm = '';
    return;
  }
  if (!S.curNode || (npmOk && !S.curNpm)) currentRuntimeVersions();
  if (!npmOk) S.curNpm = '';
}

async function fetchLatest(key) {
  const node = pNode();
  if (!isFile(pNpmCli())) return '';
  const r = await execCapture(node, [pNpmCli(), 'view', PKG[key], 'version'], {
    env: { ...process.env, npm_config_cache: pNpmCache(), npm_config_update_notifier: 'false' },
  });
  if (r.status !== 0) return '';
  return firstLine(r.stdout);
}

async function checkAll() {
  for (const k of COMPONENTS) S.cur[k] = currentVersion(k);
  const [claude, codex, agy, pi, codebuddy] = await Promise.all([
    fetchLatest('claude'),
    fetchLatest('codex'),
    agyManifest().then((m) => (m ? m.version : '')),
    fetchLatest('pi'),
    fetchLatest('codebuddy'),
  ]);
  S.latest.claude = claude;
  S.latest.codex = codex;
  S.latest.agy = agy;
  S.latest.pi = pi;
  S.latest.codebuddy = codebuddy;
}

async function refreshStatus() {
  const node = pNode();
  if (exists(node) && isFile(pNpmCli())) {
    out(`${C.dim}正在获取版本信息...${C.reset}`);
    process.env.npm_config_cache = pNpmCache();
    process.env.npm_config_update_notifier = 'false';
    process.env.npm_config_fetch_timeout = '8000';
    process.env.npm_config_fetch_retries = '1';
    await checkAll();
  } else {
    for (const k of COMPONENTS) S.cur[k] = currentVersion(k);
    S.latest = { claude: '', codex: '', agy: '', pi: '', codebuddy: '' };
    const m = await agyManifest();
    S.latest.agy = m ? m.version : '';
  }
  currentRuntimeVersions();
  S.latestNode = await resolveNodeVer('');
  S.latestNpm = await resolveNpmVer('');
  S.fresh = true;
}

async function ensureStatus() {
  if (S.fresh) return;
  await refreshStatus();
}

// 安装尝试后立刻按本地磁盘刷新：失败也刷新，不留旧状态
function syncAfterInstallAttempt(keys, rc, hadNpm) {
  for (const k of keys) S.cur[k] = currentVersion(k);
  if (rc === 0) {
    for (const k of keys) if (S.cur[k]) S.latest[k] = S.cur[k];
  }
  currentRuntimeVersions();
  // 安装前没有 npm、这次刚装上：远端最新版还是空的，标记失效让菜单补查一次
  const npmKeys = ['claude', 'codex', 'pi', 'codebuddy'];
  if (!hadNpm && isFile(pNpmCli()) && npmKeys.some((k) => !S.latest[k])) S.fresh = false;
}

// 卸载后只刷新本地状态：不联网、不打印「正在获取版本信息...」
function refreshAfterUninstall(keys) {
  const full = keys.length === COMPONENTS.length;
  const list = full ? COMPONENTS : keys;
  for (const k of list) S.cur[k] = currentVersion(k);
  if (full) currentRuntimeVersions();
  S.fresh = true;
}

function statusLine(name, cur, latest) {
  const c = cur || '-';
  let state;
  let color;
  if (!latest) {
    state = '最新版未知';
    color = C.dim;
  } else if (c === '-') {
    state = `未安装 → ${latest}`;
    color = C.red;
  } else if (c === latest) {
    state = '已是最新';
    color = C.green;
  } else {
    state = `可更新 → ${latest}`;
    color = C.yellow;
  }
  out(`  ${padVisual(name, 13)} ${padVisual(c, 12)} ${color}${state}${C.reset}`);
}

function printStatus() {
  out(`  组件${' '.repeat(10)}当前版本${' '.repeat(5)}状态`);
  out('  ──────────────────────────────────────────');
  statusLine('Node.js', S.curNode, S.latestNode);
  statusLine('npm', S.curNpm, S.latestNpm);
  out('  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌');
  statusLine('Claude Code', S.cur.claude, S.latest.claude);
  statusLine('Codex CLI', S.cur.codex, S.latest.codex);
  statusLine('Antigravity', S.cur.agy, S.latest.agy);
  statusLine('Pi', S.cur.pi, S.latest.pi);
  statusLine('CodeBuddy', S.cur.codebuddy, S.latest.codebuddy);
}

// ---------------------------------------------------------------- 交互输入

let rl = null;
let helpPrinted = false;

function getRl() {
  if (!rl) {
    rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: Boolean(process.stdin.isTTY),
    });
  }
  return rl;
}

// 关闭并丢弃单例 readline：外部进程（npm / curl / node）运行期间不让它继续占用 stdin，
// 避免缓存的按键在菜单重绘时突然生效导致乱跳
function closeRl() {
  if (!rl) return;
  const r = rl;
  rl = null;
  try { r.close(); } catch { /* ignore */ }
  try {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function' && process.stdin.isRaw) {
      process.stdin.setRawMode(false);
    }
  } catch { /* ignore */ }
  try {
    if (process.stdin.isTTY && typeof process.stdin.pause === 'function') process.stdin.pause();
  } catch { /* ignore */ }
}

function ask(prompt) {
  return new Promise((resolve) => {
    let text = String(prompt);
    // readline 处理多行 prompt 时光标位置会算错：前导换行先自己输出，只把单行交给 question
    let lead = '';
    if (text.startsWith('\n')) {
      lead = '\n';
      text = text.replace(/^\n+/, '');
    }
    const r = getRl();
    if (lead) process.stdout.write(lead);
    let settled = false;
    const onClose = () => {
      if (settled) return;
      settled = true;
      resolve(null);
    };
    r.once('close', onClose);
    r.question(text, (answer) => {
      if (settled) return;
      settled = true;
      r.removeListener('close', onClose);
      resolve(answer);
    });
  });
}

async function confirmOverwrite(what) {
  const ans = await ask(`\n  ${C.yellow}${what} 已存在，覆盖重装？[y/n] ${C.reset}`);
  if (ans === null) { out(''); return false; }
  const v = ans.replace(/\s+/g, '').toLowerCase();
  if (v === 'y' || v === 'yes') { out(''); return true; }
  out(`\n  ${C.dim}已取消，未做任何改动。${C.reset}`);
  return false;
}

async function confirmYes(promptText) {
  const ans = await ask(promptText);
  return ans === 'yes';
}

// ---------------------------------------------------------------- install

function writePkgJson(dir, name, allow) {
  const body = allow
    ? `{\n  "name": "${name}",\n  "version": "0.0.0",\n  "private": true,\n  "allowScripts": ${allow}\n}\n`
    : `{\n  "name": "${name}",\n  "version": "0.0.0",\n  "private": true\n}\n`;
  fs.mkdirSync(path.join(H, dir), { recursive: true });
  fs.writeFileSync(path.join(H, dir, 'package.json'), body, 'utf8');
}

function npmInstall(prefix, spec) {
  const node = pNode();
  const r = run(node, [pNpmCli(), 'install', '--prefix', prefix, spec, '--no-audit', '--no-fund', '--loglevel=warn'], {
    timeout: 30 * 60 * 1000,
    env: { ...process.env, PATH: `${path.dirname(node)}${path.delimiter}${process.env.PATH || ''}`, npm_config_cache: pNpmCache() },
  });
  if (r.stdout) out(tailLines(r.stdout, 4));
  if (r.stderr) out(tailLines(r.stderr, 4));
  return r.status === 0;
}

function installAgent(key, label, ver) {
  out(`\n  ${C.cyan}→ ${label} ${ver}${C.reset}`);
  const dir = path.join(H, key);
  if (!npmInstall(dir, `${PKG[key]}@${ver}`)) {
    bad(`${label} 安装失败`);
    return false;
  }
  ok(`${label} 完成`);
  return true;
}

async function findAgyBinary(dir) {
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let list = [];
    try { list = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && e.name === 'antigravity') {
        if (!IS_WIN) fs.chmodSync(full, 0o755);
        const r = run(full, ['--version'], { timeout: 60000 });
        if (r.status === 0) return full;
      }
    }
  }
  return '';
}

async function installAgy(ver) {
  if (ver && ver !== 'latest') {
    bad('AGY_VER 只接受 latest 或留空；manifest 只提供最新版，旧版没有可靠下载地址');
    return false;
  }
  migrateLegacyAgyDir();
  step('安装 Antigravity');
  out(`  ${C.dim}读取版本清单...${C.reset}`);
  const m = await agyManifest();
  if (!m) {
    bad(`无法读取 Antigravity 版本清单（检查 ${PLAT ? PLAT.manifest : '未支持平台'} 是否可达）`);
    return false;
  }
  ok(`选定 ${m.version}`);

  const isExePkg = /\.exe$/i.test(m.url);
  const pkgFile = path.join(S.tmp, isExePkg ? 'agy.exe' : 'agy.tgz');
  out(`  ${C.dim}下载中（约 86 MB，解压后约 220 MB）...${C.reset}`);
  if (!(await download(m.url, pkgFile))) {
    bad('Antigravity 下载失败');
    return false;
  }
  step('校验 sha512');
  if (!(await verifySha512(pkgFile, m.sha512))) {
    bad('sha512 不匹配，已丢弃下载包，未安装');
    return false;
  }
  ok('校验通过');

  let src = pkgFile;
  if (!isExePkg) {
    const outDir = path.join(S.tmp, 'agy-extract');
    if (!untar(pkgFile, outDir)) {
      bad('Antigravity 解压或验证失败，未安装');
      return false;
    }
    src = await findAgyBinary(outDir);
    if (!src) {
      bad('Antigravity 解压或验证失败，未安装');
      return false;
    }
  } else {
    if (!IS_WIN) {
      bad('manifest 返回了 Windows 可执行文件，但当前不是 Windows，已停止');
      return false;
    }
    const probe = run(pkgFile, ['--version'], { timeout: 60000 });
    if (probe.status !== 0) {
      bad('下载的可执行文件无法运行，未安装');
      return false;
    }
  }

  fs.mkdirSync(pAgyDir(), { recursive: true });
  const agyTarget = pAgy();
  // 同目录临时文件 + 原子 rename：避免覆盖正在运行的 agy 触发 ETXTBSY
  const agyTmp = path.join(path.dirname(agyTarget), `.${path.basename(agyTarget)}.new-${process.pid}`);
  try {
    fs.copyFileSync(src, agyTmp);
    if (!IS_WIN) fs.chmodSync(agyTmp, 0o755);
    if (IS_WIN && exists(agyTarget)) {
      try {
        fs.renameSync(agyTmp, agyTarget);
      } catch {
        fs.rmSync(agyTarget, { force: true });
        fs.renameSync(agyTmp, agyTarget);
      }
    } else {
      fs.renameSync(agyTmp, agyTarget);
    }
  } catch (e) {
    try { fs.rmSync(agyTmp, { force: true }); } catch { /* ignore */ }
    const code = e && e.code ? e.code : '';
    if (code === 'EBUSY') {
      bad('复制 Antigravity 失败：目标正在运行或被占用（EBUSY），请先退出 agy 后重试');
    } else if (code === 'EPERM') {
      bad('复制 Antigravity 失败：没有权限或被系统占用（EPERM），请检查权限或退出 agy 后重试');
    } else if (code === 'ETXTBSY') {
      bad('复制 Antigravity 失败：目标程序正在运行（ETXTBSY），请先退出 agy 后重试');
    } else {
      bad(`复制 Antigravity 失败${code ? `（${code}）` : ''}：${e && e.message ? e.message : e}`);
    }
    return false;
  }
  try {
    fs.writeFileSync(pAgyVer(), `${m.version}\n`, 'utf8');
  } catch {
    try { fs.rmSync(pAgy(), { force: true }); } catch { /* ignore */ }
    bad('写入版本记录失败，已回滚');
    return false;
  }
  ok(`Antigravity ${m.version} → ${pAgy()}`);
  return true;
}

async function installRuntimeNode(ver) {
  step(`安装便携 Node v${ver}`);
  out(`  ${C.dim}下载中（约 50 MB）...${C.reset}`);
  if (!(await fetchNodeArchive(ver))) {
    bad(`Node 下载或解压失败（检查版本号 v${ver} 是否存在）`);
    return false;
  }
  try {
    installNodeBinary(stagedNodePath(ver), pNode());
  } catch (e) {
    bad(`复制 node 失败：${e && e.code ? `${e.code} ` : ''}${e && e.message ? e.message : e}`);
    return false;
  }
  const v = firstLine(run(pNode(), ['-v']).stdout);
  if (!v) { bad('新 Node 无法运行'); return false; }
  ok(`${v} → ${pNode()}`);
  return true;
}

async function installRuntimeNpm(ver) {
  step(`安装便携 npm v${ver}`);
  const pkg = await fetchNpmPackage(ver);
  if (!pkg) { bad('npm 下载或解压失败'); return false; }
  const target = pNpmDir();
  if (!rmPath(target)) { bad('无法清理旧 npm 目录'); return false; }
  if (!copyTree(pkg, target)) { bad('复制 npm 失败'); return false; }
  if (!isFile(pNpmCli())) { bad(`npm 入口缺失：${pNpmCli()}`); return false; }
  const v = firstLine(run(pNode(), [pNpmCli(), '-v']).stdout);
  if (!v) { bad('新 npm 无法运行'); return false; }
  ok(`${v} → ${target}`);
  return true;
}

function claudeGitHint() {
  if (!IS_WIN) return;
  const hasGit = hasCmd('git');
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (hasGit || isFile(gitBash)) return;
  out(`  ${C.yellow}!${C.reset} 未检测到 Git for Windows：Claude Code 在 Windows 上运行需要它`);
  out(`  ${C.dim}  下载：https://git-scm.com/download/win（不阻断安装，装完再装 Git 也行）${C.reset}`);
}

async function installAction(key) {
  closeRl();
  const nodeVerEnv = process.env.NODE_VER || '';
  const npmVerEnv = process.env.NPM_VER || '';
  const claudeVer = process.env.CLAUDE_VER || 'latest';
  const codexVer = process.env.CODEX_VER || 'latest';
  const piVer = process.env.PI_VER || 'latest';
  const codebuddyVer = process.env.CODEBUDDY_VER || 'latest';
  const agyVer = process.env.AGY_VER || 'latest';
  const skipAgents = process.env.SKIP_AGENTS || '0';
  const skipLinks = process.env.SKIP_LINKS || '0';

  let binDir = '';
  let fail = 0;
  let checkList = [];

  if (!['all', ...COMPONENTS].includes(key)) {
    bad(`未知组件：${key}（可用 all / claude / codex / agy(antigravity) / pi / codebuddy）`);
    return 1;
  }

  step('检查环境');
  if (!platformGuard()) return 1;
  ok(`架构 ${process.arch}（${PLAT.label}）`);
  if (isMusl()) { muslError(); return 1; }
  const haveCurl = hasCmd('curl');
  const haveTar = hasCmd('tar');
  if (!haveCurl) warn('未找到 curl，将回退 Node 内置 fetch 下载');
  if (!haveTar) warn('未找到 tar，解压可能失败');
  if (haveCurl && haveTar) ok('curl / tar 可用');
  if (!os.homedir()) { bad('HOME 未设置'); return 1; }
  out(`  ${C.dim}安装目标：${H}${C.reset}`);

  // 已有安装确认
  if (key === 'all') {
    const installed = COMPONENTS.some((c) => (c === 'agy' ? agyInstalled() : isDir(path.join(H, c, 'node_modules'))));
    if (installed && !S.force) {
      if (INTERACTIVE) {
        if (!(await confirmOverwrite('五个 CLI'))) return 1;
        S.force = true;
        S.confirmed = true;
      } else {
        warn('检测到已有安装。如需覆盖请加 --force，或直接 setup 修复入口');
        return 1;
      }
    }
    if (installed) warn('覆盖：将替换现有目录');
  } else {
    const label = displayName(key);
    const installed = key === 'agy'
      ? agyInstalled()
      : isDir(path.join(H, key, 'node_modules'));
    if (installed && !S.force) {
      if (INTERACTIVE) {
        const cur = currentVersion(key);
        if (!(await confirmOverwrite(cur ? `${label}（${cur}）` : label))) return 1;
        S.force = true;
        S.confirmed = true;
      } else {
        warn(`${label} 已安装（${currentVersion(key)}）。如需覆盖请用：${LAUNCHER} install --force ${key}`);
        return 1;
      }
    }
    if (installed) warn(`覆盖：将替换现有 ${label}`);
  }

  // 确认输入已收完，进入网络与 npm 等外部进程前彻底放开 stdin
  closeRl();
  out(`  ${C.dim}测试 registry 连通性...${C.reset}`);
  if (!(await probeUrl('https://registry.npmjs.org/'))) {
    bad('无法访问 registry.npmjs.org，检查网络或代理');
    return 1;
  }
  if (!(await probeUrl('https://nodejs.org/dist/'))) {
    bad('无法访问 nodejs.org');
    return 1;
  }
  ok('网络正常');

  step('创建目录结构');
  if (key === 'all' || key === 'agy') migrateLegacyAgyDir();
  for (const c of key === 'all' ? COMPONENTS : [key]) fs.mkdirSync(path.join(H, compDir(c)), { recursive: true });
  fs.mkdirSync(path.dirname(pNode()), { recursive: true });
  fs.mkdirSync(pNpmDir(), { recursive: true });
  fs.mkdirSync(pNpmCache(), { recursive: true });
  S.tmp = path.join(H, '.install-tmp');
  rmPath(S.tmp);
  fs.mkdirSync(S.tmp, { recursive: true });
  ok(`${H}/{claude,codex,antigravity,pi,codebuddy,.dependencies}`);

  // 安装阶段把便携 Node 放进 PATH，供包自身生命周期脚本调用
  process.env.PATH = `${path.dirname(pNode())}${path.delimiter}${process.env.PATH || ''}`;
  process.env.npm_config_cache = pNpmCache();

  const refreshRuntime = S.force && key === 'all' && !S.confirmed;

  const curNodeRaw = exists(pNode()) ? firstLine(run(pNode(), ['-v']).stdout) : '';
  const curNodeVer = curNodeRaw.replace(/^v/, '');
  const curNpmVer = curNodeRaw && isFile(pNpmCli())
    ? firstLine(run(pNode(), [pNpmCli(), '-v']).stdout)
    : '';

  let needNode = refreshRuntime || !curNodeRaw;
  const needNpm = refreshRuntime || !curNpmVer;
  let sameVerLocked = false;
  let nodeVer = '';

  if (needNode) {
    nodeVer = nodeVerEnv;
    if (!nodeVer) {
      step('解析最新 Node LTS');
      nodeVer = await resolveNodeVer();
      ok(`选定 v${nodeVer}`);
    }
    // Windows 无法覆盖正在运行的 node.exe；同版本强制刷新没有意义
    const runningPortableNode = path.resolve(process.execPath) === path.resolve(pNode());
    if (IS_WIN && runningPortableNode && curNodeVer === String(nodeVer).replace(/^v/, '')) {
      needNode = false;
      sameVerLocked = true;
    }
  }

  if (needNode) {
    if (!(await installRuntimeNode(nodeVer))) return 1;
  } else {
    step('便携运行时');
    if (sameVerLocked) {
      ok(`Node ${curNodeRaw} 已是目标版本且正在被 Windows 占用，跳过同版本覆盖`);
    } else {
      ok(`Node ${curNodeRaw} 已存在，跳过下载`);
      if (!isFile(pPlatform())) writePlatformMarker();
    }
  }

  if (needNpm) {
    let npmVer = npmVerEnv;
    if (!npmVer) {
      step('解析最新 npm');
      npmVer = await resolveNpmVer();
      ok(`选定 ${npmVer}`);
    }
    if (!(await installRuntimeNpm(npmVer))) return 1;
  } else {
    ok(`npm ${curNpmVer} 已存在，跳过下载`);
  }

  if (key === 'all') {
    if (skipAgents === '1') {
      step('跳过五个 AI（SKIP_AGENTS=1）');
    } else {
      step('安装五个 AI（下载约 1 GB，请耐心等待）');
      writePkgJson('claude', 'agents-claude-code', PKG_ALLOW.claude);
      writePkgJson('codex', 'agents-codex-cli', '');
      writePkgJson('pi', 'agents-pi', PKG_ALLOW.pi);
      writePkgJson('codebuddy', 'agents-codebuddy-cli', '');
      if (!installAgent('claude', 'Claude Code', claudeVer)) { bad('Claude Code 安装失败'); return 1; }
      if (!installAgent('codex', 'Codex CLI', codexVer)) { bad('Codex CLI 安装失败'); return 1; }
      if (!(await installAgy(agyVer))) { bad('Antigravity 安装失败'); return 1; }
      if (!installAgent('pi', 'Pi', piVer)) { bad('Pi 安装失败'); return 1; }
      if (!installAgent('codebuddy', 'CodeBuddy', codebuddyVer)) { bad('CodeBuddy 安装失败'); return 1; }
      checkList = ['claude', 'codex', 'agy', 'pi', 'codebuddy', 'cbc'];
      claudeGitHint();
    }
  } else {
    const label = displayName(key);
    if (skipAgents === '1') {
      step(`跳过 ${label}（SKIP_AGENTS=1，只装运行时）`);
    } else {
      step(`安装 ${label}`);
      if (key === 'agy') {
        if (!(await installAgy(agyVer))) { bad('Antigravity 安装失败'); return 1; }
      } else {
        if (key === 'claude') writePkgJson('claude', 'agents-claude-code', PKG_ALLOW.claude);
        if (key === 'codex') writePkgJson('codex', 'agents-codex-cli', '');
        if (key === 'pi') writePkgJson('pi', 'agents-pi', PKG_ALLOW.pi);
        if (key === 'codebuddy') writePkgJson('codebuddy', 'agents-codebuddy-cli', '');
        const ver = { claude: claudeVer, codex: codexVer, pi: piVer, codebuddy: codebuddyVer }[key];
        if (!installAgent(key, label, ver)) { bad(`${label} 安装失败`); return 1; }
        if (key === 'claude') claudeGitHint();
      }
      checkList = entryNames(key);
    }
  }

  if (skipLinks === '1') {
    step('跳过入口创建（SKIP_LINKS=1）');
  } else if (skipAgents === '1') {
    step('跳过入口创建（未装任何 CLI，避免写出指向空文件的命令）');
  } else {
    step('建立命令入口');
    if (!syncSelfCopy()) return 1;
    binDir = pickBinDir();
    if (!binDir) { bad('找不到可写的 bin 目录'); return 1; }
    ok(`入口目录：${binDir}`);
    if (!writeEntries(binDir, true, key === 'all' ? [] : [key])) return 1;
    if (IS_WIN) {
      const homeBin = path.join(H, 'bin');
      if (!process.env.AGENTS_BIN_DIR) {
        if (maintainUserPath(homeBin, 'add')) ok(`已把 ${homeBin} 加入用户 PATH（新开终端生效）`);
      } else {
        out(`  ${C.dim}已指定 AGENTS_BIN_DIR，不改动用户 PATH（避免测试污染环境）${C.reset}`);
      }
    }
  }

  const nodeOnPath = skipLinks === '1' ? 0 : 1;
  fail = verifyCommands(binDir, nodeOnPath, checkList) ? 0 : 1;

  cleanupTmp();
  out(`\n${C.dim}工具箱总体积（${H} 全部内容，含其他组件与便携 Node）：${duSh(H)}${C.reset}`);
  if (fail === 0) {
    out(`${C.green}${C.bold}安装完成。${C.reset}`);
    out(`\n${C.bold}下一步：${C.reset}`);
    out('  · 新开终端跑 claude / codex / agy / pi / codebuddy（首次会引导登录）');
    if (binDir) out(`  · 任意目录敲 agg 进菜单；agg update / agg setup / agg install … 等价于直接运行本脚本`);
    out(`  · 登录态存在 ${loginStateHint()}，不在 ${H} 内`);
    if (S.action === 'menu') out('  · 更新版本选「2 更新」，修入口选「4 设置环境」');
    else out('  · 更新版本用 update，修入口用 setup');
  } else {
    out(`${C.red}${C.bold}部分组件验证失败，请把上面报错发出来。${C.reset}`);
  }
  return fail;
}

// ---------------------------------------------------------------- 干净环境实测

function cleanEnv(binDir, nodeOnPath) {
  if (IS_WIN) {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const pathValue = [
      nodeOnPath && binDir ? binDir : path.dirname(pNode()),
      path.join(sysRoot, 'System32'),
      sysRoot,
    ].join(';');
    return {
      PATH: pathValue,
      SystemRoot: sysRoot,
      SystemDrive: process.env.SystemDrive || 'C:',
      ComSpec: process.env.ComSpec || path.join(sysRoot, 'System32', 'cmd.exe'),
      USERPROFILE: process.env.USERPROFILE || os.homedir(),
      TEMP: process.env.TEMP || os.tmpdir(),
      TMP: process.env.TMP || os.tmpdir(),
      PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD',
    };
  }
  const first = binDir || path.dirname(pNode());
  return {
    HOME: os.homedir(),
    PATH: `${first}:/usr/bin:/bin:/usr/sbin:/sbin`,
  };
}

function probeVersion(name, env, arg = '--version') {
  if (IS_WIN) {
    const r = run(env.ComSpec, ['/d', '/s', '/c', `${name} ${arg}`], { env, timeout: 60000 });
    return { status: r.status, text: firstLine(r.stdout || r.stderr) };
  }
  const r = run(name, [arg], { env, timeout: 60000 });
  return { status: r.status, text: firstLine(r.stdout || r.stderr) };
}

function verifyCommands(binDir, nodeOnPath, components) {
  let fail = false;
  step('实测命令（模拟无 node 的干净环境）');
  const env = cleanEnv(binDir, nodeOnPath);
  if (nodeOnPath === 1 && binDir) {
    const r = probeVersion('node', env);
    if (r.status === 0 && r.text) ok(`node：${r.text}`);
    else { bad(`node 无法运行${r.text ? `：${r.text}` : ''}`); fail = true; }
  } else {
    const r = run(pNode(), ['--version']);
    const t = firstLine(r.stdout);
    if (r.status === 0 && t) ok(`node：${t}`);
    else { bad('便携 node 无法运行'); fail = true; }
  }

  for (const name of components) {
    if (binDir) {
      const r = probeVersion(name, env);
      if (r.status === 0 && r.text) ok(`${name}：${r.text}`);
      else { bad(`${name} 无法运行${r.text ? `：${r.text}` : ''}`); fail = true; }
      continue;
    }
    const inv = entryInvocation(name);
    if (!inv) { bad(`${name} 找不到入口`); fail = true; continue; }
    const r = run(inv.cmd, [...inv.args, '--version'], { timeout: 60000 });
    const text = firstLine(r.stdout || r.stderr);
    if (r.status === 0 && text) ok(`${name}：${text}`);
    else { bad(`${name} 无法运行${text ? `：${text}` : ''}`); fail = true; }
  }

  if (binDir) {
    // 只验退出码：agg 把 --help 完整转发给核心
    const r = probeVersion('agg', env, '--help');
    if (r.status === 0) ok('agg：入口可用');
    else { bad('agg 入口无法运行'); fail = true; }
  }
  return !fail;
}

// ---------------------------------------------------------------- setup

function looksLikeAgentsHome(dir) {
  const nodePlace = IS_WIN
    ? path.join(dir, '.dependencies', 'node', 'node.exe')
    : path.join(dir, '.dependencies', 'node', 'bin', 'node');
  return exists(nodePlace)
    || isDir(path.join(dir, 'claude'))
    || isDir(path.join(dir, 'codex'))
    || isDir(path.join(dir, 'antigravity'))
    || isDir(path.join(dir, 'agy'))
    || isDir(path.join(dir, 'pi'));
}

function resolveAgentsHome() {
  const cands = [];
  // 通过 agg 运行时脚本在 <root>/.dependencies/agents-green，反推 <root>
  const selfReal = realOrSelf(SELF_DIR);
  if (selfReal) {
    const parent = path.dirname(selfReal);
    if (path.basename(selfReal) === 'agents-green' && path.basename(parent) === '.dependencies') {
      cands.push(path.dirname(parent));
    }
  }
  cands.push(SELF_DIR, path.join(os.homedir(), '.agents'));
  for (const c of cands) {
    if (looksLikeAgentsHome(c)) return c;
  }
  return '';
}

function clearQuarantine() {
  if (!IS_MAC) return true;
  step('检查 quarantine 属性');
  const r = run('xattr', ['-p', 'com.apple.quarantine', pNode()]);
  if (r.status === 0) {
    out(`  ${C.dim}清理中（整个目录，约需数十秒）...${C.reset}`);
    const c = run('xattr', ['-cr', H]);
    if (c.status === 0) {
      ok('已清除，否则 Gatekeeper 会拦截二进制');
      return true;
    }
    warn('清理未完全成功（个别文件可能权限不足）');
    out(`  ${C.dim}可手动执行：xattr -cr ${H}${C.reset}`);
    return false;
  }
  ok('无 quarantine（本地复制/rsync 传输不会带）');
  return true;
}

function checkArchAndPresent() {
  step('检查运行环境');
  if (!platformGuard()) return false;
  ok(`架构 ${process.arch}（${PLAT.label}）`);
  if (isMusl()) { muslError(); return false; }

  let marker = '';
  try { marker = fs.readFileSync(pPlatform(), 'utf8').trim(); } catch { marker = ''; }
  if (marker && marker !== PLATFORM_KEY) {
    bad(`.dependencies/.platform 记录的是 ${marker}，当前是 ${PLATFORM_KEY}`);
    warn('运行时与本机不匹配，请重新 install --force 或换回原机器');
    return false;
  }

  if (exists(pNode())) {
    const v = firstLine(run(pNode(), ['-v']).stdout);
    if (!v) { bad('便携 Node 存在但无法运行（架构不匹配？）'); return false; }
    ok(`便携 Node：${v}`);
  } else {
    bad(`找不到便携 Node：${pNode()}`);
    return false;
  }

  S.present = [];
  for (const c of COMPONENTS) {
    const installed = c === 'agy'
      ? agyInstalled()
      : isDir(path.join(H, c, 'node_modules'));
    if (installed) S.present.push(c);
    else warn(`未安装 ${c}（跳过该组件的入口）`);
  }
  if (!S.present.length) {
    bad('claude / codex / agy / pi / codebuddy 一个都没装，无法继续');
    return false;
  }
  ok(`已安装 ${S.present.length}/5 个组件`);
  return true;
}

async function setupAction() {
  closeRl();
  if (!HOME_SET) {
    const root = resolveAgentsHome();
    if (root) H = root;
    else {
      bad(`找不到安装目录：${SELF_DIR} 和 ${path.join(os.homedir(), '.agents')} 都不像本方案的安装根`);
      out(`  ${C.dim}请显式指定：AGENTS_HOME=/实际路径 ${LAUNCHER} setup${C.reset}`);
      return 1;
    }
  }

  out(`\n${C.bold}${C.cyan}────  agents-green  部署检查  ────${C.reset}`);
  out(`${C.dim}位置：${H}${C.reset}`);

  // setup 会重建入口，先把老目录迁到 antigravity/，入口才能指向正确路径
  migrateLegacyAgyDir();

  if (!checkArchAndPresent()) {
    out(`\n${C.red}环境不满足，已中止。${C.reset}`);
    return 1;
  }

  if (IS_MAC) clearQuarantine();

  step('建立命令入口');
  if (!syncSelfCopy()) return 1;
  const binDir = pickBinDir();
  if (!binDir) { bad('找不到可写的 bin 目录'); return 1; }
  ok(`入口目录：${binDir}`);
  const withNode = process.env.NO_NODE_LINK === '1' ? false : true;
  if (!writeEntries(binDir, withNode, S.present)) return 1;

  if (IS_WIN) {
    const homeBin = path.join(H, 'bin');
    if (!process.env.AGENTS_BIN_DIR) {
      if (maintainUserPath(homeBin, 'add')) ok(`已把 ${homeBin} 加入用户 PATH（新开终端生效）`);
    } else {
      out(`  ${C.dim}已指定 AGENTS_BIN_DIR，不改动用户 PATH${C.reset}`);
    }
    if (S.present.includes('claude')) claudeGitHint();
  } else {
    const pathList = (process.env.PATH || '').split(path.delimiter);
    if (pathList.includes(binDir)) {
      ok('该目录已在 PATH 中');
    } else if (process.platform === 'linux') {
      warn(`${binDir} 不在当前 PATH；请把它加入 ~/.bashrc 或 ~/.zshrc：`);
      out(`     export PATH="${binDir}:$PATH"`);
    } else {
      warn(`${binDir} 不在当前 PATH；Magpie 通常仍能扫到，终端需自行加入`);
    }
    if (IS_MAC && binDir === path.join(os.homedir(), '.local', 'bin')) {
      warn('该目录通常不被 Magpie 等 GUI 应用扫描');
      warn('若已装 Homebrew 或愿意用 sudo，改放系统目录更稳：');
      out(`     sudo mkdir -p /usr/local/bin && sudo cp ${binDir}/claude ${binDir}/codex ${binDir}/agy ${binDir}/pi ${binDir}/codebuddy /usr/local/bin/`);
    }
  }

  out('');
  const vfail = verifyCommands(binDir, withNode ? 1 : 0, S.present.flatMap((c) => entryNames(c))) ? 0 : 1;
  if (vfail === 0) out(`${C.green}${C.bold}全部就绪。${C.reset}`);
  else out(`${C.red}有命令无法运行，请把上面报错发出来。${C.reset}`);

  out(`\n${C.bold}下一步：${C.reset}`);
  out(`  1. 新开终端窗口，敲 ${S.present.join(' ')} 即可`);
  out(`  2. 任意目录敲 agg 进菜单；agg update / agg setup / agg install … 等价于直接运行本脚本`);
  out(`  3. 首次运行会引导登录，登录态存在 ${loginStateHint()}（不在本目录内）`);
  if (IS_MAC) out('  4. 若用 Magpie，退出并重开一次，Agents 面板才会重新扫描');
  out(`  ${IS_MAC ? '5' : '4'}. 更新版本：菜单选「2 更新」，或运行 ${LAUNCHER} update`);
  return vfail;
}

// ---------------------------------------------------------------- update

function updateMenuLine(title) {
  out(`\n${C.bold}${C.cyan}────  agents-green  ${title}  ────${C.reset}`);
  out(`${C.dim}位置：${H}${C.reset}`);
  out('');
  printStatus();
  out('');
}

async function doUpdate(key) {
  closeRl();
  if (key === 'agy') return updateAgy();
  const dir = path.join(H, key);
  const label = displayName(key);
  out(`\n${C.cyan}→ 更新 ${label}${C.reset}`);
  if (!isFile(path.join(dir, 'package.json'))) {
    out(`  ${C.red}✗ 未安装：找不到 ${dir}/package.json${C.reset}`);
    return 1;
  }
  const before = currentVersion(key).replace(/^\s+/, '');
  out(`  ${C.dim}当前：${before || '未知'}${C.reset}`);
  if (!npmInstall(dir, `${PKG[key]}@latest`)) {
    out(`  ${C.red}✗ 更新失败，当前安装可能已部分变化，请检查或重装${C.reset}`);
    return 1;
  }
  const after = currentVersion(key).replace(/^\s+/, '');
  S.cur[key] = after;
  S.latest[key] = after;
  S.fresh = true;
  if (before === after) out(`  ${C.green}✓ 已是最新：${after}${C.reset}`);
  else out(`  ${C.green}✓ 已更新：${before || '未知'} → ${after}${C.reset}`);
  return 0;
}

// 迁移目录后，把仍指向旧路径的 agy 入口改成新路径（只处理本脚本生成的文件）
function rewriteAgyEntry() {
  for (const d of binCandidates()) {
    if (!isDir(d)) continue;
    for (const name of entryNames('agy')) {
      const target = IS_WIN ? path.join(d, `${name}.cmd`) : path.join(d, name);
      const companion = IS_WIN ? path.join(d, name) : '';
      for (const p of [...new Set([target, companion].filter(Boolean))]) {
        if (!isEntryFile(p) || !isOursEntry(p)) continue;
        const body = IS_WIN
          ? (p.toLowerCase().endsWith('.cmd') ? winEntryBody(name) : gitBashEntryBody(name))
          : unixEntryBody(name);
        if (!body) continue;
        if (IS_WIN && p.toLowerCase().endsWith('.cmd')) writeCmdShim(p, body);
        else writeShim(p, body);
      }
    }
  }
}

async function updateAgy() {
  out(`\n${C.cyan}→ 更新 Antigravity${C.reset}`);
  const migrated = migrateLegacyAgyDir();
  // 旧目录还在、新目录也没建起来时不能继续，否则会往不存在的目录里替换
  if (!migrated && isDir(pLegacyAgyDir()) && !isDir(pAgyDir())) {
    bad(`旧目录 ${pLegacyAgyDir()} 无法迁移，本次未更新`);
    return 1;
  }
  if (migrated) rewriteAgyEntry();
  const bin = pAgy();
  if (!agyInstalled()) {
    out(`  ${C.red}✗ 未安装：找不到 ${pAgyDir()}${C.reset}`);
    return 1;
  }
  const before = currentVersion('agy');
  out(`  ${C.dim}当前：${before || '未知'}${C.reset}`);

  step('查询最新版本');
  const m = await agyManifest();
  if (!m) { bad('无法读取 Antigravity 版本清单，本次未更新'); return 1; }
  ok(`最新 ${m.version}`);
  if (before === m.version && exists(bin)) {
    out(`\n${C.green}✓ 已是最新：${m.version}${C.reset}`);
    S.cur.agy = m.version;
    S.latest.agy = m.version;
    S.fresh = true;
    return 0;
  }

  S.tmp = path.join(H, '.update-tmp');
  if (!rmPath(S.tmp)) { bad(`无法准备更新临时目录：${S.tmp}`); S.tmp = ''; return 1; }
  fs.mkdirSync(S.tmp, { recursive: true });

  const isExePkg = /\.exe$/i.test(m.url);
  const pkgFile = path.join(S.tmp, isExePkg ? 'agy.exe' : 'agy.tgz');
  step(`下载 Antigravity ${m.version}（约 86 MB）`);
  if (!(await download(m.url, pkgFile))) {
    bad('下载失败，当前安装未改动');
    cleanupTmp();
    return 1;
  }
  step('校验 sha512');
  if (!(await verifySha512(pkgFile, m.sha512))) {
    bad('sha512 不匹配，已丢弃下载包，当前安装未改动');
    cleanupTmp();
    return 1;
  }
  ok('校验通过');

  let src = pkgFile;
  if (!isExePkg) {
    const outDir = path.join(S.tmp, 'agy-extract');
    if (!untar(pkgFile, outDir)) {
      bad('解压或验证失败，当前安装未改动');
      cleanupTmp();
      return 1;
    }
    src = await findAgyBinary(outDir);
    if (!src) {
      bad('解压或验证失败，当前安装未改动');
      cleanupTmp();
      return 1;
    }
  } else {
    const probe = run(pkgFile, ['--version'], { timeout: 60000 });
    if (probe.status !== 0) {
      bad('新可执行文件无法运行，当前安装未改动');
      cleanupTmp();
      return 1;
    }
  }

  const oldBackup = path.join(S.tmp, IS_WIN ? 'agy.old.exe' : 'agy.old');
  if (isFile(bin)) {
    try { fs.copyFileSync(bin, oldBackup); } catch {
      bad('无法备份当前 Antigravity，更新已停止');
      cleanupTmp();
      return 1;
    }
  }

  step('替换二进制');
  let failReason = '';
  try {
    const tmpNew = `${bin}.new`;
    try { fs.rmSync(tmpNew, { force: true }); } catch { /* ignore */ }
    fs.copyFileSync(src, tmpNew);
    if (!IS_WIN) fs.chmodSync(tmpNew, 0o755);
    if (IS_WIN) {
      try { fs.renameSync(tmpNew, bin); } catch {
        try { fs.rmSync(bin, { force: true }); } catch { /* ignore */ }
        fs.renameSync(tmpNew, bin);
      }
    } else {
      fs.renameSync(tmpNew, bin);
    }
  } catch (e) {
    failReason = e && (e.code === 'EBUSY' || e.code === 'EPERM')
      ? 'Antigravity 正在运行，无法替换'
      : '替换二进制失败';
  }

  if (failReason) {
    bad(`${failReason}，开始恢复原 Antigravity`);
    if (isFile(oldBackup)) {
      try {
        fs.copyFileSync(oldBackup, bin);
        if (!IS_WIN) fs.chmodSync(bin, 0o755);
        ok('原 Antigravity 已恢复');
        cleanupTmp();
      } catch {
        bad(`自动恢复未完成，备份保留在 ${S.tmp}`);
        S.tmp = '';
      }
    } else {
      bad('没有可恢复的旧二进制（原本未安装）');
      cleanupTmp();
    }
    if (IS_WIN) out(`  ${C.dim}请先关闭正在运行的 Antigravity 窗口再重试。${C.reset}`);
    return 1;
  }

  try { fs.writeFileSync(pAgyVer(), `${m.version}\n`, 'utf8'); } catch {
    warn(`二进制已替换，但版本记录写入失败：${pAgyVer()}`);
  }
  S.cur.agy = m.version;
  S.latest.agy = m.version;
  S.fresh = true;
  out(`  ${C.green}✓ 已更新：${before || '未知'} → ${m.version}${C.reset}`);
  cleanupTmp();
  return 0;
}

function restoreRuntime(nodeOld, npmOld, npmDir) {
  let rc = 0;
  if (npmOld && isDir(npmOld)) {
    const okRestore = rmPath(npmDir) && (() => {
      try { fs.renameSync(npmOld, npmDir); return true; } catch { return false; }
    })();
    if (!okRestore) {
      bad(`npm 恢复失败，旧目录保留在 ${npmOld}`);
      rc = 1;
    }
  }
  if (nodeOld && isFile(nodeOld)) {
    try {
      const rb = `${pNode()}.rollback`;
      fs.copyFileSync(nodeOld, rb);
      if (!IS_WIN) fs.chmodSync(rb, 0o755);
      fs.renameSync(rb, pNode());
    } catch {
      bad(`Node 恢复失败，旧文件保留在 ${nodeOld}`);
      rc = 1;
    }
  }
  return rc;
}

// Windows 下运行时被自己占用时，写出交接脚本，由 .cmd 收尾
function writeRuntimeHandoff({ stagedNode, npmNew, npmOld, npmDir, npmCli }) {
  if (!HANDOFF_FILE) return false;
  const lines = [
    '@echo off',
    'setlocal EnableExtensions',
    'set "RC=0"',
    `set "NEW_NODE=${stagedNode}"`,
    `set "NODE_DST=${pNode()}"`,
    `set "NODE_BAK=${stagedNode}.old"`,
  ];
  if (npmNew) {
    lines.push(`set "NPM_NEW=${npmNew}"`, `set "NPM_DST=${npmDir}"`, `set "NPM_OLD=${npmOld}"`);
  }
  lines.push(
    'move /y "%NODE_DST%" "%NODE_BAK%" >nul 2>&1',
    'if errorlevel 1 goto fail_untouched',
    'copy /y "%NEW_NODE%" "%NODE_DST%" >nul 2>&1',
    'if errorlevel 1 goto restore',
  );
  if (npmNew) {
    lines.push(
      'move /y "%NPM_DST%" "%NPM_OLD%" >nul 2>&1',
      'if errorlevel 1 goto restore',
      'move /y "%NPM_NEW%" "%NPM_DST%" >nul 2>&1',
      'if errorlevel 1 goto restore',
    );
  }
  lines.push(
    '"%NODE_DST%" -v >nul 2>&1',
    'if errorlevel 1 goto restore',
    `"%NODE_DST%" "${npmCli}" -v >nul 2>&1`,
    'if errorlevel 1 goto restore',
    'del /f /q "%NODE_BAK%" >nul 2>&1',
  );
  if (npmNew) lines.push('if exist "%NPM_OLD%" rmdir /s /q "%NPM_OLD%" >nul 2>&1');
  // 菜单模式会回到菜单并清屏，只在 CLI 模式给明确结果提示
  if (S.action !== 'menu') lines.push('echo 运行时已更新。');
  lines.push(`rmdir /s /q "${S.tmp}" >nul 2>&1`);
  // CLI 模式（退出码 89）由 agents-green.cmd 直接执行本脚本、不再回来，这里顺手删掉自己；
  // 菜单模式（退出码 88）仍保持 exit /b，由调用方 call 之后清理
  if (S.action !== 'menu') lines.push('(goto) 2>nul & del /f /q "%~f0" & exit /b 0');
  else lines.push('exit /b 0');
  lines.push(':restore');
  if (S.action !== 'menu') lines.push('echo 运行时更新失败，已尝试恢复原来的 Node / npm。');
  lines.push(
    'del /f /q "%NODE_DST%" >nul 2>&1',
    'if exist "%NODE_BAK%" move /y "%NODE_BAK%" "%NODE_DST%" >nul 2>&1',
  );
  if (npmNew) {
    lines.push(
      'if exist "%NPM_NEW%" rmdir /s /q "%NPM_NEW%" >nul 2>&1',
      'if exist "%NPM_OLD%" if not exist "%NPM_DST%" move /y "%NPM_OLD%" "%NPM_DST%" >nul 2>&1',
    );
  }
  lines.push('goto fail', ':fail_untouched');
  if (S.action !== 'menu') lines.push('echo 运行时更新失败，当前运行时未改动。');
  lines.push(':fail', 'set "RC=1"');
  // CLI 模式自行收尾删除；失败分支保留非 0 退出码。菜单模式仍交给调用方 call 后删
  if (S.action !== 'menu') lines.push('(goto) 2>nul & del /f /q "%~f0" & exit /b %RC%');
  else lines.push('exit /b %RC%');
  lines.push('');
  try {
    fs.mkdirSync(path.dirname(HANDOFF_FILE), { recursive: true });
    fs.writeFileSync(HANDOFF_FILE, lines.join('\r\n'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function updateRuntime() {
  closeRl();
  const node = pNode();
  if (!exists(node)) { bad(`找不到便携 Node：${node}`); return 1; }

  step('检查当前运行时');
  const curNode = firstLine(run(node, ['-v']).stdout);
  const curNpm = isFile(pNpmCli()) ? firstLine(run(node, [pNpmCli(), '-v']).stdout) : '';
  ok(`Node ${curNode} / npm ${curNpm}`);

  step('解析最新版本');
  const newNode = await resolveNodeVer('');
  const newNpm = await resolveNpmVer('');
  if (!newNode || !newNpm) {
    bad('无法确认最新版本，本次未更新，当前版本保持不变');
    return 1;
  }
  ok(`Node LTS v${newNode} / npm ${newNpm}`);

  if (curNode === `v${newNode}` && curNpm === newNpm) {
    out(`\n${C.green}✓ 运行时已是最新，无需下载。${C.reset}`);
    return 0;
  }

  S.tmp = path.join(H, '.update-tmp');
  if (!rmPath(S.tmp)) { bad(`无法准备更新临时目录：${S.tmp}`); S.tmp = ''; return 1; }
  fs.mkdirSync(S.tmp, { recursive: true });

  let stageNode = '';
  let stageNpm = '';
  let majorChanged = false;

  if (curNode !== `v${newNode}`) {
    step(`准备 Node  ${curNode} → v${newNode}`);
    out(`  ${C.dim}下载中（约 50 MB）...${C.reset}`);
    if (!(await fetchNodeArchive(newNode))) {
      bad('Node 下载或解压失败，当前运行时未改动');
      cleanupTmp();
      return 1;
    }
    stageNode = stagedNodePath(newNode);
    const actual = firstLine(run(stageNode, ['-v']).stdout);
    if (actual !== `v${newNode}`) {
      bad('新 Node 验证失败，当前运行时未改动');
      cleanupTmp();
      return 1;
    }
    const omaj = curNode.replace(/^v/, '').split('.')[0];
    const nmaj = newNode.split('.')[0];
    majorChanged = omaj !== nmaj;
  } else {
    ok(`Node 已是 ${curNode}，跳过`);
  }

  if (curNpm !== newNpm) {
    step(`准备 npm  ${curNpm} → ${newNpm}`);
    const pkg = await fetchNpmPackage(newNpm);
    if (!pkg) {
      bad('npm 下载或解压失败，当前运行时未改动');
      cleanupTmp();
      return 1;
    }
    stageNpm = pkg;
    const checkNode = stageNode || node;
    const v = firstLine(run(checkNode, [path.join(stageNpm, 'bin', 'npm-cli.js'), '-v']).stdout);
    if (v !== newNpm) {
      bad('新 npm 验证失败，当前运行时未改动');
      cleanupTmp();
      return 1;
    }
  } else {
    ok(`npm 已是 ${curNpm}，跳过`);
  }

  // 备份旧运行时 + 准备干净的新 npm 目录，仍未替换
  let nodeOld = '';
  if (stageNode) {
    nodeOld = path.join(S.tmp, IS_WIN ? 'node.old.exe' : 'node.old');
    try { fs.copyFileSync(node, nodeOld); } catch {
      bad('无法备份当前 Node，更新已停止');
      cleanupTmp();
      return 1;
    }
  }
  let npmNew = '';
  const npmDir = pNpmDir();
  const npmOld = path.join(H, '.dependencies', `.npm-old.${process.pid}`);
  if (stageNpm) {
    npmNew = path.join(H, '.dependencies', `.npm-new.${process.pid}`);
    if (exists(npmNew) || exists(npmOld)) {
      bad('发现本次更新所需的临时目录已存在，更新已停止');
      cleanupTmp();
      return 1;
    }
    if (!copyTree(stageNpm, npmNew)) {
      bad('无法准备新 npm 目录，当前运行时未改动');
      rmPath(npmNew);
      cleanupTmp();
      return 1;
    }
  }

  // Windows：当前进程就是被替换的 node.exe 时，交出最后一步
  if (IS_WIN && stageNode) {
    const execReal = normalizeAgentsPath(process.execPath, path.dirname(process.execPath));
    const nodeReal = normalizeAgentsPath(node, path.dirname(node));
    if (execReal && nodeReal && execReal.toLowerCase() === nodeReal.toLowerCase()) {
      if (!writeRuntimeHandoff({ stagedNode: stageNode, npmNew, npmOld, npmDir, npmCli: pNpmCli() })) {
        bad('无法写出交接脚本，更新已停止');
        cleanupTmp();
        return 1;
      }
      out(`  ${C.dim}已准备好替换，交由 agents-green.cmd 完成最后一步...${C.reset}`);
      return S.action === 'menu' ? 88 : 89;
    }
  }

  let failReason = '';
  let applyOk = false;
  try {
    if (stageNode) {
      const tmpNew = `${node}.new`;
      try { fs.rmSync(tmpNew, { force: true }); } catch { /* ignore */ }
      fs.copyFileSync(stageNode, tmpNew);
      if (!IS_WIN) fs.chmodSync(tmpNew, 0o755);
      if (IS_WIN) {
        // 目标已存在 / 被短暂占用时，先删再重命名重试一次
        try { fs.renameSync(tmpNew, node); } catch {
          try { fs.rmSync(node, { force: true }); } catch { /* ignore */ }
          fs.renameSync(tmpNew, node);
        }
      } else {
        fs.renameSync(tmpNew, node);
      }
    }
    if (stageNpm) {
      fs.renameSync(npmDir, npmOld);
      fs.renameSync(npmNew, npmDir);
    }
    const actualNode = firstLine(run(pNode(), ['-v']).stdout);
    const actualNpm = firstLine(run(pNode(), [pNpmCli(), '-v']).stdout);
    if (actualNode !== `v${newNode}` || actualNpm !== newNpm) {
      failReason = '更新后版本验证失败';
    } else {
      applyOk = true;
    }
  } catch (e) {
    failReason = (e && (e.code === 'EBUSY' || e.code === 'EPERM'))
      ? '运行时文件被占用'
      : '替换运行时失败';
  }

  if (!applyOk) {
    bad(`${failReason}，开始恢复原运行时`);
    try { fs.rmSync(`${node}.new`, { force: true }); } catch { /* ignore */ }
    if (npmNew) rmPath(npmNew);
    if (restoreRuntime(nodeOld, npmOld, npmDir) === 0) {
      ok('原 Node / npm 未改动或已恢复');
      cleanupTmp();
    } else {
      bad(`自动恢复未完成，更新备份已保留在 ${S.tmp}`);
      S.tmp = '';
    }
    return 1;
  }

  if (isDir(npmOld)) rmPath(npmOld);
  const finalNode = firstLine(run(pNode(), ['-v']).stdout);
  const finalNpm = firstLine(run(pNode(), [pNpmCli(), '-v']).stdout);
  ok(`Node ${finalNode} / npm ${finalNpm}`);
  cleanupTmp();
  if (majorChanged) {
    warn(`Node 主版本已变，原生模块（koffi 等）可能需要重装：${LAUNCHER} install --force all`);
  }
  out(`\n${C.green}✓ 运行时已更新。${C.reset}`);
  return 0;
}

async function runChoice(choice) {
  closeRl();
  let failed = 0;
  switch (choice) {
    case 1: if ((await doUpdate('claude')) !== 0) failed = 1; break;
    case 2: if ((await doUpdate('codex')) !== 0) failed = 1; break;
    case 3: if ((await doUpdate('agy')) !== 0) failed = 1; break;
    case 4: if ((await doUpdate('pi')) !== 0) failed = 1; break;
    case 5: if ((await doUpdate('codebuddy')) !== 0) failed = 1; break;
    case 6:
      for (const k of COMPONENTS) if ((await doUpdate(k)) !== 0) failed = 1;
      break;
    default: return 2;
  }
  return failed;
}

async function updateAction(args) {
  const node = pNode();
  if (!exists(node)) {
    bad(`找不到便携 Node：${node}`);
    if (S.action === 'menu') out(`  ${C.dim}请先选「1 安装」装出运行时。${C.reset}`);
    else out(`  ${C.dim}请确认 ${H}/.dependencies 目录完整，或先运行 install。${C.reset}`);
    return 1;
  }
  if (!isFile(pNpmCli())) { bad(`找不到便携 npm：${pNpmCli()}`); return 1; }
  process.env.PATH = `${path.dirname(node)}${path.delimiter}${process.env.PATH || ''}`;
  process.env.npm_config_cache = pNpmCache();
  process.env.npm_config_update_notifier = 'false';
  process.env.npm_config_fetch_timeout = '8000';
  process.env.npm_config_fetch_retries = '1';

  if (args.length > 0) {
    const a = args[0];
    if (a === 'all') return runChoice(6);
    if (['1', '2', '3', '4', '5', '6'].includes(a)) return runChoice(Number(a));
    if (a === '7' || a === 'runtime') return updateRuntime();
    if (a === 'check') {
      await refreshStatus();
      out('');
      printStatus();
      return 0;
    }
    process.stderr.write(`用法：${LAUNCHER} update [1-7|all|runtime|check]\n`);
    return 2;
  }

  await ensureStatus();
  while (true) {
    drawUpdateMenu();
    const choice = await ask('请选择 [1-7/r/q]: ');
    if (choice === null) { out(''); return 0; }
    const c = choice.replace(/\s+/g, '');
    if (c === '7') {
      const rc = await updateRuntime();
      if (rc === 88 || rc === 89) return rc;
      await refreshStatus();
    } else if (['1', '2', '3', '4', '5', '6'].includes(c)) {
      const rc = await runChoice(Number(c));
      if (rc === 88 || rc === 89) return rc;
    } else if (c === 'r' || c === 'R') {
      await refreshStatus();
    } else if (['q', 'Q', 'quit', 'exit'].includes(c)) {
      return 0;
    } else if (c === '') {
      continue;
    } else {
      out(`${C.yellow}无效选择：${c}（请输入 1-7、r 或 q）${C.reset}`);
      await sleep(800);
    }
  }
}

function drawUpdateMenu() {
  syncLocalVersions();
  clearScreen();
  updateMenuLine('版本更新');
  out(`  ${C.bold}1${C.reset}  更新 Claude Code`);
  out(`  ${C.bold}2${C.reset}  更新 Codex CLI`);
  out(`  ${C.bold}3${C.reset}  更新 Antigravity`);
  out(`  ${C.bold}4${C.reset}  更新 Pi`);
  out(`  ${C.bold}5${C.reset}  更新 CodeBuddy`);
  out(`  ${C.bold}6${C.reset}  更新全部`);
  out(`  ${C.bold}7${C.reset}  只更新运行时（Node / npm）`);
  out(`  ${C.dim}r${C.reset}  重新检查/刷新`);
  if (S.action === 'menu') out(`  ${C.dim}q${C.reset}  返回菜单`);
  else out(`  ${C.dim}q${C.reset}  退出`);
  process.stdout.write('\n');
}

// ---------------------------------------------------------------- uninstall

function isEntryFile(p) {
  return isSymlink(p) || isFile(p);
}

async function uninstallOne(key) {
  const label = displayName(key);
  const candidates = key === 'agy' ? [pAgyDir(), pLegacyAgyDir()] : [path.join(H, key)];
  step(`卸载 ${label}`);
  const dirs = [];
  for (const d of candidates) {
    if (isSymlink(d)) { warn(`跳过软链目录：${d}（请手动确认）`); continue; }
    if (isDir(d)) dirs.push(d);
  }
  if (!dirs.length) {
    warn(`${label} 未安装（${candidates.join(' / ')} 不存在），无需卸载`);
    return 0;
  }
  for (const d of dirs) ok(`目标：${d}（${duSh(d)}）`);

  const found = [];
  for (const d of binCandidates()) {
    if (!isDir(d)) continue;
    for (const name of entryNames(key)) {
      const p = IS_WIN ? path.join(d, `${name}.cmd`) : path.join(d, name);
      const companion = IS_WIN ? path.join(d, name) : '';
      for (const item of [...new Set([p, companion].filter(Boolean))]) {
        if (!isEntryFile(item)) continue;
        if (isOursEntry(item)) {
          found.push(item);
          if (isSymlink(item)) {
            let tgt = '';
            try { tgt = fs.readlinkSync(item); } catch { tgt = ''; }
            ok(`${item} → ${tgt}`);
          } else {
            ok(`${item}（wrapper）`);
          }
        } else if (isSymlink(item)) {
          warn(`${item} 指向别处，跳过`);
        } else {
          warn(`${item} 不是本方案生成，跳过`);
        }
      }
    }
  }
  if (!found.length) out(`  ${C.dim}（无入口）${C.reset}`);

  if (S.dry) {
    out(`\n${C.yellow}（--dry-run：以上仅为预览，未做任何改动）${C.reset}`);
    return 0;
  }

  out(`\n${C.red}此操作不可撤销。${C.reset}`);
  if (key === 'agy') {
    for (const d of dirs) out(`  · 删除文件：${d}/agy、${d}/.version（目录里有其他内容则保留目录）`);
  } else {
    out(`  · 删除目录：${dirs[0]}`);
  }
  out(`  · 删除入口：${found.length} 个`);
  out(`  ${C.dim}单个卸载不做备份，需要时用「安装」重新安装即可。${C.reset}`);
  if (!S.assumeYes) {
    const ans = await ask(`\n确认请输入 ${C.bold}yes${C.reset}，其他任意输入取消：`);
    if (ans !== 'yes') { out(`\n${C.dim}已取消。${C.reset}`); return 0; }
  }

  closeRl();

  for (const p of found) {
    if (rmPath(p)) ok(`已删除 ${p}`);
    else bad(`删除失败：${p}（可能需要 sudo）`);
  }

  if (key === 'agy') {
    for (const d of dirs) {
      for (const f of ['agy', 'agy.exe', '.version']) {
        const p = path.join(d, f);
        if (!exists(p) && !isSymlink(p)) continue;
        if (!rmPath(p)) bad(`删除失败：${p}`);
      }
      const left = readdirSafe(d);
      if (left.length === 0) {
        try { fs.rmdirSync(d); ok(`已删除 ${d}`); } catch { warn(`保留 ${d}`); }
      } else {
        warn(`保留 ${d}（里面还有非本脚本的内容）`);
      }
    }
  } else if (rmPath(dirs[0])) {
    ok(`已删除 ${dirs[0]}`);
  } else {
    bad(`删除失败：${dirs[0]}`);
    return 1;
  }

  const leftover = lookupCommand(key);
  if (leftover) warn(`${key} 仍可用：${leftover}（${leftoverHint()}）`);
  else ok(`${label} 已从 PATH 消失`);
  return 0;
}

function readdirSafe(p) {
  try { return fs.readdirSync(p); } catch { return []; }
}

function lookupCommand(name) {
  if (IS_WIN) {
    const r = run('where', [name]);
    return r.status === 0 ? firstLine(r.stdout) : '';
  }
  const r = run('sh', ['-c', `command -v ${name} 2>/dev/null`]);
  return r.status === 0 ? firstLine(r.stdout) : '';
}

function guardUninstallTarget() {
  let real = H;
  try { real = fs.realpathSync(H); } catch { real = H; }
  if (!real) die('拒绝在空路径上操作');
  const norm = real.replace(/[\\/]+$/, '');
  const parsed = path.parse(norm);
  if (!norm || norm === parsed.root.replace(/[\\/]+$/, '')) {
    die(`拒绝在 ${real || '空路径'} 上操作`);
  }
  const home = os.homedir().replace(/[\\/]+$/, '');
  if (norm === home) die(`拒绝删除 HOME 本身（${real}）`);
  const lower = (s) => (IS_WIN ? s.toLowerCase() : s);
  if (lower(home).startsWith(`${lower(norm)}${path.sep}`)) {
    die(`拒绝删除 ${real}：它是 HOME（${os.homedir()}）的上级目录`);
  }
  H = real;
}

function listEntryCandidates(keys) {
  const found = [];
  for (const d of binCandidates()) {
    if (!isDir(d)) continue;
    for (const name of keys) {
      const p = IS_WIN ? path.join(d, `${name}.cmd`) : path.join(d, name);
      const companion = IS_WIN ? path.join(d, name) : '';
      for (const item of [...new Set([p, companion].filter(Boolean))]) {
        if (!isEntryFile(item)) continue;
        if (isOursEntry(item)) {
          found.push(item);
          if (isSymlink(item)) {
            let tgt = '';
            try { tgt = fs.readlinkSync(item); } catch { tgt = ''; }
            ok(`${item} → ${tgt}`);
          } else {
            ok(`${item}（wrapper）`);
          }
        } else if (isSymlink(item)) warn(`${item} 指向别处，跳过`);
        else warn(`${item} 不是本方案生成，跳过`);
      }
    }
  }
  return [...new Set(found)];
}

async function uninstallAction(key) {
  closeRl();
  if (!['all', ...COMPONENTS].includes(key)) {
    die(`未知组件：${key}（可用 all / claude / codex / agy(antigravity) / pi / codebuddy）`);
  }
  const entryKeys = ['claude', 'codex', 'agy', 'pi', 'codebuddy', 'cbc', 'node', 'npm', 'npx', 'agg'];
  const failedItems = [];
  const deferredDeletes = [];
  let lockedNode = false;
  let lockedSelf = false;
  let handoffWritten = false;

  step('确认目标');
  guardUninstallTarget();
  if (key !== "all") return uninstallOne(key);

  if (!isDir(H)) {
    warn(`${H} 不存在，无需卸载`);
    if (!S.dry) out(`  ${C.dim}仍会清理残留的入口文件（如果有）${C.reset}`);
  } else {
    const structured = isDir(path.join(H, '.dependencies')) || isDir(path.join(H, 'claude'));
    if (!structured) die(`${H} 的结构不像本方案的安装目录，拒绝删除`);
    ok(`目标：${H}（${duSh(H)}）`);
  }

  step('将清理的入口');
  const foundEntries = listEntryCandidates(entryKeys);
  if (!foundEntries.length) out(`  ${C.dim}（无）${C.reset}`);

  step('将清理的脚本内容');
  out(`  ${C.dim}·${C.reset} claude / codex / pi / codebuddy 中的 node_modules、package.json、package-lock.json 等`);
  out(`  ${C.dim}·${C.reset} antigravity 中的 agy 二进制、.version（残留的旧 agy/ 也一并清理，其余文件保留）`);
  out(`  ${C.dim}·${C.reset} .dependencies（Node、npm、缓存、临时目录，以及 agg 用的 agents-green 副本）`);
  out(`  ${C.dim}·${C.reset} 保留 ${H} 本身及其中其他内容`);

  step('不会改动的东西');
  const home = os.homedir();
  const keep = IS_WIN
    ? [path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.pi'), path.join(home, '.codebuddy'), path.join(home, '.gemini', 'antigravity-cli')]
    : [path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.pi'), path.join(home, '.codebuddy'), path.join(home, '.local', 'share', 'codebuddy'), path.join(home, '.gemini', 'antigravity-cli')];
  for (const f of keep) if (exists(f)) out(`  ${C.dim}·${C.reset} ${f}（登录态与配置）`);
  const keyStore = IS_MAC
    ? '系统钥匙串（Antigravity 登录态）'
    : IS_WIN ? 'Windows 凭据管理器（Antigravity 登录态）' : '系统密钥环（Antigravity 登录态）';
  out(`  ${C.dim}·${C.reset} ${keyStore}`);
  out(`  ${C.dim}·${C.reset} 安装根目录本身，以及其中非本脚本生成的其他文件`);
  const otherPkgs = IS_MAC ? '其他 Homebrew 文件、系统 node/npm' : '系统已有的其他 node/npm';
  out(`  ${C.dim}·${C.reset} ${otherPkgs}`);

  if (S.dry) {
    out(`\n${C.yellow}（--dry-run：以上仅为预览，未做任何改动）${C.reset}`);
    return 0;
  }

  out(`\n${C.red}此操作不可撤销。${C.reset}`);
  out('  · 清理脚本内容：claude / codex / antigravity / pi / codebuddy / .dependencies');
  out(`  · 保留目录：${H}（及其中其他内容）`);
  out(`  · 删除入口：${foundEntries.length} 个`);
  if (!S.assumeYes) {
    const ans = await ask(`\n确认请输入 ${C.bold}yes${C.reset}，其他任意输入取消：`);
    if (ans !== 'yes') { out(`\n${C.dim}已取消。${C.reset}`); return 0; }
  }

  // 确认输入已收完，备份 / 删除等外部操作期间不再占用 stdin
  closeRl();

  if (S.backup && isDir(H)) {
    step('备份脚本与配置清单');
    const files = [];
    const candidates = [
      'README.md', 'agents-green.mjs', 'agents-green.command', 'agents-green.sh', 'agents-green.cmd',
      '.dependencies/agents-green/agents-green.mjs',
      '.dependencies/agents-green/agents-green.command',
      '.dependencies/agents-green/agents-green.sh',
      '.dependencies/agents-green/agents-green.cmd',
      'claude/package.json', 'claude/package-lock.json',
      'codex/package.json', 'codex/package-lock.json',
      'antigravity/.version',
      'agy/.version',
      'pi/package.json', 'pi/package-lock.json',
      'codebuddy/package.json', 'codebuddy/package-lock.json',
    ];
    for (const f of candidates) if (exists(path.join(H, f))) files.push(f);
    if (!files.length) {
      die('没有可备份的文件，已停止卸载，未删除任何内容（如需继续，请明确使用 --no-backup）');
    }
    const backupDir = path.join(H, '.backups');
    let backup = path.join(backupDir, `agents-backup-${timestamp()}.tgz`);
    try { fs.mkdirSync(backupDir, { recursive: true }); } catch {
      die(`无法创建备份目录 ${backupDir}，已停止卸载，未删除任何内容（如需无备份卸载，请明确使用 --no-backup）`);
    }
    let packed = false;
    const r = run('tar', ['-czf', backup, '-C', H, ...files], { timeout: 10 * 60 * 1000 });
    if (r.status === 0 && isFile(backup) && fs.statSync(backup).size > 0) packed = true;
    if (!packed && IS_WIN) {
      // Windows 没有 tar 时退回 PowerShell 打包成 .zip
      backup = path.join(backupDir, `agents-backup-${timestamp()}.zip`);
      const ps = `Compress-Archive -LiteralPath ${files.map((f) => psQuote(path.join(H, f))).join(',')} -DestinationPath ${psQuote(backup)} -Force`;
      const zr = runPowerShell(ps);
      if (zr.status === 0 && isFile(backup) && fs.statSync(backup).size > 0) packed = true;
    }
    if (!packed) {
      die('备份失败，已停止卸载，未删除任何内容（如需无备份卸载，请明确使用 --no-backup）');
    }
    ok(`已备份到 ${backup}（${duSh(backup)}，不含 node_modules）`);
  }

  step('清理入口');
  for (const p of foundEntries) {
    if (rmPath(p)) ok(`已删除 ${p}`);
    else if (IS_WIN && HANDOFF_FILE) {
      deferredDeletes.push(p);
      warn(`正在使用，已安排由 agents-green.cmd 退出后删除：${p}`);
    } else { bad(`删除失败：${p}（可能需要 sudo）`); failedItems.push(p); }
  }
  // 清理指向已消失目标的失效软链
  for (const d of binCandidates()) {
    if (!isDir(d)) continue;
    for (const name of entryKeys) {
      const p = path.join(d, name);
      if (!isSymlink(p) || exists(p)) continue;
      let tgt = '';
      try { tgt = fs.readlinkSync(p); } catch { tgt = ''; }
      if (tgt && tgt.includes(H)) {
        if (rmPath(p)) warn(`已清理失效软链 ${p}`);
        else { bad(`删除失败：${p}`); failedItems.push(p); }
      }
    }
  }

  step('清理脚本生成的内容');
  if (isDir(H)) {
    for (const sub of ['.install-tmp', '.update-tmp']) {
      const p = path.join(H, sub);
      if (!exists(p) && !isSymlink(p)) continue;
      if (rmPath(p)) ok(`已清理 ${p}`);
      else { bad(`删除失败：${p}`); failedItems.push(p); }
    }

    for (const sub of ['claude', 'codex', 'pi', 'codebuddy']) {
      const p = path.join(H, sub);
      if (!isDir(p)) continue;
      if (isSymlink(p)) { warn(`跳过软链目录：${p}（请手动确认）`); continue; }
      let cleanFail = false;
      for (const f of ['node_modules', 'package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.package-lock.json']) {
        const q = path.join(p, f);
        if (!exists(q) && !isSymlink(q)) continue;
        if (!rmPath(q)) { bad(`删除失败：${q}`); failedItems.push(q); cleanFail = true; }
      }
      const left = readdirSafe(p);
      if (!cleanFail && left.length === 0) {
        try { fs.rmdirSync(p); ok(`已删除 ${p}`); } catch { bad(`目录未能删除：${p}`); failedItems.push(p); }
      } else if (left.length) {
        warn(cleanFail ? `部分内容未能删除，目录保留：${p}` : `保留 ${p}（里面还有非本脚本的内容）`);
      } else {
        bad(`目录未能删除：${p}`);
        failedItems.push(p);
      }
    }

    for (const agyDir of [pAgyDir(), pLegacyAgyDir()]) {
      if (isSymlink(agyDir)) {
        warn(`跳过软链目录：${agyDir}（请手动确认）`);
        continue;
      }
      if (!isDir(agyDir)) continue;
      let cleanFail = false;
      for (const f of ['agy', 'agy.exe', '.version']) {
        const q = path.join(agyDir, f);
        if (!exists(q) && !isSymlink(q)) continue;
        if (!rmPath(q)) { bad(`删除失败：${q}`); failedItems.push(q); cleanFail = true; }
      }
      const left = readdirSafe(agyDir);
      if (!cleanFail && left.length === 0) {
        try { fs.rmdirSync(agyDir); ok(`已删除 ${agyDir}`); } catch { bad(`目录未能删除：${agyDir}`); failedItems.push(agyDir); }
      } else if (left.length) {
        warn(cleanFail ? `部分内容未能删除，目录保留：${agyDir}` : `保留 ${agyDir}（里面还有非本脚本的内容）`);
      } else {
        bad(`目录未能删除：${agyDir}`);
        failedItems.push(agyDir);
      }
    }

    const depDir = path.join(H, '.dependencies');
    if (isSymlink(depDir)) {
      warn(`跳过软链目录：${depDir}（请手动确认）`);
    } else if (isDir(depDir)) {
      let depFail = false;
      for (const sub of ['node', 'npm', '.npm-cache', '.install-tmp', '.update-tmp', '.platform']) {
        const q = path.join(depDir, sub);
        if (!exists(q) && !isSymlink(q)) continue;
        if (!rmPath(q)) {
          // Windows 上正在运行的 node.exe 删不掉，交给 .cmd 收尾，不算失败
          if (IS_WIN && sub === 'node' && HANDOFF_FILE) {
            lockedNode = true;
            continue;
          }
          bad(`删除失败：${q}`);
          failedItems.push(q);
          depFail = true;
        }
      }
      for (const name of readdirSafe(depDir)) {
        if (!name.startsWith('.npm-new.') && !name.startsWith('.npm-old.')) continue;
        const q = path.join(depDir, name);
        if (!rmPath(q)) { bad(`删除失败：${q}`); failedItems.push(q); depFail = true; }
      }

      // 收编的自身副本：只删本脚本同步进去的四个文件，非空目录保留
      const selfDir = pSelfCopyDir();
      // 通过托管副本的 agents-green.cmd 运行 agg 时，cmd.exe 并不会锁住 .cmd 文件。
      // 若在这里删掉正在执行的批处理，Node 退出 89 后 cmd.exe 就找不到自己、无法执行交接脚本，
      // 因此这种情况一个文件都不动，整体交给 HANDOFF_FILE 在 Node 退出后统一清理。
      const runningInSelfDir = !isSymlink(selfDir) && IS_WIN && Boolean(HANDOFF_FILE) && sameRealPath(realOrSelf(SELF_DIR), realOrSelf(selfDir));
      if (runningInSelfDir) lockedSelf = true;
      if (isSymlink(selfDir)) {
        warn(`跳过软链目录：${selfDir}（请手动确认）`);
      } else if (isDir(selfDir)) {
        for (const f of SELF_SCRIPTS) {
          if (runningInSelfDir) break;
          const q = path.join(selfDir, f);
          if (!exists(q) && !isSymlink(q)) continue;
          if (!rmPath(q)) {
            // 通过 agg 卸载时，托管 agents-green.cmd 正被 cmd 占用，交给交接脚本退出后删
            if (IS_WIN && HANDOFF_FILE) { lockedSelf = true; continue; }
            bad(`删除失败：${q}`);
            failedItems.push(q);
            depFail = true;
          }
        }
        const selfLeft = readdirSafe(selfDir);
        if (lockedSelf && !depFail) {
          warn(`托管副本正在运行，已安排由 agents-green.cmd 退出后删除：${selfDir}`);
        } else if (!depFail && selfLeft.length === 0) {
          try { fs.rmdirSync(selfDir); ok(`已删除 ${selfDir}`); } catch { bad(`目录未能删除：${selfDir}`); failedItems.push(selfDir); depFail = true; }
        } else if (selfLeft.length) {
          warn(depFail ? `部分内容未能删除，目录保留：${selfDir}` : `保留 ${selfDir}（里面还有非本脚本的内容）`);
        }
      }

      if (lockedNode) {
        warn(`node.exe 正在运行，已安排由 agents-green.cmd 在退出后删除：${pNode()}`);
      }
      const left = readdirSafe(depDir);
      if (!depFail && left.length === 0) {
        try { fs.rmdirSync(depDir); ok(`已删除 ${depDir}`); } catch { bad(`目录未能删除：${depDir}`); failedItems.push(depDir); }
      } else if ((lockedNode || lockedSelf || deferredDeletes.length) && !depFail) {
        ok('.dependencies 的剩余内容交由 agents-green.cmd 退出后清理');
      } else if (left.length) {
        warn(depFail ? `部分内容未能删除，目录保留：${depDir}` : `保留 ${depDir}（里面还有非本脚本的内容）`);
      } else {
        bad(`目录未能删除：${depDir}`);
        failedItems.push(depDir);
      }
    }

    // Windows：同步清理用户 PATH 里的 AGENTS_HOME\bin
    if (IS_WIN) {
      if (maintainUserPath(path.join(H, 'bin'), 'remove')) ok(`已从用户 PATH 移除 ${path.join(H, 'bin')}`);
      // 入口删完后，顺带收掉空出来的 AGENTS_HOME\bin（非递归，非空时自动失败）
      const homeBin = path.join(H, 'bin');
      if (isDir(homeBin) && readdirSafe(homeBin).length === 0) {
        try { fs.rmdirSync(homeBin); ok(`已删除空目录 ${homeBin}`); } catch { /* 非空或被占用，保留 */ }
      }
    }

    // Windows：node.exe / 托管副本 / 入口正被自己占用时，交给 .cmd 删除
    if (IS_WIN && HANDOFF_FILE && (isFile(pNode()) || lockedNode || lockedSelf || deferredDeletes.length)) {
      const updTmp = path.join(H, '.update-tmp');
      const selfDir = pSelfCopyDir();
      const lines = [
        '@echo off',
        'setlocal EnableExtensions',
      ];
      // 被占用而没删掉的入口（含 agg.cmd / agg）
      for (const p of deferredDeletes) lines.push(`del /f /q "${p}" >nul 2>&1`);
      lines.push(`rmdir "${path.join(H, 'bin')}" >nul 2>&1`);
      // 托管副本里的脚本必须先删，否则非递归 rmdir 会因目录非空失败
      for (const f of SELF_SCRIPTS) lines.push(`del /f /q "${path.join(selfDir, f)}" >nul 2>&1`);
      lines.push(
        `del /f /q "${pNode()}" >nul 2>&1`,
        `del /f /q "${pNode()}.new" >nul 2>&1`,
        // 只删空目录：用户在 .dependencies 里自己放的文件必须留下
        `rmdir "${selfDir}" >nul 2>&1`,
        `rmdir "${path.dirname(pNode())}" >nul 2>&1`,
        `rmdir "${path.join(H, '.dependencies')}" >nul 2>&1`,
        `rmdir /s /q "${updTmp}" >nul 2>&1`,
        // 关闭自身文件句柄后删掉交接临时文件，避免残留
        '(goto) 2>nul & del /f /q "%~f0"',
        '',
      );
      try {
        fs.writeFileSync(HANDOFF_FILE, lines.join('\r\n'), 'utf8');
        handoffWritten = true;
        out(`  ${C.dim}node.exe / 托管副本正在运行，交由 agents-green.cmd 收尾删除...${C.reset}`);
      } catch { /* 交不出去就留给用户手动清理 */ }
    }

    if (isDir(H)) ok(`安装根目录已保留：${H}`);
    else { bad(`安装根目录不存在：${H}`); failedItems.push(H); }
  } else {
    ok('目录已不存在，无需清理');
  }

  step('验证');
  let leftover = 0;
  for (const e of entryKeys) {
    // 已排队给交接脚本的入口，退出后自然消失，不算残留
    if (deferredDeletes.some((p) => path.basename(p) === e || path.basename(p) === `${e}.cmd`)) continue;
    const p = lookupCommand(e);
    if (p) { warn(`${e} 仍可用：${p}（${leftoverHint()}）`); leftover = 1; }
  }
  if (!leftover) ok('五个 AI、node/npm/npx 与 agg 均已从 PATH 消失');

  if (failedItems.length) {
    out(`\n${C.red}${C.bold}卸载部分完成，以下 ${failedItems.length} 项未能删除。${C.reset}`);
    for (const p of failedItems) out(`  · ${p}`);
    return 1;
  }

  out(`\n${C.green}${C.bold}卸载完成（安装根目录已保留）。${C.reset}`);
  if (S.backup) out(`${C.dim}如需恢复：把备份里的 agents-green.mjs 与启动脚本拷回任意目录，运行 install 重新安装。${C.reset}`);
  else out(`${C.dim}（未备份）如需恢复：重新获取 agents-green 后运行 install。${C.reset}`);

  if (IS_WIN && handoffWritten) return 89;
  return 0;
}

// ---------------------------------------------------------------- 菜单

async function menuPause() {
  await ask(`\n${C.dim}按回车返回菜单...${C.reset}`);
}

async function componentMenu(title) {
  while (true) {
    closeRl();
    await ensureStatus();
    syncLocalVersions();
    clearScreen();
    updateMenuLine(title);
    out(`  ${C.bold}1${C.reset}  ${title} Claude Code`);
    out(`  ${C.bold}2${C.reset}  ${title} Codex CLI`);
    out(`  ${C.bold}3${C.reset}  ${title} Antigravity`);
    out(`  ${C.bold}4${C.reset}  ${title} Pi`);
    out(`  ${C.bold}5${C.reset}  ${title} CodeBuddy`);
    out(`  ${C.bold}6${C.reset}  ${title}全部`);
    out(`  ${C.dim}q${C.reset}  返回菜单`);
    const choice = await ask('\n请选择 [1-6/q]: ');
    if (choice === null) return 0;
    const c = choice.replace(/\s+/g, '');
    if (['1', '2', '3', '4', '5'].includes(c)) {
      const key = COMPONENTS[Number(c) - 1];
      const hadNpm = isFile(pNpmCli());
      const rc = await installAction(key);
      if (rc === 88 || rc === 89) return rc;
      syncAfterInstallAttempt([key], rc, hadNpm);
      S.force = false;
      S.confirmed = false;
      await menuPause();
    } else if (c === '6') {
      const hadNpm = isFile(pNpmCli());
      const rc = await installAction('all');
      if (rc === 88 || rc === 89) return rc;
      syncAfterInstallAttempt(COMPONENTS, rc, hadNpm);
      S.force = false;
      S.confirmed = false;
      await menuPause();
    } else if (['q', 'Q', 'quit', 'exit'].includes(c)) {
      return 0;
    } else if (c === '') {
      continue;
    } else {
      out(`${C.yellow}无效选择：${c}（请输入 1-6 或 q）${C.reset}`);
      await sleep(800);
    }
  }
}

async function uninstallMenu() {
  while (true) {
    closeRl();
    await ensureStatus();
    syncLocalVersions();
    clearScreen();
    updateMenuLine('卸载');
    out(`  ${C.bold}1${C.reset}  卸载 Claude Code`);
    out(`  ${C.bold}2${C.reset}  卸载 Codex CLI`);
    out(`  ${C.bold}3${C.reset}  卸载 Antigravity`);
    out(`  ${C.bold}4${C.reset}  卸载 Pi`);
    out(`  ${C.bold}5${C.reset}  卸载 CodeBuddy`);
    out(`  ${C.bold}6${C.reset}  卸载全部（清脚本内容 + 全部入口，保留目录）`);
    out(`  ${C.dim}q${C.reset}  返回菜单`);
    const choice = await ask('\n请选择 [1-6/q]: ');
    if (choice === null) return 0;
    const c = choice.replace(/\s+/g, '');
    if (['1', '2', '3', '4', '5'].includes(c)) {
      const key = COMPONENTS[Number(c) - 1];
      const rc = await uninstallAction(key);
      if (rc === 88 || rc === 89) return rc;
      refreshAfterUninstall([key]);
      await menuPause();
    } else if (c === '6') {
      const rc = await uninstallAction('all');
      if (rc === 88 || rc === 89) return rc;
      if (!isDir(H)) return 0;
      refreshAfterUninstall(COMPONENTS);
      await menuPause();
    } else if (['q', 'Q', 'quit', 'exit'].includes(c)) {
      return 0;
    } else if (c === '') {
      continue;
    } else {
      out(`${C.yellow}无效选择：${c}（请输入 1-6 或 q）${C.reset}`);
      await sleep(800);
    }
  }
}

async function mainMenu() {
  while (true) {
    closeRl();
    await ensureStatus();
    syncLocalVersions();
    clearScreen();
    updateMenuLine('工具链');
    out(`  ${C.bold}1${C.reset}  安装`);
    out(`  ${C.bold}2${C.reset}  更新（Agent/运行时）`);
    out(`  ${C.bold}3${C.reset}  卸载`);
    out(`  ${C.bold}4${C.reset}  设置环境（重建入口/迁移修复）`);
    out(`  ${C.dim}q${C.reset}  退出`);
    const choice = await ask('\n请选择 [1-4/q]: ');
    if (choice === null) return 0;
    const c = choice.replace(/\s+/g, '');
    if (c === '1') {
      const rc = await componentMenu('安装');
      if (rc === 88 || rc === 89) return rc;
    } else if (c === '2') {
      const rc = await updateAction([]);
      if (rc === 88 || rc === 89) return rc;
    } else if (c === '3') {
      const rc = await uninstallMenu();
      if (rc === 88 || rc === 89) return rc;
    } else if (c === '4') {
      const rc = await setupAction();
      if (rc === 88 || rc === 89) return rc;
      await menuPause();
    } else if (['q', 'Q', 'quit', 'exit'].includes(c)) {
      return 0;
    } else if (c === '') {
      continue;
    } else {
      out(`${C.yellow}无效选择：${c}（请输入 1-4 或 q）${C.reset}`);
      await sleep(800);
    }
  }
}

// ---------------------------------------------------------------- 帮助

function printHelp() {
  helpPrinted = true;
  out(`agents-green — ~/.agents 工具链唯一入口（macOS / Linux / Windows）

用法：
  agents-green                                           交互菜单
  agents-green install [--force] [all|claude|codex|agy|antigravity|pi|codebuddy]
  agents-green setup                                     迁移后修复 / 重建入口
  agents-green update [1-7|all|check|runtime]
       1-5 依次为 Claude / Codex / Antigravity / Pi / CodeBuddy，6 全部，7 运行时
  agents-green uninstall [--dry-run|--yes|-y|--no-backup] [all|claude|codex|agy|antigravity|pi|codebuddy]
  agents-green -h | --help | help

装好后任意目录通用：
  agg                                                    交互菜单
  agg install / setup / update / uninstall …             等价于直接运行本脚本

环境变量：
  AGENTS_HOME       安装根目录（默认 ~/.agents）
  NODE_VER / NPM_VER / CLAUDE_VER / CODEX_VER / PI_VER / CODEBUDDY_VER
  AGY_VER           只接受 latest 或留空
  SKIP_AGENTS=1     install 只装 Node/npm 运行时
  SKIP_LINKS=1      install 不建入口
  NO_NODE_LINK=1    setup 不暴露 node/npm/npx
  AGENTS_BIN_DIR    指定入口目录（测试用）

支持平台：macOS arm64/x64、Linux（含 WSL）x64/arm64、Windows x64/arm64`);
}

// ---------------------------------------------------------------- 清理

function cleanupTmp() {
  if (!S.tmp) return;
  if (rmPath(S.tmp)) {
    S.tmp = '';
  } else {
    out(`\n${C.yellow}! 临时目录未能自动清理：${S.tmp}${C.reset}`);
    out(`  ${C.dim}可手动删除：${S.tmp}${C.reset}`);
    S.tmp = '';
  }
}

// ---------------------------------------------------------------- 分发

async function dispatch(argv) {
  let action = 'menu';
  let args = argv;
  if (args.length > 0) {
    action = args[0];
    args = args.slice(1);
    if (['install', 'setup', 'update', 'uninstall', 'menu'].includes(action)) {
      // ok
    } else if (['-h', '--help', 'help'].includes(action)) {
      printHelp();
      return 0;
    } else {
      die(`未知动作：${action}（可用 install / setup / update / uninstall）`);
    }
  }
  S.action = action;

  if (action === 'install') {
    let component = 'all';
    for (const arg of args) {
      if (arg === '--force') S.force = true;
      else if (arg === '--latest') out(`  ${C.yellow}! 默认已装最新版，--latest 不再需要${C.reset}`);
      else if (['all', ...COMPONENTS].includes(normalizeComponent(arg))) component = normalizeComponent(arg);
      else if (arg === '-h' || arg === '--help') { printHelp(); return 0; }
      else die(`未知参数：${arg}（install 可用 --force / all|claude|codex|agy|antigravity|pi|codebuddy）`);
    }
    return installAction(component);
  }

  if (action === 'setup') {
    for (const arg of args) {
      if (arg === '-h' || arg === '--help') { printHelp(); return 0; }
      die(`未知参数：${arg}（setup 无额外参数，用 NO_NODE_LINK=1 跳过 node/npm/npx）`);
    }
    return setupAction();
  }

  if (action === 'update') return updateAction(args);

  if (action === 'uninstall') {
    let component = 'all';
    for (const arg of args) {
      if (arg === '--dry-run') S.dry = true;
      else if (arg === '--no-backup') S.backup = false;
      else if (arg === '--yes' || arg === '-y') S.assumeYes = true;
      else if (['all', ...COMPONENTS].includes(normalizeComponent(arg))) component = normalizeComponent(arg);
      else if (arg === '-h' || arg === '--help') { printHelp(); return 0; }
      else die(`未知参数：${arg}（uninstall 可用 --dry-run / --yes / --no-backup / all|claude|codex|agy|antigravity|pi|codebuddy）`);
    }
    return uninstallAction(component);
  }

  return mainMenu();
}

async function finishPause() {
  if (helpPrinted) return;
  if (!LAUNCHER.endsWith('.command')) return;
  if (!process.stdin.isTTY) return;
  process.stdout.write(`\n${C.dim}按回车确认退出脚本...${C.reset}`);
  let timer = null;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      process.stdin.removeListener('data', onData);
      if (timer) {
        clearTimeout(timer);
        if (typeof timer.unref === 'function') timer.unref();
        timer = null;
      }
      process.stdin.pause();
      resolve();
    };
    const onData = () => done();
    process.stdin.once('data', onData);
    timer = setTimeout(done, 120000);
    if (typeof timer.unref === 'function') timer.unref();
  });
  process.stdout.write('\n');
}

(async () => {
  let code = 0;
  try {
    const result = await dispatch(process.argv.slice(2));
    code = Number.isInteger(result) ? result : 0;
  } catch (e) {
    if (!(e instanceof FatalError)) {
      console.error(e && e.stack ? e.stack : String(e));
    }
    code = 1;
  }
  // 88 / 89 交接时要保留 .update-tmp 里已下载好的新 node.exe，交给 .cmd 收尾
  if (code !== 88 && code !== 89) cleanupTmp();
  if (code === 88 || code === 89) {
    if (rl) rl.close();
    process.exit(code);
  }
  try { await finishPause(); } catch { /* ignore */ }
  if (rl) rl.close();
  process.exitCode = code;
})();
