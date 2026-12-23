// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a model may run outside the organisation's own network, for the
 * warning on the AI search of the redaction app (#4436, owner decision Q6:
 * any model may be picked, the admin page warns for a cloud provider).
 *
 * The admin's own record wins (`dataHandling.hosting`). Without it, a model
 * whose address is on this machine or in a private network counts as the
 * organisation's own; anything else, and a provider's default address,
 * counts as a cloud service.
 *
 * @module shared/redaction/modelHosting
 */

/** Providers whose models never have a public default address. */
const OWN_PROVIDERS = new Set(['local', 'iassistant-conversation']);

/** Names that only resolve inside a network. */
const PRIVATE_SUFFIXES = [
  '.local',
  '.internal',
  '.lan',
  '.home.arpa',
  '.localhost',
  '.intranet',
  '.corp'
];

function isPrivateHost(host) {
  const name = String(host || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!name) return false;
  if (name === 'localhost' || name === '::1') return true;
  // IPv6 unique local addresses (fc00::/7).
  if (/^f[cd][0-9a-f]{2}:/.test(name)) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(name);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // A name without a dot (a container or a host in the same network).
  if (!name.includes('.') && !name.includes(':')) return true;
  return PRIVATE_SUFFIXES.some(suffix => name.endsWith(suffix));
}

/**
 * @param {{provider?: string, url?: string, dataHandling?: {hosting?: string}}} model
 * @returns {boolean} true when the model may run outside the organisation
 */
export function runsOutsideOrganisation(model) {
  const hosting = model?.dataHandling?.hosting;
  if (hosting === 'internal') return false;
  if (hosting === 'external') return true;
  if (model?.url) {
    try {
      return !isPrivateHost(new URL(model.url).hostname);
    } catch {
      return true;
    }
  }
  return !OWN_PROVIDERS.has(model?.provider);
}

/** Providers whose models cannot answer in a fixed JSON form (`structuredOutput.js`). */
const NO_STRUCTURED_ANSWERS = new Set(['iassistant-conversation']);

/**
 * Whether the AI search can use a model: an enabled chat model that can
 * answer in a fixed JSON form. The server refuses the others
 * (`resolveSearchModel`), so the admin page offers only these.
 *
 * @param {Object} model
 * @returns {boolean}
 */
export function canSearchWith(model) {
  if (!model || model.enabled === false || (model.modelType || 'chat') !== 'chat') return false;
  return model.supportsStructuredOutput !== false && !NO_STRUCTURED_ANSWERS.has(model.provider);
}
