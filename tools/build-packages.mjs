#!/usr/bin/env node
/**
 * Build the four install packages from a checkout.
 *
 *   node tools/build-packages.mjs --all
 *   node tools/build-packages.mjs --mode windows --out dist
 *
 * Outputs (dist/):
 *   dsh-cost-live-<version>-windows-x64.zip
 *   dsh-cost-live-<version>-linux-x64.tar.gz
 *   dsh-cost-live-<version>-mode3-windows-host-linux-vm.tar.gz
 *   dsh-cost-live-<version>-mode4-linux-host-windows-vm.tar.gz
 *
 * The file list is an allowlist. Tests, .git, sessions, credentials, local
 * billing/VM settings, generated reports and snapshots are never copied.
 * Archives contain source + docs + launchers only; Node.js is a prerequisite,
 * not bundled.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const ROOT_FILES = [
  'LICENSE',
  'LIVE.md',
  'README.md',
  'README.en.md',
  'package.json',
  'start-live.cmd',
  'start-live.sh',
  'export-snapshot.cmd',
  'export-snapshot.sh',
  'import-snapshot.cmd',
  'import-snapshot.sh',
  'tunnel-to-backend.cmd',
  'tunnel-to-backend.sh',
];
const TREE_RULES = [
  { dir: 'bin', accept: () => true },
  { dir: 'src', accept: () => true },
  { dir: 'config', accept: (rel) => /\.(json|example|cmd\.example)$/u.test(rel) && !/\.local\.(json|cmd)$/u.test(rel) },
  { dir: 'docs', accept: (rel) => rel.endsWith('.md') },
  { dir: 'tools', accept: (rel) => !/(^|\/)\./u.test(rel) && !rel.endsWith('.log') },
  { dir: 'assets', accept: (rel) => /\.(png|jpg|jpeg)$/u.test(rel) },
];

const DENY_PATH = [
  /(^|\/)\.git(\/|$)/u,
  /(^|\/)test(\/|$)/u,
  /(^|\/)node_modules(\/|$)/u,
  /(^|\/)out(\/|$)/u,
  /(^|\/)demo-home(\/|$)/u,
  /(^|\/)\.dsh-vm(\/|$)/u,
  /(^|\/)\.opencode-usage(\/|$)/u,
  /(^|\/)sessions(\/|$)/u,
  /(^|\/)storages(\/|$)/u,
  /(^|\/)\.env/u,
  /credentials?/iu,
  /billing\.local/iu,
  /vm-sync\.local\.cmd$/iu,
  /vm-dashboard\.local\.json$/iu,
  /\.dshsnap$/iu,
  /\.log$/iu,
  /HANDOVER/iu,
];

const SECRET_RULES = [
  [/ghp_[A-Za-z0-9]{20,}/u, 'GitHub personal access token'],
  [/github_pat_[A-Za-z0-9_]{20,}/u, 'GitHub fine-grained token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/u, 'private key block'],
  [/\bsk-[A-Za-z0-9]{20,}/u, 'API secret key'],
  [/AKIA[0-9A-Z]{16}/u, 'AWS access key id'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/u, 'Slack token'],
  [/OPENCODE_GO_API_KEY\s*[:=]\s*["']?[A-Za-z0-9_-]{16,}/u, 'OpenCode API key value'],
  [/password\s*[:=]\s*["'][^"']{8,}["']/iu, 'hardcoded password'],
];
const LOCAL_PATH_NEEDLES = [ROOT, process.cwd(), homedir()].filter((value) => typeof value === 'string' && value.length > 3);

const SCAN_EXTENSIONS = new Set(['.md', '.json', '.mjs', '.js', '.cmd', '.sh', '.ps1', '.vbs', '.txt', '.yml', '.yaml']);

class BuildError extends Error {}

function packageVersion(root) {
  const parsed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (typeof parsed.version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(parsed.version)) throw new BuildError('package.json has no semver version');
  return parsed.version;
}

/** Recursively list files, relative to root, in a stable order. */
function walk(root, dir, out) {
  const absolute = join(root, dir);
  let entries;
  try {
    entries = readdirSync(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const rel = dir + '/' + entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(root, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
}

/** The allowlisted runtime file list for one package payload. */
export function collectPackageFiles(root = ROOT) {
  const files = [];
  for (const name of ROOT_FILES) {
    const absolute = join(root, name);
    if (!existsSync(absolute)) throw new BuildError('missing required file: ' + name);
    files.push(name);
  }
  for (const rule of TREE_RULES) {
    const tree = [];
    walk(root, rule.dir, tree);
    for (const rel of tree) if (rule.accept(rel)) files.push(rel);
  }
  const unique = [...new Set(files)].sort();
  for (const rel of unique) {
    if (DENY_PATH.some((pattern) => pattern.test(rel))) throw new BuildError('package allowlist picked a denied path: ' + rel);
    if (rel.includes('\\')) throw new BuildError('package path must use forward slashes: ' + rel);
  }
  return unique;
}

/** Copy one file, normalising script line endings for the target platform. */
function copyOne(source, destination, rel) {
  mkdirSync(dirname(destination), { recursive: true });
  if (/\.(png|jpg|jpeg)$/iu.test(rel)) {
    copyFileSync(source, destination);
    return;
  }
  // Normalise every text file to LF first, so a Windows checkout (autocrlf)
  // and a Linux CI checkout produce identical archive bytes. Batch and
  // PowerShell files then get CRLF.
  let text = readFileSync(source, 'utf8').replace(/\r\n/gu, '\n');
  if (rel.endsWith('.cmd') || rel.endsWith('.ps1')) text = text.replace(/\n/gu, '\r\n');
  writeFileSync(destination, text, 'utf8');
  if (rel.endsWith('.sh')) chmodSync(destination, 0o755);
}

/** Scan staged text files for secrets and real local paths. */
export function scanStaged(stageDir, relFiles) {
  const problems = [];
  for (const rel of relFiles) {
    if (!SCAN_EXTENSIONS.has(rel.slice(rel.lastIndexOf('.')).toLowerCase())) continue;
    const text = readFileSync(join(stageDir, rel), 'utf8');
    for (const [pattern, label] of SECRET_RULES) if (pattern.test(text)) problems.push(rel + ': ' + label);
    for (const needle of LOCAL_PATH_NEEDLES) if (text.includes(needle)) problems.push(rel + ': local absolute path');
  }
  return problems;
}

function writeManifest(stageDir, { name, mode, version, files }) {
  const manifest = {
    format: 'dsh-cost-package',
    version: 1,
    package: name,
    packageVersion: version,
    mode,
    platform: mode === 'windows' ? 'win32' : mode === 'linux' ? 'linux' : 'windows+linux',
    node: '>=22.15',
    files: files.map((rel) => ({ path: rel, bytes: statSync(join(stageDir, rel)).size })),
  };
  writeFileSync(join(stageDir, 'PACKAGE-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
}

/** Stage one self-contained payload (runtime + docs + launchers). */
export function stagePayload(root, destination, version, { mode = 'payload' } = {}) {
  const files = collectPackageFiles(root);
  mkdirSync(destination, { recursive: true });
  for (const rel of files) copyOne(join(root, rel), join(destination, rel), rel);
  writeManifest(destination, { name: basename(destination), mode, version, files });
  return files;
}

function startHere(mode, version) {
  const common = [
    'DSH_CostLive ' + version + ' - install package',
    '',
    'Node.js 22.15 or newer is required. It is NOT bundled: install it from',
    'https://nodejs.org/ first. Nothing here needs administrator rights, and',
    'nothing here changes a firewall, a service, a scheduled task or PATH.',
    '',
  ];
  if (mode === 'windows') {
    return common.concat([
      'Mode 1 - Windows only: one backend on this Windows machine.',
      '',
      '1. Extract this zip to any folder (spaces in the path are fine).',
      '2. Double-click start-live.cmd.',
      '3. Open the address it prints, usually http://127.0.0.1:4173/ .',
      '4. Press Ctrl+C in the window to stop it.',
      '',
      'Data: this machine\'s DSH home (%USERPROFILE%\.dsh, or %DSH_HOME%).',
      'It is read-only; this tool never writes to it.',
      '',
      'Try synthetic data first:',
      '  node tools\\make-demo-home.mjs demo-home',
      '  start-live.cmd --home demo-home',
      '',
      'Trouble connecting: check http://127.0.0.1:4173/api/health , the port',
      'printed at startup (it moves to the next free port), and the window log.',
      'Full guide: docs\\INSTALL.md (Chinese: docs\\INSTALL.zh.md).',
      '',
      'Default is loopback only. Do NOT use --host 0.0.0.0 on an untrusted',
      'network: the dashboard has no login and its write API is loopback-only.',
    ]).join('\n');
  }
  if (mode === 'linux') {
    return common.concat([
      'Mode 2 - Linux only: one backend on this Linux machine.',
      '',
      '1. Extract:  tar -xzf <archive>.tar.gz',
      '2. Run:      ./start-live.sh',
      '   (if the executable bit was lost: sh start-live.sh)',
      '3. Open the address it prints, usually http://127.0.0.1:4173/ .',
      '4. Press Ctrl+C to stop it.',
      '',
      'Data: this machine\'s DSH home (~/.dsh, or $DSH_HOME). Read-only.',
      '',
      'Try synthetic data first:',
      '  node tools/make-demo-home.mjs demo-home',
      '  ./start-live.sh --home demo-home',
      '',
      'No desktop? Add --no-open and use curl or an SSH tunnel from another',
      'machine. Trouble connecting: curl http://127.0.0.1:4173/api/health',
      'and read the startup log. Full guide: docs/INSTALL.md (zh: docs/INSTALL.zh.md).',
      '',
      'Default is loopback only. Do NOT use --host 0.0.0.0 on an untrusted',
      'network: the dashboard has no login and its write API is loopback-only.',
    ]).join('\n');
  }
  if (mode === 'mode3') {
    return common.concat([
      'Mode 3 - Windows host + Linux VM, SINGLE BACKEND AND DATASET ON WINDOWS.',
      '',
      'This archive has two folders:',
      '  windows\\  backend + browser on the Windows host',
      '  linux/     browser client + manual snapshot exporter in the VM',
      '',
      'Windows host',
      '  1. Extract windows\\ to any folder and double-click start-live.cmd.',
      '  2. Keep it on 127.0.0.1 (default). Do not bind it to the LAN.',
      '  3. Final dataset: %USERPROFILE%\\.dsh on this machine.',
      '',
      'Linux VM',
      '  1. Extract linux/ and install Node.js 22.15+ and an OpenSSH client.',
      '  2. Open a local forward to the Windows backend:',
      '       ./tunnel-to-backend.sh <windows-user>@<windows-host>',
      '     This needs OpenSSH Server on Windows. Enabling it is a manual,',
      '     administrator-only step; see docs/INSTALL.md (mode 3).',
      '  3. Open http://127.0.0.1:4173/ in the VM browser.',
      '',
      'Collecting VM data (MANUAL, not a live reverse push)',
      '  VM:      ./export-snapshot.sh --home ~/.dsh --out vm.dshsnap',
      '  copy vm.dshsnap to Windows over SSH or a trusted local medium',
      '  Windows: windows\\import-snapshot.cmd --in vm.dshsnap --home .\\vm-mirror',
      '  Windows: windows\\start-live.cmd --source local=~/.dsh --source vm=.\\vm-mirror',
      '',
      'Import only the VM home. The dashboard merges sources by path, not by',
      'session id, so importing the Windows home into the mirror would count it',
      'twice. Snapshots contain session metadata: keep them private and delete',
      'them after import. There is no realtime VM-to-Windows push in this build.',
      '',
      'Guides: windows\\docs\\INSTALL.md and linux/docs/INSTALL.md (mode 3).',
    ]).join('\n');
  }
  return common.concat([
    'Mode 4 - Windows host + Linux VM, SINGLE BACKEND AND DATASET ON THE LINUX VM.',
    '',
    'This archive has two folders:',
    '  linux/     backend + browser on the Linux VM',
    '  windows\\  browser client, manual snapshot exporter and optional push',
    '',
    'Linux VM',
    '  1. Extract linux/ and run ./start-live.sh (keep 127.0.0.1).',
    '  2. Final dataset: ~/.dsh on this VM.',
    '  3. Open http://127.0.0.1:4173/ locally.',
    '',
    'Windows host',
    '  1. Extract windows\\ and install Node.js 22.15+ and the OpenSSH client.',
    '  2. Open a local forward to the VM backend:',
      '       windows\\tunnel-to-backend.cmd <vm-user>@<vm-host>',
    '  3. Open http://127.0.0.1:4173/ in the Windows browser.',
    '',
    'Collecting Windows data (choose one)',
    '  Manual and testable:',
    '    Windows: windows\\export-snapshot.cmd --home %USERPROFILE%\\.dsh --out host.dshsnap',
    '    copy host.dshsnap to the VM and import it there:',
    '    VM:      ./import-snapshot.sh --in host.dshsnap --home ~/dsh-host-mirror',
    '    VM:      ./start-live.sh --source local=~/.dsh --source host=~/dsh-host-mirror',
    '  Automatic: the repository\'s split-deployment setup (20 s SSH push) is',
    '  documented in README.md; it is a deployment-specific configuration, not',
    '  installed by this archive. Do not claim it unless it is actually running.',
    '',
    'Import only the Windows home. Never add the VM home twice and never',
    'import the local home into its own mirror. Snapshots are sensitive.',
    '',
    'Guides: linux/docs/INSTALL.md and windows\\docs\\INSTALL.md (mode 4).',
  ]).join('\n');
}

function startHereZh(mode, version) {
  const common = [
    'DSH_CostLive ' + version + ' 安装包',
    '',
    '需要 Node.js 22.15 或更新版本；它不打进包里，请先从 https://nodejs.org/ 安装。',
    '本包不需要管理员权限，也不会修改防火墙、系统服务、计划任务或 PATH。',
    '',
  ];
  const map = {
    windows: [
      '模式 1：仅 Windows，单后端放在这台 Windows 上。',
      '',
      '1. 解压到任意目录（路径带空格也可以）。',
      '2. 双击 start-live.cmd。',
      '3. 打开窗口里打印的地址，通常是 http://127.0.0.1:4173/ 。',
      '4. 在窗口按 Ctrl+C 停止。',
      '',
      '数据：本机 DSH 目录（%USERPROFILE%\.dsh，或 %DSH_HOME%），只读，不会写入。',
      '',
      '先用合成数据试：node tools\\make-demo-home.mjs demo-home，再 start-live.cmd --home demo-home。',
      '连不上：先看 http://127.0.0.1:4173/api/health 和启动日志；端口被占用会自动顺延。',
      '完整说明：docs\\INSTALL.zh.md（英文 docs\\INSTALL.md）。',
      '',
      '默认只监听 loopback。面板没有登录，不要在不可信网络使用 --host 0.0.0.0。',
    ],
    linux: [
      '模式 2：仅 Linux，单后端放在这台 Linux 上。',
      '',
      '1. 解压：tar -xzf <压缩包>.tar.gz',
      '2. 运行：./start-live.sh（可执行位丢失时用 sh start-live.sh）',
      '3. 打开打印出来的地址，通常是 http://127.0.0.1:4173/ 。',
      '4. 按 Ctrl+C 停止。',
      '',
      '数据：本机 ~/.dsh（或 $DSH_HOME%），只读。',
      '没有桌面：加 --no-open，用 curl 或从另一台机器开 SSH 隧道查看。',
      '连不上：curl http://127.0.0.1:4173/api/health，并看启动日志。',
      '完整说明：docs/INSTALL.zh.md（英文 docs/INSTALL.md）。',
      '',
      '默认只监听 loopback。面板没有登录，不要在不可信网络使用 --host 0.0.0.0。',
    ],
    mode3: [
      '模式 3：Windows 宿主机 + Linux 虚拟机，唯一后端和最终数据集都在 Windows。',
      '',
      '包内两个目录：windows\\（Windows 后端+浏览器）、linux/（虚拟机浏览器+手动导出）。',
      '',
      'Windows：解压 windows\\，双击 start-live.cmd，保持默认 127.0.0.1。数据在 %USERPROFILE%\.dsh。',
      'Linux 虚拟机：解压 linux/，装 Node.js 22.15+ 和 OpenSSH 客户端，运行',
      '  ./tunnel-to-backend.sh <windows-user>@<windows-host>',
      '然后浏览器打开 http://127.0.0.1:4173/ 。Windows 侧需启用 OpenSSH Server（管理员手动操作，见文档）。',
      '',
      '汇集虚拟机数据（手动，不是实时反向推送）：',
      '  虚拟机：./export-snapshot.sh --home ~/.dsh --out vm.dshsnap',
      '  把文件复制到 Windows（SSH 或可信本地介质）',
      '  Windows：windows\\import-snapshot.cmd --in vm.dshsnap --home .\\vm-mirror',
      '  Windows：windows\\start-live.cmd --source local=~/.dsh --source vm=.\\vm-mirror',
      '',
      '只导入虚拟机目录；面板按路径合并数据源，不按会话去重，导入本机目录会重复计量。',
      '快照含会话元数据，注意保密并在导入后删除。本版本没有虚拟机→Windows 的实时推送。',
      '',
      '说明：windows\\docs\\INSTALL.zh.md、linux/docs/INSTALL.zh.md（模式 3）。',
    ],
    mode4: [
      '模式 4：Windows 宿主机 + Linux 虚拟机，唯一后端和最终数据集都在 Linux 虚拟机。',
      '',
      '包内两个目录：linux/（虚拟机后端+浏览器）、windows\\（Windows 浏览器、手动导出、可选推送）。',
      '',
      'Linux 虚拟机：解压 linux/，运行 ./start-live.sh（保持 127.0.0.1），数据在 ~/.dsh，',
      '本机浏览器打开 http://127.0.0.1:4173/ 。',
      '',
      'Windows：解压 windows\\，装 Node.js 22.15+ 和 OpenSSH 客户端，运行',
      '  windows\\tunnel-to-backend.cmd <vm-user>@<vm-host>',
      '浏览器打开 http://127.0.0.1:4173/ 。',
      '',
      '汇集 Windows 数据（二选一）：',
      '  手动且可验证：',
      '    Windows：windows\\export-snapshot.cmd --home %USERPROFILE%\\.dsh --out host.dshsnap',
      '    复制到虚拟机后：./import-snapshot.sh --in host.dshsnap --home ~/dsh-host-mirror',
      '    虚拟机：./start-live.sh --source local=~/.dsh --source host=~/dsh-host-mirror',
      '  自动：仓库里的分体部署（20 秒 SSH 推送）写在 README.md，属部署方自行配置，',
      '  本安装包不安装它；没实际运行时不要当作已启用。',
      '',
      '只导入 Windows 目录，不要把虚拟机目录重复加入，也不要导入自己的目录。快照注意保密。',
      '',
      '说明：linux/docs/INSTALL.zh.md、windows\\docs\\INSTALL.zh.md（模式 4）。',
    ],
  };
  return common.concat(map[mode]).join('\n');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw new BuildError(command + ' failed: ' + result.error.message);
  if (result.status !== 0) throw new BuildError(command + ' exited with ' + result.status);
}

function createArchive(stageDir, outDir, kind) {
  const name = basename(stageDir);
  const out = join(outDir, name + (kind === 'zip' ? '.zip' : '.tar.gz'));
  if (existsSync(out)) rmSync(out, { force: true });
  if (kind === 'tar') {
    run('tar', ['-czf', out, '-C', dirname(stageDir), name]);
  } else if (process.platform === 'win32') {
    const quote = (value) => "'" + value.replace(/'/gu, "''") + "'";
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Compress-Archive -LiteralPath ' + quote(stageDir) + ' -DestinationPath ' + quote(out) + ' -Force']);
  } else {
    run('zip', ['-r', '-X', out, name], { cwd: dirname(stageDir) });
  }
  return out;
}

const MODES = {
  windows: { folder: 'windows-x64', layout: 'single', kind: 'zip', title: 'Windows only' },
  linux: { folder: 'linux-x64', layout: 'single', kind: 'tar', title: 'Linux only' },
  mode3: { folder: 'mode3-windows-host-linux-vm', layout: 'dual', kind: 'tar', title: 'Windows host + Linux VM, backend on Windows' },
  mode4: { folder: 'mode4-linux-host-windows-vm', layout: 'dual', kind: 'tar', title: 'Windows host + Linux VM, backend on Linux VM' },
};

/** Build one package; returns { name, archive, stage, files }. */
export function buildPackage(mode, { root = ROOT, outDir = join(ROOT, 'dist'), version = packageVersion(root) } = {}) {
  const definition = MODES[mode];
  if (!definition) throw new BuildError('unknown mode: ' + mode);
  const name = 'dsh-cost-live-' + version + '-' + definition.folder;
  const stageRoot = join(outDir, '.stage');
  const stageDir = join(stageRoot, name);
  mkdirSync(stageRoot, { recursive: true });
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const files = [];
  if (definition.layout === 'single') {
    for (const rel of stagePayload(root, stageDir, version, { mode })) files.push(rel);
    const here = join(stageDir, 'START-HERE.txt');
    writeFileSync(here, startHere(mode, version) + '\n');
    writeFileSync(join(stageDir, 'START-HERE.zh.txt'), startHereZh(mode, version) + '\n');
    files.push('START-HERE.txt', 'START-HERE.zh.txt');
    writeManifest(stageDir, { name, mode, version, files });
  } else {
    for (const platform of ['windows', 'linux']) {
      const payloadDir = join(stageDir, platform);
      for (const rel of stagePayload(root, payloadDir, version, { mode: platform })) files.push(platform + '/' + rel);
    }
    writeFileSync(join(stageDir, 'START-HERE.txt'), startHere(mode, version) + '\n');
    writeFileSync(join(stageDir, 'START-HERE.zh.txt'), startHereZh(mode, version) + '\n');
    files.push('START-HERE.txt', 'START-HERE.zh.txt');
    writeManifest(stageDir, { name, mode, version, files });
  }

  const problems = scanStaged(stageDir, files);
  if (problems.length > 0) throw new BuildError('package scan failed:\n  ' + problems.join('\n  '));

  const archive = createArchive(stageDir, outDir, definition.kind);
  const bytes = statSync(archive).size;
  return { mode, title: definition.title, name, archive, stage: stageDir, files: files.length, bytes, sha256: createHash('sha256').update(readFileSync(archive)).digest('hex') };
}

function parseArgs(argv) {
  const options = { modes: [], outDir: join(ROOT, 'dist') };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    if (arg === '--all') { options.modes = Object.keys(MODES); continue; }
    if (arg === '--mode') { options.modes.push(String(argv[i + 1] ?? '')); i += 1; continue; }
    if (arg === '--out') { options.outDir = resolve(argv[i + 1] ?? ''); i += 1; continue; }
    throw new BuildError('unknown option ' + arg);
  }
  if (options.help) return options;
  if (options.modes.length === 0) options.modes = Object.keys(MODES);
  for (const mode of options.modes) if (!MODES[mode]) throw new BuildError('unknown mode ' + mode);
  options.modes = [...new Set(options.modes)];
  return options;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write('build-packages: ' + error.message + '\n');
    return 2;
  }
  if (options.help) {
    process.stdout.write('usage: node tools/build-packages.mjs [--all] [--mode windows|linux|mode3|mode4] [--out dist]\n');
    return 0;
  }
  const results = [];
  for (const mode of options.modes) {
    const result = buildPackage(mode, { outDir: options.outDir });
    results.push(result);
    process.stdout.write('built ' + basename(result.archive) + ' (' + result.files + ' files, ' + result.bytes + ' bytes)\n');
  }
  process.stdout.write(JSON.stringify({ ok: true, outDir: options.outDir, packages: results.map(({ stage, ...rest }) => rest) }, null, 2) + '\n');
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}

export { MODES, ROOT, startHere, startHereZh };
