import { ref } from 'vue'
import { api } from '@/api/client'
import type { ClipItem } from '@/composables/useClipboard'

export interface DirectSendPayload {
  id?: string
  contentType?: string
  contentPreview?: string
  protectionLevel?: string
  sourceDevice?: { id?: string; name?: string }
}

/** 当前收到的、等待用户确认是否写入本机剪贴板的定向推送 */
export const incomingDirectItem = ref<DirectSendPayload | null>(null)
export const sendingDirect = ref(false)

export async function sendClipboardToDevice(item: ClipItem, targetDeviceId: string): Promise<{ ok: boolean; error?: string }> {
  if (sendingDirect.value) return { ok: false, error: 'sending' }
  sendingDirect.value = true
  try {
    const res = await api<{ ok?: boolean; sent?: boolean; error?: string }>('POST', `/api/clipboard/${item.id}/send`, {
      targetDeviceId,
    })
    if (res.ok && res.data?.sent) return { ok: true }
    return { ok: false, error: res.error || res.data?.error || 'send failed' }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'send failed' }
  } finally {
    sendingDirect.value = false
  }
}

export function useDirectSend() {
  return { incomingDirectItem, sendingDirect, sendClipboardToDevice }
}
