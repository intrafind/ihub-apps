# Breaking Changes — 5.7.4

## Upgrade checklist

**For:** admins · operators

| Check                                                                                                 | When              | Affects you if                                          |
| ----------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------- |
| [Rename apps with reserved IDs](#apps-ids-of-the-form-uap-plus-32-hex-characters-are-reserved)          | before upgrading  | an app's ID is `uap_` plus 32 hexadecimal characters    |
| [Update your copy of the nginx example](#server-the-nginx-example-sends-its-server-name-to-ihub-as-the-host) | before upgrading | you run iHub behind `docker/nginx.conf`             |
| [Publish new apps yourself](#apps-new-apps-from-the-admin-ui-start-as-not-published)                    | no action         | you create or copy apps under **Admin → Apps**          |
| [Mind the API rate limit](#api-the-mcp-gateway-and-a2a-follow-the-api-rate-limit)                       | no action         | clients call the MCP gateway or A2A routes very often   |

## Apps: new apps from the admin UI start as not published

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you create, copy or bulk-publish apps under **Admin → Apps**.

New apps can now be tested before anyone else sees them. So an app created with **New app** or
**Duplicate** starts as **Not published**. Only administrators and content admins whose groups may
use it can open it. For everyone else, and for scheduled tasks, workflows, apps used as tools and
the inference API, it does not exist.

- Select **Publish** in the app editor to make the app visible. **Unpublish** is under **More**.
- **Publish all** now also publishes apps that are not published on purpose or are unfinished. Its
  confirmation lists every app that changes.
- The status reads **Published** or **Not published**. The **Enabled** checkbox is gone.
- A copy no longer records its source app (`parentId`).

**If you do nothing:** apps you create in the admin UI stay hidden until you publish them.
`POST /api/admin/apps` without `enabled` and uploaded app files work as before.
**Learn more:** [Build your first app → Check who can use the app and publish](../../app-quickstart.md#check-who-can-use-the-app-and-publish)

## Apps: IDs of the form uap_ plus 32 hex characters are reserved

**For:** admins · **Action:** required before upgrading, only if an app has such an ID

**Affects you if:** an app in `contents/apps/` has an `id` of `uap_` followed by exactly 32
hexadecimal characters. Check with:

```bash
grep -lE '"id": *"uap_[a-f0-9]{32}"' contents/apps/*.json
```

iHub creates IDs of this form for personal apps, whether or not **Personal apps** is on. So the
admin UI, the admin API, the Marketplace and integration example apps now refuse them:

> This ID is reserved for personal apps

An ID that only starts with `uap_`, such as `uap_helper`, is still accepted.

**What to do:**

1. Rename the app file and its `id`.
2. Replace the old ID in the `apps` lists of `groups.json`.

Chats and usage records keep the old ID.

**If you do nothing:** the app keeps loading, with a validation warning in the server log. You can
no longer save it in the admin UI under that ID.
**Learn more:** [Apps → Reserved IDs](../../apps.md#reserved-ids)

## API: the MCP gateway and A2A follow the API rate limit

**For:** admins · developers · **Action:** none — behaviour changes

**Affects you if:** a client or automation calls iHub's MCP gateway (`/mcp`) or the A2A routes
(`/a2a`) many times in a short period.

These routes, the MCP OAuth callback and the OAuth client metadata document had no request limit.
They now count against the public API rate limit.

- A signed-in caller counts per user or OAuth client. Many people behind one proxy do not share a
  limit.
- Anonymous requests count per address. The metadata document and the OAuth callback share one
  limit per address.
- A client over the limit receives `429 Too Many Requests`.

**What to do:** if an automation legitimately needs more, raise the limit under **Admin → Security
→ Rate Limits** (`rateLimit.publicApi` in `platform.json`; restart needed).

**If you do nothing:** clients that send many requests receive `429` until the limit resets.
**Learn more:** [Rate limiting → Changing the limits](../../rate-limiting.md#changing-the-limits)

## Server: the nginx example sends its server_name to iHub as the host

**For:** operators · **Action:** required before upgrading, only if you deploy `docker/nginx.conf`

**Affects you if:** you run iHub behind the example `docker/nginx.conf`.

The example no longer forwards the client's `Host` header. It sends the configured `server_name`
as `Host` and `X-Forwarded-Host`, so a request header can never set the host that iHub sees.
Sign-in return links, the OIDC logout redirect and the WebSocket origin check use that host.

**What to do:**

1. Set `server_name` to your public hostname. The shipped value `localhost` makes iHub see
   `localhost`.
2. For a public port other than 80 or 443, keep the hostname in `server_name`. Replace
   `$server_name` in the `Host` and `X-Forwarded-Host` lines with a literal such as
   `example.com:8443`.
3. Reload nginx.

**If you do nothing:** on a real domain, iHub sees `localhost`. Sign-in return links, the logout
redirect and the WebSocket origin check then compare against the wrong host. The OIDC logout uses
`postLogoutRedirectURL` instead when it is set.
**Learn more:** [Reverse proxy deployment → Nginx configuration](../../production-reverse-proxy-guide.md#nginx-configuration)
