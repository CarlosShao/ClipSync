<script setup lang="ts">
import AppLogo from '@/components/AppLogo.vue'
import { ref, computed, onMounted, onUnmounted, nextTick, watch, defineAsyncComponent } from 'vue'
import { useConfigStore } from '@/stores/configStore'
import { useI18n } from '@/composables/useI18n'
import { useSonner } from '@/composables/useSonner'
import { useTheme } from '@/composables/useTheme'
import { api, prefetchCsrf, storeRefreshToken } from '@/api/client'
import { verify2FALogin } from '@/api/auth'
// 089：第三方登录（设备码流）—— 显示哪些入口由服务端 /api/auth/oauth/providers 决定
// （未配置的 provider 不显示按钮，避免"点了没反应"的空头支票）
import OAuthDeviceModal from '@/components/auth/OAuthDeviceModal.vue'

const oauthOpen = ref(false)
const oauthProvider = ref<'github' | 'microsoft'>('github')
const oauthProviders = ref<{ provider: string; name: string; configured: boolean }[]>([])
/** GitHub 的 client_id（公开值，服务端下发）——弹窗在本机跑设备码流要用它 */
const oauthGithubClientId = ref('')
const oauthProviderName = computed(
  () => oauthProviders.value.find((x) => x.provider === oauthProvider.value)?.name || oauthProvider.value,
)

function oauthConfigured(p: string) {
  return oauthProviders.value.some((x) => x.provider === p && x.configured)
}

async function loadOAuthProviders() {
  try {
    const res = await api('GET', '/api/auth/oauth/providers')
    oauthProviders.value = res.ok ? res.data?.providers || [] : []
    oauthGithubClientId.value = res.ok ? String(res.data?.githubClientId || '') : ''
  } catch {
    oauthProviders.value = []
    oauthGithubClientId.value = ''
  }
}

function openOAuth(p: 'github' | 'microsoft') {
  oauthProvider.value = p
  oauthOpen.value = true
}

/** 授权成功：复用验证码登录的落地逻辑（token / user_id / localStorage / refreshToken / CSRF / 跳转） */
async function onOAuthAuthorized(payload: { token: string; refreshToken?: string; user?: unknown }) {
  oauthOpen.value = false
  configStore.config.token = payload.token
  localStorage.setItem('clipsync-token', payload.token)
  storeRefreshToken(payload.refreshToken)
  await prefetchCsrf()
  toast.show(t('login_success'), 'success')
  window.location.href = '/app/clipboard'
}

onMounted(loadOAuthProviders)
import { Eye, EyeOff, Sun, Moon, ArrowLeft, X, Languages } from 'lucide-vue-next'
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import Checkbox from '@/components/ui/checkbox/Checkbox.vue'
import StarBorder from '@/components/fx/StarBorder.vue'
import TurnstileWidget from '@/components/auth/TurnstileWidget.vue'
// Aurora 只由登录页异步懒加载，ogl WebGL 不进主包
const Aurora = defineAsyncComponent(() => import('@/components/fx/Aurora.vue'))

defineOptions({ name: 'AuthPage' })
const emit = defineEmits<{ (e: 'login-success'): void }>()

const configStore = useConfigStore()
const { t, tf, currentLang, setLang } = useI18n()
const toast = useSonner()
const { toggleMode, resolvedMode } = useTheme()

// 右栏品牌宣言与流光色：Aurora 低饱和品牌三原色，深浅色都用墨蓝 scrim 保证对比度
const auroraStops = ['#3A6BE0', '#7C6FE8', '#38BDF8']

// ===== 语言切换入口（C5①）：登录页是未登录态唯一可见页面，必须能改语言 =====
const langMenuOpen = ref(false)
function toggleLangMenu() {
  langMenuOpen.value = !langMenuOpen.value
}
function pickLang(lang: 'zh' | 'en') {
  setLang(lang)
  langMenuOpen.value = false
}

// ===== Auth state =====
const authView = ref<'login-phone' | 'login-password' | 'register' | 'set-password' | 'login-2fa'>('login-phone')
const authTab = ref<'phone' | 'password'>('phone')
const authPhone = ref('')
const authCode = ref('')
const authAccount = ref('')
const authPassword = ref('')
const showLoginPassword = ref(false)
const rememberMe = ref(true)
const isSendingCode = ref(false)
const isLoggingIn = ref(false)
const codeCountdown = ref(0)
let countdownTimer: ReturnType<typeof setInterval> | null = null

// ===== 2FA 登录挑战状态 =====
const twoFactorChallengeToken = ref('')
const twoFactorCode = ref('')
const isVerifying2FA = ref(false)

// ===== Register state =====
const regPhone = ref('')
const regNickname = ref('')
const regEmail = ref('')
const regCode = ref('')
const regPassword = ref('')
const regConfirm = ref('')
const regAgree = ref(true)
const isRegistering = ref(false)
const showRegPassword = ref(false)
const showRegConfirm = ref(false)

// ===== Set Password state =====
const setPwdPhone = ref('')
const setPwdCode = ref('')
const setPwdNew = ref('')
const setPwdConfirm = ref('')
const isSettingPwd = ref(false)
const showSetPwdPassword = ref(false)
const showSetPwdConfirm = ref(false)

// ===== Forgot Password state =====
const showForgotModal = ref(false)
const fpStep = ref<'email' | 'reset'>('email')
const fpEmail = ref('')
const fpCode = ref('')
const fpNewPwd = ref('')
const fpConfirmPwd = ref('')
const fpSending = ref(false)
const fpCodeSending = ref(false)
const fpCodeCountdown = ref(0)
let fpCountdownTimer: ReturnType<typeof setInterval> | null = null
const showFpNewPwd = ref(false)
const showFpConfirm = ref(false)
const fpPwdStrength = computed(() => checkPwdStrength(fpNewPwd.value))

// ===== Shake animation =====
function shake(el: HTMLElement | null) {
  if (!el) return
  el.classList.add('shake')
  setTimeout(() => el.classList.remove('shake'), 400)
}
function shakeById(id: string) {
  nextTick(() => shake(document.getElementById(id)))
}

// ===== Phone validation =====
const PHONE_RE = /^1[3-9]\d{9}$/

// 记住密码持久化
onMounted(() => {
  const saved = localStorage.getItem('clipsync-remember-me')
  if (saved !== null) rememberMe.value = saved === 'true'
})
watch(rememberMe, (val) => localStorage.setItem('clipsync-remember-me', String(val)))

onUnmounted(() => {
  if (countdownTimer) clearInterval(countdownTimer)
  if (fpCountdownTimer) clearInterval(fpCountdownTimer)
})

// ===== Password strength =====
function checkPwdStrength(pwd: string): { score: number; label: string } {
  let score = 0
  if (pwd.length >= 8) score++
  if (pwd.length >= 12) score++
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) score++
  if (/\d/.test(pwd)) score++
  if (/[^a-zA-Z0-9]/.test(pwd)) score++
  const labels = [
    '',
    t('pwd_weak') || 'Weak',
    t('pwd_fair') || 'Fair',
    t('pwd_good') || 'Good',
    t('pwd_strong') || 'Strong',
    t('pwd_very_strong') || 'Very Strong',
  ]
  return { score, label: labels[score] || '' }
}
const regPwdStrength = computed(() => checkPwdStrength(regPassword.value))
const setPwdStrength = computed(() => checkPwdStrength(setPwdNew.value))
function strengthClass(score: number): string {
  if (score <= 1) return 'weak'
  if (score === 2) return 'fair'
  if (score === 3) return 'good'
  return 'strong'
}
const setPwdValid = computed(
  () =>
    setPwdNew.value.length >= 8 &&
    /\d/.test(setPwdNew.value) &&
    /[a-zA-Z]/.test(setPwdNew.value) &&
    setPwdNew.value === setPwdConfirm.value,
)

