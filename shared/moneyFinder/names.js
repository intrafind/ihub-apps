// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Compare names and numbers that people write differently.
 *
 * @module shared/moneyFinder/names
 */

const LEGAL_FORMS =
  /\b(?:gmbh|mbh|ag|kg|kgaa|ohg|ug|se|ek|gbr|co|ltd|limited|llc|inc|plc|bv|nv|sarl|sas|srl|spa)\b/g;

/** One key per company: `Muster Technik GmbH & Co. KG` and `MUSTER TECHNIK` are the same. */
export const companyKey = name =>
  String(name ?? '')
    .toLowerCase()
    .replace(/\be\.\s?k\./g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(LEGAL_FORMS, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const itemKey = name =>
  String(name ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

export const numberKey = number =>
  String(number ?? '')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** The last value is kept: one payment text is compared with every invoice number. */
const once = work => {
  let input;
  let output;
  return value => {
    if (value !== input) [input, output] = [value, work(value)];
    return output;
  };
};
const keyOfText = once(numberKey);
const upper = once(text => String(text ?? '').toUpperCase());

/** True when a text holds this number as a whole, whatever stands between its parts. */
export function holdsWhole(text, number, between = '[^\\p{L}\\p{N}]*') {
  const key = numberKey(number);
  // Most payments name another invoice: only a text that holds the key is looked at closely.
  if (!key || !keyOfText(text).includes(key)) return false;
  const pattern = [...key].join(between);
  return new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'u').test(upper(text));
}

/** True when a payment text names this invoice number. Two characters can mean anything. */
export const mentions = (text, number) =>
  numberKey(number).length >= 3 && holdsWhole(text, number, '[\\s\\-/._]*');

const UNITS = [
  ['hour', 'hours', 'h', 'hr', 'hrs', 'std', 'stunde', 'stunden'],
  [
    'day',
    'days',
    'd',
    'tag',
    'tage',
    'tagewerk',
    'manday',
    'mandays',
    'personentag',
    'personentage'
  ],
  ['month', 'months', 'monat', 'monate', 'mon', 'mo'],
  ['quarter', 'quarters', 'quartal', 'quartale'],
  ['year', 'years', 'jahr', 'jahre'],
  ['piece', 'pieces', 'pc', 'pcs', 'unit', 'units', 'each', 'ea', 'stück', 'stk', 'st'],
  ['kg', 'kilogram', 'kilograms', 'kilogramm'],
  ['t', 'to', 'ton', 'tons', 'tonne', 'tonnen', 'tonnes'],
  ['l', 'ltr', 'liter', 'litre', 'liters', 'litres'],
  ['m', 'meter', 'metre', 'metres', 'meters'],
  ['m2', 'm²', 'qm', 'sqm'],
  ['m3', 'm³', 'cbm'],
  ['tour', 'tours', 'touren', 'trip', 'trips', 'fahrt', 'fahrten'],
  ['flatrate', 'pauschale', 'pauschal', 'psch', 'lumpsum'],
  ['user', 'users', 'nutzer', 'licence', 'license', 'licences', 'licenses', 'lizenz', 'lizenzen'],
  ['pallet', 'pallets', 'palette', 'paletten', 'pal', 'europalette', 'europaletten', 'europallet']
];
const UNIT_KEYS = new Map(UNITS.flatMap(group => group.map(name => [name, group[0]])));

/** One key per unit, whatever its language: `Std.` and `hours` are the same. */
export const unitKey = unit => {
  const key = String(unit ?? '')
    .toLowerCase()
    .replace(/[\s.()-]+/g, '');
  return UNIT_KEYS.get(key) ?? key;
};

/** @returns {'same' | 'different' | 'unknown'} `unknown` when a unit is not in the list above */
export function compareUnits(a, b) {
  if (!a || !b) return 'unknown';
  if (unitKey(a) === unitKey(b)) return 'same';
  const known = unit => [...UNIT_KEYS.values()].includes(unitKey(unit));
  return known(a) && known(b) ? 'different' : 'unknown';
}
