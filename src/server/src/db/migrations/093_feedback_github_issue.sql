-- =============================================
-- 093: 反馈工单 → GitHub Issues 同步（T1，2026-12-30）
--
-- 范围：
--   1) feedback_tickets 新增 4 列：GitHub Issue 同步结果回写
--        github_issue_number INTEGER
--        github_issue_url    TEXT
--        github_sync_error   TEXT
--        github_synced_at    TIMESTAMPTZ
--   2) permissions 新增 admin.feedback.view，并授予 super_admin 与 admin
--      （内置 admin 角色升级前后都可读反馈工单列表）
-- 幂等：ADD COLUMN IF NOT EXISTS / ON CONFLICT DO NOTHING。
-- 依赖：079(feedback_tickets)、028(roles/permissions)、043(admin 权限目录)。
-- =============================================

ALTER TABLE feedback_tickets
  ADD COLUMN IF NOT EXISTS github_issue_number INTEGER;
ALTER TABLE feedback_tickets
  ADD COLUMN IF NOT EXISTS github_issue_url TEXT;
ALTER TABLE feedback_tickets
  ADD COLUMN IF NOT EXISTS github_sync_error TEXT;
ALTER TABLE feedback_tickets
  ADD COLUMN IF NOT EXISTS github_synced_at TIMESTAMPTZ;

-- 管理台反馈工单列表读权限（只读）
INSERT INTO permissions (perm_key, category, description) VALUES
  ('admin.feedback.view', 'admin', '查看用户反馈工单')
ON CONFLICT (perm_key) DO NOTHING;

-- super_admin 与 admin 均授予（参考 049 view 键授予写法）
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.perm_key = 'admin.feedback.view'
WHERE r.role_key IN ('super_admin', 'admin')
ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations (version, applied_at) VALUES ('093', NOW())
ON CONFLICT (version) DO NOTHING;
