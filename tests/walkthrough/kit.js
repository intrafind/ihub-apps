// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The walkthrough kit: show a change of the UI in a pull request with screens
 * and a short video, made from one journey that is written once.
 *
 * A journey is a file `tests/walkthrough/<name>.walkthrough.js` that calls
 * {@link defineWalkthrough}. The kit plays the journey once per look (desktop,
 * phone, dark, German) for clean screenshots and once more, recorded, for the
 * video:
 *
 * - {@link ScreensDirector} takes clean screenshots for reviewers, testers and
 *   stakeholders: no overlay, `deviceScaleFactor: 2`, each listed in
 *   `output/<name>/manifest.json` with its step, title, description, viewport,
 *   theme and language.
 * - {@link VideoDirector} plays the same steps for Playwright's video
 *   recording: a caption bar at the bottom ("3 · Ask a question"), a ring
 *   around the element about to be clicked, typing key by key, a pause after
 *   each step, and the start second of each step for
 *   `output/<name>/video/chapters.json`.
 *
 * Each step of a journey also asserts what it shows, so a walkthrough that runs
 * through is one the product really does. The overlay exists only in a page of
 * the video context ({@link installOverlay}); a screenshot refuses a page that
 * has one. Nothing here intercepts a request.
 *
 * What a run writes (git-ignored; the CI job `.github/workflows/walkthrough.yml`
 * uploads it as the pull request's workflow artifact):
 *
 * ```
 * tests/walkthrough/output/<name>/
 *   journey.json            name, title and source file of the journey
 *   manifest.json           one entry per screen
 *   screens/NN-slug.png     the desktop look (light, English)
 *   screens/NN-slug.<look>.png   the other looks (phone, dark, de)
 *   video/<name>.webm|.mp4  the recording (.mp4 when ffmpeg is installed, see mediaTool())
 *   video/chapters.json     the start second of each step
 * ```
 *
 * How to write and run a journey: `docs/walkthroughs.md`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

/** Everything the walkthroughs write, one directory per journey (git-ignored). */
export const OUTPUT_ROOT = path.join(here, 'output');

/** The id of the overlay's root element, which a clean screenshot must not contain. */
const OVERLAY_ID = 'ihub-walkthrough-overlay';

/** Where the overlay keeps the current caption, so it survives a navigation. */
const CAPTION_STORAGE_KEY = 'ihub-walkthrough-caption';

/**
 * The pace of the video: the caption shows this long before the step acts,
 * the ring this long before its click, the page this long after a step, and
 * a key this long after the one before.
 */
const READ_MS = 1500;
const RING_MS = 1000;
const STEP_PAUSE_MS = 2500;
const KEY_DELAY_MS = 110;

/** A journey name and a screen slug: lower-case words joined by hyphens. */
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** A screen slug: two digits, a hyphen, then the name (`03-answer`). */
const SLUG_PATTERN = /^\d{2}-[a-z0-9]+(-[a-z0-9]+)*$/;

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const PHONE_VIEWPORT = { width: 390, height: 844 };

/**
 * How a journey is shown: viewport, colour scheme and language.
 *
 * @typedef {Object} Look
 * @property {string} id - `desktop`, `phone`, `dark` or `de`; part of the file name of
 *   every screen except the desktop look's.
 * @property {{width: number, height: number}} viewport
 * @property {'light'|'dark'} theme
 * @property {'en'|'de'} language
 * @property {boolean} [isMobile] - A phone: touch, the mobile layout.
 */

/**
 * The looks a journey can be played in. The desktop look is always played; the
 * others when the change needs them (`CLAUDE.md`, "Show the Change in the PR"):
 * `phone` when the layout changes, `dark` when colours change, `de` when texts
 * change.
 *
 * @type {Readonly<Record<string, Look>>}
 */
export const LOOKS = Object.freeze({
  desktop: { id: 'desktop', viewport: DESKTOP_VIEWPORT, theme: 'light', language: 'en' },
  phone: {
    id: 'phone',
    viewport: PHONE_VIEWPORT,
    theme: 'light',
    language: 'en',
    isMobile: true
  },
  dark: { id: 'dark', viewport: DESKTOP_VIEWPORT, theme: 'dark', language: 'en' },
  de: { id: 'de', viewport: DESKTOP_VIEWPORT, theme: 'light', language: 'de' }
});

/** The order of the looks in the manifest: desktop first. */
const LOOK_ORDER = Object.keys(LOOKS);

/** The default local admin of a fresh `contents/` (CLAUDE.md, "Default Local Admin"). */
export const ADMIN = Object.freeze({ username: 'admin', password: 'password123' });
/** The default local user of a fresh `contents/`: a user without admin rights. */
export const USER = Object.freeze({ username: 'user', password: 'password123' });

/**
 * The files of one journey's output.
 *
 * @param {string} name - The journey's name (`chat-with-an-app`).
 * @returns {{dir: string, screensDir: string, videoDir: string, manifest: string,
 *   chapters: string, journey: string}}
 */
export function journeyPaths(name) {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`A journey name is lower-case words joined by hyphens, not "${name}"`);
  }
  const dir = path.join(OUTPUT_ROOT, name);
  return {
    dir,
    screensDir: path.join(dir, 'screens'),
    videoDir: path.join(dir, 'video'),
    manifest: path.join(dir, 'manifest.json'),
    chapters: path.join(dir, 'video', 'chapters.json'),
    journey: path.join(dir, 'journey.json')
  };
}

