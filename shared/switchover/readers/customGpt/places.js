// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where in the texts beside a GPT a setting may stand that no field holds: by
 * the words people use for it. This importer does not take the value from
 * there. It names the file, so nobody is told that nothing is known.
 *
 * @module shared/switchover/readers/customGpt/places
 */

/** Words for a setting in English, German, French, Spanish and Italian. */
const WORDS = {
  name: /(?<![\p{L}\d])(display name|gpt name|name of the gpt|anzeigename|name des gpts?|nom du gpt|nombre del gpt|nome del gpt)(?![\p{L}\d])/iu,
  description:
    /(?<![\p{L}\d])(short description|description|kurzbeschreibung|beschreibung|descripci[oó]n|descrizione)(?![\p{L}\d])/iu,
  starters:
    /(?<![\p{L}\d])(conversation starters?|starters?|(example|sample|suggested|starter) (questions?|prompts?)|beispielfragen|beispielprompts|gesprächs(aufhänger|einstiege|starter)|unterhaltungsstarter|amorces|exemples de questions|preguntas de ejemplo|domande di esempio)(?![\p{L}\d])/iu,
  capabilities:
    /(?<![\p{L}\d])(capabilit(y|ies)|web (search|browsing)|code interpreter|data analysis|image generation|dall[^\p{L}\d]?e|canvas|fähigkeiten|funktionen|websuche|bildgenerierung|datenanalyse|recherche web|búsqueda web|ricerca web)(?![\p{L}\d])/iu,
  model:
    /(?<![\p{L}\d])((recommended|preferred|default) model|model|empfohlenes modell|modell|modèle|modelo|modello)(?![\p{L}\d])/iu,
  knowledge:
    /(?<![\p{L}\d])(knowledge( (files?|base|sources?))?|wissen(sdateien|sbasis)?|connaissances|conocimientos?|conoscenze)(?![\p{L}\d])/iu,
  actions:
    /(?<![\p{L}\d])(actions?|schema (url|address)|openapi|aktionen|acciones|azioni)(?![\p{L}\d])/iu,
  privacy:
    /(?<![\p{L}\d])(privacy policy|datenschutz(erklärung|hinweise)?|politique de confidentialité|política de privacidad|informativa sulla privacy)(?![\p{L}\d])/iu,
  signIn:
    /(?<![\p{L}\d])(authentication|authorization|auth (type|method)|custom header( name)?|api[ _-]?keys?|oauth|bearer|sign[ -]?in|authentifizierung|anmeldung|api-schlüssel|authentification|autenticaci[oó]n|autenticazione)(?![\p{L}\d])/iu,
  sharing:
    /(?<![\p{L}\d])(sharing|share|shared with|publish(ing|ed)?|publication( steps)?|visibility|anyone with (a|the) link|only me|gpt store|freigabe|freigeben|teilen|veröffentlich(en|t|ung)|sichtbarkeit|partage|visibilité|compartir|visibilidad|condivisione|visibilità)(?![\p{L}\d])/iu
};

/** What stands at the front of a line that is a heading, an entry of a list or a row of a table. */
const LABEL =
  /^[ \t]{0,8}(?:#{1,6}[ \t]+(\S.*)|\|([^|\n]{1,80})\||(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(?:\*\*|__)?([^:*_|\n]{2,60})(?:\*\*|__)?:)/;

function labelsOf(text) {
  return text
    .split(/\r?\n/)
    .map(line => {
      const [, heading, cell, label] = LABEL.exec(line.slice(0, 200)) ?? [];
      return heading ?? cell ?? label;
    })
    .filter(Boolean);
}

/**
 * The settings a text tells of.
 *
 * @param {boolean} [isAbout] - The text is about the GPT, so that a word anywhere
 *   counts. Elsewhere it has to stand in a heading, a list or a table.
 * @returns {string[]}
 */
export function settingsIn(text, isAbout) {
  const places = isAbout ? [text] : labelsOf(text);
  return Object.keys(WORDS).filter(field => places.some(place => WORDS[field].test(place)));
}
