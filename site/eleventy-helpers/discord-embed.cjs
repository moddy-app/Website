/**
 * The Discord link preview of the home page: a component embed (a layout of
 * Discord components shown instead of the usual Open Graph card) plus the
 * Open Graph tags Discord falls back to.
 * https://discord.com/developers/docs/link-previews/component-embeds
 *
 * Used in two places, so both always send the same preview:
 * - at build time, by the `discordEmbedHead` filter (default.html, pages with
 *   `discordEmbed: true`): the preview in the page's own language;
 * - at request time, by proxy.js, when Discord fetches a home page with a query
 *   string: `?lang=` picks the language, and every button keeps the query
 *   string of the shared link (`?lang=fr&ref=x` → `/install?lang=fr&ref=x`);
 *   only the install button renames `utm_source` to `source`.
 *
 * Text comes from `discordEmbed` in site/_data/i18n/<locale>.json. Required
 * (not read from disk) so Vercel bundles the JSON with the proxy.
 */

const locales = require('../site/_data/locales.json');

const dictionaries = {
  en: require('../site/_data/i18n/en.json'),
  fr: require('../site/_data/i18n/fr.json'),
  es: require('../site/_data/i18n/es.json'),
  'pt-BR': require('../site/_data/i18n/pt-BR.json'),
  de: require('../site/_data/i18n/de.json'),
};

const ORIGIN = 'https://moddy.app';
const DEFAULT_LOCALE = 'en';
const ACCENT_COLOR = 0x0075ff;
const MODDY_EMOJI = '<:ModdyIcon:1515765478411206666>';

// Discord rejects a payload over 3,000 bytes and a button URL over 512
// characters; past either, the preview falls back to the Open Graph card.
const MAX_PAYLOAD_BYTES = 3000;
const MAX_URL_LENGTH = 512;

// `params` rewrites the shared link's query string for one button. The install
// page reads the campaign as `source`, not `utm_source`; the other buttons keep
// the query string untouched.
const BUTTONS = [
  {key: 'add', url: `${ORIGIN}/install`, params: utmSourceToSource},
  {key: 'website', url: ORIGIN},
  {key: 'support', url: `${ORIGIN}/support`},
  {key: 'dashboard', url: 'https://dashboard.moddy.app'},
];

function strings(code) {
  const dict = dictionaries[code];
  if (!dict) throw new Error(`discord-embed: unknown locale "${code}"`);
  const embed = dict.discordEmbed || {};
  for (const key of ['intro', 'setup', ...BUTTONS.map((button) => button.key)]) {
    if (typeof embed[key] !== 'string') {
      throw new Error(`discord-embed: ${code} is missing discordEmbed.${key}`);
    }
  }
  return {...embed, description: dict.home.hero.text};
}

/**
 * The locale a `lang` value asks for (`fr`, `pt-br`, `pt_BR`, `pt`, `de-AT`…),
 * or `fallback` when it names none of the site's languages.
 */
function resolveLocale(lang, fallback = DEFAULT_LOCALE) {
  if (!lang) return fallback;
  const wanted = String(lang).trim().toLowerCase().replace(/_/g, '-');
  const exact = locales.find((locale) => locale.code.toLowerCase() === wanted);
  if (exact) return exact.code;
  const base = wanted.split('-')[0];
  const sameBase = locales.find((locale) => locale.code.toLowerCase().split('-')[0] === base);
  return sameBase ? sameBase.code : fallback;
}

/** The locale whose home page lives at `pathname` (`/`, `/fr`, `/pt-br/`…). */
function localeForPath(pathname) {
  const prefix = pathname.replace(/\/(index\.html)?$/, '').toLowerCase();
  const locale = locales.find((l) => l.prefix.toLowerCase() === prefix);
  return locale ? locale.code : null;
}

function withParams(url, params) {
  const target = new URL(url);
  for (const [key, value] of params) target.searchParams.append(key, value);
  return target.href;
}

/** `?utm_source=x&utm_medium=y` → `?source=x&utm_medium=y` (order kept). */
function utmSourceToSource(params) {
  if (params.has('source')) return params;
  const renamed = new URLSearchParams();
  for (const [key, value] of params) renamed.append(key === 'utm_source' ? 'source' : key, value);
  return renamed;
}

function buildPayload(code, params) {
  const text = strings(code);
  return {
    component: {
      type: 17,
      accent_color: ACCENT_COLOR,
      spoiler: false,
      components: [
        {type: 10, content: `## ${MODDY_EMOJI} Moddy\n${text.intro}`},
        {type: 10, content: text.setup},
        {
          type: 1,
          components: BUTTONS.map((button) => ({
            type: 2,
            style: 5,
            label: text[button.key],
            url: withParams(button.url, button.params ? button.params(params) : params),
          })),
        },
      ],
    },
  };
}

