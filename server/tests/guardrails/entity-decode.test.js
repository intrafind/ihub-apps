// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * From an entity model's tokens and labels to passages of the text (#4433
 * slice 3): tokens are found in the text for WordPiece, SentencePiece and
 * uncased tokenizers; a word takes its first token's label; `B-`/`I-` join
 * words into one passage; punctuation after a word stays out; types with no
 * iHub kind are dropped. Also the NER service client: long texts go in
 * pieces cut at a sentence end, the `/pooling` path is added once, and
 * offsets move back to the whole text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { modelVersion } from '../../services/guardrails/detectors/entities/modelInfo.js';
import {
  alignTokens,
  continuationFlags,
  isContinuation,
  markerStyle
} from '../../../shared/guardrails/entities/align.js';
import {
  bestLabel,
  decodeEntities,
  joinSameKind,
  parseLabel
} from '../../../shared/guardrails/entities/decode.js';
import {
  analyzeUrl,
  detectWithService,
  pieces,
  poolingUrl
} from '../../services/guardrails/detectors/entities/nerService.js';

describe('alignTokens', () => {
  it('finds WordPiece tokens, word pieces included', () => {
    const text = 'Frau Müller wohnt in Köln.';
    const tokens = ['Frau', 'M', '##ü', '##ller', 'wohnt', 'in', 'K', '##ö', '##ln', '.'];
    const ranges = alignTokens(text, tokens);
    assert.deepEqual(
      ranges.map(({ start, end }) => text.slice(start, end)),
      ['Frau', 'M', 'ü', 'ller', 'wohnt', 'in', 'K', 'ö', 'ln', '.']
    );
  });

  it('finds lowercased tokens without accents of an uncased tokenizer', () => {
    const text = 'Frau Müller';
    const ranges = alignTokens(text, ['frau', 'muller']);
    assert.deepEqual(ranges, [
      { start: 0, end: 4 },
      { start: 5, end: 11 }
    ]);
  });

  it('finds SentencePiece tokens and places an unknown token up to the next space', () => {
    const text = 'Herr 🦄X Weber';
    const ranges = alignTokens(text, ['▁Herr', '[UNK]', '▁We', 'ber']);
    assert.deepEqual(
      ranges.map(({ start, end }) => text.slice(start, end)),
      ['Herr', '🦄X', 'We', 'ber']
    );
  });

  it('gives a token it cannot place no characters and goes on', () => {
    const text = 'Anna Berg';
    const ranges = alignTokens(text, ['▁Anna', '▁zzz', '▁Berg']);
    assert.deepEqual(ranges[1], { start: 5, end: 5 });
    assert.equal(text.slice(ranges[2].start, ranges[2].end), 'Berg');
  });

  it('starts a word after opening punctuation and skips lone markers', () => {
    // "(Berlin) „Max Müller“" in SentencePiece pieces.
    const tokens = ['▁(', 'Berlin', ')', '▁„', 'Max', '▁Mül', 'ler', '“', '▁', 'X'];
    assert.deepEqual(continuationFlags(tokens, 'sentencepiece'), [
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
      null,
      false
    ]);
  });

  it('reads byte-level punctuation as characters', () => {
    // “Anna” Müller, schon: the quotes are byte characters of a GPT-2 style tokenizer.
    const tokens = ['âĢľ', 'Anna', 'âĢĿ', 'ĠMÃ¼ller', ',', 'Ġsch', 'on'];
    assert.deepEqual(continuationFlags(tokens, 'bytelevel'), [
      false,
      false,
      false,
      false,
      false,
      false,
      true
    ]);
  });

  it('tells word starts from continuations, punctuation never continues', () => {
    assert.equal(isContinuation('##ller', 'wordpiece'), true);
    assert.equal(isContinuation('Müller', 'wordpiece'), false);
    assert.equal(isContinuation('ber', 'sentencepiece'), true);
    assert.equal(isContinuation('▁Weber', 'sentencepiece'), false);
    assert.equal(isContinuation(',', 'sentencepiece'), false);
    assert.equal(markerStyle({ model: { type: 'WordPiece' } }), 'wordpiece');
    assert.equal(markerStyle({ model: { type: 'Unigram' } }), 'sentencepiece');
    assert.equal(
      markerStyle({ model: { type: 'BPE' }, pre_tokenizer: { type: 'ByteLevel' } }),
      'bytelevel'
    );
  });
});

