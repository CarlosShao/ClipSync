<script setup lang="ts">
import FxSpotlightCard from '@/components/fx/FxSpotlightCard.vue'
// 与剪贴板 / 收藏页统计卡同一配方（accent 13% 聚光）
const STAT_SPOT = 'color-mix(in srgb, var(--accent) 13%, transparent)'
import { vFxReveal } from '@/components/fx/fxReveal'
import StarBorder from '@/components/fx/StarBorder.vue'
// fx/StarBorder 绕边流光（与剪贴板主 CTA 同一配方：accent 70% 混白，只在 2px 边缝里可见）
const CTA_GLOW = 'color-mix(in srgb, var(--accent) 70%, white)'
import FxPageHeader from '@/components/fx/FxPageHeader.vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useDevice } from '@/composables/useDevice'
import { useSonner } from '@/composables/useSonner'
import {
  Monitor,
  Smartphone,
  Globe,
  Trash2,
  QrCode,
  Plus,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  ArrowDown,
  ArrowUp,
  Sparkles,
} from 'lucide-vue-next'
import Button from '@/components/ui/button/Button.vue'
import { useSyncLog } from '@/composables/useSyncLog'
import InlineAiCard from '@/components/ai/InlineAiCard.vue'
// 页内小功能提示词按界面语言取（zh/en 双份一处维护 + 末尾语言要求）——见 utils/inlinePrompts.ts
import { inlineContextLabel, inlinePromptFor } from '@/utils/inlinePrompts'
import FxSelectionRing from '@/components/fx/FxSelectionRing.vue'
import { useInlineAi } from '@/composables/useInlineAi'
import { e2ePublicKey } from '@/utils/e2eCrypto'
import { publicKeyFingerprint } from '@/composables/useDevice'

const { t, tf } = useI18n()
const device = useDevice()
const toast = useSonner()
const props = defineProps<{ aiEnabled?: boolean }>()
const emit = defineEmits<{ 'open-modal': [type: string] }>()
const deviceList = computed(() => device.devices.value)
const isLoading = computed(() => device.loading.value)
const loadError = computed(() => device.error.value)
const onlineCount = computed(() => deviceList.value.filter((d) => d.online).length)
// 设备列表没有「选中项」语义，只有 hover：用被 hover 行的 id 驱动滑动焦点环（离开列表清空）
const hoveredDeviceKey = ref<string | null>(null)
const syncLog = useSyncLog()
function logAgo(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return t('just_now')
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + t('m_ago')
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + t('h_ago')
  return Math.floor(diff / 86_400_000) + t('d_ago')
}

function retryLoad() {
  device.loadDevices()
}

// 自愈：进入页面时单例列表为空就主动拉一次（此前只依赖外部触发，会一直停在空态）
onMounted(() => {
  if (deviceList.value.length === 0 && !isLoading.value) void device.loadDevices()
  // B7：本机公钥指纹（与配对设备核对用，不触发密钥生成）
  void (async () => {
    try {
      const pk = await e2ePublicKey()
      if (pk) selfFingerprint.value = (await publicKeyFingerprint(pk)) || ''
    } catch {
      /* 无密钥/非 Tauri 环境：留空 */
    }
  })()
})

// 本机 E2E 公钥指纹（sha256 前 16 hex）
const selfFingerprint = ref('')

// A4「AI 诊断同步」内联结果卡：页内出报告（设备在线 + 真实同步流水 + 加密状态），不跳侧栏
const diagAi = useInlineAi()
const showDiag = ref(false)

function buildDiagContext(): string {
  // 设备名分隔符与括号也按界面语言（中文顿号 / 英文逗号 + 半角括号）
  const devs =
    deviceList.value
      .map((d) => `${d.name}(${d.online ? t('dev_online') : t('dev_offline')})`)
      .join(inlineContextLabel('deviceSeparator')) || t('dev_empty')
  const lines =
    syncLog.events.value
      .slice(0, 10)
      .map(
        (e) =>
          `${e.dir === 'down' ? '↓' : '↑'} ${e.kind}${e.size ? ' · ' + e.size : ''} · ${e.source} · ${logAgo(e.ts)}`,
      )
      .join('\n') || t('dev_synclog_empty', '暂无同步记录')
  // 上下文里的标签也按界面语言取（否则英文界面下这段中文会把模型输出带回中文）
  return (
    `${inlineContextLabel('pairedDevices', { n: deviceList.value.length })}${devs}\n` +
    `${inlineContextLabel('e2eOn')}\n` +
    `${inlineContextLabel('recentSyncLog')}\n` +
    lines
  )
}