/**
 * Read a JSON file, or `fallback` when it does not exist yet.
 *
 * @param {string} file
 * @param {*} fallback
 * @returns {*}
 */
function readJson(file, fallback) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
}

/**
 * Write a JSON file, creating its directory.
 *
 * @param {string} file
 * @param {*} value
 */
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Put one entry into a JSON list on disk, replacing the entry with the same
 * `key`, and sort the list. Each test writes its own entries, so a run that
 * stops half-way leaves a list of what it did make.
 *
 * @param {string} file
 * @param {string} key
 * @param {Object} entry
 * @param {(a: Object, b: Object) => number} [compare] - The order (default: by `key`).
 */
function upsert(file, key, entry, compare) {
  const list = readJson(file, []).filter(other => other[key] !== entry[key]);
  list.push(entry);
  list.sort(compare ?? ((a, b) => String(a[key]).localeCompare(String(b[key]))));
  writeJson(file, list);
}

/** Manifest order: by look (desktop first), then by file. */
function byLookThenFile(a, b) {
  const look = LOOK_ORDER.indexOf(a.look) - LOOK_ORDER.indexOf(b.look);
  return look !== 0 ? look : a.file.localeCompare(b.file);
}

/**
 * The UI texts of a language, from `shared/i18n/<language>.json`, for locators
 * that work in every look: `t('chat.inputLabel')` is "Type your message" in
 * English and "Nachricht eingeben" in German. A key the language lacks falls
 * back to English, as the client does; `{{name}}` placeholders are filled from
 * `values`. Texts an admin overrides in `contents/locales/` are not seen here.
 *
 * @param {string} language - `en` or `de`.
 * @returns {(key: string, values?: Record<string, string|number>) => string}
 * @example
 * const t = translator('de');
 * page.getByRole('button', { name: t('common.send') }); // "Senden"
 */
export function translator(language) {
  const load = lng =>
    JSON.parse(fs.readFileSync(path.join(repoRoot, 'shared', 'i18n', `${lng}.json`), 'utf8'));
  const texts = load(language);
  const english = language === 'en' ? texts : load('en');
  const lookup = (tree, key) =>
    key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), tree);
  return (key, values = {}) => {
    const text = lookup(texts, key) ?? lookup(english, key);
    if (typeof text !== 'string') throw new Error(`No UI text "${key}" in shared/i18n`);
    return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name) =>
      name in values ? String(values[name]) : match
    );
  };
}

