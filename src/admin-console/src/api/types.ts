/**
 * Admin Console 领域类型 —— 前后端共同契约（单一来源）
 *
 * 响应壳：{ code: 0, data: T, message?: string }
 * 错误壳：{ code: number, message: string }（HTTP 状态码照常 4xx/5xx）
 * 分页壳：data = { list: T[], total: number, page: number, pageSize: number }
 * 查询参数：?page=&pageSize=&q=&sort=
 *
 * 后端实现（src/server/src/routes/admin/*）的字段必须与本文件逐字段一致；
 * 字段名取自真实迁移（users / payment_orders / user_subscriptions / audit_logs / roles / permissions）。
 */

// ───────────────────────── 通用壳 ─────────────────────────

export interface ApiResp<T> {
  code: 0;
  data: T;
  message?: string;
}

export interface ApiErrorBody {
  code: number;
  message: string;
  /**
   * 部分 409 带**机器可读**的原因码，客户端据此做二次确认等分支：
   * `CONTENT_WILL_BE_DELETED`（解绑设备会连带删内容）、`CLIP_COUNT_MISMATCH`（合并账号的内容计数闸）、
   * `HAS_PAID_ORDER`、`INVOICE_VOID`、`ALREADY_SUBSCRIBED`、`NOTHING_TO_SHORTEN` 等。
   * ⚠️ mock 层也必须带上它，否则 mock 模式下的多步确认走不出来（2026-10-07 实测）。
   */
  reason?: string;
}

export interface PageData<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ListParams {
  page: number;
  pageSize: number;
  q?: string;
  sort?: string;
}

// ───────────────────────── 用户域 ─────────────────────────

export type UserStatus = 'active' | 'disabled';
/** users.registration_status：signup_waitlist 开关期间注册的用户为 waitlist（待管理员审批） */
export type RegistrationStatus = 'approved' | 'waitlist';
export type PlanKey = 'free' | 'pro' | 'enterprise';
/** user_subscriptions.status */
export type SubscriptionStatus = 'active' | 'canceled' | 'past_due' | 'expired' | 'trialing';
/** user_subscriptions.billing_cycle */
export type BillingCycle = 'monthly' | 'yearly';

export interface Subscription {
  plan: PlanKey;
  /** AF-10：订阅行 id（user_subscriptions.id）；无订阅行为 undefined */
  id?: string;
  billingCycle: BillingCycle | null;
  status: SubscriptionStatus;
  /** YYYY-MM-DD */
  currentPeriodEnd: string | null;
  autoRenew: boolean;
  trialDaysLeft?: number;
}

export interface AdminUser {
  id: string;
  /** 打码手机号，如 138****2765（明文仅后端可解） */
  phone: string;
  nickname: string;
  email?: string;
  isActive: boolean;
  registrationStatus: RegistrationStatus;
  status: UserStatus;
  subscription: Subscription;
  deviceCount: number;
  /** 累计消费（元） */
  totalSpent: number;
  orderCount: number;
  roleId: string | null;
  /** YYYY-MM-DD */
  createdAt: string;
  lastActiveAt?: string | null;
  lastActiveDesc?: string;
  riskFlag?: string | null;
  /**
   * 2026-10-05（迁移 084）：单用户配额覆盖。`null` = 没有覆盖、全部沿用套餐值。
   * 键值 `null` 表示该项**不限**。见 POST /api/admin/users/:id/limits。
   */
  limitOverrides?: LimitOverrides | null;
}

/** 单用户配额覆盖（稀疏补丁）：键缺失 = 沿用套餐；值为 null = 该项不限 */
export interface LimitOverrides {
  max_file_size_mb?: number | null;
  max_storage_mb?: number | null;
  max_files_per_clip?: number | null;
  file_retention_days?: number | null;
}

export interface Device {
  id: string;
  name: string;
  platform: string;
  os?: string;
  status: 'online' | 'offline';
  lastActiveAt?: string | null;
}

export interface UserDetail {
  user: AdminUser;
  devices: Device[];
  recentAuditLogs: AuditLog[];
}

export interface UserListParams extends ListParams {
  plan?: PlanKey | 'all';
  status?: UserStatus | 'waitlist' | 'all';
  /** 注册时间范围 */
  registeredIn?: '7d' | '30d' | 'all';
}

