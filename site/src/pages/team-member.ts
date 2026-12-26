// A member's own page (/team/<name>): one static page for everybody, filled
// from the API with the name found in the address.

import {renderMarkdown} from '../team/markdown.js';
import {badges, element, Member} from '../team/shared.js';

interface Page extends Member {
  slug: string;
  bio: string | null;
  links: {label: string; url: string}[];
  banner_url: string | null;
}

const API = 'https://api.moddy.app';
const root = document.querySelector<HTMLElement>('#member')!;
const status = document.querySelector<HTMLElement>('#member-status')!;
const statusText = status.querySelector<HTMLElement>('[data-status-text]')!;
const retry = status.querySelector<HTMLElement>('[data-retry]')!;
const slug = window.location.pathname.split('/').filter(Boolean).pop() ?? '';

const part = <T extends HTMLElement>(name: string) =>
  root.querySelector<T>(`[data-${name}]`)!;

// The footer's language links lead to this same person.
document
  .querySelectorAll<HTMLAnchorElement>('.site-footer-languages [data-locale]')
  .forEach((link) => {
    link.href = `${link.getAttribute('href')!.replace(/\/$/, '')}/team/${slug}`;
  });

function showStatus(state: 'loading' | 'error' | 'missing') {
  statusText.textContent = status.dataset[state] ?? '';
  retry.hidden = state !== 'error';
  status.hidden = false;
}

function externalLink(link: {label: string; url: string}) {
  const anchor = element('a', '', link.label);
  anchor.href = link.url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer nofollow';
  const icon = element('span', 'material-symbols-outlined', 'open_in_new');
  icon.setAttribute('aria-hidden', 'true');
  anchor.append(icon);
  const item = element('li');
  item.append(anchor);
  return item;
}

/** Everything here was typed by a person: text, or markdown with HTML off. */
function show(page: Page) {
  document.title = `Moddy App - ${page.name}`;

  const banner = part<HTMLImageElement>('banner');
  banner.hidden = !page.banner_url;
  if (page.banner_url) banner.src = page.banner_url;
  // A picture Discord no longer serves leaves the default banner.
  banner.onerror = () => (banner.hidden = true);
  part<HTMLImageElement>('avatar').src = page.avatar_url;
  part('name').textContent = page.name;
  part('handle').textContent = `@${page.username}`;
  part('name-badges').replaceChildren(badges(page.roles));

  const bio = part('bio');
  bio.innerHTML = page.bio ? renderMarkdown(page.bio) : '';
  // Nothing written: no empty card.
  part('about').hidden = !page.bio;

  const links = page.links.filter((link) => link.url.startsWith('https://'));
  part('links').replaceChildren(...links.map(externalLink));
  part('links').hidden = !links.length;

  status.hidden = true;
  root.hidden = false;
}

async function load() {
  if (!slug || slug === 'member') {
    showStatus('missing');
    return;
  }
  showStatus('loading');
  try {
    const response = await fetch(`${API}/public/team/${slug}`);
    if (response.status === 404) {
      showStatus('missing');
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    show(await response.json());
  } catch {
    showStatus('error');
  }
}

retry.addEventListener('click', load);
load();
