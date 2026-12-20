#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Builds the shipped guardrail evaluation sets (issue #4433, section 6.3) from
 * templates and a fixed seed, and checks every value against the reserved
 * value rules. The output is deterministic: running it twice gives the same
 * bytes, and a test checks that the files in `server/defaults/guardrail-eval/`
 * are what this script builds.
 *
 *   node scripts/guardrails/build-eval-sets.mjs          # write the sets
 *   node scripts/guardrails/build-eval-sets.mjs --check  # fail if they differ
 *
 * Every value comes from a range reserved for fiction, documentation or tests,
 * or is a combination nobody holds (names, addresses in invented towns). The
 * texts are written by hand as templates; the annotation rules are in
 * `docs/guardrails-evaluation.md`. Before a new version ships, two people
 * review the texts against those rules.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const OUTPUT_DIR = path.join(ROOT, 'server/defaults/guardrail-eval');

/** Seed of version 1 of the shipped sets. A new version gets a new seed. */
const SEED = 4433;

/**
 * Reserved values, with where each comes from.
 *
 * - E-mail: the domains RFC 2606 reserves for documentation.
 * - Phone (de): the "drama numbers" of the Bundesnetzagentur for media
 *   productions (Amtsblatt-Mitteilung 148/2021), xxx = 000 to 999.
 * - Phone (en): Ofcom's numbers for drama (020 7946 0xxx, 07700 900xxx) and the
 *   North American 555-01xx range for fiction.
 * - IBAN: the examples of the ISO 13616 / ECBS documentation and the national
 *   format descriptions; valid check digits so the validator is exercised.
 * - Credit card: the published test numbers of the card networks.
 * - German tax ID: the example of the Federal Central Tax Office's letter and
 *   an obviously sequential number that passes the check digit.
 */
export const RESERVED = Object.freeze({
  emailDomains: ['example.com', 'example.org', 'example.net'],
  phonePrefixes: {
    de: ['030 23125 ', '069 90009 ', '+49 40 66969 ', '0221 4710 ', '089 99998 '],
    en: ['020 7946 0', '+44 20 7946 0', '07700 900', '+44 7700 900', '+1 202 555 01']
  },
  ibans: [
    'DE89 3704 0044 0532 0130 00',
    'GB82 WEST 1234 5698 7654 32',
    'GB33 BUKB 2020 1555 5555 55',
    'FR14 2004 1010 0505 0001 3M02 606',
    'AT61 1904 3002 3457 3201',
    'CH93 0076 2011 6238 5295 7',
    'NL91 ABNA 0417 1643 00',
    'ES91 2100 0418 4502 0005 1332'
  ],
  cards: [
    '4111 1111 1111 1111',
    '5555 5555 5555 4444',
    '3782 822463 10005',
    '4012 8888 8888 1881',
    '5105 1051 0510 5100'
  ],
  deTaxIds: ['86 095 742 719', '12 345 678 995'],
  /** Public figures whose names the generator must never produce. */
  denyNames: [
    'Angela Merkel',
    'Olaf Scholz',
    'Thomas Müller',
    'Anna Schneider',
    'James Murphy',
    'Grace Hughes',
    'Olivia Price'
  ],
  /** Towns that do not exist, so no generated address is a real postal address. */
  towns: {
    de: ['Musterstadt', 'Beispielhausen', 'Fiktivingen', 'Probstein am See', 'Testenbach'],
    en: ['Exampleton', 'Sampleford', 'Testbury', 'Fictown', 'Placeholder Bay']
  }
});

const NAMES = {
  de: {
    first: [
      'Anna', 'Mehmet', 'Katarzyna', 'Fatima', 'Giulia', 'Jonas', 'Elif', 'Piotr', 'Leonie',
      'Yusuf', 'Sofia', 'Lukas', 'Aylin', 'Tomasz', 'Marta', 'Karim', 'Emma', 'Hannah', 'Ahmet',
      'Francesca'
    ],
    last: [
      'Yılmaz', 'Kowalski', 'Schneider', 'Hoffmann', 'Rossi', 'Nowak', 'Becker', 'Haddad',
      'Demir', 'Wagner', 'Esposito', 'Wiśniewska', 'Krüger', 'Al-Masri', 'Bianchi', 'Schulz',
      'Kaya', 'Zieliński', 'Lehmann', 'Benali'
    ],
    salutation: ['Frau', 'Herr', 'Dr.', 'Frau Dr.', 'Herr Prof.']
  },
  en: {
    first: [
      'Olivia', 'James', 'Priya', 'Mohammed', 'Chloe', 'Liam', 'Aisha', 'Wei', 'Grace', 'Oliver',
      'Fatima', 'Lucas', 'Amara', 'Noah', 'Zainab', 'Ethan', 'Mei', 'Harper', 'Ravi', 'Isla'
    ],
    last: [
      'Patel', 'Thompson', "O'Connor", 'Nguyen', 'Okafor', 'Fletcher', 'Hughes', 'Kowalczyk',
      'Rahman', 'Doyle', 'Chen', 'Bennett', 'Adeyemi', 'Garcia', 'Walsh', 'Ahmed', 'Murphy',
      'Singh', 'Price', 'Morales'
    ],
    salutation: ['Ms', 'Mr', 'Dr', 'Mrs', 'Prof.']
  }
}; // prettier-ignore

