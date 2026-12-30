import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { isValidDevicePublicKey } from '../crypto/keyExchange.js';
import pool from '../db/pool.js';
import { broadcastToUser, sendNotification, forceDisconnectDevice } from '../ws/server.js';
import { isValidUUID, isValidDeviceType, isValidPlatform, sanitizeString, validateDeviceName } from '../validation/validator.js';
import { apiLimiter } from '../middleware/rateLimiter.js';
import { ensureDeviceQuota, getPlanByName } from '../middleware/subscriptionCheck.js';
import { isFlagEnabled } from '../utils/featureFlags.js';
import { getRedisClient } from '../utils/redis-client.js';
import {
  getCachedJson,
  setCachedJson,
  invalidateDevicesCache,
  devicesCacheKey,
  DEVICES_CACHE_TTL_SECONDS,
} from '../utils/readCache.js';
import { authenticateToken } from '../middleware/auth.js';
import { createSessionAndGenerateToken } from './auth.js';
import { decryptField } from '../utils/encryption.js';
import { logger } from '../utils/logger.js';

const router = Router();
const pairingRouter = Router();

// E2E 协议 v1：校验可选设备公钥（P-256 未压缩点 base64，65 字节且 0x04 开头）
// 返回 { value: <base64|null> }（null 表示未提供），格式非法时返回 { error: 'Invalid public_key' }
function parseOptionalPublicKey(publicKey) {
  if (publicKey === undefined || publicKey === null || publicKey === '') {
    return { value: null };
  }
  if (typeof publicKey !== 'string' || !isValidDevicePublicKey(publicKey)) {
    return { error: 'Invalid public_key' };
  }
  return { value: publicKey };
}

// 二维码扫码配对：生成一次性配对令牌（本机已登录设备调用）
// 返回 { token, expiresAt }，token 编码进二维码 clipsync://pair?token=...
pairingRouter.post('/pairing/init', apiLimiter, authenticateToken, async (req, res) => {
  try {
    const userId = req.userId;
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 5 * 60 * 1000; // 5 分钟有效期

    const redis = await getRedisClient();
    if (!redis) {
      return res.status(503).json({ error: 'Redis unavailable, cannot create pairing token' });
    }

    // 存储配对令牌，TTL 300s（与 expiresAt 一致）
    await redis.setEx(`pairing:${token}`, 300, JSON.stringify({ userId, createdAt: Date.now() }));

    logger.info('[Pairing] init token created', { userId });
    res.json({ token, expiresAt });
  } catch (err) {
    logger.error('Pairing init error:', { error: err.message });
    res.status(500).json({ error: 'Failed to create pairing token' });
  }
});

