import express from 'express';
import cors from 'cors';
import compression from 'compression';
import { createServer } from 'http';
import cluster from 'cluster';
import { cpus } from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Redis from 'redis';
import { getRedisClient } from './middleware/rateLimiter.js';
import config from './config.js';
import { setupWebSocket, gracefulShutdown as gracefulShutdownWs } from './ws/server.js';
import { authenticateToken } from './middleware/auth.js';
import { requireRole, getRegisteredPermKeys } from './middleware/adminAuth.js';
import superAdminAudit from './middleware/superAdminAudit.js';
import { apiLimiter, uploadLimiter, adminLimiter } from './middleware/rateLimiter.js';
import { maintenanceGuard } from './middleware/maintenance.js';
import { metricsMiddleware, getMetrics, getPrometheusMetrics } from './middleware/metrics.js';
import { requireFlag } from './utils/featureFlags.js';
import { requestLogger, errorLogger, logger } from './utils/logger.js';
import { requestId } from './middleware/request-id.js';
import authRoutes from './routes/auth.js';
import authVerifyRoutes from './routes/auth-verify.js';
import authSessionRoutes from './routes/auth-session.js';
import twoFactorRoutes from './routes/two-factor.js';
// 089：第三方登录（GitHub / Microsoft 设备码流）
import authOauthRoutes from './routes/auth-oauth.js';
import deviceRoutes, { pairingRouter } from './routes/device.js';
import clipboardRoutes from './routes/clipboard.js';
import mediaRoutes from './routes/media.js';
import storageRoutes from './routes/storage.js';
// D1：存储后端初始化（local / s3-MinIO），启动期显式调用
import { initStorage } from './utils/storage.js';
// 错误追踪（迁移 086：配置在 system_configs.sentry_dsn，管理台可填；未配置则全程 no-op）
import { initSentry, captureError, flushSentry } from './utils/sentry.js';
import syncRoutes from './routes/sync.js';
import wsRoutes from './routes/ws.js';
import authRefreshRoutes from './routes/auth-refresh.js';
import { startCleanupScheduler } from './db/cleanup.js';
import { startVersionCleanupScheduler } from './utils/versionManager.js';
import { startFileRetentionCleanup } from './services/fileRetentionCleanup.js';
import { startDeviceOnlineSweep, stopDeviceOnlineSweep } from './services/deviceOnlineSweep.js';
import { startOrderCloseSweep, stopOrderCloseSweep } from './services/orderCloseSweep.js';
import { checkAlipayCredentials } from './utils/alipay.js';
import pool from './db/pool.js';
import migrate from './db/migrate.js';
import { csrfProtection, handleGetCsrfToken } from './middleware/csrf.js';
import chunkedUploadRoutes from './routes/chunked-upload.js';
import versionRoutes from './routes/versions.js';
import appRoutes from './routes/app.js';
import { subscriptionCheck, requireFeature, checkDeviceLimit, checkClipboardLimit } from './middleware/subscriptionCheck.js';
import sessionRoutes from './routes/sessions.js';
import notificationRoutes from './routes/notifications.js';
import subscriptionRoutes from './routes/subscriptions.js';
import paymentRoutes from './routes/payments.js';
import paymentWebhookRoutes from './routes/paymentWebhooks.js';
import invoiceRoutes from './routes/invoices.js';
import surveyRoutes from './routes/surveys.js';
import feedbackRoutes from './routes/feedback.js';
import favoritesRoutes from './routes/favorites.js';
import protectionRoutes from './routes/protection.js';
import templatesRoutes from './routes/templates.js';
import templateVariablesRoutes from './routes/templateVariables.js';
import sharedLinksRoutes from './routes/sharedLinks.js';
import searchHistoryRoutes from './routes/searchHistory.js';
import aiProvidersRoutes from './routes/aiProviders.js';
import aiChatRoutes from './routes/aiChat.js';
import aiInlineRoutes from './routes/aiInline.js';
import aiConversationsRoutes from './routes/aiConversations.js';
import workflowRulesRoutes from './routes/workflowRules.js';
import aiMemoriesRoutes from './routes/aiMemories.js';
import aiSettingsRoutes from './routes/aiSettings.js';
// 按模型配置（上下文窗口 / 多模态能力 / 推理协议与等级）：/api/ai/model-settings
import aiModelSettingsRoutes from './routes/aiModelSettings.js';
import { enableQueryMonitoring } from './utils/query-monitor.js';
import { memoryMonitor } from './utils/db-retry.js';
import adminRoutes from './routes/admin/index.js';
import { PERM_CATALOG } from './routes/admin/roles.js';

const app = express();
const server = createServer(app);

