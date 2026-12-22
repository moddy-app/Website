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
}

type View = 'loading' | 'signedOut' | 'wrongAccount' | 'error' | 'empty' | 'ready';
type Stage = 'status' | 'intro' | 'form' | 'review' | 'sent';

declare global {
  interface Window {
    moddyI18n?: {code: string; lang: string; dict: Record<string, string>};
  }
}

const PATH = /^\/appels\/(\d{15,20})\/(\d{15,20})\/?$/;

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

  private date(iso: string | null | undefined): string {
    if (!iso) return '';
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) return '';
    return new Intl.DateTimeFormat(window.moddyI18n?.lang ?? 'en', {dateStyle: 'long'})
      .format(value);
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
    let saved: Draft | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(this.draftKey()) ?? 'null') as Draft | null;
    } catch {
      saved = null;
    }
    const usable = saved?.version === form.version;
    this.answers = form.sections.map((section, s) =>
      section.questions.map((_, q) => (usable ? String(saved!.answers[s]?.[q] ?? '') : '')),
    );
  }

  private save() {
    try {
      const draft: Draft = {version: this.data!.form!.version, answers: this.answers};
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

  private next() {
    if (!this.complete(this.step)) {
      this.missing = true;
      return;
    }
    this.error = null;
    if (this.step + 1 < this.data!.form!.sections.length) this.go('form', this.step + 1);
    else this.go('review');
  }

  private back() {
    if (this.stage === 'review') this.go('form', this.data!.form!.sections.length - 1);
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
        ${card('span-8 appeal-main', keyed(`${this.selected}:${this.stage}:${this.step}`,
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

  private serverHead(): TemplateResult {
    const icon = this.data!.guild?.icon_url;
    return html`<div class="appeal-server">
      ${icon
        ? html`<img src=${icon} alt="" width="56" height="56" />`
        : shape('square', 'tone-secondary', 'groups')}
      <strong>${this.server}</strong>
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
      ${this.serverHead()}
      <dl class="appeal-facts">
        <div>
          <dt>${this.t(`type.${item.type}`)}</dt>
          <dd>${this.date(item.created_at)}</dd>
        </div>
        <div>
          <dt>${this.t('reason')}</dt>
          <dd>${item.reason || this.t('noReason')}</dd>
        </div>
        ${item.expires_at ? html`<div>
          <dt>${this.t('expires')}</dt>
          <dd>${this.date(item.expires_at)}</dd>
        </div>` : nothing}
        <div>
          <dt>${this.t('reference')}</dt>
          <dd><code>${item.reference}</code></dd>
        </div>
      </dl>
      ${inForm && form ? html`
        <ol class="appeal-steps">
          ${[...form.sections.map((s) => s.title), this.t('reviewStep')].map((title, index) => html`
            <li class=${index < current ? 'done' : index === current ? 'current' : ''}
              aria-current=${index === current ? 'step' : nothing}>
              <span class="appeal-dot">
                ${index < current
                  ? html`<span class="material-symbols-outlined" aria-hidden="true">check</span>`
                  : index + 1}
              </span>
              <span>${title}</span>
            </li>`)}
        </ol>` : nothing}
      ${this.data!.items.length > 1 ? html`
        <div class="card-actions">
          <md-outlined-button @click=${() => this.open(null)}>${this.t('chooseAll')}</md-outlined-button>
        </div>` : nothing}
    `);
  }

  private main(item: Item): TemplateResult {
    if (this.stage === 'intro') return this.intro();
    if (this.stage === 'form') return this.formStep();
    if (this.stage === 'review') return this.review();
    return this.status(item);
  }

  private errorBanner() {
    if (!this.error) return nothing;
    return html`<p class="appeal-error" role="alert">
      <span class="material-symbols-outlined" aria-hidden="true">error</span>
      <span>${this.t(`errors.${this.error}`)}</span>
    </p>`;
  }

  private intro(): TemplateResult {
    const started = this.answers.some((step) => step.some((answer) => answer.trim()));
    return html`
      ${shape('hexagon', 'tone-solid', 'gavel')}
      <h1 tabindex="-1" data-focus>${this.t('introTitle')}</h1>
      <p>${this.t('introText', {server: this.server})}</p>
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
        <md-filled-button @click=${() => this.go('form')}>
          ${this.t(started ? 'resume' : 'start')}
        </md-filled-button>
      </div>
    `;
  }

  private progress(current: number): TemplateResult {
    const total = this.data!.form!.sections.length + 1;
    return html`<div class="appeal-progress">
      <span>${this.t('progress', {current, total})}</span>
      <md-linear-progress value=${current / total}
        aria-label=${this.t('progress', {current, total})}></md-linear-progress>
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
              .value=${answer} ?error=${invalid} error-text=${this.t('required')}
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
        <md-filled-button @click=${this.next}>${this.t('next')}</md-filled-button>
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
              <md-outlined-button ?disabled=${this.sending} @click=${() => this.go('form', s)}>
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
    return html`<div class="rows appeal-rows">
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
    return html`<div class="home appeal-narrow">
      <div class="bento">
        ${card('appeal-notice appeal-sent', html`
          <div class="appeal-burst" aria-hidden="true">
            ${shape('pentagon', 'small tone-tertiary', 'mail')}
            ${shape('octagon', 'tone-solid', 'check')}
            ${shape('diamond', 'small tone-secondary', 'gavel')}
          </div>
          <h1>${this.t('sentTitle')}</h1>
          <p>${this.t('sentText', {server: this.server})}</p>
          ${this.timeline(1)}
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
    const server = this.server;
    if (item.state === 'pending') {
      return html`
        ${this.stateChip('pending')}
        <h1>${this.t('pendingTitle')}</h1>
        <p>${this.t('pendingText', {server})}</p>
        ${this.errorBanner()}
        ${this.timeline(1)}
        <p class="appeal-small">${this.t('keepLink')}</p>
        <div class="card-actions end">
          <md-outlined-button @click=${this.load}>${this.t('refresh')}</md-outlined-button>
        </div>
      `;
    }
    if (item.state === 'refused') {
      return html`
        ${this.stateChip('refused')}
        <h1>${this.t('refusedTitle')}</h1>
        <p>${this.t('refusedText', {server})}</p>
        ${this.errorBanner()}
        ${item.decision_reason ? html`<div class="panel appeal-reply">
          <strong>${this.t('teamReply')}</strong>
          <span class="appeal-answer">${item.decision_reason}</span>
        </div>` : nothing}
        ${item.next_appeal_at
          ? html`<p class="appeal-small">${this.t('again', {date: this.date(item.next_appeal_at)})}</p>`
          : nothing}
        <div class="card-actions end">${this.homeButton()}</div>
      `;
    }
    if (item.state === 'accepted') {
      const banned = item.type === 'ban' || item.type === 'tempban';
      const invite = item.invite_url?.startsWith('https://discord.') ? item.invite_url : null;
      return html`
        ${this.stateChip('accepted')}
        <h1>${this.t('acceptedTitle')}</h1>
        <p>${this.t(banned ? 'acceptedBan' : 'acceptedOther', {server})}</p>
        ${invite ? html`<p class="appeal-small">${this.t('inviteNote')}</p>` : nothing}
        <div class="card-actions end">
          ${invite
            ? html`<md-filled-button href=${invite}>${this.t('rejoin')}</md-filled-button>`
            : this.homeButton()}
        </div>
      `;
    }
    // An open sanction whose server removed its form in the meantime.
    return html`
      <h1>${this.t('emptyTitle')}</h1>
      <p>${this.t('errors.inactive')}</p>
    `;
  }
}