export interface UpdateUserStatusPayload {
  status: UserStatus;
  /** 危险操作原因（写入审计日志），停用时必填 */
  reason?: string;
}

// ───────────────────────── 订单域 ─────────────────────────

/** payment_orders.status */
export type OrderStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';
export type PaymentChannel = 'wechat' | 'alipay' | 'stripe';

export interface Order {
  /** payment_orders.order_no，如 ORD1755...；支付宝侧的 out_trade_no 就是这个值 */
  orderNo: string;
  /**
   * payment_orders.out_trade_no —— 后端 create-order/subscribe **从不写这一列**，
   * 真实数据恒为空串（旧注释「payment_orders.out_trade_no」会让人误以为有值）。
   * 展示须回退占位，检索请直接按订单号（它就是发给支付宝的商户单号）。
   */
  outTradeNo: string;
  /** 第三方流水号 */
  transactionId: string | null;
  userId: string;
  /** 列表展示用打码标识（昵称或手机号） */
  userLabel: string;
  /**
   * 展示文案，如 "专业版 · 年付"。两个已知数据缺口（服务端 mapOrderRow）：
   *  ① 未履约订单：无 subscription_id 且旧建单不写 plan_id → 恒为空串
   *     （2026-09-19 起 create-order 已补写 plan_id，历史 pending 单仍为空）；
   *  ② 计费周期取自关联订阅：新订在履约前订阅还不存在 → 年付单也会显示「月付」。
   */
  planLabel: string;
  channel: PaymentChannel;
  currency: string;
  /** 订单金额（元） */
  amount: number;
  /** 已退款金额（元） */
  refundAmount: number | null;
  status: OrderStatus;
  /**
   * 关单溯源（服务端从 metadata 派生的只读标量，**不下发 metadata 原文**）：
   * 'timeout_unpaid' = orderCloseSweep 超时未支付自动关单；null = 非自动关单。
   * 缺失时展示层不得默认成「超时未支付」——那会把渠道关单说成用户没付钱。
   */
  autoClosed?: string | null;
  /** true = 渠道侧关单（支付宝 TRADE_CLOSED 通知，M6 起写入 metadata.closed_by_channel） */
  closedByChannel?: boolean;
  /** true = 渠道报告已付款、本地订单仍 pending（orderCloseSweep 查单发现，属异常到账） */
  channelReportsPaid?: boolean;
  createdAt: string;
  paidAt: string | null;
}

export interface OrderListParams extends ListParams {
  status?: OrderStatus | 'all';
  channel?: PaymentChannel | 'all';
  dateFrom?: string;
  dateTo?: string;
}

export interface RefundPayload {
  /**
   * 退款金额（元）——**恒等于订单金额**（2026-09-20 口径收敛）。
   * 管理台已改接真实渠道退款：一期只做全额，部分金额会被服务端以
   * 400 PARTIAL_REFUND_NOT_SUPPORTED 拒绝，旧的「记账式部分退款」语义不复存在。
   * 字段保留只为对齐后端契约，UI 侧已无金额输入（RefundModal 只读展示全额）。
   */
  amount: number;
  /** 退款原因（必填，写入审计日志） */
  reason: string;
}

// ───────────────────────── 审计域 ─────────────────────────

export type AuditResult = 'success' | 'failed';

export interface AuditLog {
  id: string;
  operator: string;
  operatorRole?: 'super_admin' | 'admin' | 'user' | null;
  userId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  /** 详情摘要，如 amount=9.90, reason="用户重复支付" */
  details: string;
  ipAddress: string;
  userAgent?: string | null;
  status: AuditResult;
  /** 敏感操作（前端红底高亮） */
  sensitive: boolean;
  /** YYYY-MM-DD HH:mm:ss */
  createdAt: string;
}

export interface AuditLogListParams extends ListParams {
  action?: string;
  operator?: string;
  /** AN-11：操作者级别筛选（super_admin / admin / user），all=不过滤 */
  actorLevel?: AuditActorLevel | 'all';
  result?: AuditResult | 'all';
  ip?: string;
  dateFrom?: string;
  dateTo?: string;
}

// ─────────────────────── AN-12 管理员会话域 ───────────────────────

