import { describe, expect, it } from 'vitest'
import {
  AUTO_CHECK_UPDATE_KEY,
  AUTO_UPDATE_CHECK_DELAY_MS,
  dismissUpdateVersion,
  isAutoCheckUpdateEnabled,
  isUpdateDismissed,
  setAutoCheckUpdateEnabled,
  shouldShowUpdatePrompt,
  updateDismissedKey,
} from '@/utils/updateCheck'

/** 内存版 localStorage：只实现 updateCheck 用到的最小接口 */
function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value))
    },
    dump: () => Object.fromEntries(map),
  }
}

describe('桌面端更新检查偏好', () => {
  it('启动自动检查开关默认开启，且可写入关闭/开启状态', () => {
    const storage = createMemoryStorage()
    expect(isAutoCheckUpdateEnabled(storage)).toBe(true)

    setAutoCheckUpdateEnabled(false, storage)
    expect(storage.getItem(AUTO_CHECK_UPDATE_KEY)).toBe('false')
    expect(isAutoCheckUpdateEnabled(storage)).toBe(false)

    setAutoCheckUpdateEnabled(true, storage)
    expect(storage.getItem(AUTO_CHECK_UPDATE_KEY)).toBe('true')
    expect(isAutoCheckUpdateEnabled(storage)).toBe(true)
  })

  it('开关读取异常时回退默认开启（不因存储故障禁用自动检查）', () => {
    const broken = {
      getItem: () => {
        throw new Error('storage unavailable')
      },
      setItem: () => {
        throw new Error('storage unavailable')
      },
    }
    expect(isAutoCheckUpdateEnabled(broken)).toBe(true)
    // 写入失败也不抛错
    expect(() => setAutoCheckUpdateEnabled(false, broken)).not.toThrow()
  })

  it('「稍后」按版本记录跳过，不影响其它版本', () => {
    const storage = createMemoryStorage()
    expect(isUpdateDismissed('0.2.0', storage)).toBe(false)

    dismissUpdateVersion('0.2.0', storage)
    expect(storage.getItem(updateDismissedKey('0.2.0'))).toBe('1')
    expect(isUpdateDismissed('0.2.0', storage)).toBe(true)
    expect(isUpdateDismissed('0.2.1', storage)).toBe(false)
  })

  it('普通更新：未跳过则提示，已跳过后不再提示', () => {
    const storage = createMemoryStorage()
    expect(shouldShowUpdatePrompt('0.2.0', false, storage)).toBe(true)

    dismissUpdateVersion('0.2.0', storage)
    expect(shouldShowUpdatePrompt('0.2.0', false, storage)).toBe(false)
  })

  it('强制更新：即使该版本已被跳过也始终提示', () => {
    const storage = createMemoryStorage()
    dismissUpdateVersion('0.2.0', storage)
    expect(shouldShowUpdatePrompt('0.2.0', true, storage)).toBe(true)
  })

  it('版本号为空时不提示', () => {
    expect(shouldShowUpdatePrompt('', false)).toBe(false)
    expect(shouldShowUpdatePrompt('', true)).toBe(false)
    expect(isUpdateDismissed('')).toBe(false)
  })

  it('启动延迟常量约为 8 秒', () => {
    expect(AUTO_UPDATE_CHECK_DELAY_MS).toBe(8000)
  })
})
