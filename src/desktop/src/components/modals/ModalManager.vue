<script setup lang="ts">
import { watch, reactive, ref, onMounted, defineAsyncComponent } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useTheme } from '@/composables/useTheme'
import { useNotifications } from '@/composables/useNotifications'
import { CircleCheck, QrCode } from 'lucide-vue-next'
import ModalDialog from '@/components/ui/ModalDialog.vue'
import Button from '@/components/ui/button/Button.vue'
import Switch from '@/components/ui/switch/Switch.vue'
import SessionsModal from '@/components/modals/SessionsModal.vue'
import ShortcutsModal from '@/components/modals/ShortcutsModal.vue'
import FeedbackModal from '@/components/modals/FeedbackModal.vue'
import ForgotPasswordModal from '@/components/modals/ForgotPasswordModal.vue'
import VersionHistoryModal from '@/components/modals/VersionHistoryModal.vue'
import './modal-shared.css'

// 重型子弹窗按激活类型首次打开后锁存挂载（ever-opened set）：
// 首次未打开不实例化、不拉 chunk；关闭后保持挂载让内部 ModalDialog 的退场动画完整播完。
const QrPairingModals = defineAsyncComponent(() => import('@/components/modals/QrPairingModals.vue'))
const PricingPaymentModals = defineAsyncComponent(() => import('@/components/modals/PricingPaymentModals.vue'))
const BillingModal = defineAsyncComponent(() => import('@/components/modals/BillingModal.vue'))
const ImagePreviewModal = defineAsyncComponent(() => import('@/components/modals/ImagePreviewModal.vue'))
const DocPreviewModal = defineAsyncComponent(() => import('@/components/modals/DocPreviewModal.vue'))

const props = defineProps<{
  showModalType: string
  showForgotPwd?: boolean
  previewItem?: any
  previewType?: string
  confirmMessage?: string
  versionItemId?: string
}>()
const emit = defineEmits<{
  'close-modal': []
  'close-forgot-pwd': []
  'close-preview': []
  'confirm-action': []
  'switch-modal': [type: string]
  'show-pin-dialog': []
  'show-pin-setup': []
  'toggle-sensitive': [item: any]
}>()

const { t, tf } = useI18n()
const { allThemes, setStyle, currentStyle } = useTheme()
const { savePreference, loadPreferencesInto, PREF_TYPE_BY_KEY } = useNotifications()

const appVersion = ref('')
onMounted(async () => {
  try {
    const { getVersion } = await import('@tauri-apps/api/app')
    appVersion.value = await getVersion()
  } catch {
    appVersion.value = ''
  }
})

// 各类弹窗的首次激活锁存：切换其它弹窗时不互相触发重新挂载，但关闭时保留实例播退场
const everTypes = reactive<Record<string, boolean>>({})
watch(
  () => props.showModalType,
  (type) => {
    if (type) everTypes[type] = true
  },
  { immediate: true },
)
const imageEver = ref(false)
const docEver = ref(false)
watch(
  () => [props.previewType, props.previewItem] as const,
  ([type, item]) => {
    if (!item) return
    if (type === 'image') imageEver.value = true
    if (type === 'text' || type === 'file') docEver.value = true
  },
  { immediate: true },
)

const showQrGroup = computedEver(['pair-generate', 'pair-scan'])
const showPricingGroup = computedEver(['pricing', 'checkout', 'payment-result'])
const showBillingGroup = computedEver(['billing'])
function computedEver(types: string[]) {
  return () => types.some((k) => everTypes[k])
}