/**
 * A browser context of its own for a look: viewport, scale, colour scheme and
 * language, the first-visit disclaimer already acknowledged, and short waits so
 * a step that cannot happen fails instead of waiting for the test's timeout.
 * The base URL is the config's (`use.baseURL`).
 *
 * @param {import('@playwright/test').Browser} browser
 * @param {Look} look
 * @param {import('@playwright/test').BrowserContextOptions} [options] - More options,
 *   such as `recordVideo` (they win over the look's).
 * @returns {Promise<import('@playwright/test').BrowserContext>}
 */
export async function openContext(browser, look, options = {}) {
  const context = await browser.newContext({
    viewport: look.viewport,
    deviceScaleFactor: 2,
    colorScheme: look.theme,
    locale: look.language === 'de' ? 'de-DE' : 'en-US',
    ...(look.isMobile ? { isMobile: true, hasTouch: true } : {}),
    ...options
  });
  await context.addInitScript(
    ({ theme, language }) => {
      try {
        // The first-visit disclaimer would sit over every click.
        window.localStorage.setItem('ihub-disclaimer-acknowledged', 'true');
        // The theme and the language as a user would have chosen them, not left to
        // "auto". Set once: the script runs on every load, and a journey that switches
        // either and reloads keeps its choice.
        if (window.localStorage.getItem('ih-dark-mode') === null) {
          window.localStorage.setItem('ih-dark-mode', theme);
        }
        if (window.localStorage.getItem('i18nextLng') === null) {
          window.localStorage.setItem('i18nextLng', language);
        }
      } catch {
        // A page without storage (about:blank) has nothing to set.
      }
    },
    { theme: look.theme, language: look.language }
  );
  context.setDefaultTimeout(15 * 1000);
  context.setDefaultNavigationTimeout(30 * 1000);
  return context;
}

/**
 * Sign a context in with a local account through the API, as a journey that
 * does not show the sign-in itself starts. The page and `context.request`
 * share the cookie.
 *
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{username: string, password: string}} [user] - Default: {@link ADMIN}.
 */
export async function signInByApi(context, user = ADMIN) {
  const response = await context.request.post('/api/auth/local/login', {
    data: { username: user.username, password: user.password }
  });
  expect(response.status(), `sign in as ${user.username}`).toBe(200);
}

/**
 * The overlay of the video: a caption bar and a highlight ring, drawn on
 * demand by `window.__ihubWalkthrough` in every page of the context. The
 * caption is kept in `sessionStorage` and drawn again after a navigation. Both
 * ignore the pointer and are hidden from assistive technology.
 *
 * @param {import('@playwright/test').BrowserContext} context
 */
