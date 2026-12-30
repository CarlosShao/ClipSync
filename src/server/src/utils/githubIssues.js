/**
 * 应用内反馈 → GitHub Issues 同步（对齐 Lexicon 的 mobile-feedback-service.ts）
 *
 * 流程（全部走 GitHub REST API，使用 Node 全局 fetch + AbortSignal.timeout）：
 *   1. 有附件时：按 GITHUB_FEEDBACK_RELEASE_TAG 查 Release（不存在则创建），
 *      把附件作为 Release 资产上传，拿到 browser_download_url；
 *   2. 创建 Issue：标题 `[<Category>] <title>`（≤120 字符），正文包含反馈内容、
 *      联系方式、提交人信息、客户端版本、平台、工单 ID、提交时间、附件链接与分隔线。
 *
 * 配置（每次调用时读取 process.env，便于测试与运行时切换）：
 *   GITHUB_TOKEN                  GitHub PAT（issues:write + contents:write）；未配置则跳过同步
 *   GITHUB_FEEDBACK_REPO          默认 CarlosShao/ClipSync
 *   GITHUB_FEEDBACK_LABELS        默认 feedback（逗号分隔）
 *   GITHUB_FEEDBACK_RELEASE_TAG   默认 feedback-attachments
 *
 * 语义约定：syncFeedbackToGitHub **永不抛出**，返回
 *   { synced, issueNumber, issueUrl, error, skipped? }
 * 调用方（routes/feedback.js）据此回写 github_* 列；任何失败都不得影响工单落库与 200 响应。
 */

import { logger } from './logger.js';

const DEFAULT_REPO = 'CarlosShao/ClipSync';
const DEFAULT_LABELS = ['feedback'];
const DEFAULT_RELEASE_TAG = 'feedback-attachments';
const GITHUB_API = 'https://api.github.com';
const GITHUB_UPLOADS = 'https://uploads.github.com';
const REQUEST_TIMEOUT_MS = 15000;
const UPLOAD_TIMEOUT_MS = 30000;
const ISSUE_TITLE_MAX = 120;

/** 工单分类 → Issue 标题前缀（与 routes/feedback.js 的 FEEDBACK_CATEGORIES 一一对应） */
const CATEGORY_LABELS = {
  feature: 'Feature',
  bug: 'Bug',
  performance: 'Performance',
  ui: 'UI',
  other: 'Feedback',
};

/** 读取当前 GitHub 同步配置（未配置 token 时仍返回默认 repo/labels/tag） */
export function getGitHubFeedbackConfig() {
  const token = typeof process.env.GITHUB_TOKEN === 'string' ? process.env.GITHUB_TOKEN.trim() : '';
  const repoEnv =
    typeof process.env.GITHUB_FEEDBACK_REPO === 'string' ? process.env.GITHUB_FEEDBACK_REPO.trim() : '';
  const labelsEnv =
    typeof process.env.GITHUB_FEEDBACK_LABELS === 'string' ? process.env.GITHUB_FEEDBACK_LABELS : '';
  const tagEnv =
    typeof process.env.GITHUB_FEEDBACK_RELEASE_TAG === 'string'
      ? process.env.GITHUB_FEEDBACK_RELEASE_TAG.trim()
      : '';

  const labels = labelsEnv
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    token,
    repo: repoEnv || DEFAULT_REPO,
    labels: labels.length > 0 ? labels : [...DEFAULT_LABELS],
    releaseTag: tagEnv || DEFAULT_RELEASE_TAG,
  };
}

/** 是否已配置 GitHub token（未配置时路由跳过同步，不影响工单落库） */
export function isGitHubFeedbackConfigured() {
  return Boolean(getGitHubFeedbackConfig().token);
}

