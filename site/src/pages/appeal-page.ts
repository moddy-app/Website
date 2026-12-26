/**
 * @license
 * Copyright 2026 Moddy App
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The sanction appeal page, `/appels/{server}/{member}` (site/appeals.html).
 *
 * The link is sent in DM with the sanction. It only holds two public ids, so
 * the member signs in with Discord and the API serves nothing to any other
 * account. The bot owns every rule (who may appeal, the delay after a
 * refusal); this page only shows what it answers.
 *
 * Rendered in the light DOM so the site's cards, shapes and bento apply.
 */

import '@material/web/button/filled-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/progress/circular-progress.js';
import '@material/web/progress/linear-progress.js';
import '@material/web/textfield/outlined-text-field.js';

import {html, LitElement, nothing, type TemplateResult} from 'lit';
import {customElement, state} from 'lit/decorators.js';
import {keyed} from 'lit/directives/keyed.js';

import {getSession, logout, signInWithDiscord, type User} from '../utils/auth.js';
import {API_URL} from '../utils/config.js';

type ItemState = 'open' | 'pending' | 'refused' | 'accepted';

interface Item {
  state: ItemState;
  type: 'ban' | 'tempban' | 'mute' | 'warn';
  reference: string;
  reason: string | null;
  created_at: string | null;
  expires_at: string | null;
  submitted_at?: string | null;
  decided_at?: string | null;
  decision_reason?: string | null;
  next_appeal_at?: string | null;
  invite_url?: string | null;
}

interface Form {
  version: string;
  max_length: number;
  sections: {title: string; questions: string[]}[];
}

interface PageData {
  guild: {id: string; name: string; icon_url: string | null} | null;
  items: Item[];
  form: Form | null;
}

interface Draft {
  version: string;
  answers: string[][];
  /** The questions these answers were written for (absent in old drafts). */
  questions?: string[][];
}

type View = 'loading' | 'signedOut' | 'wrongAccount' | 'error' | 'empty' | 'ready';
type Stage = 'status' | 'intro' | 'form' | 'review' | 'sent';

declare global {
  interface Window {
    moddyI18n?: {code: string; lang: string; dict: Record<string, string>};
  }
}

const PATH = /^\/appels\/(\d{15,20})\/(\d{15,20})\/?$/;

/** How long the bot makes the invite of an accepted appeal last. */
const INVITE_LIFETIME = 7 * 24 * 60 * 60 * 1000;

/** Errors after which what the page shows is out of date. */
const STALE = [
  'already_pending', 'too_soon', 'sanction_over', 'not_appealable', 'inactive', 'form_changed',
  'case_not_found',
];

const STATE_ICONS: Record<ItemState, string> = {
  open: 'gavel',
  pending: 'hourglass_top',
  refused: 'close',
  accepted: 'check',
};

const CAPS = html`<span class="edge-caps" aria-hidden="true"><i class="cap-top"><b class="tl"></b><b class="tr"></b></i><span class="own"><b class="tl"></b><b class="tr"></b><b class="bl"></b><b class="br"></b></span><i class="cap-bottom"><b class="bl"></b><b class="br"></b></i></span>`;

function card(classes: string, content: unknown): TemplateResult {
  return html`<section class="card ${classes}">${CAPS}${content}</section>`;
}

function shape(polygon: string, tone: string, icon: string): TemplateResult {
  return html`<span class="shape shape-${polygon} ${tone}" aria-hidden="true"><span class="material-symbols-outlined">${icon}</span></span>`;
}

@customElement('appeal-flow')
export class AppealFlow extends LitElement {
  @state() private view: View = 'loading';
  @state() private stage: Stage = 'status';
  @state() private step = 0;
  @state() private data: PageData | null = null;
  @state() private selected: string | null = null;
  @state() private answers: string[][] = [];
  @state() private missing = false;
  @state() private sending = false;
  @state() private error: string | null = null;
  /** The step was opened from the review page: its button leads back there. */
  @state() private editing = false;

  /** The last draft typed in this tab, for when localStorage is refused. */
  private draft: {key: string; value: Draft} | null = null;

