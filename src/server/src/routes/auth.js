import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import pool from '../db/pool.js';
import config from '../config.js';
import { authenticateToken } from '../middleware/auth.js';
import { isValidPhone, isValidCode, sanitizeString } from '../validation/validator.js';
import { sendCodeLimiter, loginFailedLimiter, clearLoginFailed, strictLimiter, getRedisClient, createRateLimiter, authCodeIpLimiter, authCodeAccountLimiter } from '../middleware/rateLimiter.js';
import { blacklistJti, parseDurationToSeconds } from '../utils/redis-client.js';
import { issueRefreshToken } from '../utils/refreshToken.js';
import { encryptField, decryptField } from '../utils/encryption.js';
import { computeFieldHash } from '../utils/fieldHash.js';
import { EMAILS } from '../../../shared/domains.js';
import { sendVerificationCodeEmail } from '../utils/email.js';
// A4 短信：生产环境真实下发验证码，取代固定码 888888
import { sendVerificationCodeSms, generateCode } from '../utils/sms.js';
// 088 人机验证：发码前门控（默认未启用 ⇒ 零行为变化）
import { captchaGate } from '../utils/captcha.js';
import { logger } from '../utils/logger.js';
import { isFlagEnabled, requireFlag } from '../utils/featureFlags.js';
import { CHALLENGE_TOKEN_TYPE } from '../middleware/auth.js';

/** AF-04：注册总开关关闭时的统一响应（enable_signup=false → 注册 403，登录不受影响） */
const SIGNUP_DISABLED_MESSAGE = '注册已由管理员关闭，如有疑问请联系客服';
import { logAuditEvent, AUDIT_ACTIONS } from '../utils/audit.js';
// AN-12：管理员安全策略（force_2fa_for_admin 登录强制点）
import { shouldForceTwoFactorForAdmin, FORCE_2FA_MESSAGE } from '../utils/adminSecurity.js';
import { sendNotification, detectAndNotifyNewLogin } from '../ws/server.js';
import crypto from 'crypto';

/** 2FA 挑战令牌有效期（登录二次验证窗口） */
const CHALLENGE_TOKEN_TTL = '5m';

/**
 * 签发 2FA 挑战令牌：只证明「密码/验证码已过、动态码未过」。
 * authenticateToken 拒绝带 tokenType=2fa_challenge 的令牌，
 * 因此它不能当登录态用（改密码/改绑 2FA/读数据一律 401）。
 */
function issueTwoFactorChallengeToken(userId) {
  return jwt.sign(
    { userId, twoFactorChallenge: true, tokenType: CHALLENGE_TOKEN_TYPE },
    config.jwt.secret,
    { expiresIn: CHALLENGE_TOKEN_TTL }
  );
}

/** 找回密码的统一响应：不泄漏邮箱是否注册 */
const RESET_REQUEST_ACCEPTED_MESSAGE = 'If this account is registered, you will receive a reset code';

/**
 * 重置码是否允许回显（开发逃生口）：非生产 **且** 显式开启，缺一个都不回显。
 * 双重条件防止生产误开逃生口。
 */
function canExposeResetCode() {
  return process.env.NODE_ENV !== 'production' && process.env.AUTH_EXPOSE_RESET_CODE === 'true';
}

