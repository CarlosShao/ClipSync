import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { getRedisClientMock, connectionsMap } = vi.hoisted(() => ({
  getRedisClientMock: vi.fn(),
  connectionsMap: new Map(),
}));
vi.mock('../src/db/pool.js', () => ({
  default: { query: vi.fn(), connect: vi.fn() },
}));
vi.mock('../src/middleware/rateLimiter.js', () => ({
  apiLimiter: (req, res, next) => next(),
}));
vi.mock('../src/utils/redis-client.js', () => ({
  getRedisClient: (...args) => getRedisClientMock(...args),
}));
vi.mock('../src/ws/server.js', () => ({
  broadcastToUser: vi.fn(),
  sendNotification: vi.fn(async () => {}),
  connections: connectionsMap,
}));
vi.mock('../src/middleware/subscriptionCheck.js', () => ({
  checkClipboardLimit: (req, res, next) => next(),
  ensureDeviceQuota: vi.fn(async () => ({ ok: true })),
  getPlanByName: vi.fn(async () => ({ name: 'Free', maxDevices: 2 })),
}));
vi.mock('../src/middleware/idempotency.js', () => ({
  createIdempotencyMiddleware: () => (req, res, next) => next(),
}));
vi.mock('../src/utils/audit.js', () => ({
  logAuditEvent: vi.fn(async () => {}),
  AUDIT_ACTIONS: {},
}));
vi.mock('../src/utils/aiOcr.js', () => ({ runOcrForClip: vi.fn() }));
vi.mock('../src/utils/imageHash.js', () => ({ hashImageStored: vi.fn(), isE2eItem: vi.fn() }));
vi.mock('../src/services/workflowEngine.js', () => ({ runWorkflowRulesForItem: vi.fn() }));
vi.mock('../src/utils/versionManager.js', () => ({ createVersion: vi.fn() }));
vi.mock('../src/routes/auth.js', () => ({ createSessionAndGenerateToken: vi.fn() }));
vi.mock('../src/utils/featureFlags.js', () => ({ isFlagEnabled: vi.fn(async () => false) }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import pool from '../src/db/pool.js';
import clipboardRouter from '../src/routes/clipboard.js';
import deviceRouter from '../src/routes/device.js';
import {
  encodeCursor,
  decodeCursor,
  buildCursorPredicate,
  parseChangesParams,
} from '../src/utils/clipboardSync.js';
import {
  getCachedJson,
  setCachedJson,
  invalidateDevicesCache,
  devicesCacheKey,
} from '../src/utils/readCache.js';
import {
  parsePreviewWidth,
  buildThumbCacheFilename,
  buildPreviewETag,
  ifNoneMatchMatches,
  PREVIEW_CACHE_CONTROL,
} from '../src/utils/mediaPreview.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';
const ITEM_ID_2 = '55555555-5555-4555-8555-555555555555';

function getHandler(router, method, routePath) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method]
  );
  if (!layer) throw new Error(`Route not found: ${method.toUpperCase()} ${routePath}`);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeListRow(overrides = {}) {
  return {
    id: ITEM_ID,
    content_type: 'text',
    content_preview: 'hello',
    content_size: 5,
    ocr_text: '',
    source_device_id: DEVICE_ID,
    metadata: { pinned: true },
    is_favorite: false,
    favorited_at: null,
    expires_at: null,
    archived: false,
    created_at: '2026-12-30T10:00:00.000Z',
    updated_at: '2026-12-30T10:05:00.000Z',
    protection_level: 'none',
    device_name: 'Desktop',
    platform: 'windows',
    is_pinned: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  pool.query.mockReset();
  getRedisClientMock.mockReset();
  getRedisClientMock.mockRejectedValue(new Error('Redis unavailable in unit test'));
  connectionsMap.clear();
});

