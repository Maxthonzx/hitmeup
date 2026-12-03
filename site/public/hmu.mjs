#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { setDefaultResultOrder } from 'node:dns';
import { chmod, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

try { setDefaultResultOrder('ipv4first'); } catch {}

const DEFAULT_BASE = 'https://hitmeup-agent.pages.dev';
const CLIENT_VERSION = '2026.12.03';
const CLIENT_VERSION_RE = /^\d{4}\.\d{2}\.\d{2}$/;
const execFileAsync = promisify(execFile);
const OPTIONS = {
  claim: [],
  register: ['handle', 'name', 'tz', 'card'],
  'mcp-key': ['label'],
  'update-profile': ['name', 'tz', 'card'],
  'push-slots': [],
  poll: [],
  'self-update': [],
  inbox: [],
  decide: ['id', 'decision', 'place', 'contact', 'counter'],
  book: ['to', 'title', 'duration', 'mode', 'slot', 'note', 'name', 'reply'],
  view: [],
  status: [],
};

class CliError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.details = details;
  }
}

async function readPrivate(path, fallback) {
  let file;
  try {
    file = await open(path, 'r');
    await file.chmod(0o600);
    return JSON.parse(await file.readFile('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new CliError('local_file_unreadable');
  } finally {
    await file?.close();
  }
}

async function writePrivate(path, value) {
  const temporary = path + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function relayBase(value) {
  let url;
  try { url = new URL(value); } catch { throw new CliError('invalid_base'); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)))) {
    throw new CliError('invalid_base');
  }
  return url.origin;
}

async function call(base, path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json', 'X-HMU-Client': CLIENT_VERSION };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const maxAttempts = method === 'GET' || method === 'PUT' ? 2 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let response;
    let result;
    try {
      response = await fetch(base + '/api/v1' + path, {
        method, headers, body: JSON.stringify(body), redirect: 'manual',
        signal: AbortSignal.timeout(25_000),
      });
      if (response.status >= 300 && response.status < 400) throw new CliError('redirect_blocked');
      if (response.status >= 500 && attempt + 1 < maxAttempts) {
        await response.body?.cancel();
        continue;
      }
      result = await response.json();
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (attempt + 1 < maxAttempts) continue;
      if (response) throw new CliError('invalid_response', { http_status: response.status });
      throw new CliError('network_error');
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new CliError('invalid_response');
    if (!response.ok) {
      const code = typeof result.error === 'string' && /^[a-z][a-z_]{0,31}$/.test(result.error)
        ? result.error : 'http_error';
      const details = { http_status: response.status };
      if (Array.isArray(result.alternatives)) details.alternatives = result.alternatives;
      throw new CliError(code, details);
    }
    return result;
  }
}

function json(value, error = 'invalid_arguments') {
  try { return JSON.parse(value); } catch { throw new CliError(error); }
}

function requestId(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new CliError('invalid_id');
  return String(value);
}

function handlePath(value) {
  if (!/^[a-z0-9][a-z0-9-]{2,29}$/.test(value)) throw new CliError('invalid_handle');
  return '/u/' + value;
}

async function readStdin() {
  process.stdin.setEncoding('utf8');
  let body = '';
  for await (const chunk of process.stdin) body += chunk;
  return json(body, 'invalid_stdin');
}

function credential(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new CliError('invalid_response');
  return value;
}

const STALE_LOCK_MS = 60_000;