/** 管理角色（roles.level >= 50）活跃会话（user_sessions JOIN users + roles） */
export interface AdminSession {
  id: string;
  userId: string;
  nickname: string;
  /** 打码手机号 */
  phone: string;
  roleKey: 'super_admin' | 'admin' | 'user' | null;
  deviceName: string;
  deviceType: string;
  platform: string;
  ipAddress: string;
  userAgent?: string | null;
  /** YYYY-MM-DD HH:mm:ss（登录时间） */
  createdAt: string | null;
  /** YYYY-MM-DD HH:mm:ss（最近活跃，取 updated_at） */
  lastActiveAt: string | null;
  /** 请求者自己的会话（前端禁用「下线」防自锁） */
  isCurrent: boolean;
}

/** 会话列表查询参数（与 ListParams 同型；独立命名保留语义） */
export type AdminSessionListParams = ListParams;


// ─────────────────────── 角色权限域 ───────────────────────

export interface Role {
  id: string;
  roleKey: string;
  name: string;
  /** 级别：低级别不可管理高级别 */
  level: number;
  memberCount: number;
  isBuiltIn: boolean;
  isDefault?: boolean;
  description?: string;
  permissions: string[];
}

export type PermissionCategory =
  | 'users_devices'
  | 'subscriptions_orders'
  | 'audit_security'
  | 'operations'
  /** RB-11：AI 工具能力组（ai.* 键，均非 superAdminOnly） */
  | 'ai';

export interface Permission {
  permKey: string;
  name: string;
  category: PermissionCategory;
  description?: string;
  /** 仅 super_admin 可持有/管理 */
  superAdminOnly?: boolean;
}

// ─────────────────────── 配置与运营 ───────────────────────

export interface FeatureFlag {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
}

export interface SystemConfig {
  key: string;
  name: string;
  value: string;
  description?: string;
  updatedAt?: string;
  /** AN-09 消费方登记：null/缺省 = 暂无消费方（UI 打「未接入」角标，改了不生效） */
  consumer?: string | null;
}

/** AN-02：客户端策略键（GET /api/admin/policies data.policies[]，字段与 utils/clientPolicies.js 目录对齐） */
export interface ClientPolicy {
  key: string;
  name: string;
  description: string;
  /** 分组：sync=同步 / privacy=隐私（分组表单渲染顺序依据） */
  group: string;
  value: number;
  allowUserOverride: boolean;
  defaultValue: number;
  min: number;
  max: number;
  /** AN-09 机制：null = 未接入（UI 打角标） */
  consumer: string | null;
}

/** AN-02：策略 PATCH body（value/allowUserOverride 部分更新，reason 写入审计） */
export interface ClientPolicyPatchPayload {
  [key: string]: { value?: number; allowUserOverride?: boolean };
}

export interface Announcement {
  id: string;
  title: string;
  content: string;
  audience: 'all' | 'pro_plus' | 'free';
  displayMode: 'once' | 'persistent';
  sentAt: string;
  deliveredCount?: number;
  /** AN-05：真实送达数（057 触达表：WS 推送成功 ∪ 上线拉取，按受众去重） */
  reachedCount?: number;
  clickedCount?: number;
  /** CO-35：真实已读触达数（admin_announcement_reads 回执聚合） */
  readCount?: number;
  /**
   * 2026-10-05（迁移 085）：软撤回时间。null/undefined = 正常；
   * 非空 = 已撤回（客户端拉取侧已过滤，但送达/已读/点击统计保留）。
   */
  withdrawnAt?: string | null;
}

export interface SendAnnouncementPayload {
  title: string;
  content: string;
  audience: Announcement['audience'];
  displayMode: Announcement['displayMode'];
}

// ───────────────────────── 运维监控（CO-40/CO-41） ─────────────────────────

/** 单组件探针结果（db / redis；latencyMs 探测失败时为 null） */
export interface OpsProbe {
  ok: boolean;
  latencyMs: number | null;
}

/**
 * 应用层指标快照。核心三字段（requests/errors/p95）由 GET /api/admin/ops/overview 稳定下发；
 * 其余字段（p50/p99/wsConnections/uptimeSec/memory）视 metrics 采集器版本可选，渲染时须判空。
 */
export interface OpsMetrics {
  requests: number;
  errors: number;
  p95: number | null;
  p50?: number | null;
  p99?: number | null;
  wsConnections?: number | null;
  uptimeSec?: number | null;
  memory?: number | string | null;
}

