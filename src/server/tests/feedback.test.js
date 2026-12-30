import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import pool from '../src/db/pool.js'
import { authHeaders, ensureAuthUser, TEST_USER_ID } from './test-helpers.js'

/**
 * POST /api/feedback —— 应用内反馈工单
 *
 * 钉住迁移 079 / 093 注释里那几条**不可让步的语义**：
 *   1. 落库为主：INSERT 成功即接口成功（用户绝不会因 SMTP / GitHub 出问题而丢反馈）；
 *   2. 发信尽力而为：未真实投递一律 email_sent=false，**不在库里留"已发送"的假结论**；
 *   3. GitHub 同步尽力而为：成功回写 issue 列；失败只记 github_sync_error 且仍返回 200；
 *      未配置 GITHUB_TOKEN 时跳过同步。
 * 另覆盖附件校验（400 + 稳定机器码 FEEDBACK_ATTACHMENT_*）与鉴权（401）。
 *
 * 说明：本环境通常没有可用 SMTP，因此 emailSent 期望为 false —— 这本身就是第 2 条断言的证据
 * （接口没有假装发成功）。若将来在 CI 里配了 SMTP，把这条改为"允许 true 或 false，但必须与库里
 * email_sent 一致"即可。
 */

let app
let auth

const originalFetch = globalThis.fetch
const ORIGINAL_GITHUB_ENV = {
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
  GITHUB_FEEDBACK_REPO: process.env.GITHUB_FEEDBACK_REPO,
  GITHUB_FEEDBACK_LABELS: process.env.GITHUB_FEEDBACK_LABELS,
  GITHUB_FEEDBACK_RELEASE_TAG: process.env.GITHUB_FEEDBACK_RELEASE_TAG,
}

beforeAll(async () => {
  const mod = await import('../src/index.js')
  app = mod.app
  await ensureAuthUser(pool)
  auth = authHeaders()
})

afterAll(async () => {
  globalThis.fetch = originalFetch
  for (const [key, value] of Object.entries(ORIGINAL_GITHUB_ENV)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await pool.query("DELETE FROM feedback_tickets WHERE user_id = $1 AND title LIKE '[test]%'", [TEST_USER_ID])
})

beforeEach(() => {
  // 基线用例默认未配置 GitHub token：跳过同步，不触发任何真实网络请求
  delete process.env.GITHUB_TOKEN
  delete process.env.GITHUB_FEEDBACK_REPO
  delete process.env.GITHUB_FEEDBACK_LABELS
  delete process.env.GITHUB_FEEDBACK_RELEASE_TAG
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

const post = (body) => request(app).post('/api/feedback').set(auth).send(body)
const postNoAuth = (body) => request(app).post('/api/feedback').send(body)

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  }
}

/** 安装 fetch mock，返回按调用顺序记录的 { url, options } 列表 */
function installFetchMock(handler) {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const record = { url: String(url), options }
    calls.push(record)
    return handler(record.url, options, calls.length)
  }
  return calls
}

