---
description: "The design tokens of the iHub client: names, Tailwind utilities, the ramp remap and how customer themes override them."
audience: developer
type: reference
---

# Design tokens

Use the semantic Tailwind utilities (`bg-primary`, `text-fg-muted`, `border-line`) in new code instead of palette classes such as `bg-indigo-600` or `text-gray-500`. They read design tokens, so a customer theme and a future look reach your component without a code change.

The tokens live in `client/src/styles/tokens.css`. `client/tailwind.css` imports it, and every entry stylesheet imports `tailwind.css`, so the web app, the Outlook add-in, the browser extension and the Nextcloud embed all have the same tokens.

## How a colour reaches the screen

```
ui.json theme.*  ──/api/theme.css──▶  --ih-*   (only values an admin changed)
                                         │
tokens.css  ────────────────────────▶  --if-*   (semantic tokens, light and dark)
                                         │
tailwind.css @theme inline  ────────▶  --color-*  ──▶  bg-primary, text-fg, …
```

- `--ih-*` is the customer input. The server emits a variable only when its value differs from the shipped value (`STOCK_THEME_VALUES` in `shared/theme/themeDefaults.js`) and is a valid CSS colour (`isSafeCssColor` in `shared/theme/contrast.js`; the admin save refuses other values with `400 VALIDATION_FAILED`). A shipped value means "not customised". So `--ih-*` may be missing: CSS that needs a colour reads the `--if-*` tokens, which always exist.
- `--if-*` is the semantic layer. Each token reads its `--ih-*` input where there is one, with the standard value as the fallback: `--if-primary: var(--ih-primary, #4f46e5)`.
- `@theme inline` turns each token into a Tailwind colour, so utilities, opacity modifiers (`bg-primary/30`) and `dark:` variants work.

## Tokens and utilities

The standard ("Classic") values equal what the shared components used before the tokens, so a stock install looks the same.