// 主题缩略图：按每个主题明确映射 bg/surface/text/accent 四色，兼容 allThemes 任意长度与新增 4 皮肤
const THEME_PALETTES: Record<string, { bg: string; surface: string; text: string; accent: string }> = {
  clearline: { bg: '#F6F8FB', surface: '#FFFFFF', text: '#1A2233', accent: '#3A6BE0' },
  obsidian: { bg: '#0E1016', surface: '#171B26', text: '#EEF2F8', accent: '#7C9CFF' },
  paper: { bg: '#F6F3EC', surface: '#FFFDF9', text: '#2E2A24', accent: '#C2703D' },
  mono: { bg: '#FAFAFA', surface: '#FFFFFF', text: '#111111', accent: '#18181B' },
  vercel: { bg: '#FAFAFA', surface: '#FFFFFF', text: '#111111', accent: '#2563EB' },
  clipsync: { bg: '#F8F7FF', surface: '#FFFFFF', text: '#1E1B4B', accent: '#6366F1' },
  notion: { bg: '#F7F6F3', surface: '#FFFFFF', text: '#2B2B28', accent: '#2383E2' },
  linear: { bg: '#08090A', surface: '#141518', text: '#F4F5F6', accent: '#5E6AD2' },
  apple: { bg: '#F5F5F7', surface: '#FFFFFF', text: '#1D1D1F', accent: '#007AFF' },
  raycast: { bg: '#07080A', surface: '#1B1C1E', text: '#F5F5F7', accent: '#FF6363' },
  arc: { bg: '#F7F3FF', surface: '#FFFFFF', text: '#201A33', accent: '#8B5CF6' },
}
function themePreviewStyle(value: string) {
  const p = THEME_PALETTES[value] || THEME_PALETTES.clearline
  return {
    background: `linear-gradient(135deg, ${p.bg} 0%, ${p.surface} 100%)`,
    color: p.text,
    borderColor: p.surface,
  }
}
function themeAccentStyle(value: string) {
  const p = THEME_PALETTES[value] || THEME_PALETTES.clearline
  return { backgroundColor: p.accent }
}

function goSecuritySettings() {
  const payload = { section: 'privacy', subPage: 'security' }
  try {
    sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify(payload))
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent('clipsync:open-settings-section', { detail: payload }))
  emit('close-modal')
}

// 通知偏好：去掉 twoFA 与 loginNotification（均未接后端 PREF_TYPE_BY_KEY），只保留 4 个真实后端同步开关
const SEC_NOTIF_KEY = 'clipsync-sec-notif'
interface SecNotifPrefs {
  nfNewDevice: boolean
  nfSyncDone: boolean
  nfSecurity: boolean
  nfUpdates: boolean
}
const defaultSecNotif: SecNotifPrefs = {
  nfNewDevice: true,
  nfSyncDone: true,
  nfSecurity: true,
  nfUpdates: true,
}
function loadSecNotif(): SecNotifPrefs {
  try {
    const raw = localStorage.getItem(SEC_NOTIF_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      return {
        nfNewDevice: parsed.nfNewDevice ?? true,
        nfSyncDone: parsed.nfSyncDone ?? true,
        nfSecurity: parsed.nfSecurity ?? true,
        nfUpdates: parsed.nfUpdates ?? true,
      }
    }
  } catch {
    /* ignore */
  }
  return { ...defaultSecNotif }
}
function saveSecNotif(partial: Partial<SecNotifPrefs>) {
  Object.assign(secNotif, partial)
  localStorage.setItem(SEC_NOTIF_KEY, JSON.stringify({ ...secNotif }))
  Object.keys(partial).forEach((key) => {
    if (key in PREF_TYPE_BY_KEY) savePreference(key, (partial as any)[key])
  })
}
const secNotif = reactive(loadSecNotif())

watch(
  () => props.showModalType,
  (type) => {
    if (type === 'notifications') loadPreferencesInto(secNotif)
  },
  { immediate: true },
)
</script>

