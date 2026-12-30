-- 092（P2-5，2026-10-25 审计）：昵称唯一化
--
-- 背景：users.nickname 无唯一约束，而昵称是 /login 的三种登录标识之一——
-- 同名多账号会让密码登录的「选哪个用户」变得不确定（SELECT 无 ORDER BY），
-- 也让攻击者可以注册与受害者相同的昵称去干扰其登录。注册口已同步加查重拦截。
--
-- 口径：大小写不敏感（lower(nickname)）唯一；空昵称不参与唯一性（部分索引）。
--
-- up：
--   1) 先清洗存量重复：每组 lower(nickname) 重复中保留 created_at 最早一行，
--      其余重命名为 `原昵称_dup_6位随机`（不带时间戳——昵称列长有限，且与
--      identity-merge 的 `_merged` 后缀风格一致；重命名后可能仍撞（概率极低），
--      循环防御：再撞的行置空昵称（空昵称不参与唯一索引，安全网底）。
--   2) 建部分唯一索引。
--
-- down：删除索引。已重命名的昵称不回滚（无法可靠还原哪个是原始持有者）。

-- 1) 存量去重：重复组内保留最早注册的，其余改名
WITH ranked AS (
  SELECT id,
         nickname,
         ROW_NUMBER() OVER (
           PARTITION BY lower(nickname)
           ORDER BY created_at ASC, id ASC
         ) AS rn
  FROM users
  WHERE nickname <> ''
)
UPDATE users u
SET nickname = u.nickname || '_dup_' || substr(md5(u.id::text), 1, 6)
FROM ranked r
WHERE u.id = r.id AND r.rn > 1;

-- 防御网：改名后万一仍与既有昵称撞车（概率 ~16^-6），置空昵称让索引可建
UPDATE users u
SET nickname = ''
WHERE u.nickname <> ''
  AND EXISTS (
    SELECT 1 FROM users w
    WHERE lower(w.nickname) = lower(u.nickname) AND w.id <> u.id
      AND w.created_at < u.created_at
  );

-- 2) 大小写不敏感的部分唯一索引（空昵称豁免）
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_nickname_lower_unique
  ON users (lower(nickname))
  WHERE nickname <> '';

-- down（供 migrate-manager 回滚参考）：
-- DROP INDEX IF EXISTS idx_users_nickname_lower_unique;
-- （数据改名不回滚）
