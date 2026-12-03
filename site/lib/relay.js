import { getRecord, HANDLE_RE, json, RESERVED, sha256Hex } from './util.js';

export const LATEST_CLIENT = '2026.12.03';
const UPDATE_DOC = '/update.txt';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HOLD = 48 * HOUR;
const RETAIN = 72 * HOUR;
const HALF_HOUR = HOUR / 2;
const MINUTE = 60_000;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const encoder = new TextEncoder();
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const shortText = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
// Bidirectional overrides/isolates and line separators can visually reorder or hide text shown to owners and PAs.
const INVISIBLE = /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
// Length is still checked on the submitted value; cleaning only removes control and bidi characters.
const plainText = (value, max) => shortText(value, max).replace(/[\x00-\x1f\x7f-\x9f]/g, '').replace(INVISIBLE, '').trim();
const clip = (value, max) => [...value].slice(0, max).join('');
const cleanLine = (value, max) => typeof value === 'string'
  ? clip(value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').replace(INVISIBLE, '').trim(), max)
  : '';
const cleanBio = (value) => typeof value === 'string'
  ? clip(value.replace(/\r\n/g, '\n').replace(/[\r\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '').replace(INVISIBLE, '').trim(), 500)
  : '';
const THEMES = new Set(['warm', 'business', 'minimal']);
const cleanTheme = (value) => typeof value === 'string' && THEMES.has(value.trim()) ? value.trim() : 'warm';
const iso = (value) => value === null ? null : new Date(value).toISOString();
const formatSlot = ({ start, end }) => ({ start: iso(start), end: iso(end) });
const token = () => crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
const sql = (db, query, ...args) => db.prepare(query).bind(...args);

export function cleanCard(raw) {
  const c = isObject(raw) ? raw : {};
  const tags = Array.isArray(c.tags)
    ? c.tags.map((item) => cleanLine(item, 20)).filter(Boolean).slice(0, 8)
    : [];
  const offers = Array.isArray(c.offers)
    ? c.offers.map((item) => cleanLine(item, 120)).filter(Boolean).slice(0, 6)
    : [];
  let avatar = cleanLine(c.avatar, 200);
  if ([...avatar].length > 8 && !/^https:\/\//.test(avatar)) avatar = '';
  return {
    nickname: cleanLine(c.nickname, 30),
    city: cleanLine(c.city, 30),
    tagline: cleanLine(c.tagline, 120),
    avatar,
    tags,
    bio: cleanBio(c.bio),
    offers,
    theme: cleanTheme(c.theme),
  };
}

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export function relayJson(value, status = 200) {
  return json(value, status, { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
}

export function relayError(error) {
  if (error instanceof ApiError) {
    const body = { error: error.message };
    if (body.error === 'turnstile_required' || body.error === 'turnstile_failed') {
      body.hint = '网页表单需要人机验证。AI 助理请先 POST /api/v1/register 登记一次拿到令牌，再带 Authorization: Bearer <令牌> 提交，步骤见 /llms.txt。';
      body.docs = '/llms.txt';
    }
    if (body.error === 'client_outdated_see_update_txt') {
      body.hint = '你的约我脚本版本过旧，请按 /update.txt 更新';
      body.docs = UPDATE_DOC;
    }
    return relayJson(body, error.status);
  }
  console.error('[relay]', error);
  return relayJson({ error: 'service_unavailable' }, 503);
}

async function bodyJson(request, limit = 4096, { requireObject = true, allowEmpty = false } = {}) {
  if (!request.body && allowEmpty) return {};
  if (!request.body) throw new ApiError(400, 'bad_json');
  if (Number(request.headers.get('content-length')) > limit) throw new ApiError(413, 'body_too_large');
  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        await reader.cancel();
        throw new ApiError(413, 'body_too_large');
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (size === 0 && allowEmpty) return {};
  let data;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    throw new ApiError(400, 'bad_json');
  }
  if (requireObject && !isObject(data)) throw new ApiError(400, 'bad_json');
  return data;
}

// Expired rows are already filtered out by every read, so deleting them is garbage collection only.
// Run it at most once per isolate per interval instead of on every poll to keep heads read-only.
const CLEAN_INTERVAL = 5 * MINUTE;
let lastClean = -Infinity;

export async function cleanRelay(db, now, { force = false } = {}) {
  if (!force && now >= lastClean && now - lastClean < CLEAN_INTERVAL) return;
  const previous = lastClean;
  lastClean = now;
  try {
    await db.batch([
      sql(db, 'DELETE FROM requests WHERE purge_at <= ?', now),
      sql(db, 'DELETE FROM slots WHERE expires_at <= ?', now),
      sql(db, 'DELETE FROM setup_codes WHERE expires_at <= ?', now),
      sql(db, 'DELETE FROM rate WHERE window <= ?', now),
    ]);
  } catch (error) {
    lastClean = previous;
    console.error('[relay] cleanup failed', error);
  }
}

function hashMatches(hash, stored) {
  return crypto.subtle.timingSafeEqual(encoder.encode(hash), encoder.encode(stored ?? '0'.repeat(64)));
}

async function bearerHash(request) {
  const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!bearer) throw new ApiError(401, 'unauthorized');
  return sha256Hex(bearer);
}

async function authenticate(db, request) {
  const hash = await bearerHash(request);
  const user = await sql(db, 'SELECT handle, token_hash FROM users WHERE token_hash = ?', hash).first();
  if (!hashMatches(hash, user?.token_hash) || !user) throw new ApiError(401, 'unauthorized');
  return user.handle;
}

// Buckets are identified by their ending time so one index can clean them up.
async function limit(db, now, limits) {
  const outcomes = await db.batch(limits.map(([key, period, max]) => sql(db, `
    INSERT INTO rate (key, window, count) VALUES (?, ?, 1)
    ON CONFLICT (key, window) DO UPDATE SET count = count + 1 WHERE count < ?
    RETURNING count`, key, (Math.floor(now / period) + 1) * period, max)));
  if (outcomes.some(({ results }) => results.length === 0)) throw new ApiError(429, 'rate_limited');
}

function validHandle(handle) {
  return typeof handle === 'string' && HANDLE_RE.test(handle) && !RESERVED.has(handle);
}

function validTimezone(tz) {
  const clean = shortText(tz, 80);
  if (!clean || /^[+-]/.test(clean)) throw new ApiError(400, 'invalid_timezone');
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: clean }).resolvedOptions().timeZone;
  } catch {
    throw new ApiError(400, 'invalid_timezone');
  }
}