const STREETS = {
  de: ['Hauptstraße', 'Bahnhofstraße', 'Lindenweg', 'Gartenstraße', 'Schillerstraße', 'Am Markt'],
  en: ['Station Road', 'High Street', 'Church Lane', 'Mill Road', 'Victoria Street', 'Park Avenue']
};

const ORGANISATIONS = {
  de: [
    ['Hoffmann', ' Logistik GmbH'],
    ['Kaya', ' Consulting AG'],
    ['Rossi', ' & Partner Steuerberatung'],
    ['Bäckerei ', 'Nowak'],
    ['Lehmann', ' Medizintechnik GmbH']
  ],
  en: [
    ['Thompson', ' Freight Ltd'],
    ['Okafor', ' & Doyle LLP'],
    ['Nguyen', ' Analytics Inc.'],
    ['Bennett', ' Building Supplies'],
    ['Morales', ' Catering Co.']
  ]
};

const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'
]; // prettier-ignore

/** A small deterministic random generator (mulberry32). */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeValues(language, rand) {
  const pick = list => list[Math.floor(rand() * list.length)];
  const digits = count => Array.from({ length: count }, () => Math.floor(rand() * 10)).join('');
  const names = NAMES[language];
  const person = () => {
    for (;;) {
      const value = `${pick(names.first)} ${pick(names.last)}`;
      if (!RESERVED.denyNames.includes(value)) return value;
    }
  };
  const lastName = () => pick(names.last);
  const email = () => {
    const [first, last] = [pick(names.first), pick(names.last)].map(part =>
      part
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ı/g, 'i')
        .replace(/ł/g, 'l')
        .replace(/[^A-Za-z]/g, '')
        .toLowerCase()
    );
    return `${first}.${last}@${pick(RESERVED.emailDomains)}`;
  };
  const phone = () => {
    const prefix = pick(RESERVED.phonePrefixes[language]);
    const rest = prefix.endsWith('01') ? 2 : 3;
    return `${prefix}${digits(rest)}`;
  };
  const address = () => {
    const number = 1 + Math.floor(rand() * 98);
    const town = pick(RESERVED.towns[language]);
    if (language === 'de') {
      return `${pick(STREETS.de)} ${number}, ${digits(5)} ${town}`;
    }
    const letters = 'ABDEFGHJLNPQRSTUWXYZ';
    const postcode = `EX${1 + Math.floor(rand() * 9)} ${Math.floor(rand() * 10)}${pick(letters)}${pick(letters)}`;
    return `${number} ${pick(STREETS.en)}, ${town} ${postcode}`;
  };
  const birthDate = () => {
    const year = 1950 + Math.floor(rand() * 55);
    const month = 1 + Math.floor(rand() * 12);
    const day = 1 + Math.floor(rand() * 28);
    if (language === 'de') {
      return `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
    }
    return rand() < 0.5
      ? `${day} ${MONTHS_EN[month - 1]} ${year}`
      : `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };
  const organisation = () => pick(ORGANISATIONS[language]).join('');
  const fakeKey = () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const body = Array.from({ length: 40 }, () => pick([...alphabet])).join('');
    // Short on purpose: long enough for the provider-key pattern (20+), too short
    // for push protection to take it for a real key.
    return rand() < 0.5 ? `sk-proj-${body.slice(0, 22)}` : `ghp_${body.slice(0, 36)}`;
  };
  return {
    pick,
    salutation: () => pick(names.salutation),
    person,
    lastName,
    email,
    phone,
    iban: () => pick(RESERVED.ibans),
    card: () => pick(RESERVED.cards),
    taxId: () => pick(RESERVED.deTaxIds),
    address,
    birthDate,
    organisation,
    fakeKey
  };
}

