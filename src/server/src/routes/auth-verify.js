import { Router } from 'express';
import jwt from 'jsonwebtoken';
import pool from '../db/pool.js';
import config from '../config.js';
import { isValidPhone, isValidCode, sanitizeString } from '../validation/validator.js';
import { sendCodeLimiter, strictLimiter } from '../middleware/rateLimiter.js';
import { sendVerificationCodeEmail } from '../utils/email.js';
// A4 短信：生产环境真实下发验证码，取代固定码 888888
import { sendVerificationCodeSms, generateCode } from '../utils/sms.js';
// 090 人机验证：provider 抽象（off / turnstile / self 自建滑块）——门控与出题都在 utils/captcha.js
import { captchaGate, getCaptchaConfig, issueSliderChallenge } from '../utils/captcha.js';
// AN-12：管理员安全策略（force_2fa_for_admin 登录强制点）
import { logger } from '../utils/logger.js';

const router = Router();

/**
 * GET /api/auth/captcha-config —— 公开端点，供各端判断要不要渲染人机验证组件。
 * 只回 `{ enabled, siteKey }`：**siteKey 是公开值**，secret 永不出库（见 utils/turnstile.js）。
 * enabled 只有在「开关 true 且密钥齐全」时才为 true，所以各端按它渲染即可，不需要各自判断半配状态。
 */
/**
 * GET /api/auth/captcha-challenge —— 自建滑块**出题**（provider=self 时有效）。
 * 返回两张 PNG（背景含缺口 + 滑块）与签名 token：**缺口坐标只在 token 里**，返回体里没有
 * ⇒ 脚本想自动通过就得做图像识别。挂 strictLimiter，防止被刷成免费图床。
 */
router.get('/captcha-challenge', strictLimiter, async (_req, res) => {
  try {
    const cfg = await getCaptchaConfig();
    if (cfg.provider !== 'self') {
      return res.status(409).json({ code: 4090, message: '当前未启用自建滑块验证' });
    }
    const c = await issueSliderChallenge();
    return res.json({ code: 0, data: c, message: '请拖动滑块完成验证' });
  } catch (err) {
    logger.error('[captcha-challenge] failed', { error: err.message });
    return res.status(500).json({ code: 5000, message: '获取验证题失败' });
  }
});

router.get('/captcha-config', async (_req, res) => {
  try {
    const cfg = await getCaptchaConfig();
    // provider 一并透出：前端据此决定渲染 Turnstile 组件、自建滑块，还是什么都不渲染
    return res.json({ provider: cfg.provider, enabled: cfg.enabled, siteKey: cfg.turnstileSiteKey || '' });
  } catch (err) {
    logger.error('[captcha-config] failed', { error: err.message });
    // 读不到配置时按"未启用"返回：客户端不渲染组件，发码照旧（未启用时门控也放行）
    return res.json({ provider: 'off', enabled: false, siteKey: '' });
  }
});
// 发送 PIN 重置验证码（手机号）
router.post('/send-reset-pin-code', sendCodeLimiter, captchaGate, async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number is required' });
    if (!isValidPhone(phone)) return res.status(400).json({ error: 'Invalid phone number format' });

    const cleanPhone = sanitizeString(phone);
    const isProd = process.env.NODE_ENV === 'production';
    const code = isProd ? generateCode() : '888888';
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    if (isProd) {
      const sent = await sendVerificationCodeSms(cleanPhone, code);
      if (!sent.ok) {
        logger.error('[send-reset-pin-code] 短信下发失败', {
          phone: cleanPhone,
          reason: sent.reason,
        });
        return res.status(503).json({
          error: '短信服务暂不可用，请稍后重试或联系客服',
          reason: sent.reason,
        });
      }
    } else {
      logger.debug(`[MVP] PIN reset code for ${cleanPhone}: ${code}`);
    }

    await pool.query(
      `INSERT INTO verification_codes (phone, code, expires_at) VALUES ($1, $2, $3)`,
      [cleanPhone, code, expiresAt.toISOString()]
    );

    res.json({ message: 'Verification code sent' });
  } catch (err) {
    logger.error('Send reset pin code error:', { error: err.message });
    res.status(500).json({ error: 'Failed to send verification code' });
  }
});

// 发送 PIN 重置验证码（邮箱）
router.post('/send-reset-pin-email-code', sendCodeLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) return res.status(400).json({ error: 'Invalid email format' });

    const cleanEmail = sanitizeString(email.toLowerCase());
    const code = process.env.NODE_ENV === 'production'
      ? Math.floor(100000 + Math.random() * 900000).toString()
      : '888888';
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await pool.query(
      `INSERT INTO verification_codes (phone, code, expires_at) VALUES ($1, $2, $3)`,
      [cleanEmail, code, expiresAt.toISOString()]
    );

    if (process.env.NODE_ENV === 'production') {
      await sendVerificationCodeEmail(cleanEmail, code, 'reset-pin');
    } else {
      logger.debug(`[MVP] PIN reset email code for ${cleanEmail}: ${code}`);
    }

    res.json({ message: 'Verification code sent' });
  } catch (err) {
    logger.error('Send reset pin email code error:', { error: err.message });
    res.status(500).json({ error: 'Failed to send verification code' });
  }
});

// 验证验证码 + 重置 PIN（后端只验证身份，PIN 本身存在前端 localStorage）
router.post('/reset-pin', async (req, res) => {
  try {
    const { phone, email, code } = req.body;
    if (!code) return res.status(400).json({ error: 'Verification code is required' });

    let identifier = null;
    if (phone) {
      if (!isValidPhone(phone)) return res.status(400).json({ error: 'Invalid phone number format' });
      identifier = sanitizeString(phone);
    } else if (email) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) return res.status(400).json({ error: 'Invalid email format' });
      identifier = sanitizeString(email.toLowerCase());
    } else {
      return res.status(400).json({ error: 'Phone or email is required' });
    }

    // 验证验证码
    const codeResult = await pool.query(
      `SELECT * FROM verification_codes
       WHERE phone = $1 AND code = $2 AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [identifier, code]
    );

    if (codeResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired verification code' });
    }

    // 删除已使用的验证码
    await pool.query('DELETE FROM verification_codes WHERE phone = $1', [identifier]);

    // 验证通过，前端自行清除 PIN
    res.json({ message: 'PIN reset verified', resetToken: identifier });
  } catch (err) {
    logger.error('Reset pin error:', { error: err.message });
    res.status(500).json({ error: 'Failed to reset PIN' });
  }
});
export default router;
