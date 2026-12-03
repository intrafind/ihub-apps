---
description: "How translations are loaded and how to override individual keys."
audience: admin
type: how-to
adminPage: /admin/localization
---

# Localization

This document describes how server-side translations are loaded and how customers can override individual keys.

## Built-in Locale Files

Default translations are stored in the repository under the `shared/i18n/` directory. The browser loads them, merged with any overrides, from `GET /api/translations/{lang}` for the selected language only; they are not part of the startup bundle. The built-in files are kept as a lazily loaded fallback for when that endpoint is unreachable. Example:

```text
shared/i18n/en.json
shared/i18n/de.json
```

## Override Locale Files

Customers can override any of the built-in strings by creating files in `contents/locales/`. Only the keys that should be changed need to be present. For example, to change the application title in German:

```json
{
  "app": {
    "title": "Meine iHub Apps"
  }
}
```

Save this as `contents/locales/de.json`. During startup the server merges these overrides with the built-in locales.

## The Product Name and Tagline

The product name has three translation keys:

| Key                    | Shipped text                                     | Used for                                                       |
| ---------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| `product.nameShort`    | "iHub"                                           | Every text that names the product in a sentence: "iHub is busy", "the iHub server" |
| `product.nameAdditive` | "Apps"                                           | The bold second part of the header brand                       |
| `product.name`         | `$t(product.nameShort) $t(product.nameAdditive)` | The full name: site title, footer copyright, PWA name          |

Every text that mentions the product refers to one of them, as `$t(product.nameShort)` or
`$t(product.name)`, which i18next fills in from the same file. Override the short name and the
additive, and the name changes everywhere:

```json
{
  "product": {
    "nameShort": "Acme",
    "nameAdditive": "Assistant"
  }
}
```

`product.name` follows the two parts. Override it as well to give the full name its own wording
(`"name": "Acme AI Assistant"`); the texts that use the short name keep "Acme".

Use the same references in your own overrides (`"Welcome to $t(product.name)"`) instead of
spelling the name out. A key can refer to any other key the same way.

