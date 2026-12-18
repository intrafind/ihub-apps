---
description: "Show a pull request's change of the UI with screens and a short video: write a walkthrough journey, run it locally, and find what CI publishes."
audience: developer
type: how-to
---

# Walkthroughs: Screens and Video

A walkthrough shows what a pull request changes for a user or an admin. It is a short journey
through the UI, written once as a Playwright test. The test is played several times: once per
look for clean screenshots, and once more, slowly and with captions, for a video. CI publishes the
screens and the video as the pull request's workflow artifact, so a reviewer sees the change
without checking out the branch.

Every pull request that changes what a user or admin sees adds or updates a journey (`CLAUDE.md`,
"Show the Change in the PR"). The PR body then lists the screens in a "Screens and video" section
(the `pr-handling-guidelines` skill says how).

## What you get

A journey `tests/walkthrough/chat-with-an-app.walkthrough.js` writes to
`tests/walkthrough/output/chat-with-an-app/` (git-ignored):

| File | What it is |
| --- | --- |
| `screens/01-sign-in.png` | A screen in the desktop look: 1440×900, light, English, at 2× pixel density |
| `screens/01-sign-in.phone.png` | The same screen in another look (`phone`, `dark`, `de`) |
| `manifest.json` | One entry per screen: file, look, step, title, description, viewport, theme, language |
| `video/chat-with-an-app.mp4` | The video, H.264, with a caption bar per step and a ring around each click (`.webm` too) |
| `video/chapters.json` | The start second and caption of each step |
| `journey.json` | The journey's name, title, source file and looks |

The example journey is `tests/walkthrough/chat-with-an-app.walkthrough.js`: a user signs in, opens
the Chat app from the apps page, asks a question and gets the answer. Copy it to start your own.

## Write a journey

Create `tests/walkthrough/<name>.walkthrough.js` and call `defineWalkthrough()` from
`tests/walkthrough/kit.js`:

```js
import { expect } from '@playwright/test';
import { defineWalkthrough } from './kit.js';

defineWalkthrough({
  name: 'open-the-prompt-library',
  title: 'Open the prompt library',
  journey: async ({ page, d, t }) => {
    // 1 · Navigate and check what the step shows.
    await page.goto('/apps');
    await d.step(1, 'Open the prompt library from the sidebar');
    await d.click(page.getByRole('link', { name: t('sidebar.prompts') }));
    await expect(page).toHaveURL(/\/prompts$/);
    await d.pause();
    await d.shot({
      slug: '01-prompt-library',
      title: 'The prompt library',
      description: 'The prompts the user may use, with the search field and the categories.'
    });
  }
});
```

The journey gets four things:

- `page`: the Playwright page, already signed in as the demo admin (`admin`, password from
  `tests/config/demo-credentials.mjs`) unless you pass `user`.
- `d`: the director. It decides how a step is shown. Use it for everything the user does:
  - `d.step(n, caption)` at the start of each step. The caption is the text of the video's caption
    bar, a few words in the imperative ("Ask a question").
  - `d.click(locator)` and `d.type(locator, text)`. In the video the element gets a ring first, and
    text is typed key by key.
  - `d.point(locator)` rings an element without touching it ("this is the answer").
  - `d.pause()` holds the picture in the video, and lets transitions settle before a screenshot.
  - `d.shot({ slug, title, description })` takes a screen. The video takes none.
- `look`: the look it is played in (`id`, `viewport`, `theme`, `language`).
- `t(key)`: the UI text of the look's language from `shared/i18n/<language>.json`, so a locator
  works in English and German: `t('common.send')` is "Send" or "Senden".

The options of `defineWalkthrough()`:

| Option | Default | What it does |
| --- | --- | --- |
| `name` | (required) | The output folder and the video's file name: lower-case words joined by hyphens |
| `title` | (required) | What the journey shows, for the video and the job summary |
| `looks` | `[]` | Looks besides the desktop look: `phone`, `dark`, `de` |
| `video` | `true` | Record the video. Set `false` for a journey of one step |
| `user` | the local admin | The account signed in through the API before the page opens. Use `USER` from the kit for a user without admin rights, `null` to start signed out |
| `cleanup` | none | Runs after each play, also after a failed one, with the signed-in `request`: remove what the journey created, so the next look starts from the same state |

Each step also **asserts what it shows** with `expect`. A walkthrough that runs through is then one
the product really does, and a screen never shows a half-loaded page.

## Choose the looks

The desktop look (1440×900, light, English) is always played. Add the others when the change needs
them:

| Look | When | Viewport and settings |
| --- | --- | --- |
| `phone` | The layout changes | 390×844, touch, mobile layout |
| `dark` | Colours change | 1440×900, dark theme |
| `de` | Texts change | 1440×900, German |