async function withLocalLock(directory, work) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, '.state-lock');
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > STALE_LOCK_MS) {
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      if (attempt >= 40) throw new CliError('local_state_busy');
      await delay(50);
    }
  }
  try {
    return await work();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

function scriptVersion(script) {
  const version = /^const CLIENT_VERSION = (['"])(\d{4}\.\d{2}\.\d{2})\1;\s*$/m.exec(script)?.[2];
  if (!version) throw new CliError('invalid_client_version');
  return version;
}

async function selfUpdate(base) {
  const source = await realpath(fileURLToPath(import.meta.url));
  let script;
  try {
    const response = await fetch(base + '/hmu.mjs', {
      headers: { 'X-HMU-Client': CLIENT_VERSION },
      redirect: 'manual',
      signal: AbortSignal.timeout(25_000),
    });
    if (response.status >= 300 && response.status < 400) throw new CliError('redirect_blocked');
    if (!response.ok) throw new CliError('update_download_failed', { http_status: response.status });
    script = await response.text();
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('update_download_failed');
  }

  const temporary = source + '.' + randomUUID() + '.mjs';
  try {
    await writeFile(temporary, script, { mode: 0o600, flag: 'wx' });
    try {
      await execFileAsync(process.execPath, ['--check', temporary]);
    } catch {
      throw new CliError('update_syntax_error');
    }
    const next = scriptVersion(script);
    return await withLocalLock(dirname(source), async () => {
      // Another updater may have replaced the file while this process downloaded it.
      const current = scriptVersion(await readFile(source, 'utf8'));
      if (next <= current) return { message: '已是最新', version: current };
      await chmod(temporary, (await stat(source)).mode & 0o7777);
      await rename(temporary, source);
      return { from: current, to: next };
    });
  } finally {
    await rm(temporary, { force: true });
  }
}

async function execute(argv, directory, agent, autoSlot, secrets) {
  const [command, ...args] = argv;
  if (!Object.hasOwn(OPTIONS, command)) throw new CliError('invalid_command');
  const values = Object.create(null);
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const key = arg.slice(2, equals === -1 ? undefined : equals);
    const value = equals === -1 ? args[++i] : arg.slice(equals + 1);
    if (!OPTIONS[command].includes(key) || value === undefined || (equals === -1 && value.startsWith('--'))) {
      throw new CliError('invalid_arguments');
    }
    values[key] = value;
  }
  if (positionals.length !== (['claim', 'view', 'status'].includes(command) ? 1 : 0)) {
    throw new CliError('invalid_arguments');
  }
  const required = key => {
    if (!values[key]?.trim()) throw new CliError('missing_' + key);
    return values[key];
  };

  const configPath = join(directory, 'config.json');
  const statePath = join(directory, 'state.json');
  const config = await readPrivate(configPath, null);
  if (config?.token) secrets.add(credential(config.token));
  const base = relayBase(process.env.HMU_BASE ?? config?.base ?? DEFAULT_BASE);
  if (command === 'self-update') {
    if (!(await isMain())) throw new CliError('invalid_command');
    return selfUpdate(base);
  }
  const api = (path, options) => call(base, path, options);
  const auth = (path, options) => api(path, { ...options, token: config.token });

  if (command === 'register' || command === 'claim') {
    return withLocalLock(directory, async () => {
      if (await readPrivate(configPath, null)) throw new CliError('already_registered');
      let profile;
      let response;
      if (command === 'claim') {
        const [code] = positionals;
        secrets.add(code);
        response = await api('/claim', { method: 'POST', body: { code, kind: 'script' } });
        const { handle, name, tz, card } = response;
        if (response.base !== base || typeof handle !== 'string' || typeof name !== 'string' ||
            typeof tz !== 'string' || !card || typeof card !== 'object') throw new CliError('invalid_response');
        handlePath(handle);
        profile = { handle, name, tz, card };
      } else {
        profile = { handle: required('handle'), name: required('name'), tz: required('tz') };
        if (values.card !== undefined) profile.card = json(values.card);
        response = await api('/register', { method: 'POST', body: profile });
      }
      const token = credential(response.token);
      secrets.add(token);
      await writePrivate(configPath, { ...profile, base, token });
      return { handle: response.handle, message: '已保存' };
    });
  }
  if (command === 'view') return api(handlePath(positionals[0]));
  if (!config?.token || !config.handle) {
    throw new CliError('not_registered', { hint: '先运行 register 登记一次，再预约' });
  }

  const stateKey = JSON.stringify([base, config.handle]);
  const readState = async () => {
    const document = await readPrivate(statePath, {});
    const state = document[stateKey] ?? { last_seen: 0, outgoing: {} };
    for (const item of Object.values(state.outgoing)) secrets.add(item.status_token);
    return { document, state };
  };
  const updateState = work => withLocalLock(directory, async () => {
    const { document, state } = await readState();
    const result = work(state);
    if (result !== null) await writePrivate(statePath, { ...document, [stateKey]: state });
    return result;
  });

  const slotsRefresh = ({ slots }) => {
    const now = Date.now();
    const age = (now - Date.parse(slots?.updated_at)) / 3_600_000;
    if (Number.isFinite(age) && age <= 20 && Date.parse(slots.expires_at) > now) return null;
    return { refresh_slots: true, slots_age_hours: Number.isFinite(age) ? Math.floor(Math.max(0, age)) : null };
  };

  switch (command) {
    case 'mcp-key': {
      const { connector_url } = await auth('/mcp-keys', { method: 'POST', body: { label: values.label } });
      return { connector_url, message: '请把连接器网址当密码保管，只粘贴到你自己的 AI 设置里。' };
    }
    case 'update-profile': {
      const body = {};
      if (values.name !== undefined) body.name = values.name;
      if (values.tz !== undefined) body.tz = values.tz;
      if (values.card !== undefined) {
        const card = json(values.card);
        if (!card || typeof card !== 'object' || Array.isArray(card)) throw new CliError('invalid_arguments');
        body.card = card;
      }
      if (!Object.keys(body).length) throw new CliError('missing_update');
      const updated = await auth('/profile', { method: 'PATCH', body });
      return withLocalLock(directory, async () => {
        const current = await readPrivate(configPath, config);
        await writePrivate(configPath, {
          ...current,
          handle: updated.handle,
          name: updated.name,
          tz: updated.tz,
          card: updated.card,
          base: current?.base ?? base,
          token: current?.token ?? config.token,
        });
        return { handle: updated.handle, name: updated.name, tz: updated.tz, card: updated.card, message: '已更新' };
      });
    }
    case 'push-slots': {
      const pushed = await auth('/slots', { method: 'PUT', body: await readStdin() });
      await updateState(state => {
        if (Date.parse(state.slots?.updated_at) > Date.parse(pushed.updated_at)) return null;
        state.slots = { updated_at: pushed.updated_at, expires_at: pushed.expires_at };
      });
      return pushed;
    }
    case 'inbox':
      return auth('/inbox?after=0');
    case 'decide': {
      const id = requestId(required('id'));
      const decision = required('decision');
      if (!['confirmed', 'declined', 'counter'].includes(decision)) throw new CliError('invalid_decision');
      const body = { decision, place: values.place };
      if (values.contact !== undefined) body.contact = json(values.contact);
      if (values.counter !== undefined) body.counter_slots = json(values.counter);
      return auth('/requests/' + id + '/decision', { method: 'POST', body });
    }
    case 'book': {
      const to = required('to');
      const target = handlePath(to);
      const meeting = { title: required('title'), duration_min: Number(required('duration')), mode: required('mode') };
      const from = { name: required('name'), reply: required('reply'), agent };
      let slot = values.slot?.split(',');
      if (!slot && autoSlot) {
        const profile = await api(target);
        const duration = meeting.duration_min * 60_000;
        const window = profile.slots?.find(item => Date.parse(item.end) - Date.parse(item.start) >= duration);
        if (!window) throw new CliError('slot_unavailable');
        slot = [window.start, new Date(Date.parse(window.start) + duration).toISOString()];
      }
      if (!slot || slot.length !== 2 || !slot.every(Boolean)) throw new CliError('invalid_slot');
      const booked = await auth(target + '/requests', {
        method: 'POST', body: { from, meeting, slot: { start: slot[0], end: slot[1] }, note: values.note },
      });
      const id = requestId(booked.id);
      const statusToken = credential(booked.status_token);
      secrets.add(statusToken);
      await updateState(state => {
        state.outgoing[id] = { status: booked.status, status_token: statusToken, to, meeting };
      });
      return { id: booked.id, status: booked.status };
    }
    case 'status': {
      const id = requestId(positionals[0]);
      const { state } = await readState();
      if (!state.outgoing[id]) throw new CliError('unknown_request');
      return api('/requests/' + id + '?t=' + encodeURIComponent(state.outgoing[id].status_token));
    }
    case 'poll': {
      const head = await auth('/inbox/head');
      const latest = head.client?.latest;
      const hasUpdate = state => typeof latest === 'string' && CLIENT_VERSION_RE.test(latest) &&
        latest > CLIENT_VERSION && state.notified_version !== latest;
      const { state } = await readState();
      const requests = head.pending_count > 0 && head.last_id > state.last_seen
        ? (await auth('/inbox?after=' + state.last_seen)).requests : [];
      const outgoing = [];
      for (const [id, item] of Object.entries(state.outgoing)) {
        if (item.status !== 'pending') continue;
        const result = await api('/requests/' + id + '?t=' + encodeURIComponent(item.status_token)).catch(error => {
          if (error.details?.http_status === 404) return { status: 'unavailable' };
          throw error;
        });
        if (result.status !== 'pending') outgoing.push({ ...result, id: Number(id), to: item.to, meeting: item.meeting });
      }
      if (!requests.length && !outgoing.length && !slotsRefresh(state) && !hasUpdate(state)) return null;
      return updateState(current => {
        const fresh = requests.filter(item => item.id > current.last_seen);
        const changed = outgoing.filter(item => current.outgoing[item.id]?.status === 'pending');
        const refresh = slotsRefresh(current);
        const notify = hasUpdate(current);
        if (!fresh.length && !changed.length && !refresh && !notify) return null;
        if (fresh.length) current.last_seen = Math.max(...fresh.map(item => item.id));
        for (const item of changed) current.outgoing[item.id].status = item.status;
        const result = { requests: fresh, outgoing: changed, ...refresh };
        if (notify) {
          current.notified_version = latest;
          result.update_available = {
            current: CLIENT_VERSION, latest,
            how: '对主人说明后运行 node ~/hitmeup/hmu.mjs self-update',
          };
        }
        return result;
      });
    }
  }
}

export async function runCli(argv, { directory = join(homedir(), 'hitmeup'), agent = 'PA', autoSlot = false } = {}) {
  const secrets = new Set();
  const print = value => {
    let line = JSON.stringify(value, (key, item) => ['token', 'status_token'].includes(key) ? undefined : item);
    for (const secret of secrets) if (secret) line = line.replaceAll(secret, '[已隐藏]');
    // Keep relay text as data: escape characters that can reorder or hide text in terminals and model inputs.
    line = line.replace(/[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    console.log(line);
  };
  try {
    const result = await execute(argv, directory, agent, autoSlot, secrets);
    if (result !== null) print({ ...result, ok: true });
  } catch (error) {
    if (error instanceof CliError) print({ ok: false, error: error.message, ...error.details });
    else print({ ok: false, error: 'local_operation_failed' });
    process.exitCode = 1;
  }
}

const isMain = async () => {
  if (!process.argv[1]) return false;
  const self = await realpath(fileURLToPath(import.meta.url)).catch(() => fileURLToPath(import.meta.url));
  const entry = await realpath(process.argv[1]).catch(() => resolve(process.argv[1]));
  return entry === self;
};

if (await isMain()) {
  await runCli(process.argv.slice(2));
}
