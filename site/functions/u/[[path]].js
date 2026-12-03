import { HANDLE_RE, getRecord, isOnline, page, esc } from '../../lib/util.js';
import { publicProfile, validId } from '../../lib/relay.js';
import { bookingPage, statusPage } from '../../lib/relay-page.js';

export async function onRequest({ request, params, env }) {
  const parts = [].concat(params.path || []);
  const handle = String(parts[0] || '').toLowerCase();
  const rest = parts.slice(1).map(encodeURIComponent).join('/');
  const { origin, search } = new URL(request.url);

  const notFound = () => page(404, '没找到这张名片',
    `<p>检查一下链接，或者请对方再发一次。</p><a class="b" href="/">想要自己的 AI 分身？</a><a class="s" href="/explore.html">看看其他名片</a>`);
  if (!HANDLE_RE.test(handle)) return notFound();
  const rec = await getRecord(env, handle);
  if (!rec) {
    const wantsStatus = parts.length === 3 && parts[1] === 'status' && validId(parts[2]);
    if (!env.HMU_DB || request.method !== 'GET' || (parts.length !== 1 && !wantsStatus)) return notFound();
    try {
      const now = Date.now();
      const profile = await publicProfile(env.HMU_DB, handle, now);
      if (!profile) return notFound();
      const turnstileSiteKey = typeof env.TURNSTILE_SITE_KEY === 'string' && env.TURNSTILE_SITE_KEY.trim()
        && typeof env.TURNSTILE_SECRET_KEY === 'string' && env.TURNSTILE_SECRET_KEY.trim()
        ? env.TURNSTILE_SITE_KEY.trim() : '';
      return wantsStatus ? statusPage(parts[2], handle) : bookingPage(handle, profile, { turnstileSiteKey, origin });
    } catch (error) {
      console.error('[relay]', error);
      return page(503, '约我暂时打不开', '<p>等会儿再试试。</p>');
    }
  }

  if (!(await isOnline(rec.url, 3000))) {
    return page(503, '对方暂时不在线',
      `<p>对方的电脑可能关了，或者没连上网。</p><a class="b" href="/u/${esc(handle)}">刷新看看</a><a class="s" href="/">回到约我首页</a>`);
  }
  const target = rec.url + '/' + rest + search;
  return new Response(null, { status: 302, headers: { location: target, 'cache-control': 'no-store' } });
}