/** GET /api/admin/ops/overview 响应（admin.ops.view 权限） */
export interface OpsOverview {
  /** db error → error；db ok 且 redis 不可用 → degraded；否则 ok */
  status: 'ok' | 'degraded' | 'error';
  version: string;
  /** process.uptime() 秒 */
  uptimeSec: number;
  db: OpsProbe;
  redis: OpsProbe;
  /** 进程内存（字节） */
  memory: { rss: number; heapUsed: number };
  metrics: OpsMetrics | null;
  /** AF-21：近 10 分钟趋势（服务端 30s 增量桶，最多 20 点；进程重启后为空数组，渲染须判空） */
  series?: OpsTrendPoint[];
  /** AF-30：Grafana 跳转地址（system_configs.grafana_url；空串 = 未配置，前端按钮置灰） */
  grafanaUrl?: string;
  /** CO-42：部署形态（后端探测；旧版本后端可能不返回，渲染须判空） */
  deployment?: OpsDeployment | null;
  /** D1：对象存储状态（configured=false 表示 STORAGE_TYPE=local，未启用对象存储） */
  objectStorage?: OpsObjectStorage | null;
}

/** D1：对象存储（MinIO/OSS/COS/S3）状态探测结果 */
export interface OpsObjectStorage {
  /** false = 仍用本地磁盘（STORAGE_TYPE=local），后端不返回其余字段 */
  configured: boolean;
  storageType?: string;
  /** 桶可达性（HeadBucket 探测结果） */
  ok?: boolean;
  endpoint?: string;
  bucket?: string;
  /** 控制台地址（system_configs.minio_console_url；空串 = 未配置，按钮置灰） */
  consoleUrl?: string;
  consoleConfigured?: boolean;
  /** 探测失败原因（ok=false 时非空） */
  message?: string;
}

/** AF-21：趋势采样点（30s 窗口增量） */
export interface OpsTrendPoint {
  t: number;
  requests: number;
  errors: number;
}

/** CO-42：部署形态探测结果 */
export interface OpsDeployment {
  type: 'k8s' | 'docker-compose';
  /** k8s 副本数；探测不到为 null（docker-compose 无副本语义） */
  replicas?: number | null;
}

// ─────────────── CO-33/CO-41：备份概览 + 慢查询 ───────────────

/** 备份文件条目（GET /api/admin/ops/backups，备份目录扫描） */
export interface BackupFile {
  /** 文件名（含扩展名） */
  file: string;
  /** 文件大小（字节） */
  sizeBytes: number;
  /** 修改时间（ISO 字符串） */
  mtime: string;
  /** 备份类别（如 db / redis / uploads，由后端扫描目录划分） */
  kind: string;
}

/** 备份汇总行 */
export interface BackupsSummary {
  total: number;
  totalBytes: number;
  /** 最近一次备份时间（ISO 字符串；目录为空时为 null） */
  lastBackupAt: string | null;
}

/** GET /api/admin/ops/backups 响应（CO-33，admin.ops.view 权限） */
export interface OpsBackups {
  items: BackupFile[];
  summary: BackupsSummary;
}

// ─────────────── AN-06/AN-15/AN-08：运维动作区 + 告警 + 存储用量 ───────────────

/** POST /api/admin/ops/actions 支持的动作键（AN-06） */
export type OpsActionKey = 'clear_cache' | 'reload_configs' | 'force_logout_all' | 'trigger_backup';

/** 手动备份结果（AN-06 trigger_backup） */
export interface OpsBackupResult {
  file: string;
  sizeBytes: number;
  retentionDays: number;
  prunedOld: number;
}

/** POST /api/admin/ops/actions 响应 data（各动作 result 结构不同，前端按动作判型消费） */
export interface OpsActionResult {
  cleared?: string[];
  reloaded?: boolean;
  flagCount?: number;
  limitKeys?: number;
  revokedSessions?: number;
  /** trigger_backup：其余字段为 OpsBackupResult 形态 */
  file?: string;
  sizeBytes?: number;
  retentionDays?: number;
  prunedOld?: number;
}

/** AN-15：活跃告警条目（Prometheus /api/v1/alerts 代理） */
export interface OpsAlertItem {
  id: string;
  name: string;
  severity: string;
  state: string;
  description: string;
  /** 触发时间（Prometheus activeAt，ISO 字符串） */
  activeAt: string | null;
  value: string | number | null;
}

