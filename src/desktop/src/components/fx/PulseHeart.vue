<!-- Adapted from vue-bits Micro/PulseHeart (MIT + Commons Clause).
     本地库：D:\work\AI\component library\vue-bits\src\content\Micro\PulseHeart\PulseHeart.vue
     改造：
       ① 收藏星标场景：默认 Lucide Star（也支持 Heart），props 支持 active（SPEC §9.3）与 liked 别名、size
       ② 去掉计数滚轮与 pill 深色底（桌面行内星标不需要计数胶囊），emit update:active / change / click
       ③ 接项目 fx/useReducedMotion（系统 ∪ html.reduce-motion）：命中时不播缩放脉冲，仅静态填充切换 -->
<script setup lang="ts">
import { computed, ref } from 'vue'
import { Star, Heart } from 'lucide-vue-next'
import { useReducedMotion } from './useReducedMotion'

const props = withDefaults(
  defineProps<{
    active?: boolean
    liked?: boolean
    size?: number
    icon?: 'star' | 'heart'
    activeColor?: string
    idleColor?: string
    label?: string
    disabled?: boolean
  }>(),
  {
    active: undefined,
    liked: undefined,
    size: 18,
    icon: 'star',
    activeColor: '',
    idleColor: '',
    label: '',
    disabled: false,
  },
)

const emit = defineEmits<{
  'update:active': [value: boolean]
  change: [value: boolean]
  click: [value: boolean]
}>()

const reduced = useReducedMotion()
const inner = ref(false)
const pulsing = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

const isActive = computed(() => props.active ?? props.liked ?? inner.value)
const iconComponent = computed(() => (props.icon === 'heart' ? Heart : Star))

function onClick(e: MouseEvent) {
  if (props.disabled) return
  const next = !isActive.value
  inner.value = next
  emit('update:active', next)
  emit('change', next)
  emit('click', next)
  if (!reduced.value) {
    pulsing.value = false
    requestAnimationFrame(() => {
      pulsing.value = true
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => (pulsing.value = false), 520)
    })
  }
}

const rootStyle = computed(() => ({
  '--ph-size': `${props.size}px`,
  '--ph-active': props.activeColor || 'var(--accent, #3a6be0)',
  '--ph-idle': props.idleColor || 'var(--text-tertiary, #8b95a5)',
}))
</script>

<template>
  <button
    type="button"
    class="pulse-heart"
    :class="{ 'is-active': isActive, 'is-pulsing': pulsing && !reduced, 'is-static': reduced }"
    :style="rootStyle"
    :aria-pressed="isActive"
    :aria-label="label || (isActive ? 'Remove favorite' : 'Add favorite')"
    :disabled="disabled"
    @click.stop="onClick"
  >
    <component :is="iconComponent" :size="size" :stroke-width="1.9" :fill="isActive ? 'currentColor' : 'none'" />
  </button>
</template>

<style scoped>
.pulse-heart {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(var(--ph-size) + 12px);
  height: calc(var(--ph-size) + 12px);
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--ph-idle);
  cursor: pointer;
  transition:
    color 180ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    background-color 180ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    transform 160ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.pulse-heart:hover {
  background: color-mix(in srgb, var(--ph-active) 10%, transparent);
  color: var(--ph-active);
}
.pulse-heart.is-active {
  color: var(--ph-active);
}
.pulse-heart.is-pulsing svg {
  animation: ph-pop 420ms cubic-bezier(0.22, 1, 0.36, 1);
}
.pulse-heart.is-pulsing::after {
  content: '';
  position: absolute;
  inset: 2px;
  border-radius: 50%;
  border: 1.5px solid var(--ph-active);
  animation: ph-ring 480ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
  pointer-events: none;
}
.pulse-heart.is-static,
.pulse-heart.is-static::after {
  animation: none;
}
.pulse-heart:disabled {
  opacity: 0.45;
  cursor: default;
}
@keyframes ph-pop {
  0% {
    transform: scale(0.8);
  }
  45% {
    transform: scale(1.28);
  }
  100% {
    transform: scale(1);
  }
}
@keyframes ph-ring {
  from {
    transform: scale(0.7);
    opacity: 0.8;
  }
  to {
    transform: scale(1.45);
    opacity: 0;
  }
}
</style>
