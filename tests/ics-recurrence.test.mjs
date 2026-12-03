// 重复日程展开的回归测试：跨夏令时、UNTIL、Windows 时区名、单次改动（RECURRENCE-ID），且结果不随宿主机时区变化。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { busyFromICS, createIcsCalendar } from '../src/calendar/ics.mjs';

const cal = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');
const weekly = (tzid, rrule, extra = []) => [
  'BEGIN:VEVENT', 'UID:w-1', 'DTSTAMP:20260101T000000Z',
  `DTSTART;TZID=${tzid}:20261019T190000`, `DTEND;TZID=${tzid}:20261019T203000`,
  `RRULE:${rrule}`, ...extra, 'SUMMARY:Weekly', 'END:VEVENT',
];
const win = [Date.parse('2026-10-01T00:00:00Z'), Date.parse('2026-12-01T00:00:00Z')];
const starts = (b) => b.map((x) => x.start.slice(0, 16));

test('weekly event crossing the US DST end keeps 19:00 local (EDT -> EST)', () => {
  const b = busyFromICS(cal(weekly('America/New_York', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4')), ...win);
  // 10/19、10/26 为 EDT(-4) → 23:00Z；11/2 起 EST(-5) → 次日 00:00Z
  assert.deepEqual(starts(b), ['2026-10-19T23:00', '2026-10-26T23:00', '2026-11-03T00:00', '2026-11-10T00:00']);
  assert.ok(b.every((x) => Date.parse(x.end) - Date.parse(x.start) === 90 * 60000));
});

test('UNTIL (UTC) is honoured against the real instant', () => {
  // UNTIL=11/02 23:59:59Z = 纽约 11/02 18:59:59，11/02 19:00 那次不应出现
  const b = busyFromICS(cal(weekly('America/New_York', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20261102T235959Z')), ...win);
  assert.deepEqual(starts(b), ['2026-10-19T23:00', '2026-10-26T23:00']);
});

test('Windows TZID name (Outlook) maps to the IANA zone', () => {
  const b = busyFromICS(cal(weekly('Eastern Standard Time', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4')), ...win);
  assert.deepEqual(starts(b), ['2026-10-19T23:00', '2026-10-26T23:00', '2026-11-03T00:00', '2026-11-10T00:00']);
});

test('RECURRENCE-ID override moves a single occurrence; EXDATE across DST removes one', () => {
  const text = cal(
    weekly('America/New_York', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4', ['EXDATE;TZID=America/New_York:20261109T190000']),
    ['BEGIN:VEVENT', 'UID:w-1', 'DTSTAMP:20260101T000000Z', 'RECURRENCE-ID;TZID=America/New_York:20261026T190000',
      'DTSTART;TZID=America/New_York:20261027T100000', 'DTEND;TZID=America/New_York:20261027T110000', 'SUMMARY:Moved', 'END:VEVENT'],
  );
  const b = busyFromICS(text, ...win);
  assert.deepEqual(starts(b), ['2026-10-19T23:00', '2026-10-27T14:00', '2026-11-03T00:00']);
});

test('expansion is independent of the host machine time zone', () => {
  const here = fileURLToPath(new URL('../src/calendar/ics.mjs', import.meta.url));
  const script = `
    import { busyFromICS } from ${JSON.stringify('file://' + here)};
    import fs from 'node:fs';
    const t = fs.readFileSync(0, 'utf8');
    process.stdout.write(JSON.stringify(busyFromICS(t, ${win[0]}, ${win[1]})));`;
  const text = cal(weekly('America/New_York', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'), weekly('Europe/Berlin', 'FREQ=DAILY;COUNT=3').map((l) => l.replace('UID:w-1', 'UID:w-2')));
  const outs = ['UTC', 'Asia/Shanghai', 'America/Los_Angeles', 'Australia/Sydney', 'Pacific/Kiritimati'].map((TZ) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { input: text, env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  });
  for (const o of outs) assert.equal(o, outs[0]);
  // 柏林 10/19-10/21 19:00 CEST(+2) → 17:00Z
  assert.ok(JSON.parse(outs[0]).some((x) => x.start.startsWith('2026-10-19T17:00')));
});

test('ICS adapter: caches parsed calendar, dedupes concurrent downloads, serves stale on failure', async () => {
  let now = 1_000_000, calls = 0, fail = false;
  const body = cal(weekly('America/New_York', 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'));
  const fetchImpl = async () => { calls++; await new Promise((r) => setTimeout(r, 5)); if (fail) throw new Error('offline'); return new Response(body); };
  const c = createIcsCalendar({ url: 'webcal://example.test/x.ics', fetchImpl, nowFn: () => now, cacheMs: 1000, staleMs: 10_000 });
  const range = [new Date(win[0]).toISOString(), new Date(win[1]).toISOString()];
  const [a, b] = await Promise.all([c.listBusy(...range), c.listBusy(...range)]);
  assert.equal(calls, 1, '并发请求只下载一次');
  assert.equal(a.length, 4); assert.deepEqual(a, b);
  await c.listBusy(...range); assert.equal(calls, 1, 'TTL 内命中缓存');
  now += 2000; fail = true;
  assert.equal((await c.listBusy(...range)).length, 4, '刷新失败时沿用旧数据');
  assert.equal(calls, 2);
  now += 20_000;
  await assert.rejects(() => c.listBusy(...range), /offline/);
});
