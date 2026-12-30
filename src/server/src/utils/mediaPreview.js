import crypto from 'crypto';

export const DEFAULT_PREVIEW_WIDTH = 600;
export const ALLOWED_PREVIEW_WIDTHS = Object.freeze([64, 128, 256, 600]);
export const MIN_PREVIEW_WIDTH = 32;
export const MAX_PREVIEW_WIDTH = 600;
export const PREVIEW_CACHE_CONTROL = 'private, max-age=31536000, immutable';

/**
 * Parse `?w=` query parameter.
 * - undefined / '' -> default 600
 * - non-numeric -> 400-style { error } (caller returns 400)
 * - numeric -> clamped to 32..600
 */
export function parsePreviewWidth(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { width: DEFAULT_PREVIEW_WIDTH };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { error: 'Invalid w parameter; must be an integer between 32 and 600' };
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return { error: 'Invalid w parameter; must be an integer between 32 and 600' };
  }
  return { width: Math.min(MAX_PREVIEW_WIDTH, Math.max(MIN_PREVIEW_WIDTH, parsed)) };
}

/**
 * Deterministic cache filename for a resized thumbnail, bound to width + source identity.
 * Source identity: original thumbnail filename (if any) + item id + content size/hash hint.
 */
export function buildThumbCacheFilename({ width, itemId, thumbName = '', sourceHint = '' }) {
  const seed = `${itemId}|${width}|${thumbName}|${sourceHint}`;
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 24);
  return `thumb_w${width}_${hash}.webp`;
}

/**
 * Build a stable ETag string (quoted) from width + file size + mtimeMs (or content hash).
 */
export function buildPreviewETag({ width, size = 0, mtimeMs = 0, hash = '' }) {
  if (hash) {
    const digest = crypto.createHash('sha256').update(`${hash}:${width}`).digest('hex').slice(0, 32);
    return `"pv-${width}-${digest}"`;
  }
  const mtime = Math.round(Number(mtimeMs) || 0);
  const sz = Math.round(Number(size) || 0);
  const raw = crypto.createHash('sha256').update(`preview:${width}:${sz}:${mtime}`).digest('hex').slice(0, 24);
  return `"${raw}"`;
}

/**
 * Check If-None-Match header against computed ETag (supports lists and W/ prefix).
 */
export function ifNoneMatchMatches(headerValue, etag) {
  if (!headerValue || typeof headerValue !== 'string') return false;
  const normalize = (v) => v.trim().replace(/^W\//, '');
  const target = normalize(etag);
  return headerValue.split(',').some((part) => normalize(part) === target || part.trim() === '*');
}
