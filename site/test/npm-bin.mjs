// 跨平台调用 npm / npx：Windows 上 npm、npx 是 .cmd 批处理，Node 不经 shell 无法直接 spawn，
// 因此改为用当前 node 运行 npm 自带的 *-cli.js；macOS / Linux 行为保持不变。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function npmBin(name, args) {
  if (process.platform !== 'win32') return [name, args];
  const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', `${name}-cli.js`);
  if (!existsSync(cli)) return [name, args];
  return [process.execPath, [cli, ...args]];
}
