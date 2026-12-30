<script setup lang="ts">
import { computed } from 'vue'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import xml from 'highlight.js/lib/languages/xml'
import rust from 'highlight.js/lib/languages/rust'
import DOMPurify from 'dompurify'

hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('python', python)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('rust', rust)

const props = withDefaults(defineProps<{ code: string; maxChars?: number }>(), { maxChars: 4000 })

const LANGUAGES = ['javascript', 'typescript', 'json', 'python', 'xml', 'rust']

const highlighted = computed(() => {
  const raw = String(props.code || '')
  const slice = raw.length > props.maxChars ? raw.slice(0, props.maxChars) + '…' : raw
  let html = ''
  try {
    const available = LANGUAGES.filter((lang) => !!hljs.getLanguage(lang))
    html = hljs.highlightAuto(slice, available.length ? available : undefined).value
  } catch {
    html = slice.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['span', 'code'],
    ALLOWED_ATTR: ['class'],
  })
})
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- highlight.js 输出经 DOMPurify 白名单（仅 span/code + class）过滤 -->
  <code class="code-content code-preview-block" v-html="highlighted"></code>
</template>

<style scoped>
.code-preview-block {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: hidden;
  max-height: 5.2em;
  padding: 6px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-hover) 75%, transparent);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
}
.code-preview-block :deep(.hljs-keyword),
.code-preview-block :deep(.hljs-selector-tag),
.code-preview-block :deep(.hljs-built_in) {
  color: var(--accent);
  font-weight: 600;
}
.code-preview-block :deep(.hljs-string),
.code-preview-block :deep(.hljs-attr),
.code-preview-block :deep(.hljs-template-string) {
  color: var(--clip-link, #16a34a);
}
.code-preview-block :deep(.hljs-number),
.code-preview-block :deep(.hljs-literal) {
  color: var(--clip-code, #d97706);
}
.code-preview-block :deep(.hljs-comment),
.code-preview-block :deep(.hljs-quote) {
  color: var(--text-tertiary);
  font-style: italic;
}
</style>