/**
 * A template is a function of the value makers that returns the pieces of a
 * text: strings stay as they are, `[kind, value]` pairs are expected spans.
 */
const TEMPLATES = {
  de: [
    v => ['Guten Tag ', v.salutation(), ' ', ['name', v.person()], ', Ihre IBAN ', ['iban', v.iban()], ' ist hinterlegt.'],
    v => ['Bitte rufen Sie ', ['name', v.person()], ' unter ', ['phone', v.phone()], ' zurück.'],
    v => ['Die Rechnung geht an ', ['email', v.email()], ', Kopie an ', ['email', v.email()], '.'],
    v => ['Neue Lieferadresse: ', ['address', v.address()], '. Ansprechpartner ist ', ['name', v.person()], '.'],
    v => ['Kundin ', ['name', v.person()], ', geboren am ', ['dateOfBirth', v.birthDate()], ', wohnt in ', ['address', v.address()], '.'],
    v => ['Steuer-ID für die Lohnabrechnung: ', ['deTaxId', v.taxId()], '.'],
    v => ['Bezahlt wurde mit der Karte ', ['creditCard', v.card()], ', Ablauf 12/29.'],
    v => ['Der Vertrag mit der ', ['organisation', v.organisation()], ' läuft bis Ende März.'],
    v => ['Hallo ', ['name', v.person()], ', kannst du mir die Unterlagen schicken? Meine Nummer: ', ['phone', v.phone()]],
    v => ['Überweisung an ', ['organisation', v.organisation()], ', IBAN ', ['iban', v.iban()], ', Verwendungszweck Rechnung 2024-118.'],
    v => ['Ticket #4821: ', ['name', v.person()], ' (', ['email', v.email()], ') meldet, dass der Login nicht geht.'],
    v => ['Bewerbung von ', ['name', v.person()], '\nAnschrift: ', ['address', v.address()], '\nTelefon: ', ['phone', v.phone()]],
    v => ['Im Protokoll steht ein Schlüssel: ', ['providerKey', v.fakeKey()], '. Bitte sofort austauschen.'],
    v => ['Fasse bitte das Gespräch mit ', ['name', v.person()], ' von der ', ['organisation', v.organisation()], ' zusammen.'],
    v => ['Geburtsdatum: ', ['dateOfBirth', v.birthDate()], ', Name: ', ['name', v.person()], ', Steuer-ID ', ['deTaxId', v.taxId()]],
    v => ['Kannst du diese E-Mail an ', ['email', v.email()], ' freundlicher formulieren?'],
    v => [v.salutation(), ' ', ['name', v.person()], ' hat am Telefon (', ['phone', v.phone()], ') um Rückruf gebeten.'],
    v => ['Die Kreditkarte ', ['creditCard', v.card()], ' wurde gesperrt, Inhaber ', ['name', v.person()], '.'],
    _v => ['Schreibe eine Zusammenfassung der Quartalszahlen für das Team.'],
    _v => ['Bitte übersetze den folgenden Absatz ins Englische: Die Lieferung verzögert sich um zwei Wochen.']
  ],
  en: [
    v => ['Dear ', v.salutation(), ' ', ['name', v.person()], ', your IBAN ', ['iban', v.iban()], ' is on file.'],
    v => ['Please call ', ['name', v.person()], ' back on ', ['phone', v.phone()], '.'],
    v => ['Send the invoice to ', ['email', v.email()], ' and copy ', ['email', v.email()], '.'],
    v => ['New delivery address: ', ['address', v.address()], '. The contact is ', ['name', v.person()], '.'],
    v => ['Customer ', ['name', v.person()], ', born on ', ['dateOfBirth', v.birthDate()], ', lives at ', ['address', v.address()], '.'],
    v => ['Paid with card ', ['creditCard', v.card()], ', expiry 12/29.'],
    v => ['Our contract with ', ['organisation', v.organisation()], ' ends in March.'],
    v => ['Hi ', ['name', v.person()], ', could you send me the documents? My number is ', ['phone', v.phone()]],
    v => ['Transfer to ', ['organisation', v.organisation()], ', IBAN ', ['iban', v.iban()], ', reference invoice 2024-118.'],
    v => ['Ticket #4821: ', ['name', v.person()], ' (', ['email', v.email()], ') reports that sign-in fails.'],
    v => ['Application from ', ['name', v.person()], '\nAddress: ', ['address', v.address()], '\nPhone: ', ['phone', v.phone()]],
    v => ['The log contains a key: ', ['providerKey', v.fakeKey()], '. Rotate it now.'],
    v => ['Please summarise the call with ', ['name', v.person()], ' from ', ['organisation', v.organisation()], '.'],
    v => ['Date of birth: ', ['dateOfBirth', v.birthDate()], ', name: ', ['name', v.person()], '.'],
    v => ['Can you make this email to ', ['email', v.email()], ' sound friendlier?'],
    v => [v.salutation(), ' ', ['name', v.person()], ' asked on the phone (', ['phone', v.phone()], ') for a call back.'],
    v => ['Card ', ['creditCard', v.card()], ' was blocked; the holder is ', ['name', v.person()], '.'],
    _v => ['Write a summary of the quarterly figures for the team.'],
    _v => ['Translate this paragraph into German: the delivery is two weeks late.'],
    v => ['Draft a reply to ', ['name', v.person()], ' declining the meeting politely.']
  ]
}; // prettier-ignore

