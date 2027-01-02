// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds money that was overpaid.
 *
 * Input: what readers found in contracts, amendments, invoices and credit
 * notes, and the payment export. Output:
 *
 * - `findings`: money to ask back, each with quotes, payments and a calculation
 * - `questions`: something looks wrong but the papers do not settle it; no euros counted
 * - `cleared`: something that looks like an overpayment and is not, with the reason
 * - `opportunities`: money for the future only, not to ask back
 *
 * The rule of the whole module: when in doubt, ask. A wrong claim costs a
 * supplier's goodwill, a question costs a minute. No model is called here.
 *
 * @module shared/moneyFinder/findMoney
 */
import { Calculation, trim } from './calculation.js';
import { addDays, daysBetween, limitationDate } from './dates.js';
import {
  add,
  cents,
  cmp,
  dec,
  div,
  isDecimal,
  mul,
  roundLike,
  str as plainNumber,
  sumOf,
  sub
} from './decimal.js';
import { buildAccounts, buildSuppliers, isReducedCredit } from './ledger.js';
import { applyMatches, matchTasks } from './match.js';
import { itemKey, compareUnits, numberKey } from './names.js';
import { assignPayments } from './payees.js';
import { AGREEMENT_KINDS, checkReading } from './readings.js';
import {
  buildAgreements,
  documentDate,
  endOf,
  indexOn,
  indexedPrice,
  noticeOn,
  priceOn,
  sameItem,
  scopedEnds
} from './timeline.js';

export const KINDS = [
  'double_payment',
  'open_credit',
  'double_invoice',
  'above_contract',
  'missed_discount',
  'missed_rebate',
  'after_termination',
  'unused_index'
];

/** Claims below this are listed as cleared: writing the letter costs more. */
const DEFAULT_SETTINGS = { minimumClaim: '25.00' };

const positive = value => cmp(value, 0) > 0;
/** Something to show from a paper on which the wanted fact was not readable. */
const anyFact = reading =>
  [reading.number, reading.date, reading.supplier, reading.net, reading.gross].find(Boolean) ??
  reading.lines?.[0] ?? { page: 1, quote: '' };

const evidenceOf = (role, reading, wanted) => {
  const fact = wanted ?? anyFact(reading);
  return {
    role,
    doc: reading.doc,
    title: reading.title,
    page: fact.page,
    quote: fact.quote
  };
};

/** Terms without a percentage or a number of days cannot be calculated. */
const isDiscount = terms => isDecimal(terms?.percent) && isDecimal(terms.days);

/** What a person calls the paper: its number, or its title when no number was read. */
const billName = bill => bill.number?.value ?? bill.title;

export function findMoney({
  documents,
  readings,
  payments,
  indexes = [],
  matches = [],
  settings = {}
}) {
  const options = { ...DEFAULT_SETTINGS, ...settings };
  const byId = new Map(documents.map(document => [document.id, document]));
  const problems = [];
  const checked = [];
  for (const reading of readings) {
    const document = byId.get(reading.doc);
    if (!document) continue;
    let result;
    try {
      result = checkReading(document, reading);
    } catch {
      // One paper that was read as nonsense does not end the run.
      problems.push({ doc: document.id, field: 'reading', code: 'not_readable' });
      continue;
    }
    problems.push(...result.problems);
    checked.push(result.reading);
  }

  const out = {
    findings: [],
    questions: [],
    cleared: [],
    opportunities: [],
    lines: { all: 0, withContract: 0, compared: 0 }
  };
  // The tasks are worked out again from what the reader returned, so their ids are the same.
  applyMatches(checked, matchTasks(readings), matches);
  const { suppliers, byName, orphans } = buildSuppliers(checked);
  for (const paper of orphans) {
    const fact = paper.contractNumber ?? paper.date ?? paper.number;
    out.questions.push({
      supplier: null,
      code: 'paper_without_supplier',
      params: { document: paper.title },
      evidence: fact ? [evidenceOf('agreed_price', paper, fact)] : [],
      payments: []
    });
  }
  const lastPayment = payments.rows
    .map(row => row.date)
    .sort()
    .at(-1);

  const { paymentsOf, strays } = assignPayments(payments.rows, suppliers, byName);

  for (const supplier of suppliers) {
    new SupplierCheck({
      supplier,
      payments: paymentsOf.get(supplier),
      indexes,
      options,
      lastPayment,
      out
    }).run();
  }

  out.findings = out.findings.filter(finding => {
    if (cmp(finding.amount.worth, options.minimumClaim) >= 0) return true;
    out.cleared.push({
      code: 'too_small',
      supplier: finding.supplier,
      params: { amount: finding.amount.worth, kind: finding.kind },
      evidence: finding.evidence.slice(0, 1),
      payments: finding.payments
    });
    return false;
  });
  out.findings.sort((a, b) => cmp(b.amount.worth, a.amount.worth));
  out.findings.forEach((finding, i) => {
    finding.id = `F${String(i + 1).padStart(2, '0')}`;
  });
  const { lines, ...lists } = out;
  return {
    ...lists,
    problems,
    readings: checked,
    coverage: {
      documents: documents.length,
      read: checked.length,
      payments: payments.rows.length,
      // How far the price check got: the rest has no contract or no agreed price.
      lines,
      paymentsWithoutSupplier: strays.map(row => row.row),
      total: cents(sumOf(payments.rows.filter(r => r.direction !== 'in').map(r => r.amount)))
    },
    totals: {
      worth: cents(add(...out.findings.map(f => f.amount.worth))),
      gross: cents(add(...out.findings.map(f => f.amount.gross)))
    }
  };
}

class SupplierCheck {
  constructor({ supplier, payments, indexes, options, lastPayment, out }) {
    Object.assign(this, { supplier, payments, indexes, options, lastPayment, out });
    this.invoices = sameDocumentOnce(supplier.readings.filter(r => r.kind === 'invoice'));
    this.creditNotes = sameDocumentOnce(supplier.readings.filter(r => r.kind === 'credit_note'));
    const { agreements, loose } = buildAgreements(
      supplier.readings.filter(r => AGREEMENT_KINDS.includes(r.kind))
    );
    this.agreements = agreements;
    this.loosePapers = loose;
    /** Invoices claimed back as a whole: no second claim on the same euros. */
    this.whole = new Map();
    /** Net amount already claimed on part of an invoice. */
    this.part = new Map();
  }

  run() {
    const { accounts, unmatched, looseCredits } = buildAccounts({
      invoices: this.invoices,
      creditNotes: this.creditNotes,
      payments: this.payments,
      discountOf: invoice => this.discountDays(invoice)
    });
    this.accounts = accounts;
    for (const paper of this.loosePapers)
      this.question('paper_without_contract', { document: paper.title }, [
        evidenceOf('agreed_price', paper, paper.date ?? paper.prices?.[0] ?? paper.supplier)
      ]);
    this.excessPayments(unmatched);
    this.unusedCredits(looseCredits);
    this.sameSupplyTwice();
    this.afterTermination();
    this.prices();
    this.cashDiscounts();
    this.rebates();
  }

  // ---- shared helpers -------------------------------------------------

  agreementOf(invoice) {
    const linked = this.agreements.find(a => a.documents.some(r => r.doc === invoice.contractDoc));
    if (linked) return linked;
    const number = numberKey(invoice.contractNumber?.value);
    if (number) return this.agreements.find(a => a.numberKey === number) ?? null;
    // A reader looked at this invoice and found no contract for it. Without a contract among the
    // papers there was none to find: a price list alone is the agreement.
    if (invoice.scopes && this.agreements.some(a => a.documents.some(r => r.kind === 'contract')))
      return null;
    return this.agreements.length === 1 ? this.agreements[0] : null;
  }

  /** The scope texts of the contract that mean the site or service of an invoice line. */
  scopesOf(invoice, line) {
    return [
      ...(invoice.scopes ?? []),
      ...(line?.scopes ?? []),
      ...(invoice.site ? [invoice.site.value] : [])
    ];
  }

