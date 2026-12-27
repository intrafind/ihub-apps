// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { TOOL_STAGES } from '../../../../../../shared/guardrails/kinds.js';

/**
 * Pieces of Admin → Guardrails that the list, the edit page and the Safety
 * tab share: the action badge, the stage chips, the summaries of detectors and
 * of where a guardrail applies, and the confirmation of a switch from
 * observing to acting.
 */

/** Badge colours per action: a text label always goes with the colour. */
const ACTION_TONE = {
  observe: 'bg-info-subtle text-info',
  mask: 'bg-success-subtle text-success',
  warn: 'bg-warning-subtle text-warning',
  block: 'bg-danger-subtle text-danger',
  pass: 'bg-surface-muted text-fg-muted'
};

/** One example per built-in pattern, shown next to its toggle. */
export const BUILTIN_EXAMPLES = Object.freeze({
  email: 'max.mustermann@example.com',
  phone: '+49 89 1234567',
  iban: 'DE89 3704 0044 0532 0130 00',
  creditCard: '4111 1111 1111 1111',
  deTaxId: '12 345 678 903',
  deSocialSecurity: '65 170839 J 003',
  deHealthInsurance: 'A123456780',
  deVatId: 'DE136695976',
  deIdCard: 'T220001293',
  deTaxNumber: 'Steuernummer 181/815/08155',
  deLicensePlate: 'Kennzeichen M-AB 1234',
  deCommercialRegister: 'HRB 12345',
  dePostalCode: 'PLZ 80331',
  ipAddress: '192.0.2.10',
  macAddress: '00:1A:2B:3C:4D:5E',
  cryptoWallet: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  providerKey: 'sk-proj-…',
  privateKey: '-----BEGIN PRIVATE KEY-----'
});

/** Whether a guardrail acts (warns or blocks) rather than only records. */
export function isActing(guardrail) {
  return Boolean(guardrail && guardrail.enabled !== false && guardrail.action !== 'observe');
}

/** The name of a guardrail in the UI language, or its id. */
export function guardrailName(guardrail, language) {
  return getLocalizedContent(guardrail?.name, language) || guardrail?.id || '';
}

