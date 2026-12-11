# Appendix D: iHub inside iFinder takes iFinder's colours (host theme bridge)

Status: draft for discussion · Date: 2026-12-10

## Goal

When iHub runs in iFinder's iHub view, it shows iFinder's current colours, font and focus ring, including every change the iFinder admin made. An admin who changes iFinder's styling changes the embedded iHub too, with no second configuration in iHub and no rebuild of either product.

## How iFinder customers style iFinder today

Customers override iFinder's design tokens, not individual classes. The theme project `ifinder/webapp/searchbar-theme/app/theme/css/custom-overrides.scss` is one `:root { … }` block with about 80 `--ifs-*` custom properties: primary and secondary colours, the grey ramp, text colours, borders, focus, semantic colours, link and highlight colours. The defaults live in `ifinder/webapp/searchbar/app/styles/properties/css-color.css`, `css-typography.css` and `css-radius.css`.

So the browser already knows iFinder's final values: `getComputedStyle(document.documentElement).getPropertyValue('--ifs-primary-color')` returns the customer's value if they set one, and the default otherwise. That is what the bridge sends.

## Why `postMessage`

| Option | Works across sites | Follows changes live | Verdict |
|---|---|---|---|
| iHub reads the parent's styles directly | Only if iFinder and iHub share one origin, which is rare | Yes | No: blocked by the same-origin policy in most installs |
| iFinder passes colours in the frame URL | Yes | No: only at load; long URLs; values end up in logs and history | No |
| iHub's server fetches iFinder's compiled theme CSS | Yes | No: polling, and the compiled `JST.css` is not a stable format | No |
| **iFinder sends its token values with `postMessage`** | Yes | Yes | **Yes** |

The same pattern already exists in iHub for the Nextcloud embed (`client/src/features/nextcloud-embed/utilities/nextcloudSelectionBridge.js`): an origin-checked `postMessage` channel from the host page.

## Message protocol (version 1)

Both sides only accept messages of the shapes below and ignore everything else.

**1. iHub → iFinder: ready.** iHub sends this once its listener is registered, so a theme sent before the frame finished loading is never lost.

```js
window.parent.postMessage({ type: 'ihub:host-theme-ready', version: 1 }, hostOrigin);
```

`hostOrigin` is one of the origins the iHub admin allowed (see Security). iHub learns it from the `hostOrigin` frame parameter, which iFinder sets to `location.origin`. iHub sends nothing if that origin is not on the list.

**2. iFinder → iHub: theme.** Sent in reply to `ready`, and again whenever the values change.

```js
frame.contentWindow.postMessage(
  {
    type: 'ihub:host-theme',
    version: 1,
    colorScheme: 'light',            // iFinder has no dark mode today
    enhancedAccessibility: false,    // iFinder's avatar-menu setting
    tokens: {
      '--ifs-primary-color': 'hsla(130, 48%, 35%, 1)',
      '--ifs-primary-color__hover': 'hsla(130, 48%, 32%, 1)',
      '--ifs-font-color__standard': 'hsla(214, 10%, 27%, 1)',
      // … the keys of the mapping table below, as computed on iFinder's page
    },
  },
  iHubOrigin // the origin of iHub.url, never '*'
);
```

iFinder sends the computed values, not the raw `var(...)` text, so references such as `--ifs-tab-color: var(--ifs-primary-color)` arrive resolved.

## Mapping onto iHub's tokens

iHub's token layer (phase 1) names its roles after iFinder's, so the mapping is one line per role. iHub derives everything not in the table (hover, pressed, tints, dark values) from these with `color-mix`, as it does for its own theme. When iFinder sends an explicit value, for example `--ifs-primary-color__hover`, that value wins over the derived one.