/** 6 位重置码（crypto 安全随机；码长受客户端 6 位输入校验约束，未提到 8 位） */
function generateResetCode() {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * 原子消费验证码：条件 UPDATE（code 匹配 + used=FALSE + 未过期，FOR UPDATE SKIP LOCKED）
 * 命中 RETURNING 才算校验通过——并发重放同一码时只有一个请求能消费成功。
 * @returns {Promise<{id: string}|null>}
 */
async function consumeVerificationCode(identifier, code) {
  const result = await pool.query(
    `UPDATE verification_codes SET used = TRUE
     WHERE id = (
       SELECT id FROM verification_codes
       WHERE phone = $1 AND code = $2 AND used = FALSE AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id`,
    [identifier, code]
  );
  return result.rows[0] || null;
}

/** 按行 id 原子消费（旧数据 phone 列为密文、需先解密定位时使用） */
async function consumeVerificationCodeById(id, code) {
  const result = await pool.query(
    `UPDATE verification_codes SET used = TRUE
     WHERE id = $1 AND code = $2 AND used = FALSE AND expires_at > NOW()
     RETURNING id`,
    [id, code]
  );
  return result.rows[0] || null;
}

// 哈希盐（用于 phone_hash / email_hash 计算，已参与存量数据派生，不可静默变更）。
// 2026-10-05：实现已抽到 utils/fieldHash.js —— 此前 auth.js 与 aiTools.js 各有一份**完全相同**
// 的实现（两份注释都写着"与 auth.js 保持一致"），任何一处漂了都会让一部分用户"查不到自己"
//（登录是按 `phone = $1 OR phone_hash = $2` 查的）。盐与 fail-fast 口径见该文件。

const router = Router();

// 辅助函数：创建会话并生成JWT（导出供 device.js 配对兑换复用，保证 token 结构一致）
export async function createSessionAndGenerateToken(user, req) {
  // 创建会话记录
  const sessionId = uuidv4();
  const deviceName = req.body.deviceName || 'Unknown Device';
  const deviceType = req.body.deviceType || 'browser';
  const platform = req.body.platform || 'unknown';
  const ipAddress = req.ip || req.connection.remoteAddress;
  const userAgent = req.get('User-Agent') || '';

  await pool.query(
    `INSERT INTO user_sessions (id, user_id, device_name, device_type, platform, ip_address, user_agent, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)`,
    [sessionId, user.id, deviceName, deviceType, platform, ipAddress, userAgent]
  );

  // Generate JWT（包含session_id 和 jti）
  const token = jwt.sign(
    { userId: user.id, phone: user.phone, email: user.email, sessionId: sessionId, jti: sessionId },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );

  // 签发旋转式 refresh token（默认 30 天），移动端/桌面端借此获得长期会话
  const refreshToken = await issueRefreshToken(user.id, sessionId);

  return { token, sessionId, refreshToken };
}

/**
 * 身份合并：登录成功后，检查是否存在同一人的重复账号（相同 email 或 nickname），
 * 将重复账号的剪贴板数据合并到当前 canonical 用户，并标记旧账号为已合并。
 *
 * ⚠️ 默认停用：匹配依据是用户可自由设置的 nickname 与**未验证**的 email，
 * 攻击者把自己账号的昵称/邮箱改成受害者的，登录即可把受害者的 clipboard_items
 * 整体搬进自己账号（跨用户数据窃取）。users 表没有 email_verified / 手机验证态，
 * 因此不存在可安全成立的强标识；需要重新启用时必须先把匹配依据换成已验证凭证。
 * 逃生口：IDENTITY_MERGE_ENABLED=true（仅用于迁移演练，勿在生产开启）。
 *
 * @param {string} canonicalUserId - 当前认证成功的用户 ID
 * @param {object} canonicalUser - 当前用户的完整行（含 phone/email/nickname）
 * @returns {{mergedCount: number, movedClips: number}} 合并统计
 */
async function mergeDuplicateAccounts(canonicalUserId, canonicalUser) {
  if (process.env.IDENTITY_MERGE_ENABLED !== 'true') {
    return { mergedCount: 0, movedClips: 0, skipped: true };
  }

  const duplicates = [];
  const canonicalEmail = (canonicalUser.email || '').toLowerCase().trim();
  const canonicalNickname = (canonicalUser.nickname || '').trim();

  // 查找 email 相同但 id 不同的其他账号
  if (canonicalEmail && canonicalEmail !== '') {
    const dupByEmail = await pool.query(
      `SELECT id, phone, email, nickname FROM users WHERE email ILIKE $1 AND id != $2 AND merged_into IS NULL`,
      [canonicalEmail, canonicalUserId]
    );
    duplicates.push(...dupByEmail.rows);
  }

  // 查找 nickname 相同但 id 不同的其他账号（忽略空昵称）
  if (canonicalNickname && canonicalNickname !== '') {
    const dupByNick = await pool.query(
      `SELECT id, phone, email, nickname FROM users WHERE nickname ILIKE $1 AND id != $2 AND merged_into IS NULL`,
      [canonicalNickname, canonicalUserId]
    );
    for (const row of dupByNick.rows) {
      // 避免重复（email 已匹配到的不再加）
      if (!duplicates.some(d => d.id === row.id)) {
        duplicates.push(row);
      }
    }
  }

  if (duplicates.length === 0) return { mergedCount: 0, movedClips: 0 };

  let totalMovedClips = 0;
  for (const dup of duplicates) {
    // 1. 迁移剪贴板数据到 canonical 用户
    const moveResult = await pool.query(
      `UPDATE clipboard_items SET user_id = $1 WHERE user_id = $2`,
      [canonicalUserId, dup.id]
    );
    totalMovedClips += parseInt(moveResult.rowCount, 10) || 0;

    // 2. 迁移订阅信息（如果 canonical 没有订阅，dup 有）
    if (dup.id) {
      const subResult = await pool.query(
        `SELECT id FROM user_subscriptions WHERE user_id = $1 AND status = 'active'`,
        [dup.id]
      );
      if (subResult.rows.length > 0) {
        const hasCanonicalSub = await pool.query(
          `SELECT id FROM user_subscriptions WHERE user_id = $1 AND status = 'active'`,
          [canonicalUserId]
        );
        if (hasCanonicalSub.rows.length === 0) {
          await pool.query(
            `UPDATE user_subscriptions SET user_id = $1 WHERE user_id = $2`,
            [canonicalUserId, dup.id]
          );
        }
      }
    }

    // 3. 标记旧账号为已合并（保留记录但不影响查询）
    await pool.query(
      `UPDATE users SET merged_into = $1, phone = CASE WHEN phone IS NOT NULL THEN phone || '_merged' ELSE NULL END, email = NULL, nickname = nickname || '_merged' WHERE id = $2`,
      [canonicalUserId, dup.id]
    );

    logger.warn('[IdentityMerge] account merged (IDENTITY_MERGE_ENABLED)', {
      canonicalUserId,
      mergedUserId: dup.id,
      movedClips: totalMovedClips,
    });

    await logAuditEvent({
      userId: canonicalUserId,
      action: 'account_merge',
      resourceType: 'user',
      resourceId: dup.id,
      status: 'success',
      details: {
        canonicalUserId,
        mergedUserId: dup.id,
        movedClips: totalMovedClips,
        matchedBy: dup.email ? 'email' : 'nickname',
      },
    }).catch(() => {});
  }

  return { mergedCount: duplicates.length, movedClips: totalMovedClips };
}

// 发送验证码（手机）
// A4：固定码 888888 已移除——生产环境任何人输 888888 可登录任意手机号。
// 与 auth-verify.js 的 /send-code 保持一致行为：生产环境随机码 + 真实短信下发，
// 未配置短信返回 503 而非静默降级为固定码。
router.post('/send-code', sendCodeLimiter, captchaGate, async (req, res) => {
  try {
    const { phone } = req.body;

    // 验证手机号格式
    if (!phone) {
      return res.status(400).json({ error: 'Phone number is required' });
    }

    if (!isValidPhone(phone)) {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }

    // 清理输入
    const cleanPhone = sanitizeString(phone);
    const isProd = process.env.NODE_ENV === 'production';
    const code = isProd ? generateCode() : '888888';
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    if (isProd) {
      const sent = await sendVerificationCodeSms(cleanPhone, code);
      if (!sent.ok) {
        logger.error('[send-code] 短信下发失败，拒绝发送验证码', {
          phone: cleanPhone,
          reason: sent.reason,
        });
        return res.status(503).json({
          error: '短信服务暂不可用，请稍后重试或联系客服',
          reason: sent.reason,
        });
      }
    } else {
      logger.debug(`[MVP] Verification code for ${cleanPhone}: ${code}`);
    }

    await pool.query(
      `INSERT INTO verification_codes (phone, code, expires_at)
       VALUES ($1, $2, $3)`,
      [cleanPhone, code, expiresAt.toISOString()]
    );

    res.json({
      message: 'Verification code sent',
      devCode: isProd ? undefined : code,
    });
  } catch (err) {
    logger.error('Send code error:', { error: err.message });
    res.status(500).json({ error: 'Failed to send verification code' });
  }
});

// 发送邮箱验证码（P2-1，2026-10-25 审计：补 captchaGate——短信口有门控，邮箱口此前裸奔）
router.post('/send-email-code', sendCodeLimiter, captchaGate, async (req, res) => {
  try {
    const { email } = req.body;

    // 验证邮箱格式
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    // 清理输入
    const cleanEmail = sanitizeString(email.toLowerCase());

    // A4 同批修正：原实现**生产环境也用固定码 888888 且从不发邮件**——
    // 任何邮箱输 888888 即可登录，且用户永远收不到真实验证码。
    // 现对齐 auth-verify.js 的 /send-email-code：生产随机码 + 真实邮件下发。
    const code = process.env.NODE_ENV === 'production'
      ? generateCode()
      : '888888';
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    if (process.env.NODE_ENV === 'production') {
      await sendVerificationCodeEmail(cleanEmail, code, 'login');
    } else {
      logger.debug(`[MVP] Email verification code for ${cleanEmail}: ${code}`);
    }

    // 存储验证码（使用 phone 字段存储 email，因为表结构复用）
    await pool.query(
      `INSERT INTO verification_codes (phone, code, expires_at)
       VALUES ($1, $2, $3)`,
      [cleanEmail, code, expiresAt.toISOString()]
    );

    res.json({
      message: 'Email verification code sent',
      devCode: process.env.NODE_ENV === 'production' ? undefined : code,
    });
  } catch (err) {
    logger.error('Send email code error:', { error: err.message });
    res.status(500).json({ error: 'Failed to send email verification code' });
  }
});

// 验证码登录（手机）
router.post('/verify-code', loginFailedLimiter, async (req, res) => {
  try {
    const { phone, code } = req.body;

    // 验证输入
    if (!phone || !code) {
      return res.status(400).json({ error: 'Phone number and verification code are required' });
    }

    if (!isValidPhone(phone)) {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }

    if (!isValidCode(code)) {
      return res.status(400).json({ error: 'Invalid verification code format' });
    }

    // 清理输入
    const cleanPhone = sanitizeString(phone);
    const cleanCode = sanitizeString(code);

    const consumedCode = await consumeVerificationCode(cleanPhone, cleanCode);

    if (!consumedCode) {
      // ========= P1-4: 审计日志（登录失败 - 手机验证码错误）=========
      await logAuditEvent({
        action: AUDIT_ACTIONS.LOGIN_FAILED,
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.get('User-Agent') || '',
        status: 'failure',
        errorMessage: 'Invalid or expired verification code',
        details: { phone: cleanPhone },
      }).catch(() => {});
      
      return res.status(401).json({ error: 'Invalid or expired verification code' });
    }

    // 清除登录失败记录
    clearLoginFailed(cleanPhone);

    // Find or create user
    // 先尝试明文查询
    let userResult = await pool.query(
      'SELECT id, phone, email, nickname, avatar_url, phone_encrypted, email_encrypted, two_factor_enabled, registration_status, is_active FROM users WHERE phone = $1',
      [cleanPhone]
    );

    // 如果明文查询失败，通过 phone_hash 查询（O(1)，不加载全表）
    if (userResult.rows.length === 0) {
      const phoneHash = computeFieldHash(cleanPhone);
      if (phoneHash) {
        userResult = await pool.query(
          'SELECT id, phone, email, nickname, avatar_url, phone_encrypted, email_encrypted, registration_status, is_active FROM users WHERE phone_hash = $1',
          [phoneHash]
        );
      }
      // 若哈希查询仍失败（可能旧数据无哈希），才降级到逐行解密（仅限极少数情况）
      if (userResult.rows.length === 0 && phoneHash) {
        // 降级：仅查询有 phone_encrypted 但未计算哈希的用户（应该是 0 或极少数）
        const fallbackUsers = await pool.query(
          'SELECT id, phone, email, nickname, avatar_url, phone_encrypted, email_encrypted FROM users WHERE phone_encrypted IS NOT NULL AND phone_hash IS NULL LIMIT 50'
        );
        for (const user of fallbackUsers.rows) {
          if (user.phone_encrypted) {
            try {
              const decryptedPhone = decryptField(user.phone_encrypted);
              if (decryptedPhone === cleanPhone) {
                userResult = { rows: [user] };
                // 顺便更新哈希值，避免下次再降级
                const hash = computeFieldHash(cleanPhone);
                if (hash) {
                  await pool.query('UPDATE users SET phone_hash = $1 WHERE id = $2', [hash, user.id]);
                }
                break;
              }
            } catch (err) {
              // 解密失败，跳过
            }
          }
        }
      }
    }

    // Check if new registration (ToS acceptance required)
    const isNewUser = userResult.rows.length === 0;
    const { accept_tos, accept_privacy, marketing_consent, birth_date } = req.body;

    if (isNewUser) {
      // AF-04：注册总开关（与 signup_waitlist 正交：关闭 > 审核 > 开放）
      if (!(await isFlagEnabled('enable_signup'))) {
        return res.status(403).json({ error: SIGNUP_DISABLED_MESSAGE, flagDisabled: 'enable_signup' });
      }
      // New user registration - require ToS and privacy acceptance
      if (!accept_tos || !accept_privacy) {
        return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy to register' });
      }

      // Age verification (COPPA compliance)
      if (birth_date) {
        const birthDate = new Date(birth_date);
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const monthDiff = today.getMonth() - birthDate.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
          age--;
        }

        if (age < 13) {
          return res.status(403).json({ error: 'Users under 13 are not permitted to use this service per COPPA regulations' });
        }
      }
    }

    if (userResult.rows.length === 0) {
      // 加密手机号
      const phoneEncrypted = encryptField(cleanPhone);
      const phoneHash = computeFieldHash(cleanPhone);

      // signup_waitlist 开关开启期间：新注册进入待审核（不发会话与令牌，待管理员审批）
      const waitlistMode = await isFlagEnabled('signup_waitlist', false);

      userResult = await pool.query(
        `INSERT INTO users (phone, phone_encrypted, phone_hash, tos_accepted_at, privacy_accepted_at, marketing_consent, birth_date, age_verified, registration_status)
         VALUES ($1, $2, $3, NOW(), NOW(), $4, $5, $6, $7)
         RETURNING id, phone, email, nickname, avatar_url`,
        [cleanPhone, phoneEncrypted, phoneHash, marketing_consent || false, birth_date || null, birth_date ? true : false, waitlistMode ? 'waitlist' : 'approved']
      );

      if (waitlistMode) {
        return res.json({
          pendingReview: true,
          message: '注册成功，账号待管理员审核通过后即可登录',
        });
      }
    }

    const user = userResult.rows[0];

    // 停用账号拦截（管理员停用 is_active=false：登录不发会话与令牌）
    if (user.is_active === false) {
      return res.status(403).json({
        error: '账号已被管理员停用，如有疑问请联系客服',
        deactivated: true,
      });
    }

    // 等待名单账号拦截（signup_waitlist 开关期间注册，待管理员审核）
    if (user.registration_status === 'waitlist') {
      return res.status(403).json({
        error: '账号待管理员审核，通过后即可登录',
        pendingReview: true,
      });
    }

    // 身份合并：手机号注册/登录时，检查是否有同 email/nickname 的重复账号需合并
    await mergeDuplicateAccounts(user.id, user).catch((err) => {
      logger.error('[IdentityMerge] verify-code failed:', { error: err.message });
    });

    // 创建会话并生成JWT
    await detectAndNotifyNewLogin(user.id, {
      deviceName: req.body.deviceName,
      platform: req.body.platform,
      ip: req.ip || req.connection.remoteAddress,
    });

    // 两步验证：启用则下发挑战令牌，不签发正式会话
    if (user.two_factor_enabled) {
      return res.json({ twoFactorRequired: true, challengeToken: issueTwoFactorChallengeToken(user.id) });
    }

    // AN-12：强制管理员两步验证（force_2fa_for_admin）——管理角色未绑定 2FA 时拦截登录
    if (await shouldForceTwoFactorForAdmin(user)) {
      return res.status(403).json({ error: FORCE_2FA_MESSAGE, forceTwoFactorSetup: true });
    }

    const { token, refreshToken } = await createSessionAndGenerateToken(user, req);

    // ========= P1-4: 审计日志（登录成功）=========
    await logAuditEvent({
      userId: user.id,
      action: AUDIT_ACTIONS.LOGIN,
      ipAddress: req.ip || req.connection.remoteAddress,
      userAgent: req.get('User-Agent') || '',
      status: 'success',
      details: { phone: cleanPhone, isNewUser: userResult.rows.length === 0 },
    });

    // 解密敏感字段


    const phoneDecrypted = decryptField(user.phone_encrypted) || user.phone;


    const emailDecrypted = decryptField(user.email_encrypted) || user.email;


    


    res.json({


      token,
      refreshToken,
      user: {
        id: user.id,
        phone: phoneDecrypted,
        email: emailDecrypted,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
        tosAcceptedAt: user.tos_accepted_at,
        privacyAcceptedAt: user.privacy_accepted_at,
        marketingConsent: user.marketing_consent,
      },
    });
  } catch (err) {
    logger.error('Verify code error:', { error: err.message });
    res.status(500).json({ error: 'Login failed' });
  }
});