| Token | Utility | Classic light | Classic dark | Customer input |
| --- | --- | --- | --- | --- |
| `--if-bg` | `bg-bg` | white | gray-900 | `backgroundColor` |
| `--if-sunken` | `bg-sunken` | gray-50 | gray-900 | derived from `backgroundColor` |
| `--if-sunken-hover` | `bg-sunken-hover` | gray-100 | gray-800 | derived from `backgroundColor` |
| `--if-surface` | `bg-surface` | white | gray-800 | `surfaceColor` |
| `--if-surface-raised` | `bg-surface-raised` | white | gray-800 | |
| `--if-surface-muted` | `bg-surface-muted` | gray-50 | gray-700 | derived from `surfaceColor` |
| `--if-surface-inset` | `bg-surface-inset` | gray-50 | gray-900 at 30 % | derived from `surfaceColor` |
| `--if-subtle` | `bg-subtle` | gray-100 | gray-700 | derived from `surfaceColor` |
| `--if-subtle-strong` | `bg-subtle-strong` | gray-200 | gray-600 | derived from `surfaceColor` |
| `--if-track` | `bg-track` | gray-200 | gray-700 | derived from `surfaceColor` |
| `--if-control` | `bg-control` | white | gray-700 | derived from `surfaceColor` |
| `--if-control-hover` | `bg-control-hover` | gray-50 | gray-600 | derived from `surfaceColor` |
| `--if-control-hover-strong` | `bg-control-hover-strong` | gray-100 | gray-600 | derived from `surfaceColor` |
| `--if-fg` | `text-fg` | gray-900 | gray-100 | `textColor` |
| `--if-fg-strong` | `text-fg-strong` | gray-900 | white | `textColor` |
| `--if-fg-item` | `text-fg-item` | gray-800 | gray-100 | `textColor` |
| `--if-fg-emphasis` | `text-fg-emphasis` | gray-800 | gray-200 | `textColor` |
| `--if-fg-secondary` | `text-fg-secondary` | gray-700 | gray-300 | `textColor` |
| `--if-fg-secondary-strong` | `text-fg-secondary-strong` | gray-700 | gray-200 | `textColor` |
| `--if-fg-muted-strong` | `text-fg-muted-strong` | gray-600 | gray-300 | `textMutedColor` |
| `--if-fg-tertiary` | `text-fg-tertiary` | gray-600 | gray-400 | `textMutedColor` |
| `--if-fg-muted` | `text-fg-muted` | gray-500 | gray-400 | `textMutedColor` |
| `--if-fg-placeholder` | `placeholder-fg-placeholder`, placeholders | gray-500 | between gray-400 and gray-300 (4.7:1 on a gray-700 field) | `textMutedColor` |
| `--if-fg-subtle` | `text-fg-subtle`, `placeholder-fg-subtle` | gray-500 | gray-400 | |
| `--if-fg-disabled` | `text-fg-disabled` | gray-400 | gray-500 | |
| `--if-border` | `border-line` | gray-200 | gray-700 | derived from `surfaceColor` |
| `--if-border-control` | `border-line-control` | gray-500 | gray-400 | derived from `surfaceColor` |
| `--if-border-subtle` | `border-line-subtle` | gray-100 | gray-700 | derived from `surfaceColor` |
| `--if-primary` | `bg-primary` | `#4f46e5` | `#4f46e5` | `primaryColor` |
| `--if-primary-hover` | `bg-primary-hover` | `#4338ca` | `#4338ca` | `primaryDark` |
| `--if-primary-pressed` | `bg-primary-pressed` | primary-800 | primary-800 | |
| `--if-primary-fg` | `text-primary-fg` | primary-600 | primary-400 | |
| `--if-on-primary` | `text-on-primary` | white | white | |
| `--if-primary-subtle` | `bg-primary-subtle` | primary-50 | primary-900 at 30 % | |
| `--if-primary-subtle-strong` | `bg-primary-subtle-strong` | primary-100 | primary-900 at 50 % | |
| `--if-nav-active` | `bg-nav-active` | primary-50 | primary-900 at 30 % | derived from `backgroundColor` |
| `--if-fg-nav-active` | `text-fg-nav-active` | gray-700 | gray-300 | derived from `backgroundColor` |
| `--if-nav-active-strong` | `bg-nav-active-strong` | primary-100 | primary-900 at 50 % | derived from `backgroundColor` |
| `--if-nav-active-primary` | `text-nav-active-primary` | primary-600 | primary-400 | derived from `backgroundColor` |
| `--if-nav-active-primary-strong` | `text-nav-active-primary-strong` | primary-700 | primary-300 | derived from `backgroundColor` |
| `--if-nav-active-primary-badge` | `text-nav-active-primary-badge` | primary-700 | primary-300 | derived from `backgroundColor` |
| `--if-secondary` | `bg-secondary` | `#10b981` | `#10b981` | `accentColor` |
| `--if-focus` | `ring-focus` | primary-500 | primary-500 | |
| `--if-link` | `text-link` | primary-600 | primary-400 | |
| `--if-link-visited` | `text-link-visited` | = link | = link | |
| `--if-highlight` | `bg-highlight` | amber-100 | amber-700 at 40 % | |
| `--if-success`, `-subtle` | `text-success`, `bg-success-subtle` | green-700, green-50 | green-400, green-900 at 30 % | |
| `--if-info`, `-subtle` | `text-info`, `bg-info-subtle` | blue-600, blue-50 | blue-400, blue-900 at 20 % | |
| `--if-warning`, `-subtle` | `text-warning`, `bg-warning-subtle` | amber-700, amber-50 | amber-400, amber-900 at 20 % | |
| `--if-danger`, `-strong`, `-subtle` | `text-danger`, `text-danger-strong`, `bg-danger-subtle` | red-600, red-800, red-50 | red-400, red-300, red-900 at 30 % | |
| `--if-danger-fill`, `-fill-hover` | `bg-danger-fill`, `hover:bg-danger-fill-hover` | red-600, red-700 | red-600, red-700 | |
| `--if-button-secondary-bg`, `-bg-hover` | `bg-button-secondary`, `hover:bg-button-secondary-hover` | white, gray-100 | gray-700, gray-600 | derived from `surfaceColor` (as `--if-control`) |
| `--if-button-secondary-fg` | `text-button-secondary-fg` | gray-700 | gray-200 | `textColor` (as `--if-fg-secondary-strong`) |
| `--if-button-secondary-border` | `border-button-secondary-border` | gray-300 | gray-600 | derived from `surfaceColor` |
| `--if-star` | `text-star` | yellow-500 | yellow-500 | |
| `--if-scrim` | `bg-scrim` | black at 50 % | black at 70 % | |
| `--if-font-sans` | `font-sans`, body text | Inter (variable font) | Inter (variable font) | |
| `--if-radius-control` | `rounded-control` | 6px | 6px | |
| `--if-leading-prose` | `leading-prose` | 1.75 | 1.75 | |

Two tokens are deliberately darker than the gray the components used before, for WCAG AA: `--if-fg-subtle` (placeholders; gray-400 was 2.60:1 on white, gray-500 is 4.84:1) and `--if-border-control` (field borders; gray-300 was 1.47:1, gray-500 is 4.84:1; in dark mode gray-400 is 5.64:1 on gray-800). `--if-danger-fill` stays a dark red in dark mode, because `--if-danger` turns light there and white text on it would fail.

Every colour token also works with the other colour utilities (`text-`, `border-`, `ring-`, `fill-`, …) and with opacity modifiers. The border utilities are named `line` because `border-border` would read badly.