describe('alignTokens: expanded characters and byte-level tokens', () => {
  it('gives each piece of a character that folds into two the whole character', () => {
    assert.deepEqual(alignTokens('ﬁ x', ['f', '##i', 'x'], { style: 'wordpiece' }), [
      { start: 0, end: 1 },
      { start: 0, end: 1 },
      { start: 2, end: 3 }
    ]);
  });

  it('finds byte-level tokens by their bytes, also a character split across two', () => {
    // GPT-2 byte table: "Ġ" is a space, "Ã" and "¼" are the two bytes of "ü".
    const ranges = alignTokens('Herr Müller', ['Herr', 'ĠM', 'Ã', '¼', 'ller'], {
      style: 'bytelevel'
    });
    assert.deepEqual(ranges, [
      { start: 0, end: 4 },
      { start: 5, end: 6 },
      { start: 6, end: 7 },
      { start: 6, end: 7 },
      { start: 7, end: 11 }
    ]);
  });
});

describe('joinSameKind', () => {
  it('keeps the larger end when a span lies inside the one before', () => {
    const joined = joinSameKind([
      { start: 0, end: 10, kind: 'name', score: 0.9 },
      { start: 2, end: 5, kind: 'name', score: 0.7 }
    ]);
    assert.equal(joined.length, 1);
    assert.equal(joined[0].end, 10);
  });

  it('joins across a space, never across other characters', () => {
    const text = 'Anna Ben/Carl';
    const joined = joinSameKind(
      [
        { start: 0, end: 4, kind: 'name', score: 0.9 },
        { start: 5, end: 8, kind: 'name', score: 0.9 },
        { start: 9, end: 13, kind: 'name', score: 0.9 }
      ],
      text
    );
    assert.deepEqual(
      joined.map(span => text.slice(span.start, span.end)),
      ['Anna Ben', 'Carl']
    );
  });
});

describe('decodeEntities', () => {
  const kinds = { PER: 'name', ORG: 'organisation' };
  const token = (start, end, label, continuation = false, score = 0.9) => ({
    start,
    end,
    label,
    score,
    continuation
  });

  it('joins B- and I- words into one passage, a word takes its first token label', () => {
    // "Anna Maria Berg, Acme"
    const spans = decodeEntities(
      [
        token(0, 4, 'B-PER'),
        token(5, 10, 'I-PER'),
        token(11, 13, 'I-PER'),
        token(13, 15, 'O', true),
        token(15, 16, 'O'),
        token(17, 21, 'B-ORG')
      ],
      kinds
    );
    assert.deepEqual(
      spans.map(({ start, end, kind }) => ({ start, end, kind })),
      [
        { start: 0, end: 15, kind: 'name' },
        { start: 17, end: 21, kind: 'organisation' }
      ]
    );
  });

  it('drops types without a kind and passages below the score', () => {
    const spans = decodeEntities([token(0, 6, 'B-LOC'), token(7, 11, 'B-PER', false, 0.3)], kinds, {
      minScore: 0.5
    });
    assert.deepEqual(spans, []);
  });

  it('reads labels with and without a position', () => {
    assert.deepEqual(parseLabel('O'), { position: null, type: null });
    assert.deepEqual(parseLabel('B-PER'), { position: 'B', type: 'PER' });
    assert.deepEqual(parseLabel('I-street_address'), { position: 'I', type: 'street_address' });
    assert.deepEqual(parseLabel('PERSON'), { position: 'I', type: 'PERSON' });
    const { index, score } = bestLabel([0, 2, 0], 0, 3);
    assert.equal(index, 1);
    assert.ok(score > 0.7 && score < 0.8);
  });
});

