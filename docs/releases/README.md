# Release notes

The Markdown in this folder is the in-product changelog (**Admin → What's New**). The server reads
it at runtime (`server/routes/admin/changelog.js`) and every build ships it. The documentation
website shows the same notes under **Release notes**, one page per release:
`scripts/mdbook-release-notes.js` generates those pages when the site is built, so `SUMMARY.md`
does not list them.

- `next/` — notes for changes that have **not shipped in a tagged release yet**. This is the only
  directory to write to. Use the `/document-feature` skill; it knows the rules.
- `<version>/` — exactly what shipped in that release. The release pipeline creates it from
  `next/` when the release tag is created (`scripts/finalize-release-notes.js`), and it is frozen
  afterwards. A release that shipped nothing worth noting gets no directory. Prereleases
  (`v5.6.0-RC3`) are for testing only: they get no directory, and their entries stay in `next/` until
  the final release.

How to write an entry — readers, templates, length, screenshots — is in
[Documentation Guidelines → Release notes](../documentation-guidelines.md#release-notes).
Screenshots of release notes live in `docs/assets/screenshots/releases/` and are never replaced.

Links between the files of releases (`fixes.md#an-entry`, `../5.7.1/features.md#an-entry`) work
in both places: the website points them at the release's page.

Each directory holds up to three files — `breaking-changes.md`, `features.md`, `fixes.md` — and
each file is one `#` title followed by `##` entries. A `## Highlights` entry in `features.md` is the
release's summary: What's New and the website show it above the breaking changes, not as a
feature. `next/` always has all three files; a published release only has the files that have
entries.

`5.4.8` through `5.5.7` were reconstructed from git history in September 2026: their entries had
been written into a single `5.5.0/` folder while those releases were being tagged. Each entry now
sits under the first tag that contained the commit that added it.

`5.7.6` and `5.7.7` were split out of `5.7.8/` in December 2026: their release builds failed
before the step that publishes the notes, so `5.7.8` received the entries of all three releases.
Each entry now sits under the first tag that contained its change.