function runDiagnose() {
  showDiag.value = true
  diagAi.run(inlinePromptFor('diagnose'), buildDiagContext())
}

function aiDiagnose() {
  // 卡片已展开时再次点击 = 收起
  if (showDiag.value) {
    closeDiagnose()
    return
  }
  runDiagnose()
}

function closeDiagnose() {
  showDiag.value = false
  diagAi.reset()
}

function getDeviceIcon(type: string) {
  switch (type) {
    case 'mobile':
      return Smartphone
    case 'browser':
      return Globe
    default:
      return Monitor
  }
}

async function handleDelete(id: string, name: string) {
  if (!confirm(t('confirm_msg') + ` (${name})`)) return
  const res = await device.removeDevice(id)
  if (res.ok) {
    toast.show(t('deleted'), 'success')
  } else {
    toast.show(t('del_fail') + (res.error || ''), 'error')
  }
}
</script>

<template>
  <!-- v2 原型（devices.html）：页头 + 统计面板 + 本机/已配对设备行 -->
  <div class="dev-page">
    <div class="page">
      <div class="page-head">
        <FxPageHeader
          eyebrow="Device Mesh"
          :title="t('nav_devices')"
          :subtitle="tf('page_sub_dev', '局域网端到端加密同步 · 配对即信任')"
        />
        <div class="page-acts">
          <button
            v-if="props.aiEnabled"
            type="button"
            class="pl-btn"
            :class="{ 'pl-btn--on': showDiag }"
            @click="aiDiagnose"
          >
            <Sparkles :size="14" /><span>{{ tf('dev_ai_diagnose', 'AI 诊断同步') }}</span>
          </button>
          <button type="button" class="pl-btn" @click="emit('open-modal', 'pair-scan')">
            <QrCode :size="14" /><span>{{ t('pair_scan') }}</span>
          </button>
          <!-- fx/StarBorder：同模板库/剪贴板主 CTA 的绕边流光 -->
          <StarBorder as="div" custom-class="dev-cta-border" :color="CTA_GLOW" speed="5s" :thickness="2">
            <button type="button" class="pl-btn pl-btn--acc" @click="emit('open-modal', 'pair-generate')">
              <Plus :size="14" /><span>{{ t('pair_generate') }}</span>
            </button>
          </StarBorder>
        </div>
      </div>

      <!-- A4 内联结果卡：AI 诊断同步（页内弹出，不进侧栏消息流） -->
      <InlineAiCard
        v-if="showDiag"
        class="dev-diag-card"
        :title="tf('dev_ai_diagnose', 'AI 诊断同步')"
        :status="diagAi.status.value"
        :text="diagAi.text.value"
        :display-text="diagAi.displayText.value"
        :streaming="diagAi.streaming.value"
        :error="diagAi.error.value"
        closable
        @close="closeDiagnose"
        @retry="runDiagnose"
      />

      <!-- 统计卡：与剪贴板 / 收藏页**同一形态** —— 三张独立卡片（原来是一张面板里三段贴在一起，
           既不利于阅读，也让入场动效无从作用）。类名沿用 .clip-stats / .clip-stat，聚光与错峰入场同源。 -->
      <div class="clip-stats clip-stats--3 reveal-stagger">
        <FxSpotlightCard class="clip-stat" :spotlight-color="STAT_SPOT">
          <span class="clip-stat-k">{{ t('dev_stat_online', '在线设备') }}</span>
          <span class="clip-stat-v"
            >{{ onlineCount }}<em>{{ t('dev_count_unit', '台') }}</em></span
          >
          <span class="clip-stat-d">{{ t('dev_stat_online_d', '心跳正常') }}</span>
        </FxSpotlightCard>
        <FxSpotlightCard class="clip-stat" :spotlight-color="STAT_SPOT">
          <span class="clip-stat-k">{{ t('dev_stat_total', '总设备') }}</span>
          <span class="clip-stat-v"
            >{{ deviceList.length }}<em>{{ t('dev_count_unit', '台') }}</em></span
          >
          <span class="clip-stat-d">{{ t('dev_stat_total_d', '含离线设备') }}</span>
        </FxSpotlightCard>
        <FxSpotlightCard class="clip-stat" :spotlight-color="STAT_SPOT">
          <span class="clip-stat-k">{{ t('dev_stat_e2e', '端到端加密') }}</span>
          <span class="clip-stat-v clip-stat-v--text">{{ t('dev_stat_e2e_on', '已开启') }}</span>
          <span class="clip-stat-d">{{ t('dev_stat_e2e_d', '密钥不出设备') }}</span>
        </FxSpotlightCard>
      </div>

      <!-- 已配对设备 -->
      <div class="panel dev-list-panel">
        <div class="panel-head">
          <span class="panel-title">{{ t('dev_paired', '已配对设备') }}</span>
          <span class="dev-count-hint">{{ deviceList.length }} {{ t('dev_count_unit', '台') }}</span>
        </div>
        <div class="panel-body dev-list-body" @mouseleave="hoveredDeviceKey = null">
          <!-- 滑动焦点环：本列表只有 hover 没有选中态，由 mouseenter 喂 key 驱动、离开列表收起。
               variant=ring（默认）压在行上面，所以放哪都行；骨架行不挂 key、不参与。 -->
          <FxSelectionRing :active="hoveredDeviceKey" :revision="deviceList.length" />
          <!-- Skeleton Loading -->
          <template v-if="isLoading && deviceList.length === 0">
            <div v-for="n in 3" :key="'sk-' + n" class="clip-item dev-row dev-row-skeleton">
              <div class="sk sk-icon" />
              <div class="clip-body">
                <div class="sk sk-name" />
                <div class="sk sk-detail" />
              </div>
            </div>
          </template>
          <!-- 加载失败：与"确实没有设备"区分开，并提供重试入口 -->
          <div v-else-if="loadError" class="empty-state">
            <div class="empty-icon error-icon"><AlertTriangle :size="32" /></div>
            <div class="empty-title">{{ t('load_failed_title') }}</div>
            <div class="empty-desc">{{ t('load_failed_desc') }}</div>
            <Button variant="outline" size="sm" class="dev-retry-btn" :disabled="isLoading" @click="retryLoad">
              <RefreshCw :size="14" />
              <span>{{ t('retry_btn') }}</span>
            </Button>
          </div>
          <div v-else-if="deviceList.length === 0" class="pl-empty">
            <Smartphone :size="30" />
            <div class="t">{{ t('dev_empty') }}</div>
            <div class="d">{{ t('dev_empty_hint') }}</div>
            <Button variant="outline" size="sm" class="dev-retry-btn" :disabled="isLoading" @click="retryLoad">
              <RefreshCw :size="14" />
              <span>{{ t('retry_btn') }}</span>
            </Button>
          </div>
          <template v-else>
            <div
              v-for="d in deviceList"
              :key="d.id"
              v-fx-reveal
              :data-ring-key="d.id"
              class="clip-item dev-row"
              @mouseenter="hoveredDeviceKey = d.id"
            >
              <div class="type-tile t-text">
                <component :is="getDeviceIcon(d.type)" :size="16" />
              </div>
              <div class="clip-body">
                <div class="dev-name">{{ d.name }}</div>
                <div class="clip-meta">
                  <span>{{ d.location || t('dev_desktop') }}</span>
                  <span class="mono">{{ d.online ? t('dev_online') : t('dev_offline') }}</span>
                </div>
              </div>
              <span class="badge" :class="d.online ? 'b-ok' : 'b-gray'">
                {{ d.online ? t('dev_online') : t('dev_offline') }}
              </span>
              <button
                type="button"
                class="pl-icon-btn dev-del"
                :title="t('delete_btn')"
                @click="handleDelete(d.id, d.name)"
              >
                <Trash2 :size="14" />
              </button>
            </div>
          </template>
        </div>
      </div>

      <!-- 原型 v1：同步日志（最近 N 条 · 仅本机可见） -->
      <div class="panel dev-synclog">
        <div class="panel-head">
          <span class="panel-title">{{ t('dev_synclog_title', '同步日志') }}</span>
          <span class="dev-count-hint">{{
            tf('dev_synclog_hint', '最近 {n} 条 · 仅本机可见', { n: syncLog.events.value.length })
          }}</span>
        </div>
        <div class="panel-body">
          <div v-if="syncLog.events.value.length === 0" class="dev-synclog-empty">
            {{ t('dev_synclog_empty', '暂无同步记录，复制内容后这里会显示收发流水') }}
          </div>
          <div v-for="(e, i) in syncLog.events.value" :key="e.ts + '-' + i" class="dev-synclog-row">
            <component
              :is="e.dir === 'down' ? ArrowDown : ArrowUp"
              :size="13"
              :class="e.dir === 'down' ? 'down' : 'up'"
            />
            <span class="dev-synclog-kind">{{ e.kind }}</span>
            <span v-if="e.size" class="dev-synclog-size">{{ e.size }}</span>
            <span class="dev-synclog-src">{{ e.source }}</span>
            <span class="dev-synclog-time">{{ logAgo(e.ts) }}</span>
          </div>
        </div>
      </div>

      <!-- 端到端加密说明条 -->
      <div class="dev-e2e-hint">
        <ShieldCheck :size="14" />
        <span>
          {{ tf('dev_e2e_hint', '剪贴内容在设备间端到端加密传输，服务端不可读。') }}
          <template v-if="selfFingerprint">
            {{ tf('dev_e2e_fingerprint', '本机指纹') }} <code class="dev-fp">{{ selfFingerprint }}</code>
          </template>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* StarBorder 只负责 2px 光带；按钮外观仍是 .pl-btn--acc */