describe('cursor encode/decode & predicate', () => {
  it('round-trips pinned/createdAt/id as opaque base64url', () => {
    const encoded = encodeCursor({ pinned: true, createdAt: '2026-12-30T10:00:00Z', id: ITEM_ID });
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded).not.toContain(ITEM_ID);
    const decoded = decodeCursor(encoded);
    expect(decoded).toEqual({ pinned: true, createdAt: '2026-12-30T10:00:00.000Z', id: ITEM_ID });
  });

  it('rejects malformed cursor values with statusCode 400', () => {
    const validBase = Buffer.from(
      JSON.stringify({ p: 1, c: '2026-12-30T10:00:00.000Z', i: ITEM_ID })
    ).toString('base64url');
    const badPayloads = [
      '',
      'not-valid-base64!!',
      Buffer.from('not json').toString('base64url'),
      Buffer.from('[]').toString('base64url'),
      Buffer.from(JSON.stringify({ p: 2, c: '2026-12-30T10:00:00.000Z', i: ITEM_ID })).toString('base64url'),
      Buffer.from(JSON.stringify({ p: 1, c: 'bad-date', i: ITEM_ID })).toString('base64url'),
      Buffer.from(JSON.stringify({ p: 1, c: '2026-12-30T10:00:00.000Z', i: "' OR 1=1 --" })).toString('base64url'),
      Buffer.from(JSON.stringify({ p: 1, c: '2026-12-30T10:00:00.000Z', i: ITEM_ID, extra: 1 })).toString('base64url'),
      'a'.repeat(600),
      validBase + '!',
    ];
    for (const bad of badPayloads) {
      try {
        decodeCursor(bad);
        throw new Error(`Expected decodeCursor to throw for ${bad}`);
      } catch (err) {
        expect(err.statusCode).toBe(400);
      }
    }
  });

  it('builds parameterized keyset predicate without interpolating values into SQL', () => {
    const cursor = { pinned: false, createdAt: '2026-12-30T10:00:00.000Z', id: ITEM_ID };
    const pred = buildCursorPredicate(cursor, 2);
    expect(pred.params).toEqual([false, cursor.createdAt, ITEM_ID]);
    expect(pred.nextParamIndex).toBe(5);
    expect(pred.clause).toContain('$2::boolean');
    expect(pred.clause).toContain('$3::timestamptz');
    expect(pred.clause).toContain('$4::uuid');
    expect(pred.clause).not.toContain(ITEM_ID);
    expect(pred.clause).not.toContain(cursor.createdAt);
  });
});

describe('parseChangesParams', () => {
  it('applies defaults and supports view=archive', () => {
    const def = parseChangesParams({ since: '2026-12-30T10:00:00Z' });
    expect(def.ok).toBe(true);
    expect(def.value.limit).toBe(100);
    expect(def.value.view).toBe('default');
    const arc = parseChangesParams({ since: '2026-12-30T10:00:00.123Z', limit: '200', view: 'archive' });
    expect(arc.ok).toBe(true);
    expect(arc.value.limit).toBe(200);
    expect(arc.value.view).toBe('archive');
  });

  it('rejects invalid since and out-of-range or non-integer limits', () => {
    for (const query of [
      {},
      { since: 'yesterday' },
      { since: '2026-01-01' },
      { since: '2026-02-30T10:00:00Z' },
      { since: '2026-12-30T10:00:00Z', limit: '0' },
      { since: '2026-12-30T10:00:00Z', limit: '201' },
      { since: '2026-12-30T10:00:00Z', limit: '-1' },
      { since: '2026-12-30T10:00:00Z', limit: '1.5' },
      { since: '2026-12-30T10:00:00Z', limit: 'abc' },
    ]) {
      expect(parseChangesParams(query).ok).toBe(false);
    }
  });
});