// 邮箱验证码登录/注册
router.post('/verify-email-code', loginFailedLimiter, async (req, res) => {
  try {
    const { email, code } = req.body;

    // 验证输入
    if (!email || !code) {
      return res.status(400).json({ error: 'Email and verification code are required' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    if (!isValidCode(code)) {
      return res.status(400).json({ error: 'Invalid verification code format' });
    }

    // 清理输入
    const cleanEmail = sanitizeString(email.toLowerCase());
    const cleanCode = sanitizeString(code);

    // 验证验证码（phone字段存储了邮箱）
    // 先尝试明文查询
    let consumedCode = await consumeVerificationCode(cleanEmail, cleanCode);

    // 如果明文查询失败，尝试解密查询（旧数据 phone 列为密文）
    if (!consumedCode) {
      const allCodes = await pool.query(
        'SELECT id, phone FROM verification_codes WHERE expires_at > NOW() AND used = FALSE'
      );
      
      for (const row of allCodes.rows) {
        if (row.phone && row.phone.includes(':')) {  // 可能是加密的
          try {
            const decryptedPhone = decryptField(row.phone);
            if (decryptedPhone === cleanEmail) {
              // 定位到行后仍须校验 code + used，不能只凭邮箱匹配放行
              consumedCode = await consumeVerificationCodeById(row.id, cleanCode);
              if (consumedCode) break;
            }
          } catch (err) {
            // 解密失败，跳过
          }
        }
      }
    }

    if (!consumedCode) {
      // ========= P1-4: 审计日志（登录失败 - 邮箱验证码错误）=========
      await logAuditEvent({
        action: AUDIT_ACTIONS.LOGIN_FAILED,
        ipAddress: req.ip || req.connection.remoteAddress,
        userAgent: req.get('User-Agent') || '',
        status: 'failure',
        errorMessage: 'Invalid or expired email verification code',
        details: { email: cleanEmail },
      }).catch(() => {});
      
      return res.status(401).json({ error: 'Invalid or expired verification code' });
    }

    // 清除登录失败记录（P2-2，2026-10-25 审计：对齐 /verify-code——此前漏调导致
    // 邮箱验证码用户 15 分钟登录 5 次即被 loginFailedLimiter 锁定，成功也计数）
    clearLoginFailed(cleanEmail);

    // ===== 查找或创建用户（身份关联：先按 email/email_hash 查已有账号）=====
    let userResult = await pool.query(
      'SELECT id, phone, email, nickname, avatar_url, phone_encrypted, email_encrypted, two_factor_enabled, registration_status, is_active FROM users WHERE email = $1',
      [cleanEmail]
    );

    // 若明文未命中，尝试 email_hash (O(1))
    if (userResult.rows.length === 0) {
      const emailHash = computeFieldHash(cleanEmail);
      if (emailHash) {
        userResult = await pool.query(
          'SELECT id, phone, email, nickname, avatar_url, phone_encrypted, email_encrypted, registration_status, is_active FROM users WHERE email_hash = $1',
          [emailHash]
        );
      }
    }

    // Check if new registration (ToS acceptance required)
    const isNewUser = userResult.rows.length === 0;
    const { accept_tos, accept_privacy, marketing_consent, birth_date } = req.body;

    if (isNewUser) {
      // AF-04：注册总开关（与 signup_waitlist 正交：关闭 > 审核 > 开放）
      if (!(await isFlagEnabled('enable_signup'))) {
        return res.status(403).json({ error: SIGNUP_DISABLED_MESSAGE, flagDisabled: 'enable_signup' });
      }
      // New user registration - require ToS and privacy acceptance
      if (!accept_tos || !accept_privacy) {
        return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy to register' });
      }

      // Age verification (COPPA compliance)
      if (birth_date) {
        const birthDate = new Date(birth_date);
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const monthDiff = today.getMonth() - birthDate.getMonth();
        if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
          age--;
        }

        if (age < 13) {
          return res.status(403).json({ error: 'Users under 13 are permitted to use this service per COPPA regulations' });
        }
      }
    }

    if (userResult.rows.length === 0) {
      // 新用户：创建邮箱-only 账号（phone 允许为 NULL）
      const emailEncrypted = encryptField(cleanEmail);
      const emailHash2 = computeFieldHash(cleanEmail);

      // signup_waitlist 开关开启期间：新注册进入待审核（不发会话与令牌，待管理员审批）
      const waitlistMode = await isFlagEnabled('signup_waitlist', false);

      userResult = await pool.query(
        `INSERT INTO users (email, email_encrypted, email_hash, tos_accepted_at, privacy_accepted_at, marketing_consent, birth_date, age_verified, registration_status)
         VALUES ($1, $2, $3, NOW(), NOW(), $4, $5, $6, $7)
         RETURNING id, phone, email, nickname, avatar_url`,
        [cleanEmail, emailEncrypted, emailHash2, marketing_consent || false, birth_date || null, birth_date ? true : false, waitlistMode ? 'waitlist' : 'approved']
      );

      if (waitlistMode) {
        return res.json({
          pendingReview: true,
          message: '注册成功，账号待管理员审核通过后即可登录',
        });
      }
    }

    const user = userResult.rows[0];

    // 停用账号拦截（管理员停用 is_active=false：登录不发会话与令牌）
    if (user.is_active === false) {
      return res.status(403).json({
        error: '账号已被管理员停用，如有疑问请联系客服',
        deactivated: true,
      });
    }

    // 等待名单账号拦截（signup_waitlist 开关期间注册，待管理员审核）
    if (user.registration_status === 'waitlist') {
      return res.status(403).json({
        error: '账号待管理员审核，通过后即可登录',
        pendingReview: true,
      });
    }

    // 身份合并：邮箱注册/登录时，检查是否有同 email/nickname 的重复账号需合并
    await mergeDuplicateAccounts(user.id, user).catch((err) => {
      logger.error('[IdentityMerge] verify-email-code failed:', { error: err.message });
    });

    await detectAndNotifyNewLogin(user.id, {
      deviceName: req.body.deviceName,
      platform: req.body.platform,
      ip: req.ip || req.connection.remoteAddress,
    });

    // AN-12：强制管理员两步验证（force_2fa_for_admin）——管理角色未绑定 2FA 时拦截登录
    if (await shouldForceTwoFactorForAdmin(user)) {
      return res.status(403).json({ error: FORCE_2FA_MESSAGE, forceTwoFactorSetup: true });
    }

    // 创建会话并生成JWT
    const { token, refreshToken } = await createSessionAndGenerateToken(user, req);

    // 解密敏感字段


    const phoneDecrypted = decryptField(user.phone_encrypted) || user.phone;


    const emailDecrypted = decryptField(user.email_encrypted) || user.email;


    


    res.json({


      token,
      refreshToken,
      user: {
        id: user.id,
        phone: phoneDecrypted,
        email: emailDecrypted,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
        tosAcceptedAt: user.tos_accepted_at,
        privacyAcceptedAt: user.privacy_accepted_at,
        marketingConsent: user.marketing_consent,
      },
    });
  } catch (err) {
    logger.error('Verify email code error:', { error: err.message });
    res.status(500).json({ error: 'Email login failed' });
  }
});

// 接受服务条款（现有用户）
router.post('/accept-tos', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { accept_tos, accept_privacy, marketing_consent } = req.body;

    if (!accept_tos || !accept_privacy) {
      return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy' });
    }

    const result = await pool.query(
      `UPDATE users 
       SET tos_accepted_at = NOW(), 
           privacy_accepted_at = NOW(),
           marketing_consent = $2
       WHERE id = $1
       RETURNING tos_accepted_at, privacy_accepted_at, marketing_consent`,
      [userId, marketing_consent || false]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      message: 'Terms of Service and Privacy Policy accepted',
      tosAcceptedAt: result.rows[0].tos_accepted_at,
      privacyAcceptedAt: result.rows[0].privacy_accepted_at,
      marketingConsent: result.rows[0].marketing_consent,
    });
  } catch (err) {
    logger.error('Accept ToS error:', { error: err.message });
    res.status(500).json({ error: 'Failed to accept Terms of Service' });
  }
});

