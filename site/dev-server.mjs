// Serves _prod/ outside Vercel (website.dev.moddy.app, on Railway), applying
// the rewrites and redirects of vercel.json. Production does not use this.
import {createReadStream, readFileSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname, join, normalize, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('./_prod', import.meta.url));
const config = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url)));

// Vercel sources: `:name(regex)`, `:name` or a trailing `/:name*`, the rest is literal.
const matcher = (source) =>
  new RegExp(`^${source
    .replace(/\/:(\w+)\*$/, '(?:/(?<$1>.*))?')
    .replace(/:\w+(?:\(([^)]*)\))?/g, (_, re) => `(?:${re || '[^/]+'})`)}/?$`);
const rewrites = (config.rewrites || []).map((r) => [matcher(r.source), r.destination]);
const redirects = (config.redirects || []).map((r) => [matcher(r.source), r]);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

const file = (path) => {
  const full = normalize(join(root, path));
  if (full !== root && !full.startsWith(root + sep)) return null;
  for (const candidate of [full, join(full, 'index.html')]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next one.
    }
  }
  return null;
};

createServer((req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex');
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const redirect = redirects.find(([re]) => re.test(path));
  if (redirect) {
    const {destination, permanent} = redirect[1];
    const {groups = {}} = redirect[0].exec(path);
    const target = destination
      .replace('//api.moddy.app/', '//api.dev.moddy.app/')
      .replace(/:(\w+)\*/, (_, name) => encodeURI(groups[name] ?? ''));
    res.writeHead(permanent ? 308 : 307, {Location: target}).end();
    return;
  }
  let found = file(path) || file(rewrites.find(([re]) => re.test(path))?.[1] ?? '/404.html');
  const status = file(path) || rewrites.some(([re]) => re.test(path)) ? 200 : 404;
  if (!found) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(status, {
    'Content-Type': TYPES[extname(found)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  createReadStream(found).pipe(res);
}).listen(process.env.PORT || 8080);
