<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronUp, ChevronDown, Copy, RotateCcw, X, Trash2, SkipBack, ListChecks, Layers } from 'lucide-vue-next'
import { useI18n } from '@/composables/useI18n'
import { useSonner } from '@/composables/useSonner'
import { useClipboardStack } from '@/composables/useClipboardStack'

const { tf } = useI18n()
const toast = useSonner()
const stack = useClipboardStack()

const editOpen = ref(false)
const visible = computed(() => stack.enabled.value)
const positionText = computed(() => `${stack.cursor.value + (stack.items.value.length ? 1 : 0)}/${stack.items.value.length}`)
const currentText = computed(() => {
  const entry = stack.items.value[stack.cursor.value]
  if (!entry) return tf('stack_empty', '队列已空，复制新内容将自动收集')
  const flat = entry.text.replace(/\s+/g, ' ')
  return flat.length > 90 ? flat.slice(0, 90) + '…' : flat
})

async function onCopyNext() {
  const res = await stack.copyNext({ advance: true })
  if (!res.ok) {
    toast.show(tf('stack_copy_fail', '复制失败或条目已锁定'), 'warning')
    return
  }
  if (res.wrapped) toast.show(tf('stack_wrap_toast', '已到队尾，已回到队首'), 'info')
}
</script>

<template>
  <Transition name="stack-bar">
    <div v-if="visible" class="stack-bar-anchor">
      <div class="stack-bar" role="region" :aria-label="tf('stack_title', '粘贴队列')">
        <template v-if="!stack.collapsed.value">
          <div class="stack-main-row">
          <div class="stack-info" :title="currentText">
            <span class="stack-pos">{{ tf('stack_pos', '队列') }} {{ positionText }}</span>
            <span class="stack-summary">{{ currentText }}</span>
            <span class="stack-session">{{ tf('stack_session_hint', '本次会话有效') }}</span>
          </div>
          <div class="stack-actions">
            <button
              type="button"
              class="pl-icon-btn"
              :disabled="!stack.items.value.length"
              :title="tf('stack_prev', '上一项')"
              @click="stack.moveCursor(stack.cursor.value - 1)"
            >
              <SkipBack :size="14" />
            </button>
            <button
              type="button"
              class="pl-btn pl-btn--sm pl-btn--acc stack-next-btn"
              :disabled="!stack.items.value.length"
              title="Alt+P"
              @click="onCopyNext"
            >
              <Copy :size="12" />
              <span>{{ tf('stack_copy_next', '复制并下一项') }}</span>
            </button>
            <button
              type="button"
              class="pl-icon-btn"
              :title="tf('stack_edit', '编辑队列')"
              :class="{ 'stack-btn-on': editOpen }"
              @click="editOpen = !editOpen"
            >
              <ListChecks :size="14" />
            </button>
            <button
              type="button"
              class="pl-icon-btn"
              :title="tf('stack_reset', '重置')"
              :disabled="!stack.items.value.length"
              @click="stack.reset()"
            >
              <RotateCcw :size="14" />
            </button>
            <button
              type="button"
              class="pl-icon-btn"
              :title="tf('stack_collapse', '收起')"
              @click="stack.collapsed.value = true"
            >
              <ChevronDown :size="14" />
            </button>
            <button
              type="button"
              class="pl-icon-btn"
              :title="tf('stack_exit', '退出队列')"
              @click="stack.toggle(false); editOpen = false"
            >
              <X :size="14" />
            </button>
          </div>
          </div>
        </template>

        <div v-else class="stack-collapsed-row">
          <Layers :size="14" class="stack-layers-icon" />
          <span class="stack-pos">{{ positionText }}</span>
          <span class="stack-summary">{{ currentText }}</span>
          <button type="button" class="pl-btn pl-btn--sm pl-btn--acc" :disabled="!stack.items.value.length" @click="onCopyNext">
            <Copy :size="12" /> Alt+P
          </button>
          <button type="button" class="pl-icon-btn" :title="tf('stack_expand', '展开')" @click="stack.collapsed.value = false">
            <ChevronUp :size="14" />
          </button>
        </div>

        <Transition name="stack-edit">
          <div v-if="editOpen && !stack.collapsed.value" class="stack-edit-panel" @click.stop>
            <div class="stack-edit-head">
              <span>{{ tf('stack_auto_hint', '开启期间自动收集新复制（仅内存，最多 10 条）') }}</span>
              <button type="button" class="pl-btn pl-btn--sm" @click="stack.clear()">
                <Trash2 :size="11" /> {{ tf('stack_clear', '清空') }}
              </button>
            </div>
            <p v-if="!stack.items.value.length" class="stack-edit-empty">{{ tf('stack_empty', '暂无队列项') }}</p>
            <ul v-else class="stack-edit-list">
              <li
                v-for="(entry, idx) in stack.items.value"
                :key="entry.id"
                :class="{ active: idx === stack.cursor.value }"
                class="stack-edit-item"
                @click="stack.moveCursor(idx)"
              >
                <span class="stack-edit-index">{{ idx + 1 }}</span>
                <span class="stack-edit-text">{{ entry.text.replace(/\s+/g, ' ').slice(0, 80) }}</span>
                <button type="button" class="pl-icon-btn" :title="tf('delete', '删除')" @click.stop="stack.removeAt(idx)">
                  <X :size="12" />
                </button>
              </li>
            </ul>
          </div>
        </Transition>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.stack-bar-anchor {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 22px;
  z-index: 55;
  display: flex;
  justify-content: center;
  padding: 0 24px;
  pointer-events: none;
}
.stack-bar {
  pointer-events: auto;
  position: relative;
  max-width: min(680px, calc(100vw - 48px));
  width: max-content;
  min-width: 320px;
  padding: 7px 10px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--bg-surface) 92%, transparent);
  backdrop-filter: blur(14px);
  border: 1px solid var(--border-default);
  box-shadow: var(--shadow-pop);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stack-main-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.stack-info,
.stack-collapsed-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.stack-info {
  flex: 1;
}
.stack-pos {
  flex: none;
  font-family: var(--font-mono, monospace);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.stack-summary {
  font-size: 12.5px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.stack-session {
  flex: none;
  font-size: 10px;
  color: var(--text-tertiary);
}
.stack-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.stack-next-btn {
  margin: 0 4px;
}
.stack-btn-on {
  color: var(--accent);
  background: var(--accent-light);
}
.stack-layers-icon {
  color: var(--accent);
  flex: none;
}
.stack-edit-panel {
  border-top: 1px solid var(--border-subtle);
  padding-top: 6px;
  width: min(640px, calc(100vw - 68px));
}
.stack-edit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  color: var(--text-tertiary);
  margin-bottom: 4px;
}
.stack-edit-empty {
  margin: 8px 0;
  font-size: 12px;
  color: var(--text-tertiary);
  text-align: center;
}
.stack-edit-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 210px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.stack-edit-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
}
.stack-edit-item:hover {
  background: var(--bg-hover);
}
.stack-edit-item.active {
  background: var(--accent-light);
}
.stack-edit-index {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text-tertiary);
  width: 16px;
}
.stack-edit-text {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stack-bar-enter-active,
.stack-bar-leave-active {
  transition:
    opacity 180ms var(--ease),
    transform 200ms var(--ease);
}
.stack-bar-enter-from,
.stack-bar-leave-to {
  opacity: 0;
  transform: translateY(12px);
}
.stack-edit-enter-active,
.stack-edit-leave-active {
  transition: opacity 140ms var(--ease);
}
.stack-edit-enter-from,
.stack-edit-leave-to {
  opacity: 0;
}
</style>
