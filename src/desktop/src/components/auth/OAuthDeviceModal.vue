<script setup lang="ts">
/**
 * 第三方登录 · 设备码弹窗（RFC 8628）
 *
 * 流程：打开弹窗 → 调 /api/auth/oauth/:provider/start 拿 8 位码 → 用户去授权页输入
 * → 本组件按服务端给的 interval 轮询 /poll → 授权成功把会话交给父组件（父组件复用既有登录落地逻辑）。
 *
 * 设计要点：
 *  - **device_code 不在这里**：服务端只回 opaque 的 pollToken（device_code 是轮询密钥，不下发）。
 *  - 轮询间隔听服务端（provider 会给 interval，GitHub 默认 5s）；组件卸载/关闭**必须清定时器**，
 *    否则关掉弹窗还在打接口。
 *  - pending / slow_down 是正常中间态（服务端用 200 + status 表达），不当错误弹。
 *  - 过期/被拒/网络错要给出**可执行**的下一步（重新发起）。
 */
import { ref, watch, onUnmounted } from 'vue'
import { X, Copy, ExternalLink } from 'lucide-vue-next'
import Button from '@/components/ui/button/Button.vue'
import { api } from '@/api/client'
// 用系统默认浏览器打开授权页（Tauri 命令 open_url），而不是让用户在 webview 里折腾
import { openUrl } from '@/lib/tauri'
import { useSonner } from '@/composables/useSonner'
import { useI18n } from '@/composables/useI18n'
import { githubDeviceCode as tauriGithubDeviceCode, githubDeviceToken as tauriGithubDeviceToken } from '@/lib/tauri'

const { t, tf } = useI18n()

const props = defineProps<{
  open: boolean
  /** 'github' | 'microsoft' */
  provider: string
  /** 展示名（父组件按 /providers 给） */
  providerName?: string
  /** GitHub 的 client_id（公开值，父组件从 /providers 拿）——本机跑设备码流要用它 */
  clientId?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  /** 授权成功：父组件负责写登录态（token / refreshToken / user）与导航 */
  (e: 'authorized', payload: { token: string; refreshToken?: string; user?: unknown }): void
}>()

const toast = useSonner()

const loading = ref(false)
const userCode = ref('')
const verificationUri = ref('')
const pollToken = ref('')
const secondsLeft = ref(0)
const errorText = ref('')
/** GitHub 本机流程用：设备码（轮询密钥，只在本机内存里）+ 轮询次数（诊断可见性） */
let ghDeviceCode = ''
let pollCount = 0

let autoOpenedAuthPage = false
let pollTimer: ReturnType<typeof setInterval> | null = null
let countdownTimer: ReturnType<typeof setInterval> | null = null

function clearTimers() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (countdownTimer) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

/** 把「发起结果」铺到 UI 并启动倒计时 + 轮询（服务端链路与本机链路共用这段尾巴）
 *
 * ⚠️ 轮询间隔是**自适应**的（RFC 8628）：收到 slow_down 必须真的放慢（每次 +5s），
 *    否则 provider 会一直回 slow_down —— 实测 GitHub：固定在 5s 轮询时，用户明明已经
 *    在浏览器里授权完成，token 也拿不到（一直 slow_down），界面就"卡住"了。
 *    首轮再留 1s 余量：卡在 interval 边界上（哪怕快 0.01s）同样会被判太快。
 */