describe('modelVersion', () => {
  it('changes when any file the runner reads changes, tokenizer_config.json too', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'entity-model-'));
    try {
      for (const name of [
        'labels.json',
        'config.json',
        'tokenizer.json',
        'tokenizer_config.json'
      ]) {
        await fs.writeFile(path.join(dir, name), '{}');
      }
      const before = await modelVersion(dir);
      assert.equal(await modelVersion(dir), before);
      await fs.writeFile(path.join(dir, 'tokenizer_config.json'), '{"model_max_length":256}');
      assert.notEqual(await modelVersion(dir), before);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('NER service client', () => {
  it('adds the /pooling path once and cuts long texts at a sentence end', () => {
    assert.equal(poolingUrl('http://ner:8000'), 'http://ner:8000/pooling');
    assert.equal(poolingUrl('http://ner:8000/v1/'), 'http://ner:8000/v1/pooling');
    assert.equal(poolingUrl('http://ner:8000/pooling'), 'http://ner:8000/pooling');
    const text = `${'a'.repeat(150)}. ${'b'.repeat(100)} ${'c'.repeat(100)}`;
    const parts = pieces(text, 200);
    assert.equal(parts.map(part => part.text).join(''), text);
    assert.ok(parts.every(part => part.text.length <= 200));
    assert.equal(parts[0].text, `${'a'.repeat(150)}.`);
  });

  it('moves offsets back to the whole text and keeps only mapped types', async () => {
    const texts = [];
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const { data } = JSON.parse(body);
        texts.push(data.text);
        const at = data.text.indexOf('Anna Berg');
        const entities =
          at >= 0
            ? [
                { entity: 'PER', score: 0.98, start: at, end: at + 9 },
                { entity: 'LOC', score: 0.9, start: 0, end: 1 },
                { entity: 'PER', score: 0.9, start: -1, end: 400 }
              ]
            : [];
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { entities } }));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const text = `${'x'.repeat(250)}. Dann kam Anna Berg.`;
      const info = {
        kinds: { PER: 'name' },
        service: { url: `http://127.0.0.1:${service.address().port}`, model: 'm', maxChars: 200 }
      };
      const found = await detectWithService(info, text);
      assert.equal(texts.length, 2);
      assert.deepEqual(found, [
        {
          start: text.indexOf('Anna Berg'),
          end: text.indexOf('Anna Berg') + 9,
          kind: 'name',
          score: 0.98
        }
      ]);
    } finally {
      service.close();
    }
  });

  it('asks a Presidio analyzer at /analyze in each language, for the mapped types only', async () => {
    assert.equal(analyzeUrl('http://pii:3000'), 'http://pii:3000/analyze');
    assert.equal(analyzeUrl('http://pii:3000/analyze/'), 'http://pii:3000/analyze');
    const requests = [];
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const request = JSON.parse(body);
        requests.push({ path: req.url, ...request, text: undefined });
        // Python counts the emoji as one character.
        const chars = [...request.text];
        const at = chars.indexOf('A');
        const found =
          request.language === 'de'
            ? [
                { entity_type: 'PERSON', start: at, end: at + 9, score: 0.85 },
                { entity_type: 'DE_PLZ', start: 0, end: 2, score: 0.9 }
              ]
            : [{ entity_type: 'PERSON', start: at, end: at + 4, score: 0.6 }];
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(found));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const text = 'Hi 😀 Anna Berg kam.';
      const info = {
        kinds: { PERSON: 'name' },
        languages: ['de', 'en'],
        minScore: 0.5,
        service: { protocol: 'presidio', url: `http://127.0.0.1:${service.address().port}` }
      };
      const found = await detectWithService(info, text);
      assert.deepEqual(
        requests.map(({ path, language, entities, score_threshold: threshold }) => ({
          path,
          language,
          entities,
          threshold
        })),
        [
          { path: '/analyze', language: 'de', entities: ['PERSON'], threshold: 0.5 },
          { path: '/analyze', language: 'en', entities: ['PERSON'], threshold: 0.5 }
        ]
      );
      // Both languages found the name; the passages join into one.
      assert.equal(found.length, 1);
      assert.equal(text.slice(found[0].start, found[0].end), 'Anna Berg');
      assert.equal(found[0].kind, 'name');
    } finally {
      service.close();
    }
  });

  it('keeps one name when languages disagree on the kind, and asks at most three', async () => {
    const languages = [];
    const answers = { en: 'PERSON', de: 'LOCATION', fr: 'PERSON', es: 'PERSON' };
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const { language } = JSON.parse(body);
        languages.push(language);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify([{ entity_type: answers[language], start: 0, end: 6, score: 0.9 }]));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const info = {
        kinds: { PERSON: 'name', LOCATION: 'address' },
        languages: ['en', 'de', 'fr', 'es'],
        service: { protocol: 'presidio', url: `http://127.0.0.1:${service.address().port}` }
      };
      const found = await detectWithService(info, 'Jordan kam.');
      assert.deepEqual(languages, ['en', 'de', 'fr']);
      assert.deepEqual(found.map(span => span.kind).sort(), ['address', 'name']);
    } finally {
      service.close();
    }
  });

  it('keeps every name when languages answer them in reverse text order', async () => {
    const answers = {
      en: [{ entity_type: 'PERSON', start: 10, end: 13, score: 0.9 }],
      de: [{ entity_type: 'PERSON', start: 0, end: 5, score: 0.9 }]
    };
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(answers[JSON.parse(body).language]));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const text = 'Alice met Bob';
      const info = {
        kinds: { PERSON: 'name' },
        languages: ['en', 'de'],
        service: { protocol: 'presidio', url: `http://127.0.0.1:${service.address().port}` }
      };
      const found = await detectWithService(info, text);
      assert.deepEqual(
        found.map(span => text.slice(span.start, span.end)),
        ['Alice', 'Bob']
      );
    } finally {
      service.close();
    }
  });

  it('refuses an analyzer answer that is not a list', async () => {
    const service = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'nope' }));
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const info = {
        kinds: { PERSON: 'name' },
        service: { protocol: 'presidio', url: `http://127.0.0.1:${service.address().port}` }
      };
      await assert.rejects(detectWithService(info, 'Anna Berg'), { code: 'SERVICE_INVALID' });
    } finally {
      service.close();
    }
  });

  it('never cuts a piece between the two halves of an emoji', () => {
    const text = `${'a'.repeat(199)}😀${'b'.repeat(50)}`;
    const parts = pieces(text, 200);
    assert.equal(parts.map(part => part.text).join(''), text);
    assert.equal(parts[0].text.length, 199);
    assert.ok(parts[1].text.startsWith('😀'));
  });

  it('reads the service offsets as code points, so an emoji before a name does not shift it', async () => {
    const service = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        const { data } = JSON.parse(body);
        // Python counts the emoji as one character.
        const at = [...data.text].join('|').split('|').indexOf('A');
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            data: { entities: [{ entity: 'PER', score: 0.9, start: at, end: at + 9 }] }
          })
        );
      });
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const text = 'Hi 😀 Anna Berg kam.';
      const info = {
        kinds: { PER: 'name', constructor: 'name' },
        service: { url: `http://127.0.0.1:${service.address().port}`, model: 'm' }
      };
      const [found] = await detectWithService(info, text);
      assert.equal(text.slice(found.start, found.end), 'Anna Berg');
    } finally {
      service.close();
    }
  });

  it('ignores a label that names an Object member', () => {
    const spans = decodeEntities(
      [{ start: 0, end: 4, label: 'B-toString', score: 0.9, continuation: false }],
      { PER: 'name' }
    );
    assert.deepEqual(spans, []);
  });

  it('fails on an answer that is not the contract', async () => {
    const service = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => res.end('{"choices": []}'));
    });
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    try {
      const info = {
        kinds: { PER: 'name' },
        service: { url: `http://127.0.0.1:${service.address().port}`, model: 'm' }
      };
      await assert.rejects(detectWithService(info, 'Anna'), { code: 'SERVICE_INVALID' });
    } finally {
      service.close();
    }
  });
});
