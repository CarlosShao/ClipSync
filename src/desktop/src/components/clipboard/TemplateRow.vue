<script setup lang="ts">
import { computed } from 'vue'
import { ClipboardPlus, Pencil, Trash2 } from 'lucide-vue-next'
import Button from '@/components/ui/button/Button.vue'
import type { ClipboardTemplate } from '@/types'
import { extractVariables, isBuiltinVar } from '@/stores/templateStore'
import { useI18n } from '@/composables/useI18n'

const props = defineProps<{ template: ClipboardTemplate }>()
const { t, tf } = useI18n()
const emit = defineEmits<{
  edit: [tpl: ClipboardTemplate]
  insert: [tpl: ClipboardTemplate]
  delete: [tpl: ClipboardTemplate]
}>()

const vars = computed(() => extractVariables(props.template.content))

const previewText = computed(() => {
  const flat = (props.template.content || '').replace(/\s+/g, ' ').trim()
  return flat.length > 140 ? flat.slice(0, 140) + '…' : flat || '—'
})

function fmtTime(iso: string): string {
  try {
    const d = new Date(iso)
    const p = (n: number) => (n < 10 ? '0' + n : String(n))
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  } catch {
    return ''
  }
}
</script>

<template>
  <div class="tpl-row">
    <div class="tpl-main">
      <div class="tpl-name">{{ template.name }}</div>
      <div class="tpl-preview">{{ previewText }}</div>
      <div class="tpl-meta">
        <span v-if="vars.length" class="tpl-vars">
          <span
            v-for="v in vars"
            :key="v"
            :class="['var-chip', isBuiltinVar(v) ? 'var-builtin' : 'var-user']"
            :title="
              isBuiltinVar(v)
                ? tf('tpl_var_builtin', '内置变量（自动填充）')
                : tf('tpl_var_user', '自定义变量（插入时填写）')
            "
            >{{ '{' + '{' + v + '}' + '}' }}</span
          >
        </span>
        <span class="tpl-time">{{ fmtTime(template.updated_at) }}</span>
      </div>
    </div>
    <div class="tpl-actions">
      <Button size="sm" variant="outline" class="px-5 min-w-[80px] rounded-md" @click="emit('insert', template)">
        <ClipboardPlus :size="14" /> {{ t('tpl_insert_btn') }}
      </Button>
      <Button size="sm" variant="ghost" class="px-5 min-w-[80px] rounded-md" @click="emit('edit', template)">
        <Pencil :size="14" /> {{ tf('edit', '编辑') }}
      </Button>
      <Button size="icon-sm" variant="ghost" class="tpl-del" :title="t('delete')" @click="emit('delete', template)">
        <Trash2 :size="15" />
      </Button>
    </div>
  </div>
</template>

<style scoped>
.tpl-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-default);
  transition: background 0.12s;
}
.tpl-row {
  transition: background 160ms var(--ease);
}
.tpl-row:hover {
  background: var(--bg-hover);
}
.tpl-main {
  flex: 1;
  min-width: 0;
}
.tpl-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 4px;
}
.tpl-preview {
  font-family: var(--font-content);
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.tpl-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.tpl-vars {
  display: inline-flex;
  gap: 8px;
  flex-wrap: wrap;
}
.var-chip {
  font-family: var(--font-content);
  font-size: 10.5px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.var-builtin {
  background: color-mix(in srgb, var(--primary) 12%, transparent);
  color: var(--primary);
  border-color: color-mix(in srgb, var(--primary) 25%, transparent);
}
.var-user {
  background: var(--bg-hover);
  color: var(--text-secondary);
  border-color: var(--border-default);
}
.tpl-time {
  font-family: var(--font-content);
  font-size: 10.5px;
  color: var(--text-muted);
}
.tpl-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
/* v2 hover 浮出:删除键默认隐藏 */
.tpl-del {
  opacity: 0;
  transition: opacity 160ms var(--ease);
}
.tpl-row:hover .tpl-del {
  opacity: 1;
}
.tpl-del:hover {
  color: var(--destructive);
  background: color-mix(in srgb, var(--destructive) 12%, transparent);
}
</style>