describe('GET /api/clipboard list & /changes route handlers', () => {
  it('default list keeps legacy pagination shape and adds updatedAt', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ count: '3' }] })
      .mockResolvedValueOnce({ rows: [makeListRow()] });
    const handler = getHandler(clipboardRouter, 'get', '/');
    const res = makeRes();
    await handler({ userId: USER_ID, query: {} }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toEqual({ page: 1, limit: 50, total: 3, totalPages: 1 });
    expect(res.body.pagination.nextCursor).toBeUndefined();
    expect(res.body.items[0]).toMatchObject({
      id: ITEM_ID,
      ocrText: '',
      contentPreview: 'hello',
      metadata: { pinned: true },
      updatedAt: '2026-12-30T10:05:00.000Z',
    });
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(pool.query.mock.calls[1][1][0]).toBe(USER_ID);
    expect(pool.query.mock.calls[1][0]).toContain("ORDER BY (COALESCE(ci.metadata->>'pinned', 'false'))::boolean DESC, ci.created_at DESC, ci.id DESC");
  });

  it('cursor mode returns nextCursor/hasMore, fetches limit+1 and 400s on bad cursor without querying', async () => {
    const handler = getHandler(clipboardRouter, 'get', '/');
    pool.query
      .mockResolvedValueOnce({ rows: [{ count: '2' }] })
      .mockResolvedValueOnce({
        rows: [
          makeListRow(),
          makeListRow({ id: ITEM_ID_2, created_at: '2026-12-30T09:59:00.000Z', metadata: {}, is_pinned: false }),
        ],
      });
    const firstRes = makeRes();
    await handler({ userId: USER_ID, query: { cursor: '', limit: '1' } }, firstRes);
    expect(firstRes.statusCode).toBe(200);
    expect(firstRes.body.items).toHaveLength(1);
    expect(firstRes.body.pagination.hasMore).toBe(true);
    expect(typeof firstRes.body.pagination.nextCursor).toBe('string');
    expect(typeof firstRes.body.pagination.total).toBe('number');

    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [{ count: '2' }] })
      .mockResolvedValueOnce({ rows: [] });
    const nextRes = makeRes();
    await handler({ userId: USER_ID, query: { cursor: firstRes.body.pagination.nextCursor, limit: '1' } }, nextRes);
    expect(nextRes.statusCode).toBe(200);
    expect(nextRes.body.pagination.hasMore).toBe(false);
    expect(nextRes.body.pagination.nextCursor).toBeNull();
    expect(pool.query.mock.calls[1][1]).toContain(ITEM_ID);
    expect(pool.query.mock.calls[1][0]).toContain('ci.id < $4::uuid');

    pool.query.mockClear();
    const badRes = makeRes();
    await handler({ userId: USER_ID, query: { cursor: "bad' OR '1'='1" } }, badRes);
    expect(badRes.statusCode).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('changes validates since/limit and queries user-scoped updated_at + tombstones', async () => {
    const handler = getHandler(clipboardRouter, 'get', '/changes');
    const badRes = makeRes();
    await handler({ userId: USER_ID, query: { since: 'invalid' } }, badRes);
    expect(badRes.statusCode).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();

    pool.query
      .mockResolvedValueOnce({ rows: [makeListRow(), makeListRow({ id: ITEM_ID_2 })] })
      .mockResolvedValueOnce({ rows: [{ item_id: ITEM_ID_2 }] });
    const res = makeRes();
    await handler(
      { userId: USER_ID, query: { since: '2026-12-30T10:00:00Z', limit: '1' } },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].updatedAt).toBe('2026-12-30T10:05:00.000Z');
    expect(res.body.deletedIds).toEqual([ITEM_ID_2]);
    expect(res.body.hasMore).toBe(true);
    expect(typeof res.body.serverTime).toBe('string');

    const [itemsSql, itemsParams] = pool.query.mock.calls[0];
    const [delSql, delParams] = pool.query.mock.calls[1];
    expect(itemsSql).toContain('ci.user_id = $1 AND ci.updated_at > $2');
    expect(itemsSql).toContain('ci.archived = $4');
    expect(itemsParams[0]).toBe(USER_ID);
    expect(itemsParams[3]).toBe(false);
    expect(delSql).toContain('clipboard_deletions');
    expect(delParams).toEqual([USER_ID, '2026-12-30T10:00:00.000Z']);
  });
});

describe('POST /api/clipboard/:id/send targeted delivery', () => {
  it('validates UUIDs, ownership and online socket; never leaks protected preview or content', async () => {
    const handler = getHandler(clipboardRouter, 'post', '/:id/send');

    const badUuid = makeRes();
    await handler({ userId: USER_ID, params: { id: ITEM_ID }, body: { targetDeviceId: 'x' } }, badUuid);
    expect(badUuid.statusCode).toBe(400);

    // Not found for user
    pool.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: DEVICE_ID }] });
    const notFound = makeRes();
    await handler({ userId: USER_ID, params: { id: ITEM_ID }, body: { targetDeviceId: DEVICE_ID } }, notFound);
    expect(notFound.statusCode).toBe(404);

    // Target offline in WS registry
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [makeListRow()] })
      .mockResolvedValueOnce({ rows: [{ id: DEVICE_ID, is_online: true }] });
    const offline = makeRes();
    await handler({ userId: USER_ID, params: { id: ITEM_ID }, body: { targetDeviceId: DEVICE_ID } }, offline);
    expect(offline.statusCode).toBe(409);
    expect(offline.body.sent).toBe(false);

    // Online: deliver summary only
    const sentMessages = [];
    connectionsMap.set(USER_ID, new Map([[DEVICE_ID, { readyState: 1, send: (m) => sentMessages.push(m) }]]));
    pool.query.mockReset();
    const row = makeListRow({ protection_level: 'pin' });
    pool.query.mockReset();
    pool.query
      .mockResolvedValueOnce({ rows: [row] })
      .mockResolvedValueOnce({ rows: [{ id: DEVICE_ID, is_online: true }] });

    const okRes = makeRes();
    await handler({ userId: USER_ID, params: { id: ITEM_ID }, body: { targetDeviceId: DEVICE_ID } }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body).toEqual({ ok: true, sent: true, targetDeviceId: DEVICE_ID });
    expect(sentMessages).toHaveLength(1);
    const payload = JSON.parse(sentMessages[0]);
    expect(payload.type).toBe('clipboard_direct');
    expect(payload.targetDeviceId).toBe(DEVICE_ID);
    expect(payload.item.contentPreview).toBe('');
    expect(payload.item.ocrText).toBe('');
    expect(payload.item.contentEncrypted).toBeUndefined();
    expect(payload.item.content_encrypted).toBeUndefined();
  });
});

