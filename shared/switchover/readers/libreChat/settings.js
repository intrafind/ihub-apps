// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isSecretPath, leavesOf } from '../../ledger.js';
import { isAboutField, isPlainWords, isVariableName, maskText } from '../../secrets.js';
import { settle } from './fates.js';
import { isEmpty, unescapeKey } from './values.js';

/**
 * Settings that can hold keys, shown without them. What is shown is decided by
 * what is known to be harmless; everything else stays hidden.
 *
 * @module shared/switchover/readers/libreChat/settings
 */

/** Fields whose whole content can be a sign-in, whatever its parts are called. */
const HOLDS_KEYS = new Set(
  'headers requestHeaders oauth_headers additionalHeaders env environment proxy addParams additionalModelRequestFields body query cookies auth oauth obo'.split(
    ' '
  )
);

/** Fields that describe a service or choose something by its name. None of them holds a key. */
const HARMLESS = new Set(
  'version type transport title name label description instructions serverInstructions url baseURL apiUrl externalUrl serverUrl model models default titleModel titleMethod titleEndpoint summaryModel activityModel modelDisplayLabel provider defaultParamsEndpoint endpoint endpoints dropParams allowedDomains allowedAddresses allowedProviders capabilities recursionLimit searchProvider scraperProvider rerankerType safeSearch searchDepth strategy mistralModel voice voices language languageSTT engineSTT engineTTS theme size appearance instanceName deploymentName region logging environmentName serviceName'.split(
    ' '
  )
);

/** A long mix of letters and digits: some services put the key into the path of the address. */
const LOOKS_LIKE_KEY = /^(?=.*\d)(?=.*[a-z])[\w~.-]{20,}$/i;

/** Whether an address says only where a service is. `${WIKI_URL}` stands for a part of it. */
function isPlainAddress(text) {
  if (/[?#@]/.test(text)) return false;
  const [, path] = /^[a-z][\w+.-]*:\/\/[^/]+(.*)$/i.exec(text) ?? [];
  return path !== undefined && !path.split('/').some(segment => LOOKS_LIKE_KEY.test(segment));
}

/** A program or a script by its name or path: `npx`, `/srv/wiki/server.js`. */
const isPathOf = (text, ending) =>
  ending.test(text) && !text.split(/[\\/]/).some(part => LOOKS_LIKE_KEY.test(part));
const PROGRAM = /^(?:[\w@~.:\\/-]*[\\/])?[a-z][\w.-]{0,30}$/i;
const SCRIPT = /^[\w@~.:\\/-]+\.(?:[cm]?js|ts|py|sh|jar|exe|rb|php)$/i;

/** Only the name of a place where the key is, or what LibreChat fills in: `Bearer ${WIKI_TOKEN}`. */
const PLACE_OF_KEY =
  /^(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{([A-Z]\w{0,80})\}|\{\{([A-Z]\w{0,80})\}\})$/;
const isPlaceOfKey = text => {
  if (/^user_provided$/i.test(text)) return true;
  const [, variable, field] = PLACE_OF_KEY.exec(text) ?? [];
  return isVariableName(variable ?? field ?? '');
};
/** Headers and environment variables that never hold a key. */
const PLAIN_HEADER = /^(accept(-language|-encoding)?|content-type|user-agent)$/i;
const PLAIN_VARIABLE =
  /^(?:\w+_)?(?:log_?level|env|region|tz|lang|language|locale|timeout|debug|port|mode)$/i;

/** Whether a header or an environment variable can be shown. */
function isPlainSetting(name, value) {
  if (maskText(value) !== value) return false;
  if (PLAIN_HEADER.test(name)) return true;
  return PLAIN_VARIABLE.test(name) && value.length <= 30 && !LOOKS_LIKE_KEY.test(value);
}

/** Whether a setting can be shown in the report. In doubt it can not. */
export function isHarmless(at, value) {
  if (typeof value !== 'string') return !isSecretPath(at);
  if (isPlaceOfKey(value.trim())) return true;
  const keys = at.split('/').slice(1).map(unescapeKey);
  const name = keys.findLast(key => !/^\d+$/.test(key)) ?? '';
  if (isSecretPath(at)) return false;
  if (keys.some(key => HOLDS_KEYS.has(key))) {
    const holder = keys.at(-2);
    return ['headers', 'requestHeaders', 'env'].includes(holder) && isPlainSetting(name, value);
  }
  if (keys.includes('args')) return isPathOf(value, SCRIPT) && maskText(value) === value;
  if (name === 'command') return isPathOf(value, PROGRAM) && maskText(value) === value;
  if (!(HARMLESS.has(name) || isAboutField(keys) || isPlainWords(keys, value))) return false;
  if (maskText(value) !== value) return false;
  // Without a scheme (`${WIKI_URL}/mcp`, `wiki/mcp`) it is an address by the name of its field.
  if (/url$/i.test(name) && !value.includes('://')) return isPlainAddress(`http://${value}`);
  return [...value.matchAll(/[a-z][\w+.-]{0,30}:\/\/[^\s"'<>`)\]]+/gi)].every(([address]) =>
    isPlainAddress(address)
  );
}

/** One line for a group of settings, each value shown or hidden for itself. */
export function settleSettings(context, assistant, record, at, fate) {
  const root = context.ledger.valueAt(record.path, record.at + at);
  for (const [below, value] of leavesOf(root)) {
    if (isEmpty(value)) continue;
    settle(context, assistant, record, at + below, {
      ...fate,
      secret: !isHarmless(at + below, value),
      group: `settings ${record.at}${at}`
    });
  }
}