/** GET /api/admin/ops/alerts 响应（AN-15，只读；降级时 unavailable=true） */
export interface OpsAlerts {
  unavailable: boolean;
  /** 降级原因：未配置 prometheus_url / Prometheus 不可达（超时或 HTTP 非 2xx） */
  reason?: 'not_configured' | 'unreachable';
  items: OpsAlertItem[];
  grafanaUrl?: string;
}

/** AN-08：主要业务表体积行 */
export interface OpsStorageTable {
  table: string;
  totalBytes: number;
}

/** AN-08：用户存储用量 TOP 行 */
export interface OpsStorageTopUser {
  id: string;
  nickname: string;
  itemCount: number;
  totalBytes: number;
  fileCount: number;
  fileBytes: number;
}

/** GET /api/admin/ops/storage 响应（AN-08） */
export interface OpsStorage {
  totals: {
    itemCount: number;
    totalBytes: number;
    fileCount: number;
    fileBytes: number;
    dbBytes: number;
  };
  tables: OpsStorageTable[];
  topUsers: OpsStorageTopUser[];
}

/** POST /api/admin/ops/cleanup 响应 data（AN-08，转发 cleanup.js / fileRetentionCleanup 统计） */
export interface OpsCleanupResult {
  expired: {
    expiredItems: number;
    oldVerificationCodes: number;
    notificationHistory: number;
    tombstones: number;
    error?: string | null;
  };
  fileRetention: {
    db: { dbDeleted: number; filesDeleted: number; fileErrors: number; batches: number } | null;
    disk: { chunkDirsRemoved: number; tmpFilesRemoved: number; tmpErrors: number } | null;
  } | null;
  fileRetentionError?: string | null;
}

/** 慢查询行（pg_stat_statements 聚合；query 服务端已截断至 200 字符） */
export interface SlowQueryRow {
  query: string;
  calls: number;
  /** 服务端格式化字符串，如 "12.34 ms" */
  totalExecTime: string;
  meanExecTime: string;
  rows: number;
  /** "99.12%" 或 "N/A" */
  hitPercent: string;
}

/** GET /api/admin/slow-queries 响应（admin.audit.view 权限） */
export interface SlowQueriesResp {
  slowQueries: SlowQueryRow[];
  poolStatus: {
    total: number;
    active: number;
    idle: number;
    idleInTransaction: number;
    poolSize: number;
    idlePool: number;
  } | null;
  /** 统计快照时间（ISO 字符串） */
  timestamp: string;
}

// ───────────────────────── 看板聚合 ─────────────────────────

export interface DailyOrderStat {
  /** YYYY-MM-DD */
  date: string;
  /** 订单金额（元） */
  amount: number;
  /** 退款金额（元） */
  refund: number;
}

export interface PlanDistribution {
  plan: PlanKey;
  count: number;
}

export interface ChannelShare {
  channel: PaymentChannel;
  label: string;
  percent: number;
}

export type PendingItemType = 'payment' | 'subscription' | 'reconcile' | 'security' | 'approval';

export interface PendingItem {
  id: string;
  title: string;
  type: PendingItemType;
  target: string;
  occurredAt: string;
  actionLabel?: string;
  /** 点击跳转的路由 */
  actionTo?: string;
}

export interface OverviewKpis {
  totalUsers: number;
  weekNewUsers: number;
  weekGrowthRate: number;
  monthRevenue: number;
  revenueGrowthRate: number;
  refundRate: number;
  mrr: number;
  mrrYearlySharePercent: number;
  onlineDevices: number;
  devicesDelta: number;
  paidUsers: number;
  conversionRate: number;
  trialingUsers: number;
}

export interface OverviewData {
  /** 快照统计时间 */
  statsAt: string;
  kpis: OverviewKpis;
  orders14d: DailyOrderStat[];
  planDistribution: PlanDistribution[];
  channels: ChannelShare[];
  pendingItems: PendingItem[];
}

// ───────────────────────── 鉴权 ─────────────────────────

export interface LoginPayload {
  account: string;
  password: string;
  /** 6 位 TOTP 动态码 */
  totp: string;
}

