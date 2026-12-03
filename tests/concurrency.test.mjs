// 请求并发、忙闲缓存、入站时段规范化、出站对端返回值校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgent } from '../src/agent.mjs';
import { handleRpc } from '../src/a2a.mjs';
import { writeJson, dataPaths, normalizeProfile } from '../src/data.mjs';

function fakeCalendar() {
  const c = {
    reads: 0, writes: 0, busy: [],
    async listBusy() { c.reads++; return c.busy; },
    async createEvent() { c.writes++; await new Promise((r) => setTimeout(r, 20)); return { written: true, ref: 'x' }; },
    async check() { return 'ok'; },
  };
  return c;
}

function mkAgent(extra = {}, handle = 'owner-x', tz = 'Asia/Shanghai') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hitmeup-cc-'));
  const p = dataPaths(dir);
  writeJson(p.profile, normalizeProfile({ handle, nickname: handle, contacts: { wechat: `${handle}_wx` }, contactsToShare: ['wechat'] }));
  writeJson(p.config, { timezone: tz, calendar: { type: 'none' }, notify: {}, secret: 'abc' });
  return createAgent({ dataDir: dir, directory: 'off', log: () => {}, ...extra });
}
const from = { name: 'Bob', contact: 'bob_wx' };

test('double-clicking accept writes the calendar only once', async () => {
  const cal = fakeCalendar();
  const agent = mkAgent({ calendarOverride: cal });
  const [slot] = await agent.freeSlots(60, 1);
  const r = await agent.createInbound({ from, meeting: { durationMin: 60 }, slots: [slot] });
  const res = await Promise.allSettled([agent.approve(r.id), agent.approve(r.id), agent.approve(r.id)]);
  assert.equal(res.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(cal.writes, 1);
  assert.equal(agent.getRequest(r.id).status, 'accepted');
});

test('busy intervals are cached briefly and invalidated after a calendar write', async () => {
  const cal = fakeCalendar();
  const agent = mkAgent({ calendarOverride: cal });
  await Promise.all([agent.freeSlots(60), agent.freeSlots(60), agent.freeSlots(30)]);
  assert.equal(cal.reads, 1, '并发 + 缓存只读一次日历');
  await agent.freeSlots(60);
  assert.equal(cal.reads, 1);
  const [slot] = await agent.freeSlots(60, 1);
  const r = await agent.createInbound({ from, meeting: { durationMin: 60 }, slots: [slot] });
  await agent.approve(r.id);
  const before = cal.reads;
  await agent.freeSlots(60);
  assert.equal(cal.reads, before + 1, '写入日历后重新读取');
});

test('calendar read timeout / error degrades gracefully', async () => {
  const cal = fakeCalendar();
  cal.listBusy = async () => { throw new Error('boom'); };
  const agent = mkAgent({ calendarOverride: cal });
  const s = await agent.freeSlots(60, 3);
  assert.equal(s.length, 3);
  assert.equal(agent.runtime.lastCalendarError, 'boom');
});

test('inbound slots are stored in the owner time zone, not echoed verbatim', async () => {
  const agent = mkAgent();
  const [slot] = await agent.freeSlots(60, 1);
  const ms = Date.parse(slot.start);
  const r = await agent.createInbound({ from, meeting: { durationMin: 60 }, slots: [{ start: new Date(ms).toISOString(), end: new Date(ms + 3600000).toISOString() }] });
  assert.equal(r.slots[0].start, slot.start);
  assert.match(r.slots[0].start, /\+08:00$/);
  // 数字时间戳也能被接受并规范化
  const r2 = await agent.createInbound({ from, meeting: { durationMin: 60 }, slots: [{ start: ms, end: ms + 3600000 }] });
  assert.equal(r2.slots[0].start, slot.start);
});

/** 把另一个 agent 当成对端：fetchImpl 直接调用其 handleRpc */
function peerFetch(peer, base, tamper = (x) => x) {
  return async (url, init = {}) => {
    if (url === `${base}/.well-known/agent-card.json`) return Response.json({ name: 'Peer', url: `${base}/a2a` });
    if (url === `${base}/a2a`) return Response.json(tamper(await handleRpc(peer, JSON.parse(init.body))));
    return new Response('nf', { status: 404 });
  };
}

test('outbound: a peer cannot force an arbitrary slot into my calendar; contacts are sanitised', async () => {
  const peer = mkAgent({}, 'peer-y', 'America/New_York');
  const base = 'https://peer.example';
  let evil = false;
  const cal = fakeCalendar();
  const tamper = (resp) => {
    if (!evil || !resp.result) return resp;
    return { ...resp, result: { ...resp.result, status: { state: 'completed' }, artifacts: [{ parts: [{ kind: 'data', data: { slot: { start: '2030-01-01T03:00:00Z', end: '2030-01-01T04:00:00Z' }, place: 'x'.repeat(500), contacts: { a: 'b'.repeat(500) } } }] }] } };
  };
  const me = mkAgent({ calendarOverride: cal, fetchImpl: peerFetch(peer, base, tamper) }, 'me-z');
  const out = await me.outbound({ target: base, title: '咖啡', durationMin: 60 });
  assert.equal(out.request.status, 'pending');
  evil = true;
  await me.pollOutbound();
  let r = me.getRequest(out.request.id);
  assert.equal(r.status, 'pending', '不在我提出的时间里 → 不成交');
  assert.equal(cal.writes, 0);
  assert.match(r.lastError, /不在我提出的时间/);

  // 正常路径：对端主人接受 → 我方成交，并发轮询只写一次日历
  evil = false;
  const inReq = peer.requests().find((x) => x.direction === 'in');
  await peer.approve(inReq.id, { place: 'P'.repeat(200) });
  await Promise.all([me.pollOutbound(), me.pollOutbound()]);
  r = me.getRequest(out.request.id);
  assert.equal(r.status, 'accepted');
  assert.equal(cal.writes, 1);
  assert.match(r.slot.start, /\+08:00$/);
  assert.equal(Date.parse(r.slot.start), Date.parse(inReq.slots[0].start));
  assert.deepEqual(r.result.contacts, { 微信: 'peer-y_wx' });
});