export async function register(db, request, now, env) {
  await limit(db, now, [['register:' + rateIp(request), HOUR, 30]]);
  const { handle, name: rawName, tz, card } = await bodyJson(request, 8192);
  const name = plainText(rawName, 60);
  if (!validHandle(handle) || !name || !shortText(tz, 80) || (card !== undefined && !isObject(card))) {
    throw new ApiError(400, 'bad_registration');
  }
  const timezone = validTimezone(tz);
  await cleanRelay(db, now);
  if (await getRecord(env, handle)) throw new ApiError(409, 'handle_taken');
  const credential = token();
  const row = await sql(db, `
    INSERT INTO users (handle, name, tz, token_hash, card_json, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (handle) DO NOTHING RETURNING handle`,
  handle, name, timezone, await sha256Hex(credential), JSON.stringify(cleanCard(card)), now).first();
  if (!row) throw new ApiError(409, 'handle_taken');
  return { handle, token: credential };
}

export async function updateProfile(db, request, now) {
  const handle = await authenticate(db, request);
  await limit(db, now, [['profile:' + handle, HOUR, 60]]);
  const body = await bodyJson(request, 8192);
  const hasName = body.name !== undefined;
  const hasTz = body.tz !== undefined;
  const hasCard = body.card !== undefined;
  if (!hasName && !hasTz && !hasCard) throw new ApiError(400, 'bad_request');

  const row = await sql(db, 'SELECT name, tz, card_json FROM users WHERE handle = ?', handle).first();
  if (!row) throw new ApiError(404, 'not_found');

  let name = row.name;
  if (hasName) {
    name = plainText(body.name, 60);
    if (!name) throw new ApiError(400, 'bad_request');
  }
  const tz = hasTz ? validTimezone(body.tz) : row.tz;
  const existingCard = cleanCard(JSON.parse(row.card_json));
  let card = existingCard;
  if (hasCard) {
    if (!isObject(body.card)) throw new ApiError(400, 'bad_request');
    card = cleanCard({ ...existingCard, ...body.card });
  }

  await sql(db, 'UPDATE users SET name = ?, tz = ?, card_json = ? WHERE handle = ?',
    name, tz, JSON.stringify(card), handle).run();
  return { handle, name, tz, card };
}

