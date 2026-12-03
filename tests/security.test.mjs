// 安全与健壮性回归：管理端 Host/Origin、常量时间比较、文件权限、可约时间夹值、隧道地址解析、飞书 Windows 参数、A2A 对端校验。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createAgent } from '../src/agent.mjs';
import { createAdminServer } from '../src/admin-server.mjs';
import { writeJson, dataPaths, normalizeProfile } from '../src/data.mjs';
import { safeEqual, readResponseText } from '../src/http.mjs';
import { generateSlots, normalizeAvailability } from '../src/slots.mjs';
import { extractTunnelUrl, startTunnel } from '../src/tunnel.mjs';
import { winQuoteArg } from '../src/calendar/feishu.mjs';
import { fetchAgentCard, handleRpc } from '../src/a2a.mjs';

function mkAgent(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hitmeup-sec-'));
  const p = dataPaths(dir);
  writeJson(p.profile, normalizeProfile({ handle: 'owner-x', nickname: 'Owner', contacts: { wechat: 'owner_wx', phone: '123' }, contactsToShare: ['wechat'] }));
  writeJson(p.config, { timezone: 'Asia/Shanghai', calendar: { type: 'none' }, notify: {}, secret: 'abc' });
  return { agent: createAgent({ dataDir: dir, directory: 'off', log: () => {}, ...extra }), dir };
}

function req(port, { method = 'GET', path: p = '/api/state', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => resolve({ status: res.statusCode, text: t }));
    });
    r.on('error', () => resolve({ status: 0 }));
    if (body) r.write(body);
    r.end();
  });
}

test('admin server: Host / Origin / Sec-Fetch-Site / admin header checks', async () => {
  const { agent } = mkAgent();
  const srv0 = createAdminServer(agent, { port: 0, log: () => {} });
  await new Promise((r) => srv0.listen(0, '127.0.0.1', r));
  const port = srv0.address().port;
  srv0.close();
  const srv = createAdminServer(agent, { port, log: () => {} });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  try {
    assert.equal((await req(port)).status, 200);
    const st = JSON.parse((await req(port)).text);
    assert.equal(st.config.secret, undefined, 'state 不含 secret');
    assert.equal((await req(port, { headers: { host: `evil.example:${port}` } })).status, 403, 'DNS rebinding');
    assert.equal((await req(port, { headers: { origin: 'https://evil.example' } })).status, 403, '跨站 GET 也拒绝');
    assert.equal((await req(port, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await req(port, { path: '/', headers: { 'sec-fetch-site': 'cross-site' } })).status, 200, '后台首页可从别处点链接打开');
    const put = (headers) => req(port, { method: 'PUT', path: '/api/config', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await put({})).status, 403, '缺少管理头');
    assert.equal((await put({ 'x-hitmeup-admin': '1', origin: 'null' })).status, 403, 'Origin: null 应 403 而不是 500');
    assert.equal((await put({ 'x-hitmeup-admin': '1', origin: '%%%' })).status, 403);
    assert.equal((await put({ 'x-hitmeup-admin': '1', origin: `http://127.0.0.1:${port + 1}` })).status, 403, '同主机其他端口（如公开端口）不行');
    assert.equal((await put({ 'x-hitmeup-admin': '1', origin: `http://localhost:${port}` })).status, 200);
  } finally { srv.close(); srv.closeAllConnections?.(); }
});

test('safeEqual', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), false);
  assert.equal(safeEqual(undefined, undefined), false);
});

test('data files are written atomically with mode 600', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hitmeup-perm-'));
  const f = path.join(dir, 'config.json');
  fs.writeFileSync(f, '{}', { mode: 0o644 });
  writeJson(f, { secret: 'x' });
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['config.json'], '不残留临时文件');
});

