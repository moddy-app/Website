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
 * Same cards and steps as the sanction appeal page, rendered in the light DOM.
 */

import '@material/web/button/filled-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/checkbox/checkbox.js';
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

type PositionState =
  'open' | 'closed' | 'pending' | 'accepted' | 'refused' | 'not_member' | 'not_found';
type Decision = 'pending' | 'accepted' | 'refused';
type QuestionType = 'short' | 'long' | 'number' | 'yes_no' | 'single' | 'multiple';

interface Question {
  label: string;
  type: QuestionType;
  required: boolean;
  choices: string[];
}

interface Form {
  version: string;
  max_short: number;
  max_long: number;
  sections: {title: string; description: string; questions: Question[]}[];
}

interface PageData {
  state: PositionState;
  guild: {id: string; name: string; icon_url: string | null} | null;
  position: {
    name: string;
    slug: string;
    description: string;
    conditions: string;
    places: number | null;
  } | null;
  form: Form | null;
  last: {
    status: 'accepted' | 'refused';
    decided_at: string | null;
    decision_reason: string | null;
  } | null;
}

/** One text, or the boxes ticked of a question with several answers. */
type Answer = string | string[];

interface Draft {
  version: string;
  answers: Answer[][];
}

type View = 'loading' | 'signedOut' | 'wrongAccount' | 'error' | 'ready';
type Stage = 'status' | 'intro' | 'form' | 'review' | 'sent';

const PATH = /^\/job\/(\d{15,20})\/([a-z0-9-]{1,40})\/(\d{15,20})\/?$/;
const NUMBER = /^-?\d+([.,]\d+)?$/;
const NUMBER_LENGTH = 15;

/** Errors after which what the page shows is out of date. */
const STALE = [
  'already_pending', 'closed', 'inactive', 'form_changed', 'not_member', 'bot_timeout',
];

const STATE_ICONS: Record<Decision, string> = {
  pending: 'hourglass_top',
  accepted: 'check',
  refused: 'close',
};

@customElement('job-flow')
export class JobFlow extends LitElement {
  @state() private view: View = 'loading';
  @state() private stage: Stage = 'status';
  @state() private step = 0;
  @state() private data: PageData | null = null;
  @state() private answers: Answer[][] = [];
  @state() private missing = false;
  @state() private sending = false;
  @state() private error: string | null = null;

  private user: User | null = null;
  private guildId = '';
  private slug = '';
  private userId = '';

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

  // ------------------------------------------------------------------ data