function slotTimes(slot) {
  const parse = (value) => typeof value === 'string' && ISO_RE.test(value) ? Date.parse(value) : NaN;
  const start = parse(slot?.start);
  const end = parse(slot?.end);
  if (!(end > start)) throw new ApiError(400, 'invalid_slot');
  return { start, end };
}

function normalizedSlots(slots, now) {
  const windows = slots.map(slotTimes).map(({ start, end }) => ({
    start: Math.ceil(Math.max(start, now) / HALF_HOUR) * HALF_HOUR,
    end: Math.floor(Math.min(end, now + 14 * DAY) / HALF_HOUR) * HALF_HOUR,
  })).filter(({ start, end }) => start < end).sort((a, b) => a.start - b.start);
  const merged = [];
  for (const window of windows) {
    const previous = merged.at(-1);
    if (previous && previous.end >= window.start) previous.end = Math.max(previous.end, window.end);
    else merged.push(window);
  }
  return merged.slice(0, 200);
}

export async function putSlots(db, request, now, handle = null) {
  handle ??= await authenticate(db, request);
  await limit(db, now, [['slots:' + handle, HOUR, 120]]);
  const { slots, valid_hours = 48 } = await bodyJson(request, 64 * 1024);
  if (!Array.isArray(slots) || !Number.isFinite(valid_hours) || valid_hours <= 0 || valid_hours > 72) {
    throw new ApiError(400, 'invalid_snapshot');
  }
  await cleanRelay(db, now);
  const expires = now + Math.round(valid_hours * HOUR);
  const windows = normalizedSlots(slots, now);

  // Split incoming windows around retained confirmations inside the same transaction.
  const [, , inserted] = await db.batch([
    sql(db, 'UPDATE users SET slots_updated_at = ?, slots_expires_at = ? WHERE handle = ?', now, expires, handle),
    sql(db, 'DELETE FROM slots WHERE handle = ?', handle),
    sql(db, `
      WITH incoming AS (
        SELECT key AS i, value ->> '$.start' AS start, value ->> '$.end' AS end FROM json_each(?1)
      ), bookings AS (
        SELECT slot_start, slot_end FROM requests WHERE handle = ?2 AND status = 'confirmed' AND purge_at > ?3
      ), points AS (
        SELECT i, start AS point FROM incoming UNION SELECT i, end FROM incoming
        UNION SELECT i, MAX(start, slot_start) FROM incoming JOIN bookings ON start < slot_end AND end > slot_start
        UNION SELECT i, MIN(end, slot_end) FROM incoming JOIN bookings ON start < slot_end AND end > slot_start
      ), segments AS (
        SELECT i, point AS start, LEAD(point) OVER (PARTITION BY i ORDER BY point) AS end FROM points
      )
      INSERT INTO slots (handle, start, end, updated_at, expires_at)
      SELECT ?2, start, end, ?3, ?4 FROM segments
      WHERE end IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM bookings WHERE start < slot_end AND end > slot_start
      )
      ORDER BY start LIMIT 200`, JSON.stringify(windows), handle, now, expires),
  ]);
  return { count: inserted.meta.changes, updated_at: iso(now), expires_at: iso(expires) };
}

async function openWindows(db, handle, now) {
  const [{ results: slots }, { results: booked }] = await db.batch([
    sql(db, 'SELECT start, end FROM slots WHERE handle = ? AND expires_at > ? AND end > ? ORDER BY start', handle, now, now),
    sql(db, `SELECT slot_start, slot_end FROM requests
      WHERE handle = ? AND ((status = 'pending' AND created_at > ?) OR (status = 'confirmed' AND purge_at > ?))
        AND slot_end > ? ORDER BY slot_start`,
    handle, now - HOLD, now, now),
  ]);
  const free = [];
  for (const slot of slots) {
    let start = Math.max(slot.start, Math.ceil(now / MINUTE) * MINUTE);
    for (const { slot_start, slot_end } of booked) {
      if (slot_end <= start) continue;
      if (slot_start >= slot.end) break;
      if (slot_start > start) free.push({ start, end: slot_start });
      start = Math.max(start, slot_end);
    }
    if (start < slot.end) free.push({ start, end: slot.end });
  }
  return free;
}

