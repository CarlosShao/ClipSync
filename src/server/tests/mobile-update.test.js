/**
 * 移动端应用内更新接口 + 发布校验单测（规格 §3.1）
 *
 * 覆盖：
 *  - GET /api/app/updates/android：参数校验 400、无发布/无合法 android 条目 204、
 *    版本不高于当前 204、灰度分桶（0 不命中 / 100 命中 / 按 cid 计算桶边界）、
 *    200 返回结构、查询异常降级 204；
 *  - POST /api/admin/releases 的 platforms 校验：android 条目合法/非法（字段级中文报错），
 *    其他平台保持原 url 规则。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

const state = vi.hoisted(() => ({
  pool: { query: vi.fn() },
  release: null,
  permGranted: true,
  authUser: null,
}));

vi.mock('../src/db/pool.js', () => ({ pool: state.pool, default: state.pool }));
vi.mock('../src/middleware/auth.js', () => ({
  authenticateToken: vi.fn((req, _res, next) => {
    if (state.authUser) {
      req.user = { ...state.authUser };
      req.userId = state.authUser.userId;
    }
    next();
  }),
  optionalAuth: vi.fn((_req, _res, next) => next()),
}));

import express from 'express';
import request from 'supertest';
import appRouter, { invalidateReleaseCache } from '../src/routes/app.js';
import adminRouter from '../src/routes/admin/index.js';
import { clearPermCache } from '../src/middleware/adminAuth.js';

const SHA256_A = 'a'.repeat(64);
const SIGN_SHA256_B = 'b'.repeat(64);
const RELEASE_ID = 'r1000000-0000-4000-8000-000000000001';

const androidEntry = (over = {}) => ({
  url: 'https://example.com/ClipSync-2.0.0.apk',
  versionCode: 2,
  size: 12345678,
  sha256: SHA256_A,
  signingCertSha256: SIGN_SHA256_B,
  ...over,
});

const releaseRow = (over = {}) => ({
  id: RELEASE_ID,
  version: '2.0.0',
  name: '2.0.0',
  release_date: '2026-12-30',
  notes: '修复若干问题',
  platforms: { android: androidEntry() },
  force_update: false,
  rollout_percent: 100,
  is_published: true,
  published_at: new Date('2026-12-30T08:00:00Z'),
  created_at: new Date('2026-12-30T07:00:00Z'),
  updated_at: new Date('2026-12-30T07:00:00Z'),
  ...over,
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/app', appRouter);
  app.use('/api/admin', adminRouter);
  return app;
}

const bucketPct = (cid, version) => {
  const hash = crypto.createHash('sha1').update(`${cid}:${version}`).digest('hex');
  return parseInt(hash.slice(0, 8), 16) % 100;
};

beforeEach(() => {
  clearPermCache();
  invalidateReleaseCache();
  state.release = null;
  state.permGranted = true;
  state.authUser = { userId: 'u-super', roleKey: 'super_admin', roleLevel: 100, isAdmin: true };
  state.pool.query.mockReset();
  state.pool.query.mockImplementation(async (sql, params) => {
    const text = String(sql);
    if (text.includes('perm_key')) {
      return state.permGranted
        ? { rows: [{ perm_key: params?.[1] }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (text.includes('INSERT INTO audit_logs')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('SELECT id FROM app_releases')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('INSERT INTO app_releases')) {
      return { rows: [releaseRow({ version: params?.[0], platforms: JSON.parse(params?.[4] || '{}') })], rowCount: 1 };
    }
    if (text.includes('FROM app_releases')) {
      return { rows: state.release ? [state.release] : [], rowCount: state.release ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });
});

describe('GET /api/app/updates/android · 参数校验 400', () => {
  it.each([
    ['缺失 versionCode', ''],
    ['非数字', '?versionCode=abc'],
    ['负数', '?versionCode=-1'],
    ['小数', '?versionCode=1.5'],
    ['空字符串', '?versionCode='],
  ])('%s → 400 { error: versionCode is required }', async (_label, qs) => {
    const res = await request(buildApp()).get(`/api/app/updates/android${qs}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'versionCode is required' });
  });
});

describe('GET /api/app/updates/android · 204 场景', () => {
  it('无已发布版本 → 204', async () => {
    state.release = null;
    const res = await request(buildApp()).get('/api/app/updates/android?versionCode=1');
    expect(res.status).toBe(204);
  });

  it('已发布版本无 android 条目 / 条目不合法 → 204', async () => {
    const badPlatforms = [
      {},
      { windows: { url: 'https://example.com/a.exe' } },
      { android: null },
      { android: { url: 'https://example.com/a.apk', versionCode: 2 } },
      { android: androidEntry({ url: 'ftp://example.com/a.apk' }) },
      { android: androidEntry({ versionCode: '2' }) },
      { android: androidEntry({ size: 0 }) },
      { android: androidEntry({ sha256: 'short' }) },
      { android: androidEntry({ signingCertSha256: 'z'.repeat(64) }) },
    ];
    for (const platforms of badPlatforms) {
      invalidateReleaseCache();
      state.release = releaseRow({ platforms });
      const res = await request(buildApp()).get('/api/app/updates/android?versionCode=1');
      expect(res.status).toBe(204);
    }
  });

  it('版本不高于当前（等于 / 低于）→ 204', async () => {
    state.release = releaseRow();

    const same = await request(buildApp()).get('/api/app/updates/android?versionCode=2');
    expect(same.status).toBe(204);

    const higher = await request(buildApp()).get('/api/app/updates/android?versionCode=3');
    expect(higher.status).toBe(204);
  });

  it('查询异常 → 降级 204', async () => {
    state.pool.query.mockRejectedValue(new Error('db down'));
    const res = await request(buildApp()).get('/api/app/updates/android?versionCode=1');
    expect(res.status).toBe(204);
  });
});

describe('GET /api/app/updates/android · 灰度分桶', () => {
  it('rollout_percent=0 → 永不命中（204）', async () => {
    state.release = releaseRow({ rollout_percent: 0 });
    const res = await request(buildApp()).get('/api/app/updates/android?versionCode=1&cid=c1');
    expect(res.status).toBe(204);
  });

  it('rollout_percent=100 → 命中（200）', async () => {
    state.release = releaseRow({ rollout_percent: 100 });
    const res = await request(buildApp()).get('/api/app/updates/android?versionCode=1&cid=c1');
    expect(res.status).toBe(200);
  });

  it('沿用 sha1(`${cid}:${version}`) 前 8 位 hex % 100 的分桶边界', async () => {
    const cid = 'device-cid-42';
    const pct = bucketPct(cid, '2.0.0');

    invalidateReleaseCache();
    state.release = releaseRow({ rollout_percent: pct });
    const miss = await request(buildApp()).get(
      `/api/app/updates/android?versionCode=1&cid=${cid}`
    );
    expect(miss.status).toBe(204);

    invalidateReleaseCache();
    state.release = releaseRow({ rollout_percent: pct + 1 });
    const hit = await request(buildApp()).get(
      `/api/app/updates/android?versionCode=1&cid=${cid}`
    );
    expect(hit.status).toBe(200);
  });
});

describe('GET /api/app/updates/android · 200 返回结构', () => {
  it('有更新 → 200 且字段齐全', async () => {
    state.release = releaseRow({ force_update: true });

    const res = await request(buildApp()).get(
      '/api/app/updates/android?versionCode=1&abi=arm64-v8a&cid=cid-1'
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      versionName: '2.0.0',
      versionCode: 2,
      notes: '修复若干问题',
      pubDate: '2026-12-30T08:00:00.000Z',
      forceUpdate: true,
      apk: {
        url: 'https://example.com/ClipSync-2.0.0.apk',
        size: 12345678,
        sha256: SHA256_A,
        signingCertSha256: SIGN_SHA256_B,
      },
    });
  });
});

describe('POST /api/admin/releases · platforms.android 校验', () => {
  const postRelease = (platforms) =>
    request(buildApp())
      .post('/api/admin/releases')
      .send({ version: '2.0.0', platforms });

  it('合法 android 条目 → 200 创建成功', async () => {
    const res = await postRelease({ android: androidEntry() });
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.platforms.android).toEqual(androidEntry());
  });

  it.each([
    ['缺 url', androidEntry({ url: undefined }), 'platforms.android.url'],
    ['url 非 http(s)', androidEntry({ url: 'ftp://x/a.apk' }), 'platforms.android.url'],
    ['缺 versionCode', androidEntry({ versionCode: undefined }), 'platforms.android.versionCode'],
    ['versionCode 非正整数', androidEntry({ versionCode: 0 }), 'platforms.android.versionCode'],
    ['versionCode 为字符串', androidEntry({ versionCode: '2' }), 'platforms.android.versionCode'],
    ['缺 size', androidEntry({ size: undefined }), 'platforms.android.size'],
    ['size 非正整数', androidEntry({ size: -1 }), 'platforms.android.size'],
    ['sha256 非 64 位 hex', androidEntry({ sha256: 'abc' }), 'platforms.android.sha256'],
    [
      '缺 signingCertSha256',
      androidEntry({ signingCertSha256: undefined }),
      'platforms.android.signingCertSha256',
    ],
    [
      'signingCertSha256 非 64 位 hex',
      androidEntry({ signingCertSha256: 'g'.repeat(64) }),
      'platforms.android.signingCertSha256',
    ],
  ])('%s → 400 且报错定位到 %s', async (_label, entry, expectedField) => {
    const res = await postRelease({ android: entry });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(4000);
    expect(res.body.message).toContain(expectedField);
  });

  it('其他平台保持原规则：有 url 通过 / 缺 url 拒绝', async () => {
    const ok = await postRelease({ 'windows-x86_64': { url: 'https://example.com/app.exe' } });
    expect(ok.status).toBe(200);

    const bad = await postRelease({ 'windows-x86_64': { signature: 'sig' } });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('platforms.windows-x86_64.url');
  });
});
