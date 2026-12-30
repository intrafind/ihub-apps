// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The words around a finding, in English and German, and the draft letter.
 *
 * All of it is written from the result by fixed sentences. No model writes a
 * letter, so a letter cannot hold an amount or a reason the finding does not.
 *
 * @module shared/moneyFinder/texts
 */
import { cents, cmp } from './decimal.js';

/** Text of a document in a letter: a line break in it could look like the start of another letter. */
const oneLine = text =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

export function money(value, lang = 'en') {
  const [whole, part] = cents(value).replace('-', '').split('.');
  const sign = String(value).startsWith('-') ? '-' : '';
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, lang === 'de' ? '.' : ',');
  return lang === 'de' ? `${sign}${grouped},${part} €` : `${sign}€${grouped}.${part}`;
}

/** A price for one unit can have more than two places: 0.2845 is not 0.28. */
function price(value, lang) {
  const part = String(value).split('.')[1]?.replace(/0+$/, '') ?? '';
  const whole = money(String(value).split('.')[0], lang);
  return part.length > 2 ? whole.replace(/([.,])00(?=\D*$)/, `$1${part}`) : money(value, lang);
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

export function day(date, lang = 'en') {
  if (!date) return '';
  const [y, m, d] = date.split('-');
  return lang === 'de' ? `${d}.${m}.${y}` : `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

const plain = (value, lang) => {
  const [whole, part = ''] = String(value).split('.');
  const rest = part.replace(/0+$/, '');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, lang === 'de' ? '.' : ',');
  return rest ? `${grouped}${lang === 'de' ? ',' : '.'}${rest}` : grouped;
};

const perText = (per, lang) =>
  per && cmp(per, 1) !== 0 ? `${lang === 'de' ? ' je ' : ' per '}${plain(per, lang)}` : '';
const pick = (lang, en, de) => (lang === 'de' ? de : en);

export const KIND_NAMES = {
  en: {
    double_payment: 'Paid twice',
    open_credit: 'Credit never used',
    double_invoice: 'Billed twice',
    above_contract: 'Price above contract',
    missed_discount: 'Discount not taken',
    missed_rebate: 'Yearly bonus missing',
    after_termination: 'Paid after the contract ended',
    unused_index: 'Index clause not used'
  },
  de: {
    double_payment: 'Doppelt bezahlt',
    open_credit: 'Gutschrift nie genutzt',
    double_invoice: 'Doppelt berechnet',
    above_contract: 'Preis über Vertrag',
    missed_discount: 'Skonto nicht gezogen',
    missed_rebate: 'Jahresbonus fehlt',
    after_termination: 'Nach Vertragsende bezahlt',
    unused_index: 'Preisgleitklausel nicht genutzt'
  }
};

/** The letter of a claim a model proposed: the quotes and the sums say the rest. */
const PROPOSED = {
  en: {
    double_payment: 'We paid more on the invoices below than was owed.',
    open_credit: 'We have a credit note that no payment or refund has used yet.',
    double_invoice: 'The invoices below bill the same supply twice, and we paid both.',
    above_contract: 'The prices we paid are higher than the agreed prices.',
    missed_discount: 'We paid within the discount period, but without the discount.',
    missed_rebate: 'We have not received the full agreed bonus.',
    after_termination: 'We paid for services after the agreed end.',
    unused_index: 'The agreed index clause lowers the price. The invoices do not show that.'
  },
  de: {
    double_payment: 'Auf die unten genannten Rechnungen haben wir mehr gezahlt als geschuldet.',
    open_credit: 'Uns liegt eine Gutschrift vor, die noch nicht verrechnet oder ausgezahlt wurde.',
    double_invoice:
      'Die unten genannten Rechnungen berechnen dieselbe Leistung doppelt, und wir haben beide bezahlt.',
    above_contract: 'Die bezahlten Preise liegen über den vereinbarten Preisen.',
    missed_discount: 'Wir haben innerhalb der Skontofrist bezahlt, aber ohne Skonto.',
    missed_rebate: 'Den vereinbarten Bonus haben wir nicht vollständig erhalten.',
    after_termination: 'Wir haben Leistungen nach dem vereinbarten Ende bezahlt.',
    unused_index:
      'Nach der vereinbarten Preisgleitklausel sinkt der Preis. Die Rechnungen berücksichtigen das nicht.'
  }
};

/** What happened, in one or two sentences. */
export function explain(finding, lang = 'en') {
  const { params: p, amount, invoices } = finding;
  const m = value => money(value, lang);
  const d = date => day(date, lang);
  const count = invoices.length;
  if (finding.proposed) return p.summary;
  switch (finding.kind) {
    case 'double_payment':
      return p.times > 1
        ? pick(
            lang,
            `Invoice ${p.invoice} was paid ${p.times} times, on ${p.dates.map(d).join(' and on ')}. ${m(amount.gross)} is more than was owed.`,
            `Die Rechnung ${p.invoice} wurde ${p.times}-mal bezahlt, am ${p.dates.map(d).join(' und am ')}. ${m(amount.gross)} sind mehr als geschuldet.`
          )
        : pick(
            lang,
            `More was paid on invoice ${p.invoice} than was owed: ${m(amount.gross)}.`,
            `Auf die Rechnung ${p.invoice} wurden ${m(amount.gross)} mehr gezahlt als geschuldet.`
          );
    case 'open_credit':
      return pick(
        lang,
        `The supplier issued a credit note for invoice ${p.invoice}. The invoice was paid in full, and no payment or refund uses the credit.`,
        `Zu der Rechnung ${p.invoice} gibt es eine Gutschrift. Die Rechnung wurde voll bezahlt, und keine Zahlung oder Rückzahlung nutzt die Gutschrift.`
      );
    case 'double_invoice':
      return pick(
        lang,
        `Invoices ${p.first} and ${p.second} bill the same supply${p.part ? ` for ${m(amount.net)} net` : ''}. Both were paid.`,
        `Die Rechnungen ${p.first} und ${p.second} berechnen dieselbe Leistung${p.part ? ` über ${m(amount.net)} netto` : ''}. Beide wurden bezahlt.`
      );
    case 'above_contract':
      return pick(
        lang,
        `${p.item}: billed at ${price(p.billed, lang)}${perText(p.per, lang)}, ${p.capped ? `at most ${price(p.agreed, lang)} is allowed` : `agreed at ${price(p.agreed, lang)} since ${d(p.from)}`}. This is on ${count} paid ${count === 1 ? 'invoice' : 'invoices'}.`,
        `${p.item}: berechnet mit ${price(p.billed, lang)}${perText(p.per, lang)}, ${p.capped ? `erlaubt sind höchstens ${price(p.agreed, lang)}` : `vereinbart sind ${price(p.agreed, lang)} seit dem ${d(p.from)}`}. Das betrifft ${count} bezahlte ${count === 1 ? 'Rechnung' : 'Rechnungen'}.`
      );
    case 'missed_discount':
      return pick(
        lang,
        `${count} ${count === 1 ? 'invoice was' : 'invoices were'} paid within ${p.days} days, but in full. The terms give ${plain(p.percent, lang)} % for that.`,
        `${count} ${count === 1 ? 'Rechnung wurde' : 'Rechnungen wurden'} innerhalb von ${p.days} Tagen bezahlt, aber ohne Abzug. Dafür sind ${plain(p.percent, lang)} % Skonto vereinbart.`
      );
    case 'missed_rebate':
      return pick(
        lang,
        `${p.year}: ${m(p.turnover)} net turnover is above the ${m(p.threshold)} that earn ${plain(p.percent, lang)} %. No credit note for the bonus was found.`,
        `${p.year}: Der Nettoumsatz von ${m(p.turnover)} liegt über den ${m(p.threshold)}, ab denen es ${plain(p.percent, lang)} % gibt. Eine Gutschrift für den Bonus wurde nicht gefunden.`
      );
    case 'after_termination':
      return pick(
        lang,
        `The contract ended ${p.scope ? `for ${p.scope} ` : ''}on ${d(p.end)}. ${count} paid ${count === 1 ? 'invoice covers' : 'invoices cover'} time after that.`,
        `Der Vertrag endete ${p.scope ? `für ${p.scope} ` : ''}am ${d(p.end)}. ${count} bezahlte ${count === 1 ? 'Rechnung betrifft' : 'Rechnungen betreffen'} die Zeit danach.`
      );
    case 'unused_index':
      return pick(
        lang,
        `${p.item}: the index was ${plain(String(p.change).replace('-', ''), lang)} % lower at the last adjustment (${p.month}), so the price had to go down. ${count} paid invoices still use the old price.`,
        `${p.item}: Der Index lag bei der letzten Anpassung (${p.month}) ${plain(String(p.change).replace('-', ''), lang)} % niedriger, also musste der Preis sinken. ${count} bezahlte Rechnungen nutzen noch den alten Preis.`
      );
    default:
      return '';
  }
}

export const NOTES = {
  en: {
    proposed:
      'A model found this claim. The quotes and the calculation were checked, and a second model could not refute it. Read the papers before you send the letter.',
    two_supplier_accounts:
      'The payments went to two supplier accounts in your books. Check the supplier master data too.',
    price_rise_not_agreed:
      'The supplier announced the higher price, but the paper that needs your consent is not signed.',
    discount_after_payment:
      'A supplier can refuse a discount asked for after payment. Treat this as a request, not a right.',
    loose_paper:
      'One paper of this supplier could not be matched to a contract. Look at it before you send the letter.',
    payment_without_number:
      'One payment names no full invoice number. It was matched by its amount. Check it in your bank records.',
    price_cap:
      'The supplier may raise the price by a notice up to a limit. Only the part above that limit is claimed.',
    item_linked:
      'The invoice names the item differently than the contract. Check that both mean the same.'
  },
  de: {
    proposed:
      'Diese Forderung hat ein Modell gefunden. Zitate und Rechnung sind geprüft, und ein zweites Modell konnte sie nicht widerlegen. Lesen Sie die Unterlagen, bevor Sie das Schreiben senden.',
    two_supplier_accounts:
      'Die Zahlungen gingen an zwei Kreditorenkonten in Ihrer Buchhaltung. Prüfen Sie auch die Stammdaten.',
    price_rise_not_agreed:
      'Der Lieferant hat den höheren Preis angekündigt, aber die nötige Zustimmung ist nicht unterschrieben.',
    discount_after_payment:
      'Ein Lieferant kann Skonto ablehnen, das erst nach der Zahlung verlangt wird. Es ist eine Bitte, kein Recht.',
    loose_paper:
      'Ein Papier dieses Lieferanten ließ sich keinem Vertrag zuordnen. Prüfen Sie es, bevor Sie schreiben.',
    payment_without_number:
      'Eine Zahlung nennt keine vollständige Rechnungsnummer. Sie wurde über den Betrag zugeordnet. Prüfen Sie sie im Kontoauszug.',
    price_cap:
      'Der Lieferant darf den Preis mit einer Mitteilung bis zu einer Grenze erhöhen. Gefordert wird nur der Teil darüber.',
    item_linked:
      'Die Rechnung nennt die Position anders als der Vertrag. Prüfen Sie, ob beide dasselbe meinen.'
  }
};

const STEP = {
  payment: ['Paid on {date}', 'Bezahlt am {date}'],
  payment_share: ['Share of the payment on {date}', 'Anteil der Zahlung vom {date}'],
  paid_total: ['Paid in total', 'Insgesamt bezahlt'],
  invoice_total: ['Invoice total {invoice}', 'Rechnungsbetrag {invoice}'],
  owed_after_discount: ['Owed after the discount taken', 'Geschuldet nach gezogenem Skonto'],
  credit_note: ['Credit note', 'Gutschrift'],
  owed_after_credit: ['Owed after the credit note', 'Geschuldet nach Gutschrift'],
  paid_too_much: ['Paid too much', 'Zu viel bezahlt'],
  refund: ['Paid back', 'Zurückgezahlt'],
  still_open: ['Still open', 'Noch offen'],
  vat_rate: ['VAT rate in %', 'Umsatzsteuersatz in %'],
  vat: ['VAT', 'Umsatzsteuer'],
  claim_gross: ['To ask back, with VAT', 'Forderung mit Umsatzsteuer'],
  claim_net: ['To ask back, without VAT', 'Forderung ohne Umsatzsteuer'],
  second_invoice_net: ['Net amount of the second invoice', 'Nettobetrag der zweiten Rechnung'],
  invoice_net: ['Net amount {invoice}', 'Nettobetrag {invoice}'],
  days_after_end: ['Days after the contract ended', 'Tage nach Vertragsende'],
  days_billed: ['Days billed', 'Berechnete Tage'],
  share_after_end: ['Part for the time after the end', 'Anteil für die Zeit danach'],
  agreed_price: ['Agreed price', 'Vereinbarter Preis'],
  billed_price: ['Billed price {invoice}', 'Berechneter Preis {invoice}'],
  cents_per_euro: ['The price is in cents: 100 cents in a euro', 'Preis in Cent: 100 Cent je Euro'],
  per_quantity: ['Price is for this quantity', 'Preis gilt für diese Menge'],
  unit_price: ['Price for one unit', 'Preis für eine Einheit'],
  index_share: [
    'Share of the price that follows the index, in %',
    'Anteil des Preises, der dem Index folgt, in %'
  ],
  index_now: ['Index {month}', 'Indexstand {month}'],
  index_base: ['Index in the contract', 'Indexstand im Vertrag'],
  index_before: ['Index before {month}', 'Vorheriger Indexstand {month}'],
  cap_percent: ['Highest rise in %', 'Höchste Erhöhung in %'],
  highest_price: ['Highest price allowed', 'Höchster erlaubter Preis'],
  second_line_net: [
    'Billed again on the second invoice',
    'Auf der zweiten Rechnung erneut berechnet'
  ],
  line_net: ['Net amount of the line, {invoice}', 'Nettobetrag der Position, {invoice}'],
  lines_net: [
    'Net amount for the service that ended, {invoice}',
    'Nettobetrag der beendeten Leistung, {invoice}'
  ],
  months_after_end: ['Months after the contract ended', 'Monate nach Vertragsende'],
  months_billed: ['Months billed', 'Berechnete Monate'],
  credit_less_discount: ['Credit note, less the discount', 'Gutschrift abzüglich Skonto'],
  price_after_index: ['Price after the adjustment', 'Preis nach der Anpassung'],
  from_quote: ['From the document', 'Aus dem Dokument'],
  day_count: ['Days', 'Tage'],
  month_count: ['Months', 'Monate'],
  conversion: ['Conversion', 'Umrechnung'],
  sum: ['Sum', 'Summe'],
  minus: ['Difference', 'Differenz'],
  percent: ['Percentage', 'Prozentbetrag'],
  share: ['Share', 'Anteil'],
  per: ['For one unit', 'Je Einheit'],
  claim_total: ['To ask back', 'Forderung'],
  difference: ['Difference for one unit', 'Unterschied je Einheit'],
  quantity: ['Quantity', 'Menge'],
  quantity_once: ['Quantity each time', 'Menge je Durchgang'],
  times: ['How many times', 'Anzahl Durchgänge'],
  too_much_net: ['Billed too much {invoice}', 'Zu viel berechnet {invoice}'],
  discount_percent: ['Discount in %', 'Skonto in %'],
  claimed_elsewhere: [
    'Already claimed in another finding',
    'Bereits in einem anderen Fund gefordert'
  ],
  discount_base: ['Amount the discount is on', 'Betrag, auf den das Skonto fällt'],
  discount: ['Discount', 'Skonto'],
  hundred: ['100 %', '100 %'],
  gross_percent: ['Net plus VAT in %', 'Netto plus Umsatzsteuer in %'],
  turnover: ['Net turnover {year}', 'Nettoumsatz {year}'],
  turnover_corrected: ['Net turnover {year}, corrected', 'Nettoumsatz {year}, bereinigt'],
  rebate_threshold: ['Bonus starts above', 'Bonus beginnt über'],
  turnover_above: ['Turnover above that', 'Umsatz darüber'],
  rebate_percent: ['Bonus in %', 'Bonus in %'],
  rebate: ['Yearly bonus', 'Jahresbonus'],
  rebate_received: ['Bonus received', 'Erhaltener Bonus'],
  rebate_open: ['Bonus still open', 'Offener Bonus']
};

export function stepLabel(step, lang = 'en') {
  const text = STEP[step.label]?.[lang === 'de' ? 1 : 0] ?? step.label;
  return text
    .replace(/\{(\w+)\}/g, (_, name) => {
      const value = step.params?.[name];
      return value === undefined ? '' : name === 'date' ? day(value, lang) : String(value);
    })
    .trim();
}

const QUESTIONS = {
  claim_unclear: [
    'A possible claim of {amount} ({kind}) is not certain: {reason}',
    'Eine mögliche Forderung über {amount} ({kind}) ist nicht sicher: {reason}'
  ],
  claim_not_reviewed: [
    'A possible claim of {amount} ({kind}) could not be reviewed.',
    'Eine mögliche Forderung über {amount} ({kind}) konnte nicht geprüft werden.'
  ],
  claim_overlaps: [
    'A possible claim of {amount} ({kind}) is on the same invoice as another claim, and together they are more than was paid. Please check which one is right.',
    'Eine mögliche Forderung über {amount} ({kind}) betrifft dieselbe Rechnung wie eine andere Forderung, und zusammen sind sie höher als die Zahlung. Bitte prüfen Sie, welche stimmt.'
  ],
  open_point: ['{reason}', '{reason}'],
  rebate_on_part: [
    'There is a yearly bonus for {year}, but not every invoice amount counts: {basis}. Please check whether it was paid.',
    'Für {year} gibt es einen Jahresbonus, aber nicht jeder Rechnungsbetrag zählt: {basis}. Bitte prüfen Sie, ob er gezahlt wurde.'
  ],
  paper_without_supplier: [
    'It is not clear which supplier "{document}" is from. It was left out.',
    'Es ist nicht klar, von welchem Lieferanten „{document}“ ist. Das Papier wurde nicht berücksichtigt.'
  ],
  paper_without_contract: [
    'It is not clear which contract "{document}" belongs to. It was left out.',
    'Es ist nicht klar, zu welchem Vertrag „{document}“ gehört. Das Papier wurde nicht berücksichtigt.'
  ],
  maybe_refunded: [
    'Invoice {invoice} was overpaid by {amount}. A payment of {back} came back later without a number. Does it belong to this invoice?',
    'Die Rechnung {invoice} ist um {amount} überzahlt. Später kamen {back} ohne Nummer zurück. Gehört das zu dieser Rechnung?'
  ],
  payment_for_unknown_invoice: [
    'A payment of {amount} names invoice {named}, which is not in the archive. It equals invoice {invoice}, which was already paid.',
    'Eine Zahlung über {amount} nennt die Rechnung {named}, die nicht im Archiv ist. Sie entspricht der bereits bezahlten Rechnung {invoice}.'
  ],
  credit_for_unknown_invoice: [
    'Credit note {credit} over {amount} is for invoice {invoice}, which is not in the archive. No payment uses the credit.',
    'Die Gutschrift {credit} über {amount} gehört zur Rechnung {invoice}, die nicht im Archiv ist. Keine Zahlung nutzt die Gutschrift.'
  ],
  credits_above_invoice: [
    'The credit notes for invoice {invoice} are {amount} more than the invoice, and no payment for it was found. Is this money still open?',
    'Die Gutschriften zur Rechnung {invoice} sind um {amount} höher als die Rechnung, und es gibt keine Zahlung dazu. Ist dieses Geld noch offen?'
  ],
  credit_not_used: [
    'Credit note {credit} over {amount} names no invoice, and no payment or refund uses it. Is it still open?',
    'Die Gutschrift {credit} über {amount} nennt keine Rechnung, und keine Zahlung oder Rückzahlung nutzt sie. Ist sie noch offen?'
  ],
  after_end_site_open: [
    'The contract ended for {site} on {end}. Invoice {invoice} is for later and does not say which site it is for.',
    'Der Vertrag endete für {site} am {end}. Die Rechnung {invoice} betrifft die Zeit danach und nennt keinen Standort.'
  ],
  after_fixed_end: [
    'The contract ran out on {end}, and invoice {invoice} is for later. Was the contract extended?',
    'Der Vertrag lief am {end} aus, und die Rechnung {invoice} betrifft die Zeit danach. Wurde der Vertrag verlängert?'
  ],
  price_site_open: [
    '{item}: there is another price for one site, and invoice {invoice} does not say which site it is for.',
    '{item}: Für einen Standort gilt ein anderer Preis, und die Rechnung {invoice} nennt keinen Standort.'
  ],
  raised_without_notice: [
    '{item}: the supplier may raise the price a little by a notice, but no notice was found. Did you get one?',
    '{item}: Der Lieferant darf den Preis mit einer Mitteilung etwas erhöhen, aber es wurde keine gefunden. Haben Sie eine bekommen?'
  ],
  above_cap_several_years: [
    '{item}: the price rose over several years, and the contract limits each rise. Were there several notices?',
    '{item}: Der Preis stieg über mehrere Jahre, und der Vertrag begrenzt jede Erhöhung. Gab es mehrere Mitteilungen?'
  ],
  discount_start_unknown: [
    'Invoice {invoice} was paid fast and in full. The discount days count from the delivery, and its day is not known.',
    'Die Rechnung {invoice} wurde schnell und voll bezahlt. Die Skontofrist zählt ab der Lieferung, und deren Tag ist nicht bekannt.'
  ],
  discount_on_part: [
    'Invoice {invoice} was paid in time and in full. The discount is only for part of the goods. Which part?',
    'Die Rechnung {invoice} wurde rechtzeitig und voll bezahlt. Das Skonto gilt nur für einen Teil der Waren. Für welchen?'
  ],
  discount_overdue_unknown: [
    'Invoice {invoice} was paid in time and in full. There is no discount while an older invoice is overdue, and the contract does not say when one is due.',
    'Die Rechnung {invoice} wurde rechtzeitig und voll bezahlt. Das Skonto entfällt, solange eine ältere Rechnung überfällig ist, und der Vertrag nennt kein Zahlungsziel.'
  ],
  index_terms_incomplete: [
    '{item}: the index clause could not be read completely. Has the price to change?',
    '{item}: Die Preisgleitklausel war nicht vollständig lesbar. Muss sich der Preis ändern?'
  ],
  index_back_near_the_start: [
    '{item}: the index moved and then came back near its starting level. The clause does not say which price counts then.',
    '{item}: Der Index hat sich bewegt und kam dann fast auf den Anfangsstand zurück. Die Klausel sagt nicht, welcher Preis dann gilt.'
  ],
  invoice_total_unreadable: [
    'The total of invoice {invoice} could not be read.',
    'Der Betrag der Rechnung {invoice} war nicht lesbar.'
  ],
  maybe_set_off: [
    'Invoice {invoice} was overpaid by {amount}, but {others} was not paid in full. Was the money set off?',
    'Die Rechnung {invoice} ist um {amount} überzahlt, aber {others} wurde nicht voll bezahlt. Wurde verrechnet?'
  ],
  shared_payment_does_not_add_up: [
    'One payment covers several invoices and is {amount} higher than they are.',
    'Eine Zahlung deckt mehrere Rechnungen ab und ist {amount} höher als diese.'
  ],
  payment_without_invoice: [
    'A payment of {amount} names no invoice. It equals invoice {invoice}, which was already paid.',
    'Eine Zahlung über {amount} nennt keine Rechnung. Sie entspricht der bereits bezahlten Rechnung {invoice}.'
  ],
  maybe_same_supply: [
    'Invoices {first} and {second} are identical, but neither says which supply it is for.',
    'Die Rechnungen {first} und {second} sind gleich, aber es ist nicht erkennbar, ob es dieselbe Leistung ist.'
  ],
  paid_in_part: [
    'Invoice {invoice} bills more than was agreed or is owed. It was not paid in full, or a refund for it is not clear. How much of it is left to claim?',
    'Die Rechnung {invoice} berechnet mehr als vereinbart oder geschuldet. Sie wurde nicht voll bezahlt, oder eine Rückzahlung dazu ist nicht klar. Wie viel davon ist noch zu fordern?'
  ],
  same_supply_with_credit: [
    'Invoices {first} and {second} bill the same supply, and there is a credit note for the second one. Does it cover the double amount?',
    'Die Rechnungen {first} und {second} berechnen dieselbe Leistung, und zur zweiten gibt es eine Gutschrift. Deckt sie den doppelten Betrag?'
  ],
  rebate_credit_unclear: [
    'Credit note {credit} is for the bonus of {year}. It does not say for which contract. Is the bonus settled?',
    'Die Gutschrift {credit} betrifft den Bonus für {year}. Sie nennt nicht, für welchen Vertrag. Ist der Bonus erledigt?'
  ],
  discount_with_refund: [
    'Invoice {invoice} was paid in time and in full, and part of the money came back. Was the discount part of it?',
    'Die Rechnung {invoice} wurde rechtzeitig und voll bezahlt, und ein Teil des Geldes kam zurück. War das Skonto darin enthalten?'
  ],
  same_supply_not_paid_yet: [
    'Invoices {first} and {second} bill the same supply. Not both are paid: stop the second payment.',
    'Die Rechnungen {first} und {second} berechnen dieselbe Leistung. Noch sind nicht beide bezahlt: Stoppen Sie die zweite Zahlung.'
  ],
  after_end_without_period: [
    'Invoice {invoice} came after the contract ended on {end} and does not say when the service was.',
    'Die Rechnung {invoice} kam nach dem Vertragsende am {end} und nennt keinen Leistungszeitraum.'
  ],
  after_end_not_paid_yet: [
    'Invoice {invoice} is for time after the contract ended on {end}. It is not paid: do not pay it.',
    'Die Rechnung {invoice} betrifft die Zeit nach dem Vertragsende am {end}. Sie ist noch nicht bezahlt: Zahlen Sie nicht.'
  ],
  after_end_with_credit: [
    'Invoice {invoice} is for time after the contract ended, and there is a credit note for it. Is it settled?',
    'Die Rechnung {invoice} betrifft die Zeit nach Vertragsende, und es gibt eine Gutschrift dazu. Ist sie erledigt?'
  ],
  price_two_prices: [
    '{item}: two papers name different prices for the same time. Which one counts?',
    '{item}: Zwei Papiere nennen für dieselbe Zeit verschiedene Preise. Welches gilt?'
  ],
  price_below_smallest_quantity: [
    '{item}: the quantity on invoice {invoice} is below the smallest one with an agreed price.',
    '{item}: Die Menge auf der Rechnung {invoice} liegt unter der kleinsten Menge mit vereinbartem Preis.'
  ],
  price_date_open: [
    '{item}: the price changed between order, delivery and invoice {invoice}, and the contract does not say which day counts.',
    '{item}: Der Preis hat sich zwischen Bestellung, Lieferung und Rechnung {invoice} geändert, und der Vertrag sagt nicht, welcher Tag zählt.'
  ],
  price_not_valid_on_date: [
    '{item}: no agreed price was valid on every day that could count for invoice {invoice}.',
    '{item}: Für die Rechnung {invoice} galt nicht an jedem möglichen Tag ein vereinbarter Preis.'
  ],
  different_units: [
    '{item}: billed in "{unit}", agreed in "{agreedUnit}".',
    '{item}: berechnet in „{unit}“, vereinbart in „{agreedUnit}“.'
  ],
  index_price_newer_than_index_base: [
    '{item}: the price was agreed after the index clause. From which index level does it move?',
    '{item}: Der Preis wurde nach der Preisgleitklausel vereinbart. Von welchem Indexstand aus ändert er sich?'
  ],
  index_index_not_available: [
    '{item}: the index the contract names is not loaded.',
    '{item}: Der Index aus dem Vertrag ist nicht geladen.'
  ],
  index_index_month_missing: [
    '{item}: the index value for the month that counts is missing.',
    '{item}: Der Indexstand für den maßgeblichen Monat fehlt.'
  ],
  raised_by_index_without_notice: [
    '{item}: the higher price fits the index clause, but the supplier had to ask for it, and no such letter was found.',
    '{item}: Der höhere Preis passt zur Preisgleitklausel, aber der Lieferant musste ihn verlangen, und kein Schreiben dazu wurde gefunden.'
  ],
  above_index_price: [
    '{item}: the price on invoice {invoice} is higher than the index clause allows.',
    '{item}: Der Preis auf der Rechnung {invoice} ist höher, als die Preisgleitklausel erlaubt.'
  ],
  above_contract_not_paid_yet: [
    'Invoice {invoice} bills {item} at {billed} instead of {agreed}. It is not paid yet: ask for a corrected invoice.',
    'Die Rechnung {invoice} berechnet {item} mit {billed} statt {agreed}. Sie ist noch nicht bezahlt: Verlangen Sie eine neue Rechnung.'
  ],
  above_contract_with_credit: [
    'Invoice {invoice} bills {item} above the agreed price, and there is a credit note for it. Does the credit cover the difference?',
    'Die Rechnung {invoice} berechnet {item} über dem vereinbarten Preis, und es gibt eine Gutschrift. Deckt sie den Unterschied?'
  ]
};

const CLEARED = {
  claim_refuted: [
    'A possible claim of {amount} ({kind}) was dropped in the review: {reason}',
    'Eine mögliche Forderung über {amount} ({kind}) entfiel bei der Gegenprüfung: {reason}'
  ],
  credit_set_off: [
    'Credit note {credit} over {amount} was taken off invoice {invoice}.',
    'Die Gutschrift {credit} über {amount} wurde mit der Rechnung {invoice} verrechnet.'
  ],
  raised_within_cap: [
    '{item}: the supplier announced the higher price, and it is within the limit in the contract.',
    '{item}: Der Lieferant hat den höheren Preis angekündigt, und er liegt innerhalb der Grenze im Vertrag.'
  ],
  index_only_talks: [
    '{item}: the index changed by {change} % ({month}), but the clause only lets both sides ask for talks.',
    '{item}: Der Index hat sich um {change} % geändert ({month}), aber die Klausel gibt nur ein Recht auf Verhandlungen.'
  ],
  discount_not_while_overdue: [
    'Invoice {invoice} was paid in time, but the older invoice {other} was overdue then. The contract gives no discount in that case.',
    'Die Rechnung {invoice} wurde rechtzeitig bezahlt, aber die ältere Rechnung {other} war da überfällig. Dann gibt es laut Vertrag kein Skonto.'
  ],
  too_small: [
    '{kind}: only {amount}. A letter costs more.',
    '{kind}: nur {amount}. Ein Schreiben kostet mehr.'
  ],
  part_payments: [
    'Invoice {invoice} was paid in {payments} parts that add up to the invoice.',
    'Die Rechnung {invoice} wurde in {payments} Teilen bezahlt, die zusammen den Betrag ergeben.'
  ],
  credit_paid_back: [
    'The credit note for invoice {invoice} was paid out.',
    'Die Gutschrift zur Rechnung {invoice} wurde ausgezahlt.'
  ],
  refunded: [
    'Invoice {invoice} was paid twice, and the supplier paid the second amount back.',
    'Die Rechnung {invoice} wurde doppelt bezahlt, und der Lieferant hat den Betrag zurückgezahlt.'
  ],
  set_off: [
    'Invoice {invoice} was paid twice. The {amount} was taken off invoice {other}.',
    'Die Rechnung {invoice} wurde doppelt bezahlt. Die {amount} wurden mit der Rechnung {other} verrechnet.'
  ],
  regular_invoices: [
    '{count} invoices have the same amount, but each is for another time or delivery.',
    '{count} Rechnungen haben denselben Betrag, betreffen aber verschiedene Zeiten oder Lieferungen.'
  ],
  cancelled_and_billed_again: [
    'Invoices {first} and {second} bill the same supply, but {cancelled} was cancelled with a credit note.',
    'Die Rechnungen {first} und {second} berechnen dieselbe Leistung, aber {cancelled} wurde mit einer Gutschrift storniert.'
  ],
  billed_later_for_time_before_end: [
    'Invoice {invoice} came after the contract ended, but it is for time before the end.',
    'Die Rechnung {invoice} kam nach Vertragsende, betrifft aber die Zeit davor.'
  ],
  covered_by_new_contract: [
    'Invoice {invoice} is for time after the old contract ended, and a newer contract covers it.',
    'Die Rechnung {invoice} betrifft die Zeit nach dem alten Vertrag, aber ein neuer Vertrag deckt sie ab.'
  ],
  new_price_agreed: [
    '{item}: the price went up to {billed}, and both sides signed it.',
    '{item}: Der Preis stieg auf {billed}, und beide Seiten haben unterschrieben.'
  ],
  raised_by_index: [
    '{item}: the higher price follows from the index clause.',
    '{item}: Der höhere Preis folgt aus der Preisgleitklausel.'
  ],
  paid_too_late_for_discount: [
    'Invoice {invoice} was paid on {paid}. The discount ended on {until}, so full payment was right.',
    'Die Rechnung {invoice} wurde am {paid} bezahlt. Das Skonto endete am {until}, die volle Zahlung war also richtig.'
  ],
  rebate_not_reached: [
    '{year}: {turnover} net turnover does not reach the {threshold} the bonus needs.',
    '{year}: Der Nettoumsatz von {turnover} erreicht die {threshold} für den Bonus nicht.'
  ],
  rebate_received: [
    'The yearly bonus for {year} was credited.',
    'Der Jahresbonus für {year} wurde gutgeschrieben.'
  ]
};

const OPPORTUNITIES = {
  index_on_request: [
    '{item}: the index fell by {change} % ({month}). The contract lets you ask for a lower price from now on: {possible} instead of {agreed}. Nobody has to pay back the past.',
    '{item}: Der Index ist um {change} % gefallen ({month}). Sie können für die Zukunft einen niedrigeren Preis verlangen: {possible} statt {agreed}. Für die Vergangenheit gibt es nichts zurück.'
  ]
};

const MONEY_PARAMS = new Set(['amount', 'back', 'turnover', 'threshold']);
const PRICE_PARAMS = new Set(['billed', 'agreed', 'possible']);
const DATE_PARAMS = new Set(['end', 'until', 'paid', 'from', 'to']);

/** The sentence for a question, a cleared case or an opportunity. */
export function sentence(entry, lang = 'en') {
  const texts = QUESTIONS[entry.code] ?? CLEARED[entry.code] ?? OPPORTUNITIES[entry.code];
  if (!texts) return entry.code;
  return texts[lang === 'de' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => {
    const value = entry.params?.[name];
    if (value === undefined || value === null) return '';
    if (name === 'kind') return KIND_NAMES[lang][value] ?? value;
    if (name === 'change') return plain(String(value).replace('-', ''), lang);
    if (MONEY_PARAMS.has(name)) return money(value, lang);
    if (PRICE_PARAMS.has(name))
      return price(value, lang) + (name === 'billed' ? perText(entry.params.per, lang) : '');
    if (DATE_PARAMS.has(name)) return day(value, lang);
    return Array.isArray(value) ? value.join(', ') : String(value);
  });
}

/** The proof lines of a letter: only what the supplier can look up. */
function proof(finding, lang) {
  const names = {
    en: {
      invoice_line: 'Invoice line',
      agreed_price: 'Agreed price',
      contract_end: 'End of the contract',
      service_period: 'Service period',
      first_supply: 'First invoice',
      second_supply: 'Second invoice',
      discount_terms: 'Discount',
      rebate_terms: 'Bonus',
      index_clause: 'Price adjustment clause',
      price_cap: 'Limit for price rises',
      credit_note: 'Credit note',
      agreed_term: 'Agreement',
      invoice_text: 'Invoice or credit note'
    },
    de: {
      invoice_line: 'Rechnungsposition',
      agreed_price: 'Vereinbarter Preis',
      contract_end: 'Vertragsende',
      service_period: 'Leistungszeitraum',
      first_supply: 'Erste Rechnung',
      second_supply: 'Zweite Rechnung',
      discount_terms: 'Skonto',
      rebate_terms: 'Bonus',
      index_clause: 'Preisgleitklausel',
      price_cap: 'Grenze für Preiserhöhungen',
      credit_note: 'Gutschrift',
      agreed_term: 'Vereinbarung',
      invoice_text: 'Rechnung oder Gutschrift'
    }
  }[lang];
  const wanted = finding.evidence.filter(
    e => names[e.role] && !['invoice_line', 'service_period'].includes(e.role)
  );
  return wanted.map(e =>
    lang === 'de'
      ? `- ${names[e.role]}, ${oneLine(e.title)}: „${oneLine(e.quote)}“`
      : `- ${names[e.role]}, ${oneLine(e.title)}: "${oneLine(e.quote)}"`
  );
}

/**
 * The draft letter. It asks, it does not threaten: most overpayments are
 * mistakes, and the supplier relationship goes on.
 *
 * @param {Object} finding
 * @param {{ company: string, lang?: 'en' | 'de' }} options
 */
export function draftLetter(finding, { company, lang = 'en' }) {
  const { amount, invoices } = finding;
  // A line of "=" marks where a letter starts and ends (`report.js`).
  const supplier = oneLine(finding.supplier).replace(/=/g, '');
  const contract = oneLine(finding.contract);
  const m = value => money(value, lang);
  const list = invoices.map(i => `- ${oneLine(i.number)}, ${day(i.date, lang)}`);
  const withVat = cmp(amount.vat, 0) > 0;
  const refund = ['double_payment', 'open_credit'].includes(finding.kind);
  // A model described a proposed claim: its words stay with the person who approves it.
  const facts = finding.proposed ? PROPOSED[lang][finding.kind] : oneLine(explain(finding, lang));
  const lines = proof(finding, lang);
  if (lang === 'de') {
    return [
      supplier,
      '',
      `Betreff: ${refund ? 'Bitte um Rückzahlung' : 'Bitte um Gutschrift'} über ${m(amount.gross)}${contract ? `, Vertrag ${contract}` : ''}`,
      '',
      'Guten Tag,',
      '',
      `bei der Prüfung unserer Zahlungen ist uns Folgendes aufgefallen. ${facts}`,
      '',
      invoices.length === 1 ? 'Es geht um diese Rechnung:' : 'Es geht um diese Rechnungen:',
      ...list,
      ...(lines.length ? ['', 'Grundlage:', ...lines] : []),
      '',
      withVat
        ? `Daraus ergeben sich ${m(amount.net)} netto zuzüglich ${m(amount.vat)} Umsatzsteuer, zusammen ${m(amount.gross)}.`
        : `Daraus ergeben sich ${m(amount.gross)}.`,
      finding.strength === 'ask'
        ? `Wir bitten Sie, uns den Betrag aus Kulanz gutzuschreiben.`
        : refund
          ? `Bitte zahlen Sie den Betrag innerhalb von 30 Tagen zurück oder schreiben Sie ihn unserem Konto gut.`
          : `Bitte senden Sie uns innerhalb von 30 Tagen eine Gutschrift.`,
      '',
      'Sollte Ihnen eine Vereinbarung vorliegen, die wir nicht kennen, senden Sie uns bitte eine Kopie.',
      '',
      'Mit freundlichen Grüßen',
      company
    ].join('\n');
  }
  return [
    supplier,
    '',
    `Subject: ${refund ? 'Request for a refund' : 'Request for a credit note'} of ${m(amount.gross)}${contract ? `, agreement ${contract}` : ''}`,
    '',
    'Hello,',
    '',
    `While checking our payments we noticed the following. ${facts}`,
    '',
    invoices.length === 1 ? 'This is about this invoice:' : 'This is about these invoices:',
    ...list,
    ...(lines.length ? ['', 'Basis:', ...lines] : []),
    '',
    withVat
      ? `This comes to ${m(amount.net)} plus ${m(amount.vat)} VAT, ${m(amount.gross)} in total.`
      : `This comes to ${m(amount.gross)}.`,
    finding.strength === 'ask'
      ? 'We kindly ask you to credit us this amount as a gesture of goodwill.'
      : refund
        ? 'Please pay the amount back within 30 days, or credit it to our account.'
        : 'Please send us a credit note within 30 days.',
    '',
    'If you have an agreement that we do not know about, please send us a copy.',
    '',
    'Kind regards,',
    company
  ].join('\n');
}
