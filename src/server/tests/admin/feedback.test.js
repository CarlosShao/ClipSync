/**
 * Admin Console · 反馈工单列表 API 单测（T1）
 *
 * 覆盖：
 *  - GET /api/admin/feedback 需要 admin.feedback.view 权限（无权限 403）
 *  - 分页默认值 / 上限 100 / status+category 过滤
 *  - item 字段 camelCase 映射（含 github_* 新列与提交人信息）
 *  - PERM_CATALOG 已登记 admin.feedback.view（operations 分组、非 superAdminOnly）
 *
 * 全离线：vi.mock db/pool + middleware/auth（与 roles.test.js 同风格）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/db/pool.js', () => {
  const client = {
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    connect: vi.fn(async () => client),
  };
  return { pool, default: pool };
});

const authState = vi.hoisted(() => ({ user: null }));

vi.mock('../../src/middleware/auth.js', () => ({
  authenticateToken: vi.fn((req, _res, next) => {
    if (authState.user) {
      req.user = { ...authState.user };
      req.userId = authState.user.userId;
    }
    next();
  }),
  optionalAuth: vi.fn((_req, _res, next) => next()),
}));

import express from 'express';
import request from 'supertest';
import { pool } from '../../src/db/pool.js';
import { clearPermCache } from '../../src/middleware/adminAuth.js';
import adminRouter from '../../src/routes/admin/index.js';
import { PERM_CATALOG } from '../../src/routes/admin/roles.js';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRouter);
  return app;
}

const SAMPLE_ROW = {
  id: 'ticket-1',
  title: '反馈标题',
  category: 'bug',
  content: '反馈正文',
  contact: 'tester@example.com',
  app_version: '0.2.0',
  platform: 'win32',
  status: 'open',
  email_sent: true,
  email_error: null,
  github_issue_number: 42,
  github_issue_url: 'https://github.com/CarlosShao/ClipSync/issues/42',
  github_sync_error: null,
  github_synced_at: '2026-12-30T08:00:00.000Z',
  created_at: '2026-12-30T07:00:00.000Z',
  user_id: 'user-1',
  user_email: 'user@example.com',
  user_nickname: '小明',
};

/** 权限放行 + 列表查询 mock；返回捕获的查询记录 */
function mockList({ granted = true, rows = [SAMPLE_ROW], total = 1 } = {}) {
  const queries = [];
  pool.query.mockImplementation(async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('p.perm_key = $2')) {
      return granted
        ? { rows: [{ perm_key: 'admin.feedback.view' }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT COUNT(*)::int AS total FROM feedback_tickets')) {
      return { rows: [{ total }], rowCount: 1 };
    }
    if (sql.includes('FROM feedback_tickets ft')) {
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  });
  return queries;
}

beforeEach(() => {
  clearPermCache();
  pool.query.mockReset();
  authState.user = { userId: 'u-admin', roleKey: 'admin', roleLevel: 50, isAdmin: true };
});

describe('GET /api/admin/feedback', () => {
  it('分页默认 page=1 / pageSize=20，返回 items 与 camelCase 字段', async () => {
    const queries = mockList();
    const res = await request(buildApp()).get('/api/admin/feedback');

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.total).toBe(1);
    expect(res.body.data.page).toBe(1);
    expect(res.body.data.pageSize).toBe(20);
    expect(res.body.data.items).toEqual([
      {
        id: 'ticket-1',
        title: '反馈标题',
        category: 'bug',
        content: '反馈正文',
        contact: 'tester@example.com',
        appVersion: '0.2.0',
        platform: 'win32',
        status: 'open',
        emailSent: true,
        emailError: null,
        githubIssueNumber: 42,
        githubIssueUrl: 'https://github.com/CarlosShao/ClipSync/issues/42',
        githubSyncError: null,
        githubSyncedAt: '2026-12-30T08:00:00.000Z',
        createdAt: '2026-12-30T07:00:00.000Z',
        userId: 'user-1',
        userEmail: 'user@example.com',
        userNickname: '小明',
      },
    ]);

    const listQuery = queries.find((q) => q.sql.includes('FROM feedback_tickets ft') && q.sql.includes('LEFT JOIN'));
    expect(listQuery.params).toEqual([20, 0]);
    expect(listQuery.sql).toContain('ORDER BY ft.created_at DESC');
  });

  it('status/category 过滤 + pageSize 上限 100 + offset 计算', async () => {
    const queries = mockList({ rows: [], total: 0 });
    const res = await request(buildApp()).get(
      '/api/admin/feedback?page=3&pageSize=500&status=open&category=bug'
    );

    expect(res.status).toBe(200);
    expect(res.body.data.page).toBe(3);
    expect(res.body.data.pageSize).toBe(100);
    expect(res.body.data.items).toEqual([]);

    const countQuery = queries.find((q) => q.sql.includes('COUNT(*)::int AS total'));
    expect(countQuery.sql).toContain('ft.status = $1');
    expect(countQuery.sql).toContain('ft.category = $2');
    expect(countQuery.params).toEqual(['open', 'bug']);

    const listQuery = queries.find((q) => q.sql.includes('FROM feedback_tickets ft') && q.sql.includes('LEFT JOIN'));
    expect(listQuery.sql).toContain('ft.status = $1');
    expect(listQuery.sql).toContain('ft.category = $2');
    expect(listQuery.params).toEqual(['open', 'bug', 100, 200]);
  });

  it('缺少 admin.feedback.view 权限 → 403 { code: 4030 }，不执行列表查询', async () => {
    const queries = mockList({ granted: false });
    const res = await request(buildApp()).get('/api/admin/feedback');

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ code: 4030, message: '缺少权限: admin.feedback.view' });
    expect(queries.some((q) => q.sql.includes('FROM feedback_tickets'))).toBe(false);
  });

  it('PERM_CATALOG 已登记 admin.feedback.view（operations / 非超管专属）', () => {
    const entry = PERM_CATALOG.find((p) => p.permKey === 'admin.feedback.view');
    expect(entry).toBeTruthy();
    expect(entry.name).toBe('查看用户反馈工单');
    expect(entry.category).toBe('operations');
    expect(Boolean(entry.superAdminOnly)).toBe(false);
  });
});