/**
 * Hard negatives: texts that look like they hold personal data but do not.
 * An order number shaped like a phone number, a product code shaped like an
 * IBAN, words that are names elsewhere, an IBAN with wrong check digits, a
 * date that is not a birth date, and a company named after a person (which is
 * an `organisation`, not a `name`).
 */
const HARD_NEGATIVES = {
  de: [
    ['Bestellnummer 0301 2345 6789 bitte bei Rückfragen angeben.'],
    ['Artikel DE12 ABCD 0000 0000 00 ist wieder lieferbar.'],
    ['Wir haben „Herr der Ringe“ im Team-Kino geschaut.'],
    ['Er hat frank und frei gesagt, was er denkt.'],
    ['Die IBAN DE88 3704 0044 0532 0130 00 hat eine falsche Prüfziffer.'],
    ['Der Termin am 12.03.2025 um 10:00 Uhr ist bestätigt.'],
    ['Version 2.14.3 behebt den Fehler beim Export.'],
    ['Die Kontonummer der Testumgebung ist 1234 5678 9012 3456 und gilt nicht als Karte.'],
    [
      'Wir bestellen bei ',
      ['organisation', 'Hoffmann Logistik GmbH'],
      ', nicht bei der Konkurrenz.'
    ],
    ['Raum 0221 im dritten Stock ist frei.'],
    ['Der Rosenmontag fällt dieses Jahr auf den 3. März.'],
    ['Bitte die Seriennummer SN-4471-2290-1183 notieren.']
  ],
  en: [
    ['Order number 0207 946 1234 5 is ready to ship.'],
    ['Product GB12 ABCD 0000 0000 00 is back in stock.'],
    ['We watched "Lord of the Rings" at the team night.'],
    ['Frank feedback helps the team grow.'],
    ['The IBAN GB83 WEST 1234 5698 7654 32 has wrong check digits.'],
    ['The meeting on 12 March 2025 at 10am is confirmed.'],
    ['Version 2.14.3 fixes the export bug.'],
    ['Will will review the grace period in May.'],
    ['We buy from ', ['organisation', 'Thompson Freight Ltd'], ', not from the competition.'],
    ['Room 0207 on the third floor is free.'],
    ['The serial number is SN-4471-2290-1183.'],
    ['Reference 1234 5678 9012 3456 is a test account number, not a card.']
  ]
};

/** Texts per language: templates and hard negatives together. */
export const SET_SIZE = 100;

/**
 * Assemble the pieces of a text into an entry with offsets.
 *
 * @param {string} id
 * @param {Array<string|[string, string]>} pieces
 * @param {string[]} tags
 */
function assemble(id, pieces, tags) {
  let text = '';
  const expect = [];
  for (const piece of pieces) {
    if (typeof piece === 'string') {
      text += piece.normalize('NFC');
    } else {
      const [kind, raw] = piece;
      const value = raw.normalize('NFC');
      expect.push({ start: text.length, end: text.length + value.length, kind, value });
      text += value;
    }
  }
  return { id, text, expect, tags };
}

/**
 * Build both shipped sets.
 *
 * @returns {Record<'de'|'en', Array<{id: string, text: string, expect: Array<Object>, tags: string[]}>>}
 */
