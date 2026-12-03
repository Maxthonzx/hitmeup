import { setupRequest } from '../../../lib/setup-codes.js';
import { decide, inbox, inboxHead, publicProfile, putSlots, register, relayError, relayJson, requestStatus, submit, updateProfile } from '../../../lib/relay.js';
import { CORS } from '../../../lib/util.js';

export async function onRequest({ request, params, env }) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      ...CORS, 'access-control-allow-methods': 'GET, POST, PUT, PATCH, OPTIONS',
      'access-control-allow-headers': 'Content-Type, Authorization, X-HMU-Client',
    } });
  }
  const [resource, id, action, ...rest] = [].concat(params.path || []);
  const url = new URL(request.url);
  const { method } = request;
  const db = env.HMU_DB;
  const now = Date.now();
  try {
    if (!rest.length) {
      if (!id && ['setup-codes', 'claim'].includes(resource) && method === 'POST') return await setupRequest(resource, db, request, env, now);
      if (!id && resource === 'register' && method === 'POST') return relayJson(await register(db, request, now, env), 201);
      if (!id && resource === 'profile' && method === 'PATCH') return relayJson(await updateProfile(db, request, now));
      if (!id && resource === 'slots' && method === 'PUT') return relayJson(await putSlots(db, request, now));
      if (resource === 'u' && id && !action && method === 'GET') {
        const profile = await publicProfile(db, id, now);
        return profile ? relayJson(profile) : relayJson({ error: 'not_found' }, 404);
      }
      if (resource === 'u' && id && action === 'requests' && method === 'POST') return await submit(db, request, id, now, env);
      if (resource === 'inbox' && !action && method === 'GET') {
        if (!id) return relayJson(await inbox(db, request, now, url.searchParams.get('after')));
        if (id === 'head') return relayJson(await inboxHead(db, request, now));
      }
      if (resource === 'requests' && id) {
        if (action === 'decision' && method === 'POST') return relayJson(await decide(db, request, id, now));
        if (!action && method === 'GET') return relayJson(await requestStatus(db, id, url.searchParams.get('t'), now));
      }
    }
    return relayJson({ error: 'not_found' }, 404);
  } catch (error) {
    return relayError(error);
  }
}
