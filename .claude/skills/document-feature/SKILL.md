---
name: document-feature
description: Use when a new feature, improvement, bug fix, or breaking change has been implemented. Adds an entry to docs/releases/next/ so it appears in the in-product admin changelog ("What's New") — or decides, with reasons, that nothing needs one.
user-invocable: true
---

# Release Documentation

Admins read `docs/releases/` as **Admin → What's New**, decide from it what to do before and after
an upgrade, and forward entries to their users and management; the documentation website
publishes it under **Release notes**, and the iHub Support Bot answers from it. Every change that users, admins, operators or API developers can notice gets an entry there —
in `docs/releases/next/`, and nowhere else.

The writing rules — readers, plain English, templates, screenshots — are in
`docs/documentation-guidelines.md`. This skill applies them to release notes.

## Where Entries Go

Always `docs/releases/next/`. It holds the notes for everything that has not shipped in a tagged
release yet, in three files:

```
docs/releases/next/
  breaking-changes.md   Changes that require admin action during or after the upgrade
  features.md           New capabilities and improvements (admin-facing and end-user-facing)
  fixes.md              Corrections to behaviour that was already supposed to work
```

Numbered directories (`docs/releases/5.5.7/`) are frozen. They hold exactly what shipped in that
release and are created by the release pipeline from `next/` when the tag is cut. Never write into
one, never invent a version number, never read `package.json` to pick one — the tag decides.

If `next/` is missing (a fresh clone of an older branch), create it with the three files, each
holding only its heading:

```markdown
# Features — Unreleased
```

```markdown
# Fixes — Unreleased
```

```markdown
# Breaking Changes — Unreleased
```

## Should This Be Documented at All?

Decide before writing. Skip when the answer to any of these is no:

1. **Is it visible?** Refactors, dependency bumps, test changes, comment- or docs-only changes and
   internal renames are not. Neither is a detail no admin or user would ever notice.
2. **Did the behaviour ship?** A fix for something that only exists in `next/` — a feature merged
   since the last tag, or introduced earlier in the same PR — is not a fix anyone experienced.
   Do **not** add a `fixes.md` entry for it. If the fix changes what the reader should know (a
   renamed setting, a limit, a default), edit the feature's existing entry; otherwise there is
   nothing to write.
3. **Is it already covered?** Read the target `next/` file first. One entry per capability per
   release: a second PR on the same feature extends the existing entry — sharpen the title or the
   first sentence, add a bullet only within the length budget — rather than adding a
   near-duplicate. Three entries titled "Answer-source badge fixed
   for …" are one entry.

Being asked to run this skill is not a reason to write something. "Nothing to document" is a
valid outcome — say so, and say why.

## Choosing the File

Pick by what the reader gets, not by how the work was labelled or which branch it came from:

| The change…                                                                            | File                  |
| -------------------------------------------------------------------------------------- | --------------------- |
| lets someone do something they could not do before, or makes it faster or easier       | `features.md`         |
| makes something work that was supposed to work already, or closes a security hole      | `fixes.md`            |
| needs an admin, operator or developer to act before or after the upgrade               | `breaking-changes.md` |
| removes something, or changes a default, access, approvals or what users must confirm  | `breaking-changes.md` |
| resets data users will notice (counters, settings)                                     | `breaking-changes.md` |

- **One entry, one file.** A change that both fixes a bug and adds a capability goes wherever its
  headline belongs. A breaking change is always a breaking change, even when it is also a fix.
- **Nothing hidden in a bullet.** A feature that also changes a default, removes a setting or
  changes who is asked for approval gets a second, separate entry in `breaking-changes.md` for
  that part. Never write "nothing to do" above a change in behaviour.
- When it is genuinely ambiguous between feature and fix, ask: would an admin reading this be
  _relieved_ (fix) or _interested_ (feature)?

## Writing the Entry

The rules are in `docs/documentation-guidelines.md` → **Release notes**. Read that section before
you write. The short form:

- **One main reader** per entry: users, admins, operators or developers. Say it in the label line,
  the first line of the body:

  ```markdown
  **For:** users · **Available:** on by default
  ```

  Features add **Available:** (`on by default`, `off by default`, `preview, off by default`).
  Breaking changes add **Action:** (`required before upgrading`, `required after upgrading`,
  `recommended`, `none — behaviour changes`). Fixes carry only **For:**.