export async function installOverlay(context) {
  await context.addInitScript(
    ({ overlayId, storageKey }) => {
      const ensureRoot = () => {
        let root = document.getElementById(overlayId);
        if (root) return root;
        root = document.createElement('div');
        root.id = overlayId;
        root.setAttribute('aria-hidden', 'true');
        root.style.cssText =
          'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:Inter,system-ui,sans-serif;';
        root.innerHTML = `
          <div data-part="ring" style="position:fixed;display:none;border:4px solid #f59e0b;border-radius:10px;
            box-shadow:0 0 0 6px rgba(245,158,11,.35),0 0 24px rgba(245,158,11,.6);transition:all .2s ease;"></div>
          <div data-part="caption" style="position:fixed;left:0;right:0;bottom:0;display:none;align-items:center;gap:14px;
            padding:12px 24px;background:rgba(17,24,39,.94);color:#fff;font-size:21px;line-height:28px;
            box-shadow:0 -4px 16px rgba(0,0,0,.25);">
            <span data-part="step" style="flex:none;min-width:34px;height:34px;padding:0 8px;border-radius:17px;background:#f59e0b;
              color:#111827;font-weight:700;display:flex;align-items:center;justify-content:center;"></span>
            <span data-part="text" style="font-weight:500;"></span>
          </div>`;
        document.documentElement.appendChild(root);
        return root;
      };
      const drawCaption = (step, text) => {
        const root = ensureRoot();
        root.querySelector('[data-part="step"]').textContent = String(step);
        root.querySelector('[data-part="text"]').textContent = text;
        root.querySelector('[data-part="caption"]').style.display = 'flex';
      };
      window.__ihubWalkthrough = {
        caption(step, text) {
          try {
            window.sessionStorage.setItem(storageKey, JSON.stringify({ step, text }));
          } catch {
            // Without storage the caption is drawn on this page only.
          }
          drawCaption(step, text);
        },
        ring(box) {
          const root = ensureRoot();
          const ring = root.querySelector('[data-part="ring"]');
          if (!box) {
            ring.style.display = 'none';
            return;
          }
          // The caption moves to the top while the ringed element sits where it would cover
          // it (a chat's message field is at the bottom of the page).
          const bar = root.querySelector('[data-part="caption"]');
          const covered = box.y + box.height > window.innerHeight - 120;
          Object.assign(
            bar.style,
            covered ? { top: '0', bottom: 'auto' } : { top: 'auto', bottom: '0' }
          );
          const pad = 6;
          Object.assign(ring.style, {
            display: 'block',
            left: `${box.x - pad}px`,
            top: `${box.y - pad}px`,
            width: `${box.width + pad * 2}px`,
            height: `${box.height + pad * 2}px`
          });
        }
      };
      // A new document (a navigation, a reload) shows the caption of the step it belongs to.
      const redraw = () => {
        try {
          const saved = JSON.parse(window.sessionStorage.getItem(storageKey) || 'null');
          if (saved) drawCaption(saved.step, saved.text);
        } catch {
          // Nothing saved, or no storage.
        }
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', redraw, { once: true });
      } else {
        redraw();
      }
    },
    { overlayId: OVERLAY_ID, storageKey: CAPTION_STORAGE_KEY }
  );
}

/**
 * The metadata of a screen, for the manifest.
 *
 * @typedef {Object} ScreenMeta
 * @property {string} slug - Two digits and a name: `03-answer`. The number orders the
 *   screens; the desktop look's file is `03-answer.png`, the phone look's
 *   `03-answer.phone.png`.
 * @property {string} title - A short title ("The answer").
 * @property {string} description - One sentence: what the screen shows, so a reviewer
 *   knows what to look for.
 */

/**
 * The steps of a journey on a page, for clean screenshots in one look.
 */
export class ScreensDirector {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {{journey: string, look: Look, deviceScaleFactor?: number}} options
   */
  constructor(page, { journey, look, deviceScaleFactor = 2 }) {
    this.page = page;
    this.look = look;
    this.paths = journeyPaths(journey);
    this.deviceScaleFactor = deviceScaleFactor;
    this.currentStep = 0;
  }

  /**
   * The file name of a screen in this look: `03-answer.png` for the desktop
   * look, `03-answer.phone.png` for the others.
   *
   * @param {string} slug
   * @returns {string}
   */
  fileName(slug) {
    return this.look.id === LOOKS.desktop.id ? `${slug}.png` : `${slug}.${this.look.id}.png`;
  }

  /**
   * Remove what an earlier run took in this look (its files and manifest
   * entries), so a renamed or removed screen does not linger. The other looks
   * keep theirs.
   */
  reset() {
    const ofThisLook = this.look.id === LOOKS.desktop.id ? /^\d{2}-[^.]+\.png$/ : null;
    const suffix = `.${this.look.id}.png`;
    if (fs.existsSync(this.paths.screensDir)) {
      for (const file of fs.readdirSync(this.paths.screensDir)) {
        const mine = ofThisLook ? ofThisLook.test(file) : file.endsWith(suffix);
        if (mine) fs.rmSync(path.join(this.paths.screensDir, file), { force: true });
      }
    }
    if (fs.existsSync(this.paths.manifest)) {
      const kept = readJson(this.paths.manifest, []).filter(entry => entry.look !== this.look.id);
      writeJson(this.paths.manifest, kept);
    }
  }

  /**
   * The step the next screens belong to. The caption is for the video.
   *
   * @param {number|string} number
   * @param {string} [caption]
   */
  // eslint-disable-next-line no-unused-vars
  async step(number, caption) {
    this.currentStep = number;
  }