// ===== 人机验证（provider 可切换：Turnstile / 自建滑块）=====
// 开关默认关、凭据不齐也算未启用 ⇒ 挂件什么都不渲染，发码行为与接入前完全一致。
// 挂件（TurnstileWidget）自己按 /api/auth/captcha-config 的 provider 渲染对应形态，
// 并把「要原样塞进发码请求体」的字段整体抛上来（turnstile ⇒ {turnstileToken}；self ⇒ {captchaToken,captchaX,captchaTrack}）。
const captchaEnabled = ref(false)
const captchaPayload = ref<Record<string, unknown>>({})
/** 验证弹窗是否打开（点「发送验证码」时若未验证则弹出） */
const captchaOpen = ref(false)
function onCaptchaEnabled(v: boolean) {
  captchaEnabled.value = v
}
/** 验证完成 ⇒ 关弹窗并**自动继续发码**（这就是"验证过了才真发短信"） */
function onCaptchaPayload(p: Record<string, unknown>) {
  captchaPayload.value = p || {}
  if (!captchaDone.value) return
  captchaOpen.value = false
  const phone = resolvePhone()
  if (phone) void doSendCode(phone)
}
function onCaptchaClose() {
  captchaOpen.value = false
}
/** 是否已拿到可提交的验证字段 */
const captchaDone = computed(() => Object.keys(captchaPayload.value).length > 0)
/** 当前视图对应的手机号（发码/发码前校验共用） */
function resolvePhone(): string {
  return authView.value === 'register'
    ? regPhone.value
    : authView.value === 'set-password'
      ? setPwdPhone.value
      : authPhone.value
}

// ===== Send verification code =====
async function sendCode() {
  const phone =
    authView.value === 'register'
      ? regPhone.value
      : authView.value === 'set-password'
        ? setPwdPhone.value
        : authPhone.value
  if (!phone || !PHONE_RE.test(phone)) {
    toast.show(t('val_phone_format'), 'error')
    shakeById('send-code-btn')
    return
  }
  // 服务端要求人机验证、但还没验证：**弹出验证弹窗**（通过后 onCaptchaPayload 会自动继续发码）
  if (captchaEnabled.value && !captchaDone.value) {
    captchaOpen.value = true
    return
  }
  await doSendCode(phone)
}

/** 真正发码（验证已通过时才会走到这里） */
async function doSendCode(phone: string) {
  isSendingCode.value = true
  try {
    // 089 起改为 JS 直连（Rust 那条 send_verification_code 只是 POST {phone} 的薄封装，
    // 行为等价）：这样开启人机验证后能把验证字段一并带上。
    const res = await api('POST', '/api/auth/send-code', {
      phone,
      ...captchaPayload.value,
    })
    if (!res.ok) {
      // 400 = 验证没过/过期/被判定为脚本 ⇒ 清掉旧验证并重新弹窗
      if (res.status === 400) {
        captchaPayload.value = {}
        captchaOpen.value = true
      }
      toast.show(res.error || tf('auth_send_code_failed', '验证码发送失败，请稍后重试'), 'error')
      isSendingCode.value = false
      return
    }
    toast.show(t('auth_code_sent'), 'success')
    codeCountdown.value = 60
    countdownTimer = setInterval(() => {
      codeCountdown.value--
      if (codeCountdown.value <= 0 && countdownTimer) clearInterval(countdownTimer)
    }, 1000)
  } catch (e: any) {
    toast.show(t('auth_failed_op') + String(e), 'error')
  }
  isSendingCode.value = false
}

// ===== Login =====
async function handleLogin() {
  isLoggingIn.value = true
  try {
    if (authTab.value === 'phone') {
      const phone = authPhone.value.trim()
      if (!phone || !PHONE_RE.test(phone)) {
        toast.show(t('val_phone_format'), 'error')
        shakeById('lp-phone')
        isLoggingIn.value = false
        return
      }
      if (!authCode.value || authCode.value.length !== 6) {
        toast.show(t('auth_need_code'), 'error')
        shakeById('lp-code')
        isLoggingIn.value = false
        return
      }
      try {
        // 直接调用 HTTP API（Tauri login 命令调用了错误的端点 /api/auth/login）
        const res = await api('POST', '/api/auth/verify-code', { phone, code: authCode.value })
        if (res.ok && res.data?.twoFactorRequired) {
          twoFactorChallengeToken.value = res.data.challengeToken || ''
          authView.value = 'login-2fa'
          return
        }
        if (res.ok && res.data?.token) {
          configStore.config.token = res.data.token
          configStore.config.user_id = res.data.user?.id || ''
          localStorage.setItem('clipsync-token', res.data.token)
          storeRefreshToken(res.data.refreshToken)
          await prefetchCsrf()
          toast.show(t('login_success'), 'success')
          // 直接导航，不依赖 watch（Pinia reactivity 可能不触发）
          window.location.href = '/app/clipboard'
        } else {
          const msg = res.error || ''
          if (
            msg.includes('new_user') ||
            msg.includes('密码') ||
            msg.includes('set password') ||
            msg.includes('password')
          ) {
            setPwdPhone.value = phone
            setPwdCode.value = authCode.value
            authView.value = 'set-password'
            toast.show(t('sp_new_account_desc'), 'info')
          } else {
            toast.show(t('login_failed') + msg, 'error')
          }
        }
      } catch (e: any) {
        const msg = String(e)
        if (msg.includes('new_user') || msg.includes('密码') || msg.includes('set password')) {
          setPwdPhone.value = phone
          setPwdCode.value = authCode.value
          authView.value = 'set-password'
          toast.show(t('sp_new_account_desc'), 'info')
        } else {
          toast.show(t('login_failed') + msg, 'error')
        }
      }
    } else {
      if (!authAccount.value) {
        toast.show(t('auth_need_account'), 'error')
        shakeById('lp-account')
        isLoggingIn.value = false
        return
      }
      if (!authPassword.value || authPassword.value.length < 6) {
        toast.show(t('auth_pwd_too_short'), 'error')
        shakeById('lp-pwd')
        isLoggingIn.value = false
        return
      }
      // 自动识别账号类型
      const acct = authAccount.value.trim()
      let loginBody: any = { password: authPassword.value }
      if (/^1[3-9]\d{9}$/.test(acct)) loginBody.phone = acct
      else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(acct)) loginBody.email = acct
      else loginBody.account = acct
      const res = await api('POST', '/api/auth/login', loginBody)
      if (res.ok && res.data?.twoFactorRequired) {
        twoFactorChallengeToken.value = res.data.challengeToken || ''
        authView.value = 'login-2fa'
        return
      }
      if (res.ok && res.data) {
        // 密码登录直接从 API 响应存储 token
        const token = res.data.token || res.data.data?.token
        const userId = res.data.user?.id || res.data.user_id || res.data.data?.user?.id || ''
        if (token) {
          configStore.config.token = token
          configStore.config.user_id = userId
          localStorage.setItem('clipsync-token', token)
          storeRefreshToken(res.data.refreshToken || res.data.data?.refreshToken)
        }
        await prefetchCsrf()
        toast.show(t('login_success'), 'success')
        window.location.href = '/app/clipboard'
      } else {
        toast.show(t('login_failed') + (res.error || ''), 'error')
      }
    }
  } catch (e: any) {
    console.warn('[Auth] Login error:', e)
    toast.show(t('login_failed') + String(e), 'error')
  }
  isLoggingIn.value = false
}