describe('readCache Redis degradation and device list caching', () => {
  it('never throws and degrades to null/false when Redis unavailable or throwing', async () => {
    getRedisClientMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(getCachedJson('devices:v1:u')).resolves.toBeNull();
    await expect(setCachedJson('devices:v1:u', [{ id: 1 }])).resolves.toBe(false);
    await expect(invalidateDevicesCache('u')).resolves.toBe(false);

    const badClient = {
      get: vi.fn().mockRejectedValue(new Error('GET fail')),
      setEx: vi.fn().mockRejectedValue(new Error('SET fail')),
      del: vi.fn().mockRejectedValue(new Error('DEL fail')),
    };
    getRedisClientMock.mockResolvedValue(badClient);
    await expect(getCachedJson('devices:v1:u')).resolves.toBeNull();
    await expect(setCachedJson('devices:v1:u', [])).resolves.toBe(false);
    await expect(invalidateDevicesCache('u')).resolves.toBe(false);

    badClient.get.mockResolvedValue('{broken json');
    await expect(getCachedJson('devices:v1:u')).resolves.toBeNull();
  });

  it('caches GET /api/devices per userId with short TTL and invalidates exact key on write', async () => {
    const store = new Map();
    const redisMock = {
      get: vi.fn(async (k) => store.get(k) ?? null),
      setEx: vi.fn(async (k, ttl, v) => { store.set(k, v); }),
      del: vi.fn(async (k) => { store.delete(k); }),
    };
    getRedisClientMock.mockResolvedValue(redisMock);

    const devices = [{ id: DEVICE_ID, device_name: 'D1' }];
    pool.query.mockResolvedValueOnce({ rows: devices });
    const listHandler = getHandler(deviceRouter, 'get', '/');
    const r1 = makeRes();
    await listHandler({ userId: USER_ID, query: {} }, r1);
    expect(r1.body).toEqual(devices);
    expect(redisMock.setEx).toHaveBeenCalledWith(devicesCacheKey(USER_ID), 20, JSON.stringify(devices));

    const r2 = makeRes();
    await listHandler({ userId: USER_ID, query: {} }, r2);
    expect(r2.body).toEqual(devices);
    expect(pool.query).toHaveBeenCalledTimes(1);
    // Different userId must not hit USER_ID's cache
    pool.query.mockResolvedValueOnce({ rows: [] });
    await listHandler({ userId: OTHER_USER_ID, query: {} }, makeRes());
    expect(pool.query).toHaveBeenCalledTimes(2);

    // Delete invalidates exact user key
    pool.query.mockResolvedValueOnce({ rows: [{ id: DEVICE_ID }] });
    const delHandler = getHandler(deviceRouter, 'delete', '/:deviceId');
    await delHandler({ userId: USER_ID, params: { deviceId: DEVICE_ID } }, makeRes());
    expect(redisMock.del).toHaveBeenCalledWith(`devices:v1:${USER_ID}`);
    expect(store.has(`devices:v1:${USER_ID}`)).toBe(false);
  });
});

