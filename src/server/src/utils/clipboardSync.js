import { isValidUUID } from '../validation/validator.js';

const PINNED_EXPR = `(COALESCE(ci.metadata->>'pinned', 'false'))::boolean`;
const ISO_LIKE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Encode an opaque keyset cursor for (pinned DESC, created_at DESC, id DESC).
 * @param {{ pinned: boolean, createdAt: string | Date, id: string }} position
 */
export function encodeCursor(position) {
  const pinned = Boolean(position?.pinned);
  const date = position?.createdAt instanceof Date
    ? position.createdAt
    : new Date(position?.createdAt);
  if (!position || !isValidUUID(position.id) || Number.isNaN(date.getTime())) {
    throw new Error('Invalid cursor position');
  }
  const payload = JSON.stringify({ p: pinned ? 1 : 0, c: date.toISOString(), i: position.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * Decode and strictly validate a cursor. Throws an Error with statusCode=400 on any malformed input.
 */
export function decodeCursor(raw) {
  const invalid = (msg) => {
    const err = new Error(msg);
    err.statusCode = 400;
    return err;
  };
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) {
    throw invalid('Invalid cursor');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw invalid('Invalid cursor');
  }
  let parsed;
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    throw invalid('Invalid cursor encoding');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalid('Invalid cursor payload');
  }
  const keys = Object.keys(parsed).sort();
  if (keys.join(',') !== 'c,i,p') {
    throw invalid('Invalid cursor fields');
  }
  if (parsed.p !== 0 && parsed.p !== 1) {
    throw invalid('Invalid cursor pinned flag');
  }
  if (typeof parsed.c !== 'string' || !ISO_LIKE_RE.test(parsed.c)) {
    throw invalid('Invalid cursor timestamp');
  }
  const date = new Date(parsed.c);
  if (Number.isNaN(date.getTime())) {
    throw invalid('Invalid cursor timestamp');
  }
  if (!isValidUUID(parsed.i)) {
    throw invalid('Invalid cursor id');
  }
  return {
    pinned: parsed.p === 1,
    createdAt: date.toISOString(),
    id: parsed.i,
  };
}

/**
 * Build parameterized SQL predicate selecting rows strictly after the cursor position.
 * Returns { clause, params, nextParamIndex } with clause starting with ' AND '.
 */
export function buildCursorPredicate(cursor, startParamIndex) {
  const p = startParamIndex;
  const clause = ` AND ((${PINNED_EXPR} = $${p}::boolean AND (ci.created_at < $${p + 1}::timestamptz OR (ci.created_at = $${p + 1}::timestamptz AND ci.id < $${p + 2}::uuid))) OR ($${p}::boolean AND NOT ${PINNED_EXPR}))`;
  return {
    clause,
    params: [Boolean(cursor.pinned), cursor.createdAt, cursor.id],
    nextParamIndex: p + 3,
  };
}

/**
 * Map a clipboard_items (+ LEFT JOIN devices) row to the public list item shape.
 */
export function mapClipboardListItem(item) {
  return {
    id: item.id,
    contentType: item.content_type,
    contentPreview: item.content_preview,
    ocrText: item.ocr_text || '',
    contentSize: item.content_size,
    metadata: item.metadata,
    isFavorite: item.is_favorite,
    favoritedAt: item.favorited_at ?? null,
    archived: item.archived,
    expiresAt: item.expires_at,
    createdAt: item.created_at,
    updatedAt: item.updated_at ?? null,
    protectionLevel: item.protection_level || 'none',
    sourceDevice: {
      id: item.source_device_id,
      name: item.device_name,
      platform: item.platform,
    },
  };
}

/**
 * Validate /api/clipboard/changes query parameters.
 * @returns {{ ok: true, value: { sinceIso: string, limit: number, view: 'default' | 'archive' } } | { ok: false, error: string }}
 */
export function parseChangesParams(query = {}) {
  const rawSince = query.since;
  if (typeof rawSince !== 'string' || !ISO_LIKE_RE.test(rawSince)) {
    return { ok: false, error: 'Valid ISO since parameter required' };
  }
  const year = Number(rawSince.slice(0, 4));
  const month = Number(rawSince.slice(5, 7));
  const day = Number(rawSince.slice(8, 10));
  const daysInMonth = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
  if (day < 1 || day > daysInMonth) {
    return { ok: false, error: 'Valid ISO since parameter required' };
  }
  const sinceDate = new Date(rawSince);
  if (Number.isNaN(sinceDate.getTime())) {
    return { ok: false, error: 'Valid ISO since parameter required' };
  }

  let limit = 100;
  if (query.limit !== undefined && query.limit !== '') {
    const rawLimit = String(query.limit);
    if (!/^\d+$/.test(rawLimit)) {
      return { ok: false, error: 'limit must be an integer between 1 and 200' };
    }
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return { ok: false, error: 'limit must be an integer between 1 and 200' };
    }
  }

  const view = query.view === 'archive' ? 'archive' : 'default';
  return { ok: true, value: { sinceIso: sinceDate.toISOString(), limit, view } };
}

export const PINNED_SQL_EXPR = PINNED_EXPR;