describe('POST /api/feedback', () => {
  it('正常提交：200 + 直连查库能看到该工单，且 emailSent 与库里 email_sent 一致', async () => {
    const body = {
      title: '[test] 反馈工单回归',
      category: 'bug',
      content: '这是一条回归测试写入的工单正文。',
      contact: 'tester@example.com',
      appVersion: '0.1.1',
      platform: 'win32',
    }
    const res = await post(body)
    expect(res.status, `应 200：${JSON.stringify(res.body)}`).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.id).toBeTruthy()
    // 未配置 token：跳过 GitHub 同步（保留字段但均为空/ false）
    expect(res.body.githubSynced).toBe(false)
    expect(res.body.githubIssueNumber).toBeNull()
    expect(res.body.githubIssueUrl).toBeNull()

    const row = (
      await pool.query(
        'SELECT title, category, content, contact, app_version, platform, status, email_sent FROM feedback_tickets WHERE id = $1',
        [res.body.id],
      )
    ).rows[0]
    expect(row, '工单必须真的落库').toBeTruthy()
    expect(row.title).toBe(body.title)
    expect(row.category).toBe('bug')
    expect(row.content).toBe(body.content)
    expect(row.contact).toBe('tester@example.com')
    expect(row.status).toBe('open')

    // 第 2 条语义：库里 email_sent 必须与接口回的 emailSent 一致（不许"库里说发了"）
    expect(row.email_sent).toBe(res.body.emailSent)
    // 本环境无 SMTP ⇒ 应为 false（未真实投递就不能标已发送）
    expect(res.body.emailSent).toBe(false)
  })

  it('分类缺省 → other（不因缺省而 400）', async () => {
    const res = await post({ title: '[test] 无分类', content: '正文' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const row = (await pool.query('SELECT category FROM feedback_tickets WHERE id = $1', [res.body.id])).rows[0]
    expect(row.category).toBe('other')
  })

  it('缺标题 → 400 FEEDBACK_TITLE_REQUIRED', async () => {
    const res = await post({ content: '只有正文' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_TITLE_REQUIRED')
  })

  it('缺正文 → 400 FEEDBACK_CONTENT_REQUIRED', async () => {
    const res = await post({ title: '只有标题' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_CONTENT_REQUIRED')
  })

  it('未认证 → 401（且不落库）', async () => {
    const before = (await pool.query('SELECT COUNT(*)::int AS n FROM feedback_tickets')).rows[0].n
    const res = await postNoAuth({ title: '[test] 未认证', content: 'x' })
    expect(res.status).toBe(401)
    const after = (await pool.query('SELECT COUNT(*)::int AS n FROM feedback_tickets')).rows[0].n
    expect(after).toBe(before)
  })
})

describe('POST /api/feedback —— GitHub Issues 同步', () => {
  it('未配置 GITHUB_TOKEN：跳过同步，不发任何 fetch，不写 github_sync_error', async () => {
    const calls = installFetchMock(() => {
      throw new Error('未配置 token 时不应调用 fetch')
    })
    const res = await post({
      title: '[test] 无 token 跳过同步',
      category: 'feature',
      content: '正文',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.githubSynced).toBe(false)
    expect(res.body.githubIssueNumber).toBeNull()
    expect(res.body.githubIssueUrl).toBeNull()
    expect(calls).toHaveLength(0)

    const row = (
      await pool.query(
        'SELECT github_issue_number, github_issue_url, github_sync_error, github_synced_at FROM feedback_tickets WHERE id = $1',
        [res.body.id],
      )
    ).rows[0]
    expect(row.github_issue_number).toBeNull()
    expect(row.github_issue_url).toBeNull()
    expect(row.github_sync_error).toBeNull()
    expect(row.github_synced_at).toBeNull()
  })

  it('同步成功：请求 URL / 标签 / 标题 / 正文元数据正确，且结果回写数据库与响应', async () => {
    process.env.GITHUB_TOKEN = 'test-token-not-real'
    const calls = installFetchMock((url, options) => {
      if (url === 'https://api.github.com/repos/CarlosShao/ClipSync/issues' && options.method === 'POST') {
        return jsonResponse(201, {
          number: 101,
          html_url: 'https://github.com/CarlosShao/ClipSync/issues/101',
        })
      }
      throw new Error(`意外的 fetch 调用：${options.method} ${url}`)
    })

    const body = {
      title: '[test] GitHub 同步成功',
      category: 'bug',
      content: '同步正文内容 ABC',
      contact: 'tester@example.com',
      appVersion: '0.2.0',
      platform: 'win32',
    }
    const res = await post(body)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.githubSynced).toBe(true)
    expect(res.body.githubIssueNumber).toBe(101)
    expect(res.body.githubIssueUrl).toBe('https://github.com/CarlosShao/ClipSync/issues/101')

    expect(calls).toHaveLength(1)
    const { url, options } = calls[0]
    expect(url).toBe('https://api.github.com/repos/CarlosShao/ClipSync/issues')
    expect(options.method).toBe('POST')
    expect(options.headers.Authorization).toBe('Bearer test-token-not-real')
    expect(options.headers['Content-Type']).toBe('application/json')

    const payload = JSON.parse(options.body)
    expect(payload.labels).toEqual(['feedback'])
    expect(payload.title).toBe('[Bug] [test] GitHub 同步成功')
    expect(payload.title.length).toBeLessThanOrEqual(120)
    expect(payload.body).toContain('同步正文内容 ABC')
    expect(payload.body).toContain('tester@example.com')
    expect(payload.body).toContain('0.2.0')
    expect(payload.body).toContain('win32')
    expect(payload.body).toContain(res.body.id)
    expect(payload.body).toContain('---')

    const row = (
      await pool.query(
        'SELECT github_issue_number, github_issue_url, github_sync_error, github_synced_at FROM feedback_tickets WHERE id = $1',
        [res.body.id],
      )
    ).rows[0]
    expect(row.github_issue_number).toBe(101)
    expect(row.github_issue_url).toBe('https://github.com/CarlosShao/ClipSync/issues/101')
    expect(row.github_sync_error).toBeNull()
    expect(row.github_synced_at).toBeTruthy()
  })

  it('有附件：tag 不存在则创建 Release → 上传 Release 资产 → Issue 正文包含附件链接', async () => {
    process.env.GITHUB_TOKEN = 'test-token-not-real'
    const downloadUrl =
      'https://github.com/CarlosShao/ClipSync/releases/download/feedback-attachments/abc.png'
    const calls = installFetchMock((url, options) => {
      if (
        url === 'https://api.github.com/repos/CarlosShao/ClipSync/releases/tags/feedback-attachments' &&
        options.method === 'GET'
      ) {
        return jsonResponse(404, { message: 'Not Found' })
      }
      if (url === 'https://api.github.com/repos/CarlosShao/ClipSync/releases' && options.method === 'POST') {
        const body = JSON.parse(options.body)
        expect(body.tag_name).toBe('feedback-attachments')
        return jsonResponse(201, {
          id: 900,
          tag_name: 'feedback-attachments',
          upload_url: 'https://uploads.github.com/repos/CarlosShao/ClipSync/releases/900/assets{?name,label}',
        })
      }
      if (
        url.startsWith('https://uploads.github.com/repos/CarlosShao/ClipSync/releases/900/assets?name=') &&
        options.method === 'POST'
      ) {
        return jsonResponse(201, {
          browser_download_url: downloadUrl,
        })
      }
      if (url === 'https://api.github.com/repos/CarlosShao/ClipSync/issues' && options.method === 'POST') {
        return jsonResponse(201, {
          number: 102,
          html_url: 'https://github.com/CarlosShao/ClipSync/issues/102',
        })
      }
      throw new Error(`意外的 fetch 调用：${options.method} ${url}`)
    })

    const raw = Buffer.from('fake-png')
    const res = await post({
      title: '[test] 带附件反馈',
      category: 'ui',
      content: '界面截图见附件',
      attachments: [
        {
          name: 'shot.png',
          mimeType: 'image/png',
          size: raw.length,
          dataUrl: `data:image/png;base64,${raw.toString('base64')}`,
        },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.githubSynced).toBe(true)
    expect(res.body.githubIssueNumber).toBe(102)
    expect(calls).toHaveLength(4)

    const uploadCall = calls[2]
    expect(uploadCall.options.method).toBe('POST')
    expect(uploadCall.options.headers['Content-Type']).toBe('image/png')
    expect(Buffer.isBuffer(uploadCall.options.body)).toBe(true)
    expect(uploadCall.options.body.equals(raw)).toBe(true)
    expect(decodeURIComponent(uploadCall.url)).toContain('shot.png')

    const issuePayload = JSON.parse(calls[3].options.body)
    expect(issuePayload.title).toBe('[UI] [test] 带附件反馈')
    expect(issuePayload.body).toContain(downloadUrl)
    expect(issuePayload.body).toContain('shot.png')

    const row = (
      await pool.query(
        'SELECT github_issue_number, github_sync_error FROM feedback_tickets WHERE id = $1',
        [res.body.id],
      )
    ).rows[0]
    expect(row.github_issue_number).toBe(102)
    expect(row.github_sync_error).toBeNull()
  })

  it('GitHub 返回 500：接口仍 200，记录 githubSyncError 到数据库', async () => {
    process.env.GITHUB_TOKEN = 'test-token-not-real'
    installFetchMock((url, options) => {
      if (url === 'https://api.github.com/repos/CarlosShao/ClipSync/issues' && options.method === 'POST') {
        return jsonResponse(500, { message: 'Server Error' })
      }
      throw new Error(`意外的 fetch 调用：${options.method} ${url}`)
    })

    const res = await post({
      title: '[test] GitHub 500 降级',
      category: 'other',
      content: '即使 GitHub 挂了也要收下反馈',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.githubSynced).toBe(false)
    expect(res.body.githubIssueNumber).toBeNull()
    expect(res.body.githubIssueUrl).toBeNull()

    const row = (
      await pool.query(
        'SELECT github_issue_number, github_issue_url, github_sync_error, github_synced_at FROM feedback_tickets WHERE id = $1',
        [res.body.id],
      )
    ).rows[0]
    expect(row.github_issue_number).toBeNull()
    expect(row.github_issue_url).toBeNull()
    expect(row.github_synced_at).toBeNull()
    expect(row.github_sync_error).toBeTruthy()
    expect(row.github_sync_error).toContain('500')
  })
})

describe('POST /api/feedback —— 附件校验', () => {
  const tinyPng = () => {
    const raw = Buffer.from('x')
    return {
      name: 'a.png',
      mimeType: 'image/png',
      size: raw.length,
      dataUrl: `data:image/png;base64,${raw.toString('base64')}`,
    }
  }

  it('attachments 非数组 → 400 FEEDBACK_ATTACHMENTS_INVALID', async () => {
    const res = await post({ title: '[test] 附件非数组', content: '正文', attachments: 'not-array' })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_ATTACHMENTS_INVALID')
  })

  it('超过 5 个附件 → 400 FEEDBACK_ATTACHMENT_TOO_MANY', async () => {
    const res = await post({
      title: '[test] 附件过多',
      content: '正文',
      attachments: Array.from({ length: 6 }, () => tinyPng()),
    })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_ATTACHMENT_TOO_MANY')
  })

  it('mimeType 不在白名单 → 400 FEEDBACK_ATTACHMENT_MIME_UNSUPPORTED', async () => {
    const res = await post({
      title: '[test] 附件类型不支持',
      content: '正文',
      attachments: [
        {
          name: 'anim.gif',
          mimeType: 'image/gif',
          dataUrl: 'data:image/gif;base64,eA==',
        },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_ATTACHMENT_MIME_UNSUPPORTED')
  })

  it('dataUrl 与 mimeType 不一致 / 非 base64 格式 → 400 FEEDBACK_ATTACHMENT_INVALID', async () => {
    const mismatch = await post({
      title: '[test] 附件 dataUrl 不一致',
      content: '正文',
      attachments: [
        {
          name: 'a.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/jpeg;base64,eA==',
        },
      ],
    })
    expect(mismatch.status).toBe(400)
    expect(mismatch.body.code).toBe('FEEDBACK_ATTACHMENT_INVALID')

    const badFormat = await post({
      title: '[test] 附件 dataUrl 非 base64',
      content: '正文',
      attachments: [
        {
          name: 'a.txt',
          mimeType: 'text/plain',
          dataUrl: 'data:text/plain,hello',
        },
      ],
    })
    expect(badFormat.status).toBe(400)
    expect(badFormat.body.code).toBe('FEEDBACK_ATTACHMENT_INVALID')
  })

  it('size 与解码字节数不一致 → 400 FEEDBACK_ATTACHMENT_SIZE_MISMATCH', async () => {
    const attachment = tinyPng()
    const res = await post({
      title: '[test] 附件 size 不一致',
      content: '正文',
      attachments: [{ ...attachment, size: attachment.size + 1 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('FEEDBACK_ATTACHMENT_SIZE_MISMATCH')
  })
})