export function ActionBadge({ action }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
        ACTION_TONE[action] || ACTION_TONE.pass
      }`}
    >
      {t(`admin.guardrails.action.${action}`, action)}
    </span>
  );
}

export function StageChips({ stages }) {
  const { t } = useTranslation();
  return (stages || []).map(stage => (
    <span
      key={stage}
      className="inline-flex rounded border border-line px-1.5 py-0.5 text-xs text-fg-muted"
    >
      {t(`admin.guardrails.stage.${stage}`, stage)}
    </span>
  ));
}

/** "Patterns, Word list" — how a guardrail detects. */
export function detectorSummary(guardrail, t) {
  const types = [...new Set((guardrail?.detectors || []).map(detector => detector.type))];
  return types.map(type => t(`admin.guardrails.detector.${type}`, type)).join(', ');
}

/** "Platform", "3 models, 2 apps" — where a guardrail applies. */
export function appliesSummary(appliesTo, t) {
  const parts = [];
  if (appliesTo?.platform) parts.push(t('admin.guardrails.applies.platform', 'Platform'));
  for (const [key, defaultValue] of [
    ['models', '{{count}} models'],
    ['apps', '{{count}} apps'],
    ['groups', '{{count}} groups'],
    ['tools', '{{count}} tool patterns']
  ]) {
    if (appliesTo?.platform && key !== 'tools') continue;
    const count = appliesTo?.[key]?.length || 0;
    if (count) parts.push(t(`admin.guardrails.applies.${key}`, { count, defaultValue }));
  }
  return parts.join(', ') || t('admin.guardrails.applies.nowhere', 'Nowhere');
}

/** "1 person", "4 people". */
export function peopleText(count, t) {
  return t('admin.guardrails.people', {
    count,
    defaultValue: count === 1 ? '{{count}} person' : '{{count}} people'
  });
}

/**
 * What the confirmation of a switch to warn or block says, from the hits of
 * the last seven days: "This would have blocked 132 messages of 41 people."
 *
 * @param {Object} params
 * @param {Object} params.next - The guardrail as it will be saved
 * @param {{events?: number, people?: number}|null} params.stats - `null` when the
 *   counts are not loaded (still loading, failed, usage tracking off): the
 *   impact is then unknown, never "found nothing"
 * @param {Function} params.t
 * @returns {{title: string, message: string, consequence: string}}
 */
export function modeSwitchText({ next, stats, t }) {
  if (next.action === 'mask') return maskSwitchText({ stats, t, restore: next.restore !== false });
  const action = next.action === 'block' ? 'block' : 'warn';
  const messages = stats?.events || 0;
  const people = stats?.people || 0;
  const unknown = !stats;
  const title = t(`admin.guardrails.switch.title.${action}`, {
    defaultValue: action === 'block' ? 'Start blocking messages?' : 'Start warning people?'
  });
  const message = unknown
    ? t(
        'admin.guardrails.switch.unknown',
        'The hits of the last 7 days could not be loaded, so it is unknown what this would have done.'
      )
    : messages > 0
      ? t(`admin.guardrails.switch.hits.${action}`, {
          count: messages,
          people: peopleText(people, t),
          defaultValue:
            action === 'block'
              ? 'In the last 7 days, this would have blocked {{count}} messages of {{people}}.'
              : 'In the last 7 days, this would have warned about {{count}} messages of {{people}}.'
        })
      : t('admin.guardrails.switch.noHits', 'It found nothing in the last 7 days.');
  const consequence =
    action === 'block'
      ? t(
          'admin.guardrails.switch.consequence.block',
          'From the next message on, people see the guardrail message instead of an answer when it finds something.'
        )
      : t(
          'admin.guardrails.switch.consequence.warn',
          'From the next message on, people see the guardrail message with the answer when it finds something in an answer. A warning on a message is handled as set under "Where nobody can answer a warning" until the chat asks people before sending.'
        );
  return { title, message, consequence };
}

/** The confirmation of a switch to masking: the request still goes out, with placeholders. */
function maskSwitchText({ stats, t, restore }) {
  const messages = stats?.events || 0;
  const message = !stats
    ? t(
        'admin.guardrails.switch.unknown',
        'The hits of the last 7 days could not be loaded, so it is unknown what this would have done.'
      )
    : messages > 0
      ? t('admin.guardrails.switch.hits.mask', {
          count: messages,
          people: peopleText(stats.people || 0, t),
          defaultValue:
            'In the last 7 days, this would have masked values in {{count}} messages of {{people}}.'
        })
      : t('admin.guardrails.switch.noHits', 'It found nothing in the last 7 days.');
  return {
    title: t('admin.guardrails.switch.title.mask', 'Start masking values?'),
    message,
    consequence: restore
      ? t(
          'admin.guardrails.switch.consequence.mask',
          "From the next message on, the model gets placeholders such as <pii type='email' id='1'/> instead of the values it finds. People see the real values in the answer."
        )
      : t(
          'admin.guardrails.switch.consequence.maskKeep',
          "From the next message on, the model gets placeholders such as <pii type='email' id='1'/> instead of the values it finds. The answer shows the placeholders; tools still get the real values."
        )
  };
}

/** A localized map without empty languages; `null` when nothing is left. */
export function cleanLocalized(value) {
  if (!value || typeof value !== 'object') return null;
  const entries = Object.entries(value).filter(
    ([, text]) => typeof text === 'string' && text.trim()
  );
  return entries.length
    ? Object.fromEntries(entries.map(([lang, text]) => [lang, text.trim()]))
    : null;
}

/** A guardrail ready to send: empty languages, lists and choices removed. */
/**
 * Which "People may send anyway" choice an override shows. A group list, even
 * an empty one, keeps "Only these groups": removing the last group must not
 * switch the form to "Yes". toSaveable() saves an empty list as "No".
 */
export function overrideModeOf(override) {
  if (!override?.allowed) return 'no';
  return Array.isArray(override.groups) ? 'groups' : 'yes';
}

/** Tool patterns as the text area holds them: trimmed, without empty lines. */
function cleanPatterns(lines) {
  return (Array.isArray(lines) ? lines : []).map(line => String(line).trim()).filter(Boolean);
}

export function toSaveable(guardrail) {
  const out = { ...guardrail };
  out.name = cleanLocalized(guardrail.name) || { en: '' };
  out.message = cleanLocalized(guardrail.message) || { en: '' };
  const description = cleanLocalized(guardrail.description);
  if (description) out.description = description;
  else delete out.description;
  // Masking changes what is sent: never answers, never in the browser. Set
  // before the scope is cleaned, so the scope of the request is kept.
  if (out.action === 'mask') {
    const kept = (out.stages || []).filter(stage => stage !== 'output');
    out.stages = kept.length ? kept : ['input'];
  }
  const checksTools = (out.stages || []).some(stage => TOOL_STAGES.includes(stage));
  if (!out.stages?.includes('output') || out.nonTextAnswers === 'pass') delete out.nonTextAnswers;
  if (!out.stages?.includes('input')) {
    delete out.scope;
    // The browser checks messages only: without the stage input it is off.
    if (out.browser?.enabled) out.browser = { ...out.browser, enabled: false };
  }
  if (out.action === 'block' || out.action === 'mask') delete out.warnChoices;
  if (out.action === 'mask') {
    if (out.browser) out.browser = { ...out.browser, enabled: false };
    delete out.override;
  } else {
    delete out.restore;
    delete out.nonText;
  }
  const restoreFor = cleanPatterns(guardrail.restoreFor);
  if (out.action === 'mask' && out.stages.includes('toolArguments') && restoreFor.length) {
    out.restoreFor = restoreFor;
  } else {
    delete out.restoreFor;
  }
  if (out.override && !out.override.allowed) out.override = { allowed: false };
  // "Only these groups" with no group picked lets nobody send anyway, never everybody.
  if (out.override?.groups && out.override.groups.length === 0) out.override = { allowed: false };
  const appliesTo = {};
  if (guardrail.appliesTo?.platform) appliesTo.platform = true;
  for (const key of ['models', 'apps', 'groups']) {
    if (guardrail.appliesTo?.[key]?.length) appliesTo[key] = [...guardrail.appliesTo[key]];
  }
  const tools = cleanPatterns(guardrail.appliesTo?.tools);
  if (checksTools && tools.length) appliesTo.tools = tools;
  out.appliesTo = appliesTo;
  out.detectors = (guardrail.detectors || []).map(detector =>
    detector.type === 'wordlist'
      ? { ...detector, words: detector.words.map(word => word.trim()).filter(Boolean) }
      : detector.type === 'webhook'
        ? cleanWebhook(detector)
        : detector
  );
  return out;
}

/** A check service as the schema takes it: no empty fields. */
function cleanWebhook(detector) {
  const out = { type: 'webhook', url: String(detector.url || '').trim() };
  if (detector.credentialRef) out.credentialRef = detector.credentialRef;
  if (detector.signingCredentialRef) out.signingCredentialRef = detector.signingCredentialRef;
  if (Number.isInteger(detector.timeoutMs)) out.timeoutMs = detector.timeoutMs;
  if (detector.includeUser) out.includeUser = true;
  return out;
}

/**
 * The guardrail as Try it sends it. A draft may not have a name, a message or a
 * place to apply yet; none of them changes what the check finds, so they get
 * placeholders instead of failing the check.
 */
export function toTestable(guardrail) {
  const { id: _id, ...out } = toSaveable(guardrail);
  // The schema wants English; the other languages are kept.
  const withEnglish = text =>
    text.en?.trim()
      ? text
      : { ...text, en: Object.values(text).find(value => value?.trim()) || 'Try it' };
  out.name = withEnglish(out.name);
  out.message = withEnglish(out.message);
  out.appliesTo = { platform: true };
  return out;
}

/** The form of a new guardrail without a template. */
export function blankGuardrail() {
  return {
    id: '',
    name: { en: '' },
    message: { en: '' },
    enabled: true,
    stages: ['input'],
    scope: ['userMessage', 'attachments'],
    detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
    action: 'observe',
    unattended: 'observe',
    appliesTo: { platform: true }
  };
}
