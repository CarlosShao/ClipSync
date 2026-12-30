#!/usr/bin/env node
// ClipSync 移动端发布脚本（T7）：
// 读取 APK 的大小 / SHA-256 / 签名证书 SHA-256，生成可直接粘贴到管理台
// releases 表单 platforms 字段的 JSON（{ "android": { url, versionCode, size, sha256, signingCertSha256 } }）。
//
// 用法：
//   node scripts/publish-mobile-release.mjs \
//     --apk <APK 路径> \
//     --version-name <版本名，如 0.2.0> \
//     --version-code <正整数版本号> \
//     --notes-file <更新说明文件> \
//     [--upload-release] [--url <下载地址>] [--repo <owner/repo>] [--tag <v版本名>]
//
// --upload-release：使用环境变量 GITHUB_TOKEN 上传 APK 到 GitHub Release（tag 默认 v<version-name>，
//   不存在则创建），并把返回的 browser_download_url 写入 JSON。仅使用 Node 内置模块与全局 fetch。
// 未上传且未指定 --url 时，url 使用 GitHub Release 预期资产地址（手动上传同名 APK 后即生效）。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const DEFAULT_REPO = 'CarlosShao/ClipSync';
// 与服务端 src/server/src/routes/admin/releases.js 的 validateNotes 上限保持一致
const MAX_NOTES_LENGTH = 10000;
const GITHUB_API_VERSION = '2022-11-28';
const ALLOWED_OPTIONS = new Set(['apk', 'version-name', 'version-code', 'notes-file', 'url', 'repo', 'tag']);

const USAGE = `ClipSync 移动端发布脚本（生成管理台 releases platforms JSON）

用法：
  node scripts/publish-mobile-release.mjs --apk <path> --version-name <name> --version-code <n> --notes-file <path> [选项]

必填参数：
  --apk <path>             APK 文件路径
  --version-name <name>    版本名（如 0.2.0，用于 tag 与资产文件名）
  --version-code <n>       正整数版本号（必须大于线上版本才会触发更新）
  --notes-file <path>      更新说明文件（UTF-8，1..${MAX_NOTES_LENGTH} 字符）

可选参数：
  --upload-release         使用 GITHUB_TOKEN 上传 APK 到 GitHub Release（tag 默认 v<version-name>）
  --url <url>              手动指定 APK 下载地址（未上传时使用）
  --repo <owner/repo>      GitHub 仓库（默认 GITHUB_REPOSITORY 或 ${DEFAULT_REPO}）
  --tag <tag>              GitHub Release tag（默认 v<version-name>）
  -h, --help               显示本帮助

环境变量：
  ANDROID_HOME / ANDROID_SDK_ROOT  用于定位 Android SDK build-tools 中的 apksigner
  GITHUB_TOKEN                     --upload-release 时必需（需要 contents:write 权限）
  GITHUB_REPOSITORY                默认仓库（如 owner/repo）

示例：
  node scripts/publish-mobile-release.mjs --apk build/app/outputs/flutter-apk/app-release.apk \\
    --version-name 0.2.0 --version-code 2 --notes-file release-notes.md --upload-release
`;

function parseArgs(argv) {
  const options = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      flags.add('help');
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`无法识别的参数：${token}（使用 --help 查看用法）`);
    }
    const eq = token.indexOf('=');
    const key = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (key === 'upload-release') {
      if (eq >= 0) throw new Error('--upload-release 不接受取值');
      flags.add(key);
      continue;
    }
    if (!ALLOWED_OPTIONS.has(key)) {
      throw new Error(`未知参数：--${key}（使用 --help 查看用法）`);
    }
    let value;
    if (eq >= 0) {
      value = token.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`参数 --${key} 缺少取值`);
      }
      i += 1;
    }
    if (!value) throw new Error(`参数 --${key} 缺少取值`);
    options.set(key, value);
  }
  return { options, flags };
}

function required(options, name) {
  const value = options.get(name);
  if (!value) throw new Error(`缺少必填参数 --${name}（使用 --help 查看用法）`);
  return value;
}

// ---------------------------------------------------------------------------
// apksigner 定位与执行（Android SDK build-tools）
// ---------------------------------------------------------------------------

