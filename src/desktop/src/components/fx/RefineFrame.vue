<!-- Adapted from vue-bits Micro/RefineFrame (MIT + Commons Clause).
     本地库：D:\work\AI\component library\vue-bits\src\content\Micro\RefineFrame\RefineFrame.vue
     改造：
       ① 接项目 fx/useReducedMotion：命中时不做 blur/scale 渐变，直接进入清晰 ready 态；
       ② 去掉 canvas 多档像素马赛克（避免常驻多 canvas 内存与主线程绘制），保留 queued/loading → ready 的
          blur + saturate + scale 平滑收敛与轻扫光，适合图片预览/缩略图占位；
       ③ 状态兼容上游 complete/generating/refining 与通用 queued/loading/ready/error。 -->
<script setup lang="ts">
import { computed, type CSSProperties } from 'vue'
import { useReducedMotion } from './useReducedMotion'

type RawStatus = 'queued' | 'loading' | 'ready' | 'error' | 'generating' | 'refining' | 'complete'

const props = withDefaults(
  defineProps<{
    status?: RawStatus
    src?: string
    alt?: string
    aspectRatio?: string
    radius?: string
    sweep?: boolean
  }>(),
  {
    status: 'loading',
    src: '',
    alt: '',
    aspectRatio: '16 / 10',
    radius: 'var(--radius-md, 12px)',
    sweep: true,
  },
)

const reduced = useReducedMotion()
const normalized = computed<'queued' | 'loading' | 'ready' | 'error'>(() => {
  if (props.status === 'complete') return 'ready'
  if (props.status === 'generating' || props.status === 'refining') return 'loading'
  return props.status
})
const isReady = computed(() => normalized.value === 'ready' || reduced.value)
</script>

<template>
  <div
    class="refine-frame"
    :class="{ 'is-ready': isReady, 'is-error': normalized === 'error', 'has-sweep': sweep && !isReady && !reduced }"
    :style="{ aspectRatio, borderRadius: radius } as CSSProperties"
    :aria-busy="!isReady && normalized !== 'error'"
  >
    <div class="refine-media">
      <slot>
        <img v-if="src" :src="src" :alt="alt" decoding="async" />
      </slot>
    </div>
    <div v-if="normalized === 'error'" class="refine-error">
      <slot name="error">{{ alt || 'Failed to load' }}</slot>
    </div>
  </div>
</template>

<style scoped>
.refine-frame {
  position: relative;
  width: 100%;
  overflow: hidden;
  background: var(--bg-hover, #eef0f3);
  isolation: isolate;
}
.refine-media {
  width: 100%;
  height: 100%;
  filter: blur(10px) saturate(0.7);
  transform: scale(1.04);
  opacity: 0.65;
  transition:
    filter 360ms var(--ease, ease),
    transform 360ms var(--ease, ease),
    opacity 360ms var(--ease, ease);
}
.refine-frame.is-ready .refine-media {
  filter: blur(0) saturate(1);
  transform: scale(1);
  opacity: 1;
}
.refine-media :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.refine-frame.has-sweep::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(110deg, transparent 35%, rgba(255, 255, 255, 0.16) 50%, transparent 65%);
  background-size: 240% 100%;
  animation: rf-sweep 1.8s linear infinite;
  pointer-events: none;
}
.refine-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 12px;
  color: var(--text-tertiary, #7a8494);
  background: var(--bg-hover, #eef0f3);
}
@keyframes rf-sweep {
  from {
    background-position: 120% 0;
  }
  to {
    background-position: -120% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .refine-media {
    transition: opacity 120ms ease;
  }
  .refine-frame.has-sweep::after {
    animation: none;
    display: none;
  }
}
</style>
