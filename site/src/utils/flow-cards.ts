/**
 * @license
 * Copyright 2026 Moddy App
 * SPDX-License-Identifier: Apache-2.0
 */

/** The cards and shapes of the member forms (sanction appeal, job application). */

import {html, type TemplateResult} from 'lit';

const CAPS = html`<span class="edge-caps" aria-hidden="true"><i class="cap-top"><b class="tl"></b><b class="tr"></b></i><span class="own"><b class="tl"></b><b class="tr"></b><b class="bl"></b><b class="br"></b></span><i class="cap-bottom"><b class="bl"></b><b class="br"></b></i></span>`;

export function card(classes: string, content: unknown): TemplateResult {
  return html`<section class="card ${classes}">${CAPS}${content}</section>`;
}

export function shape(polygon: string, tone: string, icon: string): TemplateResult {
  return html`<span class="shape shape-${polygon} ${tone}" aria-hidden="true"><span class="material-symbols-outlined">${icon}</span></span>`;
}