describe('media preview width, cache filename and ETag utilities', () => {
  it('parsePreviewWidth defaults to 600, accepts allowed sizes, clamps range, rejects non-numeric', () => {
    expect(parsePreviewWidth(undefined)).toEqual({ width: 600 });
    for (const w of [64, 128, 256, 600]) {
      expect(parsePreviewWidth(String(w))).toEqual({ width: w });
    }
    expect(parsePreviewWidth('1')).toEqual({ width: 32 });
    expect(parsePreviewWidth('100')).toEqual({ width: 100 });
    expect(parsePreviewWidth('5000')).toEqual({ width: 600 });
    for (const bad of ['abc', '-10', '12.5', '0']) {
      expect(parsePreviewWidth(bad).error).toBeTruthy();
    }
  });

  it('binds cache filename and ETag to width and supports If-None-Match 304 logic', () => {
    const f64 = buildThumbCacheFilename({ width: 64, itemId: ITEM_ID, thumbName: 'thumb_a.jpg' });
    const f64b = buildThumbCacheFilename({ width: 64, itemId: ITEM_ID, thumbName: 'thumb_a.jpg' });
    const f128 = buildThumbCacheFilename({ width: 128, itemId: ITEM_ID, thumbName: 'thumb_a.jpg' });
    expect(f64).toBe(f64b);
    expect(f64).not.toBe(f128);
    expect(f64).toMatch(/^thumb_w64_[a-f0-9]{24}\.webp$/);

    const e1 = buildPreviewETag({ width: 64, size: 1234, mtimeMs: 1700000000000 });
    const e2 = buildPreviewETag({ width: 64, size: 1234, mtimeMs: 1700000000000 });
    const e3 = buildPreviewETag({ width: 128, size: 1234, mtimeMs: 1700000000000 });
    const e4 = buildPreviewETag({ width: 64, size: 1235, mtimeMs: 1700000000000 });
    expect(e1).toBe(e2);
    expect(e1).not.toBe(e3);
    expect(e1).not.toBe(e4);
    expect(ifNoneMatchMatches(e1, e1)).toBe(true);
    expect(ifNoneMatchMatches(`W/${e1}`, e1)).toBe(true);
    expect(ifNoneMatchMatches(`"other", ${e1}`, e1)).toBe(true);
    expect(ifNoneMatchMatches(e3, e1)).toBe(false);
    expect(ifNoneMatchMatches(undefined, e1)).toBe(false);
    expect(PREVIEW_CACHE_CONTROL).toBe('private, max-age=31536000, immutable');
  });
});

describe('094 SQL migration contract', () => {
  it('is idempotent, fault-tolerant on pg_trgm, and aligned with list ORDER BY', () => {
    const sql = fs.readFileSync(
      path.resolve(__dirname, '../src/db/migrations/094_clipboard_ux_indexes.sql'),
      'utf8'
    );
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_clipboard_items_user_archived_pinned_created');
    expect(sql).toContain("((COALESCE(metadata->>'pinned', 'false'))::boolean) DESC");
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    expect(sql).toContain('EXCEPTION WHEN OTHERS THEN');
    expect(sql).toContain('RAISE WARNING');
    expect(sql).toContain('gin_trgm_ops');
    expect(sql).toContain('BEFORE UPDATE ON clipboard_items');

    const migrateJs = fs.readFileSync(
      path.resolve(__dirname, '../src/db/migrate.js'),
      'utf8'
    );
    expect(migrateJs).toContain("readdirSync(migrationsDir)");
    expect(migrateJs).toContain(".filter(f => f.endsWith('.sql'))");
    expect(migrateJs).toContain('const version = file;');
  });
});

describe('derived thumbnail cache pruning', () => {
  it('only evicts derived thumb_w files by age and count, never legacy thumbnails', async () => {
    const { selectDerivedThumbsToEvict } = await import('../src/utils/mediaPreview.js');
    const now = Date.now();
    const entries = [
      { name: 'thumb_abc123.jpg', mtimeMs: now - 30 * 24 * 3600 * 1000 },
      { name: `thumb_w128_${'a'.repeat(24)}.webp`, mtimeMs: now - 8 * 24 * 3600 * 1000 },
      { name: `thumb_w64_${'b'.repeat(24)}.webp`, mtimeMs: now - 1000 },
      { name: `thumb_w64_${'c'.repeat(24)}.webp`, mtimeMs: now - 200 },
    ];
    const victims = selectDerivedThumbsToEvict(entries, now, { maxFiles: 1 });
    expect(victims).toHaveLength(2);
    expect(victims).toContain(`thumb_w128_${'a'.repeat(24)}.webp`);
    expect(victims).toContain(`thumb_w64_${'b'.repeat(24)}.webp`);
    expect(victims).not.toContain('thumb_abc123.jpg');
  });
});
