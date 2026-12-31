// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A reverse proxy whose connections to the server a test can cut.
 *
 * The end-to-end stacks reach the API through Vite's proxy, which keeps the
 * browser's side of a stream open when the server behind it dies. A real reverse
 * proxy closes it. This one stands in front of the stack and does: every open
 * `/api` connection breaks in the middle, and new ones are refused (or answered
 * with a proxy's 503) until {@link CutProxy.restore}. Everything else (the page,
 * Vite's own socket) passes.
 */

import http from 'node:http';
import net from 'node:net';

/**
 * @typedef {Object} CutProxy
 * @property {string} origin - Where the browser reaches the stack through it
 * @property {(options?: {status?: number}) => void} cut - The server is gone; `status`:
 *   what new requests are answered with, instead of being refused
 * @property {() => void} restore - The server is back
 * @property {() => Promise<void>} close
 */

/**
 * @param {string} target - The origin of the stack, e.g. `http://localhost:5187`
 * @returns {Promise<CutProxy>}
 */
export async function startCutProxy(target) {
  const { hostname, port } = new URL(target);
  /** Browser-side sockets with an open `/api` request. */
  const open = new Set();
  const sockets = new Set();
  let down = null;

  const server = http.createServer((req, res) => {
    const api = req.url.startsWith('/api/');
    if (api && down) {
      if (!down.status) return req.socket.destroy();
      res.writeHead(down.status, { 'Content-Type': 'text/html' });
      return res.end('<html><body>Service Unavailable</body></html>');
    }
    if (api) {
      open.add(req.socket);
      res.on('close', () => open.delete(req.socket));
    }
    const upstream = http.request(
      { host: hostname, port, method: req.method, path: req.url, headers: req.headers },
      answer => {
        res.writeHead(answer.statusCode, answer.headers);
        // Send the headers of a stream before its first frame.
        res.flushHeaders();
        answer.pipe(res);
      }
    );
    upstream.on('error', () => req.socket.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
    return undefined;
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  // Vite's own socket stays: losing it makes the development page reload.
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(Number(port), hostname, () => {
      const headers = Object.entries(req.headers).map(([name, value]) => `${name}: ${value}`);
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  await new Promise(resolve => server.listen(0, hostname, resolve));
  return {
    origin: `http://${hostname}:${server.address().port}`,
    cut({ status = null } = {}) {
      down = { status };
      for (const socket of open) socket.destroy();
      open.clear();
    },
    restore() {
      down = null;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    }
  };
}