function armFlow(opts: {
  code: string
  uri: string
  expiresIn: number
  intervalSec: number
  /** 返回 true 表示 provider 要求放慢（slow_down）→ 下一轮间隔 +5s */
  tick: () => Promise<boolean | void>
}) {
  userCode.value = opts.code
  verificationUri.value = opts.uri
  // 自动跳转系统默认浏览器（不用再点按钮）。
  // ⚠️ 实测：**两家设备页都不支持把码带进链接**（GitHub 用 skip_account_picker=true、
  //    用户码必须在页面里填；微软同理）⇒ 只能"自动打开 + 自动复制"，用户按 Ctrl+V 粘贴即可。
  //    若要彻底免手填，需要改成 loopback 回调流（见下方 TODO 注释）。
  if (verificationUri.value && !autoOpenedAuthPage) {
    autoOpenedAuthPage = true
    void openAuthPage()
    void navigator.clipboard.writeText(userCode.value).catch(() => {})
  }
  secondsLeft.value = opts.expiresIn
  let delayMs = Math.max(opts.intervalSec, 5) * 1000 + 1000
  countdownTimer = setInterval(() => {
    secondsLeft.value = Math.max(secondsLeft.value - 1, 0)
    if (secondsLeft.value === 0) fail(tf('oauth_expired', '验证码已过期，请重新发起'))
  }, 1000)
  const loop = async () => {
    let slow = false
    try {
      slow = (await opts.tick()) === true
    } catch {
      /* 单轮异常不致命：等下一轮，过期由倒计时兜住 */
    }
    if (slow) delayMs += 5000
    // 弹窗关闭/过期后 clearTimers 会把 pollTimer 置空：此时不再续期
    if (pollTimer !== null && secondsLeft.value > 0) pollTimer = setTimeout(loop, delayMs)
  }
  pollTimer = setTimeout(loop, delayMs)
}

async function start() {
  clearTimers()
  errorText.value = ''
  userCode.value = ''
  verificationUri.value = ''
  pollToken.value = ''
  ghDeviceCode = ''
  pollCount = 0
  autoOpenedAuthPage = false // 每次发起都重新允许自动跳转（否则一次之后就不再跳）
  loading.value = true
  try {
    if (props.provider === 'github') {
      // GitHub 走**本机**设备码流：服务端到 github.com 时通时不通（用户侧表现「发起失败」或
      // 授权后一直等），而 webview 的 JS 直连会被 GitHub 的 CORS 拦掉 ⇒ 两步都交给 Rust。
      // 身份验证不在这里：拿到 access token 后交服务端（它向 api.github.com 取资料定身份）。
      const data = await tauriGithubDeviceCode(props.clientId || '')
      const code = String(data.user_code || '')
      const deviceCode = String(data.device_code || '')
      if (!code || !deviceCode) {
        errorText.value = String(
          data.error_description || data.error || tf('oauth_start_failed', '发起登录失败，请稍后重试'),
        )
        return
      }
      ghDeviceCode = deviceCode
      armFlow({
        code,
        uri: String(data.verification_uri || 'https://github.com/login/device'),
        expiresIn: Number(data.expires_in) || 900,
        intervalSec: Number(data.interval) || 5,
        tick: () => pollGithubLocal(),
      })
      return
    }

    const res = await api('POST', `/api/auth/oauth/${props.provider}/start`, {})
    // ⚠️ api() 不解响应壳：start 回的是 { code, data:{ userCode… } }（与 /providers 的裸对象不同形），
    // 直接读 res.data.userCode 会永远 undefined，表现就是「一点就报发起失败」。
    const payload = (res.data?.data ?? res.data) as Record<string, unknown> | undefined
    if (!res.ok || !payload?.userCode) {
      errorText.value = res.error || (res.data?.message as string) || tf('oauth_start_failed', '发起登录失败，请稍后重试')
      return
    }
    pollToken.value = String(payload.pollToken || '')
    armFlow({
      code: String(payload.userCode),
      uri: String(payload.verificationUri || ''),
      expiresIn: Number(payload.expiresIn) || 900,
      intervalSec: Number(payload.interval) || 5,
      tick: () => poll(),
    })
  } catch (e) {
    errorText.value = String(e)
  } finally {
    loading.value = false
  }
}

/** GitHub 本机轮询：Rust 去 github.com 换 token；到手后交服务端验证并签发本站会话。
 *  返回 true 表示 provider 要求放慢（slow_down）——由 armFlow 把间隔 +5s。 */