  /** What the ledger needs to know about the discount for fast payment. */
  discountDays(invoice) {
    const terms = this.discountOf(invoice)?.terms;
    if (!terms) return null;
    const start = terms.from === 'delivery' ? invoice.deliveryDate : invoice.date;
    return { percent: terms.percent, days: terms.days, start: start?.value ?? null };
  }

  discountOf(invoice) {
    const agreement = this.agreementOf(invoice);
    const day = invoice.date?.value;
    const holder = agreement?.agreed
      .filter(
        r =>
          isDiscount(r.cashDiscount) &&
          (r.effectiveFrom?.value ?? r.date?.value ?? '') <= (day ?? '')
      )
      .at(-1);
    if (holder) return { terms: holder.cashDiscount, reading: holder };
    return isDiscount(invoice.cashDiscount)
      ? { terms: invoice.cashDiscount, reading: invoice }
      : null;
  }

  add(list, entry) {
    this.out[list].push({ supplier: this.supplier.name, ...entry });
  }

  question(code, params, evidence, payments = []) {
    this.add('questions', { code, params, evidence, payments });
  }

  clear(code, params, evidence, payments = []) {
    this.add('cleared', { code, params, evidence, payments });
  }

  finding(kind, { calc, net, vat, gross, worth, evidence, payments, invoices, ...rest }) {
    const paid = payments.map(p => p.date).sort();
    this.add('findings', {
      kind,
      strength: 'claim',
      contract: rest.agreement?.number ?? null,
      amount: { net, vat, gross, worth },
      calculation: calc.steps,
      evidence,
      payments: payments.map(p => p.row),
      invoices: invoices.map(i => ({ doc: i.doc, number: billName(i), date: i.date?.value })),
      claimBy: paid.length ? limitationDate(paid[0]) : null,
      notes: [...(rest.notes ?? []), ...(this.loosePapers.length ? ['loose_paper'] : [])],
      params: rest.params ?? {}
    });
  }

  /** True when so much was paid that a wrong part of the invoice was paid too. */
  paidOf(invoice) {
    const account = this.accounts.get(invoice);
    const { owed, out } = account;
    const left = sub(account.paid, account.refunded);
    if (!positive(left) || account.openRefund) return false;
    if (!owed) return true;
    // A discount that was taken off, also a late one, settles the invoice.
    const settled = account.discountDeducted ? sub(out[0].amount, account.openCredit) : owed;
    return cmp(left, sub(cmp(settled, owed) < 0 ? settled : owed, '0.01')) >= 0;
  }

  /** Something is wrong with an invoice that is not paid, or not as a whole. */
  askUnpaid(code, invoice, params, evidence) {
    const { out } = this.accounts.get(invoice);
    if (out.length) this.question('paid_in_part', { invoice: billName(invoice) }, evidence);
    else this.question(code, params, evidence);
  }

  /** "2 passes of 8,400 m²" shows both numbers, and their product nowhere. */
  quantity(calc, line, at) {
    if (!line.counted) return calc.input(line.quantity, 'quantity', { evidence: at });
    return calc.product(
      calc.input(plainNumber(trim(div(line.quantity, line.counted, 6))), 'quantity_once', {
        evidence: at
      }),
      calc.input(line.counted, 'times', { evidence: at }),
      'quantity'
    );
  }

  /** Take note of money that is claimed on a part of this invoice. */
  claimPart(invoice, net) {
    this.part.set(invoice, cents(add(this.part.get(invoice) ?? 0, net)));
  }

  /** The amount of an invoice line: as printed, or quantity times price when it is not printed. */
  lineNet(calc, line, at, label, params) {
    if (!line.netWorkedOut) return calc.input(line.net, label, { evidence: at }, params);
    let price = calc.input(line.price, 'billed_price', { evidence: at }, params);
    if (cmp(line.per ?? 1, 1) > 0)
      price = calc.per(
        price,
        line.cents
          ? calc.input(line.per, 'cents_per_euro', { rule: 'cents' })
          : calc.input(line.per, 'per_quantity', { evidence: at }),
        'unit_price'
      );
    return calc.times(price, this.quantity(calc, line, at), label, params);
  }

  /**
   * Steps from a net sum to what the letter asks for.
   *
   * @param {Array<[string | null, Object]>} parts the net step of each invoice, null when the
   *   sum is not made of one amount per invoice
   */
  withVat(calc, netStep, parts, evidence) {
    const groups = [...Map.groupBy(parts, ([, invoice]) => rateOf(invoice)).values()];
    // A bonus is on all invoices together. With several rates, its tax is for the supplier to say.
    const split = groups.length === 1 || parts.every(([step]) => step);
    const vats = (split ? groups : []).map(group => {
      const steps = group.map(([step]) => step);
      const base = groups.length === 1 ? netStep : calc.sum(steps, 'claim_net');
      const [, invoice] = group[0];
      const fact = invoice.vatRate ?? invoice.gross ?? invoice.number;
      const at = evidence.push(evidenceOf('vat_rate', invoice, fact)) - 1;
      const source = invoice.vatRate ? { evidence: at } : { rule: 'no_vat' };
      return calc.percent(base, calc.input(rateOf(invoice), 'vat_rate', source), 'vat');
    });
    if (!vats.length) vats.push(calc.input('0', 'vat_rate', { rule: 'no_vat' }));
    const vat = vats.length === 1 ? vats[0] : calc.sum(vats, 'vat');
    const gross = calc.sum([netStep, vat], 'claim_gross');
    return {
      net: calc.value(netStep),
      vat: calc.value(vat),
      gross: calc.value(gross),
      worth: calc.value(netStep)
    };
  }

  // ---- 1. paid more than owed -----------------------------------------

  excessPayments(unmatched) {
    const short = [...this.accounts.values()].filter(a => a.excess && cmp(a.excess, 0) < 0);
    const returned = unmatched.filter(p => p.direction === 'in');
    for (const account of this.accounts.values()) {
      const { invoice } = account;
      if (!account.excess) {
        if (account.out.length > 1)
          this.question('invoice_total_unreadable', { invoice: billName(invoice) }, []);
        continue;
      }
      const evidence = [evidenceOf('invoice_total', invoice, invoice.gross)];
      const payments = account.out.map(p => p.payment);
      if (!positive(account.excess)) {
        if (account.out.length > 1 && !account.in.length) {
          this.clear(
            'part_payments',
            { invoice: billName(invoice), payments: account.out.length },
            evidence,
            payments.map(p => p.row)
          );
        } else if (account.credits.length && cmp(account.excess, 0) === 0 && account.in.length) {
          this.clear(
            'credit_paid_back',
            { invoice: billName(invoice) },
            evidence,
            account.in.map(p => p.payment.row)
          );
        }
        if (account.out.length > 1 && account.in.length) {
          this.clear(
            'refunded',
            { invoice: billName(invoice) },
            evidence,
            account.in.map(p => p.payment.row)
          );
        }
        continue;
      }
      // The supplier may have set the money off against another invoice.
      const later = short.filter(a => a !== account);
      const offset = later.find(a => cmp(add(a.excess, account.excess), 0) === 0);
      if (offset) {
        this.clear(
          'set_off',
          {
            invoice: billName(invoice),
            other: billName(offset.invoice),
            amount: account.excess
          },
          [...evidence, evidenceOf('invoice_total', offset.invoice, offset.invoice.gross)],
          [...payments, ...offset.out.map(p => p.payment)].map(p => p.row)
        );
        continue;
      }
      const partlyPaid = later.filter(a => a.out.length > 0);
      if (partlyPaid.length) {
        this.question(
          'maybe_set_off',
          {
            invoice: billName(invoice),
            amount: account.excess,
            others: partlyPaid.map(a => billName(a.invoice))
          },
          evidence,
          payments.map(p => p.row)
        );
        continue;
      }
      if (!account.out.length) {
        this.question(
          'credits_above_invoice',
          { invoice: billName(invoice), amount: account.excess },
          evidence,
          account.in.map(p => p.payment.row)
        );
        continue;
      }
      const maybe = [
        ...(account.openRefund ? [account.openRefund] : []),
        ...returned.filter(p => p.date >= account.out[0].payment.date)
      ];
      if (maybe.length) {
        this.question(
          'maybe_refunded',
          { invoice: billName(invoice), amount: account.excess, back: maybe[0].amount },
          evidence,
          [...payments, ...maybe].map(p => p.row)
        );
        continue;
      }
      if (account.out.some(p => p.shared) && account.out.length === 1) {
        this.question(
          'shared_payment_does_not_add_up',
          { invoice: billName(invoice), amount: account.excess },
          evidence,
          payments.map(p => p.row)
        );
        continue;
      }
      this.excessFinding(account, evidence);
    }

    // A payment that names no invoice we have, equal to one already paid.
    for (const payment of unmatched) {
      if (payment.direction === 'in') continue;
      const same = [...this.accounts.values()].filter(
        a => a.invoice.gross && cmp(a.invoice.gross.value, payment.amount) === 0
      );
      const twin = same.find(a => a.out.length > 0 && !this.whole.has(a.invoice));
      if (!twin) continue;
      const evidence = [evidenceOf('invoice_total', twin.invoice, twin.invoice.gross)];
      const [first] = twin.out;
      const near = Math.abs(daysBetween(first.payment.date, payment.date)) <= 180;
      // A sum that no other invoice has, paid again, and no number that points elsewhere.
      if (
        same.length === 1 &&
        !payment.strange?.length &&
        namesSame(payment, first.payment, twin.invoice) &&
        near &&
        twin.out.length === 1 &&
        !positive(twin.excess)
      ) {
        twin.out.push({ payment, amount: payment.amount, how: 'amount' });
        twin.excess = payment.amount;
        twin.paid = cents(add(twin.paid, payment.amount));
        this.excessFinding(twin, evidence);
        continue;
      }
      this.question(
        payment.strange?.length ? 'payment_for_unknown_invoice' : 'payment_without_invoice',
        {
          amount: payment.amount,
          invoice: billName(twin.invoice),
          named: payment.strange?.[0]
        },
        evidence,
        [payment.row, ...twin.out.map(p => p.payment.row)]
      );
    }
  }