// 忘记密码（发送重置验证码 — 邮件/控制台）
router.post('/forgot-password', sendCodeLimiter, async (req, res) => {
  try {
    const { email } = req.body;

    if (!email || !email.trim()) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    const cleanEmail = sanitizeString(email.trim().toLowerCase());

    // 检查用户是否存在（防止枚举攻击）
    const userResult = await pool.query(
      `SELECT id, nickname FROM users WHERE email = $1 OR email_hash = $2`,
      [cleanEmail, computeFieldHash(cleanEmail)]
    );

    // 即使用户不存在也返回成功（防止邮箱枚举攻击）
    if (userResult.rows.length === 0) {
      logger.debug(`[Password Reset] Email ${cleanEmail} not found, returning success to prevent enumeration`);
      return res.json({ message: RESET_REQUEST_ACCEPTED_MESSAGE });
    }

    // 生成随机6位验证码（crypto 安全随机，非 Math.random）
    const resetCode = generateResetCode();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // 存储验证码
    await pool.query(
      `INSERT INTO verification_codes (phone, code, expires_at)
       VALUES ($1, $2, $3)`,
      [cleanEmail, resetCode, expiresAt.toISOString()]
    );

    // 尝试发送邮件（SMTP 已配置则真发；未配置/失败一律不回显重置码，只在服务端告警）
    let delivered = false;
    try {
      const emailResult = await sendVerificationCodeEmail(cleanEmail, resetCode, 'reset');
      delivered = Boolean(emailResult?.success) && !emailResult.fallback;
      if (!delivered) {
        logger.error('[Password Reset] SMTP 未配置或发送失败，重置邮件未送达——密码重置功能当前不可用，请配置 email_channels/smtp_*', {
          email: cleanEmail,
          fallback: Boolean(emailResult?.fallback),
          reason: emailResult?.error || 'smtp_not_configured',
        });
      }
    } catch (emailErr) {
      logger.error('[Password Reset] 邮件发送异常，重置邮件未送达——密码重置功能当前不可用', {
        email: cleanEmail,
        error: emailErr.message,
      });
    }

    if (delivered) {
      logger.info(`[Password Reset] Email sent to ${cleanEmail}`);
    } else if (canExposeResetCode()) {
      // 双重条件（非生产 + AUTH_EXPOSE_RESET_CODE=true）才回显，防止生产误开逃生口
      logger.warn(`[Password Reset] dev escape hatch enabled, reset code for ${cleanEmail}: ${resetCode}`);
      return res.json({ message: RESET_REQUEST_ACCEPTED_MESSAGE, code: resetCode, expiresIn: 600 });
    }

    // 账号是否存在、邮件是否送达，响应完全一致（防枚举 + 不泄漏重置码）
    res.json({ message: RESET_REQUEST_ACCEPTED_MESSAGE });
  } catch (err) {
    logger.error('Forgot password error:', { error: err.message });
    res.status(500).json({ error: 'Failed to process forgot password request' });
  }
});

