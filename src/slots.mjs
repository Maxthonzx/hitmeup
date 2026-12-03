// 可约时间生成（纯函数）：每周可约时段 + 忙闲 + 缓冲 + 提前量 + 每日上限。
import { MIN, fromWall, dateStr, addDays, weekdayOf, WEEKDAY_KEYS, toISO, parseTime } from './tz.mjs';

export const DEFAULT_AVAILABILITY = {
  weekly: {
    mon: [['19:00', '22:00']], tue: [['19:00', '22:00']], wed: [['19:00', '22:00']],
    thu: [['19:00', '22:00']], fri: [['19:00', '22:00']],
    sat: [['10:00', '21:00']], sun: [['10:00', '21:00']],
  },
  bufferMin: 30, minNoticeHours: 12, maxMeetupsPerDay: 2, horizonDays: 14, defaultDurationMin: 60,
};

const overlap = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
const clampNum = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d; };

/** 规范化可约时间配置：数值夹到合理范围（config.json 可能被手改；horizonDays 过大会让公开 /api/slots 变成 CPU 炸弹） */
export function normalizeAvailability(availability = {}) {
  const a = { ...DEFAULT_AVAILABILITY, ...(availability || {}) };
  const D = DEFAULT_AVAILABILITY;
  return {
    ...a,
    weekly: a.weekly && typeof a.weekly === 'object' ? a.weekly : D.weekly,
    bufferMin: clampNum(a.bufferMin, 0, 24 * 60, D.bufferMin),
    minNoticeHours: clampNum(a.minNoticeHours, 0, 24 * 60, D.minNoticeHours),
    maxMeetupsPerDay: clampNum(a.maxMeetupsPerDay, 0, 50, D.maxMeetupsPerDay),
    horizonDays: Math.floor(clampNum(a.horizonDays, 0, 90, D.horizonDays)),
    defaultDurationMin: clampNum(a.defaultDurationMin, 15, 480, D.defaultDurationMin),
  };
}
export const slotKey = (s) => `${parseTime(s.start)}-${parseTime(s.end)}`;
export const stripSlot = (s) => ({ start: s.start, end: s.end });

/**
 * @param {object} o
 * @param {object} o.availability  见 DEFAULT_AVAILABILITY
 * @param {Array}  o.busy          [{start,end}]（ISO/毫秒）
 * @param {Array}  [o.meetups]     已确认的约我 · 见面 [{start,end}]（用于每日上限）
 * @param {number} o.durationMin
 * @param {string} o.tz
 * @param {number} o.nowMs
 * @returns {Array<{start,end,startMs,endMs,day}>} 按时间升序
 */
export function generateSlots({ availability, busy = [], meetups = [], durationMin, tz, nowMs = Date.now(), stepMin = 30 }) {
  const a = normalizeAvailability(availability);
  const dur = durationMin * MIN, buf = a.bufferMin * MIN;
  if (!(dur > 0)) return [];
  stepMin = clampNum(stepMin, 5, 240, 30);
  const earliest = nowMs + a.minNoticeHours * 60 * MIN;
  const safe = (v) => { try { const n = parseTime(v, tz); return Number.isFinite(n) ? n : null; } catch { return null; } };
  // 无法解析的忙碌条目直接丢弃（不能让一条坏数据把整个可约时间接口打成 500）
  const busyMs = (busy || []).map((b) => ({ s: safe(b?.start), e: safe(b?.end) })).filter((b) => b.s !== null && b.e !== null && b.e > b.s);
  const meetMs = (meetups || []).map((b) => safe(b?.start)).filter((m) => m !== null);
  const out = [];
  const today = dateStr(nowMs, tz);
  for (let i = 0; i <= a.horizonDays; i++) {
    const ds = addDays(today, i);
    const raw = a.weekly?.[WEEKDAY_KEYS[weekdayOf(ds)]];
    const ranges = (Array.isArray(raw) ? raw : []).filter((r) => Array.isArray(r) && /^\d{1,2}:\d{2}$/.test(r[0]) && /^\d{1,2}:\d{2}$/.test(r[1]));
    if (!ranges.length) continue;
    const dayStart = fromWall(ds, '00:00', tz), dayEnd = fromWall(addDays(ds, 1), '00:00', tz);
    if (meetMs.filter((m) => m >= dayStart && m < dayEnd).length >= a.maxMeetupsPerDay) continue;
    for (const [from, to] of ranges) {
      const wStart = fromWall(ds, from, tz);
      const wEnd = to === '24:00' ? dayEnd : fromWall(ds, to, tz);
      for (let t = wStart; t + dur <= wEnd; t += stepMin * MIN) {
        const s = t, e = t + dur;
        if (s < earliest) continue;
        if (busyMs.some((b) => overlap(s, e, b.s - buf, b.e + buf))) continue;
        out.push({ start: toISO(s, tz), end: toISO(e, tz), startMs: s, endMs: e, day: ds });
      }
    }
  }
  return out;
}

/** 挑 n 个“最好”的：跨天轮流取；每天最多 perDay 个且互不重叠 */
export function pickBest(slots, n = 12, { perDay = 3 } = {}) {
  const byDay = new Map();
  for (const s of slots) { if (!byDay.has(s.day)) byDay.set(s.day, []); byDay.get(s.day).push(s); }
  const picks = [];
  for (const list of byDay.values()) {
    const chosen = [];
    for (const s of list) {
      if (chosen.length >= perDay) break;
      if (chosen.every((c) => !overlap(s.startMs, s.endMs, c.startMs, c.endMs))) chosen.push(s);
    }
    picks.push(chosen);
  }
  const out = [];
  for (let r = 0; out.length < n && r < perDay; r++) {
    for (const c of picks) if (c[r] && out.length < n) out.push(c[r]);
  }
  return out.sort((x, y) => x.startMs - y.startMs);
}

/** 求交：proposed 中完全落在某个空闲时段内的项 */
export function intersectSlots(proposed, free) {
  const f = free.map((s) => ({ s: parseTime(s.start), e: parseTime(s.end) }));
  const out = [];
  for (const p of proposed || []) {
    let ps, pe;
    try { ps = parseTime(p.start); pe = parseTime(p.end); } catch { continue; }
    if (!(pe > ps)) continue;
    if (f.some((x) => ps >= x.s && pe <= x.e)) out.push({ start: p.start, end: p.end });
  }
  return out;
}