### When to use which

Replace a palette pair only when both its light and dark value equal the token's Classic value. Otherwise the screen changes. Common pairs:

| Before | After |
| --- | --- |
| `bg-indigo-600 hover:bg-indigo-700` | `bg-primary hover:bg-primary-hover` |
| `text-indigo-600 dark:text-indigo-400` | `text-primary-fg` |
| `text-gray-900 dark:text-gray-100` | `text-fg` |
| `text-gray-500 dark:text-gray-400` | `text-fg-muted` |
| `bg-white dark:bg-gray-800` | `bg-surface` |
| `bg-white dark:bg-gray-900` | `bg-bg` |
| `border-gray-200 dark:border-gray-700` | `border-line` |
| `focus:ring-indigo-500` | `focus:ring-focus` |

Convert text and its background together. The surface, fill, text and border tokens follow the customer's colours, so a customer can make a card dark and its text white:

- Use the text tokens only where the background behind the text is a token too (`bg-bg`, `bg-surface`, `bg-control`, `bg-subtle`, …), including hover and focus fills. On a fixed background, keep the fixed text pair.
- Use `bg-surface` only when everything on it uses tokens: text, inputs (`bg-control`, `border-line-control`, `text-fg`), buttons and their hover fills. A panel that shows content from other components keeps `bg-white dark:bg-gray-800`; `Modal` does so by default, and a dialog whose content uses tokens passes `surfaceClassName="bg-surface"`.
- A "derived" fill is a Classic shade until the admin changes the colour it comes from. Then `/api/theme.css` mixes it from that colour and the text colour (`DERIVED_FILL_VARIABLES` in `shared/theme/themeCss.js`).
- The active sidebar row uses the pair `bg-nav-active` and `text-fg-nav-active`. On a changed page colour, the fill is the primary colour mixed 12 % into the sidebar fill. The text is the text colour if it reaches 4.5:1 on that fill, else gray-900 or white, whichever stands out more. If neither reaches 4.5:1, the text is black. The sidebar's navigation items and rail buttons use primary-coloured text (`text-nav-active-primary`, `text-nav-active-primary-strong`) on `bg-nav-active`. Badges use `text-nav-active-primary-badge` on `bg-nav-active-strong` (20 % primary). On a changed page colour, each of these texts is the primary colour, mixed towards black or white until it reaches 4.5:1 on its own fill. A translucent page colour is estimated as the browser shows it: the fill keeps the page colour's alpha and is shown over the sidebar.
- The derived control border (`--ih-border-control`) moves towards the text colour until it reaches 3:1 against the surface and the control fill (WCAG 1.4.11). If no mix does, it is the text colour.
- If the admin changes the text, surface or page colour but not the muted text colour, the muted text (`--ih-text-muted`, and with it `text-fg-tertiary` and `text-fg-muted-strong`) is mixed from the text colour and the surface instead of falling back to Classic grey. The mix aims at 4.5:1 on the surface, the page and the sunken fill. If no mix reaches it, the muted text is the text colour itself, which can still be below 4.5:1 (for example white text on a dark surface over an unchanged white page).
- A `cssVariables` override of a theme colour (`ih-primary`, `ih-text`, …) must be a CSS colour or a `var()` reference such as `var(--brand)`; the save rejects anything else.

The Style Editor warns when the text colour does not stand out from the surface colour.

## Buttons

Use `Button` from `client/src/shared/components/Button.jsx` for every new button. Its colours come from the tokens above, so you never write colour classes for a button.

| Prop | Values | Default |
| --- | --- | --- |
| `variant` | `primary` (`bg-primary`, `text-on-primary`), `secondary` (the `--if-button-secondary-*` tokens: in Classic white with a gray border; a look can set a fill and a transparent border), `ghost` (transparent, `text-fg-muted`), `danger` (`bg-danger-fill`, white) | `primary` |
| `size` | `sm` (at least 32px), `md` (at least 36px), `icon` (36px square) | `md` |
| `disabled` | sets `disabled` and `aria-disabled`; clicks do nothing | `false` |
| `loading` | sets `aria-busy` and `aria-disabled`, shows a spinner, keeps the label | `false` |
| `as` | another element or component, for example `'a'` or react-router's `Link` | `'button'` |
| `type` | the type of a `<button>` | `'button'` |

Every other prop (`onClick`, `aria-*`, `title`, `ref`) goes to the element. `className` is for layout (`w-full`, margins), not colours. An `icon` button needs an `aria-label`; in development a missing one logs a warning. The radius is `--if-radius-control`; the focus ring is 2px `--if-focus` (`--if-danger` on `danger`) with a 2px offset. Every variant has a 1px border, transparent unless the variant colours it, so a one-line `md` button is 38px high, as the shared dialogs' buttons were.

