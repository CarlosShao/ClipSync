/** 主设置分类与子页的纯函数映射（与 DOM 解耦，供 SettingsView 与单测共用） */
export const SETTINGS_SECTION_KEYS = [
  'general',
  'appearance',
  'shortcuts',
  'vars',
  'ai',
  'workflow',
  'subscription',
  'data',
  'privacy',
  'about',
] as const

export const SUB_PAGE_REGISTRY: Record<string, string> = {
  themes: 'sg_theme',
  shortcuts: 'sg_kb_shortcuts',
  security: 'sg_2fa',
  sessions: 'sg_sessions',
  notifications: 'sg_notifp',
  export: 'sg_export',
  feedback: 'fb_title',
  pricing: 'sg_current_plan',
  billing: 'sg_billing',
}

export const SUB_PAGE_HOME_SECTION: Record<string, string> = {
  themes: 'appearance',
  shortcuts: 'shortcuts',
  security: 'privacy',
  sessions: 'privacy',
  notifications: 'privacy',
  export: 'data',
  feedback: 'data',
  pricing: 'subscription',
  billing: 'subscription',
}

export interface PendingSettingsTarget {
  section: string
  subPage?: string
}

export function isValidSection(key: unknown, allowed: readonly string[] = SETTINGS_SECTION_KEYS): key is string {
  return typeof key === 'string' && allowed.includes(key)
}

/** 解析 sessionStorage 里的 clipsync-pending-settings-section；非法 JSON/未知分节安全回落 */
export function parsePendingSettingsSection(
  raw: string | null,
  allowedSections: readonly string[] = SETTINGS_SECTION_KEYS,
): PendingSettingsTarget | null {
  if (!raw) return null
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
    let section: string | undefined
    let subPage: string | undefined
    if (typeof obj === 'string') {
      section = obj
    } else if (obj && typeof obj === 'object') {
      if (typeof obj.section === 'string') section = obj.section
      if (typeof obj.subPage === 'string') subPage = obj.subPage
    }
    if (subPage && !(subPage in SUB_PAGE_REGISTRY)) subPage = undefined
    // section === 'security' 指真实安全子页（挂在 privacy 分类下），不是 ModalManager 假开关
    if (section === 'security') {
      return { section: 'privacy', subPage: subPage || 'security' }
    }
    if (subPage) {
      const home = SUB_PAGE_HOME_SECTION[subPage]
      if (home && isValidSection(home, allowedSections)) section = home
    }
    if (!section || !isValidSection(section, allowedSections)) return null
    return { section, ...(subPage ? { subPage } : {}) }
  } catch {
    return null
  }
}

/** 初始分类：优先 URL ?settingsSection= / #sec-xxx，其次默认 general */
export function resolveInitialSection(search = '', hash = ''): string {
  const m = hash.match(/^#sec-([a-z]+)/)
  if (m && isValidSection(m[1])) return m[1]
  const q = new URLSearchParams(search).get('settingsSection')
  if (q && isValidSection(q)) return q
  return 'general'
}

export function mapDialogCategoryToSection(cat: string | undefined): string {
  if (!cat) return 'general'
  if (cat === 'variables') return 'vars'
  if (isValidSection(cat)) return cat
  if (cat in SUB_PAGE_HOME_SECTION) return SUB_PAGE_HOME_SECTION[cat]
  return 'general'
}