.dev-cta-border {
  display: inline-flex;
  flex: none;
}
.dev-page {
  height: 100%;
  overflow-y: auto;
}
.dev-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin-bottom: 16px;
}
/* A4 诊断结果卡：按钮激活态 + 卡片与页头间距 */
.pl-btn--on {
  background: var(--accent-light);
  border-color: var(--accent);
  color: var(--accent);
}
.dev-diag-card {
  margin-bottom: 16px;
}
.dev-stat-sep {
  border-left: 1px solid var(--border-subtle);
}
.dev-stat-text {
  font-size: 15px;
}
.dev-list-panel {
  margin-bottom: 14px;
}
.dev-count-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-tertiary);
}
.dev-list-body {
  padding: 10px 12px;
  /* FxSelectionRing 的定位基准：环是本容器的绝对定位子元素；
     .clip-item 自身是 position:relative，offsetParent 就是本元素 */
  position: relative;
}
.dev-row {
  cursor: default;
  align-items: center;
  margin-bottom: 6px;
}
.dev-row:last-child {
  margin-bottom: 0;
}
.dev-name {
  font-weight: 600;
  font-size: 13px;
  color: var(--text-primary);
}
.dev-del {
  opacity: 0;
}
.dev-row:hover .dev-del {
  opacity: 1;
}
.dev-del:hover {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}
.dev-e2e-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  background: var(--accent-light);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--accent);
}
.dev-e2e-hint svg {
  flex: none;
}
.dev-e2e-hint .dev-fp {
  font-family: var(--font-content);
  font-size: 11px;
  letter-spacing: 0.5px;
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: var(--radius-sm);
}

