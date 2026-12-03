// node site/test/setup-code.mjs <local Pages URL> <disposable persistence dir> <local Pages URL without secret>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { npmBin } from './npm-bin.mjs';
import { validCode } from '../lib/setup-codes.js';
import { LATEST_CLIENT } from '../lib/relay.js';

const [base, state, missing] = process.argv.slice(2);
for (const url of [base, missing]) assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(url), '需要两个本地测试服务');
const hash = value => createHash('sha256').update(value).digest('hex');
function query(statement) {
  const file = join(state, randomUUID() + '.sql');
  writeFileSync(file, statement);
  try {
    const out = execFileSync(...npmBin('npx', ['--yes', 'wrangler@4.166.0', 'd1', 'execute', 'HMU_DB',
      '--local', '--persist-to', state, '--json', '--file', file]), { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
    return JSON.parse(out)[0].results;
  } finally { rmSync(file); }
}
async function post(path, body, token, site = base) {
  const response = await fetch(site + '/api/v1/' + path, { method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function account(site = base) {
  const handle = 'setup-' + randomUUID().slice(0, 8);
  const { status, data } = await post('register', { handle, name: '测试', tz: 'Asia/Shanghai' }, null, site);
  assert.equal(status, 201);
  return { handle, token: data.token };
}
const issue = (owner, kind = 'script') => post('setup-codes', { kind, label: '测试连接器' }, owner.token);
async function fresh(owner, kind) {
  const { status, data } = await issue(owner, kind);
  assert.equal(status, 201);
  assert.ok(validCode(data.code));
  return data.code;
}
const claim = code => post('claim', { code });
function invalid(result, status = 400) {
  assert.equal(result.status, status);
  assert.ok(JSON.stringify(result.data) === '{"error":"invalid_code"}', '错误只应含 invalid_code');
}

await test('鉴权、类型和三个并行有效码上限', async () => {
  const owner = await account();
  assert.equal((await post('setup-codes', { kind: 'script' })).status, 401);
  assert.equal((await issue(owner, 'unknown')).status, 400);
  const issued = await Promise.all(Array.from({ length: 5 }, () => issue(owner)));
  assert.deepEqual(issued.map(r => r.status).sort(), [201, 201, 201, 429, 429]);
  assert.equal(query("SELECT count FROM rate WHERE key='setup-issue:" + owner.handle + "'")[0].count, 3);
});
await test('密文暂存、单次兑换、令牌可读信箱', async () => {
  const owner = await account();
  const code = await fresh(owner);
  const select = "SELECT * FROM setup_codes WHERE code_hash='" + hash(code) + "'";
  const [before] = query(select);
  assert.ok(before && before.payload && !JSON.stringify(before).includes(code) && !JSON.stringify(before).includes(owner.token));
  assert.equal(before.expires_at - before.created_at, 900000);
  const result = await claim(code);
  assert.equal(result.status, 200);
  assert.ok(result.data.handle === owner.handle && result.data.token === owner.token && result.data.base === base);
  const head = await fetch(base + '/api/v1/inbox/head', { headers: { authorization: 'Bearer ' + result.data.token,
    'X-HMU-Client': LATEST_CLIENT } });
  assert.equal(head.status, 200);
  const [after] = query(select);
  assert.ok(after.used_at && after.payload === null);
  invalid(await claim(code));
});
await test('错误码统一：格式、不存在、过期和错误用途', async () => {
  const code = await fresh(await account());
  invalid(await claim('wrong'));
  invalid(await claim('hmu-2222-2222-2222-2222'));
  invalid(await post('claim', { code, kind: 'mcp' }));
  query("UPDATE setup_codes SET expires_at=0 WHERE code_hash='" + hash(code) + "'");
  invalid(await claim(code));
});
await test('并发兑换只成功一次', async () => {
  const code = await fresh(await account());
  const results = await Promise.all(Array.from({ length: 5 }, () => claim(code)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  results.filter(r => r.status !== 200).forEach(r => invalid(r));
});
await test('连接器可列九个工具，超过五把只报 invalid_code', async () => {
  const owner = await account();
  for (let i = 0; i < 5; i++) {
    const result = await claim(await fresh(owner, 'mcp'));
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data).sort(), ['connector_url', 'handle', 'name']);
    const url = new URL(result.data.connector_url);
    assert.equal(url.origin, base);
    const rpc = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }) });
    assert.equal((await rpc.json()).result.tools.length, 9);
  }
  invalid(await claim(await fresh(owner, 'mcp')), 409);
});
await test('每账户每小时十个码', async () => {
  const owner = await account();
  for (let i = 0; i < 10; i++) assert.equal((await claim(await fresh(owner))).status, 200);
  assert.equal((await issue(owner)).status, 429);
});
await test('每 IP 每小时三十次兑换尝试', async () => {
  query("DELETE FROM rate WHERE key LIKE 'setup-claim:%'");
  for (let i = 0; i < 30; i++) invalid(await claim('wrong'));
  invalid(await claim('wrong'), 429);
});
await test('缺密钥时 script 签发失败，MCP 仍可签发', async () => {
  const { token } = await account(missing);
  const result = await post('setup-codes', { kind: 'script' }, token, missing);
  assert.equal(result.status, 503);
  assert.ok(JSON.stringify(result.data) === '{"error":"service_unavailable"}');
  assert.equal((await post('setup-codes', { kind: 'mcp' }, token, missing)).status, 201);
});
