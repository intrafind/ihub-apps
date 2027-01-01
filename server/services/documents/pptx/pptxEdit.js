// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { parseStructured } from '../documentToolHelpers.js';
import { applySettings, applyTextEditsToStrings, textEditsOf } from '../editableSource.js';
import { GeneratedFileError } from '../generatedFiles.js';

/**
 * Slide operations of `edit_pptx` and `edit_web_slides`: replace, update, insert, delete and move
 * slides of a deck's stored `slides`, without the model writing the others
 * again. Slide numbers are 1-based and refer to the deck as the operations
 * before them left it.
 *
 * @module services/documents/pptx/pptxEdit
 */

/** Most slide operations one call may carry. */
export const MAX_SLIDE_CHANGES = 60;

/** Most slides a deck may have (as `create_pptx`). */
const MAX_SLIDES = 60;

const OPS = ['replace', 'update', 'insert', 'delete', 'move'];

function invalid(message) {
  return new GeneratedFileError(message, 'invalid');
}

/** A slide object from an operation. */
function slideOf(given, where) {
  const value = parseStructured(given, where, 'a slide object');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${where} must be a slide object, written as when the deck was created.`);
  }
  return value;
}

/** A 1-based position that exists in `slides` (or, with `allowEnd`, one past the end). */
function positionOf(value, slides, where, { allowZero = false } = {}) {
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(value) || value < min || value > slides.length) {
    throw invalid(
      `${where} must be a slide number from ${min} to ${slides.length} (the deck has ${slides.length} slide${slides.length === 1 ? '' : 's'} at this point).`
    );
  }
  return value;
}

/** What each slide operation does to the deck (changed in place). */
const SLIDE_OPS = {
  replace(deck, change, where) {
    const at = positionOf(change.slide, deck, `${where}.slide`);
    deck[at - 1] = slideOf(change.with, `${where}.with`);
  },
  update(deck, change, where) {
    const at = positionOf(change.slide, deck, `${where}.slide`);
    const next = { ...deck[at - 1] };
    for (const [key, field] of Object.entries(slideOf(change.set, `${where}.set`))) {
      if (field === null) delete next[key];
      else next[key] = field;
    }
    deck[at - 1] = next;
  },
  insert(deck, change, where) {
    const after = positionOf(change.after ?? deck.length, deck, `${where}.after`, {
      allowZero: true
    });
    if (deck.length >= MAX_SLIDES) throw invalid(`A deck has at most ${MAX_SLIDES} slides.`);
    deck.splice(after, 0, slideOf(change.with ?? change.slide, `${where}.with`));
  },
  delete(deck, change, where) {
    const at = positionOf(change.slide, deck, `${where}.slide`);
    if (deck.length === 1) throw invalid('A deck keeps at least one slide.');
    deck.splice(at - 1, 1);
  },
  move(deck, change, where) {
    const from = positionOf(change.slide, deck, `${where}.slide`);
    const to = positionOf(change.to, deck, `${where}.to`);
    const [moved] = deck.splice(from - 1, 1);
    deck.splice(to - 1, 0, moved);
  }
};

/**
 * Apply slide operations to a deck's slides, all or none.
 *
 * @param {Array<Object>} slides - The stored slides; not changed.
 * @param {unknown} value - `changes`, as a list or its JSON.
 * @returns {Array<Object>} The changed copy.
 */
export function applySlideChanges(slides, value) {
  const changes = parseStructured(value, 'changes', 'a list of slide operations');
  if (changes === undefined) return slides;
  if (!Array.isArray(changes)) throw invalid('"changes" must be a list of slide operations.');
  if (changes.length > MAX_SLIDE_CHANGES) {
    throw invalid(`One call can carry at most ${MAX_SLIDE_CHANGES} slide operations.`);
  }
  const deck = structuredClone(slides);
  changes.forEach((change, index) => {
    const where = `changes[${index}]`;
    // Checked against the list first: an object lookup alone would also find `constructor`.
    const apply = OPS.includes(change?.op) ? SLIDE_OPS[change.op] : null;
    if (!apply) throw invalid(`${where}.op must be one of: ${OPS.join(', ')}.`);
    apply(deck, change, where);
  });
  return deck;
}

/**
 * The changed arguments of a deck: slide operations, then text replacements in the
 * slides, and new settings, all or none.
 *
 * @param {Object} params - The edit call: `filename`, `changes`, `edits`, `set`.
 * @param {Object} options
 * @param {string} options.tool - The tool that made the deck, for messages.
 * @param {string[]} options.settings - What `set` may change.
 * @param {() => Promise<{ name: string, args: Object }>} options.load - Reads the stored deck.
 * @returns {Promise<{ name: string, args: Object, edited: number }>} `edited` counts the changes.
 */
export async function changedDeck(params, { tool, settings, load }) {
  const edits = textEditsOf(params.edits, {
    required: false,
    rewriteHint: `use "changes" or create the deck again with ${tool}`
  });
  if (params.changes === undefined && !edits.length && params.set === undefined) {
    throw invalid(
      'Give "changes" (slide operations), "edits" (text replacements), "set" (settings), or a combination.'
    );
  }
  const { name, args } = await load();
  const next = applySettings(args, params.set, settings);
  const current = parseStructured(args.slides, 'slides', 'a JSON array') || [];
  let slides = applySlideChanges(current, params.changes);
  if (edits.length) {
    slides = applyTextEditsToStrings(slides, edits, {
      readHint: 'read the deck with chat_artifacts_read, which returns its slides as JSON'
    });
  }
  next.slides = slides;
  if (JSON.stringify(next) === JSON.stringify({ ...args, slides: current })) {
    throw invalid('The changes change nothing.');
  }
  const operations = parseStructured(params.changes, 'changes', 'a list') || [];
  return { name, args: next, edited: operations.length + edits.length + (params.set ? 1 : 0) };
}