export async function publicProfile(db, handle, now) {
  if (!validHandle(handle)) return null;
  const row = await sql(db, `SELECT name, tz, card_json, slots_updated_at, slots_expires_at
    FROM users WHERE handle = ?`, handle).first();
  if (!row) return null;
  const stale = row.slots_expires_at === null || row.slots_expires_at <= now;
  if (stale && row.slots_expires_at !== null) {
    const hasExpired = await sql(db, 'SELECT 1 FROM slots WHERE handle = ? AND expires_at <= ? LIMIT 1', handle, now).first();
    if (hasExpired) await sql(db, 'DELETE FROM slots WHERE handle = ? AND expires_at <= ?', handle, now).run();
  }
  const slots = stale ? [] : (await openWindows(db, handle, now)).slice(0, 12).map(formatSlot);
  return { name: row.name, card: cleanCard(JSON.parse(row.card_json)), tz: row.tz, slots, updated_at: iso(row.slots_updated_at), stale };
}

function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

// IPv6 users usually control a whole /64, so rate-limit by that prefix to stop address rotation.
export function rateIp(request) {
  const ip = clientIp(request).trim().toLowerCase();
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1);
  if (!ip.includes(':')) return ip;
  const parts = ip.split('::');
  if (parts.length > 2) return ip;
  const [head, tail = ''] = parts;
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::')
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
    : left;
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return ip;
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function safeNote(value) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || [...value].length > 200) throw new ApiError(400, 'invalid_note');
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|tel|data|javascript):|www\.)[^\s<>"']+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?:[/?#][^\s<>"']*)?/giu, '')
    .trim();
}

async function suggestions(db, handle, now, start, duration) {
  return (await openWindows(db, handle, now))
    .filter((window) => window.end - window.start >= duration)
    .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start) || a.start - b.start)
    .slice(0, 3).map(formatSlot);
}

async function verifyTurnstile(secret, body, request, env) {
  const raw = body.turnstile_token ?? body['cf-turnstile-response'];
  if (typeof raw !== 'string') throw new ApiError(403, 'turnstile_required');
  const responseToken = raw.trim();
  if (!responseToken || responseToken.length > 4096) throw new ApiError(403, 'turnstile_required');
  const params = new URLSearchParams({ secret, response: responseToken });
  const ip = clientIp(request);
  if (ip && ip !== 'unknown') params.set('remoteip', ip);
  const verifyUrl = env?.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
  let res;
  let data = null;
  try {
    res = await fetch(verifyUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) data = await res.json();
  } catch (err) {
    console.error('[turnstile] siteverify error', err);
    throw new ApiError(403, 'turnstile_failed');
  }
  if (!res.ok || data?.success !== true) throw new ApiError(403, 'turnstile_failed');
  // A token solved on another site that reuses our sitekey must not be accepted here.
  const expectedHost = new URL(request.url).hostname;
  if (typeof data.hostname === 'string' && data.hostname && data.hostname.toLowerCase() !== expectedHost) {
    throw new ApiError(403, 'turnstile_failed');
  }
  if (typeof data.action === 'string' && data.action && data.action !== 'book') {
    throw new ApiError(403, 'turnstile_failed');
  }
}