The header tagline ("by IntraFind") is `product.tagline`, and the footer line ("© 2026 IntraFind
Software AG. All rights reserved.") is `footer.legal`, which takes the current year as `{{year}}`.
The shipped `header.tagline` and `footer.text` in `contents/config/ui.json` point at them as
`$t(product.tagline)` and `$t(footer.legal)`; text you type into those fields instead, or an empty
value, takes their place.

The shipped site title (`title`), apps list title (`appsList.title`), logo text
(`header.logo.alt`) and PWA name (`pwa.name`) refer to `product.name` the
same way. The header brand refers to the two parts: `header.titleLight` is `$t(product.nameShort)` and
`header.titleBold` is ` $t(product.nameAdditive)`; the PWA short name (`pwa.shortName`) is
`$t(product.nameShort)`. The client resolves `$t(key)` in the tagline, the footer text, the site title,
the header brand, the logo text and the apps list title. The server also resolves it in its error
messages. The server resolves it for the PWA manifest (`name`, `short_name`,
`description` and the `apple-mobile-web-app-title` tag) and for the sign-in screen, in the language of the
request (`Accept-Language`, then the platform default language, then English), from the built-in texts
plus your overrides. A text that resolves to nothing falls back to "iHub Apps", never to the key. An
installed PWA keeps the name it had when it was installed until it is installed again.

`contents/config/platform.json` refers to `product.name` the same way for the names the integrations
show: the display name of the Outlook add-in (`officeIntegration.displayName`), the browser extension
(`browserExtension.displayName`) and the Nextcloud embed (`nextcloudEmbed.displayName`), the name of
the Copilot agent (`copilotAgent.name`), and the default PDF watermark (`pdfExport.watermark.text`).
The Copilot agent description and its built-in instructions use `$t(product.nameShort)`. The server
fills in the name when it builds the add-in manifest, the extension and embed configuration, the
Copilot package and the PDF. Download the Outlook manifest and the Copilot package again after you
rename the product: an installed package keeps the name it was built with.

In the admin pages these fields offer **Use the product name (default)** or a custom text, and show
what the name resolves to. You never see or type the `$t(…)` reference itself.

Every text the end-user frontend asks for by key exists in the built-in English and German files, so
it can be overridden. A unit test (`tests/unit/client/translation-keys-exist.test.jsx`) fails when
a `t('some.key', …)` call uses a key that is not there. The admin area, the login gate (its own
table) and keys built at run time are not covered.

The built-in texts follow the [Glossary](glossary.md). A second test
(`tests/unit/client/retired-words.test.jsx`) fails when a built-in English or German text uses one
of the words iHub does not use. Your overrides are not checked.

## Merge Behaviour

1. The server loads the built-in file from `shared/i18n/{lang}.json`.
2. If an override file exists in `contents/locales/{lang}.json` it is loaded and merged into the base file.
3. When merging, keys from the override file replace the built-in values.
4. If the override contains keys that do not exist in the built-in file a warning is printed.

## Fetching Translations

Translations are served via the `/api/translations/:lang` endpoint. The language code must match one of the built-in locale files (e.g. `en` or `de`). Overrides are applied automatically.

## Client-side Language Detection

The client picks its UI language in this priority order (`client/src/services/i18nService.js`):

1. **`?language=de` URL parameter** — applied by `Layout.jsx` via `updateSettingsFromUrl()` (see `client/src/utils/integrationSettings.js`). Only the built-in languages are accepted; any other value is ignored. The value is also persisted to `localStorage` under `ihubIntegrationSettings`. With `?embed=true` it is kept in the tab's `sessionStorage` instead (see [Embed mode](embed-mode.md)).
2. **`localStorage.i18nextLng`** — the user's last explicit choice (e.g. via the language selector). Persists across reloads.
3. **`navigator.language`** — the browser's UI language. Used on the very first visit, when no localStorage value exists yet.
4. **`defaultLanguage`** from `contents/config/ui.json` (server-provided) — used as the final fallback.

### Iframe Embedding

When iHub is embedded in an iframe, the browser's `navigator.language` is forwarded into the iframe, so first-time visitors will see the browser's preferred language automatically. After that, the language stored in `localStorage.i18nextLng` wins on subsequent loads — even if the browser language changes — because that value represents a deliberate choice.

To force a language from the embedding page, you have two options:

**1. URL parameter (load-time):**

```html
<iframe src="https://ihub.example.com/?embed=true&language=de"></iframe>
```

Add `embed=true` when the frame is embedded: the language then applies to that tab only and nothing
is written to `localStorage`, so it does not change the language people see when they open iHub
directly. Without it the language is remembered in the browser. See [Embed mode](embed-mode.md).

**2. `BroadcastChannel` (runtime, cross-product):**

iHub publishes and listens on a same-origin [`BroadcastChannel`](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel) named `intrafind`. The channel is shared with other IntraFind products (iFinder, iAssistant, …), so changing the language anywhere keeps every product in sync.

Event shape:

```javascript
{ type: 'language-changed', language: '<locale>' }
```

The `type` field is **unprefixed** because the channel name already provides the namespace; future cross-product events will use the same channel and discriminate via `type`.

Behaviour:

- **iHub publishes** `language-changed` whenever its UI language changes (URL parameter, the in-app selector, or an inbound channel message).
- **iHub listens** for `language-changed` and switches its UI to the requested locale, persisting it to `localStorage.i18nextLng`.
- An inbound change does not bounce back onto the channel, so two products cannot loop on each other.
- BroadcastChannel is **same-origin by design**, so cross-origin host pages must reach iHub through the same domain — for example, by exposing iHub at `/ihub` behind a reverse proxy that also serves the host application.

Parent / sibling product example:

```javascript
// Send (host page or another IntraFind product on the same origin)
const channel = new BroadcastChannel('intrafind');
channel.postMessage({ type: 'language-changed', language: 'de' });

// Listen for changes from iHub or any other product on the channel
channel.addEventListener('message', event => {
  if (event.data?.type === 'language-changed') {
    console.log('IntraFind UI language is now', event.data.language);
  }
});
```

**Accepted language codes** follow the BCP 47 basic form: `en`, `de`, `en-US`, `pt-BR`. Invalid values are ignored with a console warning. Messages with any other `type` are passed through silently, so unrelated cross-product events on the same channel will not affect the language.

## German Terms in the Admin Area

The German admin area uses one term per concept. Use the same terms in overrides and in new
built-in texts, so a label, its hint and the documentation agree:

| Concept | German term | Not |
|---|---|---|
| Model provider (OpenAI, Anthropic, a local endpoint) | Anbieter (Admin → Modelle → Anbieter) | Provider |
| Sign-in provider (OIDC, LDAP) | OIDC-Anbieter, LDAP-Anbieter, Identitätsanbieter | OIDC-Provider, Identity Provider |
| Function a model can call | Tool (Tool-Aufruf, Tool-Nutzung) | Werkzeug |
| Person who signs in | Benutzer | Nutzer |
| Agent inbox | Posteingang | Inbox |

German text addresses the reader formally ("Wählen Sie …", never "Wähle …" or "du").

Every key the frontend asks for with a literal key, `t('admin.some.key', 'Default')`, must exist
in both `shared/i18n/en.json` and `shared/i18n/de.json`; the unit test
`tests/unit/client/translation-keys-exist.test.jsx` fails on a missing key with its file and line.
An override in `contents/locales/` can only change keys that exist there.

## Editing Overrides in the Admin UI

**Admin → Customization → Localization** has a *Translation overrides* section. Search by key or
text (for example `answerSource`) to find any label, edit it and save; *Reset to built-in* removes
the override again. Tick *Changed only* to list just the keys that have been changed. An unsaved
edit belongs to the language it was made in: switching the language shows that language's text,
and switching back brings the edit back. The language list shows how many unsaved edits each
language holds, and a note names the other languages with unsaved edits; save them before you
leave the page, or they are lost. Edits are written to
`contents/locales/{lang}.json` — the same files described above — so manual and UI edits
are interchangeable. Only keys that exist in the built-in locale can be overridden; keys in the
file that no longer exist are listed as "unknown key" so they can be reset.
