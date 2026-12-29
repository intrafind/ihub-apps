// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the money finder asks a model for, in the form a workflow step takes:
 * the guides of `readingGuide.js` and `match.js` with the few lines a step
 * needs, and the shape of each answer.
 *
 * The shapes ask for little: code checks every value later. A new field of a
 * guide is added here too, because some providers drop what a shape does not
 * name (`readingSchema.test.js` compares them).
 *
 * The shipped workflow `money-finder` holds a copy of all of it, because an
 * admin reads and changes a workflow as one file. A test compares the two.
 *
 * @module shared/moneyFinder/readingSchema
 */
import { INVESTIGATE_GUIDE, REVIEW_GUIDE } from './investigate.js';
import { MATCH_GUIDE } from './match.js';
import { AGREEMENT_GUIDE, BILLING_GUIDE } from './readingGuide.js';

/** The kind a reader gives a paper the search found by mistake. */
export const OTHER_KIND = 'other';

const BUYER = 'The buyer is {{company}}. It is never the supplier.';

export const AGREEMENT_INSTRUCTIONS = `${AGREEMENT_GUIDE}

${BUYER}
The search can find other papers too. When the document is none of the four kinds, for example an invoice, an offer or a delivery note, return only { "kind": "other" }.`;

export const BILLING_INSTRUCTIONS = `${BILLING_GUIDE}

${BUYER}
The search can find other papers too. When the document is neither an invoice nor a credit note, for example a contract, a reminder or an order, return only { "kind": "other" }.`;

export const MATCH_INSTRUCTIONS = `${MATCH_GUIDE}

Leave a field out instead of writing null.`;

export const INVESTIGATE_INSTRUCTIONS = `${INVESTIGATE_GUIDE}

${BUYER}
Leave a field out instead of writing null.`;

export const REVIEW_INSTRUCTIONS = `${REVIEW_GUIDE}

${BUYER}
Leave a field out instead of writing null.`;

const text = { type: 'string' };
const place = { quote: text, page: { type: 'integer' } };
const fact = (value = text) => ({
  type: 'object',
  properties: { value, ...place },
  required: ['value', 'quote']
});
const yesNo = fact({ type: 'boolean' });
const group = (names, required = []) => ({
  type: 'object',
  properties: { ...Object.fromEntries(names.map(name => [name, text])), ...place },
  required: [...required, 'quote']
});
const list = items => ({ type: 'array', items });

const yes = { type: 'boolean' };
const number = { type: 'integer' };

const CASH_DISCOUNT = {
  type: 'object',
  properties: {
    percent: text,
    days: text,
    from: { type: 'string', enum: ['invoice', 'delivery'] },
    onlyPart: yes,
    notWhileOverdue: yes,
    ...place
  },
  required: ['percent', 'days', 'quote']
};

export const AGREEMENT_SCHEMA = {
  type: 'object',
  properties: {
    kind: {
      type: 'string',
      enum: ['contract', 'amendment', 'price_list', 'termination', OTHER_KIND]
    },
    supplier: fact(),
    supplierVatId: fact(),
    contractNumber: fact(),
    contractDate: fact(),
    scope: fact(),
    date: fact(),
    effectiveFrom: fact(),
    endDate: fact(),
    renews: yesNo,
    terminatedFor: fact(),
    extendedTo: fact(),
    terminationWithdrawn: yesNo,
    agreed: yesNo,
    priceDate: fact({ type: 'string', enum: ['order', 'delivery', 'invoice'] }),
    replacesEarlierPrices: yesNo,
    paymentDays: fact(),
    priceCap: group(['percent'], ['percent']),
    prices: list(
      group(
        [
          'item',
          'sku',
          'unit',
          'price',
          'per',
          'currency',
          'minQuantity',
          'moreThan',
          'from',
          'to'
        ],
        ['item', 'price']
      )
    ),
    cashDiscount: CASH_DISCOUNT,
    rebates: list({
      type: 'object',
      properties: {
        percent: text,
        threshold: text,
        period: { type: 'string', enum: ['calendar_year'] },
        onlyAbove: yes,
        basis: text,
        dueBy: text,
        ...place
      },
      required: ['percent', 'threshold', 'period', 'quote']
    }),
    indexClause: {
      type: 'object',
      properties: {
        index: text,
        item: text,
        baseValue: text,
        baseMonth: text,
        thresholdPercent: text,
        sharePercent: text,
        direction: { type: 'string', enum: ['both', 'up', 'down'] },
        trigger: { type: 'string', enum: ['automatic', 'on_request', 'negotiation'] },
        compare: { type: 'string', enum: ['base', 'last_change', 'year_before'] },
        reviews: list({
          type: 'object',
          properties: { adjustMonth: number, referenceMonth: number },
          required: ['adjustMonth', 'referenceMonth']
        }),
        firstReview: text,
        ...place
      },
      required: ['index', 'quote']
    }
  },
  required: ['kind']
};

export const BILLING_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['invoice', 'credit_note', OTHER_KIND] },
    supplier: fact(),
    supplierVatId: fact(),
    number: fact(),
    date: fact(),
    contractNumber: fact(),
    site: fact(),
    orderNumber: fact(),
    orderDate: fact(),
    deliveryDate: fact(),
    deliveryNote: fact(),
    period: group(['periodFrom', 'periodTo'], ['periodFrom', 'periodTo']),
    lines: list(
      group(
        [
          'item',
          'sku',
          'quantity',
          'times',
          'unit',
          'price',
          'currency',
          'per',
          'net',
          'deliveryNote'
        ],
        ['item']
      )
    ),
    net: fact(),
    vatRate: fact(),
    vat: fact(),
    gross: fact(),
    cashDiscount: CASH_DISCOUNT,
    replaces: fact(),
    creditFor: fact(),
    rebateYear: fact()
  },
  required: ['kind']
};

export const MATCH_SCHEMA = {
  type: 'object',
  properties: {
    papers: list({
      type: 'object',
      properties: { doc: text, contract: text },
      required: ['doc']
    }),
    bills: list({
      type: 'object',
      properties: {
        key: text,
        contract: text,
        scopes: list(text),
        items: list({
          type: 'object',
          properties: { invoiceItem: text, agreedItems: list(text), scopes: list(text) },
          required: ['invoiceItem', 'agreedItems']
        })
      },
      required: ['key']
    })
  },
  required: ['papers', 'bills']
};
