// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A fake vLLM that writes down what iHub sends it: one JSON line per model call
 * with the exact request body and the answer it gave. It answers at once, so a
 * recording takes as long as iHub needs, not as long as a card would.
 *
 * Every answer is a different text of 90 to 190 words, so that the next request
 * of the same chat can be recognised by the answer it carries (`prepare.py`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { TOPICS, topicText } from '../lib/fixtures.mjs';

const CORPUS = TOPICS.map((topic, i) => topicText(topic, 400_000, 77 + i).split(/\s+/)).flat();

/** A slice of topic prose; the harness asks for "about 120 words". */
export function answerText(random = Math.random) {
  const words = 90 + Math.floor(random() * 101);
  const from = Math.floor(random() * (CORPUS.length - words));
  return CORPUS.slice(from, from + words).join(' ');
}

/**
 * @param {object} options
 * @param {string} options.file  JSONL file the requests are appended to
 * @param {string} options.modelName
 * @param {number} options.maxModelLen
 * @param {() => number} [options.random]  a seeded generator gives the same answers every time
 */
export function createRecorder({ file, modelName, maxModelLen, random = Math.random }) {
  const out = fs.createWriteStream(file, { flags: 'a' });
  let count = 0;
  const server = http.createServer((req, res) => {
    const json = value => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      const model = { id: modelName, object: 'model', max_model_len: maxModelLen };
      return json({ object: 'list', data: [model] });
    }
    if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
      res.writeHead(404);
      return res.end();
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const answer = answerText(random);
      count += 1;
      out.write(`${JSON.stringify({ t: Date.now(), body, answer })}\n`);
      const usage = { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 };
      const id = `chatcmpl-${crypto.randomUUID()}`;
      if (!body.stream) {
        const message = { role: 'assistant', content: answer };
        return json({ id, choices: [{ index: 0, message, finish_reason: 'stop' }], usage });
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = data => res.write(`data: ${JSON.stringify({ id, ...data })}\n\n`);
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: answer } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      send({ choices: [], usage });
      res.end('data: [DONE]\n\n');
    });
  });
  return {
    server,
    count: () => count,
    close: () => new Promise(resolve => server.close(() => out.end(resolve)))
  };
}