.empty-state {
  text-align: center;
  padding: 40px 0;
}
.empty-icon {
  color: var(--text-tertiary);
  margin-bottom: 12px;
  display: flex;
  justify-content: center;
}
.empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 4px;
}
.empty-desc {
  font-size: 13px;
  color: var(--text-secondary);
}
.error-icon {
  color: var(--danger) !important;
}
.dev-retry-btn {
  margin-top: 12px;
  gap: 6px !important;
}

/* Skeleton Loading */
.dev-row-skeleton {
  pointer-events: none;
}
.sk {
  border-radius: var(--radius-sm);
  background: var(--bg-hover);
  animation: sk-pulse 1.5s ease-in-out infinite;
}
.sk-icon {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  flex: none;
}
.sk-name {
  width: 100px;
  height: 14px;
  margin-bottom: 6px;
}
.sk-detail {
  width: 140px;
  height: 12px;
}
@keyframes sk-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}
/* 原型 v1：同步日志面板 */
.dev-synclog .panel-body {
  display: flex;
  flex-direction: column;
}
.dev-synclog-empty {
  padding: 18px 0;
  text-align: center;
  color: var(--text-tertiary);
  font-size: 12px;
}
.dev-synclog-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 2px;
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12.5px;
}
.dev-synclog-row:last-child {
  border-bottom: none;
}
.dev-synclog-row svg.down {
  color: var(--success, #2e9e6b);
}
.dev-synclog-row svg.up {
  color: var(--accent);
}
.dev-synclog-kind {
  color: var(--text-primary);
}
.dev-synclog-size {
  color: var(--text-tertiary);
  font-family: var(--font-content);
  font-size: 11px;
}
.dev-synclog-src {
  margin-left: auto;
  color: var(--text-secondary);
}
.dev-synclog-time {
  color: var(--text-tertiary);
  font-size: 11px;
  flex: none;
}
</style>