  private get server(): string {
    return this.data?.guild?.name ?? '';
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

  private answer(q: number, value: Answer) {
    this.answers[this.step][q] = value;
    this.save();
    this.requestUpdate();
  }

  // ------------------------------------------------------------ navigation

  private go(stage: Stage, step = 0) {
    this.stage = stage;
    this.step = step;
    this.missing = false;
    this.updateComplete.then(async () => {
      const main = this.querySelector<HTMLElement>('.flow-main');
      if (main && main.getBoundingClientRect().top < 0) main.scrollIntoView({block: 'start'});
      const target = this.querySelector<HTMLElement & {updateComplete?: Promise<unknown>}>(
        '.flow-main [data-focus]',
      );
      // On a touch screen, focusing a field would throw the keyboard up.
      if (!target || (target.updateComplete && !matchMedia('(pointer: fine)').matches)) return;
      await target.updateComplete;
      target.focus({preventScroll: true});
    });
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

  private complete(step: number): boolean {
    return this.data!.form!.sections[step].questions.every(
      (question, q) => !this.problem(question, this.answers[step][q]),
    );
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
        body: JSON.stringify({version: this.data!.form!.version, answers: this.answers}),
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
      const known = window.moddyI18n?.dict[`job.errors.${body.error}`] !== undefined;
      code = known ? body.error! : response.status === 403 ? 'account_suspended' : 'generic';
    } catch (error) {
      console.error('Job page:', error);
    }
    this.sending = false;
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
    if (this.stage === 'status' && !['pending', 'accepted', 'refused'].includes(data.state)) {
      return this.notice('square', 'tone-secondary', 'event_busy', this.t('closedTitle'),
        this.t('closedText', {server: this.server, position: data.position.name}),
        this.homeButton());
    }
    return html`<div class="home">
      <div class="bento">
        ${this.summary()}
        ${card('span-8 flow-main', keyed(`${this.stage}:${this.step}`,
          html`<div class="flow-step">${this.main()}</div>`))}
      </div>
    </div>`;
  }

  private homeButton(): TemplateResult {
    const home = window.moddyI18n?.lang && window.moddyI18n.lang !== 'en'
      ? `/${window.moddyI18n.lang.toLowerCase()}/`
      : '/';
    return html`<md-outlined-button href=${home}>${this.t('home')}</md-outlined-button>`;
  }

  /** A single centred card: sign in, errors, closed position. */
  private notice(polygon: string, tone: string, icon: string, title: string, text: string,
    actions: TemplateResult): TemplateResult {
    return html`<div class="home flow-narrow">
      <div class="bento">
        ${card('flow-notice', html`
          ${shape(polygon, tone, icon)}
          <h1>${title}</h1>
          <p>${text}</p>
          <div class="card-actions">${actions}</div>
        `)}
      </div>
    </div>`;
  }

  private stateChip(value: Decision): TemplateResult {
    return html`<span class="flow-state ${value}">
      <span class="material-symbols-outlined" aria-hidden="true">${STATE_ICONS[value]}</span>
      ${this.t(`state.${value}`)}
    </span>`;
  }

  private serverHead(): TemplateResult {
    const icon = this.data!.guild?.icon_url;
    return html`<div class="flow-server">
      ${icon
        ? html`<img src=${icon} alt="" width="56" height="56" />`
        : shape('square', 'tone-secondary', 'groups')}
      <strong>${this.server}</strong>
    </div>`;
  }

  /** The left card: which server, which position, and the steps of the form. */
  private summary(): TemplateResult {
    const position = this.data!.position!;
    const form = this.data!.form;
    const inForm = this.stage === 'form' || this.stage === 'review';
    const current = this.stage === 'review' ? form?.sections.length ?? 0 : this.step;
    return card(`span-4 flow-side ${inForm ? 'in-form' : ''}`, html`
      ${this.serverHead()}
      <dl class="flow-facts">
        <div>
          <dt>${this.t('position')}</dt>
          <dd>${position.name}</dd>
        </div>
        ${position.places ? html`<div>
          <dt>${this.t('places')}</dt>
          <dd>${position.places}</dd>
        </div>` : nothing}
      </dl>
      ${inForm && form ? html`
        <ol class="flow-steps">
          ${[...form.sections.map((s) => s.title), this.t('reviewStep')].map((title, index) => html`
            <li class=${index < current ? 'done' : index === current ? 'current' : ''}
              aria-current=${index === current ? 'step' : nothing}>
              <span class="flow-dot">
                ${index < current
                  ? html`<span class="material-symbols-outlined" aria-hidden="true">check</span>`
                  : index + 1}
              </span>
              <span>${title}</span>
            </li>`)}
        </ol>` : nothing}
    `);
  }

  private main(): TemplateResult {
    if (this.stage === 'intro') return this.intro();
    if (this.stage === 'form') return this.formStep();
    if (this.stage === 'review') return this.review();
    return this.status();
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

  /** An earlier decision on this position, when the member may apply again. */
  private previous(last: PageData['last']) {
    if (!last) return nothing;
    const title = this.t(last.status === 'accepted' ? 'previousAccepted' : 'previousRefused');
    return last.decision_reason
      ? this.panel(title, last.decision_reason)
      : html`<p class="flow-small">${title}</p>`;
  }

  private intro(): TemplateResult {
    const {position, form, last} = this.data!;
    const started = this.answers.some((step) =>
      step.some((answer) => (Array.isArray(answer) ? answer.length : answer.trim())));
    return html`
      ${shape('hexagon', 'tone-solid', 'work')}
      <h1 tabindex="-1" data-focus>${position!.name}</h1>
      <p>${this.t('introText', {server: this.server})}</p>
      ${this.errorBanner()}
      ${this.panel(this.t('about'), position!.description)}
      ${this.panel(this.t('conditions'), position!.conditions)}
      ${this.previous(last)}
      <div class="rows flow-rows">
        <div class="row">${shape('octagon', 'small', 'format_list_numbered')}
          <span>${this.t('introSteps', {count: form!.sections.length})}</span></div>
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
    return html`<div class="flow-progress">
      <span>${this.t('progress', {current, total})}</span>
      <md-linear-progress value=${current / total}
        aria-label=${this.t('progress', {current, total})}></md-linear-progress>
    </div>`;
  }

  private questionLabel(question: Question): TemplateResult {
    return html`${question.label}${question.required
      ? nothing
      : html` <span class="flow-optional">(${this.t('optional')})</span>`}`;
  }

  private textQuestion(question: Question, q: number): TemplateResult {
    const form = this.data!.form!;
    const answer = this.answers[this.step][q] as string;
    const problem = this.missing ? this.problem(question, answer) : null;
    const long = question.type === 'long';
    const number = question.type === 'number';
    return html`<div class="flow-question">
      <span aria-hidden="true">${this.questionLabel(question)}</span>
      <md-outlined-text-field type=${long ? 'textarea' : 'text'} rows=${long ? 4 : 1}
        inputmode=${number ? 'decimal' : 'text'}
        maxlength=${long ? form.max_long : number ? -1 : form.max_short}
        aria-label=${question.label}
        placeholder=${this.t(number ? 'number' : 'answer')} ?data-focus=${q === 0}
        .value=${answer} ?error=${!!problem} error-text=${problem ? this.t(problem) : ''}
        @input=${(event: Event) => this.answer(q, (event.target as HTMLInputElement).value)}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === 'Enter' && !long) {
            event.preventDefault();
            this.next();
          }
        }}></md-outlined-text-field>
    </div>`;
  }

  private choiceQuestion(question: Question, q: number): TemplateResult {
    const answer = this.answers[this.step][q];
    const problem = this.missing ? this.problem(question, answer) : null;
    const several = question.type === 'multiple';
    const choices = question.type === 'yes_no'
      ? [['yes', this.t('yes')], ['no', this.t('no')]]
      : question.choices.map((choice) => [choice, choice]);
    const name = `q-${this.step}-${q}`;
    return html`<fieldset class="flow-question flow-choice-group">
      <legend>${this.questionLabel(question)}</legend>
      <div class="flow-options">
        ${choices.map(([value, label]) => html`<label class="flow-option">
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
                .checked=${answer === value}
                @change=${() => this.answer(q, value)}></md-radio>`}
          <span>${label}</span>
        </label>`)}
      </div>
      ${!several && !question.required && answer
        ? html`<md-text-button class="flow-clear" @click=${() => this.answer(q, '')}>
            ${this.t('clear')}
          </md-text-button>`
        : nothing}
      ${problem ? html`<span class="flow-field-error" role="alert">${this.t(problem)}</span>`
        : nothing}
    </fieldset>`;
  }