// ===== 2FA 登录挑战验证 =====
async function handle2FAVerify() {
  if (!twoFactorCode.value || twoFactorCode.value.length !== 6) {
    toast.show(t('auth_need_code'), 'error')
    shakeById('lp-2fa')
    return
  }
  isVerifying2FA.value = true
  try {
    const res = await verify2FALogin(twoFactorChallengeToken.value, twoFactorCode.value)
    if (res.ok && res.data?.token) {
      configStore.config.token = res.data.token
      configStore.config.user_id = res.data.user?.id || ''
      localStorage.setItem('clipsync-token', res.data.token)
      storeRefreshToken(res.data.refreshToken)
      await prefetchCsrf()
      toast.show(t('login_success'), 'success')
      window.location.href = '/app/clipboard'
    } else {
      toast.show(t('sec_2fa_verify_fail') + (res.error || ''), 'error')
    }
  } catch (e: any) {
    console.warn('[Auth] 2FA verify error:', e)
    toast.show(t('sec_2fa_verify_fail') + String(e), 'error')
  }
  isVerifying2FA.value = false
}

// 从 2FA 挑战返回登录页
function backToLoginFrom2FA() {
  twoFactorCode.value = ''
  authView.value = 'login-phone'
}

// ===== Register =====
async function handleRegister() {
  if (!regPhone.value || !PHONE_RE.test(regPhone.value)) {
    toast.show(t('val_phone_format'), 'error')
    shakeById('reg-phone')
    return
  }
  if (!regCode.value || regCode.value.length !== 6) {
    toast.show(t('auth_need_code'), 'error')
    shakeById('reg-code')
    return
  }
  if (!regPassword.value || regPassword.value.length < 8) {
    toast.show(t('reg_pwd_min_8'), 'error')
    shakeById('reg-pwd')
    return
  }
  if (regPassword.value !== regConfirm.value) {
    toast.show(t('sp_pwd_mismatch'), 'error')
    shakeById('reg-confirm')
    return
  }
  if (!regAgree.value) {
    toast.show(t('reg_agree_required'), 'error')
    return
  }
  isRegistering.value = true
  try {
    const res = await api('POST', '/api/auth/register', {
      phone: regPhone.value,
      code: regCode.value,
      password: regPassword.value,
      nickname: regNickname.value || undefined,
      email: regEmail.value || undefined,
      accept_tos: true,
      accept_privacy: true,
    })
    if (res.ok) {
      toast.show(t('reg_success_welcome'), 'success')
      // 注册成功后自动登录
      try {
        await configStore.login(regPhone.value, regCode.value)
        emit('login-success')
      } catch {
        authView.value = 'login-phone'
      }
    } else {
      const err = res.error || ''
      if (err.includes('phone')) toast.show(t('err_dup_phone'), 'error')
      else if (err.includes('email')) toast.show(t('err_dup_email'), 'error')
      else toast.show(t('reg_fail') + err, 'error')
    }
  } catch (e: any) {
    console.warn('[Auth] Register error:', e)
    toast.show(t('reg_fail') + String(e), 'error')
  }
  isRegistering.value = false
}

// ===== Set Password =====
async function handleSetPassword() {
  if (!setPwdNew.value || setPwdNew.value.length < 8) {
    toast.show(t('reg_pwd_min_8'), 'error')
    shakeById('sp-pwd')
    return
  }
  if (setPwdNew.value !== setPwdConfirm.value) {
    toast.show(t('sp_pwd_mismatch'), 'error')
    shakeById('sp-confirm')
    return
  }
  isSettingPwd.value = true
  try {
    const res = await api('POST', '/api/auth/set-password', {
      phone: setPwdPhone.value,
      code: setPwdCode.value,
      password: setPwdNew.value,
    })
    if (res.ok) {
      await configStore.login(setPwdPhone.value, setPwdCode.value)
      toast.show(t('login_success'), 'success')
      emit('login-success')
    } else {
      toast.show(t('sp_set_pwd_fail') + (res.error || ''), 'error')
    }
  } catch (e: any) {
    toast.show(t('sp_set_pwd_fail') + String(e), 'error')
  }
  isSettingPwd.value = false
}

// ===== Forgot Password =====
function openForgot() {
  showForgotModal.value = true
  fpStep.value = 'email'
  fpEmail.value = ''
  fpCode.value = ''
  fpNewPwd.value = ''
  fpConfirmPwd.value = ''
}
function closeForgot() {
  showForgotModal.value = false
}
async function fpSendCode() {
  if (!fpEmail.value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fpEmail.value)) {
    toast.show(t('val_email_invalid'), 'error')
    return
  }
  fpCodeSending.value = true
  try {
    await api('POST', '/api/auth/forgot-password', { email: fpEmail.value })
    toast.show(t('auth_code_sent'), 'success')
    fpCodeCountdown.value = 60
    fpCountdownTimer = setInterval(() => {
      fpCodeCountdown.value--
      if (fpCodeCountdown.value <= 0 && fpCountdownTimer) clearInterval(fpCountdownTimer)
    }, 1000)
    fpStep.value = 'reset'
  } catch (e: any) {
    toast.show(t('auth_failed_op') + String(e), 'error')
  }
  fpCodeSending.value = false
}
async function fpReset() {
  if (!fpCode.value || fpCode.value.length !== 6) {
    toast.show(t('auth_need_code'), 'error')
    return
  }
  if (!fpNewPwd.value || fpNewPwd.value.length < 8) {
    toast.show(t('reg_pwd_min_8'), 'error')
    return
  }
  if (fpNewPwd.value !== fpConfirmPwd.value) {
    toast.show(t('sp_pwd_mismatch'), 'error')
    return
  }
  fpSending.value = true
  try {
    const res = await api('POST', '/api/auth/reset-password', {
      email: fpEmail.value,
      code: fpCode.value,
      password: fpNewPwd.value,
    })
    if (res.ok) {
      toast.show(t('toast_pwd_reset'), 'success')
      closeForgot()
    } else {
      toast.show(t('auth_code_invalid'), 'error')
    }
  } catch (e: any) {
    toast.show(t('auth_failed_op') + String(e), 'error')
  }
  fpSending.value = false
}

// ===== Field validation =====
const fieldErrors = ref<Record<string, string>>({})

function validateNickname(val: string) {
  if (!val) {
    fieldErrors.value.nickname = ''
    return
  }
  if (val.length < 2) {
    fieldErrors.value.nickname = t('val_nickname_short')
    return
  }
  if (val.length > 30) {
    fieldErrors.value.nickname = t('val_nickname_long')
    return
  }
  if (!/^[\w\u4e00-\u9fa5]+$/.test(val)) {
    fieldErrors.value.nickname = t('val_nickname_invalid')
    return
  }
  fieldErrors.value.nickname = ''
}

function validateEmail(val: string) {
  if (!val) {
    fieldErrors.value.email = ''
    return
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
    fieldErrors.value.email = t('val_email_invalid')
    return
  }
  fieldErrors.value.email = ''
}

function validateRegPhone(val: string) {
  if (!val) {
    fieldErrors.value.regPhone = ''
    return
  }
  if (!PHONE_RE.test(val)) {
    fieldErrors.value.regPhone = t('val_phone_format')
    return
  }
  fieldErrors.value.regPhone = ''
}

function validateRegCode(val: string) {
  if (!val) {
    fieldErrors.value.regCode = ''
    return
  }
  if (val.length !== 6) {
    fieldErrors.value.regCode = t('val_code_6digit')
    return
  }
  fieldErrors.value.regCode = ''
}

function validateRegConfirm(val: string) {
  if (!val) {
    fieldErrors.value.regConfirm = ''
    return
  }
  if (val !== regPassword.value) {
    fieldErrors.value.regConfirm = t('sp_pwd_mismatch')
    return
  }
  fieldErrors.value.regConfirm = ''
}

// ===== View switching =====
function switchAuthView(view: 'login-phone' | 'login-password' | 'register') {
  authView.value = view
}
function goBackToLogin() {
  authView.value = 'login-phone'
}

// ===== Layout mode: register needs scroll, login/set-password stays centered =====
const isRegisterView = computed(() => authView.value === 'register')
</script>

