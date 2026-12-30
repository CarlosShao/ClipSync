<!-- Adapted from vue-bits Micro/SquishSwitch (MIT + Commons Clause).
     本地库：D:\work\AI\component library\vue-bits\src\content\Micro\SquishSwitch\SquishSwitch.vue
     改造：
       ① 接项目 fx/useReducedMotion（而非 motion-v 内置只认系统偏好的开关）；
       ② 支持 v-model（modelValue/update:modelValue）与上游 checked/change 双接口；
       ③ 默认色走主题 token（--accent / --bg-active），颜色均可由调用方覆盖。
     用法：<SquishSwitch v-model="enabled" aria-label="开关名" />（保留项目原有 Switch 逻辑，本组件供新外观/示例选用） -->
<script setup lang="ts">
import { computed, onUnmounted, ref, watch, type CSSProperties } from 'vue'
import { animate, motion, motionValue, useTransform, useVelocity, useSpring, type AnimationPlaybackControls } from 'motion-v'
import { useReducedMotion } from './useReducedMotion'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    checked?: boolean
    defaultChecked?: boolean
    disabled?: boolean
    width?: number
    height?: number
    trackColor?: string
    trackOnColor?: string
    thumbColor?: string
    thumbOnColor?: string
    label?: string
    ariaLabel?: string
  }>(),
  {
    modelValue: undefined,
    checked: undefined,
    defaultChecked: false,
    disabled: false,
    width: 44,
    height: 24,
    trackColor: '',
    trackOnColor: '',
    thumbColor: '',
    thumbOnColor: '',
    label: '',
    ariaLabel: undefined,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  'update:checked': [value: boolean]
  change: [value: boolean]
}>()

const reduced = useReducedMotion()
const inset = computed(() => Math.max(2, Math.round(props.height * 0.13)))
const thumbSize = computed(() => props.height - inset.value * 2)
const minX = computed(() => inset.value)
const maxX = computed(() => props.width - inset.value - thumbSize.value)

const inner = ref(props.defaultChecked)
const isControlled = computed(() => props.modelValue !== undefined || props.checked !== undefined)
const on = computed(() => props.modelValue ?? props.checked ?? inner.value)
let onNow = on.value

const x = motionValue(on.value ? maxX.value : minX.value)
const velocity = useVelocity(x)
const springV = useSpring(velocity, { stiffness: 360, damping: 32, mass: 0.6 })
const stretch = useTransform(springV, (v: number) => 1 + Math.min(0.32, Math.abs(v) / 1400) * (reduced.value ? 0 : 1))
const scaleY = useTransform(stretch, (s: number) => 1 / Math.sqrt(s))
let controls: AnimationPlaybackControls | null = null

watch(
  [on, minX, maxX, reduced],
  () => {
    onNow = on.value
    controls?.stop()
    const target = on.value ? maxX.value : minX.value
    if (reduced.value) {
      x.jump(target)
      return
    }
    controls = animate(x, target, { type: 'spring', stiffness: 420, damping: 26, mass: 0.7 })
  },
  { immediate: true, flush: 'post' },
)

onUnmounted(() => controls?.stop())

function toggle() {
  if (props.disabled) return
  const next = !onNow
  onNow = next
  if (!isControlled.value) inner.value = next
  emit('update:modelValue', next)
  emit('update:checked', next)
  emit('change', next)
}

const styleVars = computed(
  () =>
    ({
      '--ss-w': `${props.width}px`,
      '--ss-h': `${props.height}px`,
      '--ss-inset': `${inset.value}px`,
      '--ss-thumb': `${thumbSize.value}px`,
      '--ss-track': props.trackColor || 'var(--bg-active, #e5e7eb)',
      '--ss-track-on': props.trackOnColor || 'var(--accent, #2f62d8)',
      '--ss-thumb-color': props.thumbColor || '#ffffff',
      '--ss-thumb-on': props.thumbOnColor || '#ffffff',
    }) as CSSProperties,
)
</script>

<template>
  <span class="squish-wrap" :style="styleVars">
    <button
      type="button"
      role="switch"
      class="squish-btn"
      :class="{ 'is-on': on, 'is-reduced': reduced }"
      :aria-checked="on"
      :aria-label="ariaLabel || label || 'switch'"
      :disabled="disabled"
      @click="toggle"
    >
      <motion.span
        class="squish-thumb"
        :style="reduced ? { x, scaleX: 1, scaleY: 1 } : { x, scaleX: stretch, scaleY }"
      />
    </button>
    <span v-if="label" class="squish-label" @click="toggle">{{ label }}</span>
  </span>
</template>

<style scoped>
.squish-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.squish-btn {
  position: relative;
  width: var(--ss-w);
  height: var(--ss-h);
  padding: 0;
  border: none;
  border-radius: calc(var(--ss-h) / 2);
  background: var(--ss-track);
  cursor: pointer;
  transition: background-color 200ms var(--ease, ease);
}
.squish-btn.is-on {
  background: var(--ss-track-on);
}
.squish-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.squish-thumb {
  position: absolute;
  top: var(--ss-inset);
  left: 0;
  width: var(--ss-thumb);
  height: var(--ss-thumb);
  border-radius: 50%;
  background: var(--ss-thumb-color);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}
.squish-btn.is-on .squish-thumb {
  background: var(--ss-thumb-on);
}
.squish-label {
  font-size: 12.5px;
  color: var(--text-secondary, #5f6672);
  cursor: pointer;
  user-select: none;
}
</style>
