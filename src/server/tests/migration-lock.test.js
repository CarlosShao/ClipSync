/**
 * migrate() PostgreSQL advisory lock 最小单测
 * 全离线：mock db/pool.js 的 connect()，只验证加锁/解锁顺序与异常路径释放。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  order: [],
  lockCalls: 0,
  unlockCalls: 0,
  releaseCalls: 0,
  queryCount: 0,
  firstQuery: null,
  failOn: null,
}));

vi.mock('../src/db/pool.js', () => {
  const client = {
    query: vi.fn(async (sql) => {
      const text = typeof sql === 'string' ? sql : (sql?.text || '');
      state.queryCount += 1;
      if (state.queryCount === 1) state.firstQuery = text;
      if (text.includes('pg_advisory_lock')) {
        state.lockCalls += 1;
        state.order.push('lock');
      }
      if (text.includes('pg_advisory_unlock')) {
        state.unlockCalls += 1;
        state.order.push('unlock');
      }
      if (state.failOn && text.includes(state.failOn)) {
        throw new Error('simulated migration failure');
      }
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn(() => {
      state.releaseCalls += 1;
      state.order.push('release');
    }),
  };
  const pool = {
    connect: vi.fn(async () => client),
    // tests/setup.js 的全局 beforeAll 会直接调用 pool.query 探活/清理
    query: vi.fn(async () => ({ rows: [{ now: new Date() }], rowCount: 0 })),
  };
  return { pool, default: pool };
});

import migrate from '../src/db/migrate.js';

describe('migrate() PostgreSQL advisory lock', () => {
  beforeEach(() => {
    state.order.length = 0;
    state.lockCalls = 0;
    state.unlockCalls = 0;
    state.releaseCalls = 0;
    state.queryCount = 0;
    state.firstQuery = null;
    state.failOn = null;
  });

  it('迁移前先在同一连接获取 advisory lock，完成后先解锁再 release', async () => {
    await migrate();

    expect(state.firstQuery).toContain('pg_advisory_lock(918273645)');
    expect(state.lockCalls).toBe(1);
    expect(state.unlockCalls).toBe(1);
    expect(state.releaseCalls).toBe(1);
    expect(state.order).toEqual(['lock', 'unlock', 'release']);
  });

  it('迁移抛错时 finally 仍解锁并 release', async () => {
    state.failOn = 'CREATE TABLE IF NOT EXISTS schema_migrations';

    await expect(migrate()).rejects.toThrow('simulated migration failure');

    expect(state.lockCalls).toBe(1);
    expect(state.unlockCalls).toBe(1);
    expect(state.releaseCalls).toBe(1);
    expect(state.order).toEqual(['lock', 'unlock', 'release']);
  });
});