<template>
  <div class="auth-page">
    <div class="auth-inner">
      <!-- Left: Form -->
      <div :class="['auth-left', { 'auth-left--scrollable': isRegisterView }]">
        <!-- 右上角操作区：语言切换 + 主题切换（并排） -->
        <div class="auth-corner-actions">
          <Button
            variant="ghost"
            size="sm"
            class="theme-pill"
            :title="tf('lang_switch', '切换语言')"
            :aria-label="tf('lang_switch', '切换语言')"
            :aria-expanded="langMenuOpen"
            aria-haspopup="menu"
            @click="toggleLangMenu"
          >
            <Languages :size="14" />
            <span>{{ currentLang === 'zh' ? tf('lang_zh', '中文') : tf('lang_en', 'English') }}</span>
          </Button>
          <div v-if="langMenuOpen" class="lang-menu" role="menu">
            <button
              type="button"
              class="lang-menu-item"
              :class="{ active: currentLang === 'zh' }"
              role="menuitemradio"
              :aria-checked="currentLang === 'zh'"
              @click="pickLang('zh')"
            >
              {{ tf('lang_zh', '中文') }}
            </button>
            <button
              type="button"
              class="lang-menu-item"
              :class="{ active: currentLang === 'en' }"
              role="menuitemradio"
              :aria-checked="currentLang === 'en'"
              @click="pickLang('en')"
            >
              {{ tf('lang_en', 'English') }}
            </button>
          </div>
          <!-- Theme toggle -->
          <Button
            variant="ghost"
            size="sm"
            class="theme-pill"
            :title="resolvedMode === 'dark' ? t('mode_light') : t('mode_dark')"
            @click="toggleMode"
          >
            <Moon v-if="resolvedMode === 'dark'" :size="14" />
            <Sun v-else :size="14" />
            <span>{{ resolvedMode === 'dark' ? t('mode_light') : t('mode_dark') }}</span>
          </Button>
        </div>
        <div class="auth-card">
          <!-- ===== LOGIN ===== -->
          <div v-if="authView === 'login-phone' || authView === 'login-password'" class="auth-view reveal-stagger">
            <div class="auth-brand">
              <AppLogo :size="36" />
              <span class="auth-brand-name">ClipSync</span>
            </div>
            <h1 class="auth-heading">{{ t('login_welcome') }}</h1>
            <p class="auth-subtitle">{{ authTab === 'password' ? t('login_pwd_subtitle') : t('login_subtitle') }}</p>

            <div class="auth-tabs">
              <Button
                :variant="authTab === 'phone' ? 'default' : 'ghost'"
                size="sm"
                class="auth-tab"
                @click="authTab = 'phone'"
                >{{ t('tab_phone_login') }}</Button
              >
              <Button
                :variant="authTab === 'password' ? 'default' : 'ghost'"
                size="sm"
                class="auth-tab"
                @click="authTab = 'password'"
                >{{ t('tab_password_login') }}</Button
              >
            </div>

            <!-- Phone Code Login -->
            <div v-if="authTab === 'phone'" class="auth-form">
              <div class="form-group">
                <label class="form-label">{{ t('login_phone') }}</label>
                <Input
                  id="lp-phone"
                  v-model="authPhone"
                  type="tel"
                  maxlength="11"
                  class="form-input"
                  :placeholder="t('ph_phone_placeholder')"
                />
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('login_code') }}</label>
                <div class="form-row">
                  <Input
                    id="lp-code"
                    v-model="authCode"
                    type="text"
                    maxlength="6"
                    class="form-input"
                    :placeholder="t('ph_code_placeholder')"
                  />
                  <Button
                    id="send-code-btn"
                    variant="outline"
                    size="sm"
                    class="btn-code"
                    :disabled="isSendingCode || codeCountdown > 0"
                    @click="sendCode"
                  >
                    {{ codeCountdown > 0 ? t('code_resend', { s: codeCountdown }) : t('login_send_code') }}
                  </Button>
                </div>
                <TurnstileWidget
                  :open="captchaOpen"
                  @payload="onCaptchaPayload"
                  @enabled="onCaptchaEnabled"
                  @close="onCaptchaClose"
                />
              </div>
              <div class="form-options">
                <label class="checkbox-label"><Checkbox v-model="rememberMe" /> {{ t('login_remember') }}</label>
                <Button variant="link" size="sm" class="link-btn" @click="toast.show(t('toast_code_resent'), 'info')">{{
                  t('login_forgot_code')
                }}</Button>
              </div>
              <StarBorder
                as="div"
                custom-class="w-full"
                color="color-mix(in srgb, var(--primary) 70%, white)"
                speed="4s"
                :thickness="2"
              >
                <Button class="w-full" :disabled="isLoggingIn" @click="handleLogin">
                  <span v-if="isLoggingIn" class="spinner" /> {{ t('login_signin') }}
                </Button>
              </StarBorder>
            </div>

            <!-- Password Login -->
            <div v-else class="auth-form">
              <div class="form-group">
                <label class="form-label">{{ t('login_account') }}</label>
                <Input
                  id="lp-account"
                  v-model="authAccount"
                  type="text"
                  class="form-input"
                  :placeholder="t('ph_account_placeholder')"
                  @keydown.enter="handleLogin"
                />
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('login_password') }}</label>
                <div class="pwd-wrap">
                  <Input
                    id="lp-pwd"
                    v-model="authPassword"
                    :type="showLoginPassword ? 'text' : 'password'"
                    class="form-input"
                    :placeholder="t('ph_password_placeholder')"
                    @keydown.enter="handleLogin"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    class="pwd-toggle"
                    type="button"
                    @click="showLoginPassword = !showLoginPassword"
                  >
                    <EyeOff v-if="showLoginPassword" :size="16" />
                    <Eye v-else :size="16" />
                  </Button>
                </div>
              </div>
              <div class="form-options">
                <label class="checkbox-label"><Checkbox v-model="rememberMe" /> {{ t('login_remember') }}</label>
                <Button variant="link" size="sm" class="link-btn" @click="openForgot">{{ t('login_forgot') }}</Button>
              </div>
              <StarBorder
                as="div"
                custom-class="w-full"
                color="color-mix(in srgb, var(--primary) 70%, white)"
                speed="4s"
                :thickness="2"
              >
                <Button class="w-full" :disabled="isLoggingIn" @click="handleLogin">
                  <span v-if="isLoggingIn" class="spinner" /> {{ t('login_signin') }}
                </Button>
              </StarBorder>
            </div>

            <div class="auth-switch">
              {{ t('login_no_account') }}
              <Button variant="link" size="sm" class="link-btn" @click="switchAuthView('register')">{{
                t('login_create_free')
              }}</Button>
            </div>
            <div class="auth-divider">
              <span>{{ t('login_or_continue') }}</span>
            </div>
            <div class="auth-social">
              <!-- 089：只显示**服务端已配置**的 provider（/oauth/providers 决定）。
                   WeChat / Apple / WeCom 三个空占位（点了只弹"敬请期待"）已移除；
                   账号与备案齐了再按同样方式加回来。 -->
              <button
                v-if="oauthConfigured('github')"
                class="social-btn"
                :title="tf('oauth_github_login', 'GitHub 登录')"
                @click="openOAuth('github')"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path
                    d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"
                  />
                </svg>
              </button>
              <button
                v-if="oauthConfigured('microsoft')"
                class="social-btn"
                :title="tf('oauth_microsoft_login', 'Microsoft 登录')"
                @click="openOAuth('microsoft')"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M3 3h8.5v8.5H3V3zm9.5 0H21v8.5h-8.5V3zM3 12.5h8.5V21H3v-8.5zm9.5 0H21V21h-8.5v-8.5z" />
                </svg>
              </button>
              <span
                v-if="!oauthConfigured('github') && !oauthConfigured('microsoft')"
                style="font-size: 12px; color: var(--text-3, #999)"
                >{{ tf('oauth_third_party_unavailable', '第三方登录暂未开放') }}</span
              >
              <OAuthDeviceModal
                :open="oauthOpen"
                :provider="oauthProvider"
                :provider-name="oauthProviderName"
                :client-id="oauthGithubClientId"
                @close="oauthOpen = false"
                @authorized="onOAuthAuthorized"
              />
            </div>
          </div>

          <!-- ===== 2FA 登录挑战 ===== -->
          <div v-else-if="authView === 'login-2fa'" class="auth-view reveal-stagger">
            <Button variant="ghost" size="sm" class="back-btn" @click="backToLoginFrom2FA"
              ><ArrowLeft :size="14" /> {{ t('login_2fa_back') }}</Button
            >
            <h1 class="auth-heading">{{ t('login_2fa_title') }}</h1>
            <p class="auth-subtitle">{{ t('login_2fa_desc') }}</p>
            <div class="auth-form">
              <div class="form-group">
                <label class="form-label">{{ t('login_2fa_code') }}</label>
                <Input
                  id="lp-2fa"
                  v-model="twoFactorCode"
                  type="text"
                  maxlength="6"
                  class="form-input"
                  :placeholder="t('sec_2fa_code_ph')"
                  @keydown.enter="handle2FAVerify"
                />
              </div>
              <StarBorder
                as="div"
                custom-class="w-full"
                color="color-mix(in srgb, var(--primary) 70%, white)"
                speed="4s"
                :thickness="2"
              >
                <Button class="w-full" :disabled="isVerifying2FA" @click="handle2FAVerify">
                  <span v-if="isVerifying2FA" class="spinner" /> {{ t('login_2fa_verify') }}
                </Button>
              </StarBorder>
            </div>
          </div>

          <!-- ===== REGISTER ===== -->
          <div v-else-if="authView === 'register'" class="auth-view reveal-stagger">
            <Button variant="ghost" size="sm" class="back-btn" @click="switchAuthView('login-phone')"
              ><ArrowLeft :size="14" /> {{ t('btn_back_login') }}</Button
            >
            <h1 class="auth-heading">{{ t('reg_title') }}</h1>
            <p class="auth-subtitle">{{ t('reg_subtitle') }}</p>
            <div class="auth-form">
              <div class="form-group">
                <label class="form-label">{{ t('reg_label_phone') }} <span class="required">*</span></label>
                <Input
                  id="reg-phone"
                  v-model="regPhone"
                  type="tel"
                  maxlength="11"
                  class="form-input"
                  :class="{ error: fieldErrors.regPhone }"
                  :placeholder="t('reg_phone_hint')"
                  @blur="validateRegPhone(regPhone)"
                  @input="fieldErrors.regPhone = ''"
                />
                <div v-if="fieldErrors.regPhone" class="field-error">{{ fieldErrors.regPhone }}</div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('reg_label_nickname') }}</label>
                <Input
                  v-model="regNickname"
                  type="text"
                  maxlength="30"
                  class="form-input"
                  :class="{ error: fieldErrors.nickname }"
                  :placeholder="t('reg_nickname_hint')"
                  @blur="validateNickname(regNickname)"
                  @input="fieldErrors.nickname = ''"
                />
                <div v-if="fieldErrors.nickname" class="field-error">{{ fieldErrors.nickname }}</div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('reg_label_email') }}</label>
                <Input
                  v-model="regEmail"
                  type="email"
                  maxlength="100"
                  class="form-input"
                  :class="{ error: fieldErrors.email }"
                  :placeholder="t('reg_email_hint')"
                  @blur="validateEmail(regEmail)"
                  @input="fieldErrors.email = ''"
                />
                <div v-if="fieldErrors.email" class="field-error">{{ fieldErrors.email }}</div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('login_code') }} <span class="required">*</span></label>
                <div class="form-row">
                  <Input
                    id="reg-code"
                    v-model="regCode"
                    type="text"
                    maxlength="6"
                    class="form-input"
                    :class="{ error: fieldErrors.regCode }"
                    :placeholder="t('ph_code_placeholder')"
                    @blur="validateRegCode(regCode)"
                    @input="fieldErrors.regCode = ''"
                  />
                  <Button
                    class="btn-code"
                    variant="outline"
                    size="sm"
                    :disabled="isSendingCode || codeCountdown > 0"
                    @click="sendCode"
                  >
                    {{ codeCountdown > 0 ? t('code_resend', { s: codeCountdown }) : t('login_send_code') }}
                  </Button>
                </div>
                <TurnstileWidget
                  :open="captchaOpen"
                  @payload="onCaptchaPayload"
                  @enabled="onCaptchaEnabled"
                  @close="onCaptchaClose"
                />
                <div v-if="fieldErrors.regCode" class="field-error">{{ fieldErrors.regCode }}</div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('sp_set_pwd_label') }} <span class="required">*</span></label>
                <div class="pwd-wrap">
                  <Input
                    id="reg-pwd"
                    v-model="regPassword"
                    :type="showRegPassword ? 'text' : 'password'"
                    class="form-input"
                    :placeholder="t('sp_pwd_hint')"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    class="pwd-toggle"
                    type="button"
                    @click="showRegPassword = !showRegPassword"
                  >
                    <EyeOff v-if="showRegPassword" :size="16" />
                    <Eye v-else :size="16" />
                  </Button>
                </div>
                <div v-if="regPassword.length > 0" class="pwd-strength">
                  <div
                    class="strength-bar"
                    :class="strengthClass(regPwdStrength.score)"
                    :style="{ width: regPwdStrength.score * 25 + '%' }"
                  ></div>
                  <span class="strength-label">{{ regPwdStrength.label }}</span>
                </div>
                <div v-if="regPassword.length > 0" class="pwd-rules">
                  <span :class="regPassword.length >= 8 ? 'valid' : 'invalid'">{{ t('sp_rule_length') }}</span>
                  <span :class="/\d/.test(regPassword) ? 'valid' : 'invalid'">{{ t('sp_rule_number') }}</span>
                  <span :class="/[a-zA-Z]/.test(regPassword) ? 'valid' : 'invalid'">{{ t('sp_rule_letter') }}</span>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('sp_confirm_pwd') }} <span class="required">*</span></label>
                <div class="pwd-wrap">
                  <Input
                    id="reg-confirm"
                    v-model="regConfirm"
                    :type="showRegConfirm ? 'text' : 'password'"
                    class="form-input"
                    :class="{ error: fieldErrors.regConfirm }"
                    :placeholder="t('sp_confirm_hint')"
                    @blur="validateRegConfirm(regConfirm)"
                    @input="fieldErrors.regConfirm = ''"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    class="pwd-toggle"
                    type="button"
                    @click="showRegConfirm = !showRegConfirm"
                  >
                    <EyeOff v-if="showRegConfirm" :size="16" />
                    <Eye v-else :size="16" />
                  </Button>
                </div>
                <div v-if="fieldErrors.regConfirm" class="field-error">{{ fieldErrors.regConfirm }}</div>
              </div>
              <label class="checkbox-label" style="margin-top: -4px">
                <Checkbox v-model="regAgree" /> {{ t('reg_agree_text')
                }}<Button
                  variant="link"
                  size="sm"
                  class="link-btn link-inline"
                  @click="toast.show(t('toast_tos_soon'), 'info')"
                  >{{ t('reg_tos') }}</Button
                >{{ t('reg_and')
                }}<Button
                  variant="link"
                  size="sm"
                  class="link-btn link-inline"
                  @click="toast.show(t('toast_privacy_soon'), 'info')"
                  >{{ t('reg_privacy') }}</Button
                >
              </label>
              <StarBorder
                as="div"
                custom-class="w-full"
                color="color-mix(in srgb, var(--primary) 70%, white)"
                speed="4s"
                :thickness="2"
              >
                <Button class="w-full" :disabled="isRegistering" @click="handleRegister">
                  <span v-if="isRegistering" class="spinner" /> {{ t('reg_submit') }}
                </Button>
              </StarBorder>
            </div>
            <div class="auth-divider">
              <span>{{ t('reg_or_social') }}</span>
            </div>
            <div class="auth-social">
              <!-- 089：注册页同登录页——只显示已配置的 provider；三个空占位已移除 -->
              <button
                v-if="oauthConfigured('github')"
                class="social-btn"
                :title="tf('oauth_github_signup', 'GitHub 注册/登录')"
                @click="openOAuth('github')"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path
                    d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"
                  />
                </svg>
              </button>
              <button
                v-if="oauthConfigured('microsoft')"
                class="social-btn"
                :title="tf('oauth_microsoft_signup', 'Microsoft 注册/登录')"
                @click="openOAuth('microsoft')"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M3 3h8.5v8.5H3V3zm9.5 0H21v8.5h-8.5V3zM3 12.5h8.5V21H3v-8.5zm9.5 0H21V21h-8.5v-8.5z" />
                </svg>
              </button>
              <OAuthDeviceModal
                :open="oauthOpen"
                :provider="oauthProvider"
                :provider-name="oauthProviderName"
                :client-id="oauthGithubClientId"
                @close="oauthOpen = false"
                @authorized="onOAuthAuthorized"
              />
            </div>
            <div class="auth-switch">
              {{ t('reg_has_account') }}
              <Button variant="link" size="sm" class="link-btn" @click="switchAuthView('login-phone')">{{
                t('reg_sign_in_now')
              }}</Button>
            </div>
          </div>

          <!-- ===== SET PASSWORD ===== -->
          <div v-else-if="authView === 'set-password'" class="auth-view reveal-stagger">
            <Button variant="ghost" size="sm" class="back-btn" @click="goBackToLogin()"
              ><ArrowLeft :size="14" /> {{ t('btn_back_login') }}</Button
            >
            <!-- Step indicator -->
            <div class="sp-steps">
              <div class="sp-step completed">
                <div class="sp-step-num">✓</div>
                <span>{{ t('sp_verify_identity') }}</span>
              </div>
              <div class="sp-step-line completed"></div>
              <div class="sp-step active">
                <div class="sp-step-num">2</div>
                <span>{{ t('sp_set_password') }}</span>
              </div>
            </div>
            <h1 class="auth-heading" style="font-size: 20px">{{ t('sp_new_account') }}</h1>
            <p class="auth-subtitle">{{ t('sp_new_account_desc') }}</p>
            <div class="auth-form">
              <div class="form-group">
                <label class="form-label">{{ t('sp_set_pwd_label') }}</label>
                <div class="pwd-wrap">
                  <Input
                    id="sp-pwd"
                    v-model="setPwdNew"
                    :type="showSetPwdPassword ? 'text' : 'password'"
                    class="form-input"
                    :placeholder="t('sp_pwd_hint')"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    class="pwd-toggle"
                    type="button"
                    @click="showSetPwdPassword = !showSetPwdPassword"
                  >
                    <EyeOff v-if="showSetPwdPassword" :size="16" />
                    <Eye v-else :size="16" />
                  </Button>
                </div>
                <div v-if="setPwdNew.length > 0" class="pwd-strength">
                  <div
                    class="strength-bar"
                    :class="strengthClass(setPwdStrength.score)"
                    :style="{ width: setPwdStrength.score * 25 + '%' }"
                  ></div>
                  <span class="strength-label">{{ setPwdStrength.label }}</span>
                </div>
                <div v-if="setPwdNew.length > 0" class="pwd-rules">
                  <span :class="setPwdNew.length >= 8 ? 'valid' : 'invalid'">{{ t('sp_rule_length') }}</span>
                  <span :class="/\d/.test(setPwdNew) ? 'valid' : 'invalid'">{{ t('sp_rule_number') }}</span>
                  <span :class="/[a-zA-Z]/.test(setPwdNew) ? 'valid' : 'invalid'">{{ t('sp_rule_letter') }}</span>
                </div>
              </div>
              <div class="form-group">
                <label class="form-label">{{ t('sp_confirm_pwd') }}</label>
                <div class="pwd-wrap">
                  <Input
                    id="sp-confirm"
                    v-model="setPwdConfirm"
                    :type="showSetPwdConfirm ? 'text' : 'password'"
                    class="form-input"
                    :placeholder="t('sp_confirm_hint')"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    class="pwd-toggle"
                    type="button"
                    @click="showSetPwdConfirm = !showSetPwdConfirm"
                  >
                    <EyeOff v-if="showSetPwdConfirm" :size="16" />
                    <Eye v-else :size="16" />
                  </Button>
                </div>
              </div>
              <StarBorder
                as="div"
                custom-class="w-full"
                color="color-mix(in srgb, var(--primary) 70%, white)"
                speed="4s"
                :thickness="2"
              >
                <Button class="w-full" :disabled="isSettingPwd || !setPwdValid" @click="handleSetPassword">
                  <span v-if="isSettingPwd" class="spinner" /> {{ t('sp_complete_register') }}
                </Button>
              </StarBorder>
            </div>
          </div>
        </div>
      </div>

      <!-- Right: Brand panel — Aurora 流光 + 墨蓝 scrim + 玻璃宣言卡 -->
      <div class="auth-right">
        <div class="auth-right-bg" aria-hidden="true" />
        <div class="auth-aurora-wrap" aria-hidden="true">
          <Aurora :color-stops="auroraStops" :amplitude="1.05" :blend="0.58" :speed="0.6" />
        </div>
        <div class="auth-right-scrim" aria-hidden="true" />
        <div class="auth-right-content">
          <div class="brand-pill">
            <span class="brand-pill-dot" aria-hidden="true" />
            <span>{{
              currentLang === 'en' ? 'Cross-device · Real-time · Optional E2EE' : '跨设备 · 实时 · 端到端可选加密'
            }}</span>
          </div>
          <h2 class="brand-headline">
            {{ currentLang === 'en' ? 'The best way to sync' : '跨设备同步' }}
            <span class="brand-headline-sub">{{
              currentLang === 'en' ? 'your clipboard across devices.' : '剪贴板的最佳方式'
            }}</span>
          </h2>
          <p class="brand-desc">
            {{
              currentLang === 'en'
                ? 'Copy once on your phone or laptop. Pick it up everywhere, instantly and securely.'
                : '在一处复制，随处粘贴。实时加密同步，灵感不在设备之间断流。'
            }}
          </p>
          <div class="sync-graphic" aria-hidden="true">
            <svg viewBox="0 0 260 64" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path class="sync-line" d="M52 32 H130 M130 32 H208" stroke="rgba(186, 210, 255, 0.45)" stroke-width="1.2" stroke-dasharray="4 4" />
              <circle cx="130" cy="32" r="18" fill="rgba(58, 107, 224, 0.28)" stroke="rgba(167, 197, 255, 0.6)" />
              <rect x="121" y="27" width="18" height="10" rx="2.5" stroke="#DCE8FF" stroke-width="1.4" />
              <rect x="117" y="31" width="14" height="9" rx="2" fill="#3A6BE0" stroke="#DCE8FF" stroke-width="1.2" />
              <circle cx="44" cy="32" r="18" fill="rgba(255, 255, 255, 0.08)" stroke="rgba(255, 255, 255, 0.25)" />
              <rect x="37" y="25" width="14" height="12" rx="2" stroke="#E5EEFF" stroke-width="1.4" />
              <circle cx="216" cy="32" r="18" fill="rgba(255, 255, 255, 0.08)" stroke="rgba(255, 255, 255, 0.25)" />
              <rect x="211" y="22" width="10" height="19" rx="2.5" stroke="#E5EEFF" stroke-width="1.4" />
            </svg>
          </div>
          <p class="quote-author">ClipSync · Clearline Atelier</p>
        </div>
      </div>
    </div>

    <!-- ===== FORGOT PASSWORD MODAL ===== -->
    <Teleport to="body">
      <div v-if="showForgotModal" class="modal-overlay" @click.self="closeForgot">
        <div class="modal-box">
          <Button variant="ghost" size="icon" class="modal-close" @click="closeForgot"><X :size="18" /></Button>
          <h2 class="modal-title">{{ t('fp_title') }}</h2>
          <!-- Step 1: Email -->
          <div v-if="fpStep === 'email'" class="modal-form">
            <div class="form-group">
              <label class="form-label">{{ t('fp_email_label') }}</label>
              <Input
                v-model="fpEmail"
                type="email"
                class="form-input"
                :placeholder="t('fp_email_hint')"
                @keydown.enter="fpSendCode"
              />
            </div>
            <Button class="w-full" :disabled="fpCodeSending" @click="fpSendCode">
              <span v-if="fpCodeSending" class="spinner" /> {{ t('fp_send_code') }}
            </Button>
          </div>
          <!-- Step 2: Reset -->
          <div v-else class="modal-form">
            <div class="form-group">
              <label class="form-label">{{ t('login_code') }}</label>
              <Input
                v-model="fpCode"
                type="text"
                maxlength="6"
                class="form-input"
                :placeholder="t('ph_code_placeholder')"
              />
            </div>
            <div class="form-group">
              <label class="form-label">{{ t('sp_set_pwd_label') }}</label>
              <div class="pwd-wrap">
                <Input
                  v-model="fpNewPwd"
                  :type="showFpNewPwd ? 'text' : 'password'"
                  class="form-input"
                  :placeholder="t('sp_pwd_hint')"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  class="pwd-toggle"
                  type="button"
                  @click="showFpNewPwd = !showFpNewPwd"
                >
                  <EyeOff v-if="showFpNewPwd" :size="16" />
                  <Eye v-else :size="16" />
                </Button>
              </div>
              <div v-if="fpNewPwd.length > 0" class="pwd-strength">
                <div
                  class="strength-bar"
                  :class="strengthClass(fpPwdStrength.score)"
                  :style="{ width: fpPwdStrength.score * 25 + '%' }"
                ></div>
                <span class="strength-label">{{ fpPwdStrength.label }}</span>
              </div>
              <div v-if="fpNewPwd.length > 0" class="pwd-rules">
                <span :class="fpNewPwd.length >= 8 ? 'valid' : 'invalid'">{{ t('sp_rule_length') }}</span>
                <span :class="/\d/.test(fpNewPwd) ? 'valid' : 'invalid'">{{ t('sp_rule_number') }}</span>
                <span :class="/[a-zA-Z]/.test(fpNewPwd) ? 'valid' : 'invalid'">{{ t('sp_rule_letter') }}</span>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">{{ t('sp_confirm_pwd') }}</label>
              <div class="pwd-wrap">
                <Input
                  v-model="fpConfirmPwd"
                  :type="showFpConfirm ? 'text' : 'password'"
                  class="form-input"
                  :placeholder="t('sp_confirm_hint')"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  class="pwd-toggle"
                  type="button"
                  @click="showFpConfirm = !showFpConfirm"
                >
                  <EyeOff v-if="showFpConfirm" :size="16" />
                  <Eye v-else :size="16" />
                </Button>
              </div>
            </div>
            <Button class="w-full" :disabled="fpSending" @click="fpReset">
              <span v-if="fpSending" class="spinner" /> {{ t('fp_reset_btn') }}
            </Button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* ===== Page layout ===== */