The kit sets the theme and the language the way a user would choose them, and acknowledges the
first-visit disclaimer, so no dialog sits over the first click.

## Conventions for screens

- **Name screens by number and content**: `01-apps-page`, `02-filter-open`. The number orders the
  screens. Give the same slug in every look; the kit adds the look to the file name.
- **One screen per state a reviewer should check.** Four to eight screens tell most stories. A
  screen of a state that did not change is noise.
- **The title says what the screen is, the description what to look at**, in one sentence: "The
  review lists the three documents under their search profile, and the meter shows 3 + 3 of 6."
- **Take the viewport, not the full page**, unless the change is below the fold. A user sees the
  viewport. Pass `{ fullPage: true }` to `d.shot()` when you need the rest.
- **Mask what changes from run to run** (a date, a generated id): `d.shot(meta, { mask: [locator] })`.
- **Seed through the API, show through the UI.** Create the data a step needs with
  `page.request` before the step, and remove it in `cleanup`.
- **Look at your screens** before you ask for review, and fix what you see: cut-off text,
  overlaps, untranslated strings, a wrong state.

## Run it locally

From the repository root:

```bash
npm run test:walkthrough -- tests/walkthrough/chat-with-an-app.walkthrough.js   # one journey
npm run test:walkthrough                                                         # every journey
node tests/walkthrough/summary.mjs tests/walkthrough/chat-with-an-app.walkthrough.js  # the CI summary
```

The Playwright config (`tests/config/playwright.walkthrough.config.js`) starts its own stack first:
the dev server and the client on ports 3087 and 5187, and the model stub on 8987, with a fresh
contents directory `contents-e2e-walkthrough/` on every run (`tests/config/e2e-server.mjs`). The
model is a local stub that answers `E2E reply to: <message> (turn N)`, so a chat turn needs no model
key. Other ports: `E2E_WALKTHROUGH_SERVER_PORT`, `E2E_WALKTHROUGH_CLIENT_PORT`,
`E2E_WALKTHROUGH_LLM_PORT`. It runs next to the default end-to-end suite, but not next to another
walkthrough run.

The example journey takes about 1.5 minutes: four looks of about 10 seconds each and a 45-second
video. The video is slow on purpose: a caption is shown for 1.5 seconds before its step acts, and
the picture is held after each step.

The `.mp4` needs `ffmpeg` (and `ffprobe` for the length) in `/usr/bin`, `/usr/local/bin` or
`/opt/homebrew/bin`, or at the path in `FFMPEG_PATH` / `FFPROBE_PATH`; the kit never looks them up
through `PATH`. Without it you get the `.webm` only. If Playwright's own
Chromium is not installed where you run, point `PW_CHROMIUM_PATH` at a Chromium executable.

Playwright reports each test at a line of `kit.js`, because the kit declares the tests. The name of
the test names the journey ("walkthrough: Chat with an app › screens (phone)").

## What CI does

The workflow `.github/workflows/walkthrough.yml` runs on every pull request:

1. It finds the `*.walkthrough.js` files the pull request adds or changes compared with its target
   branch. A change to the kit, the summary script, the Playwright config or the workflow runs
   every journey. No journey changed: the job says so in its summary and succeeds.
2. It plays those journeys on a fresh install, as `npm run test:walkthrough` does locally.
3. It uploads `tests/walkthrough/output/` as the artifact **`walkthrough-pr-<number>`**, kept 30
   days. Nothing is committed to the repository.
4. It writes a job summary: for each journey the screens with their titles and descriptions, the
   other looks, and the video's chapters, with a link to the artifact.
5. It writes the same text as a comment on the pull request, with the link to download the
   artifact and the link to the run. Every later run updates that one comment, so it always
   points at the latest walkthrough. A push that changes no journey leaves the comment as it is.
   A pull request from a fork gets no comment, only the job summary.

A journey that does not run through fails the job, after the artifact and the summary are written.
The artifact then also holds the failed test's trace and screenshot under `test-results/`. The job
is not a required check.

You can also start the workflow by hand ("Run workflow" on the Actions tab), with a glob of the
journeys to run (default: all). The artifact is then `walkthrough-<run id>`.

## Find the artifact

The quickest way is the comment "Walkthrough: screens and video" on the pull request: its
**download** link fetches the artifact, and **this run** opens the run. Without that comment (a
pull request from a fork), open the pull request's **Checks** tab, choose **Walkthrough**, then **Summary**. The summary lists
the screens and the video's chapters; the artifact is at the bottom of the page, under
**Artifacts**. Download and unzip it: each journey has its own folder.
