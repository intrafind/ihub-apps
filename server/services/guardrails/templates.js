// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starting points for a new guardrail (Admin → Guardrails → New). Each is a
 * guardrail without an id; the admin page fills in the id and saves it.
 *
 * Every template starts in observe mode, except the secrets one, so a new
 * guardrail never changes what people see before an admin has looked at its
 * hits (concept README, "Observe mode").
 *
 * @module services/guardrails/templates
 */
import { modelCheckTemplate } from '../../../shared/guardrails/modelCheckTemplates.js';

const injection = modelCheckTemplate('promptInjection');

/** @type {ReadonlyArray<{templateId: string, guardrail: Object}>} */
export const GUARDRAIL_TEMPLATES = Object.freeze([
  {
    templateId: 'personal-data',
    guardrail: {
      name: { en: 'Personal data', de: 'Personenbezogene Daten' },
      enabled: true,
      stages: ['input'],
      scope: ['userMessage', 'attachments'],
      detectors: [
        {
          type: 'builtin',
          patterns: [
            'email',
            'phone',
            'iban',
            'creditCard',
            'deTaxId',
            'deSocialSecurity',
            'deHealthInsurance',
            'deVatId',
            'deIdCard',
            'deTaxNumber',
            'deLicensePlate',
            'ipAddress',
            'macAddress',
            'cryptoWallet'
          ]
        }
      ],
      action: 'observe',
      warnChoices: ['edit', 'sendMasked', 'sendAnyway'],
      unattended: 'observe',
      message: {
        en: 'This message looks like it contains personal data.',
        de: 'Diese Nachricht enthält offenbar personenbezogene Daten.'
      },
      appliesTo: { platform: true },
      browser: { enabled: true, mode: 'test' }
    }
  },
  {
    templateId: 'secrets',
    guardrail: {
      name: { en: 'Keys and passwords', de: 'Schlüssel und Passwörter' },
      enabled: true,
      stages: ['input', 'output'],
      scope: ['userMessage', 'attachments'],
      detectors: [
        { type: 'secrets' },
        { type: 'builtin', patterns: ['providerKey', 'privateKey'] }
      ],
      action: 'block',
      override: { allowed: false },
      unattended: 'block',
      message: {
        en: 'This message contains a key or a password. Remove it and send again.',
        de: 'Diese Nachricht enthält einen Schlüssel oder ein Passwort. Entfernen Sie ihn und senden Sie erneut.'
      },
      appliesTo: { platform: true },
      browser: { enabled: false, mode: 'test' }
    }
  },
  {
    templateId: 'banned-words',
    guardrail: {
      name: { en: 'Banned words', de: 'Gesperrte Begriffe' },
      enabled: true,
      stages: ['input'],
      scope: ['userMessage'],
      detectors: [{ type: 'wordlist', label: 'banned', words: ['example'], wholeWord: true }],
      action: 'observe',
      unattended: 'observe',
      message: {
        en: 'This message contains a term that may not be used here.',
        de: 'Diese Nachricht enthält einen Begriff, der hier nicht verwendet werden darf.'
      },
      appliesTo: { platform: true },
      browser: { enabled: false, mode: 'test' }
    }
  },
  {
    // A model check (#4435): the admin picks the checking model before saving.
    templateId: 'prompt-injection',
    guardrail: {
      name: { en: 'Prompt injection', de: 'Prompt-Injection' },
      enabled: true,
      stages: ['input', 'toolResult'],
      scope: ['userMessage', 'attachments'],
      detectors: [
        {
          type: 'modelCheck',
          model: '',
          template: injection.id,
          policy: injection.policy,
          categories: [...injection.categories]
        }
      ],
      action: 'observe',
      unattended: 'observe',
      message: {
        en: 'A safety check of your organisation flagged this message.',
        de: 'Eine Sicherheitsprüfung Ihrer Organisation hat diese Nachricht markiert.'
      },
      appliesTo: { platform: true },
      browser: { enabled: false, mode: 'test' }
    }
  }
]);