// 重置密码（支持邮箱和手机号）
router.post('/reset-password', authCodeIpLimiter, authCodeAccountLimiter, async (req, res) => {
  try {
    const { email, phone, code, newPassword } = req.body;

    // 验证输入
    if (!code || !newPassword) {
      return res.status(400).json({ error: 'Verification code and new password are required' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long' });
    }

    const cleanCode = sanitizeString(code);

    // 确定标识符（邮箱或手机号）
    let identifier;
    if (email && email.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        return res.status(400).json({ error: 'Invalid email format' });
      }
      identifier = sanitizeString(email.trim().toLowerCase());
    } else if (phone && phone.trim()) {
      if (!isValidPhone(phone.trim())) {
        return res.status(400).json({ error: 'Invalid phone number format' });
      }
      identifier = sanitizeString(phone.trim());
    } else {
      return res.status(400).json({ error: 'Email or phone number is required' });
    }

    // 验证并原子消费重置码（used=FALSE + 未过期，条件 UPDATE 防并发重放）
    const consumedCode = await consumeVerificationCode(identifier, cleanCode);

    if (!consumedCode) {
      return res.status(401).json({ error: 'Invalid or expired reset code' });
    }

    // 哈希新密码
    const passwordHash = await bcrypt.hash(newPassword, 12);

    // 查找用户（尝试 email → phone → phone_hash）
    let userResult = await pool.query(
      'SELECT id FROM users WHERE email = $1 OR phone = $1',
      [identifier]
    );
    if (userResult.rows.length === 0) {
      const identifierHash = computeFieldHash(identifier);
      if (identifierHash) {
        userResult = await pool.query(
          'SELECT id FROM users WHERE phone_hash = $1 OR email_hash = $1',
          [identifierHash]
        );
      }
    }

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found. Please verify your account first.' });
    }

    // 更新用户密码
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
      [passwordHash, userResult.rows[0].id]
    );

    logger.info(`[Password Reset] Password reset successfully for ${identifier}`);

    res.json({ message: 'Password reset successfully. Please log in with your new password.' });
  } catch (err) {
    logger.error('Reset password error:', { error: err.message });
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// ===== 注册（完整流程：验证码 + 密码 + 可选昵称/邮箱）=====
router.post('/register', sendCodeLimiter, requireFlag('enable_signup', SIGNUP_DISABLED_MESSAGE), async (req, res) => {
  try {
    const { phone, code, nickname, email, password, accept_tos, accept_privacy } = req.body;

    // === 输入验证 ===
    if (!phone || !code || !password) {
      return res.status(400).json({ error: 'Phone number, verification code, and password are required' });
    }
    if (!isValidPhone(phone)) {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }
    if (!isValidCode(code)) {
      return res.status(400).json({ error: 'Invalid verification code format' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }

    // 邮箱格式校验（如果提供）
    let cleanEmail = null;
    if (email && email.trim()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        return res.status(400).json({ error: 'Invalid email format' });
      }
      cleanEmail = sanitizeString(email.trim().toLowerCase());
    }

    // 昵称清理
    const cleanNickname = (nickname && nickname.trim()) ? sanitizeString(nickname.trim()) : '';

    // ToS / 隐私政策必须同意
    if (!accept_tos || !accept_privacy) {
      return res.status(400).json({ error: 'You must accept the Terms of Service and Privacy Policy to register' });
    }

    const cleanPhone = sanitizeString(phone);
    const cleanCode = sanitizeString(code);

    // === 查重：手机号是否已注册 ===
    const existingPhone = await pool.query(
      'SELECT id FROM users WHERE phone = $1 OR phone_hash = $2',
      [cleanPhone, computeFieldHash(cleanPhone)]
    );
    if (existingPhone.rows.length > 0) {
      return res.status(409).json({ error: 'This phone number is already registered' });
    }

    // === 查重：邮箱是否已使用（如果提供了邮箱）===
    if (cleanEmail) {
      const existingEmail = await pool.query(
        "SELECT id FROM users WHERE email = $1 OR email_hash = $2",
        [cleanEmail, computeFieldHash(cleanEmail)]
      );
      if (existingEmail.rows.length > 0) {
        return res.status(409).json({ error: 'This email is already in use' });
      }
    }

    // === 查重：昵称是否已占用（P2-5，2026-10-25 审计：昵称是登录标识之一，
    //     同名多账号会让 /login 昵称路径选人不确定；迁移 092 建唯一索引，注册口同步拦截）===
    if (cleanNickname) {
      const existingNickname = await pool.query(
        'SELECT id FROM users WHERE lower(nickname) = lower($1)',
        [cleanNickname]
      );
      if (existingNickname.rows.length > 0) {
        return res.status(409).json({ error: 'This nickname is already taken' });
      }
    }

    // === 验证验证码 ===
    const codeResult = await pool.query(
      `SELECT id FROM verification_codes
       WHERE phone = $1 AND code = $2 AND expires_at > NOW() AND used = FALSE
       ORDER BY created_at DESC LIMIT 1`,
      [cleanPhone, cleanCode]
    );
    if (codeResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired verification code' });
    }

    // 标记验证码已用
    await pool.query('UPDATE verification_codes SET used = TRUE WHERE id = $1', [codeResult.rows[0].id]);

    // === 加密 & 哈希 ===
    const phoneEncrypted = encryptField(cleanPhone);
    const phoneHash = computeFieldHash(cleanPhone);
    const emailEncrypted = cleanEmail ? encryptField(cleanEmail) : null;
    const emailHash = cleanEmail ? computeFieldHash(cleanEmail) : null;
    const passwordHash = await bcrypt.hash(password, 12);

    // === 创建用户（signup_waitlist 开关开启期间进入待审核，不发会话与令牌）===
    const waitlistMode = await isFlagEnabled('signup_waitlist', false);
    const userResult = await pool.query(
      `INSERT INTO users (
        phone, phone_encrypted, phone_hash,
        email, email_encrypted, email_hash,
        nickname, password_hash,
        tos_accepted_at, privacy_accepted_at,
        subscription_status, is_active, registration_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW(), 'free', TRUE, $9)
      RETURNING id, phone, email, nickname, avatar_url`,
      [
        cleanPhone, phoneEncrypted, phoneHash,
        cleanEmail, emailEncrypted, emailHash,
        cleanNickname || '', passwordHash,
        waitlistMode ? 'waitlist' : 'approved'
      ]
    );

    const user = userResult.rows[0];

    // 审计日志
    await logAuditEvent({
      userId: user.id,
      action: AUDIT_ACTIONS.LOGIN, // 注册即视为首次登录
      ipAddress: req.ip || req.connection.remoteAddress,
      userAgent: req.get('User-Agent') || '',
      status: 'success',
      details: { phone: cleanPhone, isNewUser: true, registrationStatus: waitlistMode ? 'waitlist' : 'approved' },
    }).catch(() => {});

    if (waitlistMode) {
      return res.json({
        pendingReview: true,
        message: '注册成功，账号待管理员审核通过后即可登录',
      });
    }

    // 创建会话 + JWT
    const { token, refreshToken } = await createSessionAndGenerateToken(user, req);

    res.json({
      token,
      user: {
        id: user.id,
        phone: decryptField(user.phone_encrypted) || user.phone,
        email: user.email ? (decryptField(user.email_encrypted) || user.email) : '',
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
      },
    });
  } catch (err) {
    logger.error('Register error:', { error: err.message, stack: err.stack });

    // 处理 UNIQUE constraint violation (竞态条件下的重复注册)
    if (err.code === '23505') {
      return res.status(409).json({ error: 'This phone number or email is already registered' });
    }
    res.status(500).json({ error: 'Registration failed. Please try again later.' });
  }
});

// ===== 设置密码（用于通过 verify-code 登录的新用户，需验证码证明所有权）=====
// 未认证即可改密码，与 /reset-password 同口径限流，防验证码爆破
router.post('/set-password', authCodeIpLimiter, authCodeAccountLimiter, async (req, res) => {
  try {
    const { phone, code, password } = req.body;

    // 必须提供验证码，防止未授权修改他人密码
    if (!phone || !code || !password) {
      return res.status(400).json({ error: 'Phone number, verification code, and password are required' });
    }
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }
    if (!isValidPhone(phone)) {
      return res.status(400).json({ error: 'Invalid phone number format' });
    }

    const cleanPhone = sanitizeString(phone);
    const cleanCode = sanitizeString(code);

    // === 验证验证码（证明手机号所有权）：原子消费，一次性使用 ===
    const consumedCode = await consumeVerificationCode(cleanPhone, cleanCode);
    if (!consumedCode) {
      return res.status(401).json({ error: 'Invalid or expired verification code. Please request a new one.' });
    }

    // 查找用户
    let userResult = await pool.query(
      'SELECT id, phone, email, nickname, avatar_url FROM users WHERE phone = $1',
      [cleanPhone]
    );
    if (userResult.rows.length === 0) {
      const phoneHash = computeFieldHash(cleanPhone);
      if (phoneHash) {
        userResult = await pool.query(
          'SELECT id, phone, email, nickname, avatar_url FROM users WHERE phone_hash = $1',
          [phoneHash]
        );
      }
    }
    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found. Please verify your phone number first.' });
    }

    const user = userResult.rows[0];

    // 哈希密码并更新
    const passwordHash = await bcrypt.hash(password, 12);
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
      [passwordHash, user.id]
    );

    logger.info(`[SetPassword] Password set for user ${user.id}`);

    // 创建会话 + JWT（设置完密码后自动登录）
    await detectAndNotifyNewLogin(user.id, {
      deviceName: req.body.deviceName,
      platform: req.body.platform,
      ip: req.ip || req.connection.remoteAddress,
    });

    const { token, refreshToken } = await createSessionAndGenerateToken(user, req);

    res.json({
      token,
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email || '',
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
      },
    });
  } catch (err) {
    logger.error('Set password error:', { error: err.message });
    res.status(500).json({ error: 'Failed to set password. Please try again later.' });
  }
});