  /** @param {import('@playwright/test').Locator} locator */
  async click(locator) {
    await locator.click();
  }

  /** Draw attention to an element: nothing in a screen. */
  async point() {
    // A screen shows the page as it is; the ring belongs to the video only.
  }

  /**
   * @param {import('@playwright/test').Locator} locator
   * @param {string} text
   */
  async type(locator, text) {
    await locator.fill(text);
  }

  /** Let transitions settle before a screenshot. */
  async pause() {
    await this.page.waitForTimeout(400);
  }

  /**
   * Take the screen (viewport only, the way a user sees it) and list it in the
   * manifest. Refuses a page that carries the video overlay.
   *
   * @param {ScreenMeta} meta
   * @param {{fullPage?: boolean, mask?: import('@playwright/test').Locator[]}} [options] -
   *   `mask` covers what changes from run to run (a date, a generated id).
   */
  async shot(meta, options = {}) {
    if (!SLUG_PATTERN.test(meta.slug)) {
      throw new Error(`A screen slug is two digits and a name ("03-answer"), not "${meta.slug}"`);
    }
    if (!meta.title || !meta.description) {
      throw new Error(`Screen ${meta.slug} needs a title and a description`);
    }
    await expect(this.page.locator(`#${OVERLAY_ID}`)).toHaveCount(0);
    await this.page.evaluate(() => document.fonts.ready);
    await this.page.waitForTimeout(250);
    const file = this.fileName(meta.slug);
    fs.mkdirSync(this.paths.screensDir, { recursive: true });
    await this.page.screenshot({
      path: path.join(this.paths.screensDir, file),
      fullPage: options.fullPage === true,
      mask: options.mask,
      animations: 'disabled',
      caret: 'hide'
    });
    upsert(
      this.paths.manifest,
      'file',
      {
        file: `screens/${file}`,
        look: this.look.id,
        step: this.currentStep,
        title: meta.title,
        description: meta.description,
        viewport: { ...this.page.viewportSize(), deviceScaleFactor: this.deviceScaleFactor },
        theme: this.look.theme,
        language: this.look.language
      },
      byLookThenFile
    );
  }
}

/**
 * The steps of a journey on a page that is being recorded: captions, a ring
 * before each click, typing key by key, a pause per step.
 */
export class VideoDirector {
  /**
   * @param {import('@playwright/test').Page} page - A page of a context with {@link installOverlay}.
   * @param {number} startedAt - When the page was created: the recording's second 0.
   */
  constructor(page, startedAt) {
    this.page = page;
    this.startedAt = startedAt;
    /** When the journey ended: the recording's length, without closing and converting. */
    this.stoppedAt = null;
    /** @type {Array<{step: number|string, start: number, caption: string}>} */
    this.chapters = [];
  }

  /**
   * Seconds since the recording started (the page was created).
   *
   * @returns {number}
   */
  elapsed() {
    return Math.round(((this.stoppedAt ?? Date.now()) - this.startedAt) / 100) / 10;
  }

  /** The journey has ended: {@link elapsed} no longer grows. */
  stop() {
    this.stoppedAt ??= Date.now();
  }

  /**
   * Show the caption of a step, note when it starts, and give the viewer time
   * to read it.
   *
   * @param {number|string} number
   * @param {string} caption - What the step does, in a few words ("Ask a question").
   */
  async step(number, caption) {
    this.chapters.push({ step: number, start: this.elapsed(), caption: caption ?? '' });
    await this.page.evaluate(
      ({ number: step, caption: text }) => window.__ihubWalkthrough?.caption(step, text ?? ''),
      { number, caption }
    );
    await this.page.waitForTimeout(READ_MS);
  }

  /**
   * Ring the element, wait, click it, take the ring away.
   *
   * @param {import('@playwright/test').Locator} locator
   */
  async click(locator) {
    await this.point(locator, RING_MS);
    await locator.click();
    await this.page.waitForTimeout(400);
  }