// Safe inside <script>: no `<` can close the element early.
function serialize(payload) {
  return JSON.stringify(payload).replace(/</g, '\\u003c');
}

function fits(payload, json) {
  const urls = payload.component.components[2].components.map((button) => button.url);
  return (
    Buffer.byteLength(json, 'utf8') <= MAX_PAYLOAD_BYTES &&
    urls.every((url) => url.length <= MAX_URL_LENGTH)
  );
}

/**
 * The component embed JSON, ready for the inline <script>. When the query
 * string makes it too long for Discord, the buttons keep only `lang`, then
 * nothing, rather than losing the whole preview.
 */
function homeEmbedJson(code, params = new URLSearchParams()) {
  const lang = params.get('lang');
  const attempts = [params, new URLSearchParams(lang ? {lang} : {}), new URLSearchParams()];
  let json = '';
  for (const attempt of attempts) {
    const payload = buildPayload(code, attempt);
    json = serialize(payload);
    if (fits(payload, json)) return json;
  }
  throw new Error(`discord-embed: the ${code} payload is over ${MAX_PAYLOAD_BYTES} bytes`);
}

function escapeAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * The <head> tags of the preview: Open Graph fallback, then the component
 * embed. `code` is the language of the text, `pageUrl` the page's address.
 */
function homeEmbedHead(code, pageUrl, params = new URLSearchParams()) {
  const text = strings(code);
  const meta = [
    ['og:type', 'website'],
    ['og:site_name', 'Moddy'],
    ['og:title', 'Moddy'],
    ['og:description', text.description],
    ['og:url', pageUrl],
    ['og:image', `${ORIGIN}/images/light.png`],
  ];
  return [
    ...meta.map(
      ([property, content]) =>
        `<meta property="${property}" content="${escapeAttribute(content)}" />`,
    ),
    '<meta name="twitter:card" content="summary_large_image" />',
    `<script id="discord:component-embed" type="application/json">${homeEmbedJson(code, params)}</script>`,
  ].join('\n');
}

/** A home page URL for a locale: `https://moddy.app/fr/`. */
function homeUrl(code) {
  const locale = locales.find((l) => l.code === code);
  return `${ORIGIN}${locale ? locale.prefix : ''}/`;
}

/**
 * The page proxy.js sends Discord for a home page with a query string. Only
 * the <head> matters to Discord, which does not run scripts or show the body.
 */
function homePreviewPage(pathname, params) {
  const pageLocale = localeForPath(pathname) || DEFAULT_LOCALE;
  const code = resolveLocale(params.get('lang'), pageLocale);
  const locale = locales.find((l) => l.code === code);
  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeAttribute(locale.lang)}">`,
    '<head>',
    '<meta charset="utf-8" />',
    '<title>Moddy</title>',
    homeEmbedHead(code, homeUrl(pageLocale), params),
    '</head>',
    '<body></body>',
    '</html>',
  ].join('\n');
}

// -- Team pages -------------------------------------------------------------

// An action row holds five buttons: the member's page and four of their links.
const MAX_MEMBER_LINKS = 4;
const MEMBER_PATH = /^(\/(?:fr|es|pt-br|de))?\/team\/([a-z0-9_.-]{1,40})\/?$/i;

/** `/fr/team/lyven` → `{code: 'fr', slug: 'lyven'}`; `null` for any other path. */
function memberRoute(pathname) {
  const match = MEMBER_PATH.exec(pathname);
  // `member` is the static page every member's address is rewritten to.
  if (!match || match[2].toLowerCase() === 'member') return null;
  const prefix = (match[1] || '').toLowerCase();
  const locale = locales.find((l) => l.prefix.toLowerCase() === prefix);
  return {code: locale.code, slug: match[2].toLowerCase()};
}

/** A team address: the list without `slug`, a member's page with it. */
function teamUrl(code, slug) {
  const locale = locales.find((l) => l.code === code);
  return `${ORIGIN}${locale ? locale.prefix : ''}/team/${slug ? encodeURIComponent(slug) : ''}`;
}