export async function submit(db, request, handle, now, env, sender = null) {
  if (!validHandle(handle)) throw new ApiError(404, 'not_found');
  const turnstileSecret = typeof env?.TURNSTILE_SECRET_KEY === 'string' ? env.TURNSTILE_SECRET_KEY.trim() : '';
  if (!sender && request.headers.has('authorization')) {
    // With Turnstile on, a bad credential is an error; without it the header stays optional as before.
    sender = await authenticate(db, request).catch(async (error) => {
      if (!(error instanceof ApiError)) throw error;
      if (!turnstileSecret) return null;
      // Failed credentials still spend the anonymous per-IP budget, as before this change.
      await limit(db, now, [['request:' + rateIp(request), HOUR, 10]]);
      throw error;
    });
  }
  const bypassedTurnstile = Boolean(turnstileSecret && sender);
  // Registered PAs often share cloud egress IPs, so count them per account with a looser per-IP ceiling.
  await limit(db, now, sender
    ? [['request-pa:' + sender, HOUR, 10], ['request-pa-ip:' + rateIp(request), HOUR, 200]]
    : [['request:' + rateIp(request), HOUR, 10]]);
  const body = await bodyJson(request, turnstileSecret ? 8192 : 4096);
  if (turnstileSecret && !bypassedTurnstile) {
    await verifyTurnstile(turnstileSecret, body, request, env);
  }
  const { from, meeting, slot, note } = body;
  const name = plainText(from?.name, 60);
  const reply = plainText(from?.reply, 240);
  const agent = plainText(from?.agent, 60);
  const title = plainText(meeting?.title, 120);
  const place = plainText(meeting?.place, 240);
  const duration = meeting?.duration_min;
  const mode = meeting?.mode;
  if (!name || !reply || !agent || !title || !Number.isInteger(duration) || duration <= 0
      || !['offline', 'online'].includes(mode) || (meeting.place != null && typeof meeting.place !== 'string')
      || (typeof meeting.place === 'string' && meeting.place.trim().length > 240)) {
    throw new ApiError(400, 'bad_request');
  }
  const { start, end } = slotTimes(slot);
  const cleanNote = safeNote(note);
  const replyKey = reply.normalize('NFKC').toLowerCase().replace(/^(?:微信|邮箱|其他)\s*:\s*/, '').replace(/\s/g, '');
  if (!replyKey) throw new ApiError(400, 'bad_request');
  await limit(db, now, [['reply:' + await sha256Hex(replyKey), DAY, 3]]);
  if (!await sql(db, 'SELECT 1 FROM users WHERE handle = ?', handle).first()) throw new ApiError(404, 'not_found');
  await cleanRelay(db, now);

  const credential = token();
  const durationMs = duration * MINUTE;
  // One write checks both backlog and interval overlap, including concurrent submissions.
  const row = start >= now && end - start === durationMs && await sql(db, `
    INSERT INTO requests (handle, thread, from_name, from_reply, from_agent, title, duration_min, mode,
      place, slot_start, slot_end, note, status, status_token_hash, created_at, purge_at, booker_handle)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'pending', ?13, ?14, ?15, ?17
    WHERE EXISTS (
      SELECT 1 FROM slots WHERE handle = ?1 AND start <= ?10 AND end >= ?11 AND expires_at > ?14
    ) AND NOT EXISTS (
      SELECT 1 FROM requests WHERE handle = ?1
        AND ((status = 'pending' AND created_at > ?16) OR (status = 'confirmed' AND purge_at > ?14))
        AND slot_start < ?11 AND slot_end > ?10
    ) AND (
      SELECT count(*) FROM requests WHERE handle = ?1 AND status = 'pending' AND created_at > ?16
    ) < 20
    RETURNING id`, handle, crypto.randomUUID(), name, reply, agent, title, duration, mode, place,
  start, end, cleanNote, await sha256Hex(credential), now, now + HOLD + RETAIN, now - HOLD, sender).first();
  if (!row) {
    return relayJson({ error: 'slot_unavailable', alternatives: await suggestions(db, handle, now, start, durationMs) }, 409);
  }
  return relayJson({ id: row.id, status_token: credential, status: 'pending' }, 201);
}

// Versioned clients authenticate and summarize the inbox in one indexed read.
export async function inboxHead(db, request, now) {
  const hash = await bearerHash(request);
  const row = await sql(db, `SELECT u.handle, u.token_hash AS token_hash, count(r.id) AS pending_count, max(r.id) AS last_id
    FROM users u LEFT JOIN requests r ON r.handle = u.handle AND r.status = 'pending' AND r.created_at > ?2
    WHERE u.token_hash = ?1 GROUP BY u.handle`, hash, now - HOLD).first();
  if (!hashMatches(hash, row?.token_hash) || !row) throw new ApiError(401, 'unauthorized');
  await cleanRelay(db, now);
  if (!request.headers.has('X-HMU-Client')) {
    // Reserve a rolling 24-hour window in one statement, including under concurrent polls.
    const reminder = await sql(db, `INSERT INTO rate (key, window, count)
      SELECT ?1, ?2, 1 WHERE NOT EXISTS (SELECT 1 FROM rate WHERE key = ?1 AND window > ?3)
      RETURNING count`, 'nag:' + row.handle, now + DAY, now).first();
    if (reminder) throw new ApiError(426, 'client_outdated_see_update_txt');
  }
  return {
    pending_count: row.pending_count,
    last_id: row.last_id,
    client: { latest: LATEST_CLIENT, update: UPDATE_DOC },
  };
}

