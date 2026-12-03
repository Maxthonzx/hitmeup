import { ApiError, bodyJson } from './relay.js';
import { connectorIdentity } from './mcp-keys.js';
import { callTool, isPublic, tools, validInput } from './mcp-tools.js';

export const protocolVersion = requested => requested === '2025-03-26' ? requested : '2025-06-18';

const headers = {
  'content-type': 'application/json', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
  allow: 'POST, OPTIONS',
};
const respond = (data, status = 200) => new Response(data === null ? null : JSON.stringify(data), { headers, status });
const toolResult = (value, failed = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...(failed && { isError: true }) });
const errors = {
  unauthorized: '需要有效的连接器密钥。请检查是否已撤销。', rate_limited: '请求过于频繁，请稍后再试。',
  not_found: '找不到名片或请求。', decision_conflict: '请求已处理、已过期或时段已开始。',
  slot_unavailable: '这个时段已不可约，请重新查看空档。', body_too_large: '提交的数据太大。',
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function handleMcp({ request, env }) {
  let id = null;
  const error = (code, message, status = 200) => respond({ jsonrpc: '2.0', id, error: { code, message } }, status);
  const origin = request.headers.get('origin');
  const url = new URL(request.url);
  if (origin && ![url.origin, 'https://claude.ai', 'https://chatgpt.com'].includes(origin)) return error(-32000, '来源无效', 403);
  if (request.method === 'OPTIONS') return respond(null, 204);
  if (request.method !== 'POST') return error(-32000, '请使用 POST', 405);
  const route = /^\/mcp(?:\/k\/(hmu_[a-f0-9]{64}))?\/?$/.exec(url.pathname);
  if (!route) return error(-32000, '连接器网址无效', 404);
  try {
    const rpc = await bodyJson(request, 72 * 1024, { requireObject: false });
    if (!record(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' ||
      ('id' in rpc && typeof rpc.id !== 'string' && !Number.isSafeInteger(rpc.id))) return error(-32600, '无效请求', 400);
    if (!('id' in rpc)) return respond(null, 202);
    id = rpc.id;
    const result = value => respond({ jsonrpc: '2.0', id, result: value });
    const params = rpc.params === undefined ? {} : rpc.params;
    if (!record(params)) return error(-32602, '参数格式有误');
    const auth = request.headers.get('authorization');
    let identity;
    if (route[1] || auth !== null) {
      const bearer = /^Bearer (hmu_[a-f0-9]{64})$/i.exec(auth ?? '')?.[1];
      if (auth !== null && (!bearer || (route[1] && route[1] !== bearer))) throw new ApiError(401, 'unauthorized');
      identity = await connectorIdentity(env.HMU_DB, route[1] ?? bearer);
    }
    switch (rpc.method) {
      case 'initialize': return result({ protocolVersion: protocolVersion(params.protocolVersion),
        capabilities: { tools: {} }, serverInfo: { name: 'hitmeup', version: '0.1.0' } });
      case 'ping': return result({});
      case 'tools/list': return result({ tools: tools.filter(t => identity || isPublic(t.name)) });
      case 'tools/call': {
        const tool = tools.find(t => t.name === params.name);
        if (!tool) return error(-32602, '工具不存在');
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!identity && !isPublic(tool.name)) return result(toolResult({ error: errors.unauthorized }, true));
        if (!validInput(tool.inputSchema, args)) return result(toolResult({ error: '工具参数格式有误。' }, true));
        try {
          return result(toolResult(await callTool(tool.name, args, request, env, identity)));
        } catch (e) {
          return result(toolResult({ error: e instanceof ApiError ? errors[e.message] ?? '请求数据不符合信箱规则。' : '信箱暂时不可用。' }, true));
        }
      }
      default: return error(-32601, '方法不存在');
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return error(-32001, errors.unauthorized, 401);
    if (e instanceof ApiError) return error(-32700, '无法读取 JSON 请求', e.status);
    return error(-32603, '服务暂时不可用', 503);
  }
}