function oneLine(value) {
  return String(value == null ? '' : value)
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

/**
 * 构造 GitHub Issue 的标题 / 正文 / 标签。
 * 纯函数（便于单测）：不发起任何网络请求。
 *
 * @param {object} params
 * @param {object} params.ticket 已入库工单（id/title/category/content/contact/app_version/platform/created_at/user_id）
 * @param {object|null} [params.user] 提交人（email/nickname/id）
 * @param {Array<{name: string, url: string}>} [params.attachmentUrls] 已上传附件
 * @param {string[]} [params.labels] 标签覆盖（缺省读 GITHUB_FEEDBACK_LABELS）
 * @returns {{ title: string, body: string, labels: string[] }}
 */
export function buildFeedbackIssue({ ticket, user = null, attachmentUrls = [], labels } = {}) {
  const category = ticket?.category || 'other';
  const categoryLabel = CATEGORY_LABELS[category] || CATEGORY_LABELS.other;
  const prefix = `[${categoryLabel}] `;
  const rawTitle = oneLine(ticket?.title) || 'Untitled feedback';
  // 整体（含前缀）不超过 120 字符：先扣掉前缀长度，保证分类标记不被截断
  const titleBodyMax = Math.max(1, ISSUE_TITLE_MAX - prefix.length);
  const title = `${prefix}${rawTitle.slice(0, titleBodyMax)}`;

  const createdAt = ticket?.created_at
    ? new Date(ticket.created_at).toISOString()
    : new Date().toISOString();
  const userId = ticket?.user_id ?? user?.id ?? null;
  const contact = oneLine(ticket?.contact) || '（未填写）';
  const appVersion = oneLine(ticket?.app_version) || '未知';
  const platform = oneLine(ticket?.platform) || '未知';

  const lines = [
    '### 反馈内容',
    '',
    ticket?.content || '',
    '',
    '### 工单信息',
    '',
    `- 工单 ID：${ticket?.id ?? '未知'}`,
    `- 分类：${category}（${categoryLabel}）`,
    `- 联系方式：${contact}`,
    `- 客户端版本：${appVersion}`,
    `- 平台：${platform}`,
    `- 提交时间：${createdAt}`,
    `- 提交人用户 ID：${userId ?? '未登录 / 未知'}`,
    `- 提交人邮箱：${oneLine(user?.email) || '未绑定'}`,
    `- 提交人昵称：${oneLine(user?.nickname) || '未设置'}`,
    '',
  ];

  if (Array.isArray(attachmentUrls) && attachmentUrls.length > 0) {
    lines.push('### 附件', '');
    attachmentUrls.forEach((item, index) => {
      const name = oneLine(item?.name) || `附件 ${index + 1}`;
      lines.push(`- [${name}](${item?.url || ''})`);
    });
    lines.push('');
  }

  lines.push('---', '', '_此 Issue 由 ClipSync 服务端根据应用内反馈工单自动创建。_');

  const resolvedLabels =
    Array.isArray(labels) && labels.length > 0 ? labels : getGitHubFeedbackConfig().labels;

  return { title, body: lines.join('\n'), labels: [...resolvedLabels] };
}

/** 统一 GitHub 请求头 */
function githubHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ClipSync-Server',
    ...extra,
  };
}

/** 把非 2xx 响应整理成可读错误（优先取 GitHub 返回的 message 字段） */
async function describeFailure(res, action) {
  let detail = '';
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.message || text;
      } catch {
        detail = text;
      }
    }
  } catch {
    // 读取错误正文失败时退回仅状态码
  }
  const suffix = detail ? `：${String(detail).slice(0, 300)}` : '';
  return `${action}失败（GitHub ${res.status}）${suffix}`;
}

/**
 * 确保附件托管 Release 存在：先按 tag 查，404 才创建。
 * @returns {Promise<object>} GitHub Release 对象（含 id / upload_url）
 */