// 密码登录（支持手机号、邮箱、昵称）
router.post('/login', loginFailedLimiter, async (req, res) => {
  try {
    const { phone, email, account, password } = req.body;

    // 验证输入：必须提供密码
    if (!password) {
      return res.status(400).json({ error: 'Password is required' });
    }

    // 支持 account 统一字段（前端传 account，后端自动识别）
    const identifier = (account || phone || email || '').trim();
    if (!identifier) {
      return res.status(400).json({ error: 'Phone number, email, or username is required' });
    }

    // 自动识别登录方式：手机号 → 邮箱 → 昵称
    let cleanIdentifier;
    let identifierField;
    const phoneRegex = /^1[3-9]\d{9}$/;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (phoneRegex.test(identifier)) {
      // 手机号登录
      if (!isValidPhone(identifier)) {
        return res.status(400).json({ error: 'Invalid phone number format' });
      }
      cleanIdentifier = identifier;  // sanitizeString 用于防XSS，不能用于DB查询
      identifierField = 'phone';
    } else if (emailRegex.test(identifier)) {
      // 邮箱登录
      cleanIdentifier = identifier.toLowerCase();  // sanitizeString 用于防XSS，不能用于DB查询
      identifierField = 'email';
    } else {
      // 昵称登录（fallback）
      cleanIdentifier = identifier;  // sanitizeString 用于防XSS，不能用于DB查询
      identifierField = 'nickname';
    }

    // 查询用户（nickname 需要多字段 fallback）
    let user = null;
    if (identifierField === 'nickname') {
      // 昵称登录：按 nickname → email → phone 依次查找
      // 密码登录流程：优先选择已设置密码的用户（同一昵称可能有多个用户）
      // P2-5（2026-10-25 审计）：ILIKE 改 lower() 精确匹配（昵称含 %/_ 时 ILIKE 会误通配），
      // 并补 ORDER BY 保证确定性；SELECT 补 is_active/registration_status 供下方拦截（P1-3）
      const nickResult = await pool.query(
        `SELECT id, phone, email, nickname, avatar_url, password_hash, two_factor_enabled, registration_status, is_active FROM users WHERE lower(nickname) = lower($1) ORDER BY created_at ASC`,
        [cleanIdentifier]
      );
      if (nickResult.rows.length > 0) {
        // 优先取有 password_hash 的用户
        user = nickResult.rows.find(r => r.password_hash) || nickResult.rows[0];
      }
      if (!user) {
        // fallback: 尝试 email（用户可能把邮箱当昵称填了）
        const emailFallback = await pool.query(
          `SELECT id, phone, email, nickname, avatar_url, password_hash, two_factor_enabled, registration_status, is_active FROM users WHERE email = $1 OR email_hash = $2`,
          [cleanIdentifier, computeFieldHash(cleanIdentifier)]
        );
        if (emailFallback.rows.length > 0) {
          user = emailFallback.rows.find(r => r.password_hash) || emailFallback.rows[0];
        }
      }
      if (!user) {
        // final fallback: 尝试 phone
        const phoneFallback = await pool.query(
          `SELECT id, phone, email, nickname, avatar_url, password_hash, two_factor_enabled, registration_status, is_active FROM users WHERE phone = $1 OR phone_hash = $2`,
          [cleanIdentifier, computeFieldHash(cleanIdentifier)]
        );
        if (phoneFallback.rows.length > 0) {
          user = phoneFallback.rows.find(r => r.password_hash) || phoneFallback.rows[0];
        }
      }
    } else {
      // 手机号或邮箱：直接查询（P1-3：补 is_active/registration_status 供下方拦截）
      const result = await pool.query(
        `SELECT id, phone, email, nickname, avatar_url, password_hash, two_factor_enabled, registration_status, is_active FROM users WHERE ${identifierField} = $1`,
        [cleanIdentifier]
      );
      if (result.rows.length > 0) { user = result.rows[0]; }
    }

    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    if (!user.password_hash) {
      return res.status(401).json({ error: 'Account has no password set. Please log in with a verification code.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // 停用/候补账号拦截（P1-3，2026-10-25 审计）：与 /verify-code 同款——此前 /login
    // 的 SELECT 不含这两列，密码正确即发会话，管理台「停用账号」被密码通道绕过
    if (user.is_active === false) {
      return res.status(403).json({
        error: '账号已被管理员停用，如有疑问请联系客服',
        deactivated: true,
      });
    }
    if (user.registration_status === 'waitlist') {
      return res.status(403).json({
        error: '账号待管理员审核，通过后即可登录',
        pendingReview: true,
      });
    }

    // 清除登录失败记录（P3：移到 2FA 早退之前——此前 2FA 用户在早退路径上不清计数，
    // 成功登录 5 次后反被 loginFailedLimiter 锁 15 分钟）
    clearLoginFailed(cleanIdentifier);

    // 两步验证：启用则下发挑战令牌，不签发正式会话
    if (user.two_factor_enabled) {
      return res.json({ twoFactorRequired: true, challengeToken: issueTwoFactorChallengeToken(user.id) });
    }

    // 身份合并：检查并合并同一人的重复账号（同一 email/nickname 的其他 user 行）
    const mergeResult = await mergeDuplicateAccounts(user.id, user).catch((err) => {
      logger.error('[IdentityMerge] Failed:', { error: err.message });
      return { mergedCount: 0, movedClips: 0 };
    });

    await detectAndNotifyNewLogin(user.id, {
      deviceName: req.body.deviceName,
      platform: req.body.platform,
      ip: req.ip || req.connection.remoteAddress,
    });

    // AN-12：强制管理员两步验证（force_2fa_for_admin）——管理角色未绑定 2FA 时拦截登录
    if (await shouldForceTwoFactorForAdmin(user)) {
      return res.status(403).json({ error: FORCE_2FA_MESSAGE, forceTwoFactorSetup: true });
    }

    // 创建会话并生成JWT
    const { token, refreshToken } = await createSessionAndGenerateToken(user, req);

    // 解密敏感字段
    const phoneDecrypted = decryptField(user.phone_encrypted) || user.phone;
    const emailDecrypted = decryptField(user.email_encrypted) || user.email;
    
    res.json({
      token,
      user: {
        id: user.id,
        phone: phoneDecrypted,
        email: emailDecrypted,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
      },
    });
  } catch (err) {
    logger.error('Login error:', { error: err.message });
    res.status(500).json({ error: 'Login failed' });
  }
});

// 获取用户信息（需要认证）
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;

    const result = await pool.query(
      `SELECT u.id, u.phone, u.email, u.nickname, u.avatar_url,
              COALESCE(sp.name, 'Free') AS plan_name,
              r.role_key, r.level AS role_level, u.is_admin
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN user_subscriptions us ON u.id = us.user_id AND us.status = 'active'
         AND (us.current_period_end IS NULL OR us.current_period_end > NOW())
       LEFT JOIN subscription_plans sp ON us.plan_id = sp.id
       WHERE u.id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = result.rows[0];

    // RBAC（#210 / 契约 #50）：返回该用户拥有的权限键集合
    const permResult = await pool.query(
      `SELECT p.perm_key
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = (SELECT role_id FROM users WHERE id = $1)`,
      [userId]
    );
    const permissions = permResult.rows.map((row) => row.perm_key);

    res.json({
      id: user.id,
      phone: user.phone,
      email: user.email,
      nickname: user.nickname,
      avatarUrl: user.avatar_url,
      plan: user.plan_name,
      roleKey: user.role_key || 'user',
      roleLevel: user.role_level ?? 10,
      isAdmin: Boolean(user.is_admin) || user.role_key === 'super_admin',
      permissions,
    });
  } catch (err) {
    logger.error('Get profile error:', { error: err.message });
    res.status(500).json({ error: 'Failed to get user info' });
  }
});

// 更新用户信息（需要认证）
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { nickname, avatarUrl, email } = req.body;

    // 验证昵称
    if (nickname !== undefined) {
      const trimmedNickname = nickname.trim();
      if (trimmedNickname.length > 50) {
        return res.status(400).json({ error: 'Nickname cannot exceed 50 characters' });
      }
      if (/[<>"'&]/.test(trimmedNickname)) {
        return res.status(400).json({ error: 'Nickname contains invalid characters' });
      }
    }

    // 验证邮箱格式（如果提供）
    if (email !== undefined && email !== null && email !== '') {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email.trim())) {
        return res.status(400).json({ error: 'Invalid email format' });
      }
    }

    // 头像格式白名单（P3，2026-10-25 审计：对齐 admin/users.js 的口径，防任意字符串入库）
    if (avatarUrl !== undefined && avatarUrl !== null && avatarUrl !== '') {
      const avatarStr = String(avatarUrl);
      const acceptable =
        /^https?:\/\//i.test(avatarStr) || /^data:image\/[a-z0-9.+-]+;base64,/i.test(avatarStr);
      if (!acceptable) {
        return res.status(400).json({ error: 'Avatar must be an http(s) URL or a data:image base64 value' });
      }
    }

    const result = await pool.query(
      `UPDATE users SET
        nickname = COALESCE($1, nickname),
        email = COALESCE($2, email),
        avatar_url = COALESCE($3, avatar_url),
        updated_at = NOW()
       WHERE id = $4
       RETURNING id, phone, email, nickname, avatar_url`,
      [nickname ? sanitizeString(nickname.trim()) : null, email?.trim() || null, avatarUrl, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = result.rows[0];
    res.json({
      id: user.id,
      phone: user.phone,
      email: user.email,
      nickname: user.nickname,
      avatarUrl: user.avatar_url,
    });
  } catch (err) {
    logger.error('Update profile error:', { error: err.message });
    res.status(500).json({ error: 'Failed to update user info' });
  }
});

// 删除账户（GDPR 被遗忘权）
router.delete('/account', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { password, confirmation } = req.body;

    // 验证确认文本
    if (confirmation !== 'DELETE') {
      return res.status(400).json({ error: 'Please type DELETE to confirm' });
    }

    // 有密码的账户必须验密后才能销户（P3，2026-10-25 审计：原实现仅当「传了 password」
    // 才校验——被盗 token 可无密码确认直接删号；口径对齐 change-password）
    const pwResult = await pool.query(
      'SELECT password_hash FROM users WHERE id = $1',
      [userId]
    );
    const pwHash = pwResult.rows[0]?.password_hash;
    if (pwHash) {
      if (!password) {
        return res.status(400).json({ error: 'Password is required to delete this account' });
      }
      const pwValid = await bcrypt.compare(password, pwHash);
      if (!pwValid) {
        return res.status(401).json({ error: 'Incorrect password' });
      }
    }

    // 记录删除日志（GDPR 审计要求）
    logger.info(`[GDPR] User ${userId} account deletion requested at ${new Date().toISOString()}`);

    // 删除用户（级联删除所有关联数据）
    // 由于外键约束配置了 ON DELETE CASCADE，以下数据会自动删除：
    // - devices（设备）
    // - clipboard_items（剪贴板条目）
    // - file_versions（文件版本）
    // - device_sync_state（同步状态）
    const result = await pool.query(
      'DELETE FROM users WHERE id = $1 RETURNING id, phone, email',
      [userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // TODO: 使所有活跃会话失效（需要在 Redis 中实现）
    // TODO: 发送账户删除确认邮件

    logger.info(`[GDPR] User ${userId} account deleted successfully`);

    res.json({
      message: 'Account has been permanently deleted',
      deletedUser: {
        id: result.rows[0].id,
        phone: result.rows[0].phone,
      }
    });
  } catch (err) {
    logger.error('Delete account error:', { error: err.message });
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

// 导出数据（GDPR 数据可移植性）
// ✅ Red Team P1 修复：添加速率限制（每小时 1 次）
const exportDataLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000, // 1 小时
  max: 1,                     // 1 次
  message: 'Data export rate limit exceeded, please try again in 1 hour',
  keyGenerator: (req) => `export:${req.user.userId}`,
  storeName: 'api',
});

router.get('/export-data', authenticateToken, exportDataLimiter, async (req, res) => {
  try {
    const userId = req.user.userId;

    // 记录导出日志（GDPR 审计要求）
    logger.info(`[GDPR] User ${userId} data export requested at ${new Date().toISOString()}`);

    // 获取用户基本信息
    const userResult = await pool.query(
      'SELECT id, phone, email, nickname, avatar_url, created_at, updated_at FROM users WHERE id = $1',
      [userId]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = userResult.rows[0];

    // 获取用户设备
    const devicesResult = await pool.query(
      'SELECT id, device_name, device_type, platform, platform_version, app_version, is_online, last_seen_at, created_at FROM devices WHERE user_id = $1',
      [userId]
    );

    // 获取剪贴板条目（分批获取，避免内存溢出）
    const clipboardResult = await pool.query(
      `SELECT id, content_type, content_preview, content_size, metadata, is_favorite, expires_at, created_at, updated_at 
       FROM clipboard_items 
       WHERE user_id = $1 
       ORDER BY created_at DESC 
       LIMIT 1000`,
      [userId]
    );

    // 获取文件版本
    const fileVersionsResult = await pool.query(
      `SELECT fv.id, fv.clipboard_item_id, fv.version_number, fv.content_preview, fv.content_size, fv.change_description, fv.created_at
       FROM file_versions fv
       JOIN clipboard_items ci ON fv.clipboard_item_id = ci.id
       WHERE fv.user_id = $1
       ORDER BY fv.created_at DESC`,
      [userId]
    );

    // 组装导出数据
    const exportData = {
      exportDate: new Date().toISOString(),
      gdprNotice: 'Under GDPR Article 20 (Right to Data Portability), you have the right to obtain your personal data. This file contains all data from your ClipSync account.',
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email,
        nickname: user.nickname,
        avatarUrl: user.avatar_url,
        createdAt: user.created_at,
        updatedAt: user.updated_at,
      },
      devices: devicesResult.rows.map(d => ({
        id: d.id,
        deviceName: d.device_name,
        deviceType: d.device_type,
        platform: d.platform,
        platformVersion: d.platform_version,
        appVersion: d.app_version,
        isOnline: d.is_online,
        lastSeenAt: d.last_seen_at,
        createdAt: d.created_at,
      })),
      clipboardItems: clipboardResult.rows.map(c => ({
        id: c.id,
        contentType: c.content_type,
        contentPreview: c.content_preview,
        contentSize: c.content_size,
        metadata: c.metadata,
        isFavorite: c.is_favorite,
        expiresAt: c.expires_at,
        createdAt: c.created_at,
        updatedAt: c.updated_at,
      })),
      fileVersions: fileVersionsResult.rows.map(f => ({
        id: f.id,
        clipboardItemId: f.clipboard_item_id,
        versionNumber: f.version_number,
        contentPreview: f.content_preview,
        contentSize: f.content_size,
        changeDescription: f.change_description,
        createdAt: f.created_at,
      })),
      summary: {
        totalDevices: devicesResult.rows.length,
        totalClipboardItems: clipboardResult.rows.length,
        totalFileVersions: fileVersionsResult.rows.length,
      },
    };

    // 设置响应头，触发文件下载
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="clipsync-data-export-${userId}-${Date.now()}.json"`);
    
    logger.info(`[GDPR] User ${userId} data export completed successfully`);
    
    // ========= P1-4: 审计日志 =========
    await logAuditEvent({
      userId,
      action: AUDIT_ACTIONS.EXPORT_DATA,
      ipAddress: req.ip || req.connection.remoteAddress,
      userAgent: req.get('User-Agent') || '',
      status: 'success',
      details: {
        dataType: 'GDPR_export',
        itemCount: clipboardResult.rows.length,
      },
    });
    
    res.json(exportData);
  } catch (err) {
    logger.error('Export data error:', { error: err.message });
    res.status(500).json({ error: 'Failed to export data' });
  }
});

