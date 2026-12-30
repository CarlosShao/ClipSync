import { getRedisClient } from './redis-client.js';
import { logger } from './logger.js';

export const DEVICES_CACHE_PREFIX = 'devices:v1:';
export const DEVICES_CACHE_TTL_SECONDS = 20;

export function devicesCacheKey(userId) {
  return `${DEVICES_CACHE_PREFIX}${userId}`;
}

function withTimeout(promise, ms = 1000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis operation timed out')), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Safe JSON cache read. Returns null on cache miss, Redis unavailable, or any error.
 */
export async function getCachedJson(key) {
  try {
    const redis = await withTimeout(getRedisClient(), 1000);
    if (!redis || typeof redis.get !== 'function') return null;
    const raw = await withTimeout(redis.get(key), 800);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    logger.warn('readCache get failed (degraded to DB)', { key, error: err?.message });
    return null;
  }
}

/**
 * Safe JSON cache write with TTL (seconds). Never throws.
 */
export async function setCachedJson(key, value, ttlSeconds = DEVICES_CACHE_TTL_SECONDS) {
  try {
    const redis = await withTimeout(getRedisClient(), 1000);
    if (!redis || typeof redis.setEx !== 'function') return false;
    await withTimeout(redis.setEx(key, ttlSeconds, JSON.stringify(value)), 800);
    return true;
  } catch (err) {
    logger.warn('readCache setEx failed (non-fatal)', { key, error: err?.message });
    return false;
  }
}

/**
 * Safe cache invalidation by exact key (never uses KEYS/SCAN wildcard). Never throws.
 */
export async function deleteCached(key) {
  try {
    const redis = await withTimeout(getRedisClient(), 1000);
    if (!redis || typeof redis.del !== 'function') return false;
    await withTimeout(redis.del(key), 800);
    return true;
  } catch (err) {
    logger.warn('readCache del failed (non-fatal)', { key, error: err?.message });
    return false;
  }
}

export async function invalidateDevicesCache(userId) {
  if (!userId) return false;
  return deleteCached(devicesCacheKey(userId));
}

