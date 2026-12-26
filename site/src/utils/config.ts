/**
 * @license
 * Copyright 2024 Moddy App
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Configuration file for environment variables and constants
 */

// API Configuration: the dev site (website.dev.moddy.app) talks to the dev API.
const DEV = typeof location !== 'undefined' && location.hostname.endsWith('.dev.moddy.app');
export const API_URL = DEV ? 'https://api.dev.moddy.app' : 'https://api.moddy.app';