function probeApksigner(candidate) {
  if (candidate.kind === 'jar') {
    execFileSync('java', ['-jar', candidate.jar, 'version'], { stdio: 'ignore' });
    return;
  }
  if (candidate.kind === 'bat') {
    const commandLine = `"${candidate.executable}" version`;
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${commandLine}"`], {
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    });
    return;
  }
  execFileSync(candidate.executable, ['version'], { stdio: 'ignore' });
}

function findApksigner() {
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA ?? homedir(), 'Android', 'Sdk')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Android', 'sdk')
        : join(homedir(), 'Android', 'Sdk'),
  ].filter((root) => typeof root === 'string' && root.length > 0);

  const candidates = [];
  for (const root of new Set(sdkRoots)) {
    const buildTools = join(root, 'build-tools');
    if (!existsSync(buildTools)) continue;
    const versions = readdirSync(buildTools).sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true })
    );
    for (const version of versions) {
      const jar = join(buildTools, version, 'lib', 'apksigner.jar');
      if (existsSync(jar)) candidates.push({ kind: 'jar', jar });
      const exeName = process.platform === 'win32' ? 'apksigner.bat' : 'apksigner';
      const executable = join(buildTools, version, exeName);
      if (existsSync(executable)) {
        candidates.push({ kind: process.platform === 'win32' ? 'bat' : 'exe', executable });
      }
    }
  }
  // PATH 回退
  if (process.platform === 'win32') {
    candidates.push({ kind: 'bat', executable: 'apksigner.bat' });
  } else {
    candidates.push({ kind: 'exe', executable: 'apksigner' });
  }

  for (const candidate of candidates) {
    try {
      probeApksigner(candidate);
      return candidate;
    } catch {
      // 尝试下一个候选
    }
  }
  throw new Error(
    '未找到可用的 apksigner：请设置 ANDROID_HOME / ANDROID_SDK_ROOT 或安装 Android SDK build-tools'
  );
}

function runApksigner(signer, args) {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  try {
    if (signer.kind === 'jar') {
      return execFileSync('java', ['-jar', signer.jar, ...args], options);
    }
    if (signer.kind === 'bat') {
      const commandLine = [signer.executable, ...args]
        .map((part) => `"${String(part).replace(/"/g, '""')}"`)
        .join(' ');
      return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${commandLine}"`], {
        ...options,
        windowsVerbatimArguments: true,
      });
    }
    return execFileSync(signer.executable, args, options);
  } catch (error) {
    const stderr = error && error.stderr ? String(error.stderr).trim() : '';
    throw new Error(`apksigner 执行失败：${stderr || error.message || '未知错误'}`);
  }
}

// ---------------------------------------------------------------------------
// GitHub Release 上传（仅内置 fetch）
// ---------------------------------------------------------------------------

async function githubRequest(url, { method = 'GET', token, body, headers = {} }) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': 'clipsync-publish-mobile-release',
      ...headers,
    },
    body,
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const detail = text ? ` - ${text.slice(0, 500)}` : '';
    const error = new Error(`GitHub API ${method} ${url} 失败：HTTP ${response.status}${detail}`);
    error.status = response.status;
    throw error;
  }
  if (!text) return null;
  return JSON.parse(text);
}

async function ensureRelease({ repo, tag, versionName, notes, token }) {
  const tagUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  try {
    return await githubRequest(tagUrl, { token });
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  try {
    return await githubRequest(`https://api.github.com/repos/${repo}/releases`, {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: tag,
        name: `ClipSync ${versionName}`,
        body: notes,
        draft: false,
        prerelease: false,
      }),
    });
  } catch (error) {
    // 并发创建导致 422 时回查一次
    if (error.status === 422) {
      return githubRequest(tagUrl, { token });
    }
    throw error;
  }
}