  /**
   * Ring an element for a while without touching it ("this is the answer").
   *
   * @param {import('@playwright/test').Locator} locator
   * @param {number} [ms]
   */
  async point(locator, ms = 2000) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await this.page.evaluate(b => window.__ihubWalkthrough?.ring(b), box);
    await this.page.waitForTimeout(ms);
    await this.page.evaluate(() => window.__ihubWalkthrough?.ring(null));
  }

  /**
   * Click into a field, empty it, then type key by key: the field ends up with
   * `text`, as the screens' `fill()` leaves it.
   *
   * @param {import('@playwright/test').Locator} locator
   * @param {string} text
   */
  async type(locator, text) {
    await this.click(locator);
    await locator.clear();
    await locator.pressSequentially(text, { delay: KEY_DELAY_MS });
  }

  /**
   * Hold the picture so the viewer sees what the step did.
   *
   * @param {number} [ms]
   */
  async pause(ms = STEP_PAUSE_MS) {
    await this.page.waitForTimeout(ms);
  }

  /** The video takes no screenshots. */
  async shot() {
    // The screens come from the screens play of the same journey.
  }
}

/** Where `ffmpeg` and `ffprobe` are installed on Linux (CI) and macOS. */
const MEDIA_TOOL_DIRS = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];

/**
 * Limits for the synchronous media calls: a hung child would otherwise block
 * the worker past the test's own timeout. A killed call fails as any other.
 */
const PROBE_LIMIT = { timeout: 10 * 1000, killSignal: 'SIGKILL' };
const ENCODE_LIMIT = { timeout: 5 * 60 * 1000, killSignal: 'SIGKILL' };

/**
 * `ffmpeg` or `ffprobe` by its full path: `FFMPEG_PATH` / `FFPROBE_PATH`, else
 * the first system directory that has it. Never looked up through `PATH`, so a
 * writable directory earlier on `PATH` cannot substitute another program (the
 * same rule as `scripts/git-executable.js`).
 *
 * @param {'ffmpeg'|'ffprobe'} name
 * @returns {string|null} The full path, or null when it is not installed.
 */
export function mediaTool(name) {
  const fromEnv = process.env[`${name.toUpperCase()}_PATH`];
  const candidates = [fromEnv, ...MEDIA_TOOL_DIRS.map(dir => path.join(dir, name))];
  return candidates.find(candidate => candidate && fs.existsSync(candidate)) ?? null;
}

/**
 * Whether an `ffmpeg` is installed (see {@link mediaTool}).
 *
 * @returns {boolean}
 */
export function hasFfmpeg() {
  const ffmpeg = mediaTool('ffmpeg');
  if (!ffmpeg) return false;
  const probe = spawnSync(ffmpeg, ['-hide_banner', '-version'], {
    stdio: 'ignore',
    ...PROBE_LIMIT
  });
  return probe.status === 0;
}

/**
 * Convert a recorded `.webm` to an `.mp4` that plays everywhere (H.264,
 * `yuv420p`, `+faststart`).
 *
 * @param {string} webm
 * @param {string} mp4
 */
export function toMp4(webm, mp4) {
  const ffmpeg = mediaTool('ffmpeg');
  if (!ffmpeg)
    throw new Error(`ffmpeg is in none of ${MEDIA_TOOL_DIRS.join(', ')}; set FFMPEG_PATH`);
  const run = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      webm,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      mp4
    ],
    { encoding: 'utf8', ...ENCODE_LIMIT }
  );
  if (run.status !== 0) {
    throw new Error(`ffmpeg failed: ${run.error?.message ?? run.signal ?? run.stderr}`);
  }
}

/**
 * The length of a video in seconds, from `ffprobe` when it is there.
 *
 * @param {string} file
 * @returns {number|null}
 */
export function durationOf(file) {
  const ffprobe = mediaTool('ffprobe');
  if (!ffprobe) return null;
  const probe = spawnSync(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8', ...PROBE_LIMIT }
  );
  const seconds = Number.parseFloat(probe.stdout);
  return probe.status === 0 && Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : null;
}