export interface LoginResp {
  accessToken: string;
  /** 真实后端登录（密码/验证码）暂不返回刷新令牌，401 时直接回登录页 */
  refreshToken: string | null;
  account: string;
  nickname: string;
  /** 已知内置角色：super_admin / admin / user；自定义角色为 custom_* */
  roleKey: string;
  /** 权限键列表；super_admin 传 ['*'] */
  permissions: string[];
}

/** GET /admin/whoami 响应（T-A1）——登录成功后取角色信息用 */
export interface WhoamiResp {
  userId: string;
  roleKey: string;
  roleLevel: number;
  permissions: string[];
}

export interface RefreshPayload {
  refreshToken: string;
}

// ─────────────── T-A4 追加：订单查询扩展 + 对账报告（只增不改） ───────────────

/**
 * 订单状态筛选取值：原生 OrderStatus 之上扩展伪状态 refunding（退款处理中）。
 * 约定：已发起退款但资金尚未退回的订单 = status='refunded' 且 refundAmount=null；
 * 退款完成后 refundAmount 落为具体金额、进入「已退款」。
 * 后端 T-A3 实现 GET /orders 时需支持该取值。
 */
export type OrderStatusFilter = OrderStatus | 'all' | 'refunding';

/** 订单列表查询参数（status 含 refunding 伪状态） */
export interface OrderListQuery extends Omit<OrderListParams, 'status'> {
  status?: OrderStatusFilter;
}

/** 对账报告 · 单渠道行 */
export interface ReconciliationRow {
  /**
   * 渠道归一化只有三值：stripe / alipay / **其余全部**（服务端 CHANNEL_CASE_SQL
   * 的 ELSE 分支）。历史 mock 单、payment_channel 未落值的单都会被计进「微信支付」，
   * 而本项目实际只接了支付宝（微信未接入）—— 微信/Stripe 两行的非零值都需当作数据问题排查。
   */
  channel: PaymentChannel;
  label: string;
  /** 已支付笔数（含事后退款订单） */
  paidCount: number;
  /** 成交额（元） */
  paidAmount: number;
  /** 退款额（元）：取 metadata.refund_amount，按**支付当日**归属而非退款日 */
  refundAmount: number;
}

/**
 * 对账报告（GET /api/admin/reconciliation）。
 * 真实口径：本站 payment_orders 近 30 天 paid/refunded 订单按渠道聚合，
 * generatedAt = 本次请求的服务器时刻 —— 不是渠道日终对账文件、也不是凌晨快照。
 */
export interface ReconciliationReport {
  /** 快照生成时间（请求时刻），如 2026-09-19 18:20 */
  generatedAt: string;
  rows: ReconciliationRow[];
}

// ─────────────── T-A6 追加：审计筛选组 + 角色写操作（只增不改） ───────────────

/**
 * 审计动作筛选项（对照草图下拉）：
 * all=全部；auth=登录/登出（user.login* / user.logout*）；sensitive=敏感操作（前端判定规则）；
 * payment=支付相关（payment.* / admin.refund.*）；后端亦支持传具体 action 串做 includes 匹配。
 */
export type AuditActionFilter = 'all' | 'auth' | 'sensitive' | 'payment';

/** 审计操作者筛选项：end_user=终端用户（operatorRole=user，含打码手机号） */
export type AuditOperatorFilter = 'all' | 'Carlos' | 'Yuki' | 'end_user';

/**
 * AN-11：操作者级别筛选项（对应后端 GET /audit-logs?actorLevel=）。
 * 典型场景：读取 superAdminAudit 写入的 action='super_admin_action' 行（超管敏感写操作）。
 */
export type AuditActorLevel = 'super_admin' | 'admin' | 'user';

/** POST /api/admin/roles：创建自定义角色（roleKey 必须 custom_ 前缀，level 1–99） */
export interface CreateRolePayload {
  roleKey: string;
  name: string;
  level: number;
  description?: string;
}

/** PATCH /api/admin/roles/:id/permissions：整体保存角色权限键集合（写入审计） */
export interface UpdateRolePermissionsPayload {
  permissions: string[];
}

// ─────────────── T-A6 追加：设备管理 + 订阅管理（只增不改） ───────────────

/**
 * 管理端设备平台（页头平台分布徽章取 windows/macos/android/ios/linux 五类；
 * ipados/web 为扩展位；browser 为设备表 CHECK 约束的真实枚举值（迁移 001），
 * 与 web 同义——真实后端返回 browser，映射表两者都提供）。
 */