async function uploadAsset({ repo, release, assetName, apkBytes, token }) {
  // GitHub 不允许重复上传同名资产：已存在则先删除再覆盖上传
  const existing = (release.assets ?? []).find((asset) => asset.name === assetName);
  if (existing) {
    await githubRequest(`https://api.github.com/repos/${repo}/releases/assets/${existing.id}`, {
      method: 'DELETE',
      token,
    });
  }
  const uploadUrl =
    `https://uploads.github.com/repos/${repo}/releases/${release.id}/assets` +
    `?name=${encodeURIComponent(assetName)}`;
  return githubRequest(uploadUrl, {
    method: 'POST',
    token,
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(apkBytes.length),
    },
    body: apkBytes,
  });
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const { options, flags } = parseArgs(process.argv.slice(2));
  if (flags.has('help')) {
    console.log(USAGE);
    return;
  }

  const apkPath = resolve(required(options, 'apk'));
  const versionName = required(options, 'version-name');
  const versionCodeRaw = required(options, 'version-code');
  const notesPath = resolve(required(options, 'notes-file'));

  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(versionName)) {
    throw new Error('--version-name 只能包含字母、数字、点、下划线、加号和连字符，且以字母或数字开头');
  }
  const versionCode = Number(versionCodeRaw);
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0) {
    throw new Error('--version-code 必须是正整数');
  }
  if (!existsSync(apkPath)) {
    throw new Error(`APK 文件不存在：${apkPath}`);
  }
  if (!existsSync(notesPath)) {
    throw new Error(`更新说明文件不存在：${notesPath}`);
  }
  const notes = (await readFile(notesPath, 'utf8')).replace(/\r\n/g, '\n').trim();
  if (!notes) {
    throw new Error('更新说明不能为空（--notes-file）');
  }
  if (notes.length > MAX_NOTES_LENGTH) {
    throw new Error(`更新说明长度不能超过 ${MAX_NOTES_LENGTH} 个字符（当前 ${notes.length}）`);
  }

  const apkBytes = await readFile(apkPath);
  if (apkBytes.length <= 0) {
    throw new Error('APK 文件为空');
  }
  const sha256 = createHash('sha256').update(apkBytes).digest('hex');

  const signer = findApksigner();
  const certOutput = runApksigner(signer, ['verify', '--print-certs', apkPath]);
  const certMatch = /Signer #1 certificate SHA-256 digest:\s*([a-f0-9]{64})/i.exec(certOutput);
  if (!certMatch) {
    throw new Error('无法从 apksigner 输出中解析签名证书 SHA-256（APK 可能未签名）');
  }
  const signingCertSha256 = certMatch[1].toLowerCase();

  const repo = options.get('repo') ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`仓库格式无效：${repo}（应为 owner/repo）`);
  }
  const tag = options.get('tag') ?? `v${versionName}`;
  const assetName = `ClipSync-${versionName}.apk`;
  const upload = flags.has('upload-release');

  console.error(`[publish] APK：${apkPath}`);
  console.error(`[publish] 大小：${apkBytes.length} 字节`);
  console.error(`[publish] SHA-256：${sha256}`);
  console.error(`[publish] 签名证书 SHA-256：${signingCertSha256}`);

  let url = options.get('url');
  if (upload) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error('使用 --upload-release 需要设置环境变量 GITHUB_TOKEN（需要 contents:write 权限）');
    }
    const release = await ensureRelease({ repo, tag, versionName, notes, token });
    const asset = await uploadAsset({ repo, release, assetName, apkBytes, token });
    if (!asset || !asset.browser_download_url) {
      throw new Error('GitHub Release 上传成功但未返回 browser_download_url');
    }
    url = asset.browser_download_url;
    console.error(`[publish] 已上传到 GitHub Release ${repo}@${tag}：${url}`);
  }
  if (!url) {
    // 未上传时给出 GitHub Release 预期资产地址，便于手动上传同名 APK 后直接粘贴
    url =
      `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/` +
      `${encodeURIComponent(assetName)}`;
    console.error(
      '[publish] 未指定 --upload-release / --url，url 使用 GitHub Release 预期资产地址（手动上传同名 APK 后生效）'
    );
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`APK 下载地址必须是 http(s) URL：${url}`);
  }

  const platforms = {
    android: {
      url,
      versionCode,
      size: apkBytes.length,
      sha256,
      signingCertSha256,
    },
  };
  console.log(JSON.stringify(platforms, null, 2));
}

main().catch((error) => {
  console.error(`[publish] 失败：${error && error.message ? error.message : error}`);
  process.exitCode = 1;
});