async function pollGithubLocal(): Promise<boolean> {
  if (!ghDeviceCode) return false
  pollCount += 1
  try {
    const data = await tauriGithubDeviceToken(props.clientId || '', ghDeviceCode)
    const token = typeof data.access_token === 'string' ? data.access_token : ''
    if (token) {
      console.info('[OAuth] github 已拿到 access token，交给服务端验证')
      clearTimers()
      await exchangeGithubToken(token)
      return false
    }
    const err = String(data.error || '')
    // 每次轮询的结果都打出来：这里曾经因为静默吞掉错误，导致「授权完不动」无从定位
    console.info(`[OAuth] github 轮询 #${pollCount}: ${err || '(空响应)'}`)
    if (err === 'slow_down') return true
    if (err === 'authorization_pending') return false
    if (err === 'expired_token') {
      fail(tf('oauth_expired', '验证码已过期，请重新发起'))
      return false
    }
    if (err === 'access_denied') {
      fail(tf('oauth_cancelled', '你取消了授权'))
      return false
    }
    fail(
      tf('oauth_failed_detail', '授权失败：{err}', {
        err: String(data.error_description || err || tf('oauth_unknown_error', '未知错误')),
      }),
    )
    return false
  } catch (e) {
    // 本机请求失败也别吞：连不上 GitHub 时至少要看得见原因（连 4 次失败就把提示摆到界面上）
    console.warn(`[OAuth] github 轮询 #${pollCount} 本机请求失败:`, e)
    if (pollCount >= 4)
      errorText.value = tf('oauth_local_connect_failed', '本机连接 GitHub 失败：{err}', { err: String(e) })
    return false
  }
}

/** 把 GitHub access token 交服务端换本站会话（服务端向 api.github.com 验证身份，不采信客户端自称） */
async function exchangeGithubToken(accessToken: string) {
  try {
    const res = await api('POST', '/api/auth/oauth/github/exchange', { accessToken })
    const payload = (res.data?.data ?? res.data) as Record<string, unknown> | undefined
    if (!res.ok || !payload?.token) {
      errorText.value =
        (res.data as { message?: string } | undefined)?.message ||
        res.error ||
        tf('oauth_login_failed', '登录失败，请稍后重试')
      return
    }
    emit('authorized', {
      token: String(payload.token),
      refreshToken: payload.refreshToken as string | undefined,
      user: payload.user,
    })
  } catch (e) {
    errorText.value = String(e)
  }
}

async function poll() {
  if (!pollToken.value) return
  try {
    const res = await api('POST', `/api/auth/oauth/${props.provider}/poll`, {
      pollToken: pollToken.value,
    })
    // 网络抖动（status 0）与限流（429）：等下一轮，过期由倒计时兜住
    if (!res.ok && (res.status === 0 || res.status === 429)) return
    if (!res.ok) {
      // 409/403 是终止态（过期 / 用户拒绝 / 账号停用）：服务端给了可执行的中文原因，停轮询并展示。
      // 旧实现一律 return ⇒ 用户点了「取消授权」还要空转到 15 分钟倒计时结束。
      fail(
        (res.data as { message?: string } | undefined)?.message ||
          res.error ||
          tf('oauth_auth_failed_retry', '授权失败，请重新发起'),
      )
      return
    }
    // ⚠️ 同 start()：poll 也是 { code, data } 壳，直接读 res.data.status 会永远 undefined
    const payload = (res.data?.data ?? res.data) as Record<string, unknown> | undefined
    const status = payload?.status
    // pending / slow_down：正常等待，什么都不做
    if (status === 'pending' || status === 'slow_down') return
    if (status === 'authorized' && payload?.token) {
      clearTimers()
      emit('authorized', {
        token: String(payload.token),
        refreshToken: payload.refreshToken as string | undefined,
        user: payload.user,
      })
      return
    }
    // 未知态（协议漂移）：停轮询并给出可执行下一步，别静默空转
    fail(tf('oauth_status_error', '授权状态异常，请重新发起'))
  } catch {
    /* 单次轮询异常不致命：等下一个周期，过期由倒计时兜住 */
  }
}

function fail(text: string) {
  clearTimers()
  errorText.value = text
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText(userCode.value)
    toast.show(tf('oauth_code_copied', '验证码已复制'), 'success')
  } catch {
    toast.show(tf('oauth_copy_failed', '复制失败，请手动选择'), 'error')
  }
}