// 二维码扫码配对：兑换令牌（扫码设备调用，无需登录 → 等价于登录到令牌所属账号）
// 这是「自动同步不可用时的手动兜底方案」：扫码即把本设备登录到对方账号，从而共享剪贴板
pairingRouter.post('/pairing/redeem', apiLimiter, async (req, res) => {  try {
    const { token, deviceName, deviceType, platform, platformVersion, publicKey } = req.body;
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Pairing token is required' });
    }

    const redis = await getRedisClient();
    if (!redis) {
      return res.status(503).json({ error: 'Redis unavailable, cannot redeem pairing token' });
    }

    const raw = await redis.get(`pairing:${token}`);
    if (!raw) {
      return res.status(404).json({ error: 'Invalid or expired pairing token' });
    }

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return res.status(400).json({ error: 'Corrupted pairing token' });
    }
    const userId = payload.userId;
    await invalidateDevicesCache(userId);
    // 一次性使用：立即删除
    await redis.del(`pairing:${token}`);

    // 查询令牌所属用户（P1-3：补账号状态列——停用/候补账号不得经配对兑换登录）
    const userResult = await pool.query(
      `SELECT id, phone, email, nickname, avatar_url, tos_accepted_at, privacy_accepted_at,
              marketing_consent, phone_encrypted, email_encrypted, is_active, registration_status
       FROM users WHERE id = $1`,
      [userId]
    );
    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'Account not found' });
    }
    const u = userResult.rows[0];
    if (u.is_active === false) {
      return res.status(403).json({
        error: '账号已被管理员停用，如有疑问请联系客服',
        deactivated: true,
      });
    }
    if (u.registration_status === 'waitlist') {
      return res.status(403).json({
        error: '账号待管理员审核，通过后即可登录',
        pendingReview: true,
      });
    }

    const phoneDecrypted = decryptField(u.phone_encrypted) || u.phone;
    const emailDecrypted = decryptField(u.email_encrypted) || u.email;

    // 复用登录的会话+JWT 生成逻辑，保证 token 结构与 /api/auth/* 完全一致
    const { token: jwtToken } = await createSessionAndGenerateToken(
      { id: u.id, phone: u.phone, email: u.email, nickname: u.nickname, avatar_url: u.avatar_url },
      req
    );

    // 注册扫码设备到目标账号（使用正确字段名，避免前后端不匹配）
    const cleanDeviceName = deviceName ? sanitizeString(String(deviceName).trim()) : 'Desktop';
    const cleanDeviceType = isValidDeviceType(deviceType) ? deviceType : 'desktop';
    const cleanPlatform = isValidPlatform(platform) ? platform : 'unknown';
    if (cleanPlatform === 'unknown') {
      return res.status(400).json({ error: 'Invalid platform. Valid values: windows, macos, linux, ios, android, browser' });
    }
    const cleanPlatformVersion = platformVersion ? sanitizeString(String(platformVersion)) : '';

    // E2E：可选公钥，随注册一并落库（格式非法则 400）
    const pk = parseOptionalPublicKey(publicKey);
    if (pk.error) {
      return res.status(400).json({ error: pk.error });
    }

    // P2-8（2026-10-25 审计）：配对兑换补设备数配额——与正常注册路径（POST /api/devices
    // 挂 checkDeviceLimit）同一套判定（ensureDeviceQuota 唯一实现），堵住「免费用户经
    // 扫码配对无限加设备」的旁路。plan 解析口径与 subscriptionCheck 相同：管理员无限、
    // 有效订阅按套餐 max_devices，其余（free/读不到）走 ensureDeviceQuota 的无 plan 放行
    // 口径（与中间件行为完全一致，不另造标准）。
    const userStateResult = await pool.query(
      'SELECT subscription_status, current_subscription_id, is_admin FROM users WHERE id = $1',
      [userId]
    );
    const uState = userStateResult.rows[0];
    let plan = null;
    if (uState?.is_admin) {
      plan = { isUnlimited: true };
    } else if (uState?.current_subscription_id) {
      const subResult = await pool.query(
        `SELECT sp.name, sp.max_devices FROM user_subscriptions us
           JOIN subscription_plans sp ON sp.plan_id = sp.id
          WHERE us.id = $1 AND us.user_id = $2 AND us.status = 'active'
            AND (us.current_period_end IS NULL OR us.current_period_end > NOW())`,
        [uState.current_subscription_id, userId]
      );
      if (subResult.rows.length > 0) plan = { name: subResult.rows[0].name, maxDevices: subResult.rows[0].max_devices };
    }
    // 复审补充（2026-10-25）：enable_subscription 关闭期间，subscriptionCheck 中间件对
    // 正常注册按 Free 配额执行——配对兑换同口径（否则开关关闭时旁路再次张开）
    if (!(await isFlagEnabled('enable_subscription'))) {
      const freePlan = await getPlanByName('Free');
      plan = { name: freePlan.name, maxDevices: freePlan.maxDevices };
    }
    const quota = await ensureDeviceQuota(userId, plan);
    if (!quota.ok) {
      return res.status(quota.status).json(quota.body);
    }

    await pool.query(
      `INSERT INTO devices (user_id, device_name, device_type, platform, platform_version, app_version, public_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, cleanDeviceName, cleanDeviceType, cleanPlatform, cleanPlatformVersion, '0.1.0', pk.value]
    );

    logger.info('[Pairing] redeem success', { userId, deviceType: cleanDeviceType, platform: cleanPlatform });

    // 新设备接入同步组 → 推送「设备上线」通知
    try {
      await sendNotification(userId, {
        notificationType: 'device_online',
        title: 'New device connected',
        body: `${cleanDeviceName} (${cleanPlatform}) joined your sync group.`,
        data: { deviceName: cleanDeviceName, platform: cleanPlatform },
      });
    } catch (notifErr) {
      logger.error('[Pairing] 设备上线通知失败（已忽略）:', { error: notifErr?.message, userId });
    }

    res.json({
      token: jwtToken,
      user: {
        id: u.id,
        phone: phoneDecrypted,
        email: emailDecrypted,
        nickname: u.nickname,
        avatarUrl: u.avatar_url,
        tosAcceptedAt: u.tos_accepted_at,
        privacyAcceptedAt: u.privacy_accepted_at,
        marketingConsent: u.marketing_consent,
      },
    });
  } catch (err) {
    logger.error('Pairing redeem error:', { error: err.message });
    res.status(500).json({ error: 'Failed to redeem pairing token' });
  }
});

// 获取用户所有设备（Redis 短缓存 20s，写路径精准失效；Redis 异常自动降级 DB）
router.get('/', apiLimiter, async (req, res) => {
  try {
    const userId = req.userId;
    const cached = await getCachedJson(devicesCacheKey(userId));
    if (Array.isArray(cached)) {
      return res.json(cached);
    }

    const result = await pool.query(
      `SELECT id, device_name, device_type, platform, platform_version,
              app_version, is_online, last_seen_at, created_at, public_key
       FROM devices
       WHERE user_id = $1
       ORDER BY last_seen_at DESC`,
      [userId]
    );

    await setCachedJson(devicesCacheKey(userId), result.rows, DEVICES_CACHE_TTL_SECONDS);
    res.json(result.rows);
  } catch (err) {
    logger.error('Get devices error:', { error: err.message });
    res.status(500).json({ error: 'Failed to get device list' });
  }
});

// 注册新设备
router.post('/', apiLimiter, async (req, res) => {
  try {
    const userId = req.userId;
    const { deviceName, deviceType, platform, platformVersion, appVersion, publicKey } = req.body;

    // 验证必填字段
    if (!deviceName || !deviceType || !platform) {
      return res.status(400).json({ error: 'deviceName, deviceType, and platform are required' });
    }

    // 验证设备名称
    const nameValidation = validateDeviceName(deviceName);
    if (!nameValidation.valid) {
      return res.status(400).json({ error: nameValidation.error });
    }

    // 验证设备类型
    if (!isValidDeviceType(deviceType)) {
      return res.status(400).json({ error: 'Invalid deviceType. Valid values: desktop, mobile, tablet' });
    }

    // 验证平台
    if (!isValidPlatform(platform)) {
      return res.status(400).json({ error: 'Invalid platform. Valid values: windows, macos, linux, ios, android, browser' });
    }

    // E2E：可选公钥，提供时校验格式（65 字节未压缩点 base64），非法返回 400
    const pk = parseOptionalPublicKey(publicKey);
    if (pk.error) {
      return res.status(400).json({ error: pk.error });
    }

    // 清理输入
    const cleanDeviceName = sanitizeString(deviceName.trim());
    const cleanPlatformVersion = platformVersion ? sanitizeString(platformVersion) : '';
    const cleanAppVersion = appVersion ? sanitizeString(appVersion) : '0.1.0';

    // Check if device name already exists for this user
    const existing = await pool.query(
      'SELECT id FROM devices WHERE user_id = $1 AND device_name = $2',
      [userId, cleanDeviceName]
    );

    if (existing.rows.length > 0) {
      return res.status(409).json({
        error: 'Device name already exists',
        deviceId: existing.rows[0].id,
      });
    }

    const result = await pool.query(
      `INSERT INTO devices (user_id, device_name, device_type, platform, platform_version, app_version, public_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, device_name, device_type, platform, platform_version, app_version, is_online, created_at, public_key`,
      [userId, cleanDeviceName, deviceType, platform, cleanPlatformVersion, cleanAppVersion, pk.value]
    );

    const device = result.rows[0];

    // Create sync state
    await pool.query(
      'INSERT INTO device_sync_state (device_id) VALUES ($1)',
      [device.id]
    );

    await invalidateDevicesCache(userId);
    res.status(201).json(device);
  } catch (err) {
    logger.error('Register device error:', { error: err.message });
    res.status(500).json({ error: 'Failed to register device' });
  }
});

// 更新设备信息
router.put('/:deviceId', apiLimiter, async (req, res) => {
  try {
    const userId = req.userId;
    const { deviceId } = req.params;
    const { deviceName, platformVersion, appVersion, publicKey } = req.body;

    // 验证 deviceId
    if (!isValidUUID(deviceId)) {
      return res.status(400).json({ error: 'Invalid device ID format' });
    }

    // 验证设备名称
    if (deviceName) {
      const nameValidation = validateDeviceName(deviceName);
      if (!nameValidation.valid) {
        return res.status(400).json({ error: nameValidation.error });
      }
    }

    // E2E：可选更新公钥，提供时校验格式，非法返回 400
    const pk = parseOptionalPublicKey(publicKey);
    if (pk.error) {
      return res.status(400).json({ error: pk.error });
    }

    // 清理输入
    const cleanDeviceName = deviceName ? sanitizeString(deviceName.trim()) : null;
    const cleanPlatformVersion = platformVersion ? sanitizeString(platformVersion) : null;
    const cleanAppVersion = appVersion ? sanitizeString(appVersion) : null;

    // public_key 已有时允许覆盖（密钥轮换）；未提供时保持原值
    const result = await pool.query(
      `UPDATE devices SET
        device_name = COALESCE($1, device_name),
        platform_version = COALESCE($2, platform_version),
        app_version = COALESCE($3, app_version),
        public_key = COALESCE($4, public_key),
        last_seen_at = NOW()
       WHERE id = $5 AND user_id = $6
       RETURNING id, device_name, device_type, platform, platform_version, app_version, is_online, created_at, public_key`,
      [cleanDeviceName, cleanPlatformVersion, cleanAppVersion, pk.value, deviceId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    await invalidateDevicesCache(userId);
    res.json(result.rows[0]);
  } catch (err) {
    logger.error('Update device error:', { error: err.message });
    res.status(500).json({ error: 'Failed to update device' });
  }
});

// 删除设备
router.delete('/:deviceId', apiLimiter, async (req, res) => {
  try {
    const userId = req.userId;
    const { deviceId } = req.params;

    // 验证 deviceId
    if (!isValidUUID(deviceId)) {
      return res.status(400).json({ error: 'Invalid device ID format' });
    }

    const result = await pool.query(
      'DELETE FROM devices WHERE id = $1 AND user_id = $2 RETURNING id',
      [deviceId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    await invalidateDevicesCache(userId);

    // Broadcast device removal to other devices
    broadcastToUser(userId, {
      type: 'device_removed',
      deviceId: result.rows[0].id,
    });

    // 断开被删设备自身的 WS 连接：否则它仍留在 connections 表里、继续实时接收该用户
    // 全部剪贴板广播（广播循环不查 devices 表）→ 已解绑设备仍在偷听。
    // 2026-10-04 审计 S1-4。连接表由 close 处理器统一摘除。
    forceDisconnectDevice(userId, deviceId, 'device_unbound');

    res.json({ message: 'Device deleted' });
  } catch (err) {
    logger.error('Delete device error:', { error: err.message });
    res.status(500).json({ error: 'Failed to delete device' });
  }
});

export default router;
export { pairingRouter };