/**
 * Save the recording of a closed context as `<name>.webm` and list it with its
 * chapters in `chapters.json`; then, when ffmpeg is there, add the `.mp4`. A
 * failed conversion leaves the `.webm` listed and then fails the test.
 *
 * @param {import('@playwright/test').Video} video - `page.video()` of the recorded page.
 * @param {{journey: string, name?: string, title: string, director: VideoDirector}} recording -
 *   `name` is the file name without extension (default: the journey's name).
 * @returns {Promise<{webm: string, mp4: string|null, duration: number|null}>}
 */
export async function saveRecording(video, { journey, name = journey, title, director }) {
  const paths = journeyPaths(journey);
  fs.mkdirSync(paths.videoDir, { recursive: true });
  const webm = path.join(paths.videoDir, `${name}.webm`);
  await video.saveAs(webm);
  // The copy is all that is needed; the original would double the uploaded artifact.
  await video.delete();
  const entry = {
    name,
    title,
    files: [path.basename(webm)],
    durationSeconds: durationOf(webm) ?? director.elapsed(),
    chapters: director.chapters
  };
  upsert(paths.chapters, 'name', entry);
  if (!hasFfmpeg()) return { webm, mp4: null, duration: entry.durationSeconds };
  const mp4 = path.join(paths.videoDir, `${name}.mp4`);
  toMp4(webm, mp4);
  entry.files.push(path.basename(mp4));
  entry.durationSeconds = durationOf(mp4) ?? entry.durationSeconds;
  upsert(paths.chapters, 'name', entry);
  return { webm, mp4, duration: entry.durationSeconds };
}

/**
 * Remove a journey's recording from an earlier run: its files and its entry in
 * `chapters.json`.
 *
 * @param {string} journey
 * @param {string} [name] - The file name without extension (default: the journey's name).
 */
export function forgetRecording(journey, name = journey) {
  const paths = journeyPaths(journey);
  for (const extension of ['webm', 'mp4']) {
    fs.rmSync(path.join(paths.videoDir, `${name}.${extension}`), { force: true });
  }
  if (fs.existsSync(paths.chapters)) {
    writeJson(
      paths.chapters,
      readJson(paths.chapters, []).filter(entry => entry.name !== name)
    );
  }
}

/**
 * What a journey gets: the page, the director that decides how each step is
 * shown, the look it is played in, and the UI texts of the look's language.
 *
 * @typedef {Object} JourneyArgs
 * @property {import('@playwright/test').Page} page
 * @property {ScreensDirector|VideoDirector} d
 * @property {Look} look
 * @property {(key: string, values?: Record<string, string|number>) => string} t
 */

/**
 * Turn a journey into the tests of a walkthrough: one test per look for the
 * screens, and one recorded test for the video (desktop look, English). Each
 * test has its own browser context; one that fails does not stop the others.
 *
 * Write the journey once. Call `d.step(n, caption)` at the start of each step,
 * `d.click()` / `d.type()` for what the user does, assert what the step shows
 * with `expect`, then `d.pause()` and `d.shot({ slug, title, description })`.
 *
 * @param {Object} walkthrough
 * @param {string} walkthrough.name - The journey's name: its output directory and the
 *   video's file name (`chat-with-an-app`).
 * @param {string} walkthrough.title - What the journey shows, for the video and the job
 *   summary ("Chat with an app").
 * @param {Array<keyof typeof LOOKS>} [walkthrough.looks] - The looks of the screens
 *   besides the desktop look, which is always played: `phone`, `dark`, `de`.
 * @param {boolean} [walkthrough.video] - Record the video (default true). Leave it off
 *   for a journey of one step: a single screen says it all.
 * @param {{username: string, password: string}|null} [walkthrough.user] - Sign in with
 *   this local account through the API before the page opens (default {@link ADMIN});
 *   `null` starts signed out, for a journey that shows the sign-in.
 * @param {(args: {request: import('@playwright/test').APIRequestContext, look: Look})
 *   => Promise<void>} [walkthrough.cleanup] - Runs after each play, also after a
 *   failed one, with the context's (signed-in) request: remove what the journey
 *   created, so the next look starts from the same state.
 * @param {(args: JourneyArgs) => Promise<void>} walkthrough.journey
 * @example
 * defineWalkthrough({
 *   name: 'open-the-prompt-library',
 *   title: 'Open the prompt library',
 *   journey: async ({ page, d, t }) => {
 *     await page.goto('/prompts');
 *     await expect(page.getByRole('heading', { name: t('pages.promptsList.title') })).toBeVisible();
 *     await d.step(1, 'The prompt library lists the prompts you may use');
 *     await d.pause();
 *     await d.shot({ slug: '01-prompts', title: 'Prompt library', description: '…' });
 *   }
 * });
 */
