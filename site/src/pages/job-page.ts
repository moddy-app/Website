/**
 * @license
 * Copyright 2026 Moddy App
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The job application page, `/job/{server}/{position}/{member}` (site/job.html).
 *
 * The bot gives the link to the member who presses "Apply" on a server. It only
 * holds public values, so the member signs in with Discord and the API serves
 * nothing to any other account. The bot owns every rule (who may apply, whether
 * the position is open); this page only shows what it answers.
 *
 * One column: the position's own page, then the form, one page of questions at
 * a time (header card, one card per question). Rendered in the light DOM.
 */

import '@material/web/button/filled-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/checkbox/checkbox.js';
import '@material/web/dialog/dialog.js';
import '@material/web/progress/circular-progress.js';
import '@material/web/progress/linear-progress.js';
import '@material/web/radio/radio.js';
import '@material/web/textfield/outlined-text-field.js';

import {html, LitElement, nothing, type TemplateResult} from 'lit';
import {customElement, state} from 'lit/decorators.js';
import {keyed} from 'lit/directives/keyed.js';

import {getSession, logout, signInWithDiscord, type User} from '../utils/auth.js';
import {API_URL} from '../utils/config.js';
import {card, shape} from '../utils/flow-cards.js';

type Decision = 'pending' | 'accepted' | 'refused' | 'expired' | 'withdrawn';
type PositionState = 'open' | 'closed' | 'not_member' | 'not_found' | Decision;
type QuestionType =
  'short' | 'long' | 'number' | 'yes_no' | 'single' | 'multiple' | 'scale';

interface Question {
  label: string;
  help?: string;
  type: QuestionType;
  required: boolean;
  choices: string[];
}

interface Section {
  title: string;
  description: string;
  questions: Question[];
}

interface Form {
  version: string;
  max_short: number;
  max_long: number;
  sections: Section[];
}

/** A condition of the position. Moddy checks all of them but `custom`. */
interface Requirement {
  id: string;
  type: string;
  strict: boolean;
  status: 'met' | 'unmet' | 'confirm' | 'unknown';
  current?: number | null;
  text?: string;
  min?: number;
  days?: number;
  role_ids?: string[];
  role_names?: string[];
  currency?: {name: string} | string | null;
}

interface PageData {
  state: PositionState;
  guild: {id: string; name: string; icon_url: string | null} | null;
  position: {
    name: string;
    slug: string;
    description: string;
    places: number | null;
    closes_at?: string | null;
  } | null;
  requirements?: Requirement[];
  can_apply?: boolean;
  form: Form | null;
  last: {
    status: 'accepted' | 'refused' | 'expired' | 'withdrawn';
    decided_at: string | null;
    decision_reason: string | null;
  } | null;
}

/** One text, or the boxes ticked of a question with several answers. */
type Answer = string | string[];

interface Draft {
  version: string;
  answers: Answer[][];
  confirmed?: string[];
}

type View = 'loading' | 'signedOut' | 'wrongAccount' | 'error' | 'ready';
type Stage = 'status' | 'intro' | 'form' | 'review' | 'sent' | 'withdrawn';

const PATH = /^\/job\/(\d{15,20})\/([a-z0-9-]{1,40})\/(\d{15,20})\/?$/;
const NUMBER = /^-?\d+([.,]\d+)?$/;
const NUMBER_LENGTH = 15;
const SCALE = ['1', '2', '3', '4', '5'];
const PICKED: QuestionType[] = ['yes_no', 'single', 'multiple', 'scale'];
const DECIDED = ['pending', 'accepted', 'refused', 'expired', 'withdrawn'];

/** Errors after which what the page shows is out of date. */
const STALE = [
  'already_pending', 'closed', 'inactive', 'form_changed', 'not_member', 'bot_timeout',
  'requirements_unmet', 'not_pending',
];

const STATE_ICONS: Record<Decision, string> = {
  pending: 'hourglass_top',
  accepted: 'check',
  refused: 'close',
  expired: 'event_busy',
  withdrawn: 'undo',
};

const REQUIREMENT_ICONS = {met: 'check', unmet: 'close', unknown: 'question_mark'};

@customElement('job-flow')
export class JobFlow extends LitElement {
  @state() private view: View = 'loading';
  @state() private stage: Stage = 'status';
  @state() private step = 0;
  @state() private data: PageData | null = null;
  @state() private answers: Answer[][] = [];
  @state() private confirmed: string[] = [];
  @state() private missing = false;
  @state() private sending = false;
  @state() private error: string | null = null;
  /** A question opened from the review goes back to it. */
  @state() private fromReview = false;
  @state() private confirming = false;

