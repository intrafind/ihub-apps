# Breaking Changes — Unreleased

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Required

| Check | Affects you if |
| --- | --- |
| [Install Node.js 26](#server-ihub-needs-nodejs-26-or-later) | you run iHub from source with a Node.js you installed yourself |

### Recommended

| Check | Affects you if |
| --- | --- |
| [Check your proxy URL patterns](#proxy-url-patterns-are-matched-without-the-query-string) | a proxy URL pattern matches text after `?` or `#`, or ends in `$` |
| [Back up `contents/` and check the startup log](#apps-app-and-workflow-ids-with-uppercase-letters-become-lowercase) | an app or workflow ID has an uppercase letter, such as `MyApp` |

## Proxy: URL patterns are matched without the query string

**For:** admins · **Action:** recommended, only if a URL pattern matches the query string or ends in `$`

**Affects you if:** a pattern in **Admin → Security → Outbound Proxy** (`proxy.urlPatterns`) matches
text after `?` or `#`, such as `api-version=` or a full URL with its query, or ends in `$`.

Each pattern was tested against the whole URL, query string included, so text a user typed, such as
an iFinder search, could decide whether a request went through the proxy. Patterns now see the URL
cut at its first `?` or `#`; everything before it is tested as before.

The change works in both directions:

- **A pattern that matched only through the query now misses.** `openai\.azure\.com.*api-version=`
  no longer matches, so those requests go direct.
- **A pattern anchored at the end of the path now matches requests with a query.** `/models$`
  used to miss `/v1/models?stream=1`; now that request goes through the proxy.

**What to do:** rewrite query patterns to match the host or the path, for example
`openai\.azure\.com` instead of `openai\.azure\.com.*api-version=`. Check patterns ending in `$`
and confirm the requests they now also match should use the proxy.

**If you do nothing:** requests that matched only through their query string go direct instead of
through the proxy; where the network allows outbound traffic only through the proxy, they fail.
Requests to a path a `$` pattern names now use the proxy even when they carry a query.
**Learn more:** [Proxy configuration → `proxy.urlPatterns`](../../proxy-configuration.md#proxyurlpatterns)

## Apps: app and workflow IDs with uppercase letters become lowercase

**For:** admins · **Action:** recommended after upgrading

**Affects you if:** an app or workflow ID has an uppercase letter, such as `MyApp`. You can check
with `grep -l '"id": *"[^"]*[A-Z]' contents/apps/*.json contents/workflows/*.json`.

Since 5.5.2 you could not save these apps and workflows in the admin pages, and they ran without
newer default settings. The upgrade now changes their IDs to lowercase, renames their files and
updates the configuration that names them. Links, chats and favorites that use the old case still
open the item. MCP tool names and A2A skill IDs follow the new case, such as `app__myapp`.

**What to do:**

1. Back up `contents/` before upgrading: the upgrade rewrites and renames files.
2. After upgrading, look for `Left the apps in` or `Left the workflows in` in the startup log.
   Such a warning names two items whose IDs differ only in case. Rename or delete one of them.

**If you do nothing:** a pair of such items stays unchanged and still cannot be saved.
**Learn more:** [Apps](../../apps.md#ids-with-uppercase-letters)

## Server: iHub needs Node.js 26 or later

**For:** operators · **Action:** required before upgrading, only if you run iHub from source

**Affects you if:** you start iHub with `npm start`, a systemd unit or another process manager on
a machine where you installed Node.js yourself. Check with `node --version`. The Docker image and
the standalone binaries bring their own Node.js, so nothing changes for you if you use them.

iHub now requires Node.js 26, the current long-term support line. Node.js 24 gets fixes later
than Node.js 26 and is no longer supported by iHub. There is no transition period.

**What to do:**

1. Install Node.js 26, for example with `nvm install 26`.
2. Point your service at it: a systemd unit or process manager may call a fixed path such as
   `/usr/bin/node`, which `nvm` does not replace. Run that path with `--version` and check that
   it prints v26.
3. Run `npm run install:all` again, then restart iHub.

**If you do nothing:** `npm install` warns with `EBADENGINE`, and building a standalone binary
stops with an error. iHub is no longer tested on Node.js 24, so it may fail at any later update.
**Learn more:** [Installation](../../INSTALLATION.md#prerequisites-installation)

## Server: workers in a container get a larger heap

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** you run several workers in a container with a memory limit and do not set
`--max-old-space-size`, `--max-heap-size` or `--max-semi-space-size` yourself.

Node.js 26 reserves less memory for short-lived objects than Node.js 24. iHub now gives that
memory to each worker's heap instead: with a memory limit above 2 GiB, each worker gets 96 MB
more heap. The total memory a worker is planned with stays the same.

**Learn more:** [Scaling](../../scaling.md)
