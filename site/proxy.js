/**
 * Vercel Routing Middleware (`proxy` in vercel.json), run on the home pages
 * and the team members' pages only (`proxy.matcher` in vercel.json).
 *
 * A member's page is one static file filled in the browser, which Discord does
 * not run: it gets a preview built from the member's public page instead.
 *
 * When Discord fetches a home page with a query string, it gets a preview
 * built from that query string: `?lang=` picks the language of the component
 * embed (English by default on `/`, the page's language on `/fr/` & co.), and
 * every button keeps the query string of the link. Without a query string, or
 * for anyone but Discord, the static page is served as is: it already carries
 * the preview in its own language (eleventy-helpers/discord-embed.cjs).
 *
 * CommonJS on purpose: Vercel loads this file with require(), and package.json
 * has no "type": "module", so ES module syntax here takes the site down.
 */

const discordEmbed = require('./eleventy-helpers/discord-embed.cjs');

const API = 'https://api.moddy.app';

// What `next()` from @vercel/functions returns: serve the page as usual.
function next() {
  return new Response(null, {headers: {'x-middleware-next': '1'}});
}

function preview(request, html) {
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Same URL, other content for people: never cache it.
      'cache-control': 'private, no-store',
      vary: 'user-agent',
    },
  });
}

/** A team member's preview, built from their public page. */
async function memberPreview(request, {code, slug}, params) {
  try {
    // Discord gives up after ten seconds, pictures included.
    const response = await fetch(`${API}/public/team/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return next();
    const language = discordEmbed.resolveLocale(params.get('lang'), code);
    return preview(request, discordEmbed.memberPreviewPage(language, await response.json()));
  } catch {
    return next();
  }
}

function proxy(request) {
  const url = new URL(request.url);
  const userAgent = request.headers.get('user-agent') || '';
  if (!/discordbot/i.test(userAgent)) return next();
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();

  const member = discordEmbed.memberRoute(url.pathname);
  if (member) return memberPreview(request, member, url.searchParams);

  if (!url.search || !discordEmbed.localeForPath(url.pathname)) return next();
  return preview(request, discordEmbed.homePreviewPage(url.pathname, url.searchParams));
}

module.exports = proxy;
module.exports.default = proxy;