  private user: User | null = null;
  private guildId = '';
  private slug = '';
  private userId = '';
  private backwards = false;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    const match = PATH.exec(location.pathname);
    if (!match) {
      this.view = 'ready';
      this.data = {state: 'not_found', guild: null, position: null, form: null, last: null};
      return;
    }
    [, this.guildId, this.slug, this.userId] = match;
    this.load();
  }

  // ----------------------------------------------------------------- texts

  private t(key: string, values: Record<string, string | number> = {}): string {
    let text = window.moddyI18n?.dict[`job.${key}`] ?? key;
    for (const [name, value] of Object.entries(values)) {
      text = text.split(`{${name}}`).join(String(value));
    }
    return text;
  }

  private get locale(): string {
    return window.moddyI18n?.lang ?? 'en';
  }

  private number(value: number): string {
    return new Intl.NumberFormat(this.locale).format(value);
  }

  /** Days, written as the server typed them: years, months or days. */
  private duration(days: number): string {
    const [value, unit] = days > 0 && days % 365 === 0 ? [days / 365, 'year']
      : days > 0 && days % 30 === 0 ? [days / 30, 'month']
      : [days, 'day'];
    return new Intl.NumberFormat(this.locale, {style: 'unit', unit, unitDisplay: 'long'})
      .format(value);
  }

  private date(iso: string): string {
    return new Intl.DateTimeFormat(this.locale, {dateStyle: 'long', timeStyle: 'short'})
      .format(new Date(iso));
  }

  // ------------------------------------------------------------------ data

  private get server(): string {
    return this.data?.guild?.name ?? '';
  }

  private get requirements(): Requirement[] {
    return this.data?.requirements ?? [];
  }

  private url(): string {
    return `${API_URL}/jobs/${this.guildId}/${this.slug}/${this.userId}`;
  }

  private async load() {
    this.view = 'loading';
    const {user, reachable} = await getSession();
    if (!user) {
      this.view = reachable ? 'signedOut' : 'error';
      return;
    }
    this.user = user;
    if (String(user.user_id) !== this.userId) {
      this.view = 'wrongAccount';
      return;
    }
    try {
      const response = await fetch(this.url(), {
        credentials: 'include',
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 401) {
        this.view = 'signedOut';
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      this.data = (await response.json()) as PageData;
    } catch (error) {
      console.error('Job page:', error);
      this.view = 'error';
      return;
    }
    this.view = 'ready';
    this.step = 0;
    this.missing = false;
    this.fromReview = false;
    this.stage =
      this.data.state === 'open' && this.data.form?.sections.length ? 'intro' : 'status';
    if (this.stage === 'intro') this.restore();
  }

  // ----------------------------------------------------------------- draft

  private draftKey(): string {
    return `moddy-job:${this.guildId}:${this.slug}:${this.userId}`;
  }

  private restore() {
    const form = this.data!.form!;
    let saved: Draft | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(this.draftKey()) ?? 'null') as Draft | null;
    } catch {
      saved = null;
    }
    const usable = saved?.version === form.version;
    this.confirmed = usable ? saved!.confirmed ?? [] : [];
    this.answers = form.sections.map((section, s) =>
      section.questions.map((question, q) => {
        const value = usable ? saved!.answers[s]?.[q] : undefined;
        if (question.type === 'multiple') return Array.isArray(value) ? value : [];
        return typeof value === 'string' ? value : '';
      }),
    );
  }

  private save() {
    try {
      const draft: Draft = {
        version: this.data!.form!.version,
        answers: this.answers,
        confirmed: this.confirmed,
      };
      localStorage.setItem(this.draftKey(), JSON.stringify(draft));
    } catch {
      // Private browsing: the answers only live as long as the tab.
    }
  }

  private forget() {
    try {
      localStorage.removeItem(this.draftKey());
    } catch {
      // Nothing was saved.
    }
  }

  private answer(q: number, value: Answer) {
    this.answers[this.step][q] = value;
    this.save();
    this.requestUpdate();
  }

  private confirm(id: string, on: boolean) {
    this.confirmed = [...this.confirmed.filter((c) => c !== id), ...(on ? [id] : [])];
    this.save();
  }

  /** Why the form cannot be started or sent yet, if anything holds it. */
  private blocked(): 'blockedUnmet' | 'blockedConfirm' | null {
    const strict = this.requirements.filter((r) => r.strict);
    const refused = this.data!.can_apply === false;
    if (refused || strict.some((r) => r.status === 'unmet')) return 'blockedUnmet';
    if (strict.some((r) => r.type === 'custom' && !this.confirmed.includes(r.id))) {
      return 'blockedConfirm';
    }
    return null;
  }

  // ------------------------------------------------------------ navigation

  private go(stage: Stage, step = 0, question: number | null = null) {
    const rank = (s: Stage, n: number) => (s === 'intro' ? -1 : s === 'form' ? n : 99);
    this.backwards = rank(stage, step) < rank(this.stage, this.step);
    this.stage = stage;
    this.step = step;
    this.missing = false;
    this.updateComplete.then(() => {
      if (question !== null) {
        this.reveal(question);
        return;
      }
      if (this.getBoundingClientRect().top < 0) this.scrollIntoView({block: 'start'});
      this.querySelector<HTMLElement>('[data-title]')?.focus({preventScroll: true});
    });
  }

  /** Brings one question to the middle of the screen and focuses its field. */
  private async reveal(q: number) {
    const question = this.querySelector<HTMLElement>(`[data-q="${q}"]`);
    if (!question) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    question.closest('.card')!.scrollIntoView(
      {block: 'center', behavior: calm ? 'auto' : 'smooth'});
    const field = question.querySelector<HTMLElement & {updateComplete?: Promise<unknown>}>(
      'md-outlined-text-field, md-radio, md-checkbox');
    await field?.updateComplete;
    // On a touch screen, focusing a text field would throw the keyboard up.
    if (field?.tagName === 'MD-OUTLINED-TEXT-FIELD' && !matchMedia('(pointer: fine)').matches) {
      return;
    }
    field?.focus({preventScroll: true});
  }

  /** What is wrong with one answer, if anything. The bot checks it again. */
  private problem(question: Question, answer: Answer): 'required' | 'numberInvalid' | null {
    if (Array.isArray(answer)) return question.required && !answer.length ? 'required' : null;
    const text = answer.trim();
    if (!text) return question.required ? 'required' : null;
    if (question.type === 'number' && (text.length > NUMBER_LENGTH || !NUMBER.test(text))) {
      return 'numberInvalid';
    }
    return null;
  }

  private firstProblem(step: number): number {
    return this.data!.form!.sections[step].questions.findIndex(
      (question, q) => !!this.problem(question, this.answers[step][q]));
  }

  private next() {
    const wrong = this.firstProblem(this.step);
    if (wrong >= 0) {
      this.missing = true;
      this.updateComplete.then(() => this.reveal(wrong));
      return;
    }
    this.error = null;
    const last = this.step + 1 >= this.data!.form!.sections.length;
    if (this.fromReview || last) {
      this.fromReview = false;
      this.go('review');
    } else {
      this.go('form', this.step + 1);
    }
  }

  private back() {
    this.fromReview = false;
    if (this.stage === 'review') this.go('form', this.data!.form!.sections.length - 1);
    else if (this.step > 0) this.go('form', this.step - 1);
    else this.go('intro');
  }

  private edit(step: number, q: number) {
    this.fromReview = true;
    this.go('form', step, q);
  }

  /** The API's error code, when the page has words for it. */
  private async code(response: Response): Promise<string> {
    const body = (await response.json().catch(() => ({}))) as {error?: string};
    const known = window.moddyI18n?.dict[`job.errors.${body.error}`] !== undefined;
    return known ? body.error! : response.status === 403 ? 'account_suspended' : 'generic';
  }

  private async send() {
    if (this.sending || this.blocked()) return;
    this.sending = true;
    this.error = null;
    let code = 'generic';
    try {
      const custom = this.requirements.filter((r) => r.type === 'custom').map((r) => r.id);
      const response = await fetch(this.url(), {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          version: this.data!.form!.version,
          answers: this.answers,
          confirmed: this.confirmed.filter((id) => custom.includes(id)),
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (response.ok) {
        this.forget();
        this.sending = false;
        this.go('sent');
        return;
      }
      if (response.status === 401) {
        this.sending = false;
        this.view = 'signedOut';
        return;
      }
      code = await this.code(response);
    } catch (error) {
      console.error('Job page:', error);
    }
    this.sending = false;
    if (code === 'confirmation_missing') this.go('intro');
    if (STALE.includes(code)) {
      await this.load();
      // The answer was slow but the application did arrive.
      if (code === 'bot_timeout' && this.data?.state === 'pending') {
        this.forget();
        return;
      }
    }
    this.error = code;
  }

  private async withdraw() {
    if (this.sending) return;
    this.sending = true;
    this.error = null;
    let code = 'generic';
    try {
      const response = await fetch(this.url(), {
        method: 'DELETE',
        credentials: 'include',
        signal: AbortSignal.timeout(45000),
      });
      if (response.ok) {
        this.sending = false;
        this.confirming = false;
        this.go('withdrawn');
        return;
      }
      if (response.status === 401) {
        this.sending = false;
        this.view = 'signedOut';
        return;
      }
      code = await this.code(response);
    } catch (error) {
      console.error('Job page:', error);
    }
    this.sending = false;
    this.confirming = false;
    if (STALE.includes(code)) await this.load();
    this.error = code;
  }

  private signIn() {
    signInWithDiscord(location.href);
  }

  private async switchAccount() {
    await logout();
    this.signIn();
  }

  // ---------------------------------------------------------------- render

  render() {
    if (this.view === 'loading') {
      return html`<div class="flow-loading" role="status" aria-label=${this.t('loading')}>
        <md-circular-progress indeterminate></md-circular-progress>
      </div>`;
    }
    if (this.view === 'signedOut') {
      return this.notice('hexagon', 'tone-solid', 'work', this.t('signInTitle'),
        this.t('signInText'),
        html`<md-filled-button @click=${this.signIn}>${this.t('signIn')}</md-filled-button>`);
    }
    if (this.view === 'wrongAccount') {
      return this.notice('octagon', 'tone-tertiary', 'person_off', this.t('wrongTitle'),
        this.t('wrongText', {user: `@${this.user?.username ?? ''}`}),
        html`<md-filled-button @click=${this.switchAccount}>${this.t('switchAccount')}</md-filled-button>`);
    }
    if (this.view === 'error') {
      return this.notice('pentagon', 'tone-secondary', 'cloud_off', this.t('errorTitle'),
        this.t('errorText'),
        html`<md-filled-button @click=${this.load}>${this.t('retry')}</md-filled-button>`);
    }
    const data = this.data!;
    if (data.state === 'not_member') {
      return this.notice('pentagon', 'tone-tertiary', 'group_off', this.t('notMemberTitle'),
        this.t('notMemberText'),
        html`<md-filled-button @click=${this.load}>${this.t('retry')}</md-filled-button>`);
    }
    if (data.state === 'not_found' || !data.position) {
      return this.notice('square', 'tone-secondary', 'search_off', this.t('notFoundTitle'),
        this.t('notFoundText'), this.homeButton());
    }
    if (this.stage === 'sent') return this.sent();
    if (this.stage === 'withdrawn') {
      return this.notice('diamond', 'tone-secondary', 'undo', this.t('withdrawnTitle'),
        this.t('withdrawnText', {server: this.server}),
        html`<md-filled-button @click=${this.load}>${this.t('backToPosition')}</md-filled-button>`);
    }
    if (this.stage === 'status') {
      if (DECIDED.includes(data.state)) return this.status(data.state as Decision);
      return this.notice('square', 'tone-secondary', 'event_busy', this.t('closedTitle'),
        this.t('closedText', {server: this.server, position: data.position.name}),
        this.homeButton());
    }
    const step = keyed(`${this.stage}:${this.step}`, html`
      <div class="flow-step ${this.backwards ? 'backwards' : ''}">
        ${this.stage === 'intro' ? this.intro()
          : this.stage === 'form' ? this.formStep()
          : this.review()}
      </div>`);
    return html`<div class="home flow-column">
      <div class="bento">
        ${this.stage === 'intro' ? nothing : this.formHead()}
        ${step}
      </div>
    </div>`;
  }

  private homeButton(): TemplateResult {
    const home = this.locale !== 'en' ? `/${this.locale.toLowerCase()}/` : '/';
    return html`<md-outlined-button href=${home}>${this.t('home')}</md-outlined-button>`;
  }

  /** A single centred card: sign in, errors, closed position. */
  private notice(polygon: string, tone: string, icon: string, title: string, text: string,
    actions: TemplateResult): TemplateResult {
    return html`<div class="home flow-column flow-center">
      <div class="bento">
        ${card('flow-notice', html`
          ${shape(polygon, tone, icon)}
          <h1 tabindex="-1" data-title>${title}</h1>
          <p>${text}</p>
          <div class="card-actions">${actions}</div>
        `)}
      </div>
    </div>`;
  }

  private serverHead(): TemplateResult {
    const icon = this.data!.guild?.icon_url;
    return html`<div class="flow-server">
      ${icon
        ? html`<img src=${icon} alt="" width="48" height="48" />`
        : shape('square', 'small tone-secondary', 'groups')}
      <strong>${this.server}</strong>
    </div>`;
  }

  private errorBanner() {
    if (!this.error) return nothing;
    return html`<p class="flow-error" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span>${this.t(`errors.${this.error}`)}</span>
    </p>`;
  }

  private panel(title: string, text: string) {
    if (!text) return nothing;
    return html`<div class="panel flow-reply">
      <strong>${title}</strong>
      <span class="flow-answer">${text}</span>
    </div>`;
  }

  // ----------------------------------------------------------------- intro

  private fact(icon: string, text: string): TemplateResult {
    return html`<li><span class="material-symbols-outlined" aria-hidden="true">${icon}</span>
      <span>${text}</span></li>`;
  }

  /** An earlier application on this position, when the member may apply again. */
  private previous() {
    const last = this.data!.last;
    if (!last) return nothing;
    const title = this.t({
      accepted: 'previousAccepted',
      refused: 'previousRefused',
      expired: 'previousExpired',
      withdrawn: 'previousWithdrawn',
    }[last.status]);
    return card('flow-previous', last.decision_reason
      ? html`<strong>${title}</strong><span class="flow-answer">${last.decision_reason}</span>`
      : html`<p>${title}</p>`);
  }

  private requirementLabel(r: Requirement): string {
    const roles = (r.role_names ?? []).join(', ');
    const min = this.number(r.min ?? 0);
    switch (r.type) {
      case 'custom':
        return r.text ?? '';
      case 'balance': {
        const currency = typeof r.currency === 'string' ? r.currency : r.currency?.name;
        return this.t('req.balance', {n: min, currency: currency ?? this.t('req.money')});
      }
      case 'server_days':
      case 'account_days':
        return this.t(`req.${r.type}`, {duration: this.duration(r.min ?? 0)});
      case 'no_sanction':
        return r.days
          ? this.t('req.no_sanction', {duration: this.duration(r.days)})
          : this.t('req.no_sanction_ever');
      case 'cooldown':
        return this.t('req.cooldown', {duration: this.duration(r.days ?? 0)});
      default:
        return this.t(`req.${r.type}`, {n: min, roles});
    }
  }

  private requirement(r: Requirement): TemplateResult {
    const custom = r.type === 'custom';
    const optional = r.strict ? nothing
      : html`<span class="flow-tag">${this.t('indicative')}</span>`;
    if (custom) {
      return html`<li class="flow-req confirm">
        <label>
          <md-checkbox touch-target="wrapper" .checked=${this.confirmed.includes(r.id)}
            @change=${(event: Event) =>
              this.confirm(r.id, (event.target as HTMLInputElement).checked)}></md-checkbox>
          <span class="flow-req-body">
            <span>${this.requirementLabel(r)}</span>
            <small>${this.t('reqStatus.confirm')}</small>
          </span>
        </label>
        ${optional}
      </li>`;
    }
    const status = r.status === 'met' || r.status === 'unmet' ? r.status : 'unknown';
    const timed = r.type === 'server_days' || r.type === 'account_days';
    const current = status === 'unmet' && typeof r.current === 'number' && r.type !== 'cooldown'
      && r.type !== 'no_sanction'
      ? timed ? this.duration(r.current) : this.number(r.current)
      : null;
    return html`<li class="flow-req ${status} ${r.strict ? 'strict' : ''}">
      <span class="flow-mark" aria-hidden="true">
        <span class="material-symbols-outlined">${REQUIREMENT_ICONS[status]}</span>
      </span>
      <span class="flow-req-body">
        <span>${this.requirementLabel(r)}</span>
        <small>${this.t(`reqStatus.${status}`)}${current === null ? ''
          : ` · ${this.t('current', {value: current})}`}</small>
      </span>
      ${optional}
    </li>`;
  }

  private intro(): TemplateResult {
    const {position, form} = this.data!;
    const started = this.answers.some((step) =>
      step.some((answer) => (Array.isArray(answer) ? answer.length : answer.trim())));
    const blocked = this.blocked();
    const pages = form!.sections.length;
    return html`
      ${card('flow-head flow-hero', html`
        <div class="flow-band"></div>
        ${this.serverHead()}
        <h1 tabindex="-1" data-title>${position!.name}</h1>
        ${position!.description
          ? html`<p class="flow-text">${position!.description}</p>` : nothing}
        <ul class="flow-facts">
          ${position!.places
            ? this.fact('group', this.t('places', {count: this.number(position!.places)}))
            : nothing}
          ${position!.closes_at
            ? this.fact('event', this.t('closesAt', {date: this.date(position!.closes_at)}))
            : nothing}
          ${this.fact('description', this.t(pages === 1 ? 'pageOne' : 'pageMany', {count: pages}))}
        </ul>
      `)}
      ${this.previous()}
      ${this.requirements.length ? card('flow-conditions', html`
        <h2>${this.t('conditions')}</h2>
        <ul class="flow-reqs">${this.requirements.map((r) => this.requirement(r))}</ul>
      `) : nothing}
      ${card('flow-start', html`
        <p>${this.t('shared', {server: this.server})}</p>
        <p class="flow-small">${this.t('introSaved')}</p>
        ${this.errorBanner()}
        ${blocked ? html`<p class="flow-blocked" id="blocked" role="status">
          <span class="material-symbols-outlined" aria-hidden="true">lock</span>
          <span>${this.t(blocked)}</span></p>` : nothing}
        <div class="card-actions end">
          <md-filled-button ?disabled=${!!blocked} aria-describedby=${blocked ? 'blocked' : nothing}
            @click=${() => this.go('form')}>
            ${this.t(started ? 'resume' : 'start')}
          </md-filled-button>
        </div>
      `)}
    `;
  }

  // ------------------------------------------------------------------ form

  /** Stays in place from one page to the next, so the bar moves. */
  private formHead(): TemplateResult {
    const sections = this.data!.form!.sections;
    const review = this.stage === 'review';
    const total = sections.length + 1;
    const current = review ? total : this.step + 1;
    const title = review ? this.t('reviewTitle') : sections[this.step].title;
    const text = review ? this.t('reviewText') : sections[this.step].description;
    // The intro announces the pages to fill in: the review isn't one of them.
    const progress = review ? title : this.t('progress', {current, total: total - 1});
    return card('flow-head', html`
      <div class="flow-band"></div>
      <div class="flow-context">
        ${this.serverHead()}
        <span>${this.data!.position!.name}</span>
      </div>
      ${keyed(current, html`<div class="flow-title">
        <h2 tabindex="-1" data-title>${title}</h2>
        ${text ? html`<p class="flow-text">${text}</p>` : nothing}
      </div>`)}
      <div class="flow-progress">
        ${review ? nothing : html`<span>${progress}</span>`}
        <md-linear-progress value=${current / total} aria-label=${progress}></md-linear-progress>
      </div>
    `);
  }

  private textField(question: Question, q: number, wrong: boolean): TemplateResult {
    const form = this.data!.form!;
    const long = question.type === 'long';
    const number = question.type === 'number';
    return html`<md-outlined-text-field type=${long ? 'textarea' : 'text'} rows=${long ? 4 : 1}
      inputmode=${number ? 'decimal' : 'text'}
      maxlength=${long ? form.max_long : number ? -1 : form.max_short}
      aria-label=${question.label}
      placeholder=${this.t(number ? 'number' : 'answer')}
      .value=${this.answers[this.step][q] as string} ?error=${wrong}
      @input=${(event: Event) => this.answer(q, (event.target as HTMLInputElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === 'Enter' && !long) {
          event.preventDefault();
          this.next();
        }
      }}></md-outlined-text-field>`;
  }

  private choices(question: Question, q: number): TemplateResult {
    const answer = this.answers[this.step][q];
    const several = question.type === 'multiple';
    const scale = question.type === 'scale';
    const choices = question.type === 'yes_no'
      ? [['yes', this.t('yes')], ['no', this.t('no')]]
      : (scale ? SCALE : question.choices).map((choice) => [choice, choice]);
    const name = `q-${this.step}-${q}`;
    return html`<div class=${scale ? 'flow-scale' : 'flow-options'}>
      ${choices.map(([value, label]) => html`<label class="flow-option ${
        (several ? (answer as string[]).includes(value) : answer === value) ? 'picked' : ''}">
        ${several
          ? html`<md-checkbox touch-target="wrapper"
              .checked=${(answer as string[]).includes(value)}
              @change=${(event: Event) => {
                const on = (event.target as HTMLInputElement).checked;
                const picked = this.answers[this.step][q] as string[];
                // Kept in the order of the choices, whatever was ticked first.
                this.answer(q, question.choices.filter((choice) =>
                  choice === value ? on : picked.includes(choice)));
              }}></md-checkbox>`
          : html`<md-radio touch-target="wrapper" name=${name} value=${value}
              aria-label=${label} .checked=${answer === value}
              @change=${() => this.answer(q, value)}></md-radio>`}
        <span>${label}</span>
      </label>`)}
    </div>
    ${!several && !question.required && answer
      ? html`<md-text-button class="flow-clear" @click=${() => this.answer(q, '')}>
          ${this.t('clear')}
        </md-text-button>`
      : nothing}`;
  }

  private question(question: Question, q: number): TemplateResult {
    const problem = this.missing ? this.problem(question, this.answers[this.step][q]) : null;
    const picked = PICKED.includes(question.type);
    return card(`flow-question-card ${problem ? 'wrong' : ''}`, html`
      <div class="flow-question" data-q=${q} role="group" aria-labelledby="label-${q}">
        <div class="flow-label">
          <strong id="label-${q}">${question.label}${question.required
            ? html`<span class="flow-required" title=${this.t('requiredMark')}>\u00a0*</span>` : nothing}</strong>
          ${question.help ? html`<span class="flow-help">${question.help}</span>` : nothing}
        </div>
        ${picked ? this.choices(question, q) : this.textField(question, q, !!problem)}
        ${problem ? html`<span class="flow-field-error" role="alert">
          <span class="material-symbols-outlined" aria-hidden="true">error</span>
          ${this.t(problem)}</span>` : nothing}
      </div>
    `);
  }

  private formStep(): TemplateResult {
    const section = this.data!.form!.sections[this.step];
    const required = section.questions.some((question) => question.required);
    return html`
      <div class="flow-questions" @keydown=${(event: KeyboardEvent) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) this.next();
      }}>
        ${section.questions.map((question, q) => this.question(question, q))}
      </div>
      ${required ? html`<p class="flow-legend">${this.t('requiredLegend')}</p>` : nothing}
      ${this.errorBanner()}
      <div class="flow-nav">
        <md-outlined-button @click=${this.back}>${this.t('back')}</md-outlined-button>
        <md-filled-button @click=${this.next}>
          ${this.t(this.fromReview ? 'toReview' : 'next')}
        </md-filled-button>
      </div>
    `;
  }

  private shown(question: Question, answer: Answer): string {
    if (Array.isArray(answer)) return answer.join(', ') || this.t('noAnswer');
    if (!answer.trim()) return this.t('noAnswer');
    if (question.type === 'scale') return this.t('outOf', {value: answer});
    return question.type === 'yes_no' ? this.t(answer) : answer;
  }

  private review(): TemplateResult {
    const form = this.data!.form!;
    const blocked = this.blocked();
    return html`
      ${form.sections.map((section, s) => card('flow-review', html`
        <h3>${section.title}</h3>
        ${section.questions.map((question, q) => html`
          <div class="flow-reviewed">
            <div>
              <span class="flow-asked">${question.label}</span>
              <span class="flow-answer">${this.shown(question, this.answers[s][q])}</span>
            </div>
            <md-text-button ?disabled=${this.sending} @click=${() => this.edit(s, q)}
              aria-label="${this.t('edit')} : ${question.label}">
              ${this.t('edit')}
            </md-text-button>
          </div>`)}
      `))}
      <p class="flow-legend">${this.t('shared', {server: this.server})}</p>
      ${this.errorBanner()}
      ${blocked ? html`<p class="flow-blocked" role="status">
        <span class="material-symbols-outlined" aria-hidden="true">lock</span>
        <span>${this.t(blocked)}</span></p>` : nothing}
      <div class="flow-nav">
        <md-outlined-button ?disabled=${this.sending} @click=${this.back}>
          ${this.t('back')}
        </md-outlined-button>
        <md-filled-button ?disabled=${this.sending || !!blocked} @click=${this.send}>
          ${this.t(this.sending ? 'sending' : 'send')}
        </md-filled-button>
      </div>
      ${this.sending ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
    `;
  }

  // ---------------------------------------------------------------- status

  /** What happens after sending: sent, read by the team, decided. */
  private timeline(reached: number): TemplateResult {
    const email = this.user?.email;
    const steps = [
      [this.t('stepSent'), this.t('stepSentText')],
      [this.t('stepReview'), this.t('stepReviewText')],
      [this.t('stepDecision'),
        email ? this.t('stepDecisionText', {email}) : this.t('stepDecisionNoEmail')],
    ];
    const icons = ['send', 'hourglass_top', 'mail'];
    return html`<div class="rows flow-rows">
      ${steps.map(([title, text], index) => html`
        <div class="row">
          ${shape(index === 2 ? 'pentagon' : index === 1 ? 'diamond' : 'octagon',
            index < reached ? 'small tone-solid' : 'small tone-secondary',
            index < reached ? 'check' : icons[index])}
          <span class="row-body"><strong>${title}</strong><span>${text}</span></span>
        </div>`)}
    </div>`;
  }

  /** The confirmation page, right after sending. */
  private sent(): TemplateResult {
    return html`<div class="home flow-column flow-center">
      <div class="bento">
        ${card('flow-notice flow-sent', html`
          <div class="flow-burst" aria-hidden="true">
            ${shape('pentagon', 'small tone-tertiary', 'mail')}
            ${shape('octagon', 'tone-solid', 'check')}
            ${shape('diamond', 'small tone-secondary', 'work')}
          </div>
          <h1 tabindex="-1" data-title>${this.t('sentTitle')}</h1>
          <p>${this.t('sentText', {server: this.server})}</p>
          ${this.timeline(1)}
          <p class="flow-small">${this.t('keepLink')}</p>
          <div class="card-actions">
            <md-filled-button @click=${this.load}>${this.t('follow')}</md-filled-button>
            ${this.homeButton()}
          </div>
        `)}
      </div>
    </div>`;
  }

  /** Where an application that was already sent stands. */
  private status(current: Decision): TemplateResult {
    const {last, position} = this.data!;
    const pending = current === 'pending';
    return html`<div class="home flow-column flow-center">
      <div class="bento">
        ${card('flow-head flow-status', html`
          <div class="flow-band"></div>
          <div class="flow-context">
            ${this.serverHead()}
            <span>${position!.name}</span>
          </div>
          <span class="flow-state ${current}">
            <span class="material-symbols-outlined" aria-hidden="true">${STATE_ICONS[current]}</span>
            ${this.t(`state.${current}`)}
          </span>
          <h1 tabindex="-1" data-title>${this.t(`${current}Title`)}</h1>
          <p>${this.t(`${current}Text`, {server: this.server})}</p>
          ${this.errorBanner()}
          ${pending ? this.timeline(1) : this.panel(this.t('teamReply'), last?.decision_reason ?? '')}
          ${pending ? html`<p class="flow-small">${this.t('keepLink')}</p>` : nothing}
          <div class="card-actions ${pending ? 'flow-nav' : 'end'}">
            ${pending
              ? html`<md-text-button class="flow-danger" @click=${() => (this.confirming = true)}>
                    ${this.t('withdraw')}
                  </md-text-button>
                  <md-outlined-button @click=${this.load}>${this.t('refresh')}</md-outlined-button>`
              : this.homeButton()}
          </div>
        `)}
      </div>
      ${pending ? this.withdrawDialog() : nothing}
    </div>`;
  }

  private withdrawDialog(): TemplateResult {
    // The wrapper keeps the dialog's scrim above the cards' corner pieces.
    return html`<div class="flow-overlay"><md-dialog class="flow-dialog" ?open=${this.confirming}
      @cancel=${(event: Event) => this.sending && event.preventDefault()}
      @closed=${() => (this.confirming = false)}>
      <div slot="headline">${this.t('withdrawAsk')}</div>
      <div slot="content">${this.t('withdrawAskText')}</div>
      <div slot="actions">
        <md-text-button ?disabled=${this.sending} @click=${() => (this.confirming = false)}>
          ${this.t('keep')}
        </md-text-button>
        <md-filled-button class="flow-danger-fill" ?disabled=${this.sending} @click=${this.withdraw}>
          ${this.t(this.sending ? 'withdrawing' : 'withdraw')}
        </md-filled-button>
      </div>
    </md-dialog></div>`;
  }
}
