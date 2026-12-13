// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The steps of the "New app" page that need no screen: which model drafts,
 * what each start hands to the Essentials screen, and what the create request
 * carries.
 *
 * Pure: no React, no browser API, no request, no path.
 *
 * @module features/admin/components/app-create/createFlow
 */

import { primaryLanguageOf } from '../../../../../../shared/appDefaults.js';
import { slugifyAppId, uniqueAppId } from '../../../../../../shared/appId.js';
import { getLocalizedContent } from '../../../../../../shared/localize.js';
import {
  buildCreatePayload,
  draftForLink,
  draftFromBlank,
  draftFromExistingApp,
  draftFromGenerated,
  draftFromTemplate,
  dropOtherLanguages
} from '../../utils/appDraft.js';

/** The texts of the Essentials screen that are stored per language. */
const TEXT_FIELDS = ['name', 'description', 'system'];

const hasText = value => typeof value === 'string' && value.trim() !== '';

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * The text of a field that a user gets when their own language has none: the
 * runtime's order (`getLocalizedContent`), English first, then the first
 * language that has text.
 *
 * @param {Object<string, string>} text - A text by language.
 * @returns {string} Empty when no language has text.
 */
function shownText(text) {
  if (hasText(text.en)) return text.en;
  return Object.values(text).find(hasText) ?? '';
}

/**
 * Whether a model can prepare a draft at all: a chat model that answers a
 * one-off request. Image models and iAssistant conversations cannot.
 *
 * @param {object|null|undefined} model
 * @returns {boolean}
 */
export function canDraft(model) {
  return (
    !!model &&
    (model.modelType || 'chat') === 'chat' &&
    !model.supportsImageGeneration &&
    String(model.provider || '').toLowerCase() !== 'iassistant-conversation'
  );
}

/**
 * The model that would prepare a draft: the model an administrator chose
 * (`platformConfig.appGenerator.modelId`) when the list holds it and it can
 * draft, else the standard chat model, else the first chat model, among the
 * models the list holds. This is the server's rule (`selectDraftModel`,
 * `server/services/appGenerator.js`) applied to `GET /api/models`, which lists
 * the models the caller may use: a configured model the caller may not use is
 * not in the list, and the server falls back to the automatic choice as well.
 *
 * It only says that a model is set up. A model with a wrong key passes; the
 * draft request then answers with its own message.
 *
 * @param {object[]|null|undefined} models
 * @param {string} [configuredId] - The model an administrator chose; empty for the automatic choice.
 * @returns {object|null} The model, or null when no model can draft.
 * @example
 * pickDraftModel([{ id: 'a', default: true }, { id: 'b' }]); // → { id: 'a', … }
 * pickDraftModel([{ id: 'a', default: true }, { id: 'b' }], 'b'); // → { id: 'b' }
 */
export function pickDraftModel(models, configuredId = '') {
  const usable = (Array.isArray(models) ? models : []).filter(canDraft);
  const configured = configuredId ? usable.find(model => model.id === configuredId) : null;
  return configured || usable.find(model => model.default) || usable[0] || null;
}

/**
 * What the admin setting "Model for drafts" offers (Admin → Features → App
 * Drafts with AI): the enabled models that can draft, and the model the
 * automatic choice picks among them. The admin model list holds every model;
 * an administrator may use them all, so the automatic choice shown is the one
 * an administrator gets. Someone limited to fewer models may get another.
 *
 * @param {object[]|null|undefined} models - `GET /api/admin/models` items.
 * @returns {{ options: object[], automatic: object|null }}
 */
export function draftModelChoices(models) {
  const options = (Array.isArray(models) ? models : []).filter(
    model => canDraft(model) && model.enabled !== false
  );
  return { options, automatic: pickDraftModel(options) };
}

/**
 * A model's name as the author reads it.
 *
 * @param {object|null|undefined} model
 * @param {string} language
 * @returns {string|null}
 */
export function modelDisplayName(model, language) {
  if (!model) return null;
  const name = hasText(model.name) ? model.name : getLocalizedContent(model.name, language);
  return hasText(name) ? name : model.id || null;
}

/**
 * The app ID that follows a name: a free ID made from the name, or nothing
 * while there is no name.
 *
 * @param {string} name
 * @param {(id: string) => boolean} [isTaken]
 * @returns {string}
 */
export function derivedAppId(name, isTaken) {
  return hasText(name) ? uniqueAppId(slugifyAppId(name), isTaken) : '';
}

/**
 * "Start empty": the defaults of a new chat app in one language.
 *
 * @param {{ language: string }} options - The content language.
 * @returns {{ start: 'blank', language: string, draft: object }}
 */
export function beginBlank({ language }) {
  return { start: 'blank', language, draft: draftFromBlank(language) };
}

/**
 * "Create a link app": a link that opens a website. The author can switch it
 * to a website shown inside iHub.
 *
 * @param {{ language: string }} options - The content language.
 * @returns {{ start: 'link', language: string, draft: object }}
 */
export function beginLink({ language }) {
  return { start: 'link', language, draft: draftForLink({ language, mode: 'redirect', url: '' }) };
}