  private user: User | null = null;
  private guildId = '';
  private userId = '';

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    const match = PATH.exec(location.pathname);
    if (!match) {
      this.view = 'empty';
      return;
    }
    [, this.guildId, this.userId] = match;
    this.load();
  }

  // ----------------------------------------------------------------- texts

  private t(key: string, values: Record<string, string | number> = {}): string {
    let text = window.moddyI18n?.dict[`appeal.${key}`] ?? key;
    for (const [name, value] of Object.entries(values)) {
      text = text.split(`{${name}}`).join(String(value));
    }
    return text;
  }

  private format(value: string | number | null | undefined,
    options: Intl.DateTimeFormatOptions): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(window.moddyI18n?.lang ?? 'en', options).format(date);
  }

  private date(iso: string | null | undefined): string {
    return this.format(iso, {dateStyle: 'long'});
  }

  /** With the time, wherever an hour matters (a timeout can last minutes). */
  private dateTime(value: string | number | null | undefined): string {
    return this.format(value, {dateStyle: 'long', timeStyle: 'short'});
  }

  // ------------------------------------------------------------------ data

  private get item(): Item | null {
    return this.data?.items.find((i) => i.reference === this.selected) ?? null;
  }

  private get server(): string {
    return this.data?.guild?.name ?? '';
  }

  private url(): string {
    return `${API_URL}/appeals/${this.guildId}/${this.userId}`;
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
      console.error('Appeal page:', error);
      this.view = 'error';
      return;
    }
    const items = this.data.items;
    if (!items.length) {
      this.view = 'empty';
      return;
    }
    this.view = 'ready';
    const keep = items.some((i) => i.reference === this.selected);
    if (!keep) this.selected = items.length === 1 ? items[0].reference : null;
    this.open(this.selected);
  }

  private open(reference: string | null) {
    this.selected = reference;
    this.step = 0;
    this.missing = false;
    this.editing = false;
    const item = this.item;
    this.stage = item?.state === 'open' && this.data?.form ? 'intro' : 'status';
    if (this.stage === 'intro') this.restore();
  }

  // ----------------------------------------------------------------- draft

  private draftKey(): string {
    return `moddy-appeal:${this.guildId}:${this.userId}:${this.selected}`;
  }

  private restore() {
    const form = this.data!.form!;
    const key = this.draftKey();
    let saved: Draft | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null;
    } catch {
      saved = null;
    }
    if (!saved && this.draft?.key === key) saved = this.draft.value;

    if (saved?.version === form.version) {
      this.answers = form.sections.map((section, s) =>
        section.questions.map((_, q) => String(saved!.answers?.[s]?.[q] ?? '')),
      );
      return;
    }
    // The server changed its form: an answer follows its question, word for
    // word. Anything else is asked again.
    const kept = new Map<string, string[]>();
    saved?.questions?.forEach((questions, s) =>
      questions.forEach((question, q) => {
        const answer = String(saved!.answers?.[s]?.[q] ?? '');
        kept.set(question, [...(kept.get(question) ?? []), answer]);
      }),
    );
    this.answers = form.sections.map((section) =>
      section.questions.map((question) => kept.get(question)?.shift() ?? ''),
    );
  }

  private save() {
    const form = this.data!.form!;
    const value: Draft = {
      version: form.version,
      answers: this.answers,
      questions: form.sections.map((section) => section.questions),
    };
    this.draft = {key: this.draftKey(), value};
    try {
      localStorage.setItem(this.draftKey(), JSON.stringify(value));
    } catch {
      // Private browsing: the answers only live as long as the tab.
    }
  }

  private forget() {
    this.draft = null;
    try {
      localStorage.removeItem(this.draftKey());
    } catch {
      // Nothing was saved.
    }
  }

  // ------------------------------------------------------------ navigation

  private go(stage: Stage, step = 0) {
    this.stage = stage;
    this.step = step;
    this.missing = false;
    this.updateComplete.then(async () => {
      const main = this.querySelector<HTMLElement>('.appeal-main');
      if (main && main.getBoundingClientRect().top < 0) main.scrollIntoView({block: 'start'});
      const target = this.querySelector<HTMLElement & {updateComplete?: Promise<unknown>}>(
        '.appeal-main [data-focus]',
      );
      // On a touch screen, focusing a field would throw the keyboard up.
      if (!target || (target.updateComplete && !matchMedia('(pointer: fine)').matches)) return;
      await target.updateComplete;
      target.focus({preventScroll: true});
    });
  }

  private complete(step: number): boolean {
    return (this.answers[step] ?? []).every((answer) => answer.trim().length > 0);
  }

  private get firstIncomplete(): number {
    return this.data!.form!.sections.findIndex((_, step) => !this.complete(step));
  }

  private filled(step: number): boolean {
    return step < this.data!.form!.sections.length && this.complete(step);
  }

  /** Whether the member may jump to this step (the last one is the review). */
  private reachable(step: number): boolean {
    const first = this.firstIncomplete;
    return first === -1 || step <= first;
  }

  private jump(step: number) {
    this.error = null;
    this.editing = false;
    if (step < this.data!.form!.sections.length) this.go('form', step);
    else this.go('review');
  }

  /** Starts the form, or picks it up where the member left it. */
  private start() {
    const first = this.firstIncomplete;
    this.jump(first === -1 ? this.data!.form!.sections.length : first);
  }

  private async showMissing() {
    this.missing = true;
    await this.updateComplete;
    const field = this.querySelector<HTMLElement>('.appeal-main [data-missing]');
    if (!field) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    field.closest('.appeal-question')?.scrollIntoView({
      block: 'center',
      behavior: calm ? 'auto' : 'smooth',
    });
    field.focus({preventScroll: true});
  }

  private next() {
    if (!this.complete(this.step)) {
      this.showMissing();
      return;
    }
    const review = this.data!.form!.sections.length;
    this.jump(this.editing && this.reachable(review) ? review : this.step + 1);
  }

  private edit(step: number) {
    this.editing = true;
    this.go('form', step);
  }

  private back() {
    this.error = null;
    if (this.stage === 'review') this.go('form', this.data!.form!.sections.length - 1);
    else if (this.editing) this.jump(this.data!.form!.sections.length);
    else if (this.step > 0) this.go('form', this.step - 1);
    else this.go('intro');
  }

  private async send() {
    if (this.sending) return;
    this.sending = true;
    this.error = null;
    let code = 'generic';
    try {
      const response = await fetch(this.url(), {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          reference: this.selected,
          version: this.data!.form!.version,
          answers: this.answers,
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
      const body = (await response.json().catch(() => ({}))) as {error?: string};
      const known = window.moddyI18n?.dict[`appeal.errors.${body.error}`] !== undefined;
      code = known ? body.error! : response.status === 403 ? 'account_suspended' : 'generic';
    } catch (error) {
      console.error('Appeal page:', error);
    }
    this.sending = false;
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
      return html`<div class="appeal-loading" role="status" aria-label=${this.t('loading')}>
        <md-circular-progress indeterminate></md-circular-progress>
      </div>`;
    }
    if (this.view === 'signedOut') {
      return this.notice('hexagon', 'tone-solid', 'gavel', this.t('signInTitle'), this.t('signInText'),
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
    if (this.view === 'empty') {
      return this.notice('square', 'tone-secondary', 'task_alt', this.t('emptyTitle'),
        this.t('emptyText'), this.homeButton());
    }
    if (!this.item) return this.chooser();
    if (this.stage === 'sent') return this.sent();
    return html`<div class="home">
      <div class="bento appeal">
        ${this.summary(this.item)}
        ${card(`span-8 appeal-main ${this.stage === 'status' ? '' : 'in-form'}`, keyed(`${this.selected}:${this.stage}:${this.step}`,
          html`<div class="appeal-step">${this.main(this.item)}</div>`))}
      </div>
    </div>`;
  }

  private homeButton(): TemplateResult {
    const home = window.moddyI18n?.lang && window.moddyI18n.lang !== 'en'
      ? `/${window.moddyI18n.lang.toLowerCase()}/`
      : '/';
    return html`<md-outlined-button href=${home}>${this.t('home')}</md-outlined-button>`;
  }

  /** A single centred card: sign in, errors, nothing to show. */
  private notice(polygon: string, tone: string, icon: string, title: string, text: string,
    actions: TemplateResult): TemplateResult {
    return html`<div class="home appeal-narrow">
      <div class="bento">
        ${card('appeal-notice', html`
          ${shape(polygon, tone, icon)}
          <h1>${title}</h1>
          <p>${text}</p>
          <div class="card-actions">${actions}</div>
        `)}
      </div>
    </div>`;
  }

  private stateChip(value: ItemState): TemplateResult {
    return html`<span class="appeal-state ${value}">
      <span class="material-symbols-outlined" aria-hidden="true">${STATE_ICONS[value]}</span>
      ${this.t(`state.${value}`)}
    </span>`;
  }

  private serverHead(detail?: string): TemplateResult {
    const icon = this.data!.guild?.icon_url;
    return html`<div class="appeal-server">
      ${icon
        ? html`<img src=${icon} alt="" width="56" height="56" />`
        : shape('square', 'tone-secondary', 'groups')}
      <span>
        <strong>${this.server}</strong>
        ${detail ? html`<small>${detail}</small>` : nothing}
      </span>
    </div>`;
  }

  private chooser(): TemplateResult {
    return html`<div class="home appeal-narrow">
      <div class="bento">
        ${card('', html`
          ${this.serverHead()}
          <h1>${this.t('chooseTitle')}</h1>
          <p>${this.t('chooseText')}</p>
          <div class="appeal-choices">
            ${this.data!.items.map((item) => html`
              <button type="button" class="appeal-choice" @click=${() => this.open(item.reference)}>
                <span class="appeal-choice-body">
                  <strong>${this.t(`type.${item.type}`)}</strong>
                  <span>${item.reason || this.t('noReason')}</span>
                  <small>${this.date(item.created_at)}</small>
                </span>
                ${this.stateChip(item.state)}
                <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
              </button>`)}
          </div>
        `)}
      </div>
    </div>`;
  }

  /** The left card: which server, which sanction, and the steps of the form. */
  private summary(item: Item): TemplateResult {
    const form = this.data!.form;
    const inForm = this.stage === 'form' || this.stage === 'review';
    const current = this.stage === 'review' ? form?.sections.length ?? 0 : this.step;
    return card(`span-4 appeal-side ${inForm ? 'in-form' : ''}`, html`
      ${this.serverHead(this.t(`type.${item.type}`))}
      <dl class="appeal-facts">
        <div>
          <dt>${this.t('date')}</dt>
          <dd>${this.date(item.created_at)}</dd>
        </div>
        <div>
          <dt>${this.t('reason')}</dt>
          <dd>${item.reason || this.t('noReason')}</dd>
        </div>
        ${item.expires_at ? html`<div>
          <dt>${this.t('expires')}</dt>
          <dd>${this.dateTime(item.expires_at)}</dd>
        </div>` : nothing}
        <div>
          <dt>${this.t('reference')}</dt>
          <dd><code>${item.reference}</code></dd>
        </div>
      </dl>
      ${inForm && form ? html`
        <ol class="appeal-steps">
          ${[...form.sections.map((s) => s.title), this.t('reviewStep')].map((title, index) => html`
            <li class=${index === current ? 'current' : this.filled(index) ? 'done' : ''}>
              <button type="button" aria-current=${index === current ? 'step' : nothing}
                ?disabled=${this.sending || index === current || !this.reachable(index)}
                @click=${() => this.jump(index)}>
                <span class="appeal-dot">${this.stepMark(index, index === current)}</span>
                <span>${title}</span>
              </button>
            </li>`)}
        </ol>` : nothing}
      ${this.data!.items.length > 1 ? html`
        <div class="card-actions">
          <md-outlined-button @click=${() => this.open(null)}>${this.t('chooseAll')}</md-outlined-button>
        </div>` : nothing}
    `);
  }

  /** A check on what is filled in, a number on the rest, no number on the review. */
  private stepMark(index: number, current: boolean): TemplateResult | number {
    if (index === this.data!.form!.sections.length) {
      return html`<span class="material-symbols-outlined" aria-hidden="true">checklist</span>`;
    }
    if (current || !this.filled(index)) return index + 1;
    return html`<span class="material-symbols-outlined" aria-hidden="true">check</span>`;
  }

  private main(item: Item): TemplateResult {
    if (this.stage === 'intro') return this.intro();
    if (this.stage === 'form') return this.formStep();
    if (this.stage === 'review') return this.review();
    return this.status(item);
  }

  private errorBanner() {
    if (!this.error) return nothing;
    const changed = this.error === 'form_changed'; // nothing failed: a notice
    return html`<p class="appeal-error ${changed ? 'notice' : ''}" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">${changed ? 'info' : 'error'}</span>
      <span>${this.t(`errors.${this.error}`)}</span>
    </p>`;
  }

  private intro(): TemplateResult {
    const started = this.answers.some((step) => step.some((answer) => answer.trim()));
    return html`
      ${shape('hexagon', 'tone-solid', 'gavel')}
      <h1 tabindex="-1" data-focus>${this.t('introTitle')}</h1>
      <p>${this.t('introText')}</p>
      ${this.errorBanner()}
      <div class="rows appeal-rows">
        <div class="row">${shape('octagon', 'small', 'format_list_numbered')}
          <span>${this.t('introSteps', {count: this.data!.form!.sections.length})}</span></div>
        <div class="row">${shape('diamond', 'small tone-tertiary', 'schedule')}
          <span>${this.t('introOnce')}</span></div>
        <div class="row">${shape('pentagon', 'small tone-secondary', 'save')}
          <span>${this.t('introSaved')}</span></div>
      </div>
      <div class="card-actions end">
        <md-filled-button @click=${this.start}>
          ${this.t(started ? 'resume' : 'start')}
        </md-filled-button>
      </div>
    `;
  }

  /** Counts the steps to fill in, as the intro announced them. */
  private progress(current: number): TemplateResult {
    const total = this.data!.form!.sections.length;
    const label = current > total ? this.t('reviewStep') : this.t('progress', {current, total});
    return html`<div class="appeal-progress">
      <span>${label}</span>
      <span class="appeal-bar" aria-hidden="true">
        ${Array.from({length: total}, (_, i) => html`<i class=${i < current ? 'on' : ''}></i>`)}
      </span>
    </div>`;
  }

  private formStep(): TemplateResult {
    const form = this.data!.form!;
    const section = form.sections[this.step];
    return html`
      ${this.progress(this.step + 1)}
      <h2>${section.title}</h2>
      ${this.errorBanner()}
      <div class="appeal-questions" @keydown=${(event: KeyboardEvent) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) this.next();
      }}>
        ${section.questions.map((question, q) => {
          const answer = this.answers[this.step]?.[q] ?? '';
          const invalid = this.missing && !answer.trim();
          return html`<div class="appeal-question">
            <span aria-hidden="true">${question}</span>
            <md-outlined-text-field type="textarea" rows="4" maxlength=${form.max_length}
              aria-label=${question} placeholder=${this.t('answer')} ?data-focus=${q === 0}
              .value=${answer} ?error=${invalid} ?data-missing=${invalid} error-text=${this.t('required')}
              @input=${(event: Event) => {
                this.answers[this.step][q] = (event.target as HTMLInputElement).value;
                this.save();
                this.requestUpdate();
              }}></md-outlined-text-field>
          </div>`;
        })}
      </div>
      <div class="card-actions appeal-nav">
        <md-outlined-button @click=${this.back}>${this.t('back')}</md-outlined-button>
        <md-filled-button @click=${this.next}>
          ${this.t(this.editing ? 'backToReview' : 'next')}
        </md-filled-button>
      </div>
    `;
  }

  private review(): TemplateResult {
    const form = this.data!.form!;
    return html`
      ${this.progress(form.sections.length + 1)}
      <h2 tabindex="-1" data-focus>${this.t('reviewTitle')}</h2>
      <p>${this.t('reviewText')}</p>
      ${this.errorBanner()}
      <div class="appeal-review">
        ${form.sections.map((section, s) => html`
          <div class="panel">
            <div class="appeal-review-head">
              <strong>${section.title}</strong>
              <md-outlined-button ?disabled=${this.sending} @click=${() => this.edit(s)}>
                ${this.t('edit')}
              </md-outlined-button>
            </div>
            ${section.questions.map((question, q) => html`
              <div>
                <span class="appeal-asked">${question}</span>
                <span class="appeal-answer">${this.answers[s]?.[q]}</span>
              </div>`)}
          </div>`)}
      </div>
      <div class="card-actions appeal-nav">
        <md-outlined-button ?disabled=${this.sending} @click=${this.back}>
          ${this.t('back')}
        </md-outlined-button>
        <md-filled-button ?disabled=${this.sending} @click=${this.send}>
          ${this.t(this.sending ? 'sending' : 'send')}
        </md-filled-button>
      </div>
      ${this.sending ? html`<md-linear-progress indeterminate></md-linear-progress>` : nothing}
    `;
  }

  /** What happens after sending: sent, then read by the team, then decided. */
  private timeline(sentAt: string): TemplateResult {
    const email = this.user?.email;
    return html`<div class="rows appeal-rows">
      ${this.row(shape('octagon', 'small tone-solid', 'check'),
        this.t('stepSent'), sentAt)}
      ${this.row(shape('diamond', 'small', 'hourglass_top'),
        this.t('stepReview'), this.t('stepReviewText'))}
      ${this.row(shape('pentagon', 'small tone-secondary', 'mail'), this.t('stepDecision'),
        email ? this.t('stepDecisionText', {email}) : this.t('stepDecisionNoEmail'))}
    </div>`;
  }

  private row(icon: TemplateResult, title: string, text: string): TemplateResult {
    return html`<div class="row">
      ${icon}
      <span class="row-body"><strong>${title}</strong>${text ? html`<span>${text}</span>` : nothing}</span>
    </div>`;
  }

  /** The confirmation page, right after sending. */
  private sent(): TemplateResult {
    return html`<div class="home appeal-narrow">
      <div class="bento">
        ${card('appeal-notice appeal-sent', html`
          <div class="appeal-burst" aria-hidden="true">
            ${shape('pentagon', 'small tone-tertiary', 'mail')}
            ${shape('octagon', 'tone-solid', 'check')}
            ${shape('diamond', 'small tone-secondary', 'gavel')}
          </div>
          <h1>${this.t('sentTitle')}</h1>
          <p>${this.t('sentText')}</p>
          ${this.timeline(this.dateTime(Date.now()))}
          <p class="appeal-small">${this.t('keepLink')}</p>
          <div class="card-actions">
            <md-filled-button @click=${this.load}>${this.t('follow')}</md-filled-button>
            ${this.homeButton()}
          </div>
        `)}
      </div>
    </div>`;
  }

  /** Where an appeal that was already sent stands. */
  private status(item: Item): TemplateResult {
    if (item.state === 'pending') {
      return html`
        ${shape('diamond', 'tone-secondary', 'hourglass_top')}
        <h1>${this.t('pendingTitle')}</h1>
        <p>${this.t('pendingText')}</p>
        ${this.errorBanner()}
        ${this.timeline(this.dateTime(item.submitted_at))}
        <p class="appeal-small">${this.t('keepLink')}</p>
        <div class="card-actions end">
          <md-outlined-button @click=${this.load}>${this.t('refresh')}</md-outlined-button>
        </div>
      `;
    }
    if (item.state === 'refused') {
      return html`
        ${shape('octagon', 'tone-error', 'close')}
        <h1>${this.t('refusedTitle')}</h1>
        <p>${this.t('refusedText')}</p>
        ${this.errorBanner()}
        ${item.decision_reason ? html`<div class="panel appeal-reply">
          <strong>${this.t('teamReply')}</strong>
          <span class="appeal-answer">${item.decision_reason}</span>
        </div>` : nothing}
        <div class="rows appeal-rows">
          ${this.decided(item)}
          ${item.next_appeal_at
            ? this.row(shape('pentagon', 'small', 'event_repeat'),
              this.t('againTitle'), this.t('again', {date: this.dateTime(item.next_appeal_at)}))
            : nothing}
        </div>
        <div class="card-actions end">${this.homeButton()}</div>
      `;
    }
    if (item.state === 'accepted') return this.accepted(item);
    // An open sanction whose server removed its form in the meantime.
    return html`
      ${shape('square', 'tone-secondary', 'task_alt')}
      <h1>${this.t('emptyTitle')}</h1>
      <p>${this.t('errors.inactive')}</p>
      <div class="card-actions end">${this.homeButton()}</div>
    `;
  }

  private decided(item: Item) {
    const date = this.dateTime(item.decided_at);
    return date
      ? this.row(shape('diamond', 'small tone-secondary', 'event'), this.t('decidedTitle'), date)
      : nothing;
  }

  private accepted(item: Item): TemplateResult {
    const banned = item.type === 'ban' || item.type === 'tempban';
    const invite = item.invite_url?.startsWith('https://discord.') ? item.invite_url : null;
    const decided = item.decided_at ? new Date(item.decided_at).getTime() : NaN;
    const until = decided + INVITE_LIFETIME;
    const expired = until < Date.now(); // false when the date is unknown
    return html`
      ${shape('hexagon', 'tone-solid', 'check')}
      <h1>${this.t('acceptedTitle')}</h1>
      <p>${this.t(banned ? 'acceptedBan' : 'acceptedOther', {server: this.server})}</p>
      ${this.errorBanner()}
      <div class="rows appeal-rows">
        ${this.decided(item)}
        ${invite
          ? this.row(shape('pentagon', expired ? 'small tone-secondary' : 'small', 'link'),
            this.t(expired ? 'inviteExpired' : 'inviteTitle'),
            expired
              ? this.t('inviteExpiredText')
              : Number.isNaN(until)
                ? this.t('inviteNote')
                : this.t('inviteUntil', {date: this.dateTime(until)}))
          : nothing}
      </div>
      <div class="card-actions end">
        ${invite && !expired
          ? html`<md-filled-button href=${invite}>${this.t('rejoin')}</md-filled-button>`
          : this.homeButton()}
      </div>
    `;
  }
}