.auth-page {
  /* decorations:false 后顶部有 42px 自定义标题栏（App.vue 挂载），这里让出其高度 */
  height: calc(100vh - 42px);
  height: calc(100dvh - 42px);
  background: var(--bg-base);
  overflow: hidden;
}
.auth-inner {
  display: grid;
  grid-template-columns: 3fr 2fr;
  height: 100%;
}
@media (max-width: 900px) {
  .auth-inner {
    grid-template-columns: 1fr;
  }
  .auth-right {
    display: none;
  }
}

/* ===== Left column ===== */
/* Default mode (login / set-password): centered, no scrollbar */
.auth-left {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48px 40px;
}
.auth-card {
  width: 100%;
  max-width: 420px;
}

/* Register mode: content overflows viewport → scrollable from top */
.auth-left--scrollable {
  align-items: flex-start;
  justify-content: center;
  overflow-y: auto;
  height: 100%;
  min-height: 0;
}
.auth-left--scrollable .auth-card {
  margin-top: 0;
  margin-bottom: 48px;
  padding-top: 8px;
  padding-bottom: 24px;
}

/* ===== Auth view transition ===== */
.auth-view {
  animation: authViewIn 0.3s ease;
}
@keyframes authViewIn {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ===== Brand ===== */
.auth-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 32px;
}
.auth-logo {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  background: var(--accent);
  color: var(--text-inverse);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 16px;
}
.auth-brand-name {
  font-size: 17px;
  font-weight: 700;
  color: var(--text-primary);
}