/**
 * A template start: the template's content in the content language only.
 *
 * @param {object} template - An item of the template list.
 * @param {{ language: string, isTaken?: (id: string) => boolean }} options
 * @returns {{ start: 'template', language: string, draft: object, source: { id: string, name: string } }}
 */
export function beginTemplate(template, { language, isTaken }) {
  const draft = draftFromTemplate(template, { language, isTaken });
  return {
    start: 'template',
    language,
    draft,
    source: { id: template?.id ?? '', name: draft.name?.[language] || template?.id || '' }
  };
}

/**
 * A copy of an existing app. Every language of the source is kept. The screen
 * edits the language of the source that fits the author best
 * (`primaryLanguageOf`), so a German-only app is edited in German by an author
 * with an English UI. That language is chosen by the name; a description or
 * instructions the source lacks in it start from the text of another language.
 *
 * @param {object} app - The source, as stored.
 * @param {object} options
 * @param {string} [options.uiLanguage] - The language of the UI.
 * @param {string} [options.platformDefault] - The platform's default language.
 * @param {(id: string) => boolean} [options.isTaken]
 * @param {(name: string, language: string) => string} [options.copyLabel] -
 *   Turns a name into the copy's name ("… (copy)").
 * @returns {{ start: 'copy', language: string, draft: object,
 *   source: { id: string, name: string, noInstructions: boolean,
 *     notCopied: Array<{ code: string, id?: string }> } }}
 */
export function beginCopy(app, { uiLanguage, platformDefault, isTaken, copyLabel } = {}) {
  const language = primaryLanguageOf(app, uiLanguage, platformDefault);
  const { notCopied, ...source } = isPlainObject(app) ? app : {};
  // A text stored as a plain string becomes the text of the language the screen edits.
  for (const field of TEXT_FIELDS) {
    if (typeof source[field] === 'string') source[field] = { [language]: source[field] };
  }
  const draft = draftFromExistingApp(source, { isTaken, copyLabel, language });
  for (const field of ['name', 'description']) {
    if (!isPlainObject(draft[field])) draft[field] = { [language]: '' };
  }
  // A text that the source has only in other languages is shown as the text a
  // user with this language gets, not as an empty field. The field does not
  // count as edited, so its other languages are sent along untouched.
  for (const field of TEXT_FIELDS) {
    const text = draft[field];
    if (!isPlainObject(text) || hasText(text[language])) continue;
    const shown = shownText(text);
    if (shown !== '') draft[field] = { ...text, [language]: shown };
  }
  const instructions = isPlainObject(source.system) ? Object.values(source.system) : [];
  return {
    start: 'copy',
    language,
    draft,
    source: {
      id: typeof app?.id === 'string' ? app.id : '',
      name: source.name?.[language] || app?.id || '',
      noInstructions: !instructions.some(hasText),
      // What the copy cannot take, as `copySourceOf` (personal copies) found it.
      notCopied: Array.isArray(notCopied) ? notCopied : []
    }
  };
}

/**
 * An AI draft: the app the server prepared, as it is. What the model proposed
 * beyond texts and input fields stays in `generated.suggestions` until the
 * author ticks it.
 *
 * @param {{ app: object, suggestions?: object, warnings?: object[], model?: object }} result -
 *   The answer of the draft request.
 * @param {{ description: string, language: string }} options - What the
 *   author wrote, and the language that was asked for.
 * @returns {{ start: 'generated', language: string, draft: object, generated: object, description: string }}
 */
export function beginGenerated(result, { description, language }) {
  return {
    start: 'generated',
    language: primaryLanguageOf(result?.app, language),
    draft: { ...result?.app },
    generated: result,
    description
  };
}

/**
 * The fields of a copy whose other languages are removed on create, because
 * the author changed the text: the runtime picks a text by the user's
 * language first, so an old version would be shown instead of the new one.
 *
 * @param {object} state - The page's state (`useAppDraft`).
 * @returns {string[]} Of `name`, `description`, `system`.
 */
export function fieldsLosingLanguages(state) {
  if (state?.start !== 'copy' || !state.draft) return [];
  return TEXT_FIELDS.filter(field => {
    const text = state.draft[field];
    if (!state.edited.includes(field) || !isPlainObject(text)) return false;
    if (!hasText(text[state.language])) return false;
    return Object.entries(text).some(
      ([language, value]) => language !== state.language && hasText(value)
    );
  });
}

/**
 * The body of the create request for the page's state.
 *
 * - An AI draft gets only the suggestions the author ticked, and loses its
 *   input fields when the author unticked them.
 * - A copy loses the other languages of each text the author changed.
 *
 * @param {object} state - The page's state (`useAppDraft`).
 * @returns {object} The app to send.
 * @throws {Error} With `code: 'APP_ID_INVALID'` when the ID cannot be the ID
 *   of a new app (`buildCreatePayload`).
 */
export function payloadFromState(state) {
  let draft = state.draft;
  if (state.start === 'generated') {
    draft = draftFromGenerated(
      { app: draft, suggestions: state.generated?.suggestions },
      state.extras
    );
  }
  if (state.start === 'copy') {
    draft = dropOtherLanguages(draft, state.edited, state.language);
  }
  return buildCreatePayload(draft);
}
