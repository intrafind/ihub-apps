// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The built-in patterns of content guardrails (`shared/guardrails/patterns.js`)
 * and the shared detection (`shared/guardrails/detect.js`): each kind finds
 * what it should, throws out what only looks right (bad checksums, dates,
 * order numbers), and reports offsets on the original text, also when the
 * text hides a match behind invisible or full-width characters.
 *
 * All values are invented test data.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_PATTERNS,
  base58CheckValid,
  bech32Valid,
  deHealthInsuranceValid,
  deIdCardValid,
  deSocialSecurityValid,
  deTaxIdValid,
  deVatIdValid,
  ibanChecksumValid,
  luhnValid
} from '../../../shared/guardrails/patterns.js';
import { detectPatterns, countKinds, dropOverlaps } from '../../../shared/guardrails/detect.js';
import { performance } from 'node:perf_hooks';
import { normalizeForMatching, toOriginalRange } from '../../../shared/guardrails/normalize.js';
import { BUILTIN_KINDS } from '../../../shared/guardrails/kinds.js';

function found(kind, text) {
  return BUILTIN_PATTERNS[kind].scan(text).map(({ start, end }) => text.slice(start, end));
}

describe('built-in patterns', () => {
  it('has a pattern for every built-in kind, each with a bounded match length', () => {
    assert.deepEqual(Object.keys(BUILTIN_PATTERNS).sort(), [...BUILTIN_KINDS].sort());
    for (const pattern of Object.values(BUILTIN_PATTERNS)) {
      assert.ok(pattern.maxMatchLength > 0 && pattern.maxMatchLength <= 256);
    }
  });

  it('finds e-mail addresses', () => {
    assert.deepEqual(found('email', 'Write to max.mustermann@example.com today.'), [
      'max.mustermann@example.com'
    ]);
    assert.deepEqual(found('email', 'no address here: user@ and @example.com'), []);
  });

  it('finds IBANs with and without spaces, and only with a valid checksum', () => {
    assert.deepEqual(found('iban', 'IBAN DE89 3704 0044 0532 0130 00 please'), [
      'DE89 3704 0044 0532 0130 00'
    ]);
    assert.deepEqual(found('iban', 'IBAN DE89370400440532013000.'), ['DE89370400440532013000']);
    // One digit off: the checksum fails.
    assert.deepEqual(found('iban', 'IBAN DE89 3704 0044 0532 0130 01'), []);
    // Does not swallow the next upper-case word.
    assert.deepEqual(found('iban', 'GB82 WEST 1234 5698 7654 32 BIC'), [
      'GB82 WEST 1234 5698 7654 32'
    ]);
    assert.equal(ibanChecksumValid('DE89370400440532013000'), true);
    // An IBAN behind a candidate that is not one is still found.
    assert.deepEqual(found('iban', 'RG24 1234 IBAN DE89 3704 0044 0532 0130 00'), [
      'DE89 3704 0044 0532 0130 00'
    ]);
    // Two IBANs in a row: both are found.
    assert.deepEqual(found('iban', 'DE89 3704 0044 0532 0130 00 DE89 3704 0044 0532 0130 00'), [
      'DE89 3704 0044 0532 0130 00',
      'DE89 3704 0044 0532 0130 00'
    ]);
  });

  it('finds card numbers that pass Luhn and start like a card', () => {
    assert.deepEqual(found('creditCard', 'Card 4111 1111 1111 1111 expires'), [
      '4111 1111 1111 1111'
    ]);
    assert.deepEqual(found('creditCard', 'Card 4111 1111 1111 1112'), []);
    // Passes Luhn but no network starts with 9.
    assert.equal(luhnValid('9999999999999995'), true);
    assert.deepEqual(found('creditCard', 'Order 9999 9999 9999 9995'), []);
    // A card followed by its expiry or its security code is still found.
    assert.deepEqual(found('creditCard', 'Card 4111 1111 1111 1111 12 28'), [
      '4111 1111 1111 1111'
    ]);
    assert.deepEqual(found('creditCard', 'Card 4111 1111 1111 1111 123'), ['4111 1111 1111 1111']);
  });

  it('finds German tax IDs only with a valid check digit', () => {
    assert.equal(deTaxIdValid('86095742719'), true);
    assert.equal(deTaxIdValid('86095742718'), false);
    assert.equal(deTaxIdValid('01234567890'), false);
    assert.deepEqual(found('deTaxId', 'Steuer-ID 86 095 742 719.'), ['86 095 742 719']);
  });

  it('finds German social security numbers only with a valid check digit', () => {
    assert.equal(deSocialSecurityValid('65170839J003'), true);
    assert.equal(deSocialSecurityValid('15 070649 C 103'), true);
    assert.equal(deSocialSecurityValid('12190367K006'), false);
    assert.equal(deSocialSecurityValid('65171339J003'), false, 'month 13');
    assert.deepEqual(found('deSocialSecurity', 'RV-Nr. 65 170839 J 003, bitte prüfen'), [
      '65 170839 J 003'
    ]);
    assert.deepEqual(found('deSocialSecurity', 'Auftrag 65170839J004'), []);
  });

  it('finds German health insurance numbers only with a valid check digit', () => {
    assert.equal(deHealthInsuranceValid('A123456780'), true);
    assert.equal(deHealthInsuranceValid('A123456781'), false);
    assert.deepEqual(found('deHealthInsurance', 'KVNR: A123456780.'), ['A123456780']);
    assert.deepEqual(found('deHealthInsurance', 'Artikel XA123456780 und A1234567801'), []);
  });

  it('finds German VAT IDs only with a valid check digit', () => {
    assert.equal(deVatIdValid('DE136695976'), true);
    assert.equal(deVatIdValid('DE 811 569 869'), true);
    assert.equal(deVatIdValid('DE136695977'), false);
    assert.deepEqual(found('deVatId', 'USt-IdNr. DE136695976 und DE 811 569 869'), [
      'DE136695976',
      'DE 811 569 869'
    ]);
    assert.deepEqual(found('deVatId', 'DE136695977'), []);
  });

  it('finds ID card and passport numbers with their check digit, or next to a naming word', () => {
    assert.equal(deIdCardValid('T220001293'), true);
    assert.equal(deIdCardValid('C01X00T478'), true);
    assert.equal(deIdCardValid('T220001294'), false);
    assert.deepEqual(found('deIdCard', 'IDD<<T220001293<<<<'), ['T220001293']);
    assert.deepEqual(found('deIdCard', 'Dokument T220001293 liegt vor'), ['T220001293']);
    // Without the check digit only after a word that names the document.
    assert.deepEqual(found('deIdCard', 'Personalausweis-Nr.: T22000129'), ['T22000129']);
    assert.deepEqual(found('deIdCard', 'Passport number C01X00T47'), ['C01X00T47']);
    assert.deepEqual(found('deIdCard', 'Bestellung T22000129 ist da'), []);
    // Letters only (a word in capitals) never count.
    assert.deepEqual(found('deIdCard', 'Reisepass: TRYXCHNGZ'), []);
  });

  it('finds German tax numbers, postal codes and number plates only next to a naming word', () => {
    assert.deepEqual(found('deTaxNumber', 'Steuernummer: 181/815/08155'), ['181/815/08155']);
    assert.deepEqual(found('deTaxNumber', 'St.-Nr. 2181508150'), ['2181508150']);
    assert.deepEqual(found('deTaxNumber', 'Aktenzeichen 181/815/08155'), []);
    assert.deepEqual(found('dePostalCode', 'PLZ 80331 München'), ['80331']);
    assert.deepEqual(found('dePostalCode', 'Postleitzahl: 01067'), ['01067']);
    assert.deepEqual(found('dePostalCode', 'Rechnung 80331 vom 3.2.'), []);
    // A full stop or a comma may end it; a decimal part may not.
    assert.deepEqual(found('dePostalCode', 'Die PLZ ist 80331.'), ['80331']);
    assert.deepEqual(found('dePostalCode', 'PLZ 80331, München'), ['80331']);
    assert.deepEqual(found('dePostalCode', 'PLZ 80331,50'), []);
    assert.deepEqual(found('deLicensePlate', 'Kennzeichen M-AB 1234'), ['M-AB 1234']);
    assert.deepEqual(found('deLicensePlate', 'Kfz: B XY 123E'), ['B XY 123E']);
    assert.deepEqual(found('deLicensePlate', 'Raum M-AB 1234'), []);
  });

  it('finds commercial register numbers', () => {
    assert.deepEqual(found('deCommercialRegister', 'Amtsgericht München HRB 12345'), ['HRB 12345']);
    assert.deepEqual(found('deCommercialRegister', 'HRA1234 und SHRB 5'), ['HRA1234']);
  });

  it('finds IPv4 and IPv6 addresses but not version numbers or times', () => {
    assert.deepEqual(found('ipAddress', 'Server 192.0.2.10.'), ['192.0.2.10']);
    assert.deepEqual(found('ipAddress', 'Host 2001:db8::8a2e:370:7334 and ::1'), [
      '2001:db8::8a2e:370:7334'
    ]);
    assert.deepEqual(found('ipAddress', 'Version 1.2.3.400 at 12:30:45'), []);
    assert.deepEqual(found('ipAddress', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'), [
      '2001:0db8:85a3:0000:0000:8a2e:0370:7334'
    ]);
  });

  it('finds MAC addresses', () => {
    assert.deepEqual(found('macAddress', 'MAC 00:1A:2B:3C:4D:5E, 00-1a-2b-3c-4d-5e'), [
      '00:1A:2B:3C:4D:5E',
      '00-1a-2b-3c-4d-5e'
    ]);
    assert.deepEqual(found('macAddress', 'Cisco 001a.2b3c.4d5e'), ['001a.2b3c.4d5e']);
    assert.deepEqual(found('macAddress', '00:1A:2B:3C:4D'), []);
  });

  it('finds Bitcoin addresses only with a valid checksum', () => {
    assert.equal(base58CheckValid('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'), true);
    assert.equal(base58CheckValid('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb'), false);
    assert.equal(bech32Valid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), true);
    assert.equal(bech32Valid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdr'), false);
    assert.deepEqual(
      found(
        'cryptoWallet',
        'Send to 3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy or bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq.'
      ),
      ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq']
    );
    assert.deepEqual(found('cryptoWallet', 'Ticket 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb'), []);
  });

  it('finds phone numbers but not dates', () => {
    assert.deepEqual(found('phone', 'Call +49 89 1234567 or 089 12345678.'), [
      '+49 89 1234567',
      '089 12345678'
    ]);
    assert.deepEqual(found('phone', 'On 12.03.2024 at 10:00'), []);
    assert.deepEqual(found('phone', 'Termin 01.02.2024 12345'), []);
    // A number behind a rejected candidate is still found, and so are two in a row.
    assert.deepEqual(found('phone', 'Am 01.02.2024 0171 1234567'), ['0171 1234567']);
    assert.deepEqual(found('phone', 'Tel 030 1234567 / 0171 7654321'), [
      '030 1234567',
      '0171 7654321'
    ]);
  });

  it('finds provider keys and private key headers', () => {
    assert.deepEqual(found('providerKey', 'key sk-abcdefghijklmnopqrstuvwxyz123456 end'), [
      'sk-abcdefghijklmnopqrstuvwxyz123456'
    ]);
    assert.deepEqual(found('providerKey', 'AKIAABCDEFGHIJKLMNOP'), ['AKIAABCDEFGHIJKLMNOP']); // gitleaks:allow (AWS docs example key)
    assert.deepEqual(found('privateKey', '-----BEGIN RSA PRIVATE KEY-----\nMII'), [
      '-----BEGIN RSA PRIVATE KEY-----'
    ]);
  });
});

