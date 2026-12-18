---
description: "Run the draw.io MCP server, and optionally the draw.io editor, in your own network, and show its diagrams in the iHub chat."
audience: admin
type: how-to
adminPage: /admin/integrations
---

# Self-hosted draw.io diagrams

This page shows how to run the draw.io MCP server in your own network and connect it to iHub.
After the setup, the **draw.io Diagrams** app draws diagrams that users can zoom, pan, open full
screen and save to the chat. The diagram text never goes to `mcp.draw.io`.

By default, iHub's **draw.io** integration uses the public server at `https://mcp.draw.io/mcp`.
Use this page when diagrams must stay inside your network, or when iHub cannot reach the internet.
The page covers the draw.io part only. The chat model also sees the diagram, so for full data
residency the app must use a model that runs in your network too.
For the general rules of MCP servers and their views, see
[MCP Integration](mcp-integration.md#mcp-apps--interactive-views).

## What you set up

| Part                         | Where it runs                     | What it does                                                                    |
| ---------------------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| draw.io MCP server           | A container in your network       | Turns the model's diagram into an interactive view (`jgraph/drawio-mcp`)        |
| **draw.io** integration      | **Admin → Integrations**          | Connects iHub to the MCP server                                                 |
| **draw.io Diagrams** app     | **Admin → Apps**                  | The app users chat with; it uses the integration                                |
| draw.io editor (optional)    | A container in your network       | Opens a diagram for editing from **Open in draw.io** and **Edit in draw.io** (`jgraph/drawio`) |

The parts talk to each other like this:

1. The iHub server calls the MCP server over HTTP. The MCP server returns the diagram and the
   HTML of its view.
2. The user's browser shows the view in a sandbox frame inside the chat.
3. The view loads the draw.io viewer code from `viewer.diagrams.net` in the user's browser. See
   [Networks without internet access](#networks-without-internet-access) if browsers cannot
   reach it.

## Before you start

- iHub 5.7.1 or later, for the integration catalog under **Admin → Integrations**. Saving diagrams as files in the chat needs 5.8 or later (see
  [Save diagrams to the chat](#save-diagrams-to-the-chat)).
- Docker, or another container runtime, on a host that the iHub server can reach.
- A host name for the MCP server, for example `drawio-mcp.example.internal`.
- If the MCP server uses HTTPS with a certificate from your own certificate authority (CA): the CA
  certificate, or access to **Admin → Security → SSL / TLS**.
- Admin access to iHub.

## Step 1: Run the draw.io MCP server

The image `jgraph/drawio-mcp` on Docker Hub runs the same server as `mcp.draw.io`. It stores
nothing and needs no volume. Its MCP endpoint is `/mcp` and its health check is `/health`.

Create a token that iHub sends with every request. Only the container's user, uid 1000, may read
the file:

```bash
(umask 077 && openssl rand -hex 32 > drawio-mcp-token)
sudo chown 1000 drawio-mcp-token
```

Start the server with Docker Compose:

```yaml
services:
  drawio-mcp:
    image: jgraph/drawio-mcp:latest   # pin a version tag in production
    restart: unless-stopped
    ports:
      - "3001:3001"
    environment:
      AUTH_TOKEN_FILE: /run/secrets/drawio_mcp_token
      # The host name iHub uses in the server URL
      ALLOWED_HOSTS: drawio-mcp.example.internal
      # Optional: your own draw.io editor for "Open in draw.io" (see Step 5)
      # DRAWIO_BASE_URL: https://drawio.example.internal/
      # Optional: no requests to the public draw.io icon service
      # DRAWIO_ICON_SERVICE_URL: "off"
    secrets:
      - drawio_mcp_token

secrets:
  drawio_mcp_token:
    file: ./drawio-mcp-token
```

`ports: "3001:3001"` makes the server reachable on every interface of the Docker host. Docker's
port rules bypass `ufw` and `firewalld`. Keep the token on, and let only the iHub server reach the
port, for example with a firewall in front of the host. When iHub runs in the same Compose project
or Kubernetes namespace, leave `ports` out and use the service name in the URL instead.

The settings of the image that matter for iHub:

| Environment variable      | What to set                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `AUTH_TOKEN_FILE` or `AUTH_TOKEN` | The token iHub sends as `Authorization: Bearer <token>`. Without it, anyone who reaches the port can use the server. |
| `ALLOWED_HOSTS`           | The host name in the URL that iHub uses. The server refuses requests for any other `Host`.             |
| `ALLOWED_ORIGINS`         | Leave it empty. iHub calls the server from its server, not from the browser, and sends no `Origin`.    |
| `DRAWIO_BASE_URL`         | The draw.io editor that **Open in draw.io** opens. Default: `https://app.diagrams.net/`.               |
| `DRAWIO_ICON_SERVICE_URL` | `off` keeps the `search_shapes` tool from asking `icons.diagrams.net`. The built-in shape library still works. |
| `PORT`                    | The port inside the container. Default: `3001`.                                                        |

Check that the server runs and that it needs the token:

```bash
curl -s http://drawio-mcp.example.internal:3001/health
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://drawio-mcp.example.internal:3001/mcp   # 401
```

At startup, the container log shows whether authentication is on and which hosts it answers.

**HTTPS.** The image speaks plain HTTP. For HTTPS, put a reverse proxy in front of it that ends
TLS. The proxy must pass `Authorization` and must not buffer the response, because MCP streams
its answers. Run the proxy on the same host as the container, or on a private network
segment, because the token travels unencrypted between the proxy and the container. The rest of this page uses `https://drawio-mcp.example.internal/mcp`.

## Step 2: Let iHub reach the server

iHub blocks MCP servers on private network addresses, such as `10.x.x.x` or `192.168.x.x`. This
protects against server-side request forgery (SSRF). Allow the host of your MCP server:

1. Open **Admin → Security → SSRF Allowlist**.
2. Add the host name, for example `drawio-mcp.example.internal`, and save.

You can also list the host in `security.allowedHosts` of `contents/config/integrations.json`.

If the MCP server uses a certificate from your own CA, do one of these:

- Start iHub with `NODE_EXTRA_CA_CERTS` pointing to your CA certificate. This is the safer way.
- Add the host under **Admin → Security → SSL / TLS** and turn on skipping certificate checks for
  listed domains. With this, iHub does not follow redirects of that server.

See [SSL Certificates](ssl-certificates.md) for both ways.

**Outbound proxy.** iHub connects to MCP servers directly. It does not use the outbound proxy
from **Admin → Security → Outbound Proxy**. The iHub server needs a direct network route to the
MCP server.

## Step 3: Point the draw.io integration at your server

The built-in **draw.io** integration (`drawio`) uses `https://mcp.draw.io/mcp` until you enter
another address. Change it to your own server:

1. Open **Admin → Integrations → Installed** and edit **draw.io**.
2. In **Server URL**, enter `https://drawio-mcp.example.internal/mcp`. An empty field means the
   public server.
3. For sign-in, choose **Service account** and paste the token from Step 1. iHub sends it as
   `Authorization: Bearer <token>` and stores it encrypted under **Admin → Credentials**.
4. Select **Test connection**. The result lists the tools `create_diagram`, `search_shapes`,
   `get_drawio_reference` and `create_semantic_diagram`. `create_diagram` is marked as a tool that
   renders a view.
5. Turn on **Enabled** and save.

The tool call timeout is already 60 seconds, which large diagrams need. Views in the chat are
always on for this integration.

In `contents/config/integrations.json` the result looks like this:

```jsonc
{
  "id": "drawio",
  "definition": "mcp/drawio",
  "definitionVersion": "1.1.0",
  "enabled": true,
  "values": { "url": "https://drawio-mcp.example.internal/mcp" },
  "auth": { "mode": "service-account", "credentialRef": "integration-drawio-secret" }
}
```

Nothing contacts `mcp.draw.io` any more.

**Another way: the generic MCP server integration.** Use it when your iHub's **draw.io**
integration has no **Server URL** field yet, or when you want both servers side by side. Install
**MCP server** from **Admin → Integrations → Catalog** with an ID such as `drawio-onprem`,
**Transport** `streamableHttp`, your **Server URL**, **Tool call timeout (ms)** `60000` under
**Advanced settings**, **Render MCP App views in the chat** on, and **Service account** sign-in with
`Authorization: Bearer <token>`. Leave the built-in `drawio` installation disabled.

## Step 4: Turn on the draw.io Diagrams app

The **draw.io Diagrams** app (`drawio-diagrams`) ships disabled and uses the installation `drawio`,
so it uses your server now:

1. Open **Admin → Apps** and edit **draw.io Diagrams**.
2. Turn the app on and save.

If you installed the generic **MCP server** integration instead, also replace **draw.io** with your
installation under **Integrations**: `"integrations": { "drawio": {} }` becomes
`"integrations": { "drawio-onprem": {} }`. The app's instructions name the tools without a
prefix, so they need no change. You can also add the installation to any other app that should
draw diagrams.

## Step 5: Optional: your own draw.io editor

**Open in draw.io** in the view opens the diagram in a draw.io editor. By default that is
`https://app.diagrams.net/`. The diagram travels in the part of the link after `#`, which the
browser does not send to the server.

To open diagrams in your own editor, run the editor image and set `DRAWIO_BASE_URL` on the MCP
server:

```yaml
services:
  drawio:
    image: jgraph/drawio:latest   # pin a version tag in production
    restart: unless-stopped
    ports:
      - "8080:8080"
```

Publish the editor under HTTPS, for example `https://drawio.example.internal/`. Then set
`DRAWIO_BASE_URL: https://drawio.example.internal/` on the `drawio-mcp` service and restart it. The
MCP server adds that address to the list of addresses its view may use. iHub needs no change.

The same editor can also serve **Edit in draw.io** in the chat's files. See
[Edit diagrams in draw.io](#edit-diagrams-in-drawio).

## Networks without internet access

The view runs in the user's browser. iHub lets it load only from the addresses the MCP server
declares. The draw.io MCP server declares these, and the view loads from them:

| Address                                              | What the browser loads                          | Needed                       |
| ---------------------------------------------------- | ----------------------------------------------- | ---------------------------- |
| `https://viewer.diagrams.net`                        | The draw.io viewer code                         | Always, unless built in (see below) |
| `https://app.diagrams.net`                           | Shape images                                    | For diagrams with such shapes |
| `https://icons.diagrams.net`                         | Icons found by `search_shapes`                  | For diagrams with such icons |
| `https://fonts.googleapis.com`, `https://fonts.gstatic.com` | Web fonts                                | For diagrams with such fonts |

These requests load code, images and fonts. They never carry the diagram.

The view also loads helper scripts from `viewer.diagrams.net` when it needs them: the Mermaid
converter, the automatic layout and the edge router. The **draw.io Diagrams** app prefers Mermaid,
so most diagrams need the Mermaid converter.

**Recommended:** let users' browsers reach the addresses in the table, for example through your
web proxy. The diagram stays in your network.

**Browsers without internet access.** The view stays empty, or diagrams fail to draw. The MCP
server can put local copies of the scripts into the view's HTML instead:

| Environment variable | Local copy of                                                              |
| -------------------- | -------------------------------------------------------------------------- |
| `VIEWER_PATH`        | The viewer, `viewer-static.min.js`                                         |
| `MERMAID_PATH`       | The Mermaid converter                                                      |
| `ELK_PATH`           | The automatic layout                                                       |
| `LIBAVOID_PATH`      | The edge router, a folder with `libavoid.min.js` and `libavoid-routing.js` |
| `PLANTUML_PATH`      | The PlantUML converter                                                     |

The files come from the draw.io sources (`src/main/webapp/js/` in `jgraph/drawio`), in matching
versions. Mount them into the `drawio-mcp` container, set the variables to their paths and restart
it. The draw.io project documents only `VIEWER_PATH` for this use. The other variables are meant for
testing, so try the setup with your own diagrams before you rely on it. Shape images, icons and
web fonts still come from the addresses in the table. Diagrams with basic shapes and system fonts
work without them.

The MCP server itself needs no internet access. It checks the viewer version at
`viewer.diagrams.net` once a day and ignores a failure. `search_shapes` asks `icons.diagrams.net`
unless `DRAWIO_ICON_SERVICE_URL` is `off`.

## Reverse proxy in front of iHub

The view runs in a frame from iHub's own address, `/api/mcp-apps/sandbox`. iHub sends a
`Content-Security-Policy` header with this page. The header allows exactly the addresses that the
MCP server declares. If a reverse proxy or web application firewall in front of iHub changes
headers, check these points for `/api/mcp-apps/sandbox`:

- Do not add another `Content-Security-Policy` header. A browser applies both policies, so the
  view loses the addresses it needs and stays empty.
- Do not add `X-Frame-Options: DENY`. The chat must be able to embed the page. `SAMEORIGIN` works.
- Do not cache the page. iHub sends `Cache-Control: no-store`.

Views are not shown when the iHub API is served from another address than the page, for example in
the browser extension.

## Save diagrams to the chat

From iHub 5.8, **Export** in the view saves the diagram as a `.drawio` file, PNG or SVG to the chat.
iHub asks first: **The view wants to save a file to this chat**. After **Save to chat**, the file
is listed under the view and in the chat's **Files**. This needs artifacts turned on (`artifacts.enabled`)
and a saved chat of a signed-in user. See
[MCP Integration → Saving files](mcp-integration.md#saving-files).

## Edit diagrams in draw.io

A `.drawio` file in the chat's **Files** has **Edit in draw.io**. It opens the diagram in the
draw.io editor in a dialog. **Save & Exit** keeps your changes as a new file next to the original:
`order process.drawio` stays, `order process v2.drawio` appears right after it. **Exit** closes
the editor without saving.

By default the editor is the public `https://embed.diagrams.net/`. The editor loads its code from
there and edits the diagram in the browser. To keep the editor inside your network, run the
editor image from [Step 5](#step-5-optional-your-own-drawio-editor) and enter its address in
**Admin → Artifacts → draw.io editor → Editor address** (`artifacts.diagramEditor.url`), for
example `https://drawio.example.internal/`. iHub adds the embed parameters itself.

- Users' browsers must reach the address. iHub's server does not connect to it.
- The editor's server must allow iHub to show it in a frame. Do not send
  `X-Frame-Options` from the editor's server, or allow iHub's address in a
  `Content-Security-Policy: frame-ancestors` header.
- draw.io documents embed mode for `embed.diagrams.net`. The `jgraph/drawio` image serves the
  same editor, so test it with one of your own diagrams first.

To turn the button off, clear **Edit draw.io diagrams in chats** on the same page.

## Check that it works

1. In **Admin → Integrations → Installed**, your installation shows as connected, with 4 tools.
2. Open the **draw.io Diagrams** app and select the starter prompt **Flowchart of an order
   process**.
3. The answer shows the diagram in the chat. Zoom, full screen and **Open in draw.io** work.
4. In the MCP server's container log, the requests from iHub appear. Nothing appears at
   `mcp.draw.io`.
5. Select **Export** in the view, choose PNG and select **Save to chat**. The file appears under
   the view.
6. Save the diagram as `.drawio` the same way, open it from **Files** and select
   **Edit in draw.io**. Change something and select **Save & Exit**. A file named `… v2.drawio`
   appears in **Files**.

## Troubleshooting

| What you see                                                     | Likely cause and fix                                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Test connection** fails with a message about a blocked or private address | The host is not allowed. Add it under **Admin → Security → SSRF Allowlist** (Step 2).                         |
| **Test connection** fails with "unable to verify the first certificate" | iHub does not trust the certificate. Use `NODE_EXTRA_CA_CERTS` or the SSL / TLS list (Step 2).                  |
| **Test connection** returns 401                                  | The token in iHub does not match `AUTH_TOKEN` of the container, or the reverse proxy drops `Authorization`.            |
| **Test connection** returns 403 or "Invalid Host"                | `ALLOWED_HOSTS` does not contain the host name from the server URL.                                                     |
| The app is not offered to users                                  | The app or the installation is disabled, the app does not use your installation (Step 4), or the users' group may not use the installation. |
| The chat shows a link instead of a diagram                       | For the generic **MCP server** integration: **Render MCP App views in the chat** is off on the installation.          |
| The diagram area stays empty                                     | The browser cannot load `viewer.diagrams.net`, or a proxy changed the sandbox page's headers. The browser console names the blocked address. See [Networks without internet access](#networks-without-internet-access) and [Reverse proxy in front of iHub](#reverse-proxy-in-front-of-ihub). |
| Shapes or icons show as empty boxes                              | The browser cannot reach `app.diagrams.net` or `icons.diagrams.net`.                                                    |
| Large diagrams end with a timeout                                | For the generic **MCP server** integration: raise **Tool call timeout (ms)** to `60000` or more.                        |
| **Export** saves nothing                                         | Artifacts are off, the chat is not saved, or the user is anonymous.                                                    |
| **Edit in draw.io** is missing                                   | The file is not a `.drawio` file, the chat is not yours, or **Edit draw.io diagrams in chats** is off under **Admin → Artifacts**. |
| The editor dialog stays empty or says the editor did not open    | The browser cannot reach the **Editor address**, or the editor's server forbids frames (`X-Frame-Options`, `frame-ancestors`). |

## Related pages

- [MCP Integration](mcp-integration.md): all MCP settings, views and their sandbox
- [Integrations](integrations.md): install, enable and grant integrations
- [SSL Certificates](ssl-certificates.md): your own CA and the SSL / TLS list
- [Network Requirements](network-requirements.md): which addresses iHub needs
- draw.io MCP server: [source and documentation](https://github.com/jgraph/drawio-mcp/tree/main/mcp-app-server),
  [Docker image](https://hub.docker.com/r/jgraph/drawio-mcp)