  /** Credit notes for no invoice we have, such as a goodwill credit. */
  unusedCredits(looseCredits) {
    for (const { credit, used } of looseCredits) {
      if (used.length || !credit.gross || !positive(credit.gross.value)) continue;
      const params = { credit: billName(credit), amount: credit.gross.value };
      const evidence = [evidenceOf('credit_note', credit, credit.gross)];
      const setOff = [...this.accounts.values()].find(
        a => a.excess && cmp(add(a.excess, credit.gross.value), 0) === 0 && a.out.length
      );
      if (setOff) {
        this.clear('credit_set_off', { ...params, invoice: billName(setOff.invoice) }, evidence);
        continue;
      }
      this.question(
        credit.creditFor ? 'credit_for_unknown_invoice' : 'credit_not_used',
        { ...params, invoice: credit.creditFor?.value },
        evidence
      );
    }
  }

  excessFinding(account, evidence) {
    const { invoice } = account;
    const calc = new Calculation();
    const paid = account.out.map(p =>
      calc.input(
        p.amount,
        p.shared ? 'payment_share' : 'payment',
        { payment: p.payment.row },
        { date: p.payment.date }
      )
    );
    const total = calc.sum(paid, 'paid_total');
    let owed;
    if (account.discountTaken) {
      owed = calc.input(account.out[0].amount, 'owed_after_discount', {
        payment: account.out[0].payment.row
      });
      const { terms, reading } = this.discountOf(invoice);
      evidence.push(evidenceOf('discount_terms', reading, terms));
    } else {
      owed = calc.input(invoice.gross.value, 'invoice_total', { evidence: 0 });
    }
    const openCredit = positive(account.openCredit);
    if (openCredit) {
      const used = new Set(account.creditsUsed.map(({ credit }) => credit));
      for (const credit of account.credits.filter(c => !used.has(c))) {
        const at = evidence.push(evidenceOf('credit_note', credit, credit.gross)) - 1;
        let worth = calc.input(credit.gross.value, 'credit_note', { evidence: at });
        if (account.discountTaken && !isReducedCredit(credit)) {
          // The invoice was paid with a discount, so the credit is worth that much less.
          const { terms } = this.discountOf(invoice);
          const percent = calc.input(terms.percent, 'discount_percent', { evidence: 1 });
          worth = calc.minus(
            worth,
            calc.percent(worth, percent, 'discount'),
            'credit_less_discount'
          );
        }
        owed = calc.minus(owed, worth, 'owed_after_credit');
      }
    }
    let rest = calc.minus(total, owed, 'paid_too_much');
    for (const refund of account.in) {
      rest = calc.minus(
        rest,
        calc.input(refund.amount, refund.shared ? 'payment_share' : 'refund', {
          payment: refund.payment.row
        }),
        'still_open'
      );
    }
    const amount = calc.value(rest);
    const twice = account.out.length > 1;
    this.finding(twice ? 'double_payment' : openCredit ? 'open_credit' : 'double_payment', {
      calc,
      net: amount,
      vat: '0.00',
      gross: amount,
      worth: amount,
      evidence,
      payments: [...account.out.slice(twice ? 1 : 0), ...account.in].map(p => p.payment),
      invoices: [invoice],
      agreement: this.agreementOf(invoice),
      notes: [
        ...(twice && new Set(account.out.map(p => p.payment.account)).size > 1
          ? ['two_supplier_accounts']
          : []),
        ...(account.out.some(p => p.how !== 'number') ? ['payment_without_number'] : [])
      ],
      params: {
        invoice: billName(invoice),
        times: account.out.length,
        dates: account.out.map(p => p.payment.date)
      }
    });
    // Every payment is part of the proof, also the first one.
    this.out.findings.at(-1).payments = [...account.out, ...account.in].map(p => p.payment.row);
  }

  // ---- 2. the same supply on two invoices ------------------------------

  sameSupplyTwice() {
    this.sameDeliveryTwice();
    const groups = new Map();
    for (const invoice of this.invoices) {
      if (!invoice.lines?.length || !invoice.complete) continue;
      if (this.whole.has(invoice) || this.part.has(invoice)) continue;
      const key = invoice.lines
        .map(l => [itemKey(l.sku ?? l.item), str(l.quantity), str(l.net)].join('|'))
        .sort()
        .join('#');
      groups.set(key, [...(groups.get(key) ?? []), invoice]);
    }
    let regular = null;
    for (const group of groups.values()) {
      const sorted = group.sort((a, b) => (a.date?.value ?? '').localeCompare(b.date?.value ?? ''));
      for (let i = 1; i < sorted.length; i++) {
        const later = sorted[i];
        const first = sorted.slice(0, i).find(other => sameSupply(other, later) !== 'different');
        if (!first) {
          if (i === 1 && sorted.length > (regular?.length ?? 1)) regular = sorted;
          continue;
        }
        this.twin(first, later, sameSupply(first, later));
      }
    }
    if (regular) {
      this.clear(
        'regular_invoices',
        { invoices: regular.map(billName), count: regular.length },
        regular.slice(0, 2).map(s => evidenceOf('service_period', s, supplyFact(s) ?? s.number))
      );
    }
  }

  /**
   * The same delivery note or service report on two invoices, with the same
   * quantity and amount. The names of the goods may differ, and the second
   * invoice can hold other deliveries too.
   */
  sameDeliveryTwice() {
    const seen = new Map();
    const pairs = new Map();
    const sorted = [...this.invoices].sort((a, b) =>
      (a.date?.value ?? '').localeCompare(b.date?.value ?? '')
    );
    for (const later of sorted) {
      const mine = [];
      for (const line of later.lines ?? []) {
        const note = numberKey(line.deliveryNote ?? later.deliveryNote?.value);
        if (note.length < 3 || !line.net || !positive(line.net)) continue;
        const key = [note, str(line.quantity ?? 1), str(line.net)].join('|');
        const first = (seen.get(key) ?? []).find(
          one => !one.taken && !otherArticle(one.line, line)
        );
        if (first) {
          first.taken = true;
          const id = `${first.invoice.doc}|${later.doc}`;
          if (!pairs.has(id)) pairs.set(id, { first: first.invoice, later, rows: [] });
          const pair = pairs.get(id);
          pair.rows.push({ line, before: first.line });
          // Another name can be another article of the same price: a person looks at it.
          pair.sure = (pair.sure ?? true) && sameArticle(first.line, line);
        } else mine.push([key, { invoice: later, line }]);
      }
      for (const [key, entry] of mine) seen.set(key, [...(seen.get(key) ?? []), entry]);
    }
    for (const { first, later, rows, sure } of pairs.values()) {
      if (!sure) this.twin(first, later, 'unknown');
      else if (rows.length === later.lines.length && later.complete)
        this.twin(first, later, 'same');
      else this.twin(first, later, 'same', rows);
    }
  }

