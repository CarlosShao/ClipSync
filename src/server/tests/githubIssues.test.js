import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  getGitHubFeedbackConfig,
  isGitHubFeedbackConfigured,
  buildFeedbackIssue,
  syncFeedbackToGitHub,
} from '../src/utils/githubIssues.js'

/**
 * utils/githubIssues.js 纯逻辑单测（不依赖数据库 / 真实网络）。
 * 覆盖：默认配置与 env 覆盖、Issue 标题截断与分类映射、未配置 token 跳过、Release 已存在路径。
 */

const originalFetch = globalThis.fetch
const ENV_KEYS = [
  'GITHUB_TOKEN',
  'GITHUB_FEEDBACK_REPO',
  'GITHUB_FEEDBACK_LABELS',
  'GITHUB_FEEDBACK_RELEASE_TAG',
]
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key]
})

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]
  }
})

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  }
}

describe('githubIssues 配置与纯逻辑', () => {
  it('默认配置：repo=CarlosShao/ClipSync、labels=[feedback]、tag=feedback-attachments', () => {
    expect(getGitHubFeedbackConfig()).toEqual({
      token: '',
      repo: 'CarlosShao/ClipSync',
      labels: ['feedback'],
      releaseTag: 'feedback-attachments',
    })
    expect(isGitHubFeedbackConfigured()).toBe(false)
  })

  it('env 覆盖：逗号分隔 labels 去空白与空项', () => {
    process.env.GITHUB_TOKEN = 't'
    process.env.GITHUB_FEEDBACK_REPO = 'owner/repo'
    process.env.GITHUB_FEEDBACK_LABELS = ' feedback , bug ,, '
    process.env.GITHUB_FEEDBACK_RELEASE_TAG = 'attachments'
    expect(isGitHubFeedbackConfigured()).toBe(true)
    expect(getGitHubFeedbackConfig()).toEqual({
      token: 't',
      repo: 'owner/repo',
      labels: ['feedback', 'bug'],
      releaseTag: 'attachments',
    })
  })

  it('buildFeedbackIssue：分类映射 + 标题整体 ≤120 字符 + 正文含元数据与附件链接', () => {
    const longTitle = '标'.repeat(200)
    const issue = buildFeedbackIssue({
      ticket: {
        id: 'ticket-9',
        title: longTitle,
        category: 'performance',
        content: '卡顿内容',
        contact: 'c@example.com',
        app_version: '1.2.3',
        platform: 'android',
        created_at: '2026-12-30T00:00:00.000Z',
        user_id: 'u-1',
      },
      user: { email: 'u@example.com', nickname: '阿强' },
      attachmentUrls: [{ name: 'a.png', url: 'https://example.com/a.png' }],
      labels: ['feedback'],
    })
    expect(issue.title.startsWith('[Performance] ')).toBe(true)
    expect(issue.title.length).toBeLessThanOrEqual(120)
    expect(issue.labels).toEqual(['feedback'])
    expect(issue.body).toContain('卡顿内容')
    expect(issue.body).toContain('c@example.com')
    expect(issue.body).toContain('1.2.3')
    expect(issue.body).toContain('android')
    expect(issue.body).toContain('ticket-9')
    expect(issue.body).toContain('u@example.com')
    expect(issue.body).toContain('阿强')
    expect(issue.body).toContain('https://example.com/a.png')
    expect(issue.body).toContain('---')
  })

  it('未配置 token：syncFeedbackToGitHub 返回 skipped 且不调用 fetch', async () => {
    let called = false
    globalThis.fetch = async () => {
      called = true
      return jsonResponse(200, {})
    }
    const result = await syncFeedbackToGitHub({
      ticket: { id: 'ticket-1', title: 'x', category: 'other', content: 'y' },
    })
    expect(result).toEqual({
      synced: false,
      issueNumber: null,
      issueUrl: null,
      error: null,
      skipped: true,
    })
    expect(called).toBe(false)
  })

  it('Release 已存在（GET 200）时不创建新 Release，直接上传资产', async () => {
    process.env.GITHUB_TOKEN = 'token-x'
    const calls = []
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options })
      if (String(url).includes('/releases/tags/feedback-attachments')) {
        return jsonResponse(200, {
          id: 5,
          upload_url: 'https://uploads.github.com/repos/CarlosShao/ClipSync/releases/5/assets{?name,label}',
        })
      }
      if (String(url).startsWith('https://uploads.github.com/')) {
        return jsonResponse(201, { browser_download_url: 'https://example.com/download/a.txt' })
      }
      if (String(url).endsWith('/issues')) {
        return jsonResponse(201, { number: 8, html_url: 'https://github.com/CarlosShao/ClipSync/issues/8' })
      }
      throw new Error(`unexpected fetch ${url}`)
    }

    const result = await syncFeedbackToGitHub({
      ticket: { id: 'ticket-2', title: '带文本附件', category: 'other', content: '正文' },
      attachments: [
        {
          name: 'a.txt',
          mimeType: 'text/plain',
          dataUrl: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}`,
        },
      ],
    })
    expect(result).toMatchObject({
      synced: true,
      issueNumber: 8,
      issueUrl: 'https://github.com/CarlosShao/ClipSync/issues/8',
      error: null,
    })
    // GET tag → 上传资产 → 创建 Issue，共 3 次（没有 POST /releases）
    expect(calls).toHaveLength(3)
    expect(calls.some((c) => c.url === 'https://api.github.com/repos/CarlosShao/ClipSync/releases')).toBe(false)
    expect(calls[0].options.method).toBe('GET')
    expect(calls[1].options.body.toString()).toBe('hello')
  })

  it('同步失败不抛异常：返回 error 字符串', async () => {
    process.env.GITHUB_TOKEN = 'token-x'
    globalThis.fetch = async () => jsonResponse(500, { message: 'boom' })
    const result = await syncFeedbackToGitHub({
      ticket: { id: 'ticket-3', title: '失败', category: 'bug', content: '正文' },
    })
    expect(result.synced).toBe(false)
    expect(result.issueNumber).toBeNull()
    expect(result.issueUrl).toBeNull()
    expect(result.error).toContain('500')
  })
})
