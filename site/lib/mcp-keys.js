import { ApiError, authenticate, bodyJson, limit, relayJson, sql, token } from './relay.js';
import { sha256Hex, timingSafeEqual } from './util.js';

export async function connectorIdentity(db, key) {
  if (!/^hmu_[a-f0-9]{64}$/.test(key)) throw new ApiError(401, 'unauthorized');
  const hash = await sha256Hex(key);
  const row = await sql(db, `SELECT key_hash, handle, label, last_seen FROM mcp_keys
    WHERE key_hash = ? AND revoked_at IS NULL`, hash).first();
  if (!timingSafeEqual(hash, row?.key_hash ?? '0'.repeat(64)) || !row) throw new ApiError(401, 'unauthorized');
  return row;
}

export async function manageKeys({ request, env }) {
  const headers = { 'access-control-allow-methods': 'POST, DELETE, OPTIONS',
    'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Content-Type' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (!['POST', 'DELETE'].includes(request.method)) return relayJson({ error: 'method_not_allowed' }, 405);
  try {
    const db = env.HMU_DB;
    const now = Date.now();
    const handle = await authenticate(db, request);
    // Separate budgets so issuance can never exhaust the revocation budget.
    await limit(db, now, [[`mcp-keys:${request.method}:${handle}`, 3600000, 30]]);
    const input = await bodyJson(request, 4096, { allowEmpty: true });
    const { label } = input;
    if (Object.keys(input).some(k => k !== 'label') || (label !== undefined &&
      (typeof label !== 'string' || !label.trim() || label.length > 80))) throw new ApiError(400, 'invalid_label');
    if (request.method === 'DELETE') {
      const result = await sql(db, `UPDATE mcp_keys SET revoked_at = ?
        WHERE handle = ? AND revoked_at IS NULL AND (? IS NULL OR label = ?)`, now, handle, label ?? null, label ?? null).run();
      return relayJson({ revoked: result.meta.changes });
    }
    return relayJson(await issueConnector(db, handle, label, now, new URL(request.url).origin), 201);
  } catch (error) {
    return error instanceof ApiError ? relayJson({ error: error.message }, error.status)
      : relayJson({ error: 'service_unavailable' }, 503);
  }
}

export async function issueConnector(db, handle, label, now, origin) {
  const key = 'hmu_' + token();
  const result = await sql(db, `INSERT INTO mcp_keys(key_hash, handle, label, created_at)
    SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM mcp_keys WHERE handle = ? AND revoked_at IS NULL) < 5`,
  await sha256Hex(key), handle, label ?? null, now, handle).run();
  if (!result.meta.changes) throw new ApiError(409, 'key_limit');
  return { connector_key: key, connector_url: origin + '/mcp/k/' + key };
}