- **Title:** sentence case, at most 70 characters, no code, area prefix (`Chat:`, `Apps:`,
  `Projects:`, `Admin:` …), says what is true now. The title is the entry's anchor; keep it unique.
- **First sentence:** what the reader gets or must do, in words a business reader understands.
  Fixes start with the symptom the reader saw and quote the message verbatim (`>` block quote).
- **Length:** feature body about 120 words at most, fix 60, breaking change 180. At most four
  bullets. Anything longer goes into the topic page in `docs/`, linked as
  `**Learn more:** [Page](../../page.md#anchor)`.
- **Plain English:** sentences of 25 words at most, active voice, "you", present tense, the words
  of the UI and of `docs/glossary.md`. No internal names (run ledger, steer, worker thread, event
  loop, SDK versions, class or file names of the code).
- **UI path first, key second:** "**Admin → Features → Personal apps** (`features.userApps`)". Use
  the admin page names from the table in the guidelines. Entries for users name no keys.
- **Breaking changes** use the template: **Affects you if** (a checkable condition), what changes
  and why, **What to do** (numbered, with restart/backup where needed), **If you do nothing**,
  optionally **Also removed** and **Learn more**. API changes for developers are grouped per area
  with a before/now table, and every removed or renamed endpoint is named (CI looks for it).
- **Screenshot:** when the change is visible on the screen (features, and breaking changes that
  change the screen), add one cropped screenshot below the first paragraph, stored in
  `docs/assets/screenshots/releases/<area>-<what>.png`, with one-sentence alt text. Take it with
  `scripts/docs-screenshot.mjs` against the e2e server (see the guidelines → **Screenshots**). Never
  overwrite an existing file in `releases/`: those show earlier releases as they shipped. If you
  cannot run the app, write the entry and say in the PR that the screenshot is missing.
- Never start a line inside an entry with `#` or `##` outside a code fence — it would begin a new
  entry. Wrap at 100 columns.

## Order Inside a File

Entries are ordered by reader: **users, then admins, then operators, then developers**. Insert a
new entry at the end of its reader's group (an entry is in a group by its label line). Do not
reorder or rewrite other entries — except to extend the entry for the same capability.

Two entries are written when the release is cut, not per change: `## Highlights` (first in
`features.md`; What's New shows it as a panel above the breaking changes and does not count it as
a feature) and `## Upgrade checklist` (first in `breaking-changes.md`). When you add a
breaking change and `## Upgrade checklist` already exists in `next/`, add a row for it.

## Workflow

1. Read `docs/documentation-guidelines.md` → **Release notes** and the three files in
   `docs/releases/next/`.
2. Decide whether anything needs documenting (**Should This Be Documented at All?**).
3. Decide who the main reader is, and pick the file (**Choosing the File**).
4. Find out what the reader sees or must do: try the change in the app, read the UI texts, the
   topic page in `docs/` and the tests. Read the code only to check facts — do not describe it.
5. Write the entry from the template, or extend the existing entry for the same capability (keep
   it within the length budget: move detail into `docs/` rather than adding bullets).
6. Add the screenshot when the change is visible.
7. Check the entry against the checklist at the end of the guidelines.

## How Entries Become a Release

Creating a GitHub release for a tag runs `scripts/finalize-release-notes.js` in the release
workflows:

- The entries in `next/` at the tagged commit move to `docs/releases/<version>/` (only the files
  that have entries), and a commit lands on the default branch. Entries merged after the tag stay
  in `next/`.
- If `next/` has no entries, the release gets no directory and the changelog does not list it.
- `next/` is left in place with its three headings, ready for the next entry.

Details: `docs/release-process.md`.

## Plumbing

- `server/utils/releaseNotes.js` — parses the `##` entries and versions; shared by the endpoint,
  the release script and the tests.
- `server/routes/admin/changelog.js` — `GET /api/admin/changelog` (releases with counts) and
  `GET /api/admin/changelog/:version` (one release's entries).
- `client/src/features/admin/pages/AdminChangelogPage.jsx` — the page.
- `scripts/finalize-release-notes.js` — publishes `next/` under a tag.

A fourth section file would need `RELEASE_SECTIONS` in `releaseNotes.js`, the `SECTIONS` table in
the page and this document to know about it.
