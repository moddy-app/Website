// The team page (/site/team.html): the people come from the API, so a role
// change shows up without rebuilding the site.

interface Member {
  name: string;
  username: string;
  avatar_url: string;
  roles: string[];
}

// Staff role -> badge: the picture in /images/badges and its name.
const BADGES: Record<string, [string, string]> = {
  Admin: ['nova', 'Nova'],
  Manager: ['orion', 'Orion'],
  Dev: ['kernel', 'Kernel'],
  Supervisor_Mod: ['pixel', 'Pixel'],
  Moderator: ['pixel', 'Pixel'],
  Supervisor_Sup: ['lune', 'Lune'],
  Support: ['lune', 'Lune'],
  Supervisor_Com: ['echo', 'Écho'],
  Communication: ['echo', 'Écho'],
  Tester: ['glitch', 'Glitch'],
  Docs: ['plume', 'Plume'],
  Compliance: ['atlas', 'Atlas'],
  Recruit: ['recru', 'Recru'],
  Team: ['zephyr', 'Zéphyr'],
};

const status = document.querySelector<HTMLElement>('#team-status')!;
const statusText = status.querySelector<HTMLElement>('[data-status-text]')!;
const retry = status.querySelector<HTMLElement>('[data-retry]')!;
const teamCard = document.querySelector<HTMLElement>('#team-members')!;
const roleLabels: Record<string, string> = JSON.parse(
  document.querySelector('#team-roles')?.textContent || '{}',
);

function showStatus(state: 'loading' | 'error' | 'empty') {
  statusText.textContent = status.dataset[state] ?? '';
  retry.hidden = state !== 'error';
  status.hidden = false;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function picture(className: string, src: string, size: number) {
  const img = element('img', className);
  img.src = src;
  img.alt = '';
  img.width = size;
  img.height = size;
  img.loading = 'lazy';
  return img;
}

/** One badge per department: a supervisor's and a member's are the same. */
function badges(roles: string[]) {
  const list = element('ul', 'person-badges');
  const shown = new Set<string>();
  for (const role of roles) {
    const badge = BADGES[role];
    if (!badge || shown.has(badge[0])) continue;
    shown.add(badge[0]);
    const img = picture('', `/images/badges/${badge[0]}.png`, 24);
    img.title = `${badge[1]} · ${roleLabels[role] ?? role}`;
    const item = element('li');
    item.append(img);
    list.append(item);
  }
  return list;
}

/** One person. Names are Discord's: written as text, never as HTML. */
function personTile(member: Member) {
  const tile = element('li', 'person');

  const roles = element('ul', 'person-roles');
  for (const role of member.roles) {
    roles.append(element('li', '', roleLabels[role] ?? role));
  }

  tile.append(
    picture('person-avatar', member.avatar_url, 88),
    element('span', 'person-name', member.name),
    element('span', 'person-handle', `@${member.username}`),
    badges(member.roles),
    roles,
  );
  return tile;
}

async function loadTeam() {
  showStatus('loading');
  let members: Member[];
  try {
    const response = await fetch('https://api.moddy.app/public/team');
    if (!response.ok) throw new Error(String(response.status));
    members = (await response.json()).members;
    if (!Array.isArray(members)) throw new Error('unexpected answer');
  } catch {
    teamCard.hidden = true;
    showStatus('error');
    return;
  }

  teamCard.querySelector('.people')!.replaceChildren(...members.map(personTile));
  teamCard.hidden = !members.length;
  if (members.length) status.hidden = true;
  else showStatus('empty');
}

retry.addEventListener('click', loadTeam);
loadTeam();

export {};