export type DevicePlatform =
  'windows' | 'macos' | 'android' | 'ios' | 'linux' | 'ipados' | 'web' | 'browser';

/** 设备形态 */
export type DeviceKind = 'desktop' | 'mobile' | 'tablet' | 'browser';

/** 管理端设备行（GET /api/admin/devices；比用户抽屉的轻量 Device 多属主/版本字段） */
export interface AdminDevice {
  id: string;
  /** 设备名，如 DESKTOP-7A2 / Xiaomi 14 */
  name: string;
  platform: DevicePlatform;
  kind: DeviceKind;
  /** 系统版本，如 Windows 11 / macOS 26 / Ubuntu 24.04 LTS */
  os: string;
  /** 客户端应用版本，如 1.4.2 */
  appVersion: string;
  ownerId: string;
  /** 属主昵称 */
  ownerNickname: string;
  /** 属主打码手机号 */
  ownerPhone: string;
  lastActiveAt: string | null;
  status: 'online' | 'offline';
}

export interface DeviceListParams extends ListParams {
  platform?: DevicePlatform | 'all';
  status?: 'online' | 'offline' | 'all';
}

/** GET /api/admin/devices/stats：设备页头统计 */
export interface DeviceStats {
  total: number;
  online: number;
  /** 平台分布（页头小徽章，count 之和 = total） */
  byPlatform: Array<{ platform: DevicePlatform; count: number }>;
}

/**
 * POST /api/admin/devices/:id/offline：远程下线（原因必填，写审计 admin.device.offline 敏感）。
 * 约定用 POST 而非 DELETE /devices/:id：下线为状态变更（设备记录保留），非删除资源。
 */
export interface DeviceOfflinePayload {
  reason: string;
}

/**
 * GET /api/admin/devices/:id/keys：设备公钥脱敏摘要（AF-43 / RB-02，admin.keys.view）。
 * 服务端只返回公钥 SHA-256 指纹，不含公钥原文或任何私钥。
 */
export interface DeviceKeysSummary {
  deviceId: string;
  hasPublicKey: boolean;
  /** public_key 的 SHA-256 前 16 位 hex；设备未上传公钥时为 null */
  fingerprint: string | null;
}

/** 管理端订阅行（GET /api/admin/subscriptions，与后端 mapSubscriptionRow 逐字段对齐） */
export interface AdminSubscription {
  id: string;
  userId: string;
  /** 用户摘要：昵称优先，否则打码手机号 */
  userLabel: string;
  planId: string;
  /** 套餐显示名（免费版/专业版/企业版） */
  planName: string;
  /** 套餐英文标识（Free/Pro/Enterprise） */
  planKey: string;
  billingCycle: BillingCycle | null;
  status: SubscriptionStatus;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  autoRenew: boolean;
  createdAt: string;
}

export interface SubscriptionListParams extends ListParams {
  plan?: PlanKey | 'all';
  status?: SubscriptionStatus | 'all';
}

/** GET /api/admin/subscriptions/stats：订阅页头统计 */
export interface SubscriptionStats {
  /** 生效中（status=active） */
  active: number;
  /** 试用中（status=trialing） */
  trialing: number;
  /** 本月到期：currentPeriodEnd 落在当前自然月（含 trialing/past_due 行） */
  expiringThisMonth: number;
}

/**
 * POST /api/admin/subscriptions/:id/grant：赠期 / 调整套餐（原因必填，写审计 admin.subscriptions.grant 敏感）。
 * 语义：plan ← planId；billingCycle ← monthly（赠期按月计）；currentPeriodEnd ← max(当前时间, 现周期止) + months；
 * status ← active。planId 仅接受 pro / enterprise（Free 无计费周期，不提供赠期）。
 */
export interface GrantSubscriptionPayload {
  planId: PlanKey;
  /** 延长月数 1–12 */
  months: number;
  reason: string;
}

/**
 * 收回人工授予的订阅权益（POST /api/admin/subscriptions/:id/revoke，2026-10-05 新增）。
 *
 * 只用于**人工给出去**的权益（赠期 / mock / 补偿）：该订阅下若存在真实已付订单，
 * 服务端一律 409 HAS_PAID_ORDER 拒绝，必须走「退款审核」原路退款（退款会一并取消订阅）。
 */