/** Discord names are written by their owners: never read as markdown. */
function escapeMarkdown(text) {
  return String(text).replace(/\s+/g, ' ').replace(/[\\*_~`|[\]<>]/g, '\\$&');
}

/** The first `max` characters of a text, cut between two words. */
function excerpt(text, max) {
  const value = String(text || '').trim();
  if (!max || value.length <= max) return max ? value : '';
  const cut = value.slice(0, max);
  const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'));
  return `${cut.slice(0, space > max / 2 ? space : max).trimEnd()}…`;
}

function isHttps(url) {
  return typeof url === 'string' && url.startsWith('https://') && url.length <= MAX_URL_LENGTH;
}

function roleNames(code, member) {
  const labels = dictionaries[code].team.roles;
  return (member.roles || []).map((role) => labels[role] || role).join(' · ');
}

function memberPayload(code, member, bioLength, linkCount) {
  const team = dictionaries[code].team;
  const header = [
    `## ${escapeMarkdown(member.name)}`,
    `-# @${escapeMarkdown(member.username)}`,
    `**${roleNames(code, member)}**`,
  ].join('\n');
  const bio = excerpt(member.bio, bioLength);
  const links = (member.links || [])
    .filter((link) => link.label && isHttps(link.url))
    .slice(0, linkCount);
  const components = [];
  if (isHttps(member.banner_url)) {
    components.push({type: 12, items: [{media: {url: member.banner_url}}]});
  }
  components.push({
    type: 9,
    components: [{type: 10, content: header}],
    accessory: {type: 11, media: {url: member.avatar_url}},
  });
  if (bio) components.push({type: 10, content: bio});
  components.push({type: 14});
  components.push({type: 10, content: `-# ${MODDY_EMOJI} ${team.title}`});
  components.push({
    type: 1,
    components: [
      {type: 2, style: 5, label: team.preview.page, url: teamUrl(code, member.slug || member.username)},
      ...links.map((link) => ({type: 2, style: 5, label: link.label.slice(0, 80), url: link.url})),
    ],
  });
  return {component: {type: 17, accent_color: ACCENT_COLOR, components}};
}

/** The member's component embed, the text shortened until Discord accepts it. */
function memberEmbedJson(code, member) {
  for (const [bioLength, linkCount] of [
    [300, MAX_MEMBER_LINKS],
    [150, MAX_MEMBER_LINKS],
    [0, MAX_MEMBER_LINKS],
    [0, 0],
  ]) {
    const json = serialize(memberPayload(code, member, bioLength, linkCount));
    if (Buffer.byteLength(json, 'utf8') <= MAX_PAYLOAD_BYTES) return json;
  }
  return null;
}

function listEmbedJson(code) {
  const team = dictionaries[code].team;
  return serialize({
    component: {
      type: 17,
      accent_color: ACCENT_COLOR,
      components: [
        {type: 10, content: `## ${MODDY_EMOJI} ${team.title}\n${team.text}`},
        {
          type: 1,
          components: [{type: 2, style: 5, label: team.preview.list, url: teamUrl(code)}],
        },
      ],
    },
  });
}

/** Open Graph tags, then the component embed when there is one. */
function previewHead(meta, json) {
  return [
    ...meta.map(
      ([property, content]) =>
        `<meta property="${property}" content="${escapeAttribute(content)}" />`,
    ),
    '<meta name="twitter:card" content="summary" />',
    ...(json ? [`<script id="discord:component-embed" type="application/json">${json}</script>`] : []),
  ].join('\n');
}

/** The <head> tags of the team list, written into the page at build time. */
function teamEmbedHead(code) {
  const team = dictionaries[code].team;
  return previewHead(
    [
      ['og:type', 'website'],
      ['og:site_name', 'Moddy'],
      ['og:title', team.title],
      ['og:description', team.text],
      ['og:url', teamUrl(code)],
      ['og:image', `${ORIGIN}/images/light.png`],
    ],
    listEmbedJson(code),
  );
}

/**
 * The page proxy.js sends Discord for a member's address. `member` is the
 * answer of `GET /public/team/<name>`.
 */
function memberPreviewPage(code, member) {
  const locale = locales.find((l) => l.code === code);
  const about = excerpt(String(member.bio || '').replace(/[*_~`|#>]/g, ''), 200);
  const head = previewHead(
    [
      ['og:type', 'profile'],
      ['og:site_name', 'Moddy'],
      ['og:title', member.name],
      ['og:description', [roleNames(code, member), about].filter(Boolean).join('\n')],
      ['og:url', teamUrl(code, member.slug || member.username)],
      ['og:image', member.avatar_url],
    ],
    memberEmbedJson(code, member),
  );
  return [
    '<!DOCTYPE html>',
    `<html lang="${escapeAttribute(locale.lang)}">`,
    '<head>',
    '<meta charset="utf-8" />',
    `<title>${escapeAttribute(member.name)}</title>`,
    head,
    '</head>',
    '<body></body>',
    '</html>',
  ].join('\n');
}

module.exports = {
  memberRoute,
  teamEmbedHead,
  memberEmbedJson,
  memberPreviewPage,
  resolveLocale,
  localeForPath,
  homeEmbedJson,
  homeEmbedHead,
  homeUrl,
  homePreviewPage,
};