| iFinder token | iHub token | Notes |
|---|---|---|
| `--ifs-primary-color` | `--if-primary` | Main button, active marker, send button |
| `--ifs-primary-color__hover`, `__active` | `--if-primary-hover`, `--if-primary-pressed` | Optional; derived if absent |
| `--ifs-primary-color-light` | `--if-primary-subtle` | Question bubble, citation chips, selection |
| `--ifs-primary-color-light__active` | `--if-primary-subtle-strong` | Hover on tinted items |
| `--ifs-font-color__primary` | `--if-primary-fg` | Green text and links on tint |
| `--ifs-secondary` | `--if-secondary` | |
| `--ifs-page-color-background` | `--if-bg`, `--if-surface` | |
| `--ifs-grey__lightest` | `--if-sunken`, `--if-subtle` | Panels, composer at rest |
| `--ifs-font-color__dark` | `--if-fg-strong` | Headings |
| `--ifs-font-color__standard` | `--if-fg` | Body text |
| `--ifs-font-color__light` | `--if-fg-muted` | |
| `--ifs-font-color__lightest` | `--if-fg-subtle` | Placeholders |
| `--ifs-border-color` | `--if-border` | Decorative |
| `--ifs-control-border-color` | `--if-border-control` | Form controls (3:1) |
| `--ifs-focus-color` | `--if-focus` | Focus ring |
| `--ifs-source-title` | `--if-link` | |
| `--ifs-hit-title-visited` | `--if-link-visited` | |
| `--ifs-keyword-highlight` | `--if-highlight` | Cited passages |
| `--ifs-semantic-success__dark`, `-info__dark`, `-warning`, `-error` | `--if-success`, `--if-info`, `--if-warning`, `--if-danger` | |
| `--ifs-semantic-info__light`, `-error__light` | `--if-info-subtle`, `--if-danger-subtle` | |
| `--ifs-font__standard` | `--font-sans` | Only names from an allowlist (see Security) |
| `--ifs-border-radius` | `--radius-md` | Controls |
| `--ifs-modal__wrapper-background-color` | `--if-scrim` | |

The list of keys is fixed in both products. A new key is a protocol change: iHub ignores keys it does not know, so iFinder can add keys before iHub uses them.

## What iHub does with the message