export interface RevokeSubscriptionPayload {
  /** 撤销原因，必填，写入审计 admin.subscriptions.revoke（收窄模式写 admin.subscriptions.shorten） */
  reason: string;
  /**
   * immediate（默认）立即终止、用户回落免费版；
   * period_end 期末终止，权益保留到到期（与用户自助取消同口径）；
   * shorten_to_paid_end（2026-10-05）收窄到「付费终点」：只收回多给的那段，
   *   到期日 = 周期开始 + 已付订单数 × 计费周期，订阅仍有效、用户档位不变。
   *   无已付订单 / 付费期已用尽 / 本来就没多给 ⇒ 409（要用 immediate）。
   */
  mode?: 'immediate' | 'period_end' | 'shorten_to_paid_end';
}

/** 对单个用户定向通知（POST /api/admin/users/:id/notify） */
export interface NotifyUserPayload {
  title: string;
  body: string;
  /** 服务端白名单；缺省 admin_message。四类都落在客户端已有分类上 */
  notificationType?: 'admin_message' | 'subscription_notice' | 'device_notice' | 'security_notice';
}

// ─────────────── AN-01 追加：套餐与价格管理（只增不改） ───────────────

/**
 * 管理端套餐行（GET /api/admin/plans，与后端 mapPlanRow 逐字段对齐）。
 * 数值列（integer）在库中可为 NULL → 类型标 number | null，渲染须判空。
 * features 为 JSONB 对象：当前仅 ai_classify、team_management 在服务端有强制点。
 */
export interface AdminPlan {
  id: string;
  /** 套餐英文标识（Free / Pro / Enterprise，唯一键） */
  name: string;
  /** 套餐显示名（免费版 / 专业版 / 企业版） */
  displayName: string;
  description: string;
  priceMonthly: number | null;
  priceYearly: number | null;
  maxDevices: number | null;
  maxClipboardItems: number | null;
  maxFileSizeMb: number | null;
  maxStorageMb: number | null;
  /** 单次多文件数量上限（042 文件同步限额） */
  maxFilesPerClip: number | null;
  /** 文件条目保留天数（042 文件同步限额） */
  fileRetentionDays: number | null;
  features: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
}

/**
 * PATCH /api/admin/plans/:id 请求体：仅白名单字段，snake_case 与后端 FIELD_VALIDATORS 一致。
 * 只传出现变更的键；空 body 后端返回 400。
 */
export interface PlanPatchPayload {
  display_name?: string;
  description?: string | null;
  price_monthly?: number | null;
  price_yearly?: number | null;
  max_devices?: number;
  max_clipboard_items?: number;
  max_file_size_mb?: number;
  max_storage_mb?: number;
  max_files_per_clip?: number;
  file_retention_days?: number;
  features?: Record<string, unknown>;
  is_active?: boolean;
}

// ─────────────── 用户反馈工单域（GET /api/admin/feedback） ───────────────

/** feedback_tickets.category（与迁移 079 CHECK 约束、服务端白名单一致） */
export type FeedbackCategory = 'feature' | 'bug' | 'performance' | 'ui' | 'other';

/** feedback_tickets.status（本期服务端只写 open，保留完整生命周期枚举） */
export type FeedbackStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

/**
 * 管理台反馈工单行（GET /api/admin/feedback 的 data.items 元素，camelCase）。
 * 提交人信息来自 LEFT JOIN users：用户注销后 userId 置空，邮箱/昵称可能为 null；
 * GitHub 同步失败只记录 githubSyncError，不影响工单本身。
 */
export interface FeedbackItem {
  id: string;
  title: string;
  category: FeedbackCategory;
  content: string;
  contact: string | null;
  appVersion: string | null;
  platform: string | null;
  status: FeedbackStatus;
  emailSent: boolean;
  emailError: string | null;
  githubIssueNumber: number | null;
  githubIssueUrl: string | null;
  githubSyncError: string | null;
  githubSyncedAt: string | null;
  createdAt: string;
  userId: string | null;
  userEmail: string | null;
  userNickname: string | null;
}

/** 反馈列表查询参数（status/category 传 'all' 或空串表示不过滤） */
export interface FeedbackListParams {
  page: number;
  pageSize: number;
  status?: FeedbackStatus | 'all';
  category?: FeedbackCategory | 'all';
}