/* ===== Heading ===== */
.auth-heading {
  font-size: 24px;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0 0 8px;
  line-height: 1.2;
}
.auth-subtitle {
  font-size: 14px;
  color: var(--text-secondary);
  margin: 0 0 28px;
  line-height: 1.5;
}

/* ===== Tabs ===== */
.auth-tabs {
  display: flex;
  gap: 4px;
  padding: 4px;
  background: var(--bg-hover);
  border-radius: var(--radius-md);
  margin-bottom: 24px;
}
.auth-tab {
  flex: 1;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
}

/* ===== Form ===== */
.auth-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.form-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}
.required {
  color: var(--danger);
  font-weight: 600;
}
.form-input {
  height: 42px;
  padding: 0 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-base);
  color: var(--text-primary);
  font-size: 14px;
  outline: none;
  transition: border-color 150ms;
  width: 100%;
  box-sizing: border-box;
}
.form-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-light);
}
.form-row {
  display: flex;
  gap: 10px;
}
.form-row .form-input {
  flex: 1;
}
.form-options {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
}
.checkbox-label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 13px;
}

/* ===== Buttons ===== */
/* .btn-primary / .btn-block removed — replaced by shadcn <Button> */
.btn-code {
  height: 42px;
  padding: 0 14px;
  border-radius: var(--radius-md);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 150ms;
}
.btn-code:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.btn-code:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ===== Spinner ===== */
.spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid var(--accent-light);
  border-top-color: var(--text-inverse);
  border-radius: 50%;
  animation: spin 0.6s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ===== Shake animation ===== */
