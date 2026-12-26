# @intrafind/ihub-app

The iHub Apps UI as the custom element `<ihub-app>`, for web applications that talk to an iHub
server.

```js
import '@intrafind/ihub-app';
// or lazily, e.g. in a React component's useEffect:
import('@intrafind/ihub-app');
```

```html
<ihub-app api-base="https://ihub.example.com" style="display:block;height:100vh"></ihub-app>
```

- `api-base` (required): the absolute `http(s)` address of the iHub server, with its base path if it
  has one.
- `path`: the page of the app to open, such as `/apps/translator`.
- `mode`: the colour scheme, `light`, `dark` or `auto`. Without it, the user's saved choice.
- Bundlers (webpack, Vite, Next.js) emit all of the package's chunks and files (fonts, icons, the
  voice-mode files) into the host's build output: nothing to copy, nothing to configure.
- The iHub server must allow the host page's origin under **Admin → CORS**, and the host page must be
  on the same site as the iHub server (the session cookie is `SameSite=Lax`).

Documentation, setup and limits: `docs/ihub-app-element.md` in the iHub Apps repository.

Built from the iHub Apps repository with `npm run build:es`; do not edit `es/`.
For a page without a bundler, `npm run build:umd` writes `umd/`: the script `bundle.js` and the
folder `app/` that it loads (not part of the npm package).
