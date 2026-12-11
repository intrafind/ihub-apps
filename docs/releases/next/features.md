# Features — Unreleased

## Outlook add-in: the bundled Office.js copy now gets updates

**For:** admins · **Available:** on by default

If you set **Admin → Office Integration → Office.js Source** to **Bundled copy**, the Outlook add-in
now uses a current version of Microsoft's Office JavaScript library. Before, the bundled copy was
frozen at an old version and never received fixes.

- iHub now builds the Outlook part of Microsoft's library into the add-in. It still needs no
  network access, and it is updated with every iHub release.
- The iHub download is about 85 MB smaller, because the old full copy is no longer included.
- The other Office.js sources work as before.

**Learn more:** [Outlook add-in](../../outlook-add-in.md#networks-that-block-microsofts-cdn)

## Integrations: iFinder's search page inside iHub

**For:** admins · **Available:** off by default

Your users can now search iFinder without leaving iHub. Turn on **Search page in iHub** on the
iFinder installation under **Admin → Integrations** (`searchUiEnabled`). Signed-in users whose
groups may use iFinder then find **Document search** in the sidebar. It opens iFinder's own search page, with the results and the
iAssistant, next to the iHub sidebar.

- iHub signs users in to iFinder. There is no second sign-in.
- The page comes from your iFinder server, so it always matches your iFinder version.
- iFinder must allow iHub's address: add it to `searchbar.api.cors.whitelist` in iFinder.

**Learn more:** [iFinder inside iHub](../../iFinder-Integration.md#ifinder-inside-ihub)