  twin(first, later, match, rows = null) {
    const evidence = [
      evidenceOf('first_supply', first, supplyFact(first) ?? first.number),
      evidenceOf('second_supply', later, supplyFact(later) ?? later.number),
      evidenceOf('invoice_total', first, first.gross ?? first.number)
    ];
    const params = { first: billName(first), second: billName(later) };
    const cancelled = [first, later].find(i => {
      const account = this.accounts.get(i);
      return (
        i.gross &&
        cmp(add('0', ...account.credits.map(c => c.gross?.value ?? 0)), i.gross.value) >= 0
      );
    });
    const replaced =
      numberKey(later.replaces?.value) &&
      numberKey(later.replaces.value) === numberKey(first.number?.value) &&
      !(this.paidOf(first) && this.paidOf(later));
    if (cancelled || replaced) {
      this.clearOnce(
        `${first.doc}|${later.doc}`,
        'cancelled_and_billed_again',
        { ...params, cancelled: billName(cancelled ?? first) },
        evidence
      );
      return;
    }
    if (match === 'unknown') {
      const dated = first.date && later.date;
      if (!dated || Math.abs(daysBetween(first.date.value, later.date.value)) <= 45)
        this.question('maybe_same_supply', params, evidence);
      return;
    }
    if (!this.paidOf(first) || !this.paidOf(later)) {
      const open = this.paidOf(first) ? later : first;
      this.askUnpaid('same_supply_not_paid_yet', open, params, evidence);
      return;
    }
    const { credits } = this.accounts.get(later);
    if (credits.length && (rows || credits.some(credit => !credit.net))) {
      this.question('same_supply_with_credit', params, evidence);
      return;
    }
    const calc = new Calculation();
    let net;
    if (rows) {
      const lines = rows.map(({ line, before }) => {
        evidence.push(evidenceOf('invoice_line', first, before));
        const at = evidence.push(evidenceOf('invoice_line', later, line)) - 1;
        return this.lineNet(calc, line, at, 'second_line_net');
      });
      net = calc.sum(lines, 'claim_net');
      this.claimPart(later, calc.value(net));
    } else {
      const at = evidence.push(evidenceOf('invoice_net', later, later.net)) - 1;
      net = calc.input(later.net.value, 'second_invoice_net', { evidence: at });
      for (const credit of credits) {
        // What was credited is not owed again: an unused credit is a claim of its own.
        const place = evidence.push(evidenceOf('credit_note', credit, credit.net)) - 1;
        net = calc.minus(
          net,
          calc.input(credit.net.value, 'credit_note', { evidence: place }),
          'claim_net'
        );
      }
      this.whole.set(later, 'double_invoice');
    }
    const amount = this.withVat(calc, net, [[net, later]], evidence);
    this.finding('double_invoice', {
      calc,
      ...amount,
      evidence,
      payments: this.accounts.get(later).out.map(p => p.payment),
      invoices: [later, first],
      agreement: this.agreementOf(later),
      params: { ...params, part: Boolean(rows) }
    });
  }

  // ---- 3. paid after the contract ended --------------------------------

