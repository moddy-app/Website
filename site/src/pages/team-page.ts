// The team page (/site/team.html): the people come from the API, so a role
// change shows up without rebuilding the site.

import {badges, element, Member, picture, roleLabels} from '../team/shared.js';

const status = document.querySelector<HTMLElement>('#team-status')!;
const statusText = status.querySelector<HTMLElement>('[data-status-text]')!;
const retry = status.querySelector<HTMLElement>('[data-retry]')!;
const teamCard = document.querySelector<HTMLElement>('#team-members')!;
// "" or "/fr": a member's page stays in the visitor's language.
const prefix = teamCard.dataset.prefix ?? '';

// The departments, highest first. A person is listed once, in the highest one
// their roles reach.
const GROUPS: [string, string[]][] = [
  ['leadership', ['Admin', 'Manager', 'Team_Manager']],
  ['development', ['Product_Manager', 'Dev']],
  ['moderation', ['Moderator']],
  ['support', ['Support']],
  ['communication', ['Community_Manager', 'Communication', 'Docs']],
  ['team', ['Tester', 'Compliance', 'Recruit', 'Team']],
];
const groupLabels: Record<string, string> = JSON.parse(
  document.querySelector('#team-groups')?.textContent || '{}',
);

function groupOf(member: Member) {
  const group = GROUPS.find(([, roles]) => member.roles.some((role) => roles.includes(role)));
  return group ? group[0] : 'team';
}

/** One titled section per department that has someone. */
function sections(members: Member[]) {
  return GROUPS.flatMap(([group]) => {
    const inGroup = members.filter((member) => groupOf(member) === group);
    if (!inGroup.length) return [];
    const section = element('section', 'group');
    const people = element('ul', 'people');
    people.append(...inGroup.map(personTile));
    section.append(element('h2', 'group-title', groupLabels[group] ?? group), people);
    return [section];
  });
}

function showStatus(state: 'loading' | 'error' | 'empty') {
  statusText.textContent = status.dataset[state] ?? '';
  retry.hidden = state !== 'error';
  status.hidden = false;
}

/** One person. Names are Discord's: written as text, never as HTML. */
function personTile(member: Member) {
  const tile = element('li', 'person');

  // The link covers the whole tile (team-page.css).
  const name = element('a', 'person-name', member.name);
  name.href = `${prefix}/team/${encodeURIComponent(member.slug ?? member.username)}`;

  const roles = element('ul', 'person-roles');
  for (const role of member.roles) {
    roles.append(element('li', '', roleLabels[role] ?? role));
  }

  tile.append(
    picture('person-avatar', member.avatar_url, 88),
    name,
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

  teamCard.querySelector('.groups')!.replaceChildren(...sections(members));
  teamCard.hidden = !members.length;
  if (members.length) status.hidden = true;
  else showStatus('empty');
}

retry.addEventListener('click', loadTeam);
loadTeam();
