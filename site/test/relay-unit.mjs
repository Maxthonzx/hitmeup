// Pure unit tests for site/lib/relay.js helpers. Run after root npm ci: `node --test site/test/relay-unit.mjs`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import jsQR from 'jsqr';
import { onRequest } from '../functions/u/[[path]].js';
import { encodeQr, renderQrSvg } from '../lib/qr.js';
import { cleanCard, cleanRelay, LATEST_CLIENT, rateIp } from '../lib/relay.js';

test('relay 发布版本与可下载的客户端一致', async () => {
  const script = await readFile(new URL('../public/hmu.mjs', import.meta.url), 'utf8');
  assert.equal(/^const CLIENT_VERSION = '(\d{4}\.\d{2}\.\d{2})';$/m.exec(script)?.[1], LATEST_CLIENT);
});

const withIp = (ip) => new Request('https://example.test/', ip === null ? {} : { headers: { 'cf-connecting-ip': ip } });

test('rateIp：IPv4 原样，IPv6 归并到 /64 防止轮换地址绕过限流', () => {
  assert.equal(rateIp(withIp('203.0.113.7')), '203.0.113.7');
  assert.equal(rateIp(withIp('::ffff:203.0.113.7')), '203.0.113.7');
  assert.equal(rateIp(withIp(null)), 'unknown');
  const a = rateIp(withIp('2001:db8:abcd:12::1'));
  const b = rateIp(withIp('2001:0DB8:abcd:0012:ffff:eeee:dddd:cccc'));
  assert.equal(a, '2001:db8:abcd:12::/64');
  assert.equal(a, b);
  assert.notEqual(a, rateIp(withIp('2001:db8:abcd:13::1')));
  assert.equal(rateIp(withIp('::1')), '0:0:0:0::/64');
  assert.equal(rateIp(withIp('fe80::1::2')), 'fe80::1::2', '无法解析的地址按原值计数');
});

test('cleanCard：去掉双向控制字符与 C1 控制字符，保留普通文本与 emoji', () => {
  const card = cleanCard({
    nickname: '\u202e小明\u2066', city: '上\u0085海', tagline: 'a\u200fb', tags: ['\u202a标签'],
    bio: '第一行\n\u202e第二行', offers: ['\u2067咨询'], avatar: '👨‍👩‍👧',
  });
  assert.equal(card.nickname, '小明');
  assert.equal(card.city, '上海');
  assert.equal(card.tagline, 'ab');
  assert.deepEqual(card.tags, ['标签']);
  assert.equal(card.bio, '第一行\n第二行');
  assert.deepEqual(card.offers, ['咨询']);
  assert.equal(card.avatar, '👨‍👩‍👧', 'ZWJ emoji 不应被破坏');
});

test('cleanRelay：每个实例 5 分钟内最多清理一次，失败后下次重试且不抛错', async () => {
  let batches = 0;
  let fail = false;
  const db = {
    prepare: () => ({ bind: () => ({}) }),
    batch: async () => { batches++; if (fail) throw new Error('boom'); return []; },
  };
  const base = 10_000_000_000_000;
  await cleanRelay(db, base, { force: true });
  assert.equal(batches, 1);
  await cleanRelay(db, base + 60_000);
  assert.equal(batches, 1, '间隔内跳过');
  await cleanRelay(db, base + 5 * 60_000);
  assert.equal(batches, 2, '到期再清理');
  fail = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    await cleanRelay(db, base + 10 * 60_000);
  } finally {
    console.error = originalError;
  }
  assert.equal(batches, 3);
  fail = false;
  await cleanRelay(db, base + 10 * 60_000 + 1);
  assert.equal(batches, 4, '失败后不进入冷却');
});

test('静态资源版本号与文件内容哈希一致（防止浏览器拿到旧脚本 / 样式）', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { RELAY_JS_VERSION } = await import('../lib/relay-page.js');
  const root = new URL('../public/', import.meta.url);
  const hashOf = async (path) => createHash('sha256').update(await readFile(new URL(path, root))).digest('hex').slice(0, 10);
  assert.equal(RELAY_JS_VERSION, await hashOf('assets/relay.js'), '修改 relay.js 后请同步更新 relay-page.js 的 RELAY_JS_VERSION');
  for (const file of (await readdir(root)).filter((name) => name.endsWith('.html'))) {
    const html = await readFile(new URL(file, root), 'utf8');
    for (const [, asset, version] of html.matchAll(/["'](\/assets\/[\w.-]+)\?v=([0-9a-f]+)["']/g)) {
      assert.equal(version, await hashOf(asset.slice(1)), `${file} 引用的 ${asset} 版本号过期`);
    }
  }
});

test('QR 编码器生成带静区的矢量 SVG', () => {
  const url = 'https://hitmeup-agent.pages.dev/u/lily-sh';
  const qr = encodeQr(url);
  assert.equal(qr.version, 3);
  assert.equal(qr.size, 29);
  // 左上角 7x7 定位符外框全为 1，暗模块 (size-8, 8) 为 1
  for (let i = 0; i < 7; i++) {
    assert.equal(qr.modules[i], 1);
    assert.equal(qr.modules[6 * qr.size + i], 1);
  }
  assert.equal(qr.modules[(qr.size - 8) * qr.size + 8], 1);

  const svg = renderQrSvg(url, { label: '测试二维码' });
  assert.match(svg, /^<svg class="qr-svg"[^>]+viewBox="0 0 37 37"/);
  assert.ok(svg.includes('<rect width="37" height="37" fill="#FFFFFF"/>'));
  assert.ok(svg.includes('aria-label="测试二维码"'));
  assert.throws(() => encodeQr('x'.repeat(220)), RangeError);
});

// 从 SVG 的矩形路径生成像素，再交给独立解码器。
function decodeQrSvg(svg) {
  const [, size] = svg.match(/viewBox="0 0 (\d+) \d+"/);
  const scale = 6;
  const width = Number(size) * scale;
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, run] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+Z/g)) {
    for (let row = Number(y) * scale; row < (Number(y) + 1) * scale; row++) {
      for (let col = Number(x) * scale; col < (Number(x) + Number(run)) * scale; col++) {
        const offset = (row * width + col) * 4;
        rgba.fill(0, offset, offset + 3);
      }
    }
  }
  return jsQR(rgba, width, width, { inversionAttempts: 'dontInvert' })?.data;
}

