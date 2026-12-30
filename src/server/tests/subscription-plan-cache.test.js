/**
 * subscriptionCheck.getPlanByName 进程内 TTL 缓存最小单测
 * 全离线：vi.mock db/pool.js，不依赖真实数据库。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/pool.js', () => {
  const pool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
  return { pool, default: pool };
});

import { pool } from '../src/db/pool.js';
import { getPlanByName, invalidatePlanCache } from '../src/middleware/subscriptionCheck.js';

const PRO_ROW = {
  name: 'Pro',
  max_devices: 10,
  max_clipboard_items: 500,
  max_file_size_mb: 10,
  max_storage_mb: 1024,
  features: JSON.stringify({ ai_classify: true }),
};

describe('getPlanByName 进程内缓存', () => {
  let nowSpy;

  beforeEach(() => {
    invalidatePlanCache();
    pool.query.mockReset();
  });

  afterEach(() => {
    if (nowSpy) {
      nowSpy.mockRestore();
      nowSpy = null;
    }
  });

  it('首次查询读库，60s 内重复查询命中缓存不再打 DB', async () => {
    let now = 1_000_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    pool.query.mockResolvedValue({ rows: [PRO_ROW], rowCount: 1 });

    const first = await getPlanByName('Pro');
    const second = await getPlanByName('Pro');

    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query).toHaveBeenCalledWith(
      'SELECT * FROM subscription_plans WHERE name = $1 AND is_active = true',
      ['Pro']
    );
    expect(first).toEqual({
      name: 'Pro',
      maxDevices: 10,
      maxClipboardItems: 500,
      maxFileSizeMb: 10,
      maxStorageMb: 1024,
      features: { ai_classify: true },
    });
    expect(second).toEqual(first);

    // 不同 planName 独立缓存
    pool.query.mockResolvedValue({ rows: [], rowCount: 0 });
    await getPlanByName('Free');
    await getPlanByName('Free');
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('invalidatePlanCache() 后立即失效，重新读库并拿到最新值', async () => {
    pool.query.mockResolvedValue({ rows: [PRO_ROW], rowCount: 1 });
    await getPlanByName('Pro');
    await getPlanByName('Pro');
    expect(pool.query).toHaveBeenCalledTimes(1);

    invalidatePlanCache();
    pool.query.mockResolvedValue({
      rows: [{ ...PRO_ROW, max_devices: 20 }],
      rowCount: 1,
    });

    const refreshed = await getPlanByName('Pro');
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(refreshed.maxDevices).toBe(20);
  });

  it('超过 60s TTL 后缓存过期，重新读库', async () => {
    let now = 1_000_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    pool.query.mockResolvedValue({ rows: [PRO_ROW], rowCount: 1 });

    await getPlanByName('Pro');
    now += 60 * 1000 - 1;
    await getPlanByName('Pro');
    expect(pool.query).toHaveBeenCalledTimes(1);

    now += 1; // 恰好到 60s 边界 → 过期
    await getPlanByName('Pro');
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('套餐行缺失时返回默认 Free 并缓存该兜底结果', async () => {
    pool.query.mockResolvedValue({ rows: [], rowCount: 0 });

    const first = await getPlanByName('Pro');
    const second = await getPlanByName('Pro');

    expect(first.name).toBe('Free');
    expect(first.maxDevices).toBe(2);
    expect(second).toEqual(first);
    expect(pool.query).toHaveBeenCalledTimes(1);
  });
});