<template>
  <!-- Theme -->
  <ModalDialog :open="showModalType === 'themes'" :title="t('modal_themes')" max-width="520px" @close="emit('close-modal')">
    <div class="theme-grid">
      <div
        v-for="th in allThemes"
        :key="th.value"
        :class="['theme-opt', { active: currentStyle === th.value }]"
        @click="
          () => {
            setStyle(th.value as any)
            emit('close-modal')
          }
        "
      >
        <div class="theme-preview" :style="themePreviewStyle(th.value)">
          <span class="theme-preview-dot" :style="themeAccentStyle(th.value)" />
          <span>{{ th.label }}</span>
        </div>
        <div class="theme-name">{{ th.label }}</div>
      </div>
    </div>
  </ModalDialog>

  <ShortcutsModal :show-modal-type="showModalType" @close="emit('close-modal')" />
  <SessionsModal :show-modal-type="showModalType" @close="emit('close-modal')" />

  <!-- Security -->
  <ModalDialog
    :open="showModalType === 'security'"
    :title="t('modal_security')"
    max-width="480px"
    @close="emit('close-modal')"
  >
    <div class="sec-list">
      <div class="sec-item sec-item--column">
        <div class="sec-label">{{ t('sec_2fa') }}</div>
        <div class="sec-hint">
          {{ tf('modal_sec_2fa_desc', '两步验证由服务端会话保护，请前往安全设置完成验证与开关') }}
        </div>
        <Button size="sm" variant="default" class="mt-2" @click="goSecuritySettings">
          {{ tf('modal_sec_go_security', '前往安全设置') }}
        </Button>
      </div>
    </div>
  </ModalDialog>

  <PricingPaymentModals
    v-if="showPricingGroup()"
    :show-modal-type="showModalType"
    @close="emit('close-modal')"
    @switch-modal="(type) => emit('switch-modal', type)"
  />
  <BillingModal
    v-if="showBillingGroup()"
    :show-modal-type="showModalType"
    @close="emit('close-modal')"
  />

  <!-- Notifications -->
  <ModalDialog
    :open="showModalType === 'notifications'"
    :title="t('modal_notif')"
    max-width="480px"
    @close="emit('close-modal')"
  >
    <div class="sec-list">
      <div class="sec-item">
        <div>
          <div class="sec-label">{{ t('nf_new_device') }}</div>
          <div class="sec-hint">{{ t('nf_new_device_h') }}</div>
        </div>
        <Switch
          :model-value="secNotif.nfNewDevice"
          @update:model-value="(v: boolean) => saveSecNotif({ nfNewDevice: v })"
        />
      </div>
      <div class="sec-item">
        <div>
          <div class="sec-label">{{ t('nf_sync_done') }}</div>
          <div class="sec-hint">{{ t('nf_sync_done_h') }}</div>
        </div>
        <Switch
          :model-value="secNotif.nfSyncDone"
          @update:model-value="(v: boolean) => saveSecNotif({ nfSyncDone: v })"
        />
      </div>
      <div class="sec-item">
        <div>
          <div class="sec-label">{{ t('nf_security') }}</div>
          <div class="sec-hint">{{ t('nf_security_h') }}</div>
        </div>
        <Switch
          :model-value="secNotif.nfSecurity"
          @update:model-value="(v: boolean) => saveSecNotif({ nfSecurity: v })"
        />
      </div>
      <div class="sec-item">
        <div>
          <div class="sec-label">{{ t('nf_updates') }}</div>
          <div class="sec-hint">{{ t('nf_updates_h') }}</div>
        </div>
        <Switch
          :model-value="secNotif.nfUpdates"
          @update:model-value="(v: boolean) => saveSecNotif({ nfUpdates: v })"
        />
      </div>
    </div>
  </ModalDialog>

  <ModalDialog :open="showModalType === 'updates'" :title="t('upd_title')" max-width="420px" @close="emit('close-modal')">
    <div class="upd-box">
      <CircleCheck :size="48" class="upd-ico" />
      <h3 class="upd-title">{{ t('upd_uptodate') }}</h3>
      <p class="upd-version">{{ t('upd_version') }}: v{{ appVersion || '—' }}</p>
      <p class="upd-latest">{{ t('upd_latest') }}</p>
      <div class="upd-changelog">
        <div class="upd-changelog-h">{{ t('upd_whatsnew') }}</div>
        <div>• {{ t('upd_changelog_1') }}</div>
        <div>• {{ t('upd_changelog_2') }}</div>
        <div>• {{ t('upd_changelog_3') }}</div>
        <div>• {{ t('upd_changelog_4') }}</div>
      </div>
    </div>
  </ModalDialog>

  <FeedbackModal :show-modal-type="showModalType" @close="emit('close-modal')" />
  <ForgotPasswordModal :open="!!showForgotPwd" @close="emit('close-forgot-pwd')" />

  <ImagePreviewModal
    v-if="imageEver"
    :preview-item="previewItem"
    :preview-type="previewType"
    @close="emit('close-preview')"
  />
  <DocPreviewModal
    v-if="docEver"
    :preview-item="previewItem"
    :preview-type="previewType"
    @close="emit('close-preview')"
    @show-pin-dialog="emit('show-pin-dialog')"
    @show-pin-setup="emit('show-pin-setup')"
    @toggle-sensitive="(item) => emit('toggle-sensitive', item)"
  />

  <ModalDialog
    :open="showModalType === 'add-device'"
    :title="t('modal_add_device')"
    max-width="420px"
    @close="emit('close-modal')"
  >
    <div class="modal-center-pad20">
      <div class="add-device-qr">
        <QrCode :size="48" class="add-device-ico" />
      </div>
      <p class="modal-desc">{{ t('add_device_desc') }}</p>
    </div>
  </ModalDialog>

  <QrPairingModals
    v-if="showQrGroup()"
    :show-modal-type="showModalType"
    @close="emit('close-modal')"
  />

  <ModalDialog
    :open="showModalType === 'confirm'"
    :title="t('confirm_title')"
    max-width="380px"
    @close="emit('close-modal')"
  >
    <p class="confirm-body">{{ confirmMessage }}</p>
    <template #footer>
      <Button variant="outline" @click="emit('close-modal')">{{ t('btn_cancel_text') }}</Button>
      <Button variant="default" @click="emit('confirm-action')">{{ t('confirm_t') }}</Button>
    </template>
  </ModalDialog>

  <VersionHistoryModal
    :show-modal-type="showModalType"
    :version-item-id="versionItemId"
    @close="emit('close-modal')"
  />