```jsx
import Button from '../../shared/components/Button';

<Button variant="secondary" onClick={onCancel}>{t('common.cancel', 'Cancel')}</Button>
<Button type="submit" loading={saving}>{t('common.save', 'Save')}</Button>
<Button variant="ghost" size="icon" aria-label={t('common.close', 'Close')}>
  <XMarkIcon className="h-5 w-5" aria-hidden="true" />
</Button>
```

A button that must stay focusable while it cannot act (a dialog's Confirm that waits for typed text) passes `aria-disabled="true"` instead of `disabled`, and its handler ignores the click. `buttonClassName({ variant, size })` returns the classes for an element that cannot render `Button` itself.

`ConfirmDialog`, `SecretRevealDialog` and the chat's rating dialog use it, and the primary buttons of `ModelDetailsPopup` and `ShortLinkDetailsPopup`. Their Close buttons stay as they are: their Classic look matches no variant. Other buttons move over as their code is touched.

## Colour classes in new code

A pull request may not add palette colour classes (`bg-indigo-600`, `text-gray-500`, `dark:hover:border-red-300/50`, …) to the client. The **Palette Colour Classes** check (`.github/workflows/palette-classes.yml`) fails and marks each new class on the changed line. Use the semantic utilities in [Tokens and utilities](#tokens-and-utilities) instead.

- **What is checked:** added lines in `client/src/**/*.{js,jsx,ts,tsx}` and in `client/office/`, `client/extension/` and `client/nextcloud/`, without their comments. The utilities `bg`, `text`, `border` (also `border-t` and the other sides), `ring`, `ring-offset`, `inset-ring`, `outline`, `fill`, `stroke`, `from`, `via`, `to`, `divide`, `placeholder`, `decoration`, `accent`, `caret`, `shadow`, `inset-shadow` and `text-shadow` with any Tailwind palette hue (also `mauve`, `olive`, `mist`, `taupe`) and a shade, with variants and opacity.
- **What is not new:** a class a removed line of the same file had. Editing a line (`text-[10px]` to `text-xs`), moving a class within a file or renaming the file passes; moving a class into another file counts as new. `black`, `white` and arbitrary values (`bg-[#fff]`) are not palette classes.
- **Admin pages:** the admin surfaces are fixed (white, gray-800), so their text keeps fixed pairs. Use the admin roles: `text-admin-fg dark:text-admin-fg-dark` (gray-900/100), `text-admin-fg-secondary dark:text-admin-fg-secondary-dark` (gray-600/400), `text-admin-fg-muted dark:text-admin-fg-muted-dark` (gray-500/400), `text-admin-fg-body dark:text-admin-fg-body-dark` (gray-700/300), `hover:bg-admin-hover dark:hover:bg-admin-hover-dark` (gray-50/800), `hover:bg-admin-hover-strong dark:hover:bg-admin-hover-strong-dark` (gray-100/700), `bg-admin-inset dark:bg-admin-inset-dark` (gray-50/800), `dark:bg-admin-field-dark` (gray-700), `divide-admin-divider dark:divide-admin-divider-dark` (gray-100/800) and `admin-accent` for the selected state and primary buttons.
- **No token fits:** if a colour has no semantic role yet (a chart series, a third-party brand colour), add the comment `palette-ok: <reason>` to the line. A bare `palette-ok` without a reason does not count. If the role is common, propose a token instead.

Run it locally before you push; it compares your working tree with the merge base:

```bash
npm run lint:palette                      # against origin/main
npm run lint:palette -- --base origin/dev # against another branch
```

## The ramp remap

`--color-indigo-50 … 950` point at `--if-primary-50 … 950`, and `--color-gray-50 … 950` at `--if-gray-50 … 950`. The Classic values are the ones these classes had before: Tailwind v3 indigo (950 is Tailwind v4's), and Tailwind v4's default gray. So existing `indigo-*` and `gray-*` classes keep their look, and a customer primary colour moves every `indigo-*` shade with it.

When an admin sets a primary colour (`theme.primaryColor`, or `ih-primary` under CSS variables), `/api/theme.css` also emits the derived ramp: steps 50–500 mix the primary with white, 800–950 with black, in OKLab; 600 is the primary and 700 the hover colour. The recipe is in `shared/theme/primaryRamp.js` (`buildPrimaryRamp(sourceVariable)`), so client code that receives a colour at runtime can derive the same ramp.

## Which value wins

Every layer uses a higher selector specificity than the one before, so the order of the stylesheets does not matter:

| Layer | Selector | Specificity | Source |
| --- | --- | --- | --- |
| Token defaults | `:root`, `[data-theme='dark']` | 0,1,0 | `client/src/styles/tokens.css` |
| Admin theme | `html:root`, `html[data-theme="dark"]` | 0,1,1 | `ui.json` `theme.*`, `/api/theme.css` |
| Imported iFinder theme, light only | `html:root:not(:where([data-theme="dark"], [data-contrast="more"]))` | 0,1,1 | `ui.json` `theme.imported`, `/api/theme.css` |
| Host theme | `:root[data-host-theme]`, `:root[data-host-theme-pending]` | 0,2,0 | a host such as iFinder, [host theme bridge](#host-theme-bridge) |
| CSS variables | `html:root:root:not([data-theme="dark"])`, `html:root:root[data-theme="dark"]` | 0,3,1 | `theme.cssVariables` (light mode only), `theme.darkMode.cssVariables` |

The CSS is built in `shared/theme/themeCss.js` (`generateThemeCSS`), which the Style Editor also uses for its "Generated CSS" preview. Its ETag is a hash of the served CSS.

`client/index.html` loads `/api/theme.css` at once with a static `<link id="ih-theme-css">`; the other surfaces add the link on start. The admin's custom CSS (`customStyles.css`) is not part of `/api/theme.css`. The client adds it as the last `<style>` in `<head>`, after the `/api/theme.css` link, and a `MutationObserver` keeps it last when lazy chunks add stylesheets (`client/src/shared/theme/loadThemeStylesheet.js`). The web app does this through `useThemeStyles()` in `UIConfigProvider`. The Outlook add-in, the browser extension and the Nextcloud login gate call `loadEmbeddedTheme()` from their entry files, and set `<html data-surface="office|extension|nextcloud">`.

## Imported iFinder theme

**Admin → UI Customization → Theme & styles → Import iFinder theme** reads an iFinder theme file and stores its values as `--if-*` tokens in `ui.json` `theme.imported.tokens` ([how admins use it](ui.md#import-your-ifinder-theme)). The same mapping and validator serve the host theme bridge and the iFinder sync later:

- `shared/theme/ifinderTokens.js`: the 28 iFinder keys (`IFINDER_TOKEN_KEYS`, identical to iFinder's `HOST_THEME_TOKEN_KEYS` in `searchbar/app/js/services/ihub/hostTheme.ts`), the map onto `--if-*` tokens, `validateIfinderTokens()`, `validateImportedTokens()` and the contrast guard `guardContrast()`.
- `shared/theme/ifinderThemeImport.js`: `parseIfinderTheme()` (only `--ifs-*` declarations directly in a `:root` or `html` rule; last one wins; whole-value `var(--ifs-…)` references resolved) and `importIfinderTheme()`.
- `shared/theme/importedTheme.js`: how the stored tokens join the admin layer, used by `/api/theme.css` and the Style Editor's preview.

The validator refuses more than 64 entries, unknown keys, values longer than 128 characters, and values with `url(`, `;`, `{`, `}`, `\`, `/*` or `expression`. Colours must be plain CSS colours (`isSafeCssColor()` in `contrast.js`; in the browser also `CSS.supports('color', …)`), the radius a length in `px`, `rem`, `em` or `%`, and the font only names from the allowlist (Lato, Inter, Arial, Helvetica, the generic families, plus names a caller passes). An explicit hover or pressed colour stays its own token, so it wins over the derived one. `currentColor` is refused, and the roles the contrast guard checks take only opaque colours it can measure (hex, `rgb()`, `hsl()`, names); anything else is refused as `unmeasurable`.

The contrast guard (`GUARDED_PAIRS`) checks, in light mode and in both looks: body text on the page, on cards, on grey panels and on the primary tint; headings, secondary and placeholder text, links and visited links on the page; white on the primary, its hover and pressed colours; primary text on the page and on the tint; each status colour on the page and on its tint (4.5:1 each); the focus ring and control borders on the page (3:1). For a failing pair it drops one imported role (foreground first; the primary with its hover and pressed colours, the page with the surface) when the colour left in place passes, else every imported role of the pair, and runs again until nothing changes. A ratio it cannot measure fails. Where the look's own pair is lower than the minimum (Classic's placeholder grey and control border), the import only has to match the look, and an imported background is not blamed. iFinder's own green text on its tint (4.17:1) and its warning orange on white (3.52:1) are dropped this way. The editor runs the guard before **Apply**, `/api/admin/ui/config` refuses a save with a token that fails it (`400`, code `contrast` per token), and `/api/theme.css` runs it again on what is stored.

How `/api/theme.css` writes the tokens:

| Imported tokens | Written as | Modes |
| --- | --- | --- |
| `--if-primary`, `--if-primary-hover`, `--if-secondary`, `--if-bg`, `--if-surface`, `--if-fg`, `--if-fg-muted` | the matching `--ih-*` input, as if the admin had set `primaryColor`, `primaryDark`, `accentColor`, … | like those colours: the primary (with the derived ramp) and the secondary in both modes, page and text colours in light mode only |
| `--if-font-sans`, `--if-radius-control` | themselves, under `html:root` | both |
| all others | themselves, under the light-only selector | light, and not with enhanced contrast |

A `theme.*` colour the admin changed wins over the imported token of the same role. With an own `primaryColor`, the whole imported primary family is dropped (`PRIMARY_FAMILY` in `importedTheme.js`: primary, hover, pressed, primary text and both tints). The import applies only while `features.intrafindLook` is on (`generateThemeCSS(theme, { importEnabled })`), like the editor that shows it.

## Host theme bridge

When iHub runs in a frame of iFinder 6.10 or later, iFinder sends its design tokens with
`postMessage` and iHub applies them live. Admins read [Embed mode](embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours);
this is the protocol, version 1. Code: `client/src/features/embed/` (`hostThemeRequest.js`,
`hostThemeProtocol.js`, `hostThemeBridge.js`); iFinder's side is
`searchbar/app/js/services/ihub/hostTheme.ts`.

**Frame parameters:** `embed=true&hostTheme=1&hostOrigin=<the host page's origin>`. iHub keeps the
request in the tab's `sessionStorage` (`ihubHostTheme`).

**1. iHub → host, once its listener is registered:**

```js
window.parent.postMessage({ type: 'ihub:host-theme-ready', version: 1 }, hostOrigin);
```

iHub sends it only when `hostOrigin` is allowed: one of `hostTheme.allowedOrigins` of
`GET /api/configs/platform` (the `embedAuth.allowedHostOrigins` in force), or iHub's own origin when
that list is empty. With `embedAuth.hostTheme: "ignore"` iHub sends nothing.

**2. host → iHub, in reply and on every change:**

```js
frame.contentWindow.postMessage(
  {
    type: 'ihub:host-theme',
    version: 1,
    colorScheme: 'light',
    enhancedAccessibility: false,
    tokens: { '--ifs-primary-color': 'hsla(130, 48%, 35%, 1)' /* … */ }
  },
  iHubOrigin
);
```

**Key list contract.** `tokens` keys are `IFINDER_TOKEN_KEYS` in `shared/theme/ifinderTokens.js`,
the same 28 keys as iFinder's `HOST_THEME_TOKEN_KEYS`; the mapping onto `--if-*` is the table in
[Imported iFinder theme](#imported-ifinder-theme). iHub ignores a key it does not know, so a host may
add keys first. A key is never renamed or removed without a new protocol version.

**What iHub checks, in order:**

| Check | Failing message |
| --- | --- |
| `type` is `ihub:host-theme` | ignored, not counted |
| `event.source === window.parent` and `event.origin` allowed | ignored (`rejected_origin`) |
| `version === 1`, `tokens` a plain object of at most 64 entries, `enhancedAccessibility` a boolean if sent | ignored (`rejected_shape`) |
| every value: `validateIfinderTokens()` with `CSS.supports`, fonts from the allowlist plus `embedAuth.hostThemeFonts` | that value dropped (`partially_invalid`) |
| `guardContrast()` on the critical pairs | that role dropped, iHub's value stays (`contrast_fallback`) |

**How it is applied.** The accepted values go with `style.setProperty()` into the one rule
`:root[data-host-theme]` of `<style id="ihub-host-theme">`; iHub never builds CSS text from them.
In light mode the host's colours also feed the customer-theme inputs (`--ih-primary`, `--ih-bg`,
`--ih-surface`, `--ih-text`, …) and everything `/api/theme.css` derives from them
(`buildThemeVariables()` in `shared/theme/themeCss.js`): the fills on the host surface, a control
border with 3:1, and muted and secondary text with 4.5:1. A value the host sends itself, such as
its muted text colour, wins over the derived one. With a primary colour, iHub also sets the
derived ramp (`buildPrimaryRamp('--if-primary')`) and, unless sent, the hover colour. In dark mode only the font and the radius apply; with enhanced
contrast the font, the radius and a darker primary (`--if-host-primary`). A later message replaces
the rule. `colorScheme: 'light'` forces light; `enhancedAccessibility` sets the contrast preference
to `more` or `auto`. Until the first message, `data-host-theme-pending` shows neutral greys, for at
most one second.

**Telemetry.** The outcome of each message goes to `console.debug` with counts only, never a value,
token name or origin. The browser sends no telemetry, so there is no server metric for it.

## Component tokens

A few component shapes are tokens too, so a look can change them without a code change. The Classic values are what the components used before.

| Token | Utility | Classic | IntraFind | Used by |
| --- | --- | --- | --- | --- |
| `--if-radius-composer` | `rounded-composer` | 16px | 12px | The chat composer (`ChatInput.jsx`) |
| `--if-radius-card` | `rounded-card` | 8px | 12px | App cards (`AppCard.jsx`) |
| `--if-scrim-modal` | `bg-scrim-modal` | gray-600 at 50 % | `--if-scrim` | The backdrop of `Modal.jsx` |
| `--if-nav-marker` | (in `AppSidebar.jsx`) | 0px | 4px | The inset bar on the active sidebar row |
| `--if-nav-active-weight` | (in `AppSidebar.jsx`) | 500 | 600 | The label weight of the active sidebar row |
| `--if-focus-width` | | 2px | 2px, 3px with enhanced contrast | The IntraFind focus outline |
| `--if-shadow-xs` … `--if-shadow-2xl` | `shadow-xs` … `shadow-2xl`, `shadow` | not set: Tailwind's defaults | iFinder's elevation e1 (`xs`, `sm`, `shadow`), e2 (`md`, `lg`), e3 (`xl`, `2xl`) | Every shadow |
| `--if-action`, `-hover`, `-fg`, `-ring` | `bg-action`, `hover:bg-action-hover`, `text-action-fg`, `focus:ring-action-ring` | blue-600, blue-700, white, blue-500 | primary, primary-hover, on-primary, focus | Blue action buttons and focus rings of the admin and settings pages |
| `--if-chip`, `--if-chip-fg` | `bg-chip text-chip-fg` | blue-100 / blue-800; dark blue-900 at 50 % / blue-300 | primary-subtle / primary-fg | Tag chips (groups, models, resources) |
| `--if-neutral-control`, `-hover`, `-fg` | `bg-neutral-control` … | gray-200, gray-300, gray-800 in both modes | dark: `#2d3339`, `#3c4248`, `#e9ebec` | The round back button of the chat header |
| `--if-primary-text`, `--if-primary-text-300` … `-800` | `text-primary`, `text-admin-accent`, `text-indigo-300` … `text-indigo-800` | = the fill (`--if-primary`, `--if-primary-N`) | light: the primary with 15–25 % black; dark: with 55–60 % white | Primary-coloured text. The fills (`bg-indigo-600`, `bg-primary`) keep the ramp, so a light look colour stays readable as text (4.5:1 on white, the greys and the primary tints) |
| `--if-border-default` | (the preflight border colour) | gray-200 in both modes | dark: `--if-border` | Borders without a colour class |
| `--if-button-secondary-*` | `variant="secondary"` of `Button` | white, gray-300 border; dark gray-700, gray-600 border | `--if-subtle` fill, `--if-subtle-strong` on hover, `--if-fg` text, no border | Secondary buttons |

Tailwind writes a shadow's value into each utility, so `client/tailwind.css` makes every shadow size read `var(--if-shadow-<size>, <Tailwind's value>)`. Classic sets no shadow token, so the fallback, with its `--tw-shadow-color` hook, applies and a shadow colour such as `shadow-gray-900/20` still tints it. In the IntraFind look a shadow colour does not tint.

Use `bg-action` for a new action that is blue today only where the screen around it uses blue actions; new code uses `bg-primary`.

## Looks

A look is one set of token values. There are two:

- **Classic**: today's indigo, Inter, radii and shadows (`tokens.css`).
- **IntraFind**: iFinder's green and greys, Lato, soft shadows, 12px cards and composer, and an outer focus ring (`client/src/styles/looks/intrafind.css`).

`<html data-look="intrafind">` switches the page to IntraFind. No component is forked: the look changes token values only.

### How the look is chosen

| Input | Where |
| --- | --- |
| `features.intrafindLook` | Internal switch (`internal: true` in `server/featureRegistry.js`, so not on **Admin → Features**). Off by default; nightly, demo and test builds turn it on with the environment variable `IHUB_FEATURES__INTRAFIND_LOOK=true` ([IHUB_* overrides](environment-variables.md#features)). With it off, every install is Classic. |
| `ui.json` `theme.look` | `intrafind` or `classic`, picked under **Admin → UI Customization → Theme & styles → Look**. A missing key means `intrafind`. |

The server resolves both (`resolveLook()` in `shared/looks.js`), writes the result into `<html data-look>` of the `index.html` it serves (`server/routes/staticRoutes.js`), and sends it as `look` with `GET /api/configs/ui`. The web app writes it to `<html data-look>` in `UIConfigContext` and caches it as `ih-look`, so the pre-paint script in `client/index.html` sets it before the next first paint. The Outlook add-in, the browser extension and the Nextcloud embed set it in `loadEmbeddedTheme()`, which also links `fonts/Lato/lato.css`. The sign-in page (`client/src/auth-gate/auth-gate.css`) has its own IntraFind values. In embed mode the cache lives in `sessionStorage`, like the dark-mode choice.

The paired fill and text tokens (`--if-surface-muted`, `--if-control`, `--if-sunken-hover`, `--if-fg-secondary`, `--if-fg-tertiary`, `--if-fg-placeholder`, `--if-border-subtle`, `--if-danger-fill`, …) have IntraFind values too: iFinder's greys in light and dark, and 7:1 text with enhanced contrast. As in Classic, the fills derived from a customer page or surface colour (`--ih-*`) win over them.

### Specificity

The IntraFind rules keep specificity (0,1,0), like the Classic defaults, and come later in the stylesheet, so they win over Classic and lose to every customer layer: `/api/theme.css` (0,1,1) and `theme.cssVariables` (0,3,1). A customer's primary colour therefore turns the IntraFind look into the customer's colour too. The selectors are not tied to `:root`, so a box with `data-look` (the look picker's preview) shows a look inside the page. `tokens.css` has a matching `:where([data-look='classic'])` rule for Classic boxes.

### Enhanced contrast

People who need more contrast switch on **Enhanced contrast** in the account menu or with the eye button next to the light/dark switch (`ContrastToggle`, shown in the IntraFind look only; the account menu is hidden in proxy and anonymous-only modes). It applies to the IntraFind look only; Classic keeps its `prefers-contrast` rules in `App.css`. The choice is stored per browser as `ih-contrast` (`auto`, `more`, `standard`; `auto` follows the system's `prefers-contrast: more`) and written as `<html data-contrast="more">` (`client/src/utils/contrastPreference.js`). It darkens text to 7:1 (the text tokens and the grey and primary ramp steps the UI uses as text: `gray-500`, `gray-600`, dark `gray-400` and `indigo-400`), control borders to 4.5:1, widens the focus outline to 3px and underlines links in running text.

Enhanced contrast wins over a customer's page, surface and text colours: it sets the IntraFind page and surface colours together with the darker text, in light and dark mode, because dark text on a customer's dark surface would be unreadable. The fills derived from a customer colour (`--ih-surface-muted`, `--ih-subtle`, …) are mixed from the page and text tokens, so they follow. The active sidebar row uses the look's own fill and text pair (`--if-nav-active*`), not the one `/api/theme.css` picked for the customer page colour. A customer primary is darkened, not replaced. `look-contrast.test.jsx` checks the documented pairs on customer page and surface colours too.

The IntraFind focus ring is an outline on `:focus-visible`. Elements with `tabindex="-1"` (headings and panels that a script focuses) keep the ring utilities their components give them.

### Keeping the look readable

`shared/looks.js` holds the resolved IntraFind values and the colour pairs the look promises (`LOOK_CONTRAST_PAIRS`). `tests/unit/client/look-contrast.test.jsx` checks every pair in light, dark and both enhanced variants against WCAG 2.2 AA (text 4.5:1, control borders and focus 3:1; enhanced: text 7:1, control borders 4.5:1), and that the values in `intrafind.css` match `shared/looks.js`. Change both files together. `tests/e2e/looks.spec.js` (`npm run test:e2e:looks`) checks the computed colours, the font, the focus outline and axe's colour contrast in the browser.

### Fonts

Lato 2.015 is self-hosted in `client/public/fonts/Lato/` (Regular, Italic, Medium, Semibold, Bold, Bold Italic) and declared in `lato.css`, which `index.html` links next to Inter. A browser downloads a face only when a page uses it, so a Classic page loads no Lato. The files are not subset; the README in that folder says why. The Outlook add-in, the browser extension and the Nextcloud embed link `lato.css` at runtime from the iHub server. The extension loads the fonts from another origin; a server that sends no CORS header for fonts leaves it on the system font.

## Contrast

`shared/theme/contrast.js` parses colours, computes WCAG contrast and estimates `color-mix(in oklab, …)`. `shared/theme/themeContrast.js` uses it for the warnings in **Admin → UI Customization → Theme & styles**: white on the primary colour, primary-coloured text on the page, and text on the surface, in light and dark mode. It reads hex, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()` and named colours; a colour outside sRGB is clipped to it. A pair with a colour it cannot read (`color()`) is listed as not checked. A `cssVariables` override of a checked colour (`ih-primary` …) replaces it in its own mode; a `var()` override is listed as not checked.

## Browser support

`color-mix()` in OKLab needs Chrome 111, Firefox 113 or Safari 16.2. Older browsers show an opaque colour where the Classic look has a translucent tint (for example `dark:bg-indigo-900/30`), and cannot show the shades derived from a customer primary colour.