test('独立解码器可还原名片二维码中的链接', () => {
  for (const url of [
    'https://hitmeup-agent.pages.dev/u/lily-sh',
    'https://beta.hitmeup-agent.pages.dev/u/lily-sh',
    'https://beta.hitmeup-agent.pages.dev/u/' + 'a'.repeat(30),
    'http://127.0.0.1:8788/u/lily-sh',
  ]) {
    assert.equal(decodeQrSvg(renderQrSvg(url)), url);
  }
});

test('名片路由使用当前域名，复制链接和二维码一致', async () => {
  const handle = 'a'.repeat(30);
  const env = {
    HMU_DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            name: 'Lily<script>', tz: 'Asia/Shanghai', card_json: '{"theme":"warm","city":"上海"}',
            slots_updated_at: null, slots_expires_at: null,
          }),
        }),
      }),
    },
  };
  for (const [origin, shareOrigin] of [
    ['https://beta.hitmeup-agent.pages.dev', 'https://beta.hitmeup-agent.pages.dev'],
    ['https://hitmeup-agent.pages.dev', 'https://hitmeup-agent.pages.dev'],
    ['http://cards.example.test', 'https://cards.example.test'],
    ['http://127.0.0.1:8788', 'http://127.0.0.1:8788'],
  ]) {
    const expectedUrl = `${shareOrigin}/u/${handle}`;
    const request = new Request(`${origin}/u/${handle}?from=share`);
    const res = await onRequest({ request, params: { path: [handle] }, env });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('id="copy-card-link"'));
    assert.ok(html.includes(`data-url="${expectedUrl}"`));
    assert.ok(!html.includes('Lily<script>'));
    const [svg] = html.match(/<svg class="qr-svg"[\s\S]+?<\/svg>/);
    assert.equal(decodeQrSvg(svg), expectedUrl);
  }
});

test('连接器身份只用 SHA-256 查表并比较完整定长哈希', async () => {
  const { createHash } = await import('node:crypto');
  const { connectorIdentity } = await import('../lib/mcp-keys.js');
  const key = 'hmu_' + 'a'.repeat(64);
  const expected = createHash('sha256').update(key).digest('hex');
  let stored = expected;
  const db = { prepare: () => ({ bind: hash => {
    assert.equal(hash, expected);
    return { first: () => ({ handle: 'lily', key_hash: stored }) };
  } }) };
  assert.equal((await connectorIdentity(db, key)).handle, 'lily');
  for (const at of [0, 63]) {
    stored = expected.slice(0, at) + (expected[at] === '0' ? '1' : '0') + expected.slice(at + 1);
    await assert.rejects(connectorIdentity(db, key), /unauthorized/);
  }
});

test('MCP 协商两个支持的版本，其余返回默认版本', async () => {
  const { protocolVersion } = await import('../lib/mcp.js');
  assert.equal(protocolVersion('2025-03-26'), '2025-03-26');
  for (const version of [undefined, '2025-06-18', 'unknown']) assert.equal(protocolVersion(version), '2025-06-18');
});

test('MCP 提供九个工具，whoami 需要密钥且不接受参数', async () => {
  const { tools, isPublic, validInput } = await import('../lib/mcp-tools.js');
  assert.equal(tools.length, 9);
  assert.deepEqual(tools.filter(t => isPublic(t.name)).map(t => t.name), ['view_card', 'how_to_connect']);
  const whoami = tools.find(t => t.name === 'whoami');
  assert.ok(whoami);
  assert.equal(validInput(whoami.inputSchema, {}), true);
  assert.equal(validInput(whoami.inputSchema, { handle: 'lily' }), false);
});

test('开通码的字符集、长度与格式', async () => {
  const { newCode, validCode } = await import('../lib/setup-codes.js');
  const codes = Array.from({ length: 100 }, newCode);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.every(code => validCode(code) && /^hmu(?:-[2-9a-km-np-z]{4}){4}$/.test(code)));
  for (const value of [null, {}, codes[0] + '\n', codes[0].toUpperCase(), codes[0].slice(1),
    ...['0', '1', 'l', 'o'].map(c => codes[0].slice(0, -1) + c)]) assert.equal(validCode(value), false);
});

test('AES-GCM 使用随机 IV 并验证密文和关联账户', async () => {
  const { encryptToken, decryptToken } = await import('../lib/setup-codes.js');
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const secret = crypto.randomUUID();
  const encrypted = await encryptToken(key, secret, 'a');
  assert.ok(encrypted !== await encryptToken(key, secret, 'a'));
  assert.ok(!encrypted.includes(secret) && await decryptToken(key, encrypted, 'a') === secret);
  await assert.rejects(decryptToken(key, encrypted, 'b'));
  await assert.rejects(decryptToken(key, encrypted.slice(0, -4), 'a'));
  await assert.rejects(encryptToken(undefined, secret, 'a'));
});
