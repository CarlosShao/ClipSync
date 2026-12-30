<!-- Adapted from vue-bits TextAnimations/BlurText (MIT + Commons Clause).
     来源：D:\work\AI\component library\vue-bits\src\content\TextAnimations\BlurText\BlurText.vue
     改动点：
       ① 移除 motion-v 的 Motion 逐词组件与常驻内联 will-change: transform, filter, opacity，
          改用 CSS transition，只在过渡期间启用 will-change，动画结束后清空。
       ② 接入项目 ./useReducedMotion（系统 prefers-reduced-motion ∪ html.reduce-motion 开关），
          命中时不做位移/模糊，直接呈现清晰文字。 -->
<template>
  <p ref="rootRef" class="blur-text flex flex-wrap" :class="className">
    <span
      v-for="(segment, index) in elements"
      :key="index"
      class="blur-text-segment"
      :style="segmentStyle(index)"
    >
      {{ segment === ' ' ? ' ' : segment
      }}<template v-if="animateBy === 'words' && index < elements.length - 1">&nbsp;</template>
    </span>
  </p>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useReducedMotion } from './useReducedMotion'

type BlurTextProps = {
  text?: string
  delay?: number
  className?: string
  animateBy?: 'words' | 'letters'
  direction?: 'top' | 'bottom'
  threshold?: number
  rootMargin?: string
  animationFrom?: Record<string, string | number>
  animationTo?: Array<Record<string, string | number>>
  easing?: (t: number) => number
  onAnimationComplete?: () => void
  stepDuration?: number
}

const props = withDefaults(defineProps<BlurTextProps>(), {
  text: '',
  delay: 120,
  className: '',
  animateBy: 'words',
  direction: 'top',
  threshold: 0.1,
  rootMargin: '0px',
  easing: (t: number) => t,
  stepDuration: 0.35,
})

const reduce = useReducedMotion()
const inView = ref(false)
const settled = ref(false)
const rootRef = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
let settleTimer: ReturnType<typeof setTimeout> | null = null

const elements = computed(() => (props.animateBy === 'words' ? props.text.split(' ') : props.text.split('')))

function clearTimers() {
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = null
}

function startReveal() {
  clearTimers()
  if (reduce.value || typeof IntersectionObserver === 'undefined') {
    inView.value = true
    settled.value = true
    props.onAnimationComplete?.()
    return
  }
  inView.value = false
  settled.value = false
  requestAnimationFrame(() => {
    inView.value = true
    const totalMs = (props.stepDuration + (elements.value.length * props.delay) / 1000) * 1000
    settleTimer = setTimeout(() => {
      settled.value = true
      props.onAnimationComplete?.()
    }, totalMs + 40)
  })
}

onMounted(() => {
  if (reduce.value || typeof IntersectionObserver === 'undefined') {
    startReveal()
    return
  }
  observer = new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting) {
        observer?.disconnect()
        startReveal()
      }
    },
    { threshold: props.threshold, rootMargin: props.rootMargin },
  )
  if (rootRef.value) observer.observe(rootRef.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  clearTimers()
})

watch(
  () => [props.text, props.animateBy, props.direction, props.delay, reduce.value],
  () => {
    observer?.disconnect()
    if (reduce.value) {
      startReveal()
      return
    }
    if (rootRef.value && observer) observer.observe(rootRef.value)
    else startReveal()
  },
)

function segmentStyle(index: number): Record<string, string> {
  const active = reduce.value || (inView.value && !settled.value)
  const done = reduce.value || settled.value
  const offset = props.direction === 'top' ? '-10px' : '10px'
  return {
    display: 'inline-block',
    opacity: done || active ? '1' : '0',
    transform: done || active ? 'none' : `translateY(${offset})`,
    filter: done || active ? 'none' : 'blur(8px)',
    willChange: !done && active ? 'transform, filter, opacity' : 'auto',
    transition: reduce.value
      ? 'none'
      : `opacity ${props.stepDuration}s ease ${(index * props.delay) / 1000}s, transform ${props.stepDuration}s ease ${(index * props.delay) / 1000}s, filter ${props.stepDuration}s ease ${(index * props.delay) / 1000}s`,
  }
}
</script>
