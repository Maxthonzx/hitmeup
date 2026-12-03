// Cloudflare quick tunnel：spawn cloudflared，解析 trycloudflare.com 地址，掉线自动重启。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
// 排除 api.trycloudflare.com：cloudflared 申请隧道失败时日志里会出现它，绝不能当成公网地址去登记
export const URL_RE = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i;

/** 从 cloudflared 输出中提取隧道地址（没有则返回 null） */
export function extractTunnelUrl(text) {
  const m = String(text || '').match(URL_RE);
  return m ? m[0].toLowerCase() : null;
}

export function findCloudflared() {
  const names = IS_WIN ? ['cloudflared.exe'] : ['cloudflared'];
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    for (const n of names) { const f = path.join(dir, n); if (dir && fs.existsSync(f)) return f; }
  }
  const extra = IS_WIN
    ? ['C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe']
    : ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
  return extra.find((f) => fs.existsSync(f)) || null;
}

export const INSTALL_HINT = `未找到 cloudflared（用来生成公网链接）。安装方法：
  macOS:   brew install cloudflared
  Windows: winget install Cloudflare.cloudflared
  Linux:   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
装好后重新运行 npm start。现在会先只在本机运行（别人暂时访问不到你的链接）。`;

export function cloudflaredVersion(bin) {
  try { return spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 8000 }).stdout.trim(); } catch { return null; }
}

export function startTunnel({ bin, port, onUrl, log = console.log, spawnImpl = spawn }) {
  let child = null, stopped = false, delay = 3000, current = null, restartTimer = null;
  const emit = (url) => {
    if (url === current) return; // 同一地址只通知一次（避免每行日志都触发强制登记目录）
    current = url;
    Promise.resolve().then(() => onUrl(url)).catch((e) => log(`[隧道] 处理地址变化出错: ${e.message}`));
  };
  // 主进程意外退出（未捕获异常等）时也带走 cloudflared，避免留下孤儿进程
  const killOnExit = () => { try { child?.kill(); } catch { /* ignore */ } };
  process.once('exit', killOnExit);
  function launch() {
    restartTimer = null;
    if (stopped) return;
    let buf = '';
    const c = spawnImpl(bin, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], { windowsHide: true });
    child = c;
    const onData = (d) => {
      buf = (buf + String(d)).slice(-4096); // 地址可能被拆在两个 chunk 之间
      const url = extractTunnelUrl(buf);
      if (url) { delay = 3000; buf = ''; emit(url); }
    };
    c.stdout?.on('data', onData);
    c.stderr?.on('data', onData);
    c.on('error', (e) => log(`[隧道] 启动失败: ${e.message}`));
    c.on('exit', (code) => {
      if (child !== c) return;
      child = null;
      emit(null);
      if (stopped) return;
      log(`[隧道] cloudflared 退出（${code}），${Math.round(delay / 1000)} 秒后重启`);
      restartTimer = setTimeout(launch, delay);
      delay = Math.min(delay * 2, 60000);
    });
  }
  launch();
  return {
    stop() {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      process.removeListener('exit', killOnExit);
      try { child?.kill(); } catch { /* ignore */ }
    },
  };
}