async function ensureFeedbackRelease({ token, repo, releaseTag }) {
  const tagUrl = `${GITHUB_API}/repos/${repo}/releases/tags/${encodeURIComponent(releaseTag)}`;
  const getRes = await fetch(tagUrl, {
    method: 'GET',
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (getRes.ok) {
    return getRes.json();
  }
  if (getRes.status !== 404) {
    throw new Error(await describeFailure(getRes, '查询附件 Release '));
  }

  const createRes = await fetch(`${GITHUB_API}/repos/${repo}/releases`, {
    method: 'POST',
    headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      tag_name: releaseTag,
      name: 'Feedback Attachments',
      body: 'ClipSync 应用内反馈附件自动托管（由服务端上传）。',
      draft: false,
      prerelease: true,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!createRes.ok) {
    throw new Error(await describeFailure(createRes, '创建附件 Release '));
  }
  return createRes.json();
}

/** 去掉 ASCII 控制字符（用码点过滤，避免正则 no-control-regex 告警） */
function stripControlChars(value) {
  let out = '';
  for (const ch of value) {
    if (ch.codePointAt(0) >= 0x20) out += ch;
  }
  return out;
}

/** 附件文件名清洗：去路径分隔符/控制字符，加短前缀避免重名覆盖 */
function sanitizeAssetName(name, index, ticketId) {
  const cleaned = stripControlChars(oneLine(name))
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .slice(0, 120);
  const base = cleaned || `attachment-${index + 1}`;
  const prefix = ticketId ? `${String(ticketId).slice(0, 8)}-${index + 1}-` : `${index + 1}-`;
  return `${prefix}${base}`.slice(0, 180);
}

/** 从 dataUrl 兜底解码（正常链路由 routes/feedback.js 传入已校验的 buffer） */
function decodeDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(String(dataUrl || ''));
  if (!match) return null;
  return { mimeType: match[1], buffer: Buffer.from(match[2], 'base64') };
}

/** 上传单个附件到 Release 资产，返回 browser_download_url */
async function uploadAttachment({ token, repo, release, attachment, index, ticketId }) {
  const uploadBase =
    typeof release?.upload_url === 'string' && release.upload_url
      ? release.upload_url.replace(/\{[^}]*\}$/, '')
      : `${GITHUB_UPLOADS}/repos/${repo}/releases/${release?.id}/assets`;
  const assetName = sanitizeAssetName(attachment?.name, index, ticketId);
  const url = `${uploadBase}?name=${encodeURIComponent(assetName)}`;

  const buffer = Buffer.isBuffer(attachment?.buffer)
    ? attachment.buffer
    : decodeDataUrl(attachment?.dataUrl)?.buffer || Buffer.alloc(0);
  const mimeType = attachment?.mimeType || 'application/octet-stream';

  const res = await fetch(url, {
    method: 'POST',
    headers: githubHeaders(token, { 'Content-Type': mimeType }),
    body: buffer,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(await describeFailure(res, `上传附件「${attachment?.name || assetName}」`));
  }
  const data = await res.json();
  if (!data?.browser_download_url) {
    throw new Error(`上传附件「${attachment?.name || assetName}」失败：GitHub 未返回 browser_download_url`);
  }
  return {
    name: attachment?.name || assetName,
    url: data.browser_download_url,
    assetName,
  };
}

/**
 * 创建反馈 Issue（低层接口；失败时抛异常，由 syncFeedbackToGitHub 收敛）。
 * @returns {Promise<{ number: number|null, url: string|null }>}
 */
export async function createFeedbackIssue({
  ticket,
  user = null,
  attachmentUrls = [],
  token,
  repo,
  labels,
} = {}) {
  const cfg = getGitHubFeedbackConfig();
  const authToken = token || cfg.token;
  if (!authToken) {
    throw new Error('GITHUB_TOKEN 未配置');
  }
  const targetRepo = repo || cfg.repo;
  const issue = buildFeedbackIssue({ ticket, user, attachmentUrls, labels: labels || cfg.labels });

  const res = await fetch(`${GITHUB_API}/repos/${targetRepo}/issues`, {
    method: 'POST',
    headers: githubHeaders(authToken, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(issue),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(await describeFailure(res, '创建 Issue '));
  }
  const data = await res.json();
  return { number: data?.number ?? null, url: data?.html_url ?? null };
}

/**
 * 反馈工单 → GitHub Issue 同步（含附件上传）。
 * **永不抛出**：未配置 token 返回 skipped；任何失败返回 error 字符串。
 *
 * @param {object} params
 * @param {object} params.ticket 已入库工单
 * @param {object|null} [params.user] 提交人
 * @param {Array<{name: string, mimeType: string, dataUrl?: string, buffer?: Buffer}>} [params.attachments]
 * @returns {Promise<{ synced: boolean, issueNumber: number|null, issueUrl: string|null, error: string|null, skipped?: boolean }>}
 */
export async function syncFeedbackToGitHub({ ticket, user = null, attachments = [] } = {}) {
  const cfg = getGitHubFeedbackConfig();
  if (!cfg.token) {
    return { synced: false, issueNumber: null, issueUrl: null, error: null, skipped: true };
  }

  try {
    const attachmentUrls = [];
    if (Array.isArray(attachments) && attachments.length > 0) {
      const release = await ensureFeedbackRelease({
        token: cfg.token,
        repo: cfg.repo,
        releaseTag: cfg.releaseTag,
      });
      for (let index = 0; index < attachments.length; index += 1) {
        const uploaded = await uploadAttachment({
          token: cfg.token,
          repo: cfg.repo,
          release,
          attachment: attachments[index],
          index,
          ticketId: ticket?.id,
        });
        attachmentUrls.push({ name: uploaded.name, url: uploaded.url });
      }
    }

    const issue = await createFeedbackIssue({
      ticket,
      user,
      attachmentUrls,
      token: cfg.token,
      repo: cfg.repo,
      labels: cfg.labels,
    });

    return {
      synced: true,
      issueNumber: issue.number,
      issueUrl: issue.url,
      error: null,
    };
  } catch (err) {
    const message = err?.message ? String(err.message) : 'github_sync_failed';
    logger.warn('[githubIssues] 反馈同步 GitHub 失败（不影响工单落库）', {
      ticketId: ticket?.id,
      error: message,
    });
    return {
      synced: false,
      issueNumber: null,
      issueUrl: null,
      error: message,
    };
  }
}