// 停用账户（临时禁用，可重新激活）
router.put('/deactivate', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { reason } = req.body;

    // 检查账户是否已停用
    const checkResult = await pool.query(
      'SELECT is_active FROM users WHERE id = $1',
      [userId]
    );

    if (checkResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!checkResult.rows[0].is_active) {
      return res.status(400).json({ error: 'Account is already deactivated' });
    }

    // 停用账户
    const result = await pool.query(
      `UPDATE users 
       SET is_active = FALSE, 
           deactivated_at = NOW(),
           deactivation_reason = $2
       WHERE id = $1
       RETURNING id, phone, email, is_active, deactivated_at, deactivation_reason`,
      [userId, reason || 'User-initiated deactivation']
    );

    // 撤销所有活跃会话，并将每个被吊销会话的 jti 写入黑名单，立即使其 JWT 失效
    const revoked = await pool.query(
      `UPDATE user_sessions SET is_active = FALSE, revoked_at = NOW()
       WHERE user_id = $1 AND is_active = TRUE RETURNING id`,
      [userId]
    );
    const ttl = parseDurationToSeconds(config.jwt.expiresIn);
    for (const row of revoked.rows) {
      await blacklistJti(row.id, ttl);
    }

    logger.info(`[Account] User ${userId} deactivated. Reason: ${reason || 'User-initiated deactivation'}`);
    
    // ========= P1-4: 审计日志 =========
    await logAuditEvent({
      userId,
      action: AUDIT_ACTIONS.DEACTIVATE_ACCOUNT,
      ipAddress: req.ip || req.connection.remoteAddress,
      userAgent: req.get('User-Agent') || '',
      status: 'success',
      details: {
        reason: reason || 'User-initiated deactivation',
      },
    });
    
    res.json({
      message: 'Account has been deactivated',
      user: {
        id: result.rows[0].id,
        phone: result.rows[0].phone,
        email: result.rows[0].email,
        isActive: result.rows[0].is_active,
        deactivatedAt: result.rows[0].deactivated_at,
        deactivationReason: result.rows[0].deactivation_reason,
      },
      reactivationInfo: {
        message: 'To reactivate your account, please contact the support team',
        contactEmail: EMAILS.support,
      },
    });
  } catch (err) {
    logger.error('Deactivate account error:', { error: err.message });
    res.status(500).json({ error: 'Failed to deactivate account' });
  }
});