describe('detectPatterns', () => {
  const all = [{ type: 'builtin', patterns: [...BUILTIN_KINDS] }];

  it('reports each German number once, as its own kind', () => {
    const text =
      'KVNR A123456780, RV-Nr. 65 170839 J 003, USt-IdNr. DE136695976, Steuer-ID 86 095 742 719, Ausweis T220001293';
    const { findings } = detectPatterns(text, all);
    assert.deepEqual(countKinds(findings), {
      deHealthInsurance: 1,
      deSocialSecurity: 1,
      deVatId: 1,
      deTaxId: 1,
      deIdCard: 1
    });
  });

  it('does not report the digits of an IBAN as a phone number too', () => {
    const text = 'IBAN DE89 3704 0044 0532 0130 00 and phone +49 89 1234567';
    const { findings } = detectPatterns(text, all);
    assert.deepEqual(countKinds(findings), { iban: 1, phone: 1 });
  });

  it('stays fast on an attachment with thousands of numbers', () => {
    const line =
      'IBAN DE89 3704 0044 0532 0130 00, phone +49 89 1234567, card 4111 1111 1111 1111.\n';
    const text = line.repeat(5000);
    const started = performance.now();
    const { findings, truncated } = detectPatterns(text, all);
    const elapsed = performance.now() - started;
    assert.equal(findings.length, 150);
    assert.ok(truncated > 0);
    assert.ok(elapsed < 600, `took ${Math.round(elapsed)} ms`);
  });

  it('drops a weaker finding inside a stronger one, wherever it lies', () => {
    const findings = dropOverlaps([
      { kind: 'phone', start: 50, end: 60 },
      { kind: 'iban', start: 0, end: 30 },
      { kind: 'phone', start: 5, end: 15 },
      { kind: 'iban', start: 40, end: 70 },
      { kind: 'email', start: 80, end: 90 }
    ]);
    assert.deepEqual(
      findings.map(finding => `${finding.kind}@${finding.start}`),
      ['iban@0', 'iban@40', 'email@80']
    );
  });

  it('finds a match hidden by a zero-width space and reports the original offsets', () => {
    const text = 'IBAN DE89\u200B3704 0044 0532 0130 00!';
    const { findings } = detectPatterns(text, all);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, 'iban');
    assert.equal(
      text.slice(findings[0].start, findings[0].end),
      'DE89\u200B3704 0044 0532 0130 00'
    );
  });

  it('folds full-width digits', () => {
    const text = 'Karte ４１１１ １１１１ １１１１ １１１１';
    const { findings } = detectPatterns(text, all);
    assert.deepEqual(countKinds(findings), { creditCard: 1 });
  });

  it('matches word lists case-insensitively and as whole words', () => {
    const detectors = [{ type: 'wordlist', label: 'projects', words: ['Falcon', 'red team'] }];
    const { findings } = detectPatterns('The FALCON plan, falconry and the Red Team.', detectors);
    assert.equal(findings.length, 2);
    assert.ok(findings.every(finding => finding.label === 'projects' && finding.kind === 'word'));
  });

  it('runs a custom regex through the runner it is given', () => {
    let called = 0;
    const runRegex = (detector, text) => {
      called += 1;
      const at = text.indexOf('PRJ-');
      return at === -1 ? [] : [{ start: at, end: at + 8 }];
    };
    const { findings } = detectPatterns(
      'see PRJ-1234',
      [{ type: 'regex', label: 'project', pattern: 'PRJ-\\d{4}' }],
      { runRegex }
    );
    assert.equal(called, 1);
    assert.deepEqual(findings, [
      { kind: 'custom', detector: 'regex', label: 'project', start: 4, end: 12 }
    ]);
  });

  it('never puts the matched text into a finding', () => {
    const { findings } = detectPatterns('max.mustermann@example.com', all);
    assert.ok(!JSON.stringify(findings).includes('mustermann'));
  });
});

describe('normalizeForMatching', () => {
  it('leaves ASCII as it is', () => {
    const normalized = normalizeForMatching('plain text');
    assert.equal(normalized.text, 'plain text');
    assert.deepEqual(toOriginalRange(normalized, 1, 3), { start: 1, end: 3 });
  });

  it('drops soft hyphens and maps back across them', () => {
    const original = 'Ge\u00ADheim';
    const normalized = normalizeForMatching(original);
    assert.equal(normalized.text, 'Geheim');
    assert.deepEqual(toOriginalRange(normalized, 0, 6), { start: 0, end: 7 });
  });
});
