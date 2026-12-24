// Shared by the team page (/team) and a member's own page (/team/<name>).

export interface Member {
  name: string;
  username: string;
  slug?: string;
  avatar_url: string;
  roles: string[];
}

// Staff role -> picture of its badge in /images/badges.
const BADGES: Record<string, string> = {
  Admin: 'nova',
  Manager: 'orion',
  Dev: 'kernel',
  Supervisor_Mod: 'pixel',
  Moderator: 'pixel',
  Supervisor_Sup: 'lune',
  Support: 'lune',
  Supervisor_Com: 'echo',
  Communication: 'echo',
  Tester: 'glitch',
  Docs: 'plume',
  Compliance: 'atlas',
  Recruit: 'recru',
  Team: 'zephyr',
};

/** Role names in the page's language, written in the page by Eleventy. */
export const roleLabels: Record<string, string> = JSON.parse(
  document.querySelector('#team-roles')?.textContent || '{}',
);

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function picture(className: string, src: string, size: number) {
  const img = element('img', className);
  img.src = src;
  img.alt = '';
  img.width = size;
  img.height = size;
  img.loading = 'lazy';
  return img;
}

/**
 * One badge per department (a supervisor's and a member's are the same), each
 * naming its role on hover, focus or tap.
 */
export function badges(roles: string[]) {
  const list = element('ul', 'person-badges');
  const shown = new Set<string>();
  for (const role of roles) {
    const badge = BADGES[role];
    if (!badge || shown.has(badge)) continue;
    shown.add(badge);
    const label = roleLabels[role] ?? role;
    const img = picture('', `/images/badges/${badge}.png`, 24);
    img.alt = label;
    const item = element('li', 'badge-tip');
    item.dataset.tip = label;
    item.tabIndex = 0;
    item.append(img);
    list.append(item);
  }
  return list;
}
