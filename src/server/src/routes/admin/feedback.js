// =============================================
// Admin Console · 用户反馈工单列表 API（T1，2026-12-30）
//
// 挂载（routes/admin/index.js）：
//   adminRouter.use('/feedback', feedbackAdminRoutes)
//     → GET /api/admin/feedback?page=&pageSize=&status=&category=
//
// 上游链（index.js 顶层已装配）：authenticateToken → requireRole(50) → superAdminAudit
// 细粒度权限：requirePerm('admin.feedback.view')（093 迁移授予 super_admin / admin）
//
// 响应契约：
//   { code: 0, data: { items: [...], total, page, pageSize } }
//   item 字段 camelCase：id/title/category/content/contact/appVersion/platform/status/
//   emailSent/emailError/githubIssueNumber/githubIssueUrl/githubSyncError/githubSyncedAt/
//   createdAt/userId/userEmail/userNickname
//
// 只读接口：不提供写操作，也不写入 superAdminAudit 敏感审计。
// =============================================

import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { logger } from '../../utils/logger.js';
import { requirePerm } from '../../middleware/adminAuth.js';

const router = Router();

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parsePositiveInt(value, fallback) {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** DB 行 → 管理台反馈工单 item（camelCase） */
function mapFeedbackRow(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    content: row.content,
    contact: row.contact ?? null,
    appVersion: row.app_version ?? null,
    platform: row.platform ?? null,
    status: row.status,
    emailSent: Boolean(row.email_sent),
    emailError: row.email_error ?? null,
    githubIssueNumber: row.github_issue_number ?? null,
    githubIssueUrl: row.github_issue_url ?? null,
    githubSyncError: row.github_sync_error ?? null,
    githubSyncedAt: toIso(row.github_synced_at),
    createdAt: toIso(row.created_at),
    userId: row.user_id ?? null,
    userEmail: row.user_email ?? null,
    userNickname: row.user_nickname ?? null,
  };
}

/**
 * GET /api/admin/feedback
 * 分页列表：page 默认 1；pageSize 默认 20、最大 100；可选 status / category 精确过滤。
 */
router.get('/', requirePerm('admin.feedback.view'), async (req, res) => {
  try {
    const page = parsePositiveInt(req.query.page, 1);
    const rawPageSize = parsePositiveInt(req.query.pageSize, DEFAULT_PAGE_SIZE);
    const pageSize = Math.min(rawPageSize, MAX_PAGE_SIZE);

    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';

    const conditions = [];
    const params = [];
    if (status) {
      params.push(status);
      conditions.push(`ft.status = $${params.length}`);
    }
    if (category) {
      params.push(category);
      conditions.push(`ft.category = $${params.length}`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM feedback_tickets ft ${where}`,
      params
    );
    const total = Number(countResult.rows[0]?.total ?? 0);

    const { rows } = await pool.query(
      `SELECT ft.id, ft.title, ft.category, ft.content, ft.contact,
              ft.app_version, ft.platform, ft.status,
              ft.email_sent, ft.email_error,
              ft.github_issue_number, ft.github_issue_url,
              ft.github_sync_error, ft.github_synced_at,
              ft.created_at, ft.user_id,
              u.email AS user_email, u.nickname AS user_nickname
         FROM feedback_tickets ft
         LEFT JOIN users u ON u.id = ft.user_id
         ${where}
        ORDER BY ft.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize]
    );

    return res.json({
      code: 0,
      data: {
        items: rows.map(mapFeedbackRow),
        total,
        page,
        pageSize,
      },
    });
  } catch (err) {
    logger.error('[admin/feedback] list failed', { error: err.message });
    return res.status(500).json({ code: 5000, message: '获取反馈工单列表失败' });
  }
});

export default router;
