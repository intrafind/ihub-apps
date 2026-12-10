// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tools of the walkthrough (`tests/e2e-ifinder/walkthrough.spec.js`): one
 * journey, written once, played by two directors.
 *
 * - {@link ScreensDirector} takes clean screenshots for testers and
 *   stakeholders: no overlay, `deviceScaleFactor: 2`, each listed in
 *   `walkthrough-output/manifest.json`.
 * - {@link VideoDirector} plays the same steps for Playwright's video
 *   recording: a caption bar at the bottom ("3 · Search iFinder from the
 *   project"), a ring around the element about to be clicked, typing key by
 *   key, a pause after each step, and the start second of each step for
 *   `walkthrough-output/video/chapters.json`.
 *
 * The overlay exists only in a page of the video context
 * ({@link installOverlay}); a screenshot refuses a page that has one. Nothing
 * here intercepts a request.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Everything the walkthrough writes (gitignored; the CI job uploads it). */
export const OUTPUT_DIR = path.resolve(here, '..', 'walkthrough-output');
export const SCREENS_DIR = path.join(OUTPUT_DIR, 'screens');
export const VIDEO_DIR = path.join(OUTPUT_DIR, 'video');
export const MANIFEST_PATH = path.join(OUTPUT_DIR, 'manifest.json');
export const CHAPTERS_PATH = path.join(VIDEO_DIR, 'chapters.json');

/** The id of the overlay's root element, which a clean screenshot must not contain. */
const OVERLAY_ID = 'ihub-walkthrough-overlay';

/**
 * The pace of the video: the caption shows this long before the step acts,
 * the ring this long before its click, the page this long after a step, and
 * a key this long after the one before.
 */
const READ_MS = 1500;
const RING_MS = 1000;
const STEP_PAUSE_MS = 3000;
const KEY_DELAY_MS = 140;

/** Remove what an earlier run wrote (screens, manifest, video), keep the rest. */
export function clearOutput() {
  for (const target of [SCREENS_DIR, VIDEO_DIR, MANIFEST_PATH]) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

/**
 * Read a JSON file, or `fallback` when it does not exist yet.
 *
 * @param {string} file
 * @param {*} fallback
 */
function readJson(file, fallback) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
}

/**
 * Put one entry into a JSON list on disk, replacing the entry with the same
 * `key`, sorted by it. Each test writes its own entries, so a run that stops
 * half-way leaves a manifest of what it did take.
 *
 * @param {string} file
 * @param {string} key
 * @param {Object} entry
 */
function upsert(file, key, entry) {
  const list = readJson(file, []).filter(other => other[key] !== entry[key]);
  list.push(entry);
  list.sort((a, b) => String(a[key]).localeCompare(String(b[key])));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
}

/**
 * The overlay of the video: a caption bar and a highlight ring, drawn on
 * demand by `window.__ihubWalkthrough` in every page of the context. Both
 * ignore the pointer and are hidden from assistive technology.
 *
 * @param {import('@playwright/test').BrowserContext} context
 */
export async function installOverlay(context) {
  await context.addInitScript(overlayId => {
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
    window.__ihubWalkthrough = {
      caption(step, text) {
        const root = ensureRoot();
        const bar = root.querySelector('[data-part="caption"]');
        root.querySelector('[data-part="step"]').textContent = String(step);
        root.querySelector('[data-part="text"]').textContent = text;
        bar.style.display = 'flex';
      },
      ring(box) {
        const ring = ensureRoot().querySelector('[data-part="ring"]');
        if (!box) {
          ring.style.display = 'none';
          return;
        }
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
  }, OVERLAY_ID);
}

/**
 * The metadata of a screen, for the manifest.
 *
 * @typedef {Object} ScreenMeta
 * @property {string} slug - The file name after the number: `03-search-results`.
 * @property {string} title - A short title.
 * @property {string} description - One sentence: what the screen shows.
 */

/**
 * The steps of a journey on a page, for clean screenshots.
 */
export class ScreensDirector {
  /**
   * @param {import('@playwright/test').Page} page
   * @param {{theme?: string, language?: string, deviceScaleFactor?: number}} [look]
   */
  constructor(page, look = {}) {
    this.page = page;
    this.theme = look.theme ?? 'light';
    this.language = look.language ?? 'en';
    this.deviceScaleFactor = look.deviceScaleFactor ?? 2;
    this.currentStep = 0;
  }

  /** The step the next screens belong to. */
  async step(number) {
    this.currentStep = number;
  }

  async click(locator) {
    await locator.click();
  }

  /** Draw attention to an element: nothing in a screen. */
  async point() {}

  async type(locator, text) {
    await locator.fill(text);
  }

  /** Let transitions settle before a screenshot. */
  async pause() {
    await this.page.waitForTimeout(400);
  }

  /**
   * Take the screen `NN-slug.png` (viewport only, the way a user sees it) and
   * list it in the manifest. Refuses a page that carries the video overlay.
   *
   * @param {ScreenMeta} meta
   * @param {{fullPage?: boolean}} [options]
   */
  async shot(meta, options = {}) {
    await expect(this.page.locator(`#${OVERLAY_ID}`)).toHaveCount(0);
    await this.page.waitForTimeout(250);
    fs.mkdirSync(SCREENS_DIR, { recursive: true });
    const file = `${meta.slug}.png`;
    await this.page.screenshot({
      path: path.join(SCREENS_DIR, file),
      fullPage: options.fullPage === true,
      animations: 'disabled',
      caret: 'hide'
    });
    const viewport = this.page.viewportSize();
    upsert(MANIFEST_PATH, 'file', {
      file: `screens/${file}`,
      step: this.currentStep,
      title: meta.title,
      description: meta.description,
      viewport: { ...viewport, deviceScaleFactor: this.deviceScaleFactor },
      theme: this.theme,
      language: this.language
    });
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
    /** @type {Array<{step: number|string, start: number, caption: string}>} */
    this.chapters = [];
    this.caption = null;
  }

  /** Seconds since the recording started (the page was created). */
  elapsed() {
    return Math.round((Date.now() - this.startedAt) / 100) / 10;
  }

  /** Show the caption of a step, note when it starts, and give the viewer time to read it. */
  async step(number, caption) {
    this.caption = { number, caption };
    this.chapters.push({ step: number, start: this.elapsed(), caption });
    await this.redrawCaption();
    await this.page.waitForTimeout(READ_MS);
  }

  /** Draw the caption again (after a navigation the overlay starts empty). */
  async redrawCaption() {
    if (!this.caption) return;
    await this.page.evaluate(
      ({ number, caption }) => window.__ihubWalkthrough?.caption(number, caption),
      this.caption
    );
  }

  /** Ring the element, wait, click it, take the ring away. */
  async click(locator) {
    await this.point(locator, RING_MS);
    await locator.click();
    await this.page.waitForTimeout(400);
  }

  /**
   * Ring an element for a while without touching it ("this one is already in
   * the project").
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

  async type(locator, text) {
    await this.click(locator);
    await locator.pressSequentially(text, { delay: KEY_DELAY_MS });
  }

  async pause(ms = STEP_PAUSE_MS) {
    await this.page.waitForTimeout(ms);
  }

  /** The video takes no screenshots. */
  async shot() {}
}

/** Whether an `ffmpeg` is on the PATH. */
export function hasFfmpeg() {
  const probe = spawnSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' });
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
  const run = spawnSync(
    'ffmpeg',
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
    { encoding: 'utf8' }
  );
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr}`);
}

/**
 * The length of a video in seconds, from `ffprobe` when it is there.
 *
 * @param {string} file
 * @returns {number|null}
 */
export function durationOf(file) {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  );
  const seconds = Number.parseFloat(probe.stdout);
  return probe.status === 0 && Number.isFinite(seconds) ? Math.round(seconds * 10) / 10 : null;
}

/**
 * Save the recording of a closed context as `<name>.webm` (and `.mp4` when
 * ffmpeg is there) and list its chapters in `chapters.json`.
 *
 * @param {import('@playwright/test').Video} video
 * @param {string} name - The file name without extension.
 * @param {VideoDirector} director
 * @param {string} title
 * @returns {Promise<{webm: string, mp4: string|null, duration: number|null}>}
 */
export async function saveRecording(video, name, director, title) {
  fs.mkdirSync(VIDEO_DIR, { recursive: true });
  const webm = path.join(VIDEO_DIR, `${name}.webm`);
  await video.saveAs(webm);
  // The copy is all that is needed; the original would double the uploaded artifact.
  await video.delete();
  let mp4 = null;
  if (hasFfmpeg()) {
    mp4 = path.join(VIDEO_DIR, `${name}.mp4`);
    toMp4(webm, mp4);
  }
  const duration = durationOf(mp4 ?? webm) ?? director.elapsed();
  upsert(CHAPTERS_PATH, 'name', {
    name,
    title,
    files: [path.basename(webm), ...(mp4 ? [path.basename(mp4)] : [])],
    durationSeconds: duration,
    chapters: director.chapters
  });
  return { webm, mp4, duration };
}