function openAuthPage() {
  if (!verificationUri.value) return
  // ⚠️ Tauri 的 webview 里 window.open 是**空操作**（旧注释以为它会走系统浏览器，实测点了没反应），
  // 必须走 Rust 的 open_url（lib/tauri.openUrl，内部有 http/https 白名单校验）。
  import('@/lib/tauri')
    .then(({ openUrl }) => openUrl(verificationUri.value))
    .catch((e) => {
      console.error('[OAuth] open auth page failed:', e)
      toast.show(tf('oauth_open_browser_failed', '打不开浏览器，请手动复制下方链接'), 'error')
    })
}

watch(
  () => props.open,
  (v) => {
    if (v) void start()
    else clearTimers()
  },
)

onUnmounted(clearTimers)
</script>

<template>
  <div v-if="open" class="oauth-mask" @click.self="emit('close')">
    <div class="oauth-card">
      <button class="oauth-close" :title="t('close', '关闭')" @click="emit('close')">
        <X :size="16" />
      </button>

      <h3 class="oauth-title">
        {{ tf('oauth_modal_title', '使用 {provider} 登录', { provider: providerName || provider }) }}
      </h3>

      <template v-if="errorText">
        <p class="oauth-error">{{ errorText }}</p>
        <Button class="oauth-btn" @click="start">{{ tf('oauth_restart', '重新发起') }}</Button>
      </template>

      <template v-else-if="loading && !userCode">
        <p class="oauth-hint">{{ tf('oauth_fetching_code', '正在获取验证码…') }}</p>
      </template>

      <template v-else-if="userCode">
        <p class="oauth-hint">
          {{ tf('oauth_step1', '1）点下面按钮打开 {provider} 授权页；', { provider: providerName || provider }) }}<br />
          {{ tf('oauth_step2', '2）在页面里输入这个验证码：') }}
        </p>
        <div class="oauth-code">
          <span class="oauth-code-text">{{ userCode }}</span>
          <button class="oauth-copy" :title="tf('oauth_copy', '复制')" @click="copyCode">
            <Copy :size="14" />
          </button>
        </div>
        <p class="oauth-hint">
          {{ tf('oauth_step3', '3）完成后本窗口会自动登录，不用回到这里操作。') }}
          <span v-if="secondsLeft > 0">{{
            tf('oauth_valid_for', '（{time} 内有效）', {
              time: `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`,
            })
          }}</span>
        </p>
        <p class="oauth-auto">
          {{ tf('oauth_auto_opened', '授权页已自动打开，验证码已复制到剪贴板 —— 在页面上按 Ctrl+V 粘贴即可（设备页不支持自动带码）。') }}
        </p>
        <p class="oauth-uri">
          <a :href="verificationUri" target="_blank" rel="noreferrer">
            {{ tf('oauth_open_manually', '没打开？点这里手动打开授权页') }}
          </a>
        </p>
        <p class="oauth-uri">{{ verificationUri }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.oauth-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.oauth-card {
  position: relative;
  width: 420px;
  max-width: calc(100vw - 32px);
  background: var(--bg-elevated, #fff);
  color: var(--text-1, #111);
  border-radius: 12px;
  padding: 24px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
}
.oauth-close {
  position: absolute;
  top: 12px;
  right: 12px;
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--text-3, #888);
}
.oauth-title {
  margin: 0 0 12px;
  font-size: 16px;
  font-weight: 600;
}
.oauth-hint {
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2, #555);
  margin: 0 0 10px;
}
.oauth-code {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 0 14px;
}
.oauth-code-text {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: 3px;
  user-select: all;
}
.oauth-copy {
  background: transparent;
  border: 1px solid var(--border, #ddd);
  border-radius: 6px;
  padding: 4px 6px;
  cursor: pointer;
}
.oauth-btn {
  width: 100%;
}
.oauth-uri {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-3, #999);
  word-break: break-all;
  user-select: all;
}
.oauth-error {
  font-size: 13px;
  color: var(--danger, #d33);
  margin: 0 0 12px;
  line-height: 1.7;
}
</style>
