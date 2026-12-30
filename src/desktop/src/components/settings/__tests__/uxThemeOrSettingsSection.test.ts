// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  parsePendingSettingsSection,
  resolveInitialSection,
  mapDialogCategoryToSection,
} from '../settingsSection'

describe('settingsSection 纯函数', () => {
  it('解析合法 {section, subPage}，security 分节映射真实安全子页（不指向假开关）', () => {
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'privacy', subPage: 'security' }))).toEqual({
      section: 'privacy',
      subPage: 'security',
    })
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'security' }))).toEqual({
      section: 'privacy',
      subPage: 'security',
    })
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'appearance' }))).toEqual({ section: 'appearance' })
  })

  it('未知 subPage 被剥离、未知/非法 JSON 返回 null，gated 不可见分节返回 null', () => {
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'general', subPage: 'bogus' }))).toEqual({
      section: 'general',
    })
    expect(parsePendingSettingsSection('not-json')).toBeNull()
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'hacked' }))).toBeNull()
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'ai' }), ['general'])).toBeNull()
  })

  it('themes/sessions 等子页自动归位所属分类，初始分类读 query/hash', () => {
    expect(parsePendingSettingsSection(JSON.stringify({ section: 'general', subPage: 'sessions' }))).toEqual({
      section: 'privacy',
      subPage: 'sessions',
    })
    expect(resolveInitialSection('', '#sec-appearance')).toBe('appearance')
    expect(resolveInitialSection('?settingsSection=shortcuts', '')).toBe('shortcuts')
    expect(resolveInitialSection('', '')).toBe('general')
    expect(mapDialogCategoryToSection('variables')).toBe('vars')
    expect(mapDialogCategoryToSection('privacy')).toBe('privacy')
  })
})

// 提前 mock 掉 SettingsView 的重型子组件模块（工厂内动态 import vue，避免 vi.mock 提升 TDZ）
function makePanel(cls: string, label: string, withEmit = false) {
  return async () => {
    const { defineComponent, h } = await import('vue')
    return {
      default: defineComponent({
        emits: withEmit ? ['open-sub-page'] : [],
        setup(_, { emit }) {
          return () =>
            h('div', { class: cls }, [
              h('div', { class: 'sg-row' }, [h('span', { class: 'sg-name' }, label)]),
              withEmit ? h('button', { class: 'go-sec', onClick: () => emit('open-sub-page', 'security') }, 'sec') : null,
            ])
        },
      }),
    }
  }
}
vi.mock('../settings-dialog/GeneralSettings.vue', makePanel('settings-group general-stub', '自动同步', true))
vi.mock('../settings-dialog/AppearanceSettings.vue', makePanel('settings-group appearance-stub', '主题'))
vi.mock('../settings-dialog/PrivacySettings.vue', makePanel('settings-group privacy-stub', '隐私'))
vi.mock('../settings-dialog/ShortcutsSettings.vue', makePanel('settings-group simple-stub', '快捷键'))
vi.mock('../settings-dialog/TemplateVarsSettings.vue', makePanel('settings-group simple-stub', '模板变量'))
vi.mock('../settings-dialog/AIProviderSettings.vue', makePanel('settings-group simple-stub', 'AI'))
vi.mock('../settings-dialog/WorkflowRuleSettings.vue', makePanel('settings-group simple-stub', '工作流'))
vi.mock('../settings-dialog/SubscriptionSettings.vue', makePanel('settings-group simple-stub', '订阅'))
vi.mock('../settings-dialog/DataSettings.vue', makePanel('settings-group simple-stub', '数据'))
vi.mock('../settings-dialog/AboutView.vue', makePanel('settings-group simple-stub', '关于'))
vi.mock('../settings-dialog/sub-pages/ThemeSubPage.vue', makePanel('subpage-stub theme-sub', '主题'))
vi.mock('../settings-dialog/sub-pages/SecuritySubPage.vue', makePanel('subpage-stub security-sub', '安全'))
vi.mock('../settings-dialog/sub-pages/ShortcutsSubPage.vue', makePanel('subpage-stub', '快捷键'))
vi.mock('../settings-dialog/sub-pages/SessionsSubPage.vue', makePanel('subpage-stub', '会话'))
vi.mock('../settings-dialog/sub-pages/NotificationsSubPage.vue', makePanel('subpage-stub', '通知'))
vi.mock('../settings-dialog/sub-pages/ExportSubPage.vue', makePanel('subpage-stub', '导出'))
vi.mock('../settings-dialog/sub-pages/FeedbackSubPage.vue', makePanel('subpage-stub', '反馈'))
vi.mock('../settings-dialog/sub-pages/PricingSubPage.vue', makePanel('subpage-stub', '套餐'))
vi.mock('../settings-dialog/sub-pages/BillingSubPage.vue', makePanel('subpage-stub', '账单'))
vi.mock('@/components/ai/InlineAiCard.vue', makePanel('ai-card-stub', 'AI'))
vi.mock('@/components/fx/FxSelectionRing.vue', makePanel('ring-stub', ''))
vi.mock('@/composables/useMenuAccess', () => ({
  useMenuAccess: () => ({ can: () => true, canSync: () => true }),
}))

describe('SettingsView 单面板渲染与 SPEC §9.2 契约', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })
  afterEach(() => {
    sessionStorage.clear()
  })

  it('只渲染当前分类面板；左分类切换与 sessionStorage + window 事件契约生效且不重发事件', async () => {
    const w = window as unknown as { matchMedia: unknown; ResizeObserver: unknown }
    if (!w.matchMedia) {
      w.matchMedia = (q: string) => ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      })
    }
    if (!w.ResizeObserver) {
      w.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
    Element.prototype.scrollTo = Element.prototype.scrollTo || (() => {})

    const { createApp, nextTick } = await import('vue')
    const { createPinia } = await import('pinia')
    const { default: SettingsView } = await import('../SettingsView.vue')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const app = createApp(SettingsView, { aiEnabled: false })
    app.use(createPinia())
    app.mount(host)
    await nextTick()

    // 初始只渲染 general 面板，不堆叠其余分节
    expect(host.querySelectorAll('.set-content .set-group').length).toBe(1)
    expect(host.querySelector('#sec-general')).toBeTruthy()
    expect(host.querySelector('#sec-appearance')).toBeNull()

    // 点击左侧「外观」分类 → 只渲染 appearance 面板
    const links = Array.from(host.querySelectorAll<HTMLElement>('.set-nav a'))
    const appearanceLink = links.find((a) => a.getAttribute('data-ring-key') === 'appearance')!
    appearanceLink.click()
    await new Promise((r) => setTimeout(r, 240))
    await nextTick()
    expect(host.querySelector('#sec-appearance')).toBeTruthy()
    expect(host.querySelector('#sec-general')).toBeNull()

    // SPEC §9.2：handler 只读并 remove sessionStorage，不重新 dispatch 同名事件
    let eventCount = 0
    const countHandler = () => eventCount++
    window.addEventListener('clipsync:open-settings-section', countHandler)
    sessionStorage.setItem('clipsync-pending-settings-section', JSON.stringify({ section: 'privacy', subPage: 'security' }))
    window.dispatchEvent(new CustomEvent('clipsync:open-settings-section'))
    await new Promise((r) => setTimeout(r, 240))
    expect(eventCount).toBe(1)
    expect(sessionStorage.getItem('clipsync-pending-settings-section')).toBeNull()
    expect(host.querySelector('.security-sub')).toBeTruthy()
    window.removeEventListener('clipsync:open-settings-section', countHandler)

    app.unmount()
    host.remove()
  }, 15000)
})
