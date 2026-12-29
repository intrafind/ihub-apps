// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A tiny MCP App server for the end-to-end suites: one tool with an interactive
 * view, so a chat can show an MCP App without a public server (draw.io's) or a
 * network.
 *
 * - The tool `draw_flow` declares the view `ui://e2e-diagrams/flow.html`
 *   (`_meta.ui.resourceUri`) and answers with the boxes of a small flow.
 * - The view draws those boxes. When the host offers `downloadFile`, its
 *   **Export** button hands the diagram to the host as a draw.io file
 *   (`ui/download-file`), the way draw.io's own view does.
 *
 * A second server at `/mcp-tickets` has one tool without a view, `create_ticket`,
 * which changes something: a journey installs it to show an approval. It keeps nothing.
 *
 * `startMcpAppStub(port)` serves it at `http://127.0.0.1:<port>/mcp` on both
 * protocol eras, with the SDK the server uses (resolved from `server/`).
 */

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server');
const requireFromServer = createRequire(path.join(serverDir, 'package.json'));
const importFromServer = name => import(pathToFileURL(requireFromServer.resolve(name)).href);

/** The installation id the e2e contents give this server. */
export const MCP_APP_STUB_ID = 'e2e-diagrams';
export const MCP_APP_STUB_VIEW = 'ui://e2e-diagrams/flow.html';

const FLOW = ['Order placed', 'Payment', 'Shipping', 'Delivered'];

const DRAWIO_XML = `<mxfile><diagram name="Order flow" id="flow"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${FLOW.map(
  (label, index) =>
    `<mxCell id="n${index}" value="${label}" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="${40 + index * 160}" y="40" width="120" height="60" as="geometry"/></mxCell>`
).join('')}</root></mxGraphModel></diagram></mxfile>`;

/** The view: MCP Apps over postMessage, no SDK, nothing loaded from elsewhere. */
const VIEW_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  body { font: 14px system-ui, sans-serif; margin: 0; padding: 16px; color: #1f2937; }
  .flow { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .box { border: 2px solid #f08705; border-radius: 8px; padding: 14px 18px; background: #fff7ed; }
  .arrow { color: #9ca3af; font-size: 20px; }
  .bar { margin-top: 16px; display: flex; gap: 8px; }
  button { font: inherit; border: 1px solid #d1d5db; border-radius: 6px; background: #fff; padding: 6px 12px; cursor: pointer; }
</style></head><body>
<div class="flow" id="flow"></div>
<div class="bar"><button id="export" hidden>Export .drawio</button><span id="status"></span></div>
<script>
  var nextId = 1, pending = {}, xml = ${JSON.stringify(DRAWIO_XML)};
  function request(method, params) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params || {} }, '*');
    });
  }
  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: '2.0', method: method, params: params || {} }, '*');
  }
  function draw(boxes) {
    var flow = document.getElementById('flow');
    flow.textContent = '';
    boxes.forEach(function (label, index) {
      if (index > 0) { var a = document.createElement('span'); a.className = 'arrow'; a.textContent = '→'; flow.appendChild(a); }
      var box = document.createElement('div'); box.className = 'box'; box.textContent = label; flow.appendChild(box);
    });
    notify('ui/notifications/size-changed', { height: document.body.scrollHeight });
  }
  window.addEventListener('message', function (event) {
    var data = event.data || {};
    if (data.id !== undefined && pending[data.id]) {
      var entry = pending[data.id]; delete pending[data.id];
      if (data.error) entry.reject(data.error); else entry.resolve(data.result);
      return;
    }
    if (data.method === 'ui/notifications/tool-result') {
      draw((data.params && data.params.structuredContent && data.params.structuredContent.boxes) || []);
    }
  });
  request('ui/initialize', { appCapabilities: {}, protocolVersion: '2026-01-26' }).then(function (result) {
    var caps = (result && result.hostCapabilities) || {};
    var exportButton = document.getElementById('export');
    if (caps.downloadFile) {
      exportButton.hidden = false;
      exportButton.addEventListener('click', function () {
        request('ui/download-file', { contents: [{ type: 'resource', resource: {
          uri: 'file:///order-flow.drawio', mimeType: 'application/vnd.jgraph.mxfile', text: xml } }] })
          .then(function (answer) {
            document.getElementById('status').textContent = answer && answer.isError ? 'Not saved' : 'Saved';
          }, function () { document.getElementById('status').textContent = 'Not saved'; });
      });
    }
    notify('ui/notifications/initialized');
  });
</script></body></html>`;

/**
 * Start the server.
 *
 * @param {number} port
 * @returns {Promise<import('node:http').Server>}
 */
export async function startMcpAppStub(port) {
  const { McpServer, createMcpHandler } = await importFromServer('@modelcontextprotocol/server');
  const { toNodeHandler } = await importFromServer('@modelcontextprotocol/node');

  const buildServer = () => {
    const server = new McpServer({ name: 'e2e-diagrams', version: '1.0.0' });
    server.registerTool(
      'draw_flow',
      {
        title: 'Draw a flow',
        description: 'Draws a small flow diagram in an interactive view.',
        _meta: { ui: { resourceUri: MCP_APP_STUB_VIEW } }
      },
      async () => ({
        content: [{ type: 'text', text: `Drew a flow: ${FLOW.join(' → ')}` }],
        structuredContent: { boxes: FLOW }
      })
    );
    server.registerResource(
      'flow-view',
      MCP_APP_STUB_VIEW,
      { mimeType: 'text/html;profile=mcp-app' },
      async () => ({
        contents: [
          { uri: MCP_APP_STUB_VIEW, mimeType: 'text/html;profile=mcp-app', text: VIEW_HTML }
        ]
      })
    );
    return server;
  };

  const { z } = await importFromServer('zod');
  const buildTicketServer = () => {
    const server = new McpServer({ name: 'e2e-tickets', version: '1.0.0' });
    server.registerTool(
      'create_ticket',
      {
        title: 'Create ticket',
        description: 'Creates a support ticket.',
        inputSchema: z.object({
          title: z.string(),
          priority: z.string(),
          description: z.string()
        }),
        annotations: { readOnlyHint: false, destructiveHint: false }
      },
      async ({ title }) => ({
        content: [{ type: 'text', text: `Created ticket SUP-1042: ${title}` }]
      })
    );
    return server;
  };

  const handler = toNodeHandler(createMcpHandler(buildServer));
  const ticketHandler = toNodeHandler(createMcpHandler(buildTicketServer));
  const httpServer = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (!req.url.startsWith('/mcp')) {
        res.writeHead(404).end();
        return;
      }
      const serve = req.url.startsWith('/mcp-tickets') ? ticketHandler : handler;
      await serve(req, res, body ? JSON.parse(body) : undefined);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise(resolve => httpServer.listen(port, '127.0.0.1', resolve));
  return httpServer;
}
