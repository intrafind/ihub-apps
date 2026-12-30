// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a person sees of a run: the claims to check, the letters to approve,
 * and the report. All of it is written from the result by fixed sentences.
 *
 * Quotes and titles come from documents of other companies. In the report
 * they are escaped, so none of them can add a link or a picture to it.
 *
 * @module shared/moneyFinder/report
 */
import { add, cents } from './decimal.js';
import {
  KIND_NAMES,
  NOTES,
  day,
  draftLetter,
  explain,
  money,
  sentence,
  stepLabel
} from './texts.js';

/** What stays below what a person can approve in one text (200,000 characters). */
const MAX_LETTERS_CHARS = 180_000;
/** The report lists this many entries of a list and counts the rest. */
const MAX_LISTED = 200;

const pick = (lang, en, de) => (lang === 'de' ? de : en);
const oneLine = text =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
/** Text of a document in the report: no mark-up, and no address that turns into a link. */
const escape = text =>
  oneLine(text)
    .replace(/[\\`*_[\]{}<>#|~!&]/g, '\\$&')
    .replace(/:(?=\/\/)|(?<=www)\.|@/gi, sign => `&#${sign.charCodeAt(0)};`);
const count = (value, lang) => Number(value).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US');

/** The quotes of an entry with the title and the link of their documents. */
const evidenceOf = (entry, documents) =>
  (entry.evidence ?? []).map(({ doc, title, page, quote }) => {
    const document = documents.get(doc);
    return {
      title,
      quote: oneLine(quote),
      // A page is known only when the text of the document shows where one ends.
      ...(document?.pages.length > 1 && page ? { page } : {}),
      ...(document?.url ? { url: document.url } : {})
    };
  });

/**
 * A claim in the words of the reader, with all a person needs to check it.
 *
 * @param {Object} finding - Of `findMoney`.
 * @param {{ company: string, lang: 'en'|'de', documents: Map<string, Object>, payments: Map<number, Object> }} known
 */
export function describeFinding(finding, { company, lang, documents, payments }) {
  return {
    id: finding.id,
    kind: finding.kind,
    title: KIND_NAMES[lang][finding.kind] ?? finding.kind,
    supplier: finding.supplier,
    contract: finding.contract ?? null,
    amount: finding.amount,
    claimBy: finding.claimBy ?? null,
    explanation: explain(finding, lang),
    notes: (finding.notes ?? []).map(note => NOTES[lang][note]).filter(Boolean),
    calculation: finding.calculation.map(step => ({
      label: stepLabel(step, lang),
      value: step.value,
      calculated: step.op !== 'input'
    })),
    evidence: evidenceOf(finding, documents),
    payments: (finding.payments ?? [])
      .map(id => payments.get(id))
      .filter(Boolean)
      .map(({ date, reference, amount, direction, file, line }) => ({
        date,
        reference,
        amount,
        direction,
        file,
        line
      })),
    letter: draftLetter(finding, { company, lang })
  };
}

/** A question, a cleared case or a chance for the future, as one sentence with its quotes. */
export const describeCase = (entry, { lang, documents }) => ({
  supplier: entry.supplier,
  text: sentence(entry, lang),
  evidence: evidenceOf(entry, documents)
});

const shorten = lines =>
  lines.slice(0, 20).join(', ') + (lines.length > 20 ? `, … (+${lines.length - 20})` : '');

/**
 * What was not read or could not be used, as sentences.
 *
 * @param {Object} coverage - As `money.find` returns it.
 * @param {'en'|'de'} lang
 * @returns {string[]}
 */
export function gapsOf(coverage, lang) {
  const n = value => count(value, lang);
  const { payments } = coverage;
  const lines = payments.unreadable.flatMap(file => file.lines).length;
  const where = payments.unreadable
    .map(file => `${oneLine(file.file)}: ${shorten(file.lines)}`)
    .join('; ');
  const gaps = [];
  const say = (when, en, de) => {
    if (when) gaps.push(pick(lang, en, de));
  };
  for (const [name, en, de] of [
    ['agreements', 'contract search', 'Vertragssuche'],
    ['billing', 'invoice search', 'Rechnungssuche']
  ]) {
    const { found, leftOut, notRead, cut } = coverage[name];
    say(
      leftOut,
      `The ${en} finds more documents than one run reads. The run took ${n(found)} and did not look at the others${leftOut > 1 ? ` (at least ${n(leftOut)})` : ''}. Narrow the search, for example to one supplier, and start again.`,
      `Die ${de} findet mehr Dokumente, als ein Lauf liest. Der Lauf nahm ${n(found)} und sah die übrigen${leftOut > 1 ? ` (mindestens ${n(leftOut)})` : ''} nicht an. Grenzen Sie die Suche ein, zum Beispiel auf einen Lieferanten, und starten Sie erneut.`
    );
    say(
      notRead.length,
      `Documents of the ${en} that could not be read: ${n(notRead.length)}.`,
      `Nicht lesbare Dokumente der ${de}: ${n(notRead.length)}.`
    );
    say(
      cut.length,
      `Documents of the ${en} that are too long and were read only in part: ${n(cut.length)}.`,
      `Zu lange Dokumente der ${de}, die nur zum Teil gelesen wurden: ${n(cut.length)}.`
    );
  }
  say(
    coverage.unclear.length,
    `Documents left out, because they were read once as a contract and once as an invoice: ${n(coverage.unclear.length)}.`,
    `Ausgelassene Dokumente, weil sie einmal als Vertrag und einmal als Rechnung gelesen wurden: ${n(coverage.unclear.length)}.`
  );
  say(
    coverage.problemDocuments.length,
    `Documents with values that were dropped, because the quote does not prove them: ${n(coverage.problemDocuments.length)}.`,
    `Dokumente mit Werten, die verworfen wurden, weil ihr Zitat sie nicht belegt: ${n(coverage.problemDocuments.length)}.`
  );
  say(
    coverage.notMatched,
    `Suppliers whose invoice items could not be compared with the contract by name: ${n(coverage.notMatched)}.`,
    `Lieferanten, deren Rechnungspositionen dem Vertrag nicht zugeordnet werden konnten: ${n(coverage.notMatched)}.`
  );
  say(
    lines,
    `Lines of the payment file that could not be read: ${n(lines)} (${where}).`,
    `Nicht lesbare Zeilen der Zahlungsdatei: ${n(lines)} (${where}).`
  );
  say(
    payments.otherCurrency,
    `Payments that are not in euros and were not checked: ${n(payments.otherCurrency)}.`,
    `Nicht geprüfte Zahlungen in anderer Währung als Euro: ${n(payments.otherCurrency)}.`
  );
  say(
    payments.repeated,
    `Payments that stand in two of the files and were counted once: ${n(payments.repeated)}.`,
    `Zahlungen, die in zwei der Dateien stehen und einmal gezählt wurden: ${n(payments.repeated)}.`
  );
  say(
    payments.withoutSupplier,
    `Payments to nobody in the documents that were read. They were not checked: ${n(payments.withoutSupplier)}.`,
    `Nicht geprüfte Zahlungen, deren Empfänger in keinem gelesenen Dokument vorkommt: ${n(payments.withoutSupplier)}.`
  );
  say(
    coverage.notInvestigated,
    `Suppliers that only the fixed rules checked, because their papers were too many or the model gave no answer: ${n(coverage.notInvestigated)}. Start a run for one of them alone.`,
    `Lieferanten, die nur die festen Regeln geprüft haben, weil es zu viele Unterlagen waren oder das Modell nicht geantwortet hat: ${n(coverage.notInvestigated)}. Starten Sie für einen davon einen eigenen Lauf.`
  );
  say(
    coverage.cutFiles,
    `Suppliers whose papers or payments did not all fit into one question to the model: ${n(coverage.cutFiles)}.`,
    `Lieferanten, deren Unterlagen oder Zahlungen nicht alle in eine Frage an das Modell passten: ${n(coverage.cutFiles)}.`
  );
  say(
    coverage.dropped,
    `Possible claims that did not pass the second calculation and were dropped: ${n(coverage.dropped)}.`,
    `Mögliche Forderungen, die die zweite Berechnung nicht bestanden und verworfen wurden: ${n(coverage.dropped)}.`
  );
  return gaps;
}

/** Whether something is missing that could make a claim wrong. */
export const isPartial = coverage =>
  ['agreements', 'billing'].some(
    name => coverage[name].leftOut || coverage[name].notRead.length || coverage[name].cut.length
  ) ||
  coverage.unclear.length > 0 ||
  coverage.notInvestigated > 0 ||
  coverage.cutFiles > 0 ||
  coverage.problemDocuments.length > 0 ||
  coverage.payments.unreadable.length > 0;

const partialWarning = (lang, hasClaims) =>
  hasClaims
    ? pick(
        lang,
        'Not everything was read. An amendment, a credit note or a refund that is missing here can make a claim wrong. Check that before you approve a claim.',
        'Es wurde nicht alles gelesen. Ein Nachtrag, eine Gutschrift oder eine Rückzahlung, die hier fehlt, kann eine Forderung falsch machen. Prüfen Sie das, bevor Sie eine Forderung freigeben.'
      )
    : pick(
        lang,
        'Not everything was read. So there may still be money to ask back.',
        'Es wurde nicht alles gelesen. Es kann also trotzdem Geld zurückzufordern sein.'
      );

const numberText = (value, lang) =>
  lang === 'de' ? String(value).replace('.', ',') : String(value);

const paymentText = (payment, lang) => {
  const back = payment.direction === 'in';
  const amount = money(payment.amount, lang);
  const date = day(payment.date, lang);
  const [file, reference] = [oneLine(payment.file), oneLine(payment.reference)];
  return pick(
    lang,
    `${back ? 'Money back' : 'Payment'} on ${date}: ${amount}, "${reference}" (${file}, line ${payment.line})`,
    `${back ? 'Rückzahlung' : 'Zahlung'} am ${date}: ${amount}, „${reference}“ (${file}, Zeile ${payment.line})`
  );
};

const pageText = (evidence, lang) =>
  evidence.page ? `, ${pick(lang, 'page', 'Seite')} ${evidence.page}` : '';

/** A claim as plain text: the card of a question shows no formatting. */
const plainClaim = (finding, lang) =>
  [
    `${finding.id} · ${finding.title} · ${oneLine(finding.supplier)} · ${money(finding.amount.gross, lang)}`,
    finding.explanation,
    ...finding.notes.map(note => `⚠ ${note}`),
    ...finding.calculation.map(
      step => `   ${step.calculated ? '=' : '·'} ${step.label}: ${numberText(step.value, lang)}`
    ),
    ...finding.evidence.map(e => `   „${e.quote}“ (${oneLine(e.title)}${pageText(e, lang)})`),
    ...finding.payments.map(payment => `   ${paymentText(payment, lang)}`)
  ].join('\n');

/**
 * What the person is asked: the claims with their proof, and the letters in
 * one text. Deleting a letter, marks included, turns its claim down.
 *
 * @param {Object} result - As `money.find` returns it, without these fields.
 * @returns {{ question: string, draft: string, notAsked: string[] }} `notAsked` names the claims
 *   whose letters did not fit into one text.
 */
export function approvalOf(result) {
  const { findings, coverage, totals, language: lang } = result;
  const t = (en, de) => pick(lang, en, de);
  const gaps = gapsOf(coverage, lang);
  const reading = [
    ...(isPartial(coverage) ? [`⚠ ${partialWarning(lang, findings.length > 0)}`] : []),
    ...(gaps.length ? [gaps.map(gap => `• ${gap}`).join('\n')] : [])
  ];
  if (!findings.length)
    return {
      question: [
        t('No claim was found.', 'Es wurde keine Forderung gefunden.'),
        ...reading,
        t(
          'There is no letter to approve. Select "Approve" to write the report.',
          'Es gibt kein Schreiben freizugeben. Wählen Sie „Freigeben“, um den Bericht zu schreiben.'
        )
      ].join('\n\n'),
      draft: t('(no letters)', '(keine Schreiben)'),
      notAsked: []
    };

  const letters = [];
  const asked = [];
  const notAsked = [];
  let size = 0;
  for (const finding of findings) {
    const supplier = oneLine(finding.supplier).replace(/=/g, '');
    const letter = [
      `=== ${finding.id} · ${supplier} · ${money(finding.amount.gross, lang)} ===`,
      finding.letter,
      `=== ${finding.id} ${t('END', 'ENDE')} ===`
    ].join('\n');
    if (size + letter.length > MAX_LETTERS_CHARS) notAsked.push(finding.id);
    else {
      size += letter.length + 2;
      letters.push(letter);
      asked.push(finding);
    }
  }
  const claims = findings.length;
  return {
    question: [
      t(
        `${claims} ${claims === 1 ? 'claim' : 'claims'}, ${money(totals.gross, lang)} with VAT. Nothing is sent: you approve drafts.`,
        `${claims} ${claims === 1 ? 'Forderung' : 'Forderungen'}, ${money(totals.gross, lang)} mit Umsatzsteuer. Es wird nichts versendet: Sie geben Entwürfe frei.`
      ),
      t(
        'Check each claim here. The text field below holds one letter for each claim, and you can change it. To turn a claim down, delete its letter together with its two === lines. Then select "Approve". "Reject" turns all claims down.',
        'Prüfen Sie hier jede Forderung. Im Textfeld darunter steht zu jeder Forderung ein Schreiben, das Sie ändern können. Um eine Forderung abzulehnen, löschen Sie ihr Schreiben samt den beiden ===-Zeilen. Wählen Sie dann „Freigeben“. „Ablehnen“ lehnt alle Forderungen ab.'
      ),
      ...reading,
      ...(notAsked.length
        ? [
            t(
              `The letters of ${notAsked.length} claims do not fit here: ${notAsked.join(', ')}. The report lists them as not decided.`,
              `Die Schreiben zu ${notAsked.length} Forderungen passen hier nicht hinein: ${notAsked.join(', ')}. Der Bericht führt sie als nicht entschieden.`
            )
          ]
        : []),
      ...asked.map(finding => plainClaim(finding, lang))
    ].join('\n\n'),
    draft: letters.join('\n\n'),
    notAsked
  };
}

/**
 * The letters a person approved, by claim. A letter counts only between its
 * own two marks: when a mark is gone, nobody can say where the letter ends.
 *
 * @param {{ findings: Object[] }} result
 * @param {{ answer?: string, text?: string | null } | null} approval
 * @returns {Map<string, string>}
 */
export function approvedLetters(result, approval) {
  const approved = new Map();
  if (approval?.answer !== 'approve') return approved;
  const known = new Set(result.findings.map(finding => finding.id));
  let open = null;
  let letter = [];
  for (const line of String(approval.text ?? '').split(/\r?\n/)) {
    const mark = /^=== (F\d+)\b(.*)===\s*$/.exec(line);
    if (!mark) {
      letter.push(line);
      continue;
    }
    const isEnd = /^\s+(?:END|ENDE)\s*$/.test(mark[2]);
    const text = letter.join('\n').trim();
    if (isEnd && open === mark[1] && known.has(open) && text) approved.set(open, text);
    open = isEnd ? null : mark[1];
    letter = [];
  }
  return approved;
}

const link = ({ title, url }) =>
  /^https?:\/\/[^\s<>]+$/.test(url ?? '') ? `[${escape(title)}](<${url}>)` : escape(title);

/** A text to copy, in a block that nothing inside can close. */
function copyBlock(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

function claimSection(finding, lang, letter) {
  const m = value => money(value, lang);
  const t = (en, de) => pick(lang, en, de);
  return [
    `### ${finding.id} · ${finding.title} · ${escape(finding.supplier)} · ${m(finding.amount.gross)}`,
    escape(finding.explanation),
    ...finding.notes.map(note => `> ${escape(note)}`),
    [
      `- ${t('Net', 'Netto')}: ${m(finding.amount.net)}`,
      `- ${t('VAT', 'Umsatzsteuer')}: ${m(finding.amount.vat)}`,
      `- ${t('To ask back', 'Forderung')}: **${m(finding.amount.gross)}**`,
      ...(finding.contract ? [`- ${t('Contract', 'Vertrag')}: ${escape(finding.contract)}`] : []),
      ...(finding.claimBy
        ? [
            `- ${t('Claim by', 'Geltend machen bis')}: ${day(finding.claimBy, lang)} (${t('usual German limitation period, no legal advice', 'regelmäßige Verjährung, keine Rechtsberatung')})`
          ]
        : [])
    ].join('\n'),
    `**${t('Calculation', 'Berechnung')}**`,
    [
      `| ${t('Step', 'Schritt')} | ${t('Value', 'Wert')} |`,
      '| --- | ---: |',
      ...finding.calculation.map(
        step =>
          `| ${step.calculated ? '= ' : ''}${escape(step.label)} | ${numberText(step.value, lang)} |`
      )
    ].join('\n'),
    `**${t('Proof', 'Belege')}**`,
    [
      ...finding.evidence.map(e => `- „${escape(e.quote)}“ ${link(e)}${pageText(e, lang)}`),
      ...finding.payments.map(payment => `- ${escape(paymentText(payment, lang))}`)
    ].join('\n'),
    ...(letter === undefined
      ? []
      : [
          `**${t('Approved draft letter', 'Freigegebenes Schreiben (Entwurf)')}**`,
          copyBlock(letter)
        ])
  ].join('\n\n');
}

const caseLine = entry => {
  const links = [...new Set(entry.evidence.map(link))].join(', ');
  return `- **${escape(entry.supplier)}**: ${escape(entry.text)}${links ? ` (${links})` : ''}`;
};

/** The first lines of a list and, when it is longer, how many are left out. */
const listed = (lines, lang) =>
  [
    ...lines.slice(0, MAX_LISTED),
    ...(lines.length > MAX_LISTED
      ? [
          `- ${pick(lang, 'Not listed here', 'Hier nicht aufgeführt')}: ${count(lines.length - MAX_LISTED, lang)}`
        ]
      : [])
  ].join('\n');

/**
 * The report of a run in Markdown. Only an approved claim gets its letter.
 *
 * @param {Object} result - As `money.find` returns it.
 * @param {{ answer?: string, text?: string | null } | null} approval - The person's answer.
 * @returns {{ text: string, approved: number, rejected: number, notDecided: number }}
 */
export function writeReport(result, approval) {
  const { findings, coverage, language: lang, company } = result;
  const t = (en, de) => pick(lang, en, de);
  const m = value => money(value, lang);
  const n = value => count(value, lang);
  const letters = approvedLetters(result, approval);
  // Who rejects turns all claims down, and who adds a letter has decided.
  const waiting = new Set(
    approval?.answer === 'reject' ? [] : (result.notAsked ?? []).filter(id => !letters.has(id))
  );
  const approved = findings.filter(finding => letters.has(finding.id));
  const notDecided = findings.filter(finding => waiting.has(finding.id));
  const rejected = findings.filter(finding => !letters.has(finding.id) && !waiting.has(finding.id));
  const sum = list => m(cents(add(...list.map(finding => finding.amount.gross))));
  const gaps = gapsOf(coverage, lang);
  const { payments } = coverage;
  const searchRow = (name, title) => {
    const { found, read, other, notRead } = coverage[name];
    return `| ${title} | ${n(found)} | ${n(read)} | ${n(other)} | ${n(notRead.length)} |`;
  };
  const toLookAt = [
    ...['agreements', 'billing'].flatMap(name => [
      ...coverage[name].notRead.map(d => [d, t('not read', 'nicht gelesen')]),
      ...coverage[name].cut.map(d => [
        d,
        t(
          `read up to character ${n(d.read)} of ${n(d.of)}`,
          `bis Zeichen ${n(d.read)} von ${n(d.of)} gelesen`
        )
      ])
    ]),
    ...coverage.unclear.map(d => [d, t('contract or invoice?', 'Vertrag oder Rechnung?')]),
    ...coverage.problemDocuments.map(d => [
      d,
      `${t('values without proof', 'Werte ohne Beleg')}: ${n(d.problems)}`
    ])
  ];
  const claims = (title, list, note) =>
    list.length
      ? [
          `## ${title}: ${list.length}, ${sum(list)}`,
          ...(note ? [note] : []),
          ...list.map(finding => claimSection(finding, lang, letters.get(finding.id)))
        ]
      : [];
  const cases = (title, list, note) =>
    list.length ? [`## ${title}: ${n(list.length)}`, note, listed(list.map(caseLine), lang)] : [];

  const text = [
    `# ${t('Money finder', 'Geldfinder')}: ${escape(company)}`,
    [
      `- **${t('Approved', 'Freigegeben')}:** ${approved.length}, ${sum(approved)}`,
      `- **${t('Rejected', 'Abgelehnt')}:** ${rejected.length}, ${sum(rejected)}`,
      ...(notDecided.length
        ? [
            `- **${t('Not decided', 'Nicht entschieden')}:** ${notDecided.length}, ${sum(notDecided)}`
          ]
        : []),
      `- **${t('Questions without an amount', 'Fragen ohne Betrag')}:** ${n(result.questions.length)}`
    ].join('\n'),
    t(
      'Nothing was sent. The letters are drafts. Amounts are in euros, with VAT.',
      'Es wurde nichts versendet. Die Schreiben sind Entwürfe. Beträge in Euro mit Umsatzsteuer.'
    ),
    ...(isPartial(coverage) ? [`> ⚠ ${partialWarning(lang, findings.length > 0)}`] : []),
    `## ${t('What was read', 'Was gelesen wurde')}`,
    [
      `| ${t('Search', 'Suche')} | ${t('Found', 'Gefunden')} | ${t('Used', 'Verwendet')} | ${t('Other papers', 'Andere Papiere')} | ${t('Not read', 'Nicht gelesen')} |`,
      '| --- | ---: | ---: | ---: | ---: |',
      searchRow('agreements', t('Contracts', 'Verträge')),
      searchRow('billing', t('Invoices and credit notes', 'Rechnungen und Gutschriften'))
    ].join('\n'),
    t(
      `Payments: ${n(payments.rows)}, from ${day(payments.first, lang)} to ${day(payments.last, lang)}, ${m(payments.total)} paid out. Read as money that came back: ${n(payments.moneyBack)}.`,
      `Zahlungen: ${n(payments.rows)}, vom ${day(payments.first, lang)} bis ${day(payments.last, lang)}, ${m(payments.total)} ausgezahlt. Als Geldeingang gelesen: ${n(payments.moneyBack)}.`
    ),
    t(
      'The run knows only the documents your two searches find with your rights in iFinder. It cannot tell which documents are missing there.',
      'Der Lauf kennt nur die Dokumente, die Ihre beiden Suchen mit Ihren Rechten in iFinder finden. Er kann nicht erkennen, welche dort fehlen.'
    ),
    ...(gaps.length ? [gaps.map(gap => `- ${escape(gap)}`).join('\n')] : []),
    ...claims(t('Approved claims', 'Freigegebene Forderungen'), approved),
    ...claims(
      t('Claims not decided', 'Nicht entschiedene Forderungen'),
      notDecided,
      t(
        'Their letters did not fit into the approval. Start again with a narrower search.',
        'Ihre Schreiben passten nicht in die Freigabe. Starten Sie erneut mit einer engeren Suche.'
      )
    ),
    ...claims(
      t('Rejected claims', 'Abgelehnte Forderungen'),
      rejected,
      t('They have no letter.', 'Sie haben kein Schreiben.')
    ),
    ...cases(
      t('Questions', 'Fragen'),
      result.questions,
      t(
        'Something looks wrong, but the papers do not settle it. No amount is counted.',
        'Etwas sieht falsch aus, aber die Unterlagen klären es nicht. Es ist kein Betrag gezählt.'
      )
    ),
    ...cases(
      t('Chances for the future', 'Chancen für die Zukunft'),
      result.opportunities,
      t(
        'There is nothing to claim for the past.',
        'Für die Vergangenheit gibt es nichts zu fordern.'
      )
    ),
    ...cases(
      t('Looked wrong, is fine', 'Sah falsch aus, ist in Ordnung'),
      result.cleared,
      t(
        'These cases were checked. There is no claim.',
        'Diese Fälle wurden geprüft. Es gibt keine Forderung.'
      )
    ),
    ...cases(
      t('Notes of the fixed rules', 'Hinweise der festen Regeln'),
      result.hints,
      t(
        'The rules noticed these cases. The model read the whole file of the supplier and saw no reason to claim or ask. Look here only when you know more about a supplier.',
        'Diese Fälle sind den Regeln aufgefallen. Das Modell hat die ganze Akte des Lieferanten gelesen und keinen Anlass für eine Forderung oder Frage gesehen. Sehen Sie hier nur nach, wenn Sie über einen Lieferanten mehr wissen.'
      )
    ),
    ...(toLookAt.length
      ? [
          `## ${t('Documents to look at yourself', 'Dokumente, die Sie selbst ansehen sollten')}: ${n(toLookAt.length)}`,
          listed(
            toLookAt.map(([document, why]) => `- ${link(document)}: ${why}`),
            lang
          )
        ]
      : [])
  ].join('\n\n');
  return {
    text: `${text}\n`,
    approved: approved.length,
    rejected: rejected.length,
    notDecided: notDecided.length
  };
}