@keyframes shake {
  0%,
  100% {
    transform: translateX(0);
  }
  20%,
  60% {
    transform: translateX(-4px);
  }
  40%,
  80% {
    transform: translateX(4px);
  }
}
:global(.shake) {
  animation: shake 0.4s ease;
}

/* ===== Password field ===== */
.pwd-wrap {
  position: relative;
}
.pwd-wrap .form-input {
  padding-right: 42px;
}
.pwd-toggle {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  cursor: pointer;
  color: var(--text-tertiary);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: var(--radius-sm);
  transition: all 150ms;
}
.pwd-toggle:hover {
  background: var(--bg-hover);
  color: var(--text-secondary);
}

/* ===== Password strength ===== */
.pwd-strength {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.strength-bar {
  height: 3px;
  border-radius: 2px;
  background: var(--border-default);
  transition: all 0.2s;
}
.strength-bar.weak {
  background: var(--danger);
  width: 25% !important;
}
.strength-bar.fair {
  background: var(--warning);
  width: 50% !important;
}
.strength-bar.good {
  background: var(--info);
  width: 75% !important;
}
.strength-bar.strong {
  background: var(--success);
  width: 100% !important;
}
.strength-label {
  font-size: 11px;
  color: var(--text-tertiary);
}

/* ===== Password rules ===== */
.pwd-rules {
  display: flex;
  gap: 12px;
  margin-top: 6px;
  font-size: 11px;
  color: var(--text-tertiary);
  flex-wrap: wrap;
}
.pwd-rules span.valid {
  color: var(--success);
}
.pwd-rules span.invalid {
  color: var(--danger);
}

/* ===== Field validation errors ===== */
.field-error {
  font-size: 11.5px;
  color: var(--danger);
  margin-top: 4px;
}
.form-input.error {
  border-color: var(--danger);
}
.form-input.error:focus {
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.1);
}