export function defineWalkthrough({
  name,
  title,
  looks = [],
  video = true,
  user = ADMIN,
  cleanup,
  journey
}) {
  const paths = journeyPaths(name);
  for (const id of looks) {
    if (!LOOKS[id] || id === 'desktop') {
      throw new Error(`Unknown look "${id}": choose from phone, dark, de`);
    }
  }

  /**
   * Play the journey in one context, then clean up and close it.
   *
   * @param {import('@playwright/test').BrowserContext} context
   * @param {Look} look
   * @param {(page: import('@playwright/test').Page) => ScreensDirector|VideoDirector} direct
   * @returns {Promise<{page: import('@playwright/test').Page, director: ScreensDirector|VideoDirector}>}
   */
  async function play(context, look, direct) {
    // Every test writes it (the same content): the job summary reads it even when
    // only some of the tests ran. `titlePath[0]` is the journey file, relative to testDir.
    const { project, titlePath } = test.info();
    writeJson(paths.journey, {
      name,
      title,
      source: path.relative(repoRoot, path.join(project.testDir, titlePath[0])),
      looks: ['desktop', ...looks],
      video
    });
    let page;
    let director;
    try {
      if (user) await signInByApi(context, user);
      page = await context.newPage();
      director = direct(page);
      await journey({ page, d: director, look, t: translator(look.language) });
      // The video ends on the last step's picture, not on a cut.
      if (director instanceof VideoDirector) {
        await director.pause(2000);
        director.stop();
      }
    } catch (error) {
      // The journey's error is the one to report; a failing cleanup after it is logged.
      await tearDown(context, look).catch(teardownError =>
        console.error(`Cleanup after the failed journey "${name}" failed too:`, teardownError)
      );
      throw error;
    }
    await tearDown(context, look);
    return { page, director };
  }

  /**
   * Run the journey's cleanup, then close the context, also when the cleanup fails.
   *
   * @param {import('@playwright/test').BrowserContext} context
   * @param {Look} look
   */
  async function tearDown(context, look) {
    try {
      if (cleanup) await cleanup({ request: context.request, look });
    } finally {
      await context.close();
    }
  }

  test.describe(`walkthrough: ${title}`, () => {
    for (const look of [LOOKS.desktop, ...looks.map(id => LOOKS[id])]) {
      test(`screens (${look.id})`, async ({ browser }) => {
        const context = await openContext(browser, look);
        await play(context, look, page => {
          const director = new ScreensDirector(page, { journey: name, look });
          director.reset();
          return director;
        });
      });
    }

    if (video) {
      test('video', async ({ browser }, testInfo) => {
        const look = LOOKS.desktop;
        // A recording of an earlier run must not stand in for this one in the summary,
        // also when this one fails before it starts.
        forgetRecording(name);
        const context = await openContext(browser, look, {
          deviceScaleFactor: 1,
          recordVideo: { dir: testInfo.outputPath('video'), size: look.viewport }
        });
        await installOverlay(context);
        // The recording starts with the page, which play() opens after the sign-in.
        const { page, director } = await play(
          context,
          look,
          page => new VideoDirector(page, Date.now())
        );
        const saved = await saveRecording(page.video(), { journey: name, title, director });
        testInfo.annotations.push({ type: 'video', description: JSON.stringify(saved) });
      });
    }
  });
}
