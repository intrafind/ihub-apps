// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A real entity model of about two kilobytes, for tests and walkthroughs that
 * must download nothing (#4437): an ONNX token classifier that looks each word
 * up in a table. It knows the names and streets below and nothing else; the
 * tokenizer, the runtime and the decoding are those of a real model.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const LABELS = ['O', 'B-PERSON', 'I-PERSON', 'B-ADDRESS', 'I-ADDRESS'];

/** Word → label. The first three are the tokenizer's own. */
const WORDS = {
  '[UNK]': 'O',
  '[CLS]': 'O',
  '[SEP]': 'O',
  Anna: 'B-PERSON',
  Berg: 'I-PERSON',
  Jörg: 'B-PERSON',
  Müller: 'I-PERSON',
  Hauptstraße: 'B-ADDRESS',
  Baker: 'I-ADDRESS',
  Street: 'I-ADDRESS',
  12: 'I-ADDRESS'
};
// Not `Object.keys(WORDS)`: a key that is a number comes first there.
const VOCABULARY = [...Object.keys(WORDS).filter(word => word !== '12'), '12'];

/** The settings of the model on Admin → Models (`entities`). */
export const TINY_ENTITY_SETTINGS = Object.freeze({
  kinds: { PERSON: 'name', ADDRESS: 'address' },
  languages: ['de', 'en'],
  minScore: 0.5,
  browser: true,
  licence: { model: 'Test fixture' }
});

/** Protocol buffer helpers, enough for a one-node ONNX model. */
function varint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}
const field = (number, type) => varint((number << 3) | type);
const int = (number, value) => [...field(number, 0), ...varint(value)];
const bytes = (number, content) => [...field(number, 2), ...varint(content.length), ...content];
const text = (number, value) => bytes(number, [...Buffer.from(value)]);

const INT64 = 7;
const FLOAT = 1;

/** An input or output; a dimension is a number or the name of a free one. */
function valueInfo(name, type, dimensions) {
  const shape = dimensions.flatMap(dimension =>
    bytes(1, typeof dimension === 'number' ? int(1, dimension) : text(2, dimension))
  );
  return [...text(1, name), ...bytes(2, bytes(1, [...int(1, type), ...bytes(2, shape)]))];
}

/** `logits = Gather(table, input_ids)`: one row of label scores per word. */
function onnxModel() {
  const table = Float32Array.from(
    VOCABULARY.flatMap(word => LABELS.map(label => (WORDS[word] === label ? 8 : 0)))
  );
  const initializer = [
    ...int(1, VOCABULARY.length),
    ...int(1, LABELS.length),
    ...int(2, FLOAT),
    ...text(8, 'table'),
    ...bytes(9, [...new Uint8Array(table.buffer)])
  ];
  const node = [
    ...text(1, 'table'),
    ...text(1, 'input_ids'),
    ...text(2, 'logits'),
    ...text(4, 'Gather')
  ];
  const graph = [
    ...bytes(1, node),
    ...text(2, 'tiny'),
    ...bytes(5, initializer),
    ...bytes(11, valueInfo('input_ids', INT64, ['batch', 'length'])),
    ...bytes(11, valueInfo('attention_mask', INT64, ['batch', 'length'])),
    ...bytes(12, valueInfo('logits', FLOAT, ['batch', 'length', LABELS.length]))
  ];
  return Buffer.from([...int(1, 8), ...bytes(7, graph), ...bytes(8, int(2, 13))]);
}

function tokenizer() {
  const special = ['[UNK]', '[CLS]', '[SEP]'];
  return {
    version: '1.0',
    truncation: null,
    padding: null,
    added_tokens: special.map((content, id) => ({
      id,
      content,
      single_word: false,
      lstrip: false,
      rstrip: false,
      normalized: false,
      special: true
    })),
    normalizer: {
      type: 'BertNormalizer',
      clean_text: true,
      handle_chinese_chars: true,
      strip_accents: false,
      lowercase: false
    },
    pre_tokenizer: { type: 'BertPreTokenizer' },
    post_processor: {
      type: 'TemplateProcessing',
      single: [
        { SpecialToken: { id: '[CLS]', type_id: 0 } },
        { Sequence: { id: 'A', type_id: 0 } },
        { SpecialToken: { id: '[SEP]', type_id: 0 } }
      ],
      pair: [],
      special_tokens: {
        '[CLS]': { id: '[CLS]', ids: [1], tokens: ['[CLS]'] },
        '[SEP]': { id: '[SEP]', ids: [2], tokens: ['[SEP]'] }
      }
    },
    decoder: { type: 'WordPiece', prefix: '##', cleanup: true },
    model: {
      type: 'WordPiece',
      unk_token: '[UNK]',
      continuing_subword_prefix: '##',
      max_input_chars_per_word: 100,
      vocab: Object.fromEntries(VOCABULARY.map((word, id) => [word, id]))
    }
  };
}

/** The files of the model by name. */
export function tinyEntityModelFiles() {
  return {
    'config.json': Buffer.from(
      JSON.stringify({ id2label: Object.fromEntries(LABELS.map((label, id) => [id, label])) })
    ),
    'tokenizer.json': Buffer.from(JSON.stringify(tokenizer())),
    'tokenizer_config.json': Buffer.from(
      JSON.stringify({ unk_token: '[UNK]', model_max_length: 128 })
    ),
    'model.onnx': onnxModel()
  };
}

/** Write the files to `dir`; returns the SHA-256 of each by name. */
export async function writeTinyEntityModel(dir) {
  await fs.mkdir(dir, { recursive: true });
  const hashes = {};
  for (const [name, content] of Object.entries(tinyEntityModelFiles())) {
    await fs.writeFile(path.join(dir, name), content);
    hashes[name] = createHash('sha256').update(content).digest('hex');
  }
  return hashes;
}
