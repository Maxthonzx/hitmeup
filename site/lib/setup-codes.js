import { ApiError, authenticate, bodyJson, limit, rateIp, relayJson, sql } from './relay.js';
import { sha256Hex } from './util.js';
import { issueConnector } from './mcp-keys.js';

const alphabet = '23456789abcdefghijkmnpqrstuvwxyz';
const codePattern = /^hmu(?:-[2-9a-km-np-z]{4}){4}$/;
export const validCode = code => typeof code === 'string' && code.length === 23 && codePattern.test(code);
export function newCode() {
  const symbols = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => alphabet[b & 31]);
  return 'hmu-' + symbols.join('').match(/.{4}/g).join('-');
}

const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const utf8 = new TextEncoder();
async function aesKey(secret) {
  const bytes = decode(secret);
  if (bytes.length !== 32) throw new Error('invalid_key');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptToken(secret, token, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(context) },
    await aesKey(secret), utf8.encode(token));
  return encode(iv) + '.' + encode(new Uint8Array(ciphertext));
}

export async function decryptToken(secret, payload, context) {
  const [iv, ciphertext] = payload.split('.');
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv), additionalData: utf8.encode(context) },
    await aesKey(secret), decode(ciphertext));
  return new TextDecoder().decode(bytes);
}

async function issue(db, request, env, now) {
  const handle = await authenticate(db, request);
  const { kind, label = null } = await bodyJson(request);
  if (!['mcp', 'script'].includes(kind)) throw new ApiError(400, 'invalid_kind');
  if (label !== null && (typeof label !== 'string' || !label.trim() || label.length > 80)) throw new ApiError(400, 'invalid_label');
  const code = newCode();
  const hash = await sha256Hex(code);
  const payload = kind === 'script' ? await encryptToken(env.SETUP_CODE_KEY,
    request.headers.get('authorization').slice(7), hash + ':' + handle) : null;
  const rateKey = 'setup-issue:' + handle;
  const windowEnd = (Math.floor(now / 3600000) + 1) * 3600000;
  const expires = now + 900000;
  // Count only successful issuances. Expiry cleanup may run before the hourly bucket resets.
  const [bucket, inserted] = await db.batch([
    sql(db, 'SELECT count FROM rate WHERE key=? AND window=?', rateKey, windowEnd),
    sql(db, `INSERT INTO setup_codes(code_hash,handle,kind,label,created_at,expires_at,payload)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM rate WHERE key=? AND window=? AND count>=10)
        AND (SELECT count(*) FROM setup_codes WHERE handle=? AND used_at IS NULL AND expires_at>?) < 3
      RETURNING 1`, hash, handle, kind, label, now, expires, payload, rateKey, windowEnd, handle, now),
    sql(db, `INSERT INTO rate(key,window,count) SELECT ?,?,1 WHERE EXISTS
      (SELECT 1 FROM setup_codes WHERE code_hash=?) ON CONFLICT(key,window) DO UPDATE SET count=count+1`,
    rateKey, windowEnd, hash),
  ]);
  if (!inserted.results.length) {
    throw new ApiError(429, bucket.results[0]?.count >= 10 ? 'rate_limited' : 'active_code_limit');
  }
  return { code, expires_at: new Date(expires).toISOString() };
}

async function claim(db, request, env, now) {
  await limit(db, now, [['setup-claim:' + rateIp(request), 3600000, 30]]);
  const { code, kind = null } = await bodyJson(request);
  if (!validCode(code) || (kind !== null && !['script', 'mcp'].includes(kind))) throw new ApiError(400, 'invalid_code');
  const hash = await sha256Hex(code);
  const redeemedAt = Date.now();
  // D1 batch is transactional. Read the old ciphertext and wipe it in the same transaction.
  const [profile, used] = await db.batch([
    sql(db, `SELECT s.payload,u.name,u.tz,u.card_json FROM setup_codes s JOIN users u ON u.handle=s.handle
      WHERE code_hash=?`, hash),
    sql(db, `UPDATE setup_codes SET used_at=?, payload=NULL WHERE code_hash=? AND used_at IS NULL
      AND expires_at>? AND (? IS NULL OR kind=?) RETURNING handle,kind,label`, redeemedAt, hash, redeemedAt, kind, kind),
  ]);
  const row = used.results[0];
  if (!row) throw new ApiError(400, 'invalid_code');
  const { name, tz, card_json, payload } = profile.results[0];
  const { handle } = row;
  const base = new URL(request.url).origin;
  if (row.kind === 'script') return { handle, name, tz, card: JSON.parse(card_json), base,
    token: await decryptToken(env.SETUP_CODE_KEY, payload, hash + ':' + handle) };
  const { connector_url } = await issueConnector(db, handle, row.label, redeemedAt, base);
  return { connector_url, handle, name };
}

export async function setupRequest(resource, db, request, env, now) {
  const claiming = resource === 'claim';
  try {
    return claiming ? relayJson(await claim(db, request, env, now))
      : relayJson(await issue(db, request, env, now), 201);
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 503;
    return relayJson({ error: claiming ? 'invalid_code' : error instanceof ApiError ? error.message : 'service_unavailable' }, status);
  }
}
