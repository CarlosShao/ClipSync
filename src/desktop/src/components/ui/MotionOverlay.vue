<script lang="ts">
// 模块级弹层栈（必须放在普通 script 块，<script setup> 顶层变量会随实例各建一份！）：
// 只有最上层弹层响应 Esc / Tab，避免 ConfirmDialog 与其下 ModalDialog 一次按键双关。
const overlayStack: symbol[] = []
</script>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useReducedMotion } from '../fx/useReducedMotion'

const props = withDefaults(
  defineProps<{
    open: boolean
    panelClass?: string
    backdropClass?: string
    maxWidth?: string
    ariaLabel?: string
    labelledBy?: string
    closeOnBackdrop?: boolean
  }>(),
  {
    panelClass: '',
    backdropClass: '',
    maxWidth: '480px',
    ariaLabel: undefined,
    labelledBy: undefined,
    closeOnBackdrop: true,
  },
)

const emit = defineEmits<{ close: []; afterLeave: [] }>()

const token = Symbol('motion-overlay')
const reduceMotion = useReducedMotion()
const panelRef = ref<HTMLElement | null>(null)
const titleFallbackId = useId()
const previousActive = ref<HTMLElement | null>(null)
let stackRegistered = false

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function registerStack() {
  if (stackRegistered) return
  overlayStack.push(token)
  stackRegistered = true
  document.addEventListener('keydown', onKeydown, true)
}

function unregisterStack() {
  if (!stackRegistered) return
  const idx = overlayStack.indexOf(token)
  if (idx >= 0) overlayStack.splice(idx, 1)
  stackRegistered = false
  document.removeEventListener('keydown', onKeydown, true)
}

function isTopmost() {
  return overlayStack[overlayStack.length - 1] === token
}

function focusFirst() {
  if (!props.open || !panelRef.value) return
  const preferred = panelRef.value.querySelector<HTMLElement>('[data-autofocus]')
  const first = preferred || panelRef.value.querySelector<HTMLElement>(FOCUSABLE)
  ;(first || panelRef.value).focus()
}

watch(
  () => props.open,
  async (isOpen, wasOpen) => {
    if (isOpen) {
      previousActive.value = document.activeElement as HTMLElement | null
      registerStack()
      await nextTick()
      focusFirst()
    } else if (wasOpen) {
      // 关闭瞬间先摘键盘栈，但焦点留到退场播完（after-leave）再归还，避免底层抢焦点闪烁
      unregisterStack()
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (props.open) focusFirst()
})

onUnmounted(() => {
  unregisterStack()
  previousActive.value?.focus?.()
})

function onAfterLeave() {
  emit('afterLeave')
  const el = previousActive.value
  previousActive.value = null
  if (el && el.isConnected) el.focus?.()
}

function onKeydown(e: KeyboardEvent) {
  if (!props.open || !isTopmost()) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    emit('close')
    return
  }
  if (e.key !== 'Tab' || !panelRef.value) return
  const focusables = Array.from(panelRef.value.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0,
  )
  if (focusables.length === 0) {
    e.preventDefault()
    panelRef.value.focus()
    return
  }
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const active = document.activeElement
  if (e.shiftKey) {
    if (active === first || !panelRef.value.contains(active)) {
      e.preventDefault()
      last.focus()
    }
  } else if (active === last || !panelRef.value.contains(active)) {
    e.preventDefault()
    first.focus()
  }
}

function onBackdropClick(e: MouseEvent) {
  if (props.closeOnBackdrop && e.target === e.currentTarget) emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="motion-overlay" @after-leave="onAfterLeave">
      <div
        v-if="open"
        class="motion-overlay modal-backdrop-host"
        :class="[backdropClass, { 'motion-overlay--reduced': reduceMotion }]"
        @click="onBackdropClick"
      >
        <div
          ref="panelRef"
          class="motion-overlay-panel"
          :class="panelClass"
          :style="{ maxWidth }"
          role="dialog"
          aria-modal="true"
          :aria-label="ariaLabel"
          :aria-labelledby="labelledBy"
          tabindex="-1"
        >
          <slot>
            <slot name="inner" />
          </slot>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style>
.motion-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 9100);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-modal-overlay, rgba(0, 0, 0, 0.4));
}
.motion-overlay-panel {
  position: relative;
  width: 90vw;
  max-height: 85vh;
  outline: none;
}
.motion-overlay-enter-active {
  transition: background-color 200ms ease, opacity 200ms ease;
}
.motion-overlay-leave-active {
  transition: background-color 150ms ease, opacity 150ms ease;
}
.motion-overlay-enter-active .motion-overlay-panel {
  transition:
    transform 240ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 240ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    filter 240ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1));
  will-change: transform, opacity;
}
.motion-overlay-leave-active .motion-overlay-panel {
  transition:
    transform 160ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 160ms var(--ease, cubic-bezier(0.22, 1, 0.36, 1));
  will-change: transform, opacity;
}
.motion-overlay-enter-from,
.motion-overlay-leave-to {
  opacity: 0;
}
.motion-overlay-enter-from .motion-overlay-panel,
.motion-overlay-leave-to .motion-overlay-panel {
  opacity: 0;
  transform: translateY(10px) scale(0.97);
}
.motion-overlay--reduced.motion-overlay-enter-active,
.motion-overlay--reduced.motion-overlay-leave-active {
  transition-duration: 60ms;
}
.motion-overlay--reduced.motion-overlay-enter-active .motion-overlay-panel,
.motion-overlay--reduced.motion-overlay-leave-active .motion-overlay-panel {
  transition: opacity 60ms linear;
  will-change: auto;
}
.motion-overlay--reduced.motion-overlay-enter-from .motion-overlay-panel,
.motion-overlay--reduced.motion-overlay-leave-to .motion-overlay-panel {
  transform: none;
  filter: none;
}
</style>