  afterTermination() {
    const groups = new Map();
    for (const invoice of this.invoices) {
      const agreement = this.agreementOf(invoice);
      if (!agreement || this.whole.has(invoice) || this.part.has(invoice)) continue;
      const lines = invoice.lines ?? [];
      const all = endOf(agreement, this.scopesOf(invoice));
      const row = { invoice, agreement, lines: null, end: all };
      if (!all) {
        // Only some lines can be for the site or service that ended.
        const ended = lines
          .map(line => ({ line, end: endOf(agreement, this.scopesOf(invoice, line)) }))
          .filter(({ end }) => end);
        if (!ended.length) {
          this.openScope(invoice, agreement);
          continue;
        }
        row.end = ended[0].end;
        row.lines = ended.filter(({ end }) => end.fact === row.end.fact).map(({ line }) => line);
        if (row.lines.length === lines.length) row.lines = null;
        else if (row.lines.some(line => !line.net) && this.paidOf(invoice)) {
          this.question(
            'invoice_total_unreadable',
            { invoice: billName(invoice) },
            row.lines.map(line => evidenceOf('invoice_line', invoice, line))
          );
          continue;
        } else if (row.lines.some(line => !line.net)) continue;
      }
      if (!this.paidForAfterEnd(row)) continue;
      const key = `${agreement.key}|${row.end.reading.doc}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const rows of groups.values()) this.terminationFinding(rows);
  }

  /** One site ended, and the invoice for the time after it does not name its site. */
  openScope(invoice, agreement) {
    if (this.scopesOf(invoice).length || invoice.lines?.some(line => line.scopes?.length)) return;
    const to = invoice.period?.periodTo ?? invoice.deliveryDate?.value;
    const ended = scopedEnds(agreement).find(reading => to > reading.terminatedFor.value);
    if (!ended || !this.paidOf(invoice)) return;
    this.once(
      'questions',
      `${agreement.key}|${ended.doc}`,
      'after_end_site_open',
      {
        invoice: billName(invoice),
        site: ended.scope.value,
        end: ended.terminatedFor.value
      },
      [
        evidenceOf('contract_end', ended, ended.terminatedFor),
        evidenceOf('service_period', invoice, invoice.period ?? invoice.deliveryDate)
      ]
    );
  }

  /** True when the invoice was paid for time after the end; otherwise it says why not. */
  paidForAfterEnd({ invoice, agreement, end }) {
    const last = end.fact.value;
    const from = invoice.period?.periodFrom;
    const to = invoice.period?.periodTo;
    const evidence = [
      evidenceOf('contract_end', end.reading, end.fact),
      evidenceOf('service_period', invoice, invoice.period ?? invoice.date ?? invoice.number)
    ];
    const params = { invoice: billName(invoice), end: last };
    if (!from || !to) {
      const day = invoice.deliveryDate?.value ?? invoice.date?.value;
      if (day > last) this.question('after_end_without_period', params, evidence);
      return false;
    }
    if (to <= last) {
      if (invoice.date?.value > last)
        this.clear('billed_later_for_time_before_end', { ...params, from, to }, evidence);
      return false;
    }
    if (this.otherAgreementCovers(agreement, invoice, from)) {
      this.clear('covered_by_new_contract', params, evidence);
      return false;
    }
    if (end.reason === 'fixed_end') {
      // Nobody ended the work: the contract ran out, and the supplier may have gone on.
      this.once('questions', `${agreement.key}|${last}`, 'after_fixed_end', params, evidence);
      return false;
    }
    if (!this.paidOf(invoice)) this.askUnpaid('after_end_not_paid_yet', invoice, params, evidence);
    else if (this.accounts.get(invoice).credits.length)
      this.question('after_end_with_credit', params, evidence);
    else if (!invoice.net) this.question('invoice_total_unreadable', params, evidence);
    else return true;
    return false;
  }

  otherAgreementCovers(agreement, invoice, day) {
    return this.agreements.some(other => {
      const end = endOf(other, this.scopesOf(invoice));
      return (
        other !== agreement &&
        (!end || end.fact.value >= day) &&
        (invoice.lines ?? []).some(line => priceOn(other, line, day).status === 'ok')
      );
    });
  }

  terminationFinding(rows) {
    const { end, agreement } = rows[0];
    const last = end.fact.value;
    const calc = new Calculation();
    const evidence = [evidenceOf('contract_end', end.reading, end.fact)];
    const nets = rows.map(({ invoice, lines }) => {
      const { periodFrom: from, periodTo: to } = invoice.period;
      const label = { invoice: billName(invoice) };
      evidence.push(evidenceOf('service_period', invoice, invoice.period));
      const cite = fact => evidence.push(fact) - 1;
      const net = lines
        ? calc.sum(
            lines.map(line =>
              this.lineNet(
                calc,
                line,
                cite(evidenceOf('invoice_line', invoice, line)),
                'line_net',
                label
              )
            ),
            'lines_net',
            label
          )
        : calc.input(
            invoice.net.value,
            'invoice_net',
            { evidence: cite(evidenceOf('invoice_net', invoice, invoice.net)) },
            label
          );
      if (from > last) {
        if (lines) this.claimPart(invoice, calc.value(net));
        else this.whole.set(invoice, 'after_termination');
        return net;
      }
      // The contract ended inside the billed period: only the time after it counts.
      const next = addDays(last, 1);
      const months = [from, next].every(isFirstOfMonth) && isFirstOfMonth(addDays(to, 1));
      const [rule, count] = months
        ? ['months', (a, b) => monthsBetween(a, b)]
        : ['days', (a, b) => daysBetween(a, b) + 1];
      const after = calc.input(count(next, to), `${rule}_after_end`, { rule, from: next, to });
      const all = calc.input(count(from, to), `${rule}_billed`, { rule, from, to });
      const share = calc.share(net, after, all, 'share_after_end');
      this.claimPart(invoice, calc.value(share));
      return share;
    });
    const total = calc.sum(nets, 'claim_net');
    const amount = this.withVat(
      calc,
      total,
      rows.map(({ invoice }, i) => [nets[i], invoice]),
      evidence
    );
    this.finding('after_termination', {
      calc,
      ...amount,
      evidence,
      payments: rows.flatMap(r => this.accounts.get(r.invoice).out.map(p => p.payment)),
      invoices: rows.map(r => r.invoice),
      agreement,
      params: { end: last, contract: agreement.number, scope: end.reading.scope?.value }
    });
  }

  // ---- 4. price above contract, index clause not used ------------------

  prices() {
    const groups = new Map();
    const collect = (kind, agreement, key, row) => {
      const id = `${kind}|${agreement.key}|${key}`;
      if (!groups.has(id)) groups.set(id, { kind, agreement, rows: [] });
      groups.get(id).rows.push(row);
    };
    for (const invoice of this.invoices) {
      // An invoice that is claimed already, whole or in part, is not claimed again.
      if (this.whole.has(invoice) || this.part.has(invoice)) continue;
      const agreement = this.agreementOf(invoice);
      this.out.lines.all += invoice.lines?.length ?? 0;
      if (!agreement) continue;
      for (const line of invoice.lines ?? []) this.checkLine(invoice, line, agreement, collect);
    }
    for (const group of groups.values()) this.priceFinding(group);
  }

  checkLine(invoice, line, agreement, collect) {
    this.out.lines.withContract++;
    if (!line.price || !line.quantity || !line.net) return;
    const params = {
      invoice: billName(invoice),
      item: line.item,
      billed: line.price,
      per: line.per ?? '1'
    };
    // One question for each item of a contract, not one for each invoice.
    const ask = (code, about, evidence) =>
      this.once('questions', `${agreement.key}|${itemKey(line.item)}`, code, about, evidence);
    const lineEvidence = evidenceOf('invoice_line', invoice, line);
    const days = priceDays(invoice, agreement);
    const scopes = this.scopesOf(invoice, line);
    const answers = days.map(day => ({ day, answer: priceOn(agreement, line, day, scopes) }));
    if (answers.every(({ answer }) => answer.status === 'none')) return;
    this.out.lines.compared++;

    const billed = div(line.price, line.per ?? 1, 8);
    const unitOf = term => div(term.price, term.per ?? 1, 8);
    const allowed = answers.filter(({ answer }) => answer.status === 'ok');
    // At or below every price the papers could mean: nothing to ask.
    if (
      allowed.length === answers.length &&
      allowed.every(({ answer }) => cmp(billed, unitOf(answer.term)) <= 0)
    ) {
      this.checkIndex(invoice, line, agreement, allowed, billed, collect);
      const [{ answer }] = allowed;
      if (
        answer.replaced.some(p => cmp(unitOf(p), billed) < 0) &&
        cmp(billed, unitOf(answer.term)) === 0
      ) {
        this.clearOnce(
          `${agreement.key}|${itemKey(line.item)}|${answer.term.reading.doc}`,
          'new_price_agreed',
          params,
          [lineEvidence, evidenceOf('agreed_price', answer.term.reading, answer.term)]
        );
      }
      return;
    }
    const unclear = answers.find(({ answer }) => answer.status === 'unclear');
    const terms = allowed.map(({ answer }) => answer.term);
    const different = terms.some(term => cmp(unitOf(term), unitOf(terms[0])) !== 0);
    if (unclear || different || allowed.length !== answers.length) {
      const shown = unclear ? (unclear.answer.terms ?? []) : terms;
      ask(
        unclear
          ? `price_${unclear.answer.reason}`
          : allowed.length === answers.length
            ? 'price_date_open'
            : 'price_not_valid_on_date',
        { ...params, days },
        [
          lineEvidence,
          ...shown.slice(0, 2).map(term => evidenceOf('agreed_price', term.reading, term))
        ]
      );
      return;
    }
    const [{ day, answer }] = allowed;
    const { term } = answer;
    const units = compareUnits(term.unit, line.unit);
    // Words for a unit differ; a price that is far off means that the units do too.
    const farOff = cmp(billed, mul(unitOf(term), '1.5')) > 0;
    if (units === 'different' || (units === 'unknown' && farOff && term.unit !== line.unit)) {
      ask('different_units', { ...params, unit: line.unit, agreedUnit: term.unit }, [
        lineEvidence,
        evidenceOf('agreed_price', term.reading, term)
      ]);
      return;
    }
    // A higher price can come from the index clause.
    const index = indexOn(agreement, this.indexes, line, term, day);
    if (index.status === 'unclear') {
      ask(`index_${index.reason}`, params, [
        lineEvidence,
        evidenceOf('index_clause', index.holder, index.clause)
      ]);
      return;
    }
    const step = index.steps?.at(-1);
    const moved = step ? indexedPrice(term.price, index) : null;
    if (step && cmp(moved, term.price) > 0) {
      const raised = div(moved, term.per ?? 1, 8);
      if (cmp(billed, raised) <= 0) {
        const evidence = [lineEvidence, evidenceOf('index_clause', index.holder, index.clause)];
        if (index.clause.trigger === 'automatic')
          this.clearOnce(`${agreement.key}|up|${step.month}`, 'raised_by_index', params, evidence);
        else ask('raised_by_index_without_notice', params, evidence);
        return;
      }
      ask('above_index_price', params, [
        lineEvidence,
        evidenceOf('index_clause', index.holder, index.clause)
      ]);
      return;
    }
    const notice = noticeOn(agreement, line, day);
    const capped = agreement.capHolder && startOf(agreement.capHolder) <= day;
    if (capped) {
      // The supplier may raise the price by a notice, but only up to the cap.
      const { priceCap } = agreement.capHolder;
      const highest = roundLike(term.price, mul(term.price, add(1, div(priceCap.percent, 100, 8))));
      const limit = div(highest, term.per ?? 1, 8);
      const evidence = [
        lineEvidence,
        evidenceOf('price_cap', agreement.capHolder, priceCap),
        ...(notice ? [evidenceOf('not_agreed', notice.reading, notice.price)] : [])
      ];
      if (cmp(billed, limit) <= 0) {
        const key = `${agreement.key}|${itemKey(line.item)}|cap`;
        if (notice) this.clearOnce(key, 'raised_within_cap', params, evidence);
        else this.once('questions', key, 'raised_without_notice', params, evidence);
        return;
      }
      if (daysBetween(term.from, day) > 730) {
        // More than one yearly raise can be behind the price.
        this.once('questions', `${agreement.key}|cap`, 'above_cap_several_years', params, evidence);
        return;
      }
    }
    const notAgreed =
      !capped && notice && cmp(notice.price.price, line.price) === 0 ? notice : null;
    collect(
      'above_contract',
      agreement,
      `${itemKey(line.sku ?? line.item)}|${termKey(term)}|${line.price}|${capped ? 'cap' : ''}`,
      {
        invoice,
        line,
        term,
        day,
        billed,
        notAgreed,
        cap: capped ? agreement.capHolder : null
      }
    );
    this.checkIndex(invoice, line, agreement, allowed, unitOf(term), collect);
  }

  /** Say the same thing about one contract only once. */
  once(list, key, code, params, evidence) {
    this.seen ??= new Set();
    if (this.seen.has(`${code}|${key}`)) return;
    this.seen.add(`${code}|${key}`);
    this.add(list, { code, params, evidence, payments: [] });
  }

  clearOnce(key, code, params, evidence) {
    this.once('cleared', key, code, params, evidence);
  }

  /** The agreed price should have gone down with the index and did not. */
  checkIndex(invoice, line, agreement, allowed, billed, collect) {
    const { day, answer } = allowed[0];
    const index = indexOn(agreement, this.indexes, line, answer.term, day);
    if (index.status === 'unclear' && index.clause.trigger === 'negotiation') return;
    if (index.status === 'unclear') {
      this.once(
        'questions',
        `${agreement.key}|index`,
        `index_${index.reason}`,
        { item: line.item },
        [
          evidenceOf('index_clause', index.holder, index.clause),
          evidenceOf('agreed_price', answer.term.reading, answer.term)
        ]
      );
      return;
    }
    const step = index.steps?.at(-1);
    if (!step) return;
    const moved = indexedPrice(answer.term.price, index);
    if (cmp(moved, answer.term.price) >= 0 || cmp(billed, div(moved, answer.term.per ?? 1, 8)) <= 0)
      return;
    if (index.clause.trigger === 'negotiation') {
      this.clearOnce(
        `${agreement.key}|talks`,
        'index_only_talks',
        { item: line.item, change: step.change, month: step.month },
        [evidenceOf('index_clause', index.holder, index.clause)]
      );
      return;
    }
    const kind = index.clause.trigger === 'automatic' ? 'unused_index' : 'index_on_request';
    const key = `${itemKey(line.sku ?? line.item)}|${termKey(answer.term)}|${step.month}`;
    collect(kind, agreement, key, {
      invoice,
      line,
      term: answer.term,
      day,
      billed,
      index,
      step
    });
  }

  priceFinding({ kind, agreement, rows }) {
    if (kind === 'index_on_request') {
      this.indexOpportunity(agreement, rows);
      return;
    }
    const paid = rows.filter(({ invoice }) => this.paidOf(invoice));
    if (paid.length === 0) {
      const { invoice, line, term } = rows[0];
      this.askUnpaid(
        'above_contract_not_paid_yet',
        invoice,
        { invoice: billName(invoice), item: line.item, billed: line.price, agreed: term.price },
        [evidenceOf('invoice_line', invoice, line), evidenceOf('agreed_price', term.reading, term)]
      );
      return;
    }
    const calc = new Calculation();
    const { term, index, step } = paid[0];
    const evidence = [evidenceOf('agreed_price', term.reading, term)];
    const perUnit = (id, { per, cents: inCents }, at) =>
      per && cmp(per, 1) > 0
        ? calc.per(
            id,
            inCents
              ? calc.input(per, 'cents_per_euro', { rule: 'cents' })
              : calc.input(per, 'per_quantity', { evidence: at }),
            'unit_price'
          )
        : id;
    let agreedStep = calc.input(term.price, 'agreed_price', { evidence: 0 }, { from: term.from });
    if (kind === 'unused_index') {
      const at = evidence.push(evidenceOf('index_clause', index.holder, index.clause)) - 1;
      const share = index.clause.sharePercent
        ? calc.input(index.clause.sharePercent, 'index_share', { evidence: at })
        : calc.input('100', 'index_share', { rule: 'whole_price' });
      const level = (value, month, label) =>
        month
          ? calc.input(value, label, { index: index.series.id, month }, { month })
          : calc.input(value, 'index_base', { evidence: at });
      for (const move of index.steps) {
        agreedStep = calc.indexed(
          agreedStep,
          share,
          level(move.value, move.month, 'index_now'),
          level(move.before, move.beforeMonth, 'index_before'),
          'price_after_index',
          { from: move.effective }
        );
      }
    }
    const { cap } = paid[0];
    if (cap) {
      const at = evidence.push(evidenceOf('price_cap', cap, cap.priceCap)) - 1;
      const percent = calc.input(cap.priceCap.percent, 'cap_percent', { evidence: at });
      agreedStep = calc.raised(agreedStep, percent, 'highest_price');
    }
    const highest = calc.value(agreedStep);
    agreedStep = perUnit(agreedStep, term, 0);

    const claimed = [];
    const invoices = [];
    let credited = false;
    for (const { invoice, line } of paid) {
      const account = this.accounts.get(invoice);
      if (account.credits.length) {
        // The supplier already corrected this invoice; how much is for a person to say.
        credited = true;
        this.question(
          'above_contract_with_credit',
          { invoice: billName(invoice), item: line.item },
          [
            evidenceOf('invoice_line', invoice, line),
            evidenceOf(
              'credit_note',
              account.credits[0],
              account.credits[0].gross ?? account.credits[0].number
            )
          ]
        );
        continue;
      }
      const at = evidence.push(evidenceOf('invoice_line', invoice, line)) - 1;
      // The part above the agreed price is its own claim: here only the index part counts.
      const over =
        kind === 'unused_index' &&
        cmp(div(line.price, line.per ?? 1, 8), div(term.price, term.per ?? 1, 8)) > 0;
      const billedStep = over
        ? perUnit(calc.input(term.price, 'agreed_price', { evidence: 0 }), term, 0)
        : perUnit(
            calc.input(
              line.price,
              'billed_price',
              { evidence: at },
              { invoice: billName(invoice) }
            ),
            line,
            at
          );
      const difference = calc.minus(billedStep, agreedStep, 'difference');
      const quantity = this.quantity(calc, line, at);
      const net = calc.times(difference, quantity, 'too_much_net', {
        invoice: billName(invoice)
      });
      claimed.push(net);
      invoices.push(invoice);
      this.claimPart(invoice, calc.value(net));
    }
    if (!claimed.length || (credited && claimed.length === 0)) return;
    const total = calc.sum(claimed, 'claim_net');
    const amount = this.withVat(
      calc,
      total,
      invoices.map((invoice, i) => [claimed[i], invoice]),
      evidence
    );
    const notAgreed = paid.find(row => row.notAgreed)?.notAgreed;
    if (notAgreed)
      evidence.push(
        evidenceOf('not_agreed', notAgreed.reading, notAgreed.reading.agreed ?? notAgreed.price)
      );
    this.finding(kind, {
      calc,
      ...amount,
      evidence,
      payments: invoices.flatMap(i => this.accounts.get(i).out.map(p => p.payment)),
      invoices,
      agreement,
      notes: [
        ...(notAgreed ? ['price_rise_not_agreed'] : []),
        ...(cap ? ['price_cap'] : []),
        ...(paid.some(row => !sameItem(row.term, { ...row.line, agreedItems: [] }))
          ? ['item_linked']
          : [])
      ],
      params: {
        item: paid[0].line.item,
        agreedItem: term.item,
        agreed: cap ? highest : term.price,
        capped: Boolean(cap),
        per: term.per ?? '1',
        billed: paid[0].line.price,
        from: term.from,
        document: term.reading.title,
        replaced: agreement.prices
          .filter(p => p !== term && itemKey(p.item) === itemKey(term.item))
          .map(p => ({ price: p.price, from: p.from, title: p.reading.title })),
        month: step?.month,
        change: step?.change
      }
    });
  }

  indexOpportunity(agreement, rows) {
    const { term, index, step, line } = rows.at(-1);
    this.add('opportunities', {
      code: 'index_on_request',
      params: {
        item: line.item,
        agreed: term.price,
        possible: indexedPrice(term.price, index),
        month: step.month,
        change: step.change
      },
      evidence: [
        evidenceOf('index_clause', index.holder, index.clause),
        evidenceOf('agreed_price', term.reading, term)
      ],
      payments: []
    });
  }

  // ---- 5. discounts and rebates ----------------------------------------

  cashDiscounts() {
    const groups = new Map();
    for (const [invoice, account] of this.accounts) {
      const discount = this.discountOf(invoice);
      if (!discount || this.whole.has(invoice) || !account.out.length || !account.excess) continue;
      const first = account.out[0];
      const evidence = () => [
        evidenceOf('discount_terms', discount.reading, discount.terms),
        evidenceOf('invoice_total', invoice, invoice.gross)
      ];
      if (account.discountDeducted) continue;
      const { terms } = discount;
      const ask = code =>
        this.once(
          'questions',
          discount.reading.doc,
          code,
          { invoice: billName(invoice) },
          evidence()
        );
      if (!account.discountUntil) {
        const latest = invoice.date && addDays(invoice.date.value, Number(terms.days) + 14);
        if (latest && first.payment.date <= latest) ask('discount_start_unknown');
        continue;
      }
      if (!account.inTime) {
        this.lateDiscounts ??= [];
        this.lateDiscounts.push({
          invoice,
          until: account.discountUntil,
          paid: first.payment.date,
          evidence: evidence(),
          row: first.payment.row
        });
        continue;
      }
      if (account.in.length || account.openRefund) {
        // All of it came back: there is nothing left to take a discount off.
        if (positive(sub(account.paid, account.refunded))) ask('discount_with_refund');
        continue;
      }
      if (cmp(first.amount, account.owed) < 0 || account.credits.length || !invoice.date) continue;
      if (terms.onlyPart) {
        ask('discount_on_part');
        continue;
      }
      if (terms.notWhileOverdue) {
        const due = this.paymentDays(invoice);
        if (!due) {
          ask('discount_overdue_unknown');
          continue;
        }
        const { late, unknown } = this.overdueBefore(invoice, first.payment.date);
        if (!late && unknown) {
          ask('discount_overdue_unknown');
          continue;
        }
        if (late) {
          this.clear(
            'discount_not_while_overdue',
            { invoice: billName(invoice), other: billName(late) },
            [...evidence(), evidenceOf('invoice_date', late, late.date)],
            [first.payment.row]
          );
          continue;
        }
      }
      const from = discount.reading === invoice ? 'invoice' : discount.reading.doc;
      const { percent, days } = discount.terms;
      const key = [from, rateOf(invoice), percent, days].join('|');
      groups.set(key, [...(groups.get(key) ?? []), { invoice, account, discount }]);
    }
    if (this.lateDiscounts?.length) {
      const one = this.lateDiscounts[0];
      this.clear(
        'paid_too_late_for_discount',
        {
          invoice: billName(one.invoice),
          until: one.until,
          paid: one.paid,
          count: this.lateDiscounts.length
        },
        one.evidence,
        [one.row]
      );
    }
    for (const rows of groups.values()) {
      const calc = new Calculation();
      const { discount } = rows[0];
      const evidence = [evidenceOf('discount_terms', discount.reading, discount.terms)];
      const percent = calc.input(discount.terms.percent, 'discount_percent', { evidence: 0 });
      const parts = rows.map(({ invoice }) => {
        const at = evidence.push(evidenceOf('invoice_total', invoice, invoice.gross)) - 1;
        evidence.push(evidenceOf('invoice_date', invoice, invoice.date));
        let base = calc.input(
          invoice.gross.value,
          'invoice_total',
          { evidence: at },
          { invoice: billName(invoice) }
        );
        const already = this.part.get(invoice);
        if (already) {
          // Part of this invoice is claimed elsewhere: the discount is on the rest.
          const gross = cents(mul(already, add(1, div(invoice.vatRate?.value ?? 0, 100, 6))));
          base = calc.minus(
            base,
            calc.input(gross, 'claimed_elsewhere', { rule: 'other_claim' }),
            'discount_base'
          );
        }
        return calc.percent(base, percent, 'discount');
      });
      const gross = calc.sum(parts, 'claim_gross');
      const rate = rows[0].invoice.vatRate;
      const at = rate ? evidence.push(evidenceOf('vat_rate', rows[0].invoice, rate)) - 1 : null;
      const factor = calc.sum(
        [
          calc.input('100', 'hundred', { rule: 'percent' }),
          calc.input(rate?.value ?? '0', 'vat_rate', rate ? { evidence: at } : { rule: 'no_vat' })
        ],
        'gross_percent'
      );
      const net = calc.share(
        gross,
        calc.input('100', 'hundred', { rule: 'percent' }),
        factor,
        'claim_net'
      );
      const vat = calc.minus(gross, net, 'vat');
      this.finding('missed_discount', {
        calc,
        net: calc.value(net),
        vat: cents(calc.value(vat)),
        gross: calc.value(gross),
        worth: calc.value(net),
        evidence,
        payments: rows.map(r => r.account.out[0].payment),
        invoices: rows.map(r => r.invoice),
        agreement: this.agreementOf(rows[0].invoice),
        notes: ['discount_after_payment'],
        params: {
          percent: discount.terms.percent,
          days: discount.terms.days,
          rows: rows.map(r => ({
            invoice: billName(r.invoice),
            days: daysBetween(r.invoice.date.value, r.account.out[0].payment.date)
          }))
        }
      });
      this.out.findings.at(-1).strength = 'ask';
    }
  }

  paymentDays(invoice) {
    const day = invoice.date?.value ?? '';
    const holder = this.agreementOf(invoice)
      ?.agreed.filter(r => r.paymentDays && startOf(r) <= day)
      .at(-1);
    return holder?.paymentDays.value ?? null;
  }

  /**
   * Was an older invoice due and not paid on this day? Each one has the time of
   * the terms on its own date.
   *
   * @returns {{ late?: Object, unknown: boolean }} `unknown`: one was open and its terms are not known
   */
  overdueBefore(invoice, date) {
    const open = this.invoices.filter(other => {
      if (other === invoice || !other.date || other.date.value >= invoice.date.value) return false;
      const { out, credits } = this.accounts.get(other);
      if (!out.length && credits.length) return false;
      return (out[0]?.payment.date ?? '9999-12-31') >= date;
    });
    const isLate = other => {
      const days = this.paymentDays(other);
      return days && addDays(other.date.value, Number(days)) < date;
    };
    return { late: open.find(isLate), unknown: open.some(other => !this.paymentDays(other)) };
  }

  rebates() {
    for (const agreement of this.agreements) {
      const holders = agreement.agreed.filter(r => r.rebates?.length);
      if (!holders.length) continue;
      const mine = this.invoices.filter(i => this.agreementOf(i) === agreement && i.date);
      const years = [...new Set(mine.map(i => i.date.value.slice(0, 4)))].sort();
      for (const year of years) {
        // The year must be over in the data, and the terms must cover all of it.
        const holder = holders.filter(r => startOf(r) <= `${year}-01-01`).at(-1);
        const changed = holders.some(
          r => startOf(r) > `${year}-01-01` && startOf(r) <= `${year}-12-31`
        );
        if (!holder || changed || !(this.lastPayment > `${year}-12-31`)) continue;
        // The supplier still has time to credit it.
        const due = holder.rebates.find(r => /^\d\d-\d\d$/.test(r.dueBy ?? ''))?.dueBy;
        if (due && this.lastPayment <= `${Number(year) + 1}-${due}`) continue;
        const special = holder.rebates.find(r => r.basis);
        if (special) {
          this.question('rebate_on_part', { year, basis: special.basis }, [
            evidenceOf('rebate_terms', holder, special)
          ]);
          continue;
        }
        this.rebateYear(
          agreement,
          holder,
          year,
          mine.filter(i => i.date.value.startsWith(year))
        );
      }
    }
  }

  rebateYear(agreement, holder, year, invoices) {
    const evidence = [];
    const unread = invoices.find(i => !i.net);
    const counted = invoices.filter(i => i.net && !this.whole.has(i) && this.paidOf(i));
    if (unread || !counted.length) return;
    const calc = new Calculation();
    const nets = counted.map(invoice => {
      const at = evidence.push(evidenceOf('invoice_net', invoice, invoice.net)) - 1;
      return calc.input(
        invoice.net.value,
        'invoice_net',
        { evidence: at },
        { invoice: billName(invoice) }
      );
    });
    let turnover = calc.sum(nets, 'turnover', { year });
    const claimed = cents(add(...counted.map(i => this.part.get(i) ?? 0)));
    if (positive(claimed)) {
      turnover = calc.minus(
        turnover,
        calc.input(claimed, 'claimed_elsewhere', { rule: 'other_claim' }),
        'turnover_corrected',
        { year }
      );
    }
    const isRebate = credit => credit.rebateYear?.value !== undefined;
    const lowers = credit =>
      counted.some(i => this.accounts.get(i).credits.includes(credit)) ||
      // Goods credits for no invoice we have count for the year they were issued.
      (!this.invoices.some(i => this.accounts.get(i).credits.includes(credit)) &&
        this.agreementOf(credit) === agreement &&
        credit.date?.value.startsWith(year));
    for (const credit of this.creditNotes) {
      if (isRebate(credit) || !credit.net || !lowers(credit)) continue;
      const at = evidence.push(evidenceOf('credit_note', credit, credit.net)) - 1;
      turnover = calc.minus(
        turnover,
        calc.input(credit.net.value, 'credit_note', { evidence: at }),
        'turnover_corrected',
        { year }
      );
    }
    const reached = holder.rebates
      .filter(r => cmp(calc.value(turnover), r.threshold) >= 0)
      .sort((a, b) => cmp(a.threshold, b.threshold))
      .at(-1);
    if (!reached) {
      const lowest = [...holder.rebates].sort((a, b) => cmp(a.threshold, b.threshold))[0];
      this.clear(
        'rebate_not_reached',
        { year, turnover: cents(calc.value(turnover)), threshold: lowest.threshold },
        [evidenceOf('rebate_terms', holder, lowest)]
      );
      return;
    }
    const at = evidence.push(evidenceOf('rebate_terms', holder, reached)) - 1;
    let base = turnover;
    if (reached.onlyAbove === true) {
      base = calc.minus(
        turnover,
        calc.input(reached.threshold, 'rebate_threshold', { evidence: at }),
        'turnover_above'
      );
    }
    let net = calc.percent(
      base,
      calc.input(reached.percent, 'rebate_percent', { evidence: at }),
      'rebate'
    );
    const ofYear = this.creditNotes.filter(c => String(c.rebateYear?.value) === year && c.net);
    const single = this.agreements.length === 1;
    const paidBack = ofYear.filter(c => single || this.agreementOf(c) === agreement);
    const unclear = ofYear.find(c => !single && !this.agreementOf(c));
    if (unclear) {
      this.question('rebate_credit_unclear', { year, credit: billName(unclear) }, [
        evidenceOf('rebate_terms', holder, reached),
        evidenceOf('credit_note', unclear, unclear.net)
      ]);
      return;
    }
    if (paidBack.length) {
      for (const credit of paidBack) {
        const i = evidence.push(evidenceOf('credit_note', credit, credit.net)) - 1;
        net = calc.minus(
          net,
          calc.input(credit.net.value, 'rebate_received', { evidence: i }),
          'rebate_open'
        );
      }
      if (cmp(calc.value(net), '1.00') < 0) {
        this.clear('rebate_received', { year }, [
          evidenceOf('rebate_terms', holder, reached),
          evidenceOf('credit_note', paidBack[0], paidBack[0].net)
        ]);
        return;
      }
    }
    const amount = this.withVat(
      calc,
      net,
      counted.map(invoice => [null, invoice]),
      evidence
    );
    this.finding('missed_rebate', {
      calc,
      ...amount,
      evidence,
      payments: counted.flatMap(i => this.accounts.get(i).out.map(p => p.payment)),
      invoices: counted,
      agreement,
      params: {
        year,
        percent: reached.percent,
        threshold: reached.threshold,
        turnover: cents(calc.value(turnover))
      }
    });
  }
}

const otherArticle = (a, b) => Boolean(a.sku && b.sku) && numberKey(a.sku) !== numberKey(b.sku);
const sameArticle = (a, b) =>
  Boolean(a.sku && b.sku) ||
  itemKey(a.item) === itemKey(b.item) ||
  (a.agreedItems ?? []).some(name => (b.agreedItems ?? []).includes(name));

const rateOf = invoice => invoice.vatRate?.value ?? '0';

/** A second payment is for the same invoice when its text says so, or says the same as the first. */
function namesSame(payment, first, invoice) {
  const text = numberKey(payment.reference);
  if (text.length >= 3 && text === numberKey(first.reference)) return true;
  const tail = /\d+$/.exec(numberKey(invoice.number?.value))?.[0] ?? '';
  const groups = String(payment.reference ?? '').match(/\d{3,}/g) ?? [];
  return groups.some(group => tail === group || (group.length >= 4 && tail.endsWith(group)));
}

const startOf = reading => reading.effectiveFrom?.value ?? documentDate(reading);

/** One agreed price: a paper can hold several, by start and by quantity. */
const termKey = ({ reading, from, moreThan, minQuantity, price }) =>
  [reading.doc, from, moreThan ?? '', minQuantity ?? '', price].join('|');

const isFirstOfMonth = date => date.endsWith('-01');
const monthNumber = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
const monthsBetween = (from, to) => monthNumber(to) - monthNumber(from) + 1;

/** The same paper filed twice is one invoice. */
function sameDocumentOnce(readings) {
  const seen = new Map();
  return readings.filter(reading => {
    if (!reading.number) return true;
    const key = [
      numberKey(reading.number.value),
      reading.date?.value,
      reading.gross && cents(reading.gross.value)
    ].join('|');
    if (seen.has(key)) return false;
    seen.set(key, reading);
    return true;
  });
}

/** The days that can decide a price: the one the contract names, or every day we know. */
function priceDays(invoice, agreement) {
  const known = {
    order: invoice.orderDate?.value,
    delivery: invoice.period?.periodFrom ?? invoice.deliveryDate?.value,
    invoice: invoice.date?.value
  };
  const named = known[agreement.priceDate?.value];
  if (named) {
    const end = agreement.priceDate.value === 'delivery' ? invoice.period?.periodTo : null;
    return [...new Set([named, end ?? named])];
  }
  return [...new Set(Object.values(known).filter(Boolean))];
}

const supplyFact = invoice =>
  invoice.deliveryNote ?? invoice.period ?? invoice.deliveryDate ?? null;

/** @returns {'same' | 'different' | 'unknown'} */
function sameSupply(a, b) {
  if (a.deliveryNote && b.deliveryNote) {
    return numberKey(a.deliveryNote.value) === numberKey(b.deliveryNote.value)
      ? 'same'
      : 'different';
  }
  if (a.site && b.site && itemKey(a.site.value) !== itemKey(b.site.value)) return 'different';
  if (a.period && b.period) {
    return a.period.periodFrom === b.period.periodFrom && a.period.periodTo === b.period.periodTo
      ? 'same'
      : 'different';
  }
  if (
    a.orderNumber &&
    b.orderNumber &&
    numberKey(a.orderNumber.value) !== numberKey(b.orderNumber.value)
  )
    return 'different';
  if (a.deliveryDate && b.deliveryDate) {
    // The same goods on the same day can be two real deliveries: ask.
    return a.deliveryDate.value === b.deliveryDate.value ? 'unknown' : 'different';
  }
  return 'unknown';
}

const str = value => cents(dec(value ?? '0'));