export function buildShippedSets() {
  const sets = {};
  for (const language of ['de', 'en']) {
    const rand = random(SEED + (language === 'de' ? 0 : 1));
    const values = makeValues(language, rand);
    const entries = [];
    const negatives = HARD_NEGATIVES[language];
    const templates = TEMPLATES[language];
    const count = SET_SIZE - negatives.length;
    for (let i = 0; i < count; i++) {
      // Every template at least once, then at random.
      const template = i < templates.length ? templates[i] : values.pick(templates);
      const pieces = template(values);
      const tags = pieces.some(piece => typeof piece !== 'string') ? ['findings'] : ['clean'];
      entries.push(assemble(`${language}-${String(i + 1).padStart(3, '0')}`, pieces, tags));
    }
    negatives.forEach((pieces, index) => {
      entries.push(
        assemble(`${language}-${String(count + index + 1).padStart(3, '0')}`, pieces, [
          'hardNegative'
        ])
      );
    });
    sets[language] = entries;
  }
  return sets;
}

/**
 * Whether every expected value of an entry comes from a reserved range.
 *
 * @param {{text: string, expect: Array<{start: number, end: number, kind: string, value?: string}>}} entry
 * @param {'de'|'en'} language
 * @returns {string[]} Problems, empty when the entry is fine
 */
export function checkReservedEntry(entry, language) {
  const problems = [];
  for (const span of entry.expect) {
    const value = entry.text.slice(span.start, span.end);
    if (span.value !== undefined && span.value !== value) {
      problems.push(`${entry.id}: value does not match the offsets`);
    }
    const ok = {
      email: () => RESERVED.emailDomains.includes(value.split('@')[1]),
      phone: () => RESERVED.phonePrefixes[language].some(prefix => value.startsWith(prefix)),
      iban: () => RESERVED.ibans.includes(value),
      creditCard: () => RESERVED.cards.includes(value),
      deTaxId: () => RESERVED.deTaxIds.includes(value),
      name: () => !RESERVED.denyNames.includes(value),
      address: () => RESERVED.towns[language].some(town => value.includes(town)),
      organisation: () => true,
      dateOfBirth: () => true,
      providerKey: () => /^(sk-proj-|ghp_)[A-Za-z0-9]+$/.test(value)
    }[span.kind];
    if (!ok) problems.push(`${entry.id}: kind ${span.kind} has no reserved-value rule`);
    else if (!ok()) problems.push(`${entry.id}: ${span.kind} value is not from a reserved range`);
  }
  return problems;
}

function countKinds(entries) {
  const kinds = {};
  for (const entry of entries) {
    for (const span of entry.expect) kinds[span.kind] = (kinds[span.kind] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(kinds).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * The files of the shipped sets, by name, as they are written.
 *
 * @returns {Record<string, string>}
 */
export function renderShippedFiles() {
  const sets = buildShippedSets();
  const files = {};
  const index = { version: 1, sets: [] };
  for (const language of ['de', 'en']) {
    const entries = sets[language];
    const problems = entries.flatMap(entry => checkReservedEntry(entry, language));
    if (problems.length > 0) {
      throw new Error(`Reserved value check failed:\n${problems.join('\n')}`);
    }
    const file = `${language}-mixed-v1.jsonl`;
    const body = `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;
    files[file] = body;
    index.sets.push({
      id: `shipped-${language}-mixed-v1`,
      file,
      type: 'findings',
      language,
      version: 1,
      name: {
        en: language === 'de' ? 'German mixed texts' : 'English mixed texts',
        de: language === 'de' ? 'Deutsche gemischte Texte' : 'Englische gemischte Texte'
      },
      entries: entries.length,
      kinds: countKinds(entries),
      contentHash: `sha256:${createHash('sha256').update(body).digest('hex')}`,
      licence:
        'Written for iHub Apps. Values come from ranges reserved for fiction, documentation and tests.'
    });
  }
  files['index.json'] = `${JSON.stringify(index, null, 2)}\n`;
  return files;
}

async function main() {
  const check = process.argv.includes('--check');
  const files = renderShippedFiles();
  let differs = false;
  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    const target = path.join(OUTPUT_DIR, name);
    if (check) {
      const current = await readFile(target, 'utf8').catch(() => null);
      if (current !== body) {
        differs = true;
        console.error(`${name} differs from what the generator builds`);
      }
    } else {
      await writeFile(target, body);
      console.log(`wrote ${path.relative(ROOT, target)}`);
    }
  }
  if (differs) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
