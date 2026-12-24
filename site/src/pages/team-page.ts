// The team page (/site/team.html): the people come from the API, so a role
// change shows up without rebuilding the site.

interface Member {
  name: string;
  username: string;
  avatar_url: string;
  roles: string[];
}

interface Section {
  id: string;
  members: Member[];
}

const status = document.querySelector<HTMLElement>('#team-status')!;
const statusText = status.querySelector<HTMLElement>('[data-status-text]')!;
const retry = status.querySelector<HTMLElement>('[data-retry]')!;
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

/** One person. Names are Discord's: written as text, never as HTML. */
function personTile(member: Member) {
  const tile = element('li', 'person');

  const avatar = element('img');
  avatar.src = member.avatar_url;
  avatar.alt = '';
  avatar.width = 64;
  avatar.height = 64;
  avatar.loading = 'lazy';

  const roles = element('ul', 'person-roles');
  for (const role of member.roles) {
    roles.append(element('li', '', roleLabels[role] ?? role));
  }

  const text = element('div', 'person-text');
  text.append(
    element('span', 'person-name', member.name),
    element('span', 'person-handle', `@${member.username}`),
    roles,
  );

  tile.append(avatar, text);
  return tile;
}

async function loadTeam() {
  showStatus('loading');
  let sections: Section[];
  try {
    const response = await fetch('https://api.moddy.app/public/team');
    if (!response.ok) throw new Error(String(response.status));
    sections = (await response.json()).sections;
  } catch {
    showStatus('error');
    return;
  }

  let shown = 0;
  for (const section of sections) {
    const card = document.querySelector<HTMLElement>(
      `[data-section="${CSS.escape(section.id)}"]`,
    );
    if (!card || !section.members.length) continue;
    card.querySelector('.people')!.replaceChildren(...section.members.map(personTile));
    card.hidden = false;
    shown += section.members.length;
  }

  if (shown) status.hidden = true;
  else showStatus('empty');
}

retry.addEventListener('click', loadTeam);
loadTeam();

export {};