</template>

<style scoped>
.theme-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
}
.theme-opt {
  cursor: pointer;
  text-align: center;
}
.theme-preview {
  height: 80px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 6px;
}
.theme-preview-dot {
  width: 22px;
  height: 6px;
  border-radius: 999px;
}
.theme-name {
  font-size: 12px;
  color: var(--text-secondary);
}
.theme-opt.active .theme-name {
  color: var(--accent);
  font-weight: 500;
}
.sec-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sec-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-subtle);
}
.sec-item:last-child {
  border-bottom: none;
}
.sec-item--column {
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
.sec-label {
  font-size: 13px;
  font-weight: 500;
}
.sec-hint {
  font-size: 11px;
  color: var(--text-tertiary);
  margin-top: 2px;
}
.upd-box {
  text-align: center;
  padding: 16px 0;
}
.upd-ico {
  display: block;
  margin: 0 auto 12px;
  color: var(--success);
}
.upd-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 4px;
}
.upd-version {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 8px;
}
.upd-latest {
  font-size: 13px;
  color: var(--text-tertiary);
}
.upd-changelog {
  margin-top: 16px;
  text-align: left;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.8;
  padding: 12px;
  background: var(--bg-hover);
  border-radius: var(--radius-sm);
}
.upd-changelog-h {
  font-weight: 600;
  margin-bottom: 4px;
}
.add-device-qr {
  width: 120px;
  height: 120px;
  margin: 0 auto 16px;
  background: var(--bg-hover);
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
}
.add-device-ico {
  color: var(--text-tertiary);
}
.confirm-body {
  font-size: 14px;
  line-height: 1.6;
}
</style>
