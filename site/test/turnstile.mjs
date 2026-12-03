// Standalone test for Cloudflare Turnstile protection on relay booking.
// Spins up a local mock siteverify server and a disposable local Wrangler Pages instance.
import { execFileSync, spawn } from 'node:child_process';
import { npmBin } from './npm-bin.mjs';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.TURNSTILE_TEST_PORT || 8794);
const base = new URL(`http://127.0.0.1:${port}`);
const envBase = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

let pass = 0;
let fail = 0;
function check(name, result, detail = '') {
  if (result) pass++;
  else fail++;
  console.log(`${result ? 'PASS' : 'FAIL'}  ${name}${!result && detail ? ` (${detail})` : ''}`);
}

const verifyCalls = [];
const mockServer = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/siteverify') {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const form = new URLSearchParams(raw);
    const record = {
      contentType: req.headers['content-type'] || '',
      secret: form.get('secret'),
      response: form.get('response'),
      remoteip: form.get('remoteip'),
    };
    verifyCalls.push(record);
    const responses = {
      good: { success: true, hostname: '127.0.0.1' },
      'good-book': { success: true, hostname: '127.0.0.1', action: 'book' },
      otherhost: { success: true, hostname: 'evil.example', action: 'book' },
      wrongaction: { success: true, hostname: '127.0.0.1', action: 'other' },
    };
    const payload = record.secret === 'test-secret' && responses[record.response]
      ? responses[record.response]
      : { success: false, 'error-codes': ['invalid-input-response'] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
});