// 生产为 nginx 单跳反代（X-Forwarded-For 由 nginx 追加）：只信任最近一跳，
// 使 req.ip 为真实客户端 IP 且不可被伪造的 XFF 头部覆盖（限流按 IP 分桶依赖此设置）
app.set('trust proxy', 1);

// ============================================
// Security Headers
// ============================================
app.use((req, res, next) => {
  // 防止点击劫持
  res.setHeader('X-Frame-Options', 'DENY');
  // 防止MIME类型嗅探
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // XSS保护
  res.setHeader('X-XSS-Protection', '1; mode=block');
  // 引用策略
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // 权限策略
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // CSP（防XSS和数据注入）
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
  // HSTS（生产环境启用）
  if (config.nodeEnv === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// ============================================
// Request ID（请求追踪）
// ============================================
app.use(requestId());

// ============================================
// CORS Configuration (must be BEFORE any API routes)
// ============================================
const corsOptions = {
  origin: function (origin, callback) {
    // 开发环境允许所有来源
    if (config.nodeEnv === 'development') {
      return callback(null, true);
    }

    // 生产环境：白名单（config.js 的 CORS_ORIGINS 覆盖产出数组，
    // 未设置时 config/production.js 给的是逗号分隔字符串，两种都要能处理）
    const rawOrigins = config.cors?.origins || '';
    const allowedOrigins = (Array.isArray(rawOrigins) ? rawOrigins : rawOrigins.split(','))
      .map((s) => String(s).trim())
      .filter(Boolean);
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('CORS not allowed'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  // x-ui-locale：桌面端在**每个请求**上都带（不是只 AI 请求，见 desktop/src/api/client.ts:208），
  // 而它是跨域头 → 漏进 allowedHeaders 会让 preflight 直接失败、连登录都过不去
  // （dev 走 Vite 代理是同源所以看不出来，一直连生产/打包客户端必炸）。
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'x-csrf-token', 'x-csrf-token-v2', 'Idempotency-Key', 'x-request-id', 'x-ui-locale'],
  // 开发环境用短缓存，避免改了配置后浏览器还缓存旧的失败结果
  maxAge: config.nodeEnv === 'development' ? 10 : 86400,
};
app.use(cors(corsOptions));

// ============================================
// CSRF Protection - placed after authenticateToken for protected routes
// ============================================

// CSRF令牌获取端点（必须在CORS中间件之后）
app.get('/api/csrf-token', authenticateToken, handleGetCsrfToken);

// ============================================
// Body Parser with size limits（同时留存 webhook 原始报文）
// ============================================
/**
 * 是否需要留存原始报文（用于 webhook 验签）。
 * 支付宝/微信/Stripe 的回调都必须对**原始字节**验签，重新序列化 req.body 会改变
 * 转义与字段顺序，导致验签必然失败，因此这里按路径/头部判定。
 */
function needsRawBody(req) {
  return req.path.includes('/webhooks/') || Boolean(req.headers['stripe-signature']);
}

/**
 * express 的 verify 回调：在 body 解析**之前**拿到原始 Buffer。
 *
 * ⚠️ 这里曾是一个真实事故：原实现是**自建中间件**在 body parser 之前
 * `req.on('data')` 读流并存成 req.rawBody。但流一旦被读走就耗尽了，
 * 后面的 express.json()/urlencoded() 再也读不到任何数据 —— 实测所有
 * webhook 的 req.body 都是**空对象** `{}`，且不报错。
 *
 * 后果链：req.body 为空 → 支付宝回调取不到 out_trade_no / trade_status
 * → 订单永远不会被标记为已支付（用户付了钱，订阅不开通，且静默无日志）。
 *
 * 正确做法是用 body parser 自带的 verify 钩子（它在解析前拿到 buf，
 * 且不影响正常解析），已用 `tmp/probe-rawbody.mjs` 复现并验证修复。
 */
const captureRawBody = (req, _res, buf) => {
  if (needsRawBody(req) && buf && buf.length) {
    req.rawBody = buf.toString('utf8');
  }
};

// 应用内反馈支持最多 20MB 附件（base64 后约 27MB），全局 10MB 上限会先 413。
// 在全局解析器之前为 /api/feedback 单独放宽上限（express.json 对已解析的 req._body 自动跳过）。
app.use(
  '/api/feedback',
  express.json({
    limit: process.env.FEEDBACK_JSON_BODY_LIMIT || '32mb',
    verify: captureRawBody,
  })
);
app.use(express.json({ limit: config.jsonBodyLimit, verify: captureRawBody }));
app.use(express.urlencoded({ extended: false, limit: config.jsonBodyLimit, verify: captureRawBody }));

// Disable X-Powered-By
app.disable('x-powered-by');

// ============================================
// Request Timeout Middleware
// ============================================
// 所有请求超时设置（防止挂起请求消耗资源）
const REQUEST_TIMEOUT = parseInt(process.env.REQUEST_TIMEOUT) || 30000; // 默认30秒

app.use((req, res, next) => {
  // SSE 长连接豁免：/api/ai/chat 是最长 30 分钟的流（aiChat.js upstreamTimer），
  // 上游长思考/工具间隙 30s 无输出属正常；此前无豁免会被 req.destroy() 掐断，
  // 前端读到干净 done 走正常结束 —— "卡一会儿自己断掉、无错误"即来自此处。
  // 心跳（aiChat.js SSE :ping 15s）会持续喂饱 socket，此处豁免是第二道保险。
  const url = req.originalUrl || req.url || '';
  const isAiChatStream = url.includes('/api/ai/chat');
  // 设置请求超时
  req.setTimeout(REQUEST_TIMEOUT, () => {
    if (isAiChatStream) return;
    if (!res.headersSent) {
      logger.warn('Request timeout', {
        path: req.path,
        method: req.method,
        timeout: REQUEST_TIMEOUT,
      });
      res.status(408).json({ error: 'Request timeout' });
    }
    req.destroy();
  });

  // 响应超时（如果请求处理时间超过限制）
  const timeout = setTimeout(() => {
    if (!res.headersSent) {
      logger.warn('Response timeout', {
        path: req.path,
        method: req.method,
      });
      res.status(408).json({ error: 'Response timeout' });
    }
  }, REQUEST_TIMEOUT);

  res.on('finish', () => {
    clearTimeout(timeout);
  });

  next();
});

// ============================================
// Request Logging
// ============================================
// app.use(requestLogger);
app.use(metricsMiddleware);

// ============================================
// Memory Monitor (内存使用监控)
// ============================================
app.use(memoryMonitor);

// ============================================
// Response Compression（响应压缩 - 减少带宽占用）
// ============================================
app.use(compression({
  filter: (req, res) => {
    // 不压缩 WebSocket 升级请求
    if (req.headers['upgrade']) return false;
    // 不压缩 SSE 流式响应：text/event-stream 被 gzip 缓冲后只能在响应结束时一次性下发，
    // 会导致 AI 思考过程与回答"一下子蹦出来"，破坏逐字流式体验。
    // 注意：compression 的 filter 在路由处理之前执行，此时响应头尚未设置，
    // res.getHeader('Content-Type') 永远拿不到 text/event-stream，因此必须按请求 URL 判断。
    const url = req.originalUrl || req.url || '';
    if (url.includes('/api/ai/chat')) return false;
    // 兜底：若响应头已显式声明 SSE 也不压缩（部分场景下 originalUrl 不含路径时生效）
    if (res.getHeader('Content-Type') === 'text/event-stream') return false;
    return compression.filter(req, res);
  },
  threshold: 1024, // 仅压缩大于 1KB 的响应
}));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 启动日志与 banner 的版本号统一取自 package.json，避免两处硬编码漂移
const { version: SERVER_VERSION } = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')
);

// ============================================
// Static Files (Terms of Service, Privacy Policy)
// ============================================
// __dirname = <server 根>/src，法务页在 <server 根>/views 与 <server 根>/public，
// 均只需上溯一级。原 `../../views` 会解析到仓库根的 src/views（该目录从不存在），
// 导致 /privacy-policy.html 等**全部 404**（商店上架要求隐私政策必须有可访问 URL）。
app.use(express.static(path.join(__dirname, '../views')));
app.use(express.static(path.join(__dirname, '../public')));

// ============================================
// Health Check（增强版 - 符合 Kubernetes 标准）
// ============================================
// 存活探针（Liveness Probe）：检查进程是否崩溃，总是返回 200
app.get('/api/health', async (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// 就绪探针（Readiness Probe）：检查依赖是否可用
app.get('/api/ready', async (req, res) => {
  const checks = {
    database: false,
    redis: false,
    filesystem: false,
  };

  const details = {};

  // 1. 检查数据库
  try {
    await pool.query('SELECT 1');
    checks.database = true;
    details.database = 'connected';
  } catch (err) {
    details.database = `error: ${err.message}`;
  }

  // 2. 检查 Redis (reuse existing client)
  if (process.env.REDIS_HOST) {
    try {
      const client = await getRedisClient();
      if (client) {
        const pong = await client.ping();
        checks.redis = true;
        details.redis = 'connected';
      } else {
        details.redis = 'client not available';
      }
    } catch (err) {
      details.redis = `error: ${err.message}`;
    }
  } else {
    checks.redis = true; // Redis 未配置，视为通过
    details.redis = 'not configured';
  }

  // 3. 检查文件系统（上传目录）
  try {
    const fs = await import('fs/promises');
    // CO-01: config.upload.dir 在任何环境配置中都未定义（config.upload.dir === undefined），
    // fs.access(undefined) 会抛 TypeError 导致 /api/ready 恒 503，此处加兜底
    await fs.access(config.upload.dir || './uploads', fs.constants.W_OK);
    checks.filesystem = true;
    details.filesystem = 'writable';
  } catch (err) {
    details.filesystem = `error: ${err.message}`;
  }

  // 判断是否就绪
  const isReady = Object.values(checks).every(v => v === true);
  const statusCode = isReady ? 200 : 503;

  res.status(statusCode).json({
    status: isReady ? 'ready' : 'not ready',
    timestamp: new Date().toISOString(),
    checks,
    details,
  });
});

// ============================================
// Metrics (JSON + Prometheus)
// CO-03: 端点鉴权 —— Prometheus 抓取用 Bearer METRICS_TOKEN 直通；
// 其余请求要求 authenticateToken + requireRole(50)（admin 及以上）。
// 安全修正（原「脏状态」第 3 条）：此前未注入 METRICS_TOKEN 时回退到写死在代码里的
// 'clipsync-metrics-dev-token'，生产环境等同于公开口令。现改为 fail-closed ——
// 生产环境缺失该变量时禁用 metrics 端点并返回 503，绝不静默使用默认值。
// ============================================
const METRICS_TOKEN = (() => {
  const fromEnv = process.env.METRICS_TOKEN;
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'production') {
    logger.error('[metrics] METRICS_TOKEN 未配置，生产环境已禁用 /api/metrics');
    return null;
  }
  // 非生产环境保留 dev 默认值，便于本地开发
  return 'clipsync-metrics-dev-token';
})();

function metricsAuth(req, res, next) {
  // P0-C/C1：原此处的 `if (process.env.NODE_ENV === 'test') return next()` 已删除——
  // 它让 /api/metrics 在测试里完全匿名，下面的 METRICS_TOKEN 直通与 requireRole(50)
  // 两条真实分支从未被任何用例穿过。现在测试须显式带凭据（见 tests/security.test.js）。
  // 生产环境未配置 token：直接拒绝，不放行也不回退默认值
  if (!METRICS_TOKEN) {
    return res.status(503).json({ error: 'metrics disabled: METRICS_TOKEN not configured' });
  }
  const header = req.headers.authorization || '';
  if (header === `Bearer ${METRICS_TOKEN}`) {
    return next();
  }
  authenticateToken(req, res, () => requireRole(50)(req, res, next));
}

app.get('/api/metrics', metricsAuth, (req, res) => {
  res.json(getMetrics());
});

app.get('/api/metrics/prometheus', metricsAuth, (req, res) => {
  res.setHeader('Content-Type', 'text/plain; version=0.0.4');
  res.send(getPrometheusMetrics());
});

// ============================================
// Admin API（RB-08：慢查询/连接池端点已归位 routes/admin/index.js，走统一 RBAC 链）
// ============================================

// ============================================
// API Routes（全局速率限制）
// ============================================
app.use('/api/auth', authRoutes);
// 2026-10-25 复审：auth-password.js / auth-profile.js 整文件为被 auth.js 先挂载遮蔽的死路由
// （两者全部路径与 auth.js 重复且实现漂移，如 /reactivate 竟未挂 authenticateToken），已删除。
app.use('/api/auth', authVerifyRoutes);
app.use('/api/auth', authSessionRoutes);
app.use('/api/auth', authRefreshRoutes);
app.use('/api/auth', twoFactorRoutes);
app.use('/api/auth/oauth', authOauthRoutes);
// 二维码扫码配对：init 需登录(Bearer)，redeem 匿名(扫码设备无 token) → 独立挂载，不挂全局 authenticateToken/csrf
// 必须注册在下方认证版 /api/devices 之前，否则匿名 redeem 会被全局 authenticateToken 拦截返回 401
app.use('/api/devices', apiLimiter, pairingRouter);

// WebSocket CSRF token 签发（GET + Bearer，REST csrf 对 GET 自动放行，无需挂 csrfProtection）
app.use('/api/ws', authenticateToken, apiLimiter, wsRoutes);

app.use('/api/devices', authenticateToken, apiLimiter, csrfProtection, subscriptionCheck, checkDeviceLimit, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, deviceRoutes);
app.use('/api/clipboard', authenticateToken, maintenanceGuard, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, clipboardRoutes);
app.use('/api/media', authenticateToken, maintenanceGuard, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, mediaRoutes);
app.use('/api/sync', authenticateToken, maintenanceGuard, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, syncRoutes);
// 存储用量查询（F0.3）：中间件组合与 media 路由对齐（csrf 对 GET/Bearer 自动放行）
app.use('/api/storage', authenticateToken, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, storageRoutes);

// CO-12：上传接口独立限流（阈值由管理台 rate_limit_upload_per_min 运行时可调）
app.use('/api/upload', authenticateToken, maintenanceGuard, uploadLimiter, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, chunkedUploadRoutes);

app.use('/api/versions', authenticateToken, apiLimiter, csrfProtection, subscriptionCheck, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, versionRoutes);

app.use('/api/app', apiLimiter, appRoutes);

// 会话管理路由
app.use('/api/sessions', authenticateToken, apiLimiter, csrfProtection, sessionRoutes);

// 通知偏好路由
app.use('/api/notifications', authenticateToken, apiLimiter, csrfProtection, notificationRoutes);

// 订阅管理路由
// GET /plans 是公开目录（匿名可读），其余端点路由内部已逐条挂 authenticateToken；
// 这里在挂载层为「非公开端点」补齐认证，保证 csrfProtection 位于 authenticateToken 之后，
// 同时不误伤匿名 GET /plans。
const subscriptionsAuth = (req, res, next) => {
  const isPublicPlans =
    (req.method === 'GET' || req.method === 'HEAD') && /^\/plans\/?$/.test(req.path);
  if (isPublicPlans) return next();
  return authenticateToken(req, res, next);
};
app.use('/api/subscriptions', apiLimiter, subscriptionsAuth, csrfProtection, subscriptionRoutes);

// ============================================
// 支付渠道回调（必须在任何认证中间件之前挂载）
// ============================================
// 调用方是支付宝/Stripe 的服务器：它们没有本站 JWT、也不会带 CSRF token。
// 因此这里**只能**靠渠道签名验签 + 幂等来防护，绝不能挂
// authenticateToken / csrfProtection —— 挂了就必然 401/403，回调永远进不来。
//
// 历史事故：这些 handler 原先定义在 payments.js 内，而 payments.js 挂在
// /api/payments 下并统一加了上述两个中间件，导致
//   POST /api/webhooks/alipay          → 404（路由不存在）
//   POST /api/payments/webhooks/alipay → 401（被鉴权拦住）
// 两处都不可达，真实支付无法完成（详见 routes/paymentWebhooks.js 注释）。
//
// 仅保留 apiLimiter 防刷（限额宽松，不会挡住渠道重试）。
app.use('/api/webhooks', apiLimiter, paymentWebhookRoutes);

// 支付管理路由（需登录：下单、查单、退款等）
app.use('/api/payments', apiLimiter, authenticateToken, csrfProtection, paymentRoutes);

// 发票管理路由
app.use('/api/invoices', apiLimiter, authenticateToken, csrfProtection, invoiceRoutes);
app.use('/api/surveys', apiLimiter, authenticateToken, csrfProtection, surveyRoutes);

// 应用内反馈工单（桌面端「设置 → 关于 ClipSync → 发送反馈」）：中间件组合与
// /api/ai/settings 对齐（authenticateToken + apiLimiter + 真 CSRF）；路由内部另挂
// 工单专用限流 feedbackLimiter 防刷。落库为主、发企业邮箱尽力而为。
app.use('/api/feedback', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, feedbackRoutes);

// 收藏夹管理路由
app.use('/api/favorites', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, favoritesRoutes);

// 统一保护级别路由
app.use('/api/protection', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, protectionRoutes);

// 模板库路由（免费功能，不挂 subscriptionCheck）
app.use('/api/templates', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, templatesRoutes);

// 模板全局变量路由（免费功能，不挂 subscriptionCheck）
app.use('/api/template-variables', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, templateVariablesRoutes);

// 搜索历史路由（免费功能，不挂 subscriptionCheck）
app.use('/api/search-history', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, searchHistoryRoutes);

// AI 供应商 & 聊天代理路由（免费功能，不挂 subscriptionCheck）
// /api/ai/providers, /api/ai/presets 由 aiProvidersRoutes 处理；
// /api/ai/chat 由 aiChatRoutes 处理（SSE 流式）；
// 注意：aiProviders/aiChat 路由内部自带 /providers、/chat 前缀，故挂在 /api/ai 即可；
// 而 aiConversationsRoutes 内部以根 / 定义（list=GET /、create=POST /、detail=GET /:id…），
// 必须挂在 /api/ai/conversations 才能与前端调用的 /api/ai/conversations 对齐，否则全部 404。
// 四个挂载点统一受 enable_ai_agent 开关强制：关闭时服务端直接 403（featureFlags.requireFlag）。
const aiFlagGuard = requireFlag('enable_ai_agent', 'AI 助手已由管理员关闭，如需使用请联系管理员开启');
app.use('/api/ai', authenticateToken, apiLimiter, csrfProtection, superAdminAudit, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiProvidersRoutes, aiChatRoutes);

// 对话路由：单独挂子路径 /api/ai/conversations（与前端路径一致）。
app.use('/api/ai/conversations', authenticateToken, apiLimiter, csrfProtection, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiConversationsRoutes);

// 内联 AI（单轮非会话非流式）：桌面页内结果卡直接调用，不进侧栏消息流
app.use('/api/ai/inline', authenticateToken, apiLimiter, csrfProtection, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiInlineRoutes);

// 工作流规则引擎路由（任务 #237）：「当…时自动…」
app.use('/api/workflow-rules', authenticateToken, apiLimiter, csrfProtection, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, workflowRulesRoutes);

// AI 长程记忆路由（单独子路径，避免与 /api/ai/conversations 的 / 与 /:id 冲突）
app.use('/api/ai/memories', authenticateToken, apiLimiter, csrfProtection, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiMemoriesRoutes);

// AI 用户偏好设置（默认供应商/模型/模式/思考/并行等，入库持久化）
app.use('/api/ai/settings', authenticateToken, apiLimiter, csrfProtection, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiSettingsRoutes);

// 按模型配置（需求：模型不只有名字 —— 上下文窗口/最大输出/多模态能力/推理协议与等级，
// 全部按模型可配置且可改）：中间件组合与 /api/ai/settings 对齐。
// 注意：/api/ai （上一处挂载）先于本行注册，其 router 不匹配 /model-settings 时自然落到这里。
app.use('/api/ai/model-settings', authenticateToken, apiLimiter, csrfProtection, aiFlagGuard, (req, res, next) => {
  req.userId = req.user.userId;
  next();
}, aiModelSettingsRoutes);

// 分享链接路由（免费功能）。公开取用 /public/:token 无登录，故鉴权在路由内逐条处理；
// 此处仅挂 apiLimiter，csrf 对 GET/Bearer 自动放行。
app.use('/api/shared-links', apiLimiter, sharedLinksRoutes);

// 后台管理 API（Admin Console · T-A1）：authenticateToken/requireRole(50)/superAdminAudit 由 router 内部统一挂载
// AN-07：/api/admin 此前未挂任何限流（管理面裸奔）——现挂 adminLimiter（按 IP 100 次/分钟，
// 与客户端 apiLimiter 独立计数互不影响）；高危写操作在 routes/admin/index.js 内再叠加 adminStrictLimiter。
app.use('/api/admin', adminLimiter, adminRoutes);

// ============================================
// 404 Handler
// ============================================
app.use((req, res) => {
  logger.warn('404 Not Found', { method: req.method, url: req.url, ip: req.ip });
  res.status(404).json({ error: 'Endpoint not found' });
});

// ============================================
// Error Handler
// ============================================
app.use(errorLogger);
app.use((err, req, res, next) => {
  // CORS错误
  if (err.message === 'CORS not allowed') {
    return res.status(403).json({ error: 'CORS request rejected' });
  }

  // JSON解析错误
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON in request body' });
  }

  // 请求体过大
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large' });
  }

  // 其他错误
  const statusCode = err.statusCode || 500;
  // 只上报服务端错误（5xx）；4xx 是客户端用法问题，进来会淹没真实故障。
  // 未配置 Sentry 时 captureError 是 no-op。
  if (statusCode >= 500) {
    captureError(err, { path: req.path, method: req.method, statusCode, requestId: req.requestId ?? req.id });
  }
  res.status(statusCode).json({
    error: config.nodeEnv === 'production' ? 'Internal server error' : err.message,
  });
});

// ============================================
// Setup WebSocket & Start Server (skip in test environment)
// ============================================
let wss = null;

// P4 修复：多进程集群，充分利用多核（默认关闭，CLUSTER_WORKERS=1 或不设置）。
// CLUSTER_WORKERS=auto → 按 CPU 核心数 fork；= N → 固定 N 个 worker。
const clusterWorkersEnv = process.env.CLUSTER_WORKERS;
const CLUSTER_WORKERS = clusterWorkersEnv === 'auto' ? 'auto' : (parseInt(clusterWorkersEnv, 10) || 1);
const isClusteredPrimary = cluster.isPrimary && CLUSTER_WORKERS !== 1;

if (isClusteredPrimary) {
  const n = CLUSTER_WORKERS === 'auto' ? cpus().length : CLUSTER_WORKERS;
  // 每个 worker 的 DB 连接池上限 = 总上限 / worker 数，避免 N 个 worker 总连接数超过 PG max_connections
  const totalPool = parseInt(process.env.DB_POOL_MAX, 10) || 50;
  process.env.DB_POOL_MAX = String(Math.max(5, Math.floor(totalPool / n)));
  logger.info(`[cluster] Primary forking ${n} workers (per-worker DB_POOL_MAX=${process.env.DB_POOL_MAX})`);
  for (let i = 0; i < n; i++) cluster.fork();
  cluster.on('exit', (worker, code, signal) => {
    logger.warn(`[cluster] worker ${worker.process.pid} exited (${signal || code}), restarting`);
    cluster.fork();
  });
}

if (!isClusteredPrimary) {
  (async () => {
    try {
      logger.info('[migration] Running database migrations before starting server...');
      await migrate();
      logger.info('[migration] Database migrations completed successfully');
    } catch (err) {
      logger.error('[migration] Database migration failed:', { error: err.message, stack: err.stack });
      process.exit(1);
    }

    // ============================================
    // 错误追踪初始化（迁移 086 的 system_configs.sentry_dsn）：
    // 放在**迁移之后、存储初始化之前** —— 这样后面 initStorage 之类的启动期故障也能被上报。
    // 未配置 DSN 时不加载 SDK、本调用为 no-op；任何失败都只 warn，绝不阻断启动。
    // 局限：cluster worker 不走本分支（它们不跑迁移），故多进程部署下追踪只在 primary 生效。
    // ============================================
    try {
      await initSentry();
    } catch (err) {
      logger.warn('[sentry] 初始化异常，已忽略', { error: err.message });
    }

    // ============================================
    // D1 存储后端初始化（此前 initStorage 全仓零调用点，
    // 导致设 STORAGE_TYPE=s3 时 s3Client 为 null，首次上传才崩）。
    // 放在迁移之后、监听之前：配置错误（如缺 bucket/凭据）在启动期暴露。
    // ============================================
    try {
      await initStorage();
    } catch (err) {
      logger.error('[storage] 存储后端初始化失败:', { error: err.message, stack: err.stack });
      process.exit(1);
    }

    // ============================================
    // AF-53 权限键启动自检（不阻断启动）：
    // 路由模块均为顶层 import（requirePerm 工厂调用即登记），到此登记已完成。
    // 对比 PERM_CATALOG 与实际登记的键，找出「目录有键、代码无承载端点」的死键。
    // ============================================
    const registeredKeys = getRegisteredPermKeys();
    const orphanPermKeys = PERM_CATALOG.filter((p) => !registeredKeys.has(p.permKey));
    if (orphanPermKeys.length > 0) {
      for (const perm of orphanPermKeys) {
        logger.warn('[perm-audit] 权限键无承载端点', { key: perm.permKey });
      }
      logger.warn('[perm-audit] 权限键自检完成', {
        total: PERM_CATALOG.length,
        registered: registeredKeys.size,
        orphan: orphanPermKeys.map((p) => p.permKey),
      });
    }

    // ============================================
    // H1 支付凭据启动自检（不阻断启动，2026-09-29 审计）
    //
    // 「有 appId + 私钥」与「回调能验签」是两套独立判定。半配置（尤其把
    // **应用公钥**误当**支付宝公钥**填）会稳定造成「用户付了真钱、订阅永远不开」，
    // 全链路只留一行 error 日志。
    //
    // 这里只记日志、绝不 process.exit：支付只是站点的一个功能，凭据坏了不该让整个 API
    // 起不来；真正的兜底是 create-order 的闸（缺公钥直接 503 拒收钱）。
    // ============================================
    try {
      const alipayCheck = checkAlipayCredentials();
      // 测试进程本就不配支付凭据，报 ERROR 会训练人忽略红灯（判据仪器问题），
      // 故测试环境降为 warn；生产/开发仍按 error 处理。
      const logProblem = process.env.NODE_ENV === 'test' ? logger.warn.bind(logger) : logger.error.bind(logger);
      if (alipayCheck.ok) {
        logger.info('[alipay] 凭据自检通过（APP_ID / 应用私钥 / 支付宝公钥均可用）');
      } else {
        for (const problem of alipayCheck.problems) {
          logProblem(`[alipay] 凭据自检未通过：${problem}`);
        }
        logProblem('[alipay] 结论：create-order 将拒绝支付宝渠道（绝不收自己无法验签回调的钱）');
      }
    } catch (err) {
      logger.error('[alipay] 凭据自检自身异常（不影响启动）', { error: err.message });
    }

    if (process.env.NODE_ENV !== 'test') {
      wss = setupWebSocket(server);

      server.listen(config.port, config.host, () => {
    logger.info('ClipSync Server started', {
      version: SERVER_VERSION,
      host: config.host,
      port: config.port,
      env: config.nodeEnv,
      pid: process.pid,
    });

    logger.info(`
  ╔══════════════════════════════════════════╗
  ║          ClipSync Server v${SERVER_VERSION}          ║
  ╠══════════════════════════════════════════╣
  ║  HTTP:  http://${config.host}:${config.port}          ║
  ║  WS:    ws://${config.host}:${config.port}/ws          ║
  ║  Env:   ${config.nodeEnv.padEnd(27)}║
  ╚══════════════════════════════════════════╝
    `);

    // Start periodic cleanup of expired items
    startCleanupScheduler();

    // 版本历史自动清理：服务端已在 PUT /api/clipboard/:id 覆盖前自动落版本，
    // 若无人清理 file_versions 会随每次内容变更无上限膨胀（autoCleanupInterval 此前零引用）
    startVersionCleanupScheduler();

    // 文件保留期自动清理（F3.3）：按套餐 file_retention_days 删除过期 file 条目
    // （DB 行 + 磁盘文件），顺带清扫分片/上传临时目录的 24h 遗留物
    startFileRetentionCleanup();

    // 设备离线扫描（AF-50）：WS 非优雅退出（重启/崩溃）时 close 处理器不执行，
    // is_online 残留 true；每 60s 将心跳超过 device_offline_timeout_minutes 的设备置离线
    startDeviceOnlineSweep();

    // 订单超时自动关单（AF-15）：每小时把创建超过 24h 仍 pending 的订单置 cancelled，
    // metadata.auto_closed='timeout_unpaid' 留痕 + 逐单写审计日志
    startOrderCloseSweep();

    // 启用查询性能监控（非生产环境或明确启用时）
    if (config.nodeEnv !== 'production' || process.env.ENABLE_QUERY_MONITORING === 'true') {
      enableQueryMonitoring();
    }
  });
    }
  })();
}

// ============================================
// Graceful Shutdown（增强版）
// ============================================
async function gracefulShutdown(signal) {
  logger.info(`${signal} received. Shutting down gracefully...`);

  // P3（2026-10-25 审计）：强制退出保险必须最先注册——原实现把 setTimeout 写在
  // 函数末尾 process.exit(0) 之后，永远执行不到；若下方任一 await（如 pool.end）
  // 挂起，进程将永久无法退出。现在：10 秒内正常路径自己退出并 clearTimeout；
  // 超时则强杀，保证 SIGTERM/SIGINT 总能在有限时间内完成关停。
  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref?.(); // 不阻止正常退出路径的 event loop 收束

  // 集群模式：主进程先终止所有 worker（P4），worker 各自执行优雅退出
  if (cluster.isPrimary) {
    for (const id in cluster.workers) {
      try { cluster.workers[id].kill('SIGTERM'); } catch { /* ignore */ }
    }
  }

  // 1. 停止接受新连接
  server.close(() => {
    logger.info('HTTP server closed (no longer accepting connections)');
  });

  // 1.5 停止后台定时任务（设备离线扫描 AF-50 / 订单超时关单 AF-15），避免 shutdown 期间 timer 挂住进程
  stopDeviceOnlineSweep();
  stopOrderCloseSweep();

  // 2. 通知所有 WebSocket 客户端准备重连
  try {
    await gracefulShutdownWs(10000); // 等待 10 秒让客户端重连
  } catch (err) {
    logger.warn('WebSocket graceful shutdown error:', { error: err.message });
  }

  // 3. 关闭 WebSocket 服务器
  if (wss) {
    wss.close(() => {
      logger.info('WebSocket server closed');
    });
  } else {
    logger.info('WebSocket server not started in this process (master/cluster primary)');
  }

  // 4. 关闭数据库连接池
  try {
    await pool.end();
    logger.info('Database pool closed');
  } catch (err) {
    logger.error('Error closing database pool:', { error: err.message });
  }

  // 5. 关闭 Redis 连接
  try {
    const { closeRedisClient } = await import('./utils/redis-client.js');
    await closeRedisClient();
    logger.info('Redis client closed');
  } catch (err) {
    logger.error('Error closing Redis client:', { error: err.message });
  }

  // 6. 关闭 WebSocket Redis Pub/Sub
  try {
    const { closeWsRedisPubSub } = await import('./utils/ws-redis-pubsub.js');
    await closeWsRedisPubSub();
    logger.info('WebSocket Redis Pub/Sub closed');
  } catch (err) {
    logger.error('Error closing WebSocket Redis Pub/Sub:', { error: err.message });
  }

  logger.info('Graceful shutdown complete, exiting...');
  clearTimeout(forceExitTimer);
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// 未捕获异常处理
process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception', {
    message: err.message,
    stack: err.stack,
  });
  // 先把事件交给追踪再关停：flush 自带超时，绝不因追踪而卡住退出
  captureError(err, { scope: 'uncaughtException' });
  flushSentry(2000).finally(() => gracefulShutdown('uncaughtException'));
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Rejection', {
    reason: reason?.toString() || reason,
  });
  captureError(reason, { scope: 'unhandledRejection' });
});

export { app, server };
