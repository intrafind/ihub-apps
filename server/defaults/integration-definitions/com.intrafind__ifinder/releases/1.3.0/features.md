# iFinder 1.3.0

- iFinder's own search page inside iHub. Turn on **Search page in iHub** (`searchUiEnabled`) and signed-in users whose groups grant this installation get the app **Document search**. A group that does not grant all apps also needs this app (**Admin → Groups**). It opens the iFinder search, the result list and the iAssistant next to the iHub sidebar.
- iHub signs users in to it: the page gets a token for the signed-in user from `POST /api/integrations/ifinder/search-ui/_token`, as iHub's own iFinder calls do. A token iHub signs lives up to five minutes and is renewed before it expires.
- The page loads the web UI from iFinder itself (`/js/entrypoint.js`, `/configs/config.json`), so it always matches the iFinder version. Set **iFinder web UI address** (`searchUiUrl`) when iFinder serves it somewhere other than the base URL.
- The page shows iHub's colours, font and corners by default, and follows every change to iHub's theme (light mode). **Colours of the search page** (`searchUiColors`) set to _iFinder's colours_ keeps iFinder's own theme.
- iFinder must allow requests from iHub's address: add it to `searchbar.api.cors.whitelist` in iFinder.
- iFinder must accept iHub's tokens from the browser: turn on its OAuth2 resource server (`intrafind.security.auth.enable-oauth2-resource-server`).
- Off by default; installations move to 1.3.0 without a migration and no action shows as changed.