  private formStep(): TemplateResult {
    const section = this.data!.form!.sections[this.step];
    const textFirst = !['yes_no', 'single', 'multiple'].includes(section.questions[0]?.type);
    return html`
      ${this.progress(this.step + 1)}
      <h2 tabindex="-1" ?data-focus=${!textFirst}>${section.title}</h2>
      ${section.description ? html`<p class="flow-section-text">${section.description}</p>`
        : nothing}
      ${this.errorBanner()}
      <div class="flow-questions" @keydown=${(event: KeyboardEvent) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) this.next();
      }}>
        ${section.questions.map((question, q) =>
          ['yes_no', 'single', 'multiple'].includes(question.type)
            ? this.choiceQuestion(question, q)
            : this.textQuestion(question, q))}
      </div>
      <div class="card-actions flow-nav">
        <md-outlined-button @click=${this.back}>${this.t('back')}</md-outlined-button>
        <md-filled-button @click=${this.next}>${this.t('next')}</md-filled-button>
      </div>
    `;
  }

  private shown(question: Question, answer: Answer): string {
    if (Array.isArray(answer)) return answer.join(', ') || this.t('noAnswer');
    if (!answer.trim()) return this.t('noAnswer');
    return question.type === 'yes_no' ? this.t(answer) : answer;
  }

  private review(): TemplateResult {
    const form = this.data!.form!;
    return html`
      ${this.progress(form.sections.length + 1)}
      <h2 tabindex="-1" data-focus>${this.t('reviewTitle')}</h2>
      <p>${this.t('reviewText')}</p>
      ${this.errorBanner()}
      <div class="flow-review">
        ${form.sections.map((section, s) => html`
          <div class="panel">
            <div class="flow-review-head">
              <strong>${section.title}</strong>
              <md-outlined-button ?disabled=${this.sending} @click=${() => this.go('form', s)}>
                ${this.t('edit')}
              </md-outlined-button>
            </div>
            ${section.questions.map((question, q) => html`
              <div>
                <span class="flow-asked">${question.label}</span>
                <span class="flow-answer">${this.shown(question, this.answers[s][q])}</span>
              </div>`)}
          </div>`)}
      </div>
      <div class="card-actions flow-nav">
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
    return html`<div class="home flow-narrow">
      <div class="bento">
        ${card('flow-notice flow-sent', html`
          <div class="flow-burst" aria-hidden="true">
            ${shape('pentagon', 'small tone-tertiary', 'mail')}
            ${shape('octagon', 'tone-solid', 'check')}
            ${shape('diamond', 'small tone-secondary', 'work')}
          </div>
          <h1>${this.t('sentTitle')}</h1>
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
  private status(): TemplateResult {
    const {state: current, last} = this.data!;
    const server = this.server;
    if (current === 'pending') {
      return html`
        ${this.stateChip('pending')}
        <h1>${this.t('pendingTitle')}</h1>
        <p>${this.t('pendingText', {server})}</p>
        ${this.errorBanner()}
        ${this.timeline(1)}
        <p class="flow-small">${this.t('keepLink')}</p>
        <div class="card-actions end">
          <md-outlined-button @click=${this.load}>${this.t('refresh')}</md-outlined-button>
        </div>
      `;
    }
    const accepted = current === 'accepted';
    return html`
      ${this.stateChip(accepted ? 'accepted' : 'refused')}
      <h1>${this.t(accepted ? 'acceptedTitle' : 'refusedTitle')}</h1>
      <p>${this.t(accepted ? 'acceptedText' : 'refusedText', {server})}</p>
      ${this.errorBanner()}
      ${this.panel(this.t('teamReply'), last?.decision_reason ?? '')}
      <div class="card-actions end">${this.homeButton()}</div>
    `;
  }
}