export function validId(value) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

export async function inbox(db, request, now, after, handle = null) {
  handle ??= await authenticate(db, request);
  if (after !== null && after !== '0' && !validId(after)) throw new ApiError(400, 'invalid_cursor');
  await cleanRelay(db, now);
  const { results } = await sql(db, `SELECT id, thread, from_name, from_reply, from_agent, title, duration_min,
      mode, place, slot_start, slot_end, note, created_at FROM requests
    WHERE handle = ? AND status = 'pending' AND created_at > ? AND id > ? ORDER BY id`,
  handle, now - HOLD, Number(after)).all();
  return { requests: results.map((row) => ({
    id: row.id,
    thread: row.thread,
    from: { name: row.from_name, reply: row.from_reply, agent: row.from_agent },
    meeting: { title: row.title, duration_min: row.duration_min, mode: row.mode, place: row.place },
    slot: formatSlot({ start: row.slot_start, end: row.slot_end }),
    note: row.note,
    status: 'pending',
    created_at: iso(row.created_at),
  })) };
}

export async function decide(db, request, id, now, handle = null) {
  handle ??= await authenticate(db, request);
  if (!validId(id)) throw new ApiError(404, 'not_found');
  const { decision, counter_slots, place, contact } = await bodyJson(request);
  if (!['confirmed', 'declined', 'counter'].includes(decision)
      || (place !== undefined && (typeof place !== 'string' || place.trim().length > 240))
      || (contact !== undefined && (decision !== 'confirmed' || !isObject(contact)))
      || (counter_slots !== undefined && (decision !== 'counter' || !Array.isArray(counter_slots) || counter_slots.length > 3))) {
    throw new ApiError(400, 'invalid_decision');
  }
  const counters = decision === 'counter' ? (counter_slots ?? []).map(slotTimes) : null;
  if (counters?.some(({ start, end }) => start < now || end > now + 14 * DAY)) {
    throw new ApiError(400, 'invalid_slot');
  }
  await cleanRelay(db, now);
  const row = await sql(db, `UPDATE requests SET status = ?1, counter_slots_json = ?2, place = COALESCE(?3, place),
      contact_json = ?4, decided_at = ?5, purge_at = ?6
    WHERE id = ?7 AND handle = ?8 AND status = 'pending' AND created_at > ?9
      AND (?1 <> 'confirmed' OR slot_start >= ?5)
    RETURNING status`, decision, counters && JSON.stringify(counters.map(formatSlot)), place === undefined ? null : plainText(place, 240),
  contact ? JSON.stringify(contact) : null, now, now + RETAIN, Number(id), handle, now - HOLD).first();
  if (row) return row;
  const found = await sql(db, 'SELECT 1 FROM requests WHERE id = ? AND handle = ?', Number(id), handle).first();
  throw found ? new ApiError(409, 'decision_conflict') : new ApiError(404, 'not_found');
}

export async function requestStatus(db, id, credential, now) {
  if (!validId(id) || !TOKEN_RE.test(credential ?? '')) throw new ApiError(404, 'not_found');
  const hash = await sha256Hex(credential);
  const row = await sql(db, `SELECT status, status_token_hash, created_at, purge_at, slot_start, slot_end,
      place, contact_json, counter_slots_json FROM requests WHERE id = ?`, Number(id)).first();
  const matched = hashMatches(hash, row?.status_token_hash);
  if (!row) throw new ApiError(404, 'not_found');
  if (row.purge_at <= now) {
    await sql(db, 'DELETE FROM requests WHERE id = ? AND purge_at <= ?', Number(id), now).run();
    throw new ApiError(404, 'not_found');
  }
  if (!matched) throw new ApiError(404, 'not_found');
  return bookingStatus(row, now);
}

export function bookingStatus(row, now) {
  const status = row.status === 'pending' && row.created_at <= now - HOLD ? 'expired' : row.status;
  if (status === 'confirmed') {
    return { status, slot: formatSlot({ start: row.slot_start, end: row.slot_end }), place: row.place, contact: JSON.parse(row.contact_json) };
  }
  if (status === 'counter') return { status, counter_slots: JSON.parse(row.counter_slots_json) };
  return { status };
}

export { ApiError, authenticate, bodyJson, iso, limit, sql, token };
