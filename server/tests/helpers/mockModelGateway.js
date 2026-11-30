// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A mock of an iFinder Model Gateway for watermark detection tests: its
 * detection endpoint (`POST <prefix>/v1/gateway/detections/text`) and the shape
 * of its proxy URL (`<prefix>/v1/gateway/proxy/openai/v1/chat/completions`),
 * which is what a model's `url` holds when its chat goes through the gateway.
 * iHub derives the detection endpoint from that proxy URL, so any other path
 * answers 404 and a wrong derivation fails the test.
 *
 * A text registered through `markText` is `DETECTED` with that key file name
 * (`reported_by[].key_label`, the answer format since RAG-1190); everything else
 * is `NOT_DETECTED`. The strongest result names two reporters, the standalone
 * detector and the image, each with its own label, as the gateway does for a
 * check both report. Every request is recorded.
 *
 * Modes: `ok`, `short` (`UNCLEAR`, too few tokens), `detectorsDown` (`UNCLEAR`,
 * a detector did not answer), `unavailable` (`503`), `badContract`, `badJson`,
 * `oversize`, `slow` (never answers), `delayed` (answers as `ok` after
 * `delayMs`), `redirect` (to `redirectTo`), `401`.
 *
 * @example
 * const gateway = await startMockModelGateway({ apiKey: 'gateway-provider-key' });
 * gateway.markText('some text', 'key-2026-11');
 * // model.url = gateway.proxyUrl; iHub detects at gateway.url
 * await gateway.close();
 */
import http from 'node:http';
import crypto from 'node:crypto';

/**
 * @param {Object} [options]
 * @param {string} [options.apiKey] - The model's API key (the gateway provider's key):
 *   required as a bearer token on the detection endpoint when set
 * @param {string} [options.prefix] - A path before `/v1/gateway/` (a reverse proxy prefix)
 * @param {import('node:https').Server} [options.server] - An HTTPS server to serve on instead
 */
export async function startMockModelGateway({ apiKey, prefix = '', server: tlsServer } = {}) {
  const calls = [];
  const marked = new Map(); // text -> key label
  let mode = 'ok';
  let redirectTo = null;
  let delayMs = 0;
  const detectPath = `${prefix}/v1/gateway/detections/text`;

  const scheme = (verdict, result, reasons = []) => ({
    scheme: 'vllm',
    verdict,
    unclear_reasons: reasons,
    ...(result ? { strongest_result: result } : {}),
    evaluation: { correction: 'BONFERRONI', alpha: 0.001, min_scored_tokens: 50, tests: 2 },
    detectors: [{ name: 'gemma', type: 'IF_VLLM_DETECTOR', status: 'ANSWERED' }]
  });

  const handler = (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (mode === 'slow') return; // never answers; the client times out
      if (mode === 'redirect') {
        res.writeHead(307, { Location: redirectTo || '/elsewhere' });
        return res.end();
      }
      if (req.url !== detectPath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Not Found' }));
      }
      if ((apiKey && req.headers.authorization !== `Bearer ${apiKey}`) || mode === '401') {
        res.writeHead(401);
        return res.end('{}');
      }
      if (mode === 'unavailable') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'no detector answered' }));
      }
      if (mode === 'badContract') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ verdict: 'DETECTED' }));
      }
      if (mode === 'badJson') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('not json');
      }
      if (mode === 'oversize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ detection: null, pad: 'x'.repeat(100_000) }));
      }
      const text = body?.text ?? '';
      const words = text.split(/\s+/).filter(Boolean).length;
      const label = marked.get(text);
      const result = {
        reported_by: [
          { detector: 'gemma', key_label: label || 'key-2026-11' },
          { detector: 'gemma-image', key_label: 'current' }
        ],
        algorithm: 'gumbel',
        parameters: { context_width: 4, deduplicate_contexts: true, prf: 'philox' },
        p_value: label ? 2e-9 : 0.6,
        num_scored_tokens: Math.round(words * 1.3)
      };
      let schemes;
      if (mode === 'short') schemes = [scheme('UNCLEAR', result, ['TOO_FEW_SCORED_TOKENS'])];
      else if (mode === 'detectorsDown')
        schemes = [scheme('UNCLEAR', null, ['DETECTOR_UNAVAILABLE'])];
      else schemes = [scheme(label ? 'DETECTED' : 'NOT_DETECTED', result)];
      const answer = () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            detection: {
              verdict: schemes[0].verdict,
              alpha: 0.001,
              text_sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
              detected_at: '2026-11-23T10:00:00Z',
              gateway_version: '6.9.0',
              schemes
            }
          })
        );
      };
      if (mode === 'delayed') setTimeout(answer, delayMs);
      else answer();
    });
  };

  const server = tlsServer || http.createServer(handler);
  if (tlsServer) tlsServer.on('request', handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `${tlsServer ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
  return {
    origin: base,
    /** The detection endpoint iHub must derive from {@link proxyUrl}. */
    url: `${base}${detectPath}`,
    /** A model URL whose chat goes through this gateway. */
    proxyUrl: `${base}${prefix}/v1/gateway/proxy/openai/v1/chat/completions`,
    calls,
    markText(text, keyLabel) {
      marked.set(text, keyLabel);
    },
    /** Forget every marked text (between tests). */
    clearMarks() {
      marked.clear();
    },
    setMode(next, options = {}) {
      mode = next;
      if (options.redirectTo) redirectTo = options.redirectTo;
      if (options.delayMs) delayMs = options.delayMs;
    },
    close: () => new Promise(resolve => server.close(resolve))
  };
}
