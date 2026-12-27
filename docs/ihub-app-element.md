---
description: "Put the iHub UI into another web application as the custom element <ihub-app>, talking to an iHub server."
audience: developer
type: how-to
---

# The ihub-app Element

The iHub UI can run inside another web application's page as a custom element, delivered as the npm
package `@intrafind/ihub-app`. The page belongs to the host application; the element talks to an
iHub server through its API:

```html
<script type="module">
  import '@intrafind/ihub-app';
</script>

<ihub-app api-base="https://ihub.example.com" style="display:block;height:100vh"></ihub-app>
```

Unlike [embed mode](embed-mode.md), there is no iframe: the UI is part of the host page.

In an application built with a bundler (webpack, Vite, Next.js), import the package where the
element is used; the bundler then puts all of iHub's files into the application's own build output,
with nothing to copy or configure:

```jsx
useEffect(() => {
  import('@intrafind/ihub-app'); // loaded when the component mounts
}, []);

return <ihub-app api-base="https://ihub.example.com" style={{ display: 'block', height: '100vh' }} />;
```

For a page without a bundler, see [Use it without a bundler](#use-it-without-a-bundler).

> **Status:** early. The package is built and can be packed (`npm pack`), but it is not published to
> a registry yet. See [Limits](#limits) before using it beyond a test.

## Use it without a bundler

Every iHub server provides the UI for other pages. Add one script from your iHub server to the page:

```html
<script src="https://ihub.example.com/packages/ihub-app/umd/bundle.js" defer></script>

<ihub-app api-base="https://ihub.example.com" style="display:block;height:100vh"></ihub-app>
```

The server provides two forms of the same UI. Use one of them:

| Address on the iHub server             | How the page loads it                                |
| -------------------------------------- | ---------------------------------------------------- |
| `/packages/ihub-app/umd/bundle.js`     | `<script src="…" defer></script>`                    |
| `/packages/ihub-app/es/ihub-app.js`    | `<script type="module" src="…"></script>` or `import` |

- If you run iHub from a source checkout with `npm run dev`, build the files first: `npm run build:umd`
  for `bundle.js`, `npm run build:es` for the ES module. Without this, the addresses return 404.
- The UI always has the version of the iHub server. An upgrade of the server also upgrades the pages
  that use it.
- The browser loads only the parts that the opened page needs. There is no stylesheet to add.
- Allow the page's origin under **Admin → CORS**. This applies to the API and to these files.
- If the page uses `https`, the iHub server must too.
- `bundle.js` sets `window.IhubApp.ready`, a promise. It is fulfilled when the page can use the
  `<ihub-app>` element, and rejected when the script could not be loaded. It does not say whether the
  app itself has started.

To serve the files from another web server, run `npm run build:umd` or `npm run build:es` and copy
the whole folder `packages/ihub-app/umd/` or `packages/ihub-app/es/`. The folder can have any path.
On an update, replace the whole folder: files in `assets/` have a new name when they change.

The [server setup](#set-up-the-ihub-server) and the [limits](#limits) are the same for every form.

## Attributes

| Attribute  | Required | Value                                                                                                                                                                                                                             |
| ---------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-base` | yes      | Address of the iHub server, as an absolute `http(s)` URL; with the deployment's base path if it has one (`https://host.example.com/ihub`). Without a valid address the element shows an error and loads nothing. |
| `path` | no | The page of the app to open, such as `/apps/translator`. Applied each time the element starts; without it, the app opens the page in the URL hash, or its start page. |
| `mode` | no | The colour scheme: `light`, `dark` or `auto` (follows the operating system). `family` is light. Applied each time the element starts and saved like a click on the dark-mode toggle; without it, the app uses the user's saved choice, or `auto`. |

The address is the same for the whole page: the first element sets it. A later element with another
`api-base` keeps the first server and logs a warning. Changing the attribute after the element has
started has no effect.

The host gives the element its size (for example `height: 100vh`, or a flex item). Routes of the
app are kept in the URL hash (`#/apps/translator`), so the host's own path never changes.

## Set up the iHub server

The host page calls the iHub API from another origin, so the iHub server must allow it:

1. **CORS**: add the host page's origin, such as `https://portal.example.com`, to the allowed
   origins under **Admin → CORS** (`cors.origin` in `platform.json`; takes effect at once). Keep
   _credentials_ on.
2. **Session cookie**: sign-in uses iHub's session cookie, which is `SameSite=Lax`. Browsers send it
   when the host page and the iHub server are on the **same site**: the same registrable domain, any
   port or subdomain (`portal.example.com` → `ihub.example.com`, or `localhost:8001` →
   `localhost:3000`). A host on another site is not supported yet.

## Signing in

The element shows iHub's sign-in dialog inside itself when nobody is signed in. Local and LDAP
accounts sign in there. Sign-in methods that navigate the page (OIDC providers, Windows
authentication) are not shown inside the element: they would take the host's page away. Sign in
on the iHub server's own page first; the session then applies to the element too (same site).

## Try it locally

1. Start iHub with `npm run dev` (UI on `http://localhost:5173`, API on `http://localhost:3000`).
2. Build the package: `npm run pack:embed` writes
   `packages/ihub-app/intrafind-ihub-app-<version>.tgz`. Install it in the host project with
   `npm install <path to the .tgz>`.
3. Give the element the API's address: `<ihub-app api-base="http://localhost:3000">`.
4. Add the host page's origin (for example `http://localhost:8001`) to `cors.origin`, under
   **Admin → CORS** or in `contents/config/platform.json` (then restart the server).

## How it works

- `ihub-app.js` (about 6 KB) only registers the element. When the first element connects, it reads
  `api-base`, points the app's requests (API, streams, WebSocket, theme) at that server and only
  then loads the app's chunks. Everything the app needs, React included, is bundled: the host may
  use another React version, or none.
- The host's bundler takes the package apart like its own code: every chunk is referenced as
  `import('./…')` and every other file (fonts, icons, the voice-mode files, workers) as
  `new URL('./…', import.meta.url)`, which webpack, Vite and Next.js follow and emit into the host's
  build output under its own public path. The SVG logos are inlined as `data:` URLs instead:
  Create React App turns every SVG a script references into a React component. The CSS is injected by the chunks that use it, so it
  arrives with them. A page without a bundler can serve the package's `es` folder as it is.
- From the iHub server come only the API, the theme stylesheet and uploaded files (`/uploads/…`,
  such as a logo an admin uploaded).
- The package build checks its output (`client/vite-plugins/vite-plugin-bundler-friendly.js`) and
  fails on anything a host's bundler would get wrong, such as a URL built from `import.meta.url` at
  runtime.
- The element renders into the light DOM (no Shadow DOM). Removing it unmounts the app; moving it
  keeps the app and its state.
- **Styles stay inside the element.** The package build
  (`client/vite-plugins/postcss-scope-to-element.js`) rewrites every CSS rule, Tailwind's base
  styles included, so that it only matches inside `<ihub-app>`: `input` becomes
  `input:where(ihub-app *)`, and the tokens on `:root` are defined on the element. `:where()` keeps
  the specificity, so iHub looks the same and the host page keeps its own look. Dialogs, drawers and
  menus render into the element too (`PortalContainerContext`); they use `position: fixed`, so they
  still cover the whole viewport.

## Limits

- iHub still sets attributes on `<html>`: `lang`, `data-theme`, `data-look`, `data-surface`. A host
  whose own styles depend on those follows iHub's dark mode and look.
- Not scoped: the admin's custom CSS from the iHub server, and the fonts and animations (`@font-face`, `@keyframes`), which are global by nature.
- Dialogs cover the whole host page unless an element of the host around `<ihub-app>` has a
  `transform`, `filter` or `contain`, which confines them to that element, or a `z-index` that puts
  host content on top of them.
- One iHub server and one app per page.
- A host's build includes all of iHub, about 500 chunks plus fonts and the voice-mode files; users
  download only what they use. In a Vite host's development server, add
  `optimizeDeps: { exclude: ['@intrafind/ihub-app'] }` if the voice mode or the PDF worker do not
  load. Next.js: import the package inside `useEffect`, as in the example above. A static import fails
  while the server prerenders the page, also in a `'use client'` component.
- Hash routes: a host that uses the URL hash for its own routing conflicts with the element.
- Same-site hosts only, and only local and LDAP sign-in inside the element (see above).
- The sign-in dialog is added as an inline `<script>`; a host page whose Content Security Policy
  forbids inline scripts cannot show it.

Source: `client/src/embed/` (entry and app start), `client/src/IhubAppElement.js` (the element),
`client/vite.embed.config.js` (the package build, `npm run build:es`),
`client/vite.embed.umd.config.js` (the build for pages without a
bundler, `npm run build:umd`).
