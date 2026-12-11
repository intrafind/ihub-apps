---
description: "Show iHub inside another product in an iframe and control it from the host."
audience: admin
type: how-to
---

# Embed Mode

An embedding host — iFinder, a portal, an intranet page — can show iHub in an iframe and steer its
chrome and appearance with URL parameters. With **`embed=true`**, iHub keeps everything those
parameters set **in the browser tab only**: nothing reaches `localStorage`, so people who open iHub
directly keep their own settings.

```html
<iframe
  src="https://ihub.example.com/apps/translator?embed=true&sidebar=false&header=false&footer=false&mode=dark&language=de"
></iframe>
```

This renders the Translator app without iHub's own chrome, in dark mode and in German.

## Why a separate mode

An iframe on a same-site subdomain (`ifinder.example.com` → `ihub.example.com`) shares iHub's
browser storage with direct visits. Without embed mode, `?sidebar=false` or `?language=de` in the
iframe would be remembered in `localStorage` and change iHub for the same person the next time they
open it directly.

## Parameters

| Parameter | Values                        | Effect                                                                                                        |
| --------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `embed`   | `true`                        | Switches embed mode on for this tab. Any other value is ignored.                                              |
| `mode`    | `light`, `dark`, `auto`, `family` | Colour mode. `auto` follows the system setting. `family` is the [hosted mode](#ihub-inside-ifinder-hosted-mode-and-colours): light, and the chat panel without iHub's own header. Any other value is ignored. |
| `header`  | `false` / `true`              | Hide / show iHub's header. The sidebar is part of it: `header=false` hides both.                              |
| `sidebar` | `false` / `true`              | Hide / show the left navigation sidebar (the classic top header is used instead when it is off).              |
| `footer`  | `false` / `true`              | Hide / show the footer.                                                                                       |
| `language`| `en`, `de`                    | UI language. The built-in languages are accepted (`de-DE` selects `de`); any other value is ignored.          |
| `hostTheme`, `hostOrigin` | `1`, the host page's origin | The host sends its colours; see [iHub inside iFinder](#ihub-inside-ifinder-hosted-mode-and-colours). |

`embed` and `mode` are read when the page loads. `header`, `footer`, `sidebar` and `language` are
also read when the page changes inside iHub. The values are case-insensitive for `mode` and
`language`.

**An embed starts without iHub's chrome.** Header, footer and sidebar are all off until the host
turns a part on with `header=true`, `footer=true` or `sidebar=true` (the sidebar needs the header,
except in the hosted mode `mode=family`). So `?embed=true` alone gives the bare page; the host does not have to pass `=false` for each
part.

## What stays in the tab

In embed mode these preferences live in the tab's `sessionStorage` and **`localStorage` is neither
read nor written** for them:

| Preference                       | Direct visit (`localStorage`) | Embed (`sessionStorage`)     |
| -------------------------------- | ----------------------------- | ---------------------------- |
| Header / footer / sidebar        | `ihubIntegrationSettings`     | `ihubIntegrationSettings`    |
| Colour mode (also the toggle)    | `ih-dark-mode`                | `ih-dark-mode`               |
| UI language (also the selector)  | `i18nextLng`                  | `i18nextLng`                 |

- The values survive navigation inside iHub (which drops the query string) and a reload of the
  frame, and are gone when the tab closes. Signing out and the forced refresh clear the rest of
  the tab's `sessionStorage` but keep them, so the frame stays an embed.
- Embed mode applies to a **frame**. If the same tab later opens iHub at top level — a link in the
  host that opens iHub in the same tab, or an address typed there — that page is an ordinary visit
  that uses the user's own settings, even though a frame on a same-site host shares the tab's
  storage with it. The frame's embed session is still there when the host's frame comes back. A
  top-level page whose own URL carries `embed=true` is an embed until it navigates on (a reload of
  an in-app URL no longer is one).
- Loading a URL with `embed=true` **starts a fresh embed session**: what an earlier load of the
  same frame left behind is discarded, so the URL the host builds is what the user gets. A URL
  without `embed=true` keeps the session.
- Without `mode`, an embed follows the system colour mode. It does not inherit the colour mode the
  user chose in a direct visit, and without `language` it uses the browser language.
- An embed does **not publish** language changes on the cross-product `intrafind`
  `BroadcastChannel` (see [Localization](localization.md#iframe-embedding)), so it cannot switch the
  language of other iHub tabs. It still listens, so a host on the same origin can drive it.
- If the browser blocks `sessionStorage` for the frame, embed mode keeps working until the frame is
  reloaded.

### What embed mode does not cover

Only the parameters above are session-scoped. iHub still stores other things in the browser as it
does for any visit: the sign-in token, recently used apps, whether the sidebar is collapsed, drafts
and similar usage data. Opening an app inside an embed therefore also updates the **recently used
apps** list a direct visit shows. The language of the sign-in screen is taken from the browser, not
from `language`.

## Invalid values

Values outside the lists above are ignored — iHub keeps what it had and does not store anything.
That also applies to `language` outside embed mode.

## Outside embed mode

Without `embed=true` the parameters behave as before: `header`, `footer`, `sidebar` and `language`
are remembered in `localStorage` until they are passed again with another value (see
[UI Configuration](ui.md#navigation-sidebar)). `mode` is new and is stored like a click on the
dark-mode toggle (`ih-dark-mode`).

## AI-use acknowledgement

The [AI-use acknowledgement](ai-act.md#ai-use-acknowledgement) dialog appears in embed mode as everywhere
else (not while the [EU AI Act features are switched off](ai-act.md#switching-the-features-off)). Signed-in users confirm once for the account, in any client. Two limits to know:

- **Anonymous guests in a frame of another site.** A guest's confirmation and guest identity are
  kept in cookies; the guest's chats are stored on the server, under that identity. Behind HTTPS they also work in a frame of another site: each cookie has a partitioned
  twin (see [Guests in a frame of another site](#guests-in-a-frame-of-another-site)). Behind plain
  HTTP, or in a browser that drops partitioned cookies, the confirmation does not stick. After
  **Confirm** the dialog then says so and offers **Open iHub in the browser**, where the
  confirmation works. Authenticated embeds do not have this limit.
- **Evidence quality depends on the host.** The confirmation is bound to the user (or guest), not to the frame,
  but the frame is where the user reads the text. Pin `frame-ancestors` to the hosts you trust (see below)
  so the dialog cannot be shown inside an untrusted page.

### Guests in a frame of another site

A guest has two cookies: `ihubGuest`, the guest identity that owns its chats, and `ihubAiAck`, its
AI-use confirmation. Both are `SameSite=Lax`, which a browser never sends while another site frames
iHub. So behind HTTPS, iHub sets a twin of each, with the same value:

```text
ihubGuestEmbed=…; Path=/; HttpOnly; Secure; SameSite=None; Partitioned
ihubAiAckEmbed=…; Path=/; HttpOnly; Secure; SameSite=None; Partitioned
```

- **Partitioned:** the browser keeps the twin per site that frames iHub, and sends it only while
  that same site frames iHub. A site is the scheme plus the registrable domain, so
  `portal.example.com` and `intranet.example.com` are one site. A guest in a frame of
  `portal.example.com` is a different guest from one in a frame of `intranet.example.org`, or on
  iHub opened directly, and is asked once per site.
- **Only for the iHub page:** iHub reads and sets a twin only for requests its own page made
  (`Sec-Fetch-Site: same-origin`, or a matching `Origin`), as for the framed session cookie below.
  Another site cannot make the browser send a twin, or replace it.
- **HTTPS only:** a browser refuses `SameSite=None` without `Secure`, so behind plain HTTP no twin
  is set.
- Where both arrive (iHub opened directly), the `Lax` cookie counts.

Nothing needs to be configured. To limit which sites may frame iHub at all, set
`embedAuth.allowedHostOrigins` (see [Set it up](#set-it-up)).

---

## Signing in inside a frame

Identity providers such as Microsoft Entra ID, Google and Okta refuse to be shown in a frame
(`X-Frame-Options` / `frame-ancestors`). With OpenID Connect, iHub in an iframe therefore cannot
send people to the provider the usual way. The sign-in form of LDAP and local accounts never leaves
the frame, but its session cookie is `SameSite=Lax`: a browser keeps it only when the frame is on the
same site as iHub (for example `ifinder.example.com` and `ihub.example.com`). In a frame of another
site, use OpenID Connect.

iHub solves this with a popup. The sign-in runs in a window of its own, where the provider is
allowed to show its page. The frame then gets its own session, and no token reaches a script.

### Set it up

Open **Admin → Integrations → iHub in another site** (the card is in the **Clients** section of the
Installed tab and on the Inbound tab), switch the sign-in on, and add the origin of every site that
shows iHub in a frame, for example `https://ifinder.example.com`. Saved settings apply at once, without
a restart.

The page writes this block to `contents/config/platform.json`, which you can also edit by hand:

```json
{
  "embedAuth": {
    "enabled": true,
    "allowedHostOrigins": ["https://ifinder.example.com"]
  }
}
```

| Setting                        | Effect                                                                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embedAuth.enabled`            | The switch. Not `true` (or missing): the feature is off, whatever the list says, and the list is kept.                                                   |
| `embedAuth.allowedHostOrigins` | Origins (scheme, host, port, no path) of the sites that may show iHub in a frame, at most 50. Empty: the feature is off, as the switch alone does nothing. |

- Use HTTPS on both sites. The session cookie is `Secure`.
- Register nothing new at the identity provider: the popup uses the redirect address iHub already
  has.
- While the list is set, iHub's pages are sent with `Content-Security-Policy: frame-ancestors
  'self' <your origins>`, so **no other site can show iHub in a frame**. A site that shows iHub
  and is not on the list, such as a Teams tab, stops working: add it.
- Reverse proxies must not add their own `X-Frame-Options` or `frame-ancestors` header that
  contradicts the list.

### What people see

1. The frame shows iHub's sign-in. With one OIDC provider, there is no redirect: they click the
   provider's button.
2. A pop-up window opens. If they are signed in at the provider already, it closes by itself;
   otherwise they sign in there.
3. The frame continues. If their browser blocks pop-ups, the frame says so and asks them to allow
   them for the iHub address.

Signing out in the frame ends the frame's session. It does not end the session at the identity
provider.

### How it works

```mermaid
sequenceDiagram
    participant F as Frame (iHub)
    participant P as Popup (iHub)
    participant I as Identity provider
    participant S as iHub server

    F->>F: Make a verifier, keep it in memory, hash it
    F->>P: Open /embed-auth/complete?challenge=hash
    P->>I: Sign in (top-level window)
    I->>S: Callback, session cookie of the popup
    P->>S: POST /api/auth/embed-codes/_issue (challenge)
    S-->>P: One-time code (60 s, once)
    P->>F: postMessage(code), only to iHub's own origin
    F->>S: POST /api/auth/embed-codes/_redeem (code, verifier)
    S-->>F: Set-Cookie authTokenEmbed (HttpOnly, Partitioned)
```

- The code is worth nothing without the verifier, which never left the frame, and works once.
- The session cookie is `HttpOnly`: no script can read it, and no token is ever in a response
  body, in `localStorage` or in a URL. Another site cannot make the browser send it.
- The cookie is `Partitioned`: the browser keeps it per top-level site and sends it only while iHub
  is shown by the site it was set for. It is `SameSite=None`, which gives up the protection `Lax`
  gives against forged requests, so iHub honours it only for requests the iHub page itself made
  (`Sec-Fetch-Site: same-origin`, or an `Origin` that is iHub's own). Anything else is answered as
  if the cookie were not there.
- The cookie lasts as long as the session it was made from, and has a name of its own
  (`authTokenEmbed`), so it never clashes with the `authToken` cookie of a visit to iHub.

### Limits

- This is the way to sign in to a frame of a **different site**. Local and LDAP sign-in keep their
  session only in a frame on the same site as iHub; in a frame of another site the browser drops
  that cookie and the person is back at the login.
- The popup needs a way back to the frame. If an identity provider or a browser policy cuts that
  link (`Cross-Origin-Opener-Policy`), the popup says it cannot return and the sign-in does not
  complete. Opening iHub in its own tab always works.
- A sign-in that names the user on every request (a reverse proxy, an API client) has no session to
  hand over and needs no cookie.
- Other flows that send the frame to a provider, such as connecting an integration, still need a
  tab of their own.
- Signing out in iHub in its own tab does not end the session of a frame. It ends when it expires
  or at **Sign out** in the frame.

---

## iHub inside iFinder: hosted mode and colours

From iFinder 6.10, iHub inside iFinder keeps its chat panel and shows iFinder's colours. You do not
need to set anything in iHub for it, unless you want iHub to keep its own colours.

iFinder opens iHub with these parameters:

```text
?embed=true&mode=family&sidebar=true&header=false&footer=false&hostTheme=1&hostOrigin=https://ifinder.example.com
```

**Hosted mode** (`mode=family`). iFinder's app bar is already on the page, so iHub hides its own
rail with the logo, the account menu and the language and dark-mode buttons. The Chat panel stays:
people reach **New chat**, their apps, their recent chats, **Projects**, **Scheduled tasks** and
**Library** (where they are on) and the links from `header.links`. In the admin the Admin panel
takes its place, with **Home** and **Chat** at the top as the way back. People without admin rights
who open an admin address see the Chat panel there. iHub uses its light colours. Other embeds work
as before: `header=false` still hides the panel there.

**iFinder's colours** (`hostTheme=1`). iFinder sends its current colours, its font and its
**Enhanced Accessibility** setting to iHub, and sends them again when they change. iHub uses them at
once, without a reload. Until they arrive, iHub shows neutral greys for at most one second.

- iHub takes colours only from the sites under **Admin → Integrations → iHub in another site**,
  while that switch is on. Without that list, iHub takes them only from its own address, for example
  when a reverse proxy serves iFinder and iHub under one host name.
- If a colour would make text hard to read, iHub keeps its own colour for that part.
- **Enhanced Accessibility** in iFinder switches on enhanced contrast in iHub.
- Values you set under **Admin → UI Customization → Theme & styles → CSS variables**
  (`theme.cssVariables`) still win over iFinder's colours.

### Settings

Open **Admin → Integrations → iHub in another site**, section **Colours of the site**:

| Setting | Key in `platform.json` | Default |
| --- | --- | --- |
| **Take the colours of the site that shows iHub** | `embedAuth.hostTheme`: `follow` or `ignore` | `follow` |
| **Other fonts the site may use** | `embedAuth.hostThemeFonts`: font names | none: Lato, Inter, Arial and Helvetica are always allowed |

A font the site asks for must also load in iHub, for example through custom CSS. With an older
iFinder that sends no colours, iHub shows its own colours after one second. The message format for
developers is in [Design tokens](design-tokens.md#host-theme-bridge).

---

## Notes for hosts

- Embed mode only controls what iHub renders and stores. Whether a browser lets your site frame
  iHub is decided by the `Content-Security-Policy: frame-ancestors` / `X-Frame-Options` headers that
  iHub or your reverse proxy sends: allow the host's origin there. With
  [OIDC sign-in in a frame](#signing-in-inside-a-frame), iHub sends that header itself, from
  `embedAuth.allowedHostOrigins`.
- iFinder 6.9.1 and later embeds iHub out of the box and always sends `embed=true`; see
  [iHub inside iFinder](iFinder-Integration.md#ihub-inside-ifinder).
- The [Nextcloud embed](nextcloud-embed.md) uses the same mode; it switches it on itself and does
  not need the parameter.
- Deployments under a sub-path work as usual: `https://example.com/ihub/apps/translator?embed=true`.