async function waitReady(url, proc, stderrBuf, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`wrangler exited early (${proc.exitCode}): ${stderrBuf.join('')}`);
    }
    try {
      const r = await fetch(new URL('/llms.txt', url));
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for wrangler on ${url}: ${stderrBuf.join('')}`);
}

async function api(path, method = 'GET', data, headers = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: 'manual',
  });
  return { status: response.status, body: await response.json() };
}

const stateDir = mkdtempSync(join(tmpdir(), 'hmu-turnstile-'));
let wranglerProc = null;

try {
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const { port: mockPort } = mockServer.address();

  execFileSync(...npmBin('npx', ['--yes', 'wrangler@4.166.0', 'd1', 'migrations', 'apply', 'HMU_DB', '--local', '--persist-to', stateDir]), {
    cwd: siteDir,
    env: envBase,
    stdio: 'pipe',
  });

  const stderrBuf = [];
  wranglerProc = spawn(...npmBin('npx', [
    '--yes', 'wrangler@4.166.0', 'pages', 'dev', 'public',
    '--ip', '127.0.0.1',
    '--port', String(port),
    '--binding', 'TURNSTILE_SITE_KEY=test-sitekey',
    '--binding', 'TURNSTILE_SECRET_KEY=test-secret',
    '--binding', `TURNSTILE_VERIFY_URL=http://127.0.0.1:${mockPort}/siteverify`,
    '--binding', 'DEV_ALLOW_HTTP=1',
    '--persist-to', stateDir,
  ]), { cwd: siteDir, env: envBase, stdio: ['ignore', 'pipe', 'pipe'] });
  wranglerProc.stderr.on('data', (d) => stderrBuf.push(String(d)));

  await waitReady(base, wranglerProc, stderrBuf);

  const prefix = '/api/v1';
  const suffix = randomBytes(5).toString('hex');
  const hostHandle = 'ts-host-' + suffix;
  const paHandle = 'ts-pa-' + suffix;
  const requestPath = `${prefix}/u/${hostHandle}/requests`;

  const hostReg = await api(prefix + '/register', 'POST', { handle: hostHandle, name: 'Host', tz: 'Asia/Shanghai' });
  const paReg = await api(prefix + '/register', 'POST', { handle: paHandle, name: 'Other PA', tz: 'Asia/Shanghai' });
  const hostToken = hostReg.body.token;
  const otherToken = paReg.body.token;
  check('注册测试账号成功', hostReg.status === 201 && paReg.status === 201);

  const hour = 3600000;
  const start = Math.ceil((Date.now() + 24 * hour) / (hour / 2)) * (hour / 2);
  const slot = (i) => ({
    start: new Date(start + i * hour).toISOString(),
    end: new Date(start + i * hour + 30 * 60000).toISOString(),
  });
  const slotsRes = await api(prefix + '/slots', 'PUT', {
    slots: [0, 1, 2, 3, 4, 5].map(slot),
  }, { Authorization: `Bearer ${hostToken}` });
  check('发布测试时段成功', slotsRes.status === 200 && slotsRes.body.count === 6);

  // 1. Booking page renders Turnstile widget, script, and updated CSP.
  const pageRes = await fetch(new URL(`/u/${hostHandle}`, base));
  const html = await pageRes.text();
  const csp = pageRes.headers.get('content-security-policy') || '';
  check(
    '预约页渲染 cf-turnstile 组件、脚本与 CSP',
    pageRes.status === 200
      && html.includes('cf-turnstile')
      && html.includes('data-sitekey="test-sitekey"')
      && html.includes('data-action="book"')
      && html.includes('https://challenges.cloudflare.com/turnstile/v0/api.js')
      && csp.includes("script-src 'self' https://challenges.cloudflare.com")
      && csp.includes('frame-src https://challenges.cloudflare.com'),
    `status=${pageRes.status}, csp=${csp}`,
  );

  const makePayload = (slotIdx, reply, extra = {}) => ({
    from: { name: '访客', reply, agent: '网页' },
    meeting: { title: '喝咖啡', duration_min: 30, mode: 'offline' },
    slot: slot(slotIdx),
    ...extra,
  });

  const visitorHint = '网页表单需要人机验证。AI 助理请先 POST /api/v1/register 登记一次拿到令牌，再带 Authorization: Bearer <令牌> 提交，步骤见 /llms.txt。';

  // 2. Unauthenticated POST without turnstile_token -> 403 turnstile_required (mock not called).
  const missing = await api(requestPath, 'POST', makePayload(0, 'quota@example.test'));
  check(
    '无 Bearer 和验证码时返回 403 turnstile_required、登记指引和文档路径，且不调用 siteverify',
    missing.status === 403 && missing.body.error === 'turnstile_required'
      && missing.body.hint === visitorHint && missing.body.docs === '/llms.txt' && verifyCalls.length === 0,
    JSON.stringify(missing),
  );

  // 3. Unauthenticated POST with invalid turnstile_token -> 403 turnstile_failed.
  const invalid = await api(requestPath, 'POST', makePayload(0, 'quota@example.test', { turnstile_token: 'bad' }));
  check(
    '无效验证码返回 403 turnstile_failed、登记指引和文档路径，并正确传参给 siteverify',
    invalid.status === 403
      && invalid.body.error === 'turnstile_failed'
      && invalid.body.hint === visitorHint && invalid.body.docs === '/llms.txt'
      && verifyCalls.length === 1
      && verifyCalls[0].contentType.includes('application/x-www-form-urlencoded')
      && verifyCalls[0].secret === 'test-secret'
      && verifyCalls[0].response === 'bad',
    JSON.stringify({ invalid, call: verifyCalls[0] }),
  );

  // 3b. A token solved on another hostname is rejected even when siteverify says success.
  const foreign = await api(requestPath, 'POST', makePayload(0, 'quota@example.test', { turnstile_token: 'otherhost' }));
  check(
    'siteverify 成功但 hostname 不符时返回 403 turnstile_failed',
    foreign.status === 403 && foreign.body.error === 'turnstile_failed',
    JSON.stringify(foreign),
  );

  // 3c. A token solved for a different action is rejected even when siteverify says success.
  const wrongAction = await api(requestPath, 'POST', makePayload(0, 'quota@example.test', { turnstile_token: 'wrongaction' }));
  check(
    'siteverify 成功但 action 不为 book 时返回 403 turnstile_failed',
    wrongAction.status === 403 && wrongAction.body.error === 'turnstile_failed',
    JSON.stringify(wrongAction),
  );

  // 4. Unauthenticated POST with valid turnstile_token -> 201 created, and 3/day reply quota was NOT burned by failures above.
  const ok1 = await api(requestPath, 'POST', makePayload(0, 'quota@example.test', { turnstile_token: 'good-book' }));
  check(
    'siteverify 成功且 action 为 book 时通过（201）',
    ok1.status === 201,
    JSON.stringify(ok1),
  );
  const ok2 = await api(requestPath, 'POST', makePayload(1, 'quota@example.test', { turnstile_token: 'good' }));
  const ok3 = await api(requestPath, 'POST', makePayload(2, 'quota@example.test', { 'cf-turnstile-response': 'good-book' }));
  check(
    '有效 turnstile_token / cf-turnstile-response 返回 201，且失败验证不消耗发件人每日 3 次配额',
    ok1.status === 201 && ok2.status === 201 && ok3.status === 201,
    JSON.stringify([ok1.status, ok2.status, ok3.status]),
  );

  const quotaHit = await api(requestPath, 'POST', makePayload(3, 'quota@example.test', { turnstile_token: 'good' }));
  check(
    '同一发件人第 4 次有效预约触发 429 每日配额限制',
    quotaHit.status === 429 && quotaHit.body.error === 'rate_limited',
    JSON.stringify(quotaHit),
  );

  // 5. Registered PA with valid Bearer token bypasses Turnstile without calling siteverify.
  const callsBeforePa = verifyCalls.length;
  const paRes = await api(
    requestPath,
    'POST',
    makePayload(3, 'pa@example.test'),
    { Authorization: `Bearer ${otherToken}` },
  );
  check(
    '已注册 PA 凭有效 Bearer 令牌可免 Turnstile 提交（201）',
    paRes.status === 201 && verifyCalls.length === callsBeforePa,
    JSON.stringify({ paRes, callsDelta: verifyCalls.length - callsBeforePa }),
  );

  // 6. Invalid Authorization header -> 401 unauthorized (both malformed and unknown 64-hex token).
  const bogus1 = await api(
    requestPath,
    'POST',
    makePayload(4, 'bogus@example.test'),
    { Authorization: 'Bearer bogus' },
  );
  const bogus2 = await api(
    requestPath,
    'POST',
    makePayload(4, 'bogus2@example.test'),
    { Authorization: `Bearer ${'a'.repeat(64)}` },
  );
  check(
    '无效 Authorization 头返回 401 unauthorized',
    bogus1.status === 401 && bogus1.body.error === 'unauthorized'
      && bogus2.status === 401 && bogus2.body.error === 'unauthorized',
    JSON.stringify({ bogus1, bogus2 }),
  );

  // 7. Anonymous per-IP budget (10/h) does not block registered PAs that share the same egress IP.
  // 前文共发出了 10 次计入匿名 IP 额度的请求（含失败验证与无效 Authorization），下一条匿名请求应触发 429。
  const anonLimited = await api(requestPath, 'POST', makePayload(4, 'anon-limited@example.test', { turnstile_token: 'good-book' }));
  const paAfter = await api(requestPath, 'POST', makePayload(4, 'pa-after@example.test'), { Authorization: `Bearer ${otherToken}` });
  check(
    '匿名 IP 额度耗尽后，已登记 PA 仍可凭 Bearer 提交（按账户计数）',
    anonLimited.status === 429 && anonLimited.body.error === 'rate_limited' && paAfter.status === 201,
    JSON.stringify({ anonLimited, paAfter }),
  );

  const callsBeforeVisitor = verifyCalls.length;
  const visitor = await api(prefix + '/register', 'POST', {
    handle: 'ts-visitor-' + suffix, name: '新访客', tz: 'Asia/Shanghai',
  });
  const visitorBooking = await api(
    requestPath,
    'POST',
    makePayload(5, 'new-visitor@example.test'),
    { Authorization: `Bearer ${visitor.body.token}` },
  );
  check(
    '新访客直接登记后可凭 Bearer 提交预约（201），无需调用 siteverify',
    visitor.status === 201 && visitorBooking.status === 201 && verifyCalls.length === callsBeforeVisitor,
    `register=${visitor.status}, booking=${visitorBooking.status}, siteverify=${verifyCalls.length - callsBeforeVisitor}`,
  );

  // The host, existing PA and new visitor already used three registrations from this IP.
  const registrations = [hostReg.status, paReg.status, visitor.status];
  for (let i = 4; i <= 30; i++) {
    const result = await api(prefix + '/register', 'POST', {
      handle: `ts-quota-${suffix}-${i}`, name: '注册限流测试', tz: 'Asia/Shanghai',
    });
    registrations.push(result.status);
  }
  const registrationLimited = await api(prefix + '/register', 'POST', {
    handle: `ts-quota-${suffix}-31`, name: '注册限流测试', tz: 'Asia/Shanghai',
  });
  check(
    '同一 IP 每小时前 30 次登记成功，第 31 次返回 429',
    registrations.every(status => status === 201)
      && registrationLimited.status === 429 && registrationLimited.body.error === 'rate_limited',
    JSON.stringify({ registrations, limited: registrationLimited.status }),
  );
} catch (error) {
  console.error(error);
  check('测试脚本执行完成', false, String(error));
} finally {
  if (wranglerProc && wranglerProc.exitCode === null && process.platform === 'win32') {
    // Windows 上信号不会传给 npx 启动的 workerd 子进程，需按进程树结束，否则端口与临时目录被残留进程占用。
    try { execFileSync('taskkill', ['/pid', String(wranglerProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  }
  if (wranglerProc && wranglerProc.exitCode === null) {
    wranglerProc.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { wranglerProc.kill('SIGKILL'); } catch {}
        resolve();
      }, 3000);
      wranglerProc.once('exit', () => { clearTimeout(t); resolve(); });
    });
  }
  await new Promise((resolve) => mockServer.close(resolve));
  rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