test('availability is clamped; bad busy entries do not break slot generation', () => {
  const a = normalizeAvailability({ horizonDays: 1e9, bufferMin: -5, minNoticeHours: 'x' });
  assert.equal(a.horizonDays, 90);
  assert.equal(a.bufferMin, 0);
  assert.equal(a.minNoticeHours, 12);
  const now = Date.parse('2026-11-23T00:00:00Z');
  const slots = generateSlots({
    availability: { horizonDays: 1e9, weekly: { mon: [['19:00', '22:00'], 'bad', ['x', 'y']], tue: 'nope' } },
    busy: [{ start: 'garbage', end: null }, null, { start: '2026-11-30T11:00:00Z', end: '2026-11-30T12:00:00Z' }],
    durationMin: 60, tz: 'Asia/Shanghai', nowMs: now,
  });
  assert.ok(slots.length > 0 && slots.length < 13 * 7 * 2, '最多 90 天');
  assert.ok(!slots.some((s) => s.start === '2026-11-30T19:00:00+08:00'), '有效的忙碌条目仍生效');
});

test('tunnel URL parsing ignores api.trycloudflare.com and dedupes repeats', async () => {
  assert.equal(extractTunnelUrl('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF'), null);
  assert.equal(extractTunnelUrl('|  https://Brave-Fox-12.trycloudflare.com  |'), 'https://brave-fox-12.trycloudflare.com');
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.killed = true; };
  const seen = [];
  const t = startTunnel({ bin: 'x', port: 1, log: () => {}, spawnImpl: () => child, onUrl: (u) => seen.push(u) });
  child.stderr.emit('data', 'ERR https://api.trycloudflare.com/tunnel\n');
  child.stderr.emit('data', 'INF |  https://abc-def.trycloud');
  child.stderr.emit('data', 'flare.com  |\n');
  child.stderr.emit('data', 'INF again https://abc-def.trycloudflare.com\n');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, ['https://abc-def.trycloudflare.com']);
  t.stop();
  assert.equal(child.killed, true);
});

test('feishu Windows argument quoting cannot break out of quotes', () => {
  const q = winQuoteArg('咖啡" & calc & "%PATH%!x!\r\nnext\\');
  assert.equal((q.match(/"/g) || []).length, 2);
  assert.ok(!q.includes('%') && !q.includes('!') && !/[\r\n]/.test(q));
  assert.ok(!q.slice(0, -1).endsWith('\\'));
});

test('fetchAgentCard rejects cross-origin A2A url and oversized bodies', async () => {
  const mk = (obj) => async () => new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => fetchAgentCard('https://peer.example/.well-known/agent-card.json', mk({ name: 'x', url: 'http://127.0.0.1:7790/api/requests/x/accept' })), /不一致/);
  await assert.rejects(() => fetchAgentCard('https://peer.example/.well-known/agent-card.json', mk({ name: 'x', url: 'file:///etc/passwd' })), /不一致|不合法/);
  const ok = await fetchAgentCard('https://peer.example/.well-known/agent-card.json', mk({ name: 'x', url: 'https://peer.example/a2a' }));
  assert.equal(ok.url, 'https://peer.example/a2a');
  await assert.rejects(() => readResponseText(new Response('x'.repeat(2000)), 1000), /过大/);
});

test('A2A handles malformed parts without crashing; tasks/get needs exact token', async () => {
  const { agent } = mkAgent();
  const r = await handleRpc(agent, { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { parts: [null, 5, { kind: 'data', data: { type: 'get-profile' } }] } } });
  assert.equal(r.result.status.state, 'completed');
  const r2 = await handleRpc(agent, { jsonrpc: '2.0', id: 2, method: 'message/send', params: { message: { parts: 'x' } } });
  assert.equal(r2.error.code, -32602);
  const [slot] = await agent.freeSlots(60, 1);
  const q = await agent.createInbound({ from: { name: 'B', contact: 'b' }, meeting: {}, slots: [slot] });
  assert.equal((await handleRpc(agent, { jsonrpc: '2.0', id: 3, method: 'tasks/get', params: { id: `${q.id}_` } })).error.code, -32001);
  assert.equal((await handleRpc(agent, { jsonrpc: '2.0', id: 4, method: 'tasks/get', params: { id: `${q.id}_${q.token.slice(0, -1)}` } })).error.code, -32001);
  assert.equal((await handleRpc(agent, { jsonrpc: '2.0', id: 5, method: 'tasks/get', params: { id: `${q.id}_${q.token}` } })).result.status.state, 'input-required');
});