// 重新激活账户（需要身份验证 - Red Team P0-5 修复）
// 方案：要求用户提供 JWT 令牌（必须是已登录状态）
// 若账户已停用，用户无法通过 authenticateToken，因此需使用特殊路径：
// 1. 用户发送重新激活请求 → 系统发送确认邮件
// 2. 用户点击邮件链接 → 重新激活
// 当前实现：要求身份验证（仅允许已登录用户重新激活，适用于误操作停用）
router.put('/reactivate', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;

    // 查找用户
    const userResult = await pool.query(
      'SELECT id, email, is_active, deactivated_at FROM users WHERE id = $1',
      [userId]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = userResult.rows[0];

    if (user.is_active) {
      return res.status(400).json({ error: 'Account is already active' });
    }

    // 重新激活账户
    const result = await pool.query(
      `UPDATE users 
       SET is_active = TRUE, 
           deactivated_at = NULL,
           deactivation_reason = NULL
       WHERE id = $1
       RETURNING id, phone, email, is_active`,
      [userId]
    );

    logger.info(`[Account] User ${user.id} reactivated`);

    res.json({
      message: 'Account has been reactivated. You can now log in.',
      user: {
        id: result.rows[0].id,
        phone: result.rows[0].phone,
        email: result.rows[0].email,
        isActive: result.rows[0].is_active,
      },
    });
  } catch (err) {
    logger.error('Reactivate account error:', { error: err.message });
    res.status(500).json({ error: 'Failed to reactivate account' });
  }
});

// 更新同意偏好（Cookie 和营销）
router.put('/consent', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { analytics_consent, functional_consent, marketing_consent } = req.body;

    // 验证参数（必须是布尔值或 null）
    const updates = [];
    const values = [userId];
    let paramCount = 2;

    if (analytics_consent !== undefined) {
      updates.push(`analytics_consent = $${paramCount}`);
      values.push(analytics_consent);
      paramCount++;
    }

    if (functional_consent !== undefined) {
      updates.push(`functional_consent = $${paramCount}`);
      values.push(functional_consent);
      paramCount++;
    }

    if (marketing_consent !== undefined) {
      updates.push(`marketing_consent = $${paramCount}`);
      values.push(marketing_consent);
      paramCount++;
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No consent preferences provided for update' });
    }

    updates.push(`consent_updated_at = NOW()`);

    const result = await pool.query(
      `UPDATE users SET ${updates.join(', ')} WHERE id = $1 RETURNING 
        id, 
        analytics_consent, 
        functional_consent, 
        marketing_consent,
        consent_updated_at`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    logger.info(`[Consent] User ${userId} updated consent preferences`);

    res.json({
      message: 'Consent preferences updated',
      consent: {
        analyticsConsent: result.rows[0].analytics_consent,
        functionalConsent: result.rows[0].functional_consent,
        marketingConsent: result.rows[0].marketing_consent,
        updatedAt: result.rows[0].consent_updated_at,
      },
    });
  } catch (err) {
    logger.error('Update consent error:', { error: err.message });
    res.status(500).json({ error: 'Failed to update consent preferences' });
  }
});

// 修改密码（已登录状态，需要旧密码验证）
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { oldPassword, newPassword } = req.body;

    // 验证输入
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ error: 'Old password and new password are required' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long' });
    }

    // 查询当前用户密码
    const userResult = await pool.query(
      'SELECT id, password_hash FROM users WHERE id = $1',
      [userId]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = userResult.rows[0];

    // 如果账户有旧密码，必须验证
    if (user.password_hash) {
      const valid = await bcrypt.compare(oldPassword, user.password_hash);
      if (!valid) {
        return res.status(401).json({ error: 'Current password is incorrect' });
      }
    }

    // 哈希新密码并更新
    const newPasswordHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
      [newPasswordHash, userId]
    );

    logger.info(`[ChangePassword] Password changed successfully for user ${userId}`);

    res.json({ message: 'Password changed successfully' });
  } catch (err) {
    logger.error('Change password error:', { error: err.message });
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// 注销
router.post('/logout', authenticateToken, async (req, res) => {
  try {
    const token = req.headers['authorization'].split(' ')[1];
    const decoded = jwt.verify(token, config.jwt.secret);
    
    // 将 jti 加入 Redis 黑名单（TTL = token 剩余有效期）
    if (decoded.jti) {
      const redis = await getRedisClient();
      if (redis) {
        const ttl = decoded.exp - Math.floor(Date.now() / 1000);
        if (ttl > 0) {
          await redis.setEx(`bl:${decoded.jti}`, ttl, '1');
        }
      }
    }
    
    // 标记会话为不活跃
    if (decoded.sessionId) {
      await pool.query(
        'UPDATE user_sessions SET is_active = FALSE, revoked_at = NOW() WHERE id = $1',
        [decoded.sessionId]
      );
    }

    // ========= P1-4: 审计日志 =========
    await logAuditEvent({
      userId: decoded.userId,
      action: AUDIT_ACTIONS.LOGOUT,
      ipAddress: req.ip || req.connection.remoteAddress,
      userAgent: req.get('User-Agent') || '',
      status: 'success',
    });
    
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    logger.error('Logout error:', { error: err.message });
    res.status(500).json({ error: 'Logout failed' });
  }
});

export default router;
