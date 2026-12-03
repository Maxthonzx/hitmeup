// ICS 只读适配器：Google 私密 iCal 地址 / iCloud 共享日历 / Outlook 发布链接。
import ical from 'node-ical';
import { googleAddLink } from './links.mjs';
import { fromWall, isValidTimezone } from '../tz.mjs';

const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

/**
 * 从 ICS 文本提取 [startMs,endMs] 内的忙碌区间（展开重复事件，处理 EXDATE 与单次改动）。
 * 忽略：全天事件、TRANSPARENT（显示为空闲）、已取消。
 */
export function busyFromICS(text, startMs, endMs) {
  return busyFromParsed(ical.sync.parseICS(text), startMs, endMs);
}

/** 同上，但接收已解析的 node-ical 数据（适配器缓存解析结果，避免每次都重新解析整份日历） */
export function busyFromParsed(data, startMs, endMs) {
  const out = [];
  for (const ev of Object.values(data)) {
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    if (ev.datetype === 'date' || ev.start.dateOnly) continue;
    if (String(ev.transparency || '').toUpperCase() === 'TRANSPARENT') continue;
    if (String(ev.status || '').toUpperCase() === 'CANCELLED') continue;
    const s0 = new Date(ev.start).getTime();
    const dur = ev.end ? new Date(ev.end).getTime() - s0 : 0;
    const push = (s, d) => { if (s < endMs && s + Math.max(d, 1) > startMs) out.push({ start: new Date(s).toISOString(), end: new Date(s + Math.max(d, 60000)).toISOString() }); };
    if (ev.rrule) {
      // rrule 带 tzid 时会叠加宿主本地时区偏移；去掉 tzid 按纯 UTC 展开浮动墙上时间，再按 TZID 还原成真实时刻（夏令时正确）
      const tzName = ev.rrule.origOptions?.tzid || ev.start.tz;
      const wallTz = tzName && isValidTimezone(tzName) && !/^(etc\/)?(utc|gmt)$/i.test(tzName) ? tzName : null;
      const opts = ev.rrule.origOptions ? { ...ev.rrule.origOptions, tzid: undefined } : null;
      const untilMs = wallTz && opts?.until ? opts.until.getTime() : null;
      if (untilMs !== null) opts.until = new Date(untilMs + 86400000);
      const rule = opts ? new ev.rrule.constructor(opts) : ev.rrule;
      const toInstant = (d) => (wallTz ? fromWall(d.toISOString().slice(0, 10), d.toISOString().slice(11, 16), wallTz) + d.getUTCSeconds() * 1000 : d.getTime());
      const exMs = new Set(Object.values(ev.exdate || {}).map((d) => new Date(d).getTime()));
      const occ = rule.between(new Date(startMs - dur - 2 * 86400000), new Date(endMs + 2 * 86400000), true);
      for (const d of occ) {
        const inst = toInstant(d);
        if (untilMs !== null && inst > untilMs) continue;
        const ov = ev.recurrences?.[dayKey(inst)];
        if (ov?.start) {
          const os = new Date(ov.start).getTime();
          push(os, ov.end ? new Date(ov.end).getTime() - os : dur);
          continue;
        }
        if (exMs.has(inst)) continue;
        push(inst, dur);
      }
    } else {
      push(s0, dur);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function normalizeIcsUrl(u) { return String(u || '').trim().replace(/^webcals?:\/\//i, 'https://'); }

const MAX_ICS_BYTES = 20 * 1024 * 1024;

export function createIcsCalendar({ url, cacheMs = 5 * 60 * 1000, staleMs = 6 * 3600 * 1000, fetchImpl = fetch, nowFn = Date.now, log = () => {} }) {
  let cache = null;     // { at, text, data }
  let inflight = null;  // 并发请求共用一次下载
  async function download() {
    const res = await fetchImpl(normalizeIcsUrl(url), { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Hit Me Up/0.1' } });
    if (!res.ok) throw new Error(`ICS 下载失败: HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_ICS_BYTES) throw new Error('ICS 日历文件过大');
    if (!text.includes('BEGIN:VCALENDAR')) throw new Error('该链接返回的不是 iCal 日历');
    const data = ical.sync.parseICS(text);
    cache = { at: nowFn(), text, data };
    return cache;
  }
  async function load() {
    if (cache && nowFn() - cache.at < cacheMs) return cache;
    if (!inflight) inflight = download().finally(() => { inflight = null; });
    try { return await inflight; } catch (e) {
      // 下载失败时，短时间内沿用上一次的日历，比“当作全空闲”更不容易撞期
      if (cache && nowFn() - cache.at < staleMs) { log(`[日历] ICS 刷新失败，沿用 ${Math.round((nowFn() - cache.at) / 60000)} 分钟前的数据：${e.message}`); return cache; }
      throw e;
    }
  }
  return {
    type: 'ics',
    async listBusy(startISO, endISO) { return busyFromParsed((await load()).data, Date.parse(startISO), Date.parse(endISO)); },
    async createEvent(ev) { return { written: false, addLinks: { google: googleAddLink(ev) } }; },
    async check() { const t = (await load()).text; return `已读取日历（${(t.match(/BEGIN:VEVENT/g) || []).length} 个事件）`; },
  };
}