/* ===== Links ===== */
.auth-switch {
  text-align: center;
  margin-top: 20px;
  font-size: 13px;
  color: var(--text-secondary);
}
/* .link-btn base removed — now rendered via <Button variant="link"> */

/* ===== Divider ===== */
.auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 20px 0 16px;
  font-size: 12px;
  color: var(--text-tertiary);
}
.auth-divider::before,
.auth-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-default);
}
.auth-divider span {
  white-space: nowrap;
}

/* ===== Social buttons ===== */
.auth-social {
  display: flex;
  justify-content: center;
  gap: 12px;
}
.social-btn {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--text-secondary);
  transition: all 150ms;
}
.social-btn:hover {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}

/* ===== 右上角操作区：语言切换 + 主题切换 ===== */
.auth-corner-actions {
  position: absolute;
  top: 20px;
  right: 20px;
  z-index: var(--z-sticky);
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.lang-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  min-width: 120px;
  padding: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-dropdown);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.lang-menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease;
}
.lang-menu-item:hover {
  background: var(--bg-hover);
}
.lang-menu-item.active {
  color: var(--accent);
  background: var(--accent-bg);
  font-weight: 600;
}
.lang-menu-item:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
.theme-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border-radius: 17px;
  border: 1px solid var(--border-default);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 150ms;
}
.theme-pill:hover {
  background: var(--bg-hover);
  border-color: var(--accent);
  color: var(--accent);
}

/* ===== Back button ===== */
.back-btn {
  margin-bottom: 16px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
}
.back-btn:hover {
  color: var(--text-primary);
}
.link-inline {
  height: auto;
  padding: 0;
  vertical-align: baseline;
}

/* ===== Set Password Steps ===== */
.sp-steps {
  display: flex;
  align-items: center;
  gap: 0;
  margin-bottom: 24px;
}
.sp-step {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-tertiary);
}
.sp-step.active,
.sp-step.completed {
  color: var(--text-primary);
}
.sp-step-num {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  border: 2px solid var(--border-default);
  background: var(--bg-surface);
}
.sp-step.active .sp-step-num {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--text-inverse);
}
.sp-step.completed .sp-step-num {
  border-color: var(--success);
  background: var(--success);
  color: var(--scrim-foreground);
}
.sp-step-line {
  width: 32px;
  height: 2px;
  background: var(--border-default);
  margin: 0 8px;
}
.sp-step-line.completed {
  background: var(--success);
}

/* ===== Right panel =====
   登录页右侧是固定的品牌宣传面板（深蓝/靛紫渐变），刻意不随明暗主题变化：
   它是营销视觉，不是功能表面，套主题 token 会在浅色主题下丢失品牌感。 */
/* stylelint-disable color-no-hex */
.auth-right {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: #0f172a;
  height: 100%;
}
.auth-right-bg {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 90% 70% at 25% 20%, #16264c 0%, #0d1526 70%);
}
.auth-aurora-wrap {
  position: absolute;
  inset: 0;
  opacity: 0.88;
}
.auth-right-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(10, 14, 28, 0.15) 0%, rgba(10, 14, 28, 0.32) 48%, rgba(10, 14, 28, 0.55) 100%);
}
.auth-view .auth-logo {
  animation: auth-logo-pop 0.5s var(--ease) 0.15s backwards;
}

@media (prefers-reduced-motion: reduce) {
  .auth-view .auth-logo {
    animation: none;
  }
}

@keyframes fx-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}


@keyframes auth-logo-pop {
  from {
    opacity: 0;
    transform: scale(0.6);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.auth-right-content {
  position: relative;
  z-index: var(--z-sticky);
  text-align: center;
  padding: 48px 40px;
  color: var(--scrim-foreground);
  max-width: 380px;
}
/* stylelint-enable color-no-hex */
.quote-text {
  font-size: 20px;
  font-weight: 500;
  line-height: 1.6;
  margin: 0 0 20px;
  color: rgba(255, 255, 255, 0.92);
}
.quote-author {
  font-size: 12px;
  letter-spacing: 0.06em;
  color: rgba(226, 234, 255, 0.72);
  margin: 18px 0 0;
  animation: fx-fade-in 0.6s var(--ease) 0.5s backwards;
}
.brand-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  margin-bottom: 22px;
  border-radius: 999px;
  border: 1px solid rgba(186, 210, 255, 0.26);
  background: rgba(16, 25, 48, 0.52);
  backdrop-filter: blur(10px);
  font-size: 11.5px;
  font-weight: 500;
  color: rgba(232, 240, 255, 0.92);
  animation: auth-blur-in 0.55s var(--ease) 0.08s backwards;
}
.brand-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #4ade80;
  box-shadow: 0 0 8px rgba(74, 222, 128, 0.8);
}
.brand-headline {
  margin: 0 0 14px;
  font-size: clamp(24px, 2.5vw, 32px);
  line-height: 1.28;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #ffffff;
  text-shadow: 0 2px 18px rgba(6, 10, 24, 0.35);
  animation: auth-blur-in 0.62s var(--ease) 0.16s backwards;
}
.brand-headline-sub {
  display: block;
  background: linear-gradient(90deg, #c7dcff 0%, #e5d8ff 50%, #a8e5ff 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.brand-desc {
  margin: 0 auto 24px;
  max-width: 320px;
  font-size: 13.5px;
  line-height: 1.7;
  color: rgba(228, 236, 252, 0.88);
  animation: auth-blur-in 0.62s var(--ease) 0.26s backwards;
}
.sync-graphic {
  width: 240px;
  margin: 0 auto;
  padding: 10px 14px 4px;
  border-radius: 18px;
  background: rgba(12, 20, 40, 0.38);
  border: 1px solid rgba(186, 210, 255, 0.16);
  backdrop-filter: blur(12px);
  animation: auth-blur-in 0.66s var(--ease) 0.34s backwards;
}
@keyframes auth-blur-in {
  from {
    opacity: 0;
    filter: blur(8px);
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    filter: blur(0);
    transform: none;
  }
}
html.reduce-motion .brand-pill,
html.reduce-motion .brand-headline,
html.reduce-motion .brand-desc,
html.reduce-motion .sync-graphic {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .brand-pill,
  .brand-headline,
  .brand-desc,
  .sync-graphic {
    animation: none;
  }
}

/* ===== Forgot Password Modal ===== */
.modal-overlay {
  position: fixed;
  inset: 0;
  background: var(--bg-modal-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
}
.modal-box {
  position: relative;
  background: var(--bg-surface);
  border-radius: var(--radius-lg);
  padding: 32px;
  width: 100%;
  max-width: 400px;
  box-shadow: var(--shadow-modal);
}
.modal-close {
  position: absolute;
  top: 12px;
  right: 16px;
  background: none;
  border: none;
  color: var(--text-tertiary);
  cursor: pointer;
}
.modal-close:hover {
  color: var(--text-primary);
}
.modal-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary);
  margin: 0 0 24px;
}
.modal-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
</style>
