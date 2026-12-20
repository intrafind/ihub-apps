// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Texts about content guardrails (#4432) that the chat, its dialog and its
 * exports share: what a guardrail found, by kind and count, and the line under
 * a message the person sent despite a guardrail. Never the text that matched:
 * the server sends kinds and counts only.
 */

/** The kinds with a label of their own; anything else is "content that matches a rule". */
const KNOWN_KINDS = new Set([
  'email',
  'phone',
  'iban',
  'creditCard',
  'deTaxId',
  'providerKey',
  'privateKey',
  'secret',
  'word',
  'custom'
]);

function listFormat(language, items) {
  try {
    return new Intl.ListFormat(language || 'en', { type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/**
 * "1 IBAN and 2 email addresses", in the person's language.
 *
 * @param {Function} t
 * @param {string} language
 * @param {Record<string, number>} kinds
 * @returns {string}
 */
export function foundCounts(t, language, kinds) {
  const entries = Object.entries(kinds || {}).filter(
    ([, count]) => Number.isInteger(count) && count > 0
  );
  const words = entries.map(([kind, count]) => {
    const key = KNOWN_KINDS.has(kind) ? kind : 'custom';
    return t(`guardrails.kindCounts.${key}`, {
      count,
      defaultValue: `${count} × ${kind}`
    });
  });
  return listFormat(language, words);
}

/**
 * The guardrails' names, quoted in the marks of the language and listed.
 *
 * @param {string} language
 * @param {Array<{name?: string, id?: string}>} guardrails
 * @returns {string}
 */
export function guardrailNames(language, guardrails) {
  const names = (guardrails || [])
    .map(guardrail => guardrail?.name || guardrail?.id)
    .filter(Boolean)
    .map(name => (String(language).startsWith('de') ? `„${name}“` : `“${name}”`));
  return listFormat(language, names);
}

/**
 * The line under a message the person sent despite guardrails: "Sent despite
 * the content rule “Personal data” (1 IBAN)." and the reason, one line per
 * guardrail.
 *
 * @param {Function} t
 * @param {string} language
 * @param {Array<{name: string, action: string, kinds: Object, reason?: string}>} overrides
 * @returns {string[]}
 */
export function overrideLines(t, language, overrides) {
  return (Array.isArray(overrides) ? overrides : []).map(override => {
    const found = foundCounts(t, language, override.kinds);
    const name = guardrailNames(language, [override]);
    const sent = found
      ? t(
          'guardrails.override.sentDespiteFound',
          'Sent despite the content rule {{name}} ({{found}}).',
          {
            name,
            found,
            interpolation: { escapeValue: false }
          }
        )
      : t('guardrails.override.sentDespite', 'Sent despite the content rule {{name}}.', {
          name,
          interpolation: { escapeValue: false }
        });
    return override.reason
      ? `${sent} ${t('guardrails.override.reason', 'Reason: {{reason}}', {
          reason: override.reason,
          interpolation: { escapeValue: false }
        })}`
      : sent;
  });
}
