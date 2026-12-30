<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { useI18n } from '@/composables/useI18n'
import { contrastTextColor, formatColor, parseColor, type ColorFormat } from '@/utils/colorFormat'

const props = defineProps<{ value: string }>()
const emit = defineEmits<{ copyText: [text: string] }>()
const { tf } = useI18n()

const activeFormat = ref<ColorFormat>('hex')
const copiedFormat = ref<ColorFormat | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const rgb = computed(() => parseColor(props.value))
const formattedValue = computed(() => (rgb.value ? formatColor(rgb.value, activeFormat.value) : props.value))
const textColor = computed(() => (rgb.value ? contrastTextColor(rgb.value) : '#ffffff'))

function selectFormat(format: ColorFormat, copy: boolean) {
  activeFormat.value = format
  if (copy) emit('copyText', formatColor(rgb.value!, format))
}
function copyCurrent() {
  if (!rgb.value) return
  emit('copyText', formattedValue.value)
  copiedFormat.value = activeFormat.value
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copiedFormat.value = null
    copiedTimer = null
  }, 1200)
}
onUnmounted(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <div v-if="rgb" class="color-card" @click.stop>
    <div class="color-swatch clip-text" :style="{ background: formattedValue.startsWith('#') || activeFormat !== 'hex' ? value.trim() : formattedValue, color: textColor }" role="button" tabindex="0" :title="tf('color_click_copy', '点击复制当前色值')" @click.stop="copyCurrent" @keydown.enter.stop="copyCurrent">
      <Check v-if="copiedFormat" :size="15" />
      <span class="color-swatch-value">{{ formattedValue }}</span>
    </div>
    <div class="color-chips" role="group" aria-label="Color format">
      <button
        v-for="fmt in ['hex', 'rgb', 'hsl'] as ColorFormat[]"
        :key="fmt"
        type="button"
        class="color-chip"
        :class="{ on: activeFormat === fmt, copied: copiedFormat === fmt }"
        :title="tf('color_chip_copy', '复制 {fmt} 格式', { fmt: fmt.toUpperCase() })"
        @click.stop="selectFormat(fmt, true)"
      >
        {{ fmt.toUpperCase() }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.color-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.color-swatch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 52px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--border-strong, #ccc) 50%, transparent);
  cursor: pointer;
  -webkit-line-clamp: initial;
  max-height: none;
  transition:
    background-color 180ms var(--ease),
    transform 140ms var(--ease);
}
.color-swatch:active {
  transform: scale(0.995);
}
.color-swatch-value {
  font-family: var(--font-mono, monospace);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.color-chips {
  display: flex;
  gap: 6px;
}
.color-chip {
  padding: 2px 9px;
  font-size: 10.5px;
  font-family: var(--font-mono, monospace);
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    background-color 150ms var(--ease),
    color 150ms var(--ease),
    border-color 150ms var(--ease);
}
.color-chip:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.color-chip.on {
  background: var(--accent-light);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
  font-weight: 600;
}
</style>