1. **Check the sender.** `event.source === window.parent`, and `event.origin` is in the allowed host origins. Otherwise ignore the message.
2. **Check the shape.** `type`, `version === 1`, `tokens` a plain object with at most 64 entries, each key from the mapping table.
3. **Validate every value.**
   - Colours must pass `CSS.supports('color', value)`.
   - Lengths must pass `CSS.supports('border-radius', value)`.
   - Every value is at most 128 characters long and contains no `url(`, `;`, `{`, `}` or `\`.
   - The font family must consist only of names from an allowlist: the fonts iHub ships (Lato, Inter), generic families, and names the admin adds.
   - An invalid value is dropped, and iHub keeps its own value for that token.
4. **Apply.** iHub writes the values with `style.setProperty()` on a dedicated rule, `:root[data-host-theme]`, in its own stylesheet. It never builds CSS text from the values. The host layer sits above iHub's own theme and below the admin's `cssVariables` escape hatch, so an iHub admin can still pin a value.
5. **Guard contrast.** iHub recomputes the critical pairs: body text on the page background, white on the primary fill, primary text on the primary tint, and the focus ring on the page background. When a pair falls below WCAG AA, iHub uses its derived fallback for that role and says so on the console, without the values. This stops a customer colour from making the embedded iHub unreadable.
6. **Follow the host's mode.** `colorScheme: 'light'` forces iHub's light theme while embedded. `enhancedAccessibility: true` switches on iHub's high-contrast variant.
7. **Avoid a flash.** With `hostTheme=1` in the frame URL, iHub renders neutral greys until the first theme message arrives, for at most 1 second. After that it falls back to its own theme.

## What iFinder does

A small addition to `searchbar/app/js/components/views/AppIHub/AppIHub.ts` and `services/ihub/IHubService.ts`:

- Add `hostTheme: 1` and `hostOrigin: location.origin` to the frame parameters (`iHub.params` in `default-config.js`), so admins can turn it off.
- On `ihub:host-theme-ready` from the frame's window, checked against the origin of `iHub.url`, read the computed `--ifs-*` values of the mapping table from `document.documentElement` and post them.
- Post again, debounced to 200 ms, when the values change:
  - a `MutationObserver` on `<html>` attributes (classes and style) and on `<head>` children (a theme stylesheet added or replaced);
  - the Enhanced Accessibility toggle, which already broadcasts on a channel (`views/AppBar/AvatarMenu/AvatarMenu.ts:89`).
- Send only when the values differ from the last message.

Estimated size: about 100 lines plus tests, for the iFinder Apps team. The bridge needs no change to iFinder's theme project: every existing customer theme works as it is.

## What the iHub admin controls

- **Admin → Integrations → iHub in another site** (`embedAuth.hostTheme`): `follow` (default once released) or `ignore`. With `ignore`, iHub keeps its own colours inside iFinder. The page already holds the list of sites that may show iHub.
- **Allowed host origins:** the bridge reuses the list of origins that may frame iHub (`embedAuth.allowedHostOrigins`, `server/utils/hostOrigins.js`). An install without that list accepts the theme only from its own origin, which covers a reverse proxy that serves both products under one host.
- **Font allowlist:** extra font names the host may ask for. The font itself must still load in iHub (`theme.fontFamily` and custom CSS).

## Security

- **No CSS injection.** Values are validated one by one and applied with `setProperty`, never concatenated into a stylesheet. `url(...)`, `expression`, `;` and braces are refused, so a host cannot load resources or add rules.
- **No exfiltration.** The protocol is one-way for data: iHub sends only `ready`, which carries no user or page information.
- **Origin pinned on both sides.** iFinder posts to the origin of `iHub.url`; iHub accepts only allowed origins and `window.parent`.
- **A compromised host can only change colours.** The contrast guard keeps text readable. It cannot hide iHub's AI notices, because those do not depend on host values.

## Observability

- **Metric:** none. A counter `ihub.embed.host_theme.messages` was planned and dropped: the messages arrive in the browser, and iHub has no route for browser telemetry. It can follow as its own issue if operators need it.
- **Log:** a browser console `debug` line per message, with the outcome from the closed set `applied | rejected_origin | rejected_shape | partially_invalid | contrast_fallback` and the number of dropped keys, never values, origins or token names.
- **Operator view:** "Is the bridge working?" is answered on **Admin → Integrations → iHub in another site** (following on, host origins listed) and by iHub taking iFinder's colours.

## Tests

- **Unit:** the validator accepts every value in iFinder's `css-color.css` and the sample theme; it rejects `url()`, `expression`, `;`, braces, long values, unknown keys and unknown fonts.
- **Unit:** origin and source checks; version mismatch; the contrast guard with IntraFind navy and with a pale yellow primary.
- **End-to-end (iHub):** a test host page frames iHub, sends a theme, changes `--ifs-primary-color`, and asserts that the send button and question bubble change colour. The page also includes one allowed and one disallowed origin.
- **iFinder (Jest):** `AppIHub` posts on `ready`, re-posts on a change, does not re-post the same values, and never posts to `*`.

## Rollout

- **Phase 1 (token layer)** is the prerequisite: without tokens, there is nothing in iHub to map onto.
- **Phase 3** ships the bridge on both sides, together with the hosted mode that keeps the chat panel. Older iFinder versions that send no theme get iHub's own theme after the 1-second timeout.
- **Release notes:**
  - iHub: a feature entry for admins ("iHub inside iFinder now follows iFinder's colours").
  - iFinder: an AsciiDoc entry for the new `iHub.params` keys.

## Open questions

1. A standalone iHub takes an iFinder theme by import, and later by sync from a read-only iFinder address (README, "How the new look ships"). Should the sync and this bridge share one key list as a documented contract?
2. Should other hosts be able to use the protocol (portals, intranets), with iHub's own `--if-*` names as keys? If so, the keys should be documented as a public contract.
3. Some customers also override iFinder classes directly, not only tokens. Those changes are not carried over. Is that acceptable, or should iFinder sample the computed colour of a few key elements (the primary button, the active tab) as a fallback?
